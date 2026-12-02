// src/lib/__tests__/debounced-save.test.ts
// 回归：改完章节备注 450ms 内点返回，改动不能丢。
// 以前 persist() 只 setTimeout，卸载 cleanup 清掉定时器就再也不写了。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDebouncedSaver } from '@/lib/debounced-save';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('防抖落盘', () => {
  it('停手 450ms 后写一次', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createDebouncedSaver({ save });

    saver.schedule('v1');
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(450);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('v1');
  });

  it('连续输入只写最后一次（防抖，不是节流）', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createDebouncedSaver({ save });

    saver.schedule('a');
    await vi.advanceTimersByTimeAsync(300);
    saver.schedule('ab');
    await vi.advanceTimersByTimeAsync(300);
    saver.schedule('abc');
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(450);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('abc');
  });

  it('flush() 立即写掉 pending（模拟卸载 / 点返回）', () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createDebouncedSaver({ save });

    saver.schedule('改了一笔');
    expect(saver.hasPending()).toBe(true);

    saver.flush(); // 卸载时同步冲刷

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('改了一笔');
    expect(saver.hasPending()).toBe(false);
  });

  it('flush 之后原来的定时器不会再写第二遍', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createDebouncedSaver({ save });

    saver.schedule('v1');
    saver.flush();
    await vi.advanceTimersByTimeAsync(2000);

    expect(save).toHaveBeenCalledTimes(1);
  });

  it('没有 pending 时 flush 不写、不报错（卸载普遍会调用）', () => {
    const save = vi.fn();
    const saver = createDebouncedSaver({ save });

    saver.flush();
    saver.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it('cancel() 丢弃改动，定时器也不再写', async () => {
    const save = vi.fn();
    const saver = createDebouncedSaver({ save });

    saver.schedule('v1');
    saver.cancel();
    await vi.advanceTimersByTimeAsync(1000);

    expect(save).not.toHaveBeenCalled();
    expect(saver.hasPending()).toBe(false);
  });

  it('写失败走 onError，pending 状态复位', async () => {
    const onError = vi.fn();
    const onPendingChange = vi.fn();
    const saver = createDebouncedSaver({
      save: () => Promise.reject(new Error('配额满了')),
      onError,
      onPendingChange,
    });

    saver.schedule('v1');
    expect(onPendingChange).toHaveBeenLastCalledWith(true);

    saver.flush();
    await vi.advanceTimersByTimeAsync(0);

    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as Error).message).toBe('配额满了');
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it('默认延时就是 450ms', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createDebouncedSaver({ save });

    saver.schedule('v');
    await vi.advanceTimersByTimeAsync(449);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
