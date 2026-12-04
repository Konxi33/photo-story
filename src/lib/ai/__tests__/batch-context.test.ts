// src/lib/ai/__tests__/batch-context.test.ts
// 0.9.2（v17）：批次写作前的约束注入。
// 这一层是「写之前」的提示，判据必须与「写之后」的 auditBatch 同口径（同一个 openingKindOf），
// 否则会出现「prompt 说没用过，写完却被判重复」的自相矛盾。

import { describe, expect, it } from 'vitest';

import {
  ROTATING_OPENINGS,
  buildBatchContextHint,
  formatBatchOpeningSummary,
  summarizeBatchOpenings,
} from '@/lib/ai/batch-context';
import { auditBatch, openingKindOf } from '@/lib/ai/quality-gate';

// 每种起手一条，全部自己写的，够短，不参与文采评分
const OPEN_TIME = '五点四十，雾还没散。船横在浅水里。';
const OPEN_THING = '尾灯亮着，红色，形状折了一下。';
const OPEN_ACTION = '他把烟按在栏杆上，来回碾了两下。';
const OPEN_TRACE = '椅子上还留着体温。茶没喝完。';

describe('summarizeBatchOpenings', () => {
  it('每种起手各一条时，四种都在，没有要避开的', () => {
    const stat = summarizeBatchOpenings([OPEN_TIME, OPEN_THING, OPEN_ACTION, OPEN_TRACE]);
    expect(stat.total).toBe(4);
    expect(stat.counts.time).toBe(1);
    expect(stat.counts.thing).toBe(1);
    expect(stat.counts.action).toBe(1);
    expect(stat.fresh).toHaveLength(0);
    expect(stat.avoid.filter((kind) => stat.counts[kind] >= 2)).toHaveLength(0);
  });

  it('与 openingKindOf 完全同口径（这是不出现自相矛盾的前提）', () => {
    const stories = [OPEN_TIME, OPEN_THING, OPEN_ACTION, OPEN_TRACE];
    const stat = summarizeBatchOpenings(stories);
    for (const story of stories) {
      expect(stat.counts[openingKindOf(story)]).toBeGreaterThan(0);
    }
  });

  it('空正文与空白正文不计入分母（失败的照片不该稀释统计）', () => {
    const stat = summarizeBatchOpenings([OPEN_TIME, '', '   ', OPEN_TIME]);
    expect(stat.total).toBe(2);
    expect(stat.timeShare).toBe(1);
  });

  it('空批次 total=0、timeShare=0，不抛异常', () => {
    const stat = summarizeBatchOpenings([]);
    expect(stat.total).toBe(0);
    expect(stat.timeShare).toBe(0);
    expect(stat.fresh).toEqual([...ROTATING_OPENINGS]);
  });

  it('avoid 按用得多的排前面', () => {
    const stat = summarizeBatchOpenings([OPEN_THING, OPEN_THING, OPEN_ACTION]);
    expect(stat.avoid[0]).toBe('thing');
  });

  it('timeShare 是比例，不是计数', () => {
    const stat = summarizeBatchOpenings([OPEN_TIME, OPEN_TIME, OPEN_THING, OPEN_ACTION]);
    expect(stat.timeShare).toBeCloseTo(0.5, 5);
  });
});

describe('buildBatchContextHint', () => {
  it('一张都还没写时不注入任何约束（第一张不该背空约束）', () => {
    expect(buildBatchContextHint([])).toBe('');
    expect(buildBatchContextHint(['', '  '])).toBe('');
  });

  it('写过一条就给出这一段，且点明还没用过的起手方式', () => {
    const hint = buildBatchContextHint([OPEN_TIME]);
    expect(hint).toContain('【这一批已经写过的');
    expect(hint).toContain('还一次没用过');
    // 时间起手占 1/1，已经超过三分之一
    expect(hint).toContain('时间起手已经到三分之一');
  });

  it('某种起手用了两次 → 明确点名「这一张不许再用」', () => {
    const hint = buildBatchContextHint([OPEN_THING, OPEN_THING]);
    expect(hint).toContain('不许再用');
    expect(hint).toContain('一件东西（2 张）');
  });

  it('用得不够两次时不点名禁用（避免过早收紧）', () => {
    const hint = buildBatchContextHint([OPEN_TIME, OPEN_THING]);
    expect(hint).not.toContain('（2 张）');
  });

  it('三种都写过之后，退化成「按用得最少的那种起笔」', () => {
    const hint = buildBatchContextHint([OPEN_TIME, OPEN_THING, OPEN_ACTION, OPEN_TRACE]);
    expect(hint).toContain('三种起手都用过了');
    expect(hint).not.toContain('还一次没用过');
  });

  it('reserved 会把后面还要放的张数写进去', () => {
    const hint = buildBatchContextHint([OPEN_THING], { reserved: 5 });
    expect(hint).toContain('后面还要放 5 张');
  });

  it('reserved 为 0 时不写这一行', () => {
    expect(buildBatchContextHint([OPEN_THING], { reserved: 0 })).not.toContain('后面还要放');
  });

  it('约束文本不含软喻词与禁词，也不带 emoji', () => {
    const hint = buildBatchContextHint([OPEN_TIME, OPEN_THING, OPEN_ACTION, OPEN_TRACE]);
    for (const banned of ['仿佛', '似乎', '宛如', '犹如', '这一刻', '定格']) {
      expect(hint).not.toContain(banned);
    }
    expect(/[\u{1F300}-\u{1FAFF}]/u.test(hint)).toBe(false);
  });

  it('纯函数：同样输入两次结果相同，且不改入参数组', () => {
    const stories = [OPEN_TIME, OPEN_THING];
    const snapshot = [...stories];
    expect(buildBatchContextHint(stories)).toBe(buildBatchContextHint(stories));
    expect(stories).toEqual(snapshot);
  });
});

describe('注入的约束与写完之后的自检不打架', () => {
  it('被 hint 点名禁用的起手方式，继续用就会被 auditBatch 判出来', () => {
    // 两张都用一件东西起手 → hint 会说「一件东西不许再用」
    const hint = buildBatchContextHint([OPEN_THING, OPEN_THING]);
    expect(hint).toContain('一件东西');
    // 第三张还这么写，auditBatch 的重复判定就该亮
    const issues = auditBatch([
      { title: '尾灯', story: OPEN_THING },
      { title: '鞋带', story: '鞋带开了，另一只系着双结。' },
      { title: '门把手', story: '门把手是铜的，磨得发亮。' },
      { title: '窗台', story: '窗台上摆着三个空瓶。' },
    ]);
    expect(issues.some((issue) => issue.code === 'BATCH_OPENING_REPEAT')).toBe(true);
  });

  it('时间起手满三分之一后，auditBatch 的 BATCH_OPENING_TIME_OVERFLOW 同阈值', () => {
    const stories = [OPEN_TIME, OPEN_TIME, OPEN_THING];
    expect(summarizeBatchOpenings(stories).timeShare).toBeGreaterThanOrEqual(1 / 3);
    const issues = auditBatch(
      stories.map((story, index) => ({ title: `标题${String(index)}`, story })),
    );
    expect(issues.some((issue) => issue.code === 'BATCH_OPENING_TIME_OVERFLOW')).toBe(true);
  });
});

describe('formatBatchOpeningSummary', () => {
  it('空批次给出人话', () => {
    expect(formatBatchOpeningSummary(summarizeBatchOpenings([]))).toBe('这一批还没有写过的正文');
  });

  it('列出已用与未用', () => {
    const line = formatBatchOpeningSummary(summarizeBatchOpenings([OPEN_TIME, OPEN_THING]));
    expect(line).toContain('时间 1');
    expect(line).toContain('一件东西 1');
    expect(line).toContain('未用：');
  });

  it('三种都用过时说清楚', () => {
    const line = formatBatchOpeningSummary(
      summarizeBatchOpenings([OPEN_TIME, OPEN_THING, OPEN_ACTION, OPEN_TRACE]),
    );
    expect(line).toContain('三种起手都已用过');
  });
});
