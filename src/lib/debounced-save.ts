// src/lib/debounced-save.ts
// 防抖落盘：编辑很频繁（章节备注、排序），每次改都写一遍存储没必要，
// 但「停手 450ms 才写」有个坑 —— 用户改完立刻点返回，定时器被卸载清掉了，
// 改动就再也不会落盘。所以这里把待写内容放在控制器里，卸载 / 切项目 / 关窗前
// 必须显式 flush() 一次（同步把 pending 写出去）。

export interface DebouncedSaver<T> {
  /** 记下最新内容并重置计时器 */
  schedule: (value: T) => void;
  /** 立刻把 pending 写掉（没有 pending 时什么都不做）；可重复调用 */
  flush: () => void;
  /** 丢弃 pending 且不写（用户明确放弃改动时才用） */
  cancel: () => void;
  hasPending: () => boolean;
}

export interface DebouncedSaverOptions<T> {
  /** 静默多久后落盘，默认 450ms */
  delayMs?: number;
  save: (value: T) => Promise<void> | void;
  /** pending 从无到有、从有到无时通知（用来显示「保存中…」） */
  onPendingChange?: (pending: boolean) => void;
  onError?: (error: unknown) => void;
}

export function createDebouncedSaver<T>(options: DebouncedSaverOptions<T>): DebouncedSaver<T> {
  const delay = options.delayMs ?? 450;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { value: T } | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  // 取出 pending 并写盘（异步），计时器一并清掉，避免同一次改动被写两遍
  const run = (): void => {
    clearTimer();
    const job = pending;
    pending = null;
    if (!job) {
      return;
    }
    void (async () => {
      try {
        await options.save(job.value);
      } catch (error) {
        options.onError?.(error);
      } finally {
        // 期间又 schedule 了的话保持「保存中」
        options.onPendingChange?.(pending !== null);
      }
    })();
  };

  return {
    schedule(value: T): void {
      const wasPending = pending !== null;
      pending = { value };
      clearTimer();
      timer = setTimeout(run, delay);
      if (!wasPending) options.onPendingChange?.(true);
    },
    flush(): void {
      run();
    },
    cancel(): void {
      clearTimer();
      const had = pending !== null;
      pending = null;
      if (had) options.onPendingChange?.(false);
    },
    hasPending(): boolean {
      return pending !== null;
    },
  };
}
