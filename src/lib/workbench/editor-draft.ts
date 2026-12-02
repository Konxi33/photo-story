import type { PhotoAnalysis, Technique } from '@/types/domain';

import { createDebouncedSaver, type DebouncedSaver } from '@/lib/debounced-save';

/** 编辑面板里十个可编辑的文本项（评分、拍摄参数、建议不可编辑，原样带回） */
export interface EditorDraft {
  title: string;
  story: string;
  composition: string;
  lighting: string;
  color: string;
  lens: string;
  post: string;
  tagsText: string;
  mood: string;
  alt: string;
}

/** 从分析结果取出十项文本；还没有分析时给空草稿 */
export function draftFromAnalysis(analysis: PhotoAnalysis | undefined): EditorDraft {
  const technique = analysis?.technique;
  return {
    title: analysis?.title ?? '',
    story: analysis?.story ?? '',
    composition: technique?.composition ?? '',
    lighting: technique?.lighting ?? '',
    color: technique?.color ?? '',
    lens: technique?.lens ?? '',
    post: technique?.post ?? '',
    tagsText: (analysis?.tags ?? []).join('，'),
    mood: analysis?.mood ?? '',
    alt: analysis?.alt ?? '',
  };
}

/** 标签输入框按中英文逗号拆开，去掉空白与空项 */
export function parseTagList(text: string): string[] {
  return text
    .split(/[，,]/)
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

/**
 * 草稿还原成分析结果。
 * 先展开 base，所以 params / score / scoreAdvice / whyGood / improve / imitate 都原样保留，
 * 只覆盖十项可编辑文字 —— 旧保存逻辑只带回四个字段，一点点开「保存」就把评分冲掉了。
 */
export function draftToAnalysis(draft: EditorDraft, base?: PhotoAnalysis): PhotoAnalysis {
  const technique: Technique = {
    composition: draft.composition.trim(),
    lighting: draft.lighting.trim(),
    color: draft.color.trim(),
    lens: draft.lens.trim(),
    post: draft.post.trim(),
  };
  return {
    ...base,
    title: draft.title.trim(),
    story: draft.story.trim(),
    technique,
    tags: parseTagList(draft.tagsText),
    mood: draft.mood.trim(),
    alt: draft.alt.trim(),
  };
}

/** 稳定序列化：对象键顺序不同也算同一份内容，用来判断「和上次落盘的是不是一样」 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      sorted[key] = stableValue(record[key]);
    }
    return sorted;
  }
  return value;
}

/** 内容指纹：只用来比对，不落库 */
export function analysisKey(analysis: PhotoAnalysis): string {
  return JSON.stringify(stableValue(analysis));
}

export type EditorSavePhase = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export interface EditorSaveState {
  phase: EditorSavePhase;
  savedAt: number | null;
}

export interface EditorDraftSaverOptions<Result = void> {
  /** 打开面板时库里的内容：和它一致就不写，读回来的值不会触发一轮保存 */
  initial?: PhotoAnalysis;
  /** 实际落库：组件里是 PhotoRepository.update(photoId, ...) */
  save: (analysis: PhotoAnalysis) => Promise<Result> | Result;
  /** 防抖时长；用户停手这么久才写 */
  delayMs?: number;
  /** 状态变化（pending / saving / saved / error） */
  onStateChange?: (state: EditorSaveState) => void;
  /** 静默自动保存失败时的回调（persist 失败另外还会 reject 给调用方） */
  onError?: (error: unknown) => void;
}

export interface EditorDraftSaver<Result = void> {
  /** 内容变了：防抖后写；和上次落盘相同则什么都不做 */
  schedule: (analysis: PhotoAnalysis) => void;
  /** 立刻写（重新生成结果 / 点「保存」）；force 时即使没改也写 */
  persist: (analysis: PhotoAnalysis, options?: { force?: boolean }) => Promise<Result | undefined>;
  /** 关闭面板前把还没到时间的改动写掉 */
  flush: () => void;
  hasPending: () => boolean;
  /** 卸载时调用：flush 一次，之后不再回调状态（cleanup 里不能 setState） */
  dispose: () => void;
  getState: () => EditorSaveState;
}

export const EDITOR_AUTOSAVE_DELAY_MS = 750;

export function createEditorDraftSaver<Result = void>(
  options: EditorDraftSaverOptions<Result>,
): EditorDraftSaver<Result> {
  const delay = options.delayMs ?? EDITOR_AUTOSAVE_DELAY_MS;

  let state: EditorSaveState = { phase: 'idle', savedAt: null };
  let disposed = false;
  let savedAt: number | null = null;
  let persistedKey: string | null =
    options.initial === undefined ? null : analysisKey(options.initial);
  let lastResult: Result | undefined;
  let pendingKey: string | null = null;
  let pendingAnalysis: PhotoAnalysis | null = null;
  let inFlight: { key: string; promise: Promise<Result | undefined> } | null = null;

  /** 写任务结束时确认当前在写的还是不是这一份（异步期间可能已被替换） */
  const isCurrentWrite = (token: { key: string }): boolean => {
    const current: { key: string } | null = inFlight;
    return current !== null && current.key === token.key;
  };

  const emit = (next: EditorSaveState): void => {
    state = next;
    if (!disposed) options.onStateChange?.(state);
  };

  const write = (analysis: PhotoAnalysis, force: boolean): Promise<Result | undefined> => {
    const key = analysisKey(analysis);
    const running: {
      key: string;
      promise: Promise<Result | undefined>;
    } | null = inFlight;

    // 同一份内容正在写：直接复用，不要并发写两遍
    if (running) {
      if (running.key === key) return running.promise;
      // 正在写旧内容：等它结束再评估新内容（不丢最新一次改动）
      return running.promise.then(
        () => write(analysis, force),
        () => write(analysis, force),
      );
    }

    if (!force && key === persistedKey) return Promise.resolve(lastResult);

    emit({ phase: 'saving', savedAt });
    const token = { key };
    const promise = (async (): Promise<Result | undefined> => {
      try {
        const result = await options.save(analysis);
        persistedKey = key;
        lastResult = result;
        savedAt = Date.now();
        emit({ phase: 'saved', savedAt });
        return result;
      } catch (error) {
        emit({ phase: 'error', savedAt });
        options.onError?.(error);
        throw error;
      } finally {
        if (isCurrentWrite(token)) inFlight = null;
      }
    })();

    inFlight = { key, promise };
    return promise;
  };

  const debounced: DebouncedSaver<PhotoAnalysis> = createDebouncedSaver({
    delayMs: delay,
    save: async (analysis) => {
      pendingKey = null;
      pendingAnalysis = null;
      try {
        await write(analysis, false);
      } catch (error) {
        // 静默保存失败不打断编辑：状态行会显示「自动保存失败」，下一次改动会重试
        options.onError?.(error);
      }
    },
  });

  const flush = (): void => {
    debounced.flush();
  };

  const schedule = (analysis: PhotoAnalysis): void => {
    if (disposed) return;
    const key = analysisKey(analysis);

    if (inFlight !== null && inFlight.key === key) return;
    if (key === persistedKey) {
      // 改回了已落盘的值：撤掉待写任务，别把中间值写回去
      if (pendingKey !== null) {
        debounced.cancel();
        pendingKey = null;
        pendingAnalysis = null;
        emit({ phase: savedAt ? 'saved' : 'idle', savedAt });
      }
      return;
    }
    if (key === pendingKey) return;

    pendingKey = key;
    pendingAnalysis = analysis;
    emit({ phase: 'pending', savedAt });
    debounced.schedule(analysis);
  };

  const persist = (
    analysis: PhotoAnalysis,
    persistOptions?: { force?: boolean },
  ): Promise<Result | undefined> => {
    // 手动写入优先：丢掉排队中的自动保存，免得它稍后用旧内容回写
    if (pendingKey !== null) {
      debounced.cancel();
      pendingKey = null;
      pendingAnalysis = null;
    }
    return write(analysis, persistOptions?.force === true);
  };

  const dispose = (): void => {
    // 先 flush 再置 disposed：flush 之后才开始的那次写入不会再回调状态
    debounced.flush();
    disposed = true;
    pendingKey = null;
    pendingAnalysis = null;
  };

  return {
    schedule,
    persist,
    flush,
    hasPending: () => pendingAnalysis !== null,
    dispose,
    getState: () => state,
  };
}
