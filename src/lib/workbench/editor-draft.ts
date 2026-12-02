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
  /**
   * 自动保存失败、正在退避重试。此时 phase 仍是 pending（内容还在手里，没丢），
   * 界面可以显示「保存失败，正在重试…」而不是直接报错吓人。
   */
  retrying?: boolean;
  /** 第几次重试（1 起） */
  attempt?: number;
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

/**
 * 自动保存失败后的退避节奏：750ms → 2s → 5s。
 * IndexedDB 配额满 / 事务被中断 / 批量任务正占着库，都会让一次写入抛错；
 * 这类失败大多是暂时的，立刻把内容丢掉（旧行为）等于用户这次编辑全白做。
 */
export const EDITOR_RETRY_DELAYS_MS = [750, 2000, 5000];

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
  /** 写失败后等待重试的内容（不会丢，flush / 下一次 schedule 都会再试） */
  let retryAnalysis: PhotoAnalysis | null = null;
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  /** 写任务结束时确认当前在写的还是不是这一份（异步期间可能已被替换） */
  const isCurrentWrite = (token: { key: string }): boolean => {
    const current: { key: string } | null = inFlight;
    return current !== null && current.key === token.key;
  };

  const emit = (next: EditorSaveState): void => {
    state = next;
    if (!disposed) options.onStateChange?.(state);
  };

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  /**
   * `silentFailure`：自动保存用。失败时不要先报 error 再报「正在重试」，
   * 由 autoWrite 统一决定界面状态；手动保存（persist）则如实抛给调用方。
   */
  const write = (
    analysis: PhotoAnalysis,
    force: boolean,
    silentFailure = false,
  ): Promise<Result | undefined> => {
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
        () => write(analysis, force, silentFailure),
        () => write(analysis, force, silentFailure),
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
        retryAttempt = 0;
        retryAnalysis = null;
        clearRetry();
        emit({ phase: 'saved', savedAt });
        return result;
      } catch (error) {
        if (!silentFailure) emit({ phase: 'error', savedAt });
        options.onError?.(error);
        throw error;
      } finally {
        if (isCurrentWrite(token)) inFlight = null;
      }
    })();

    inFlight = { key, promise };
    return promise;
  };

  /**
   * 自动保存一次。失败时**把内容放回 pending** 并按 750ms→2s→5s 退避重试，
   * 期间状态是 pending + retrying（界面显示「保存失败，正在重试」）。
   * 三次都失败才把 phase 置 error，内容仍留在 retryAnalysis 里等下一次 flush/schedule。
   */
  const autoWrite = async (analysis: PhotoAnalysis): Promise<void> => {
    pendingKey = null;
    pendingAnalysis = null;
    try {
      await write(analysis, false, true);
    } catch (error) {
      if (disposed) return;
      // 已经是库里的值（比如重试期间用户又改回去了）就不用再写
      if (analysisKey(analysis) === persistedKey) {
        retryAnalysis = null;
        clearRetry();
        emit({ phase: 'saved', savedAt });
        return;
      }
      retryAnalysis = analysis;
      const key = analysisKey(analysis);
      pendingKey = key;
      pendingAnalysis = analysis;

      if (retryAttempt >= EDITOR_RETRY_DELAYS_MS.length) {
        emit({ phase: 'error', savedAt, attempt: retryAttempt });
        options.onError?.(error);
        return;
      }
      const wait = EDITOR_RETRY_DELAYS_MS[retryAttempt];
      retryAttempt += 1;
      emit({ phase: 'pending', savedAt, retrying: true, attempt: retryAttempt });
      clearRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (disposed) return;
        const again = retryAnalysis;
        if (again === null) return;
        void autoWrite(again);
      }, wait);
    }
  };

  const debounced: DebouncedSaver<PhotoAnalysis> = createDebouncedSaver({
    delayMs: delay,
    save: async (analysis) => {
      // 失败由 autoWrite 接管（放回 pending 并退避重试），这里不会再抛
      await autoWrite(analysis);
    },
  });

  const flush = (): void => {
    // 还有失败待重试的内容：flush 的意思就是「现在就再试一次」
    if (retryAnalysis !== null) {
      clearRetry();
      const again = retryAnalysis;
      void autoWrite(again);
      return;
    }
    debounced.flush();
  };

  const schedule = (analysis: PhotoAnalysis): void => {
    if (disposed) return;
    const key = analysisKey(analysis);

    if (inFlight !== null && inFlight.key === key) return;
    if (key === persistedKey) {
      // 改回了已落盘的值：撤掉待写任务，别把中间值写回去
      if (pendingKey !== null || retryAnalysis !== null) {
        debounced.cancel();
        clearRetry();
        pendingKey = null;
        pendingAnalysis = null;
        retryAnalysis = null;
        emit({ phase: savedAt ? 'saved' : 'idle', savedAt });
      }
      return;
    }
    if (key === pendingKey && retryAnalysis === null) return;

    // 新内容进来：作废上一轮失败重试的内容与退避计数
    if (retryAnalysis !== null) {
      clearRetry();
      retryAnalysis = null;
      retryAttempt = 0;
    }

    pendingKey = key;
    pendingAnalysis = analysis;
    emit({ phase: 'pending', savedAt });
    debounced.schedule(analysis);
  };

  const persist = (
    analysis: PhotoAnalysis,
    persistOptions?: { force?: boolean },
  ): Promise<Result | undefined> => {
    // 手动写入优先：丢掉排队中的自动保存与重试，免得它稍后用旧内容回写
    debounced.cancel();
    clearRetry();
    pendingKey = null;
    pendingAnalysis = null;
    retryAnalysis = null;
    return write(analysis, persistOptions?.force === true);
  };

  const dispose = (): void => {
    // 先 flush 再置 disposed：flush 之后才开始的那次写入不会再回调状态
    clearRetry();
    const retry = retryAnalysis;
    retryAnalysis = null;
    debounced.flush();
    // 关面板时手里还有一份没写进去的失败内容：再搏一次，成败都不再动 UI
    if (retry !== null) void write(retry, true, true).catch(() => undefined);
    disposed = true;
    pendingKey = null;
    pendingAnalysis = null;
  };

  return {
    schedule,
    persist,
    flush,
    hasPending: () => pendingAnalysis !== null || retryAnalysis !== null,
    dispose,
    getState: () => state,
  };
}
