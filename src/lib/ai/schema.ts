// src/lib/ai/schema.ts
// PhotoAnalysis 的结构校验与归一化。浏览器与服务端共用，不 import 任何 Node 内置模块。

import { z } from 'zod';

import { getStoryLength } from '@/config/styles';
import { countStoryChars } from '@/lib/ai/story-length';
import { polishAnalysis } from '@/lib/ai/polish';
import { auditCopy, auditCopyConsistency, auditTitleBatch, repairStory } from '@/lib/ai/quality-gate';
import type {
  PhotoAnalysis,
  PhotoScore,
  ShootingParams,
  StoryLength,
  Technique,
  TitleRange,
  TitleStyle,
} from '@/types/domain';

const Text = z.string().trim().catch('');

export const TechniqueSchema = z.object({
  composition: Text,
  lighting: Text,
  color: Text,
  lens: Text,
  post: Text,
});

/** 0.3.1：拍摄参数，旧结果缺失时整体为空字符串 */
export const ShootingParamsSchema = z.object({
  focalLength: Text.default(''),
  aperture: Text.default(''),
  shutter: Text.default(''),
  iso: Text.default(''),
  colorGrade: Text.default(''),
});

/** 0.3.2：评分 */
const ScoreNumber = z.coerce.number().catch(0);

export const ScoreSchema = z.object({
  overall: ScoreNumber,
  breakdown: z.object({
    composition: ScoreNumber,
    lighting: ScoreNumber,
    color: ScoreNumber,
    subject: ScoreNumber,
    timing: ScoreNumber,
    technique: ScoreNumber,
  }),
});

export const PhotoAnalysisSchema = z.object({
  title: Text,
  story: Text,
  technique: TechniqueSchema,
  tags: z.array(z.string()).catch([]),
  mood: Text,
  alt: Text,
  params: ShootingParamsSchema.optional(),
  whyGood: z.array(z.string()).catch([]).optional(),
  improve: z.array(z.string()).catch([]).optional(),
  imitate: z.array(z.string()).catch([]).optional(),
  score: ScoreSchema.optional(),
  scoreAdvice: z.array(z.string()).catch([]).optional(),
});

export type TechniqueParsed = z.infer<typeof TechniqueSchema>;
export type PhotoAnalysisParsed = z.infer<typeof PhotoAnalysisSchema>;

type Assignable<A, B> = [A] extends [B] ? true : false;

export const _assertTechniqueCompat: Assignable<TechniqueParsed, Technique> = true;
export const _assertAnalysisCompat: Assignable<PhotoAnalysisParsed, PhotoAnalysis> = true;

const TITLE_HARD_LIMIT = 20;
const TAGS_HARD_LIMIT = 6;
const TECHNIQUE_PLACEHOLDER = '（未识别）';
const RAW_EXCERPT_LIMIT = 500;
const BULLET_LIMIT = 3;
const BULLET_CHARS = 40;

const TECHNIQUE_KEYS: (keyof Technique)[] = [
  'composition',
  'lighting',
  'color',
  'lens',
  'post',
];

// 三个反引号，用 fromCharCode 拼出来，避免源码里出现围栏字符
const FENCE = String.fromCharCode(96, 96, 96);

/**
 * 赛事基准校准曲线。
 * 注意：这条曲线只做「轻度校正」，真正的区分度由 score/blend.ts 用像素指标补足。
 * 之前把 90 压到 84、80 压到 72，导致所有照片都挤在 70 分档，已被用户反馈。
 */
const CALIBRATION_KNOTS: [number, number][] = [
  [40, 38],
  [50, 48],
  [60, 59],
  [70, 70],
  [80, 80],
  [90, 89],
  [100, 96],
];

function calibrateScore(raw: number): number {
  const value = Math.min(100, Math.max(0, raw));
  const knots = CALIBRATION_KNOTS;

  if (value <= knots[0]![0]) return knots[0]![1];
  for (let i = 1; i < knots.length; i += 1) {
    const [x1, y1] = knots[i]!;
    if (value <= x1) {
      const [x0, y0] = knots[i - 1]!;
      const ratio = (value - x0) / (x1 - x0);
      return Math.round((y0 + (y1 - y0) * ratio) * 10) / 10;
    }
  }
  return knots[knots.length - 1]![1];
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const clamp100 = (n: number): number =>
  Math.min(100, Math.max(0, round1(Number.isFinite(n) ? n : 0)));

/** 小项夹值 → 校准 → 按权重重算总分。整篇生成与单独评分共用。 */
export function normalizePhotoScore(input: PhotoScore): PhotoScore {
  const b = input.breakdown;
  const breakdown = {
    composition: calibrateScore(clamp100(b.composition)),
    lighting: calibrateScore(clamp100(b.lighting)),
    color: calibrateScore(clamp100(b.color)),
    subject: calibrateScore(clamp100(b.subject)),
    timing: calibrateScore(clamp100(b.timing)),
    technique: calibrateScore(clamp100(b.technique)),
  };
  const weighted =
    breakdown.composition * 0.25 +
    breakdown.lighting * 0.2 +
    breakdown.color * 0.15 +
    breakdown.subject * 0.2 +
    breakdown.timing * 0.1 +
    breakdown.technique * 0.1;

  return { overall: clamp100(weighted), breakdown };
}

function normalizeBullets(input: string[] | undefined, warnings: string[], label: string): string[] {
  const out: string[] = [];
  for (const raw of input ?? []) {
    const text = raw.trim();
    if (!text) continue;
    out.push(text.length > BULLET_CHARS ? text.slice(0, BULLET_CHARS) : text);
    if (out.length >= BULLET_LIMIT) break;
  }
  if ((input ?? []).length > BULLET_LIMIT) warnings.push(label + '超过 ' + BULLET_LIMIT + ' 条，已截断');
  return out;
}

export function normalizePhotoAnalysis(
  input: PhotoAnalysis,
  options: {
    usedTitles?: string[];
    titleStyle?: TitleStyle;
    titleRange?: TitleRange;
    /** 0.8.5：故事长度（短/中/长），这里本地按句裁剪到区间内 */
    storyLength?: StoryLength;
  } = {},
): {
  data: PhotoAnalysis;
  warnings: string[];
} {
  const warnings: string[] = [];

  let title = input.title.trim();
  if (title.length > TITLE_HARD_LIMIT) {
    title = title.slice(0, TITLE_HARD_LIMIT);
    warnings.push('标题超过 ' + TITLE_HARD_LIMIT + ' 字，已截断');
  }

  const story = input.story.trim();

  const technique = { ...input.technique };
  for (const key of TECHNIQUE_KEYS) {
    const value = technique[key].trim();
    if (!value) {
      technique[key] = TECHNIQUE_PLACEHOLDER;
      warnings.push('拍摄手法「' + key + '」为空，已补占位');
    } else {
      technique[key] = value;
    }
  }

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of input.tags) {
    const tag = raw.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  if (tags.length > TAGS_HARD_LIMIT) {
    tags.length = TAGS_HARD_LIMIT;
    warnings.push('标签超过 ' + TAGS_HARD_LIMIT + ' 个，已截断');
  }

  const mood = input.mood.trim();
  if (!mood) warnings.push('氛围为空');

  const alt = input.alt.trim();
  if (!alt) warnings.push('无障碍描述为空');

  const params: ShootingParams | undefined = input.params
    ? {
        focalLength: input.params.focalLength.trim(),
        aperture: input.params.aperture.trim(),
        shutter: input.params.shutter.trim(),
        iso: input.params.iso.trim(),
        colorGrade: input.params.colorGrade.trim(),
      }
    : undefined;

  // 评分：小项夹值 → 赛事校准 → 按权重重算总分
  const score: PhotoScore | undefined = input.score ? normalizePhotoScore(input.score) : undefined;

  const scoreAdvice = normalizeBullets(input.scoreAdvice, warnings, '「评分建议」');

  const data: PhotoAnalysis = {
    title,
    story,
    technique,
    tags,
    mood,
    alt,
    ...(params ? { params } : {}),
    whyGood: normalizeBullets(input.whyGood, warnings, '「为什么好看」'),
    improve: normalizeBullets(input.improve, warnings, '「提升建议」'),
    imitate: normalizeBullets(input.imitate, warnings, '「模仿建议」'),
    ...(score ? { score } : {}),
    ...(scoreAdvice.length > 0 ? { scoreAdvice } : {}),
  };

  // 0.7.5：提示词只能「要求」模型，拦不住偶尔漏出来的模板腔。
  // 这里做一次确定性的收尾（去引号句读、剔空泛词、换软词、删套话、统一标点），
  // 只删改不该出现的东西，不改写内容、不新增信息。见 src/lib/ai/polish.ts。
  // 0.8.0：把「同批已经用掉的标题」传进收尾流程 —— 0.7.5 就写好了去重逻辑（polish.ts 的
  // isNearDuplicate），但一直没把 usedTitles 传进来，等于空转。批量识别同一批照片时，
  // 模型偶尔会给出「空椅」「一把空椅」这种近义改写，这里才真正换得掉。
  // 0.8.1：把标题命名法也传下去 ——「单词」「无题/编号」这两种要放行只有一个词的标题，
  // 不然道具标签检查会把「盐」改写成一句描述。
  const polished = polishAnalysis(data, {
    usedTitles: options.usedTitles,
    titleStyle: options.titleStyle,
    titleRange: options.titleRange,
    storyLength: options.storyLength,
  });
  for (const note of polished.notes) {
    warnings.push(`文案收尾：${note.field} 已修正（${note.reason}）`);
  }

  // 0.9.1：收尾层只删改「不该出现的东西」，管不了「结构像不像人写的」。
  // 这里跑一次生成后自检（src/lib/ai/quality-gate.ts），只把**硬伤**（error）带出来，
  // 口味类问题（warn/info）留给界面在高亮时用，避免每次识别都刷一屏提示。
  // 自检是纯函数、不改正文 —— 改正文的事已经由上面的 polish 做完了。
  //
  // 0.9.2（v17）：自检之后再加一层**确定性的二次精修**（repairStory）。
  // 它只做「整句删掉」这一种动作（砍结尾升华句、删整句器材/拍摄过程），
  // 不新增一个字；删完要么字数是负增长、要么问题数严格变少，否则退回原文。
  // 改成功的，仍然按「文案自检：」报到 warnings，并注明这一条已经自动改过了 ——
  // 用户既能看见问题，也知道系统动过手。
  const storyRange = getStoryLength(options.storyLength);
  const repaired = repairStory(polished.analysis.story, { minChars: storyRange.min });
  const finalStory = repaired.changed ? repaired.story : polished.analysis.story;
  if (countStoryChars(finalStory) < storyRange.min) {
    warnings.push('故事短于设定的 ' + storyRange.min + ' 字下限，已保留原文，请检查或重新生成');
  }
  const finalAnalysis: PhotoAnalysis = { ...polished.analysis, story: finalStory };

  const audit = auditCopy(
    { title: finalAnalysis.title, story: finalStory },
    {
      existingTitles: options.usedTitles,
      titleRange: options.titleRange,
      titleStyle: options.titleStyle,
      // v20：用户选过短/中/长，字数区间就是硬区间 —— 上下限都交给自检判，越界按 error 上报。
      // 不传 storyLength 的调用（历史用例、预览）保持 minChars 默认 40 的 warn 语义，
      // 免得一段 46 字的范例被当成硬伤。
      ...(options.storyLength
        ? { minChars: storyRange.min, maxChars: storyRange.max, strictLength: true }
        : {}),
    },
  );

  const auditLines: string[] = [];
  const pushLine = (line: string): void => {
    if (auditLines.includes(line)) return;
    auditLines.push(line);
  };
  if (repaired.changed) {
    const note = repaired.notes.length > 0 ? repaired.notes.join('、') : '删掉不合规的句子';
    for (const issue of repaired.issues) {
      if (issue.severity !== 'error') continue;
      pushLine(`文案自检：${issue.message}（建议：${issue.suggestion}）；已自动改写：${note}`);
    }
  }
  for (const issue of audit) {
    if (issue.severity !== 'error') continue;
    pushLine(`文案自检：${issue.message}（建议：${issue.suggestion}）`);
  }
  for (const line of auditLines.slice(0, 3)) {
    warnings.push(line);
  }

  // 0.9.2（v17）：评分与「好在哪 / 还能怎么改」的语气一致性。
  // 85 分却说画面杂乱、60 分却写「无可挑剔」，读者会当场不信这段字。
  // 单独成一个前缀，不跟「文案自检」混在一起刷屏。
  for (const issue of auditCopyConsistency({
    score: finalAnalysis.score?.overall ?? null,
    whyGood: finalAnalysis.whyGood,
    improve: finalAnalysis.improve,
  })) {
    warnings.push(`评分口径：${issue.message}（建议：${issue.suggestion}）`);
  }

  // 0.9.4（v18）：一批标题排在一起像不像同一个模具印出来的。
  // 单条标题再合格，二十条都用「X 的 Y」也会读成模板 —— 这件事只有把
  // 「已经用掉的标题 + 这一条」摆在一起才数得出来。最多报 2 条：
  // 首字/尾字/骨架/长度四条一起涌出来时，用户只需先改最扎眼的两处。
  if (options.usedTitles && options.usedTitles.length > 0) {
    const batchTitleIssues = auditTitleBatch([...options.usedTitles, finalAnalysis.title]);
    for (const issue of batchTitleIssues.slice(0, 2)) {
      warnings.push(`标题重复：${issue.message}（建议：${issue.suggestion}）`);
    }
  }

  return { data: finalAnalysis, warnings };
}

export type ParsePhotoAnalysisResult =
  | { ok: true; data: PhotoAnalysis; warnings: string[] }
  | {
      ok: false;
      error: { code: 'JSON_PARSE' | 'SCHEMA_INVALID'; message: string; raw: string };
    };

function excerpt(raw: string): string {
  return raw.slice(0, RAW_EXCERPT_LIMIT);
}

/**
 * 0.8.9：被长度上限截断的回复，修完括号也只是个「半张照片」的对象 —— 少了 technique/tags/
 * mood/alt，schema 直接判不合格，整张照片白生成。这里把缺的段落补成空串，只要
 * title / story 至少有一项真的写出来了，就让这张照片过（导出版式对空块本来就会跳过）。
 */
function fillTruncatedAnalysis(parsed: unknown): { value: unknown; truncated: boolean } {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { value: parsed, truncated: false };
  }
  const obj = parsed as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const story = typeof obj.story === 'string' ? obj.story.trim() : '';
  if (!title && !story) return { value: parsed, truncated: false };
  const rawTechnique =
    obj.technique && typeof obj.technique === 'object' && !Array.isArray(obj.technique)
      ? (obj.technique as Record<string, unknown>)
      : {};
  const technique = {
    composition: '',
    lighting: '',
    color: '',
    lens: '',
    post: '',
    ...rawTechnique,
  };
  return {
    value: {
      tags: [],
      mood: '',
      alt: '',
      ...obj,
      technique,
    },
    truncated: true,
  };
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function extractJsonText(raw: string): string | null {
  let text = stripBom(raw).trim();

  const first = text.indexOf(FENCE);
  if (first !== -1) {
    const afterOpen = first + FENCE.length;
    const second = text.indexOf(FENCE, afterOpen);
    text = (second === -1 ? text.slice(afterOpen) : text.slice(afterOpen, second)).trim();
  }

  const start = text.indexOf('{');
  if (start === -1) return null;
  // 找根对象的闭合边界，忽略字符串中的括号。缺根右括号时保留整个尾部，
  // 不能退到最近一个嵌套对象的右括号，否则其后的完整字段也会被丢掉。
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/** 扫一遍已输出的 JSON 片段，返回还需要补哪些闭合符号；结构不合法时回 null。 */
function closingFor(fragment: string): string | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < fragment.length; i += 1) {
    const ch = fragment[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null;
    }
  }
  if (inString) return null;
  return stack.reverse().join('');
}

/**
 * 0.8.9：把被截断的 JSON 补成能解析的对象。
 *
 * 做法是从尾巴往前找「最后一个结构完整的位置」（引号闭合处、逗号、括号之后），
 * 在那里截断、补上闭合括号，再试一次 JSON.parse。最多回溯 400 个候选点，
 * 不会因为一段坏输出卡住。
 *
 * 只补括号、不编内容：补完还缺必填字段的话，zod 会照样判 SCHEMA_INVALID，
 * 那样用户看到的是「字段缺失」而不是「不是 JSON」，更好排查。
 */
function repairJson(text: string): unknown | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  const body = text.slice(start);

  const candidates: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        inString = false;
        candidates.push(i + 1);
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '}' || ch === ']' || ch === ',') {
      candidates.push(i + 1);
    }
  }

  const floor = Math.max(0, candidates.length - 400);
  for (let index = candidates.length - 1; index >= floor; index -= 1) {
    const head = body.slice(0, candidates[index]).replace(/,\s*$/, '');
    const closers = closingFor(head);
    if (!closers) continue;
    try {
      return JSON.parse(head + closers);
    } catch {
      /* 这个裁切点不成立，往前再试 */
    }
  }
  return null;
}

export function parsePhotoAnalysis(
  raw: string,
  options: {
    usedTitles?: string[];
    titleStyle?: TitleStyle;
    titleRange?: TitleRange;
    storyLength?: StoryLength;
  } = {},
): ParsePhotoAnalysisResult {
  const jsonText = extractJsonText(raw);
  if (!jsonText) {
    return {
      ok: false,
      error: { code: 'JSON_PARSE', message: '响应里找不到 JSON 对象', raw: excerpt(raw) },
    };
  }

  let parsed: unknown;
  let truncated = false;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    // 0.8.9：被截断的 JSON 先尝试补括号，补得回来就继续走 schema 校验
    parsed = repairJson(jsonText);
    if (parsed === null) {
      return {
        ok: false,
        error: {
          code: 'JSON_PARSE',
          message: (error as Error).message,
          raw: excerpt(raw),
        },
      };
    }
    const filled = fillTruncatedAnalysis(parsed);
    parsed = filled.value;
    truncated = filled.truncated;
  }

  const result = PhotoAnalysisSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_INVALID',
        message: result.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; '),
        raw: excerpt(raw),
      },
    };
  }

  if (!result.data.title && !result.data.story) {
    return { ok: false, error: { code: 'SCHEMA_INVALID', message: '标题和正文均为空', raw: excerpt(raw) } };
  }
  const normalized = normalizePhotoAnalysis(result.data as PhotoAnalysis, options);
  const warnings = truncated
    ? [...normalized.warnings, '模型输出被长度上限截断，这一页的拍摄手法/标签等段落可能不完整（可以重试这一张）']
    : normalized.warnings;
  return { ok: true, data: normalized.data, warnings };
}

/* ------------------------------ 单独评分解析 ------------------------------ */

const ScoreAdviceSchema = z.array(z.string()).catch([]);

const ScoreOnlySchema = z.object({
  score: ScoreSchema,
  scoreAdvice: ScoreAdviceSchema.optional(),
});

export type ParseScoreResult =
  | { ok: true; score: PhotoScore; scoreAdvice: string[] }
  | {
      ok: false;
      error: { code: 'JSON_PARSE' | 'SCHEMA_INVALID'; message: string; raw: string };
    };

/** 解析「只评分」响应：JSON → 校验 → 校准 */
export function parsePhotoScore(raw: string): ParseScoreResult {
  const jsonText = extractJsonText(raw);
  if (!jsonText) {
    return {
      ok: false,
      error: { code: 'JSON_PARSE', message: '响应里找不到 JSON 对象', raw: excerpt(raw) },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    parsed = repairJson(jsonText);
    if (parsed === null) {
      return {
        ok: false,
        error: { code: 'JSON_PARSE', message: (error as Error).message, raw: excerpt(raw) },
      };
    }
  }

  const result = ScoreOnlySchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_INVALID',
        message: result.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; '),
        raw: excerpt(raw),
      },
    };
  }

  const score = normalizePhotoScore(result.data.score);
  const advice = (result.data.scoreAdvice ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, BULLET_LIMIT)
    .map((item) => (item.length > BULLET_CHARS ? item.slice(0, BULLET_CHARS) : item));

  return { ok: true, score, scoreAdvice: advice };
}
