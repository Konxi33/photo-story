// src/lib/export/preflight.ts
// 0.9.0：导出前预检。
//
// 导出是一锤子买卖：等 PDF 生成完、体检报告弹出来，才发现「三张照片没写文案」「两页图注一模一样」，
// 用户只能关掉报告去补，再重新导一遍。预检把这几类「一眼看得出、补起来只要几分钟」的问题
// 提前列在导出按钮上方，每项给「去处理」或「忽略」。
//
// 这里只把照片数据变成问题清单（纯函数），跳转与忽略状态由对话框负责。

import type { AuditLevel, ExportAuditReport } from '@/lib/export/audit';
import type { Photo } from '@/types/domain';

export type PreflightLevel = AuditLevel;

export type PreflightFix = 'generate' | 'score' | 'title' | 'chapter' | 'cover' | 'dir';

export type PreflightAction = 'fix' | 'ignore';

export interface PreflightItem {
  /** 稳定 id：忽略状态按它记，同一类问题只出一条 */
  id: string;
  level: PreflightLevel;
  /** 一句话：问题是什么、多少张 */
  label: string;
  /** 点开「去处理」会跳到哪、能做什么 */
  hint: string;
  fix: PreflightFix;
  /** 点「去处理」给的文案（比 hint 短，按钮上显示） */
  fixLabel: string;
  count: number;
  /** 具体是哪几张（最多列 5 张标题，给标题用） */
  samples?: string[];
}

export interface PreflightInput {
  /** 这次要导出的照片（已剔除删除的） */
  photos: (Pick<Photo, 'id' | 'status' | 'analysis'> & {
    deletedAt?: Photo['deletedAt'];
    selected?: boolean;
  })[];
  /** 整本项目里的照片（判断「未选封面」要用） */
  coverPhotoId?: string | null;
  /** 用户勾选了封面页却一张都没选封面 */
  hasCoverPage: boolean;
  /** 章节数（0 = 没分章） */
  chapterCount: number;
  /** 固定导出目录（空 = 每次问，不算问题） */
  outputDir: string;
  /** 导出目录能不能写：桌面版可以实测，浏览器版不知道就传 undefined */
  dirWritable?: boolean;
  /** 上一次往这个目录写失败的原因（有就当作写不进去，并把它写进提示里） */
  dirError?: string | null;
  /** 用户忽略过的问题 id */
  ignored?: string[];
}

/** 标题「模板化」：所有标题去掉照片特有的词后长得一样，或者只是换了个分隔符 */
function templateTitleCount(titles: string[]): { count: number; sample: string[] } {
  const rows = titles.map((title) => (title ?? '').trim()).filter(Boolean);
  if (rows.length < 3) return { count: 0, sample: [] };
  // 归一化：去掉数字与分隔符，压缩空白 —— 「第1页 · 山」「第2页 · 山」算同一套
  const shape = (title: string) =>
    title
      .replace(/[0-9０-９]+/g, '#')
      .replace(/\s+/g, '')
      .replace(/[\u2014\u2013\-·•|｜/／:：,，.。!！?？'"“”‘’]/g, '');
  const buckets = new Map<string, string[]>();
  for (const title of rows) {
    const key = shape(title);
    const list = buckets.get(key) ?? [];
    list.push(title);
    buckets.set(key, list);
  }
  let count = 0;
  let sample: string[] = [];
  for (const list of buckets.values()) {
    // 同一套结构出现 3 次以上才算模板化，2 次可能是巧合
    if (list.length >= 3 && list.length > count) {
      count = list.length;
      sample = list.slice(0, 3);
    }
  }
  return { count, sample };
}

/** 标题只写了分隔符/占位符（「—」「· 」「. 」） */
function placeholderTitles(titles: string[]): string[] {
  return titles.filter((title) => {
    const text = (title ?? '').trim();
    return text.length > 0 && text.replace(/[\u2014\u2013\-—·•|｜.。\s*]/g, '') === '';
  });
}

function duplicateTitleGroups(titles: string[]): { groups: number; sample: string[] } {
  const seen = new Map<string, number>();
  for (const title of titles) {
    const key = (title ?? '').trim();
    if (!key) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const dup = Array.from(seen.entries()).filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  return { groups: dup.length, sample: dup.slice(0, 3).map(([title]) => title) };
}

/** 预算一份问题清单；严重程度、顺序都定死在这里，UI 只负责画 */
export function runPreflight(input: PreflightInput): PreflightItem[] {
  const live = input.photos.filter((photo) => !photo.deletedAt);
  const items: PreflightItem[] = [];
  const total = live.length;

  const missingText = live.filter((photo) => !photo.analysis?.title?.trim() || !photo.analysis?.story?.trim());
  if (missingText.length > 0) {
    items.push({
      id: 'text',
      level: 'bad',
      label: `有 ${missingText.length} 张还没写文案`,
      hint: '没有标题与故事的照片，印出来只有一张图和一行编号。可以先回照片页生成一次文案。',
      fix: 'generate',
      fixLabel: '去生成文案',
      count: missingText.length,
    });
  }

  const noScore = live.filter((photo) => typeof photo.analysis?.score?.overall !== 'number');
  if (noScore.length > 0 && total > 0) {
    items.push({
      id: 'score',
      level: 'info',
      label: `有 ${noScore.length} 张还没有评分`,
      hint: '想按评分排序或在版面上印评分卡的话，先评分；只是做画册可以不管。',
      fix: 'score',
      fixLabel: '去评分',
      count: noScore.length,
    });
  }

  const titles = live.map((photo) => photo.analysis?.title ?? '');
  const dup = duplicateTitleGroups(titles);
  if (dup.groups > 0) {
    items.push({
      id: 'dup-title',
      level: 'warn',
      label: `有 ${dup.groups} 组标题重复`,
      hint: '同一本书里出现两次一样的标题，翻起来会以为重复了。',
      fix: 'title',
      fixLabel: '去改标题',
      count: dup.groups,
      samples: dup.sample,
    });
  }

  const placeholder = placeholderTitles(titles);
  const templated = templateTitleCount(titles);
  const shapedCount = Math.max(placeholder.length, templated.count);
  if (shapedCount > 0) {
    items.push({
      id: 'template-title',
      level: 'warn',
      label:
        placeholder.length > 0
          ? `有 ${placeholder.length} 张标题只有一个符号`
          : `有 ${shapedCount} 张标题是同一个句式`,
      hint:
        placeholder.length > 0
          ? '标题里只有「—」「·」这类符号，印在图上等于没写。'
          : '标题只是换了数字或分隔符，读起来像模板。挑几张改成这一帧真正拍到的。',
      fix: 'title',
      fixLabel: '去改标题',
      count: shapedCount,
      samples: placeholder.length > 0 ? placeholder.slice(0, 3) : templated.sample,
    });
  }

  if (total > 0 && input.chapterCount === 0) {
    items.push({
      id: 'chapter',
      level: 'info',
      label: '这本还没分章',
      hint: '一本画册按 3~5 章分组会好读很多；不想分也完全可以直接印。',
      fix: 'chapter',
      fixLabel: '去编排',
      count: 0,
    });
  }

  if (input.hasCoverPage && !input.coverPhotoId && total > 0) {
    items.push({
      id: 'cover',
      level: 'warn',
      label: '封面还没挑照片',
      hint: '选了封面页但没指定封面照片，封面会留白。',
      fix: 'cover',
      fixLabel: '去选封面',
      count: 0,
    });
  }

  const dir = (input.outputDir ?? '').trim();
  const dirBroken = dir && (input.dirWritable === false || Boolean(input.dirError));
  if (dirBroken) {
    items.push({
      id: 'output-dir',
      level: 'bad',
      label: '导出目录写不进去',
      hint: input.dirError
        ? `上次往这个位置写时失败了（${input.dirError}），换一个文件夹再导。`
        : '这个文件夹可能被删了、没权限，或者盘符已经拔掉。换一个位置再导出。',
      fix: 'dir',
      fixLabel: '换个位置',
      count: 0,
    });
  }

  // 用户忽略过的先摘掉；正常的问题排在前面，info 垫底
  const ignored = new Set(input.ignored ?? []);
  const levelWeight: Record<PreflightLevel, number> = { bad: 0, warn: 1, info: 2 };
  return items
    .filter((item) => !ignored.has(item.id))
    .sort((a, b) => levelWeight[a.level] - levelWeight[b.level]);
}

/** 一行小结的文案：按钮上方常驻那一行 */
export function summarizePreflight(items: PreflightItem[]): {
  tone: 'ok' | 'warn' | 'bad';
  text: string;
} {
  if (items.length === 0) return { tone: 'ok', text: '预检通过，没发现需要先处理的问题' };
  const bad = items.filter((item) => item.level === 'bad').length;
  const warn = items.filter((item) => item.level === 'warn').length;
  const info = items.filter((item) => item.level === 'info').length;
  const tone = bad > 0 ? 'bad' : warn > 0 ? 'warn' : 'ok';
  const parts: string[] = [];
  if (bad > 0) parts.push(`${bad} 项要先处理`);
  if (warn > 0) parts.push(`${warn} 项建议看一眼`);
  // 只说「先处理」和「建议看」的话，几条 info 就成了没交代的零头 —— 数出来
  if (info > 0) parts.push(`${info} 项仅参考`);
  return { tone, text: parts.join(' · ') };
}

/** 有严重问题要不要照印：按钮旁边那句提醒 */
export function blockHint(items: PreflightItem[]): string | null {
  const first = items.find((item) => item.level === 'bad');
  if (!first) return null;
  return `可以先导，但${first.label}。`;
}

/** 把体检报告里的硬伤也接进来：导完之后如果体检有 bad 级问题，下次预检可以直接看见 */
export function fromAudit(report: ExportAuditReport | null | undefined): PreflightItem[] {
  if (!report) return [];
  const bad = report.localIssues.filter((issue) => issue.level === 'bad');
  if (bad.length === 0) return [];
  return [
    {
      id: 'audit',
      level: 'bad',
      label: `上次那份有 ${bad.length} 处排版硬伤`,
      hint: bad[0]?.message ?? '打开导出体检看具体哪一页。',
      fix: 'title',
      fixLabel: '看体检',
      count: bad.length,
    },
  ];
}

export const PREFLIGHT_FIX_LABEL: Record<PreflightFix, string> = {
  generate: '文案',
  score: '评分',
  title: '标题',
  chapter: '分章',
  cover: '封面',
  dir: '位置',
};
