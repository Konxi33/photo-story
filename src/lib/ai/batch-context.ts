// src/lib/ai/batch-context.ts
// 0.9.2（v17）：批次写作前的约束注入。
//
// 现状（v16 及以前）：整批的「句式骨架 / 起手方式」只能在**写完之后**由
// quality-gate 的 auditBatch 报出来（BATCH_OPENING_REPEAT / BATCH_OPENING_TIME_OVERFLOW /
// BATCH_RHYTHM_UNIFORM …），用户看到问题时正文已经生成，只能重来一遍。
//
// 这里补的是前置：写第 N 张的时候，先把前 N-1 张已经用掉的起手方式数出来，
// 折成一句「这几种别再用了」的约束，随这一张的 prompt 一起发过去。
//
// 为什么单独一个文件、不直接塞进 client-queue：
// 1) 这一层要能单测（给定前几张的正文 → 给定约束文本），不依赖网络与 store；
// 2) 统计口径必须与 auditBatch 完全一致 —— 两边共用 openingKindOf，才不会出现
//    「prompt 说没用过、写完却被判重复」的自相矛盾。
//
// 接线（0.9.2 已完成）：client-queue 每张之前调 buildBatchContextHint → 放进
// AnalyzeStyleOptions.batchHint → api/analyze 的 style 白名单 → provider 传进
// buildAnalyzePrompt；不传时提示词与 v16 逐字相同。

import { openingKindOf } from '@/lib/ai/quality-gate';

/** 与 openingKindOf 的返回值同构；单独列出是为了让调用方不必 import 内部类型 */
export type BatchOpeningKind = 'time' | 'boilerplate' | 'thing' | 'action' | 'trace' | 'other';

/**
 * 可轮换的三种起手方式。注意 openingKindOf 的 `other` 返回的是**构图起笔**
 * （isCompositionOpening 命中），那是要压制的，不能算进轮换池 —— time / boilerplate / other
 * 三个都是「要压下去」的，只有这三样是真的换着用。
 */
export const ROTATING_OPENINGS = ['thing', 'action', 'trace'] as const;
export type RotatingOpening = (typeof ROTATING_OPENINGS)[number];

const OPENING_TEXT: Record<BatchOpeningKind, string> = {
  thing: '一件东西',
  action: '一个动作',
  trace: '一处痕迹',
  other: '构图起笔（从左下角切上来这类）',
  time: '时间',
  boilerplate: '报幕词（「这张照片里」）',
};

export interface BatchOpeningStat {
  /** 已写正文的总条数 */
  total: number;
  counts: Record<BatchOpeningKind, number>;
  /** 已经用过、这次该避开的起手方式（按用得多的排前面） */
  avoid: BatchOpeningKind[];
  /** 到现在还一次没用过的起手方式（按 ROTATING_OPENINGS 的顺序） */
  fresh: RotatingOpening[];
  /** 时间起手已经占了多少（0–1），auditBatch 的阈值是 1/3 */
  timeShare: number;
}

/**
 * 数一遍前几张正文各自怎么起笔。
 *
 * 空正文（还没生成出来的、失败的）不计入分母 —— 否则一张失败的照片会把
 * timeShare 往下拉，prompt 就会误以为「时间起手还很宽裕」。
 */
export function summarizeBatchOpenings(stories: readonly string[]): BatchOpeningStat {
  const counts: Record<BatchOpeningKind, number> = {
    time: 0,
    boilerplate: 0,
    thing: 0,
    action: 0,
    trace: 0,
    other: 0,
  };
  let total = 0;
  for (const story of stories) {
    if (typeof story !== 'string' || story.trim().length === 0) continue;
    total += 1;
    counts[openingKindOf(story)] += 1;
  }

  const avoid = (Object.keys(counts) as BatchOpeningKind[])
    .filter((kind) => counts[kind] > 0)
    .sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));

  const fresh = ROTATING_OPENINGS.filter((kind) => counts[kind] === 0);

  return {
    total,
    counts,
    avoid,
    fresh: [...fresh],
    timeShare: total === 0 ? 0 : counts.time / total,
  };
}

/**
 * 折成写进 prompt 的一段约束。没写过的批次返回空串 —— 别让模型在第一张就背上
 * 一堆「不许重复」的空约束，那只会让它更僵硬。
 *
 * 阈值与 auditBatch / BATCH_RHYTHM_RULES 对齐：
 * · 同一种起手出现 2 次 → 不许再用（auditBatch 的 BATCH_OPENING_REPEAT 用的是「超过一半且≥4 张」，这里更早介入）；
 * · 时间起手到 1/3 → 这一张不许再用时间开头（与 BATCH_OPENING_TIME_OVERFLOW 一致）。
 */
export function buildBatchContextHint(
  stories: readonly string[],
  options: { reserved?: number } = {},
): string {
  const stat = summarizeBatchOpenings(stories);
  if (stat.total === 0) return '';

  const lines: string[] = ['【这一批已经写过的（根据已完成正文调整起手）】'];

  // 不能把轮换池三种全部禁掉：六张之后每种都可能已用两次。
  const leastUsed = Math.min(...ROTATING_OPENINGS.map((kind) => stat.counts[kind]));
  const banned = stat.avoid.filter((kind) => stat.counts[kind] >= 2 &&
    (!ROTATING_OPENINGS.includes(kind as RotatingOpening) || stat.counts[kind] > leastUsed));
  if (banned.length > 0) {
    lines.push(
      `· 已经用过两次以上，这一张不许再用：${banned
        .map((kind) => `${OPENING_TEXT[kind]}（${String(stat.counts[kind])} 张）`)
        .join('、')}`,
    );
  }

  if (stat.timeShare >= 1 / 3) {
    lines.push('· 时间起手已经到三分之一，这一张不许用时间开头，也不许用「这张照片里」报幕。');
  }

  if (stat.fresh.length > 0) {
    lines.push(
      `· 到这里还一次没用过：${stat.fresh.map((kind) => OPENING_TEXT[kind]).join('、')} —— 优先从里面挑。`,
    );
  } else {
    lines.push('· 三种起手都用过了，这一张按用得最少的那一种起笔，若次数相同，优先换掉最近一张的起手；以画面证据为准。');
  }

  const reserved = options.reserved ?? 0;
  if (reserved > 0) {
    lines.push(`· 这一页后面还要放 ${String(reserved)} 张，结合画面在后续各张继续轮换。`);
  }

  lines.push('· 数得出来的判据：优先减少连续重复；画面没有相应动作或痕迹时，不为轮换编造。');
  return lines.join('\n');
}

/** 给界面 / 日志用的一行摘要，比如「时间 2 / 一件东西 1；未用：一个动作、一处痕迹」 */
export function formatBatchOpeningSummary(stat: BatchOpeningStat): string {
  if (stat.total === 0) return '这一批还没有写过的正文';
  const used = stat.avoid
    .map((kind) => `${OPENING_TEXT[kind]} ${String(stat.counts[kind])}`)
    .join('、');
  const fresh =
    stat.fresh.length > 0
      ? `未用：${stat.fresh.map((kind) => OPENING_TEXT[kind]).join('、')}`
      : '三种起手都已用过';
  return `${used}；${fresh}`;
}
