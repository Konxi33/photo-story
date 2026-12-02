// src/lib/workbench/__tests__/editor-draft.test.ts
// 0.8.9：编辑面板关掉不丢改动 —— 草稿映射 + 自动落盘器的回归。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EDITOR_RETRY_DELAYS_MS,
  analysisKey,
  createEditorDraftSaver,
  draftFromAnalysis,
  draftToAnalysis,
  parseTagList,
} from '@/lib/workbench/editor-draft';
import type { PhotoAnalysis } from '@/types/domain';

function analysis(overrides: Partial<PhotoAnalysis> = {}): PhotoAnalysis {
  return {
    title: '雨停之前',
    story: '雨停之前，巷口的灯还亮着。',
    technique: {
      composition: '三分法',
      lighting: '侧逆光',
      color: '青灰',
      lens: '35mm',
      post: '低饱和',
    },
    tags: ['雨', '巷口'],
    mood: '安静',
    alt: '雨后的巷口',
    ...overrides,
  };
}

describe('编辑面板草稿 ↔ 分析', () => {
  it('没有分析时得到空草稿，不会凭空造内容', () => {
    const draft = draftFromAnalysis(undefined);
    expect(Object.values(draft).every((value) => value === '')).toBe(true);
    expect(draftToAnalysis(draft).title).toBe('');
  });

  it('草稿回到分析：只改十项文字，评分 / 拍摄参数 / 建议原样保留', () => {
    const base = analysis({
      params: {
        focalLength: '35mm',
        aperture: 'f/1.8',
        shutter: '1/125s',
        iso: 'ISO 400',
        colorGrade: '偏冷',
      },
      score: {
        overall: 82,
        breakdown: {
          composition: 84,
          lighting: 80,
          color: 82,
          subject: 83,
          timing: 81,
          technique: 79,
        },
      },
      whyGood: ['光线干净'],
      improve: ['再等半秒'],
      imitate: ['低机位'],
    });

    const next = draftToAnalysis({ ...draftFromAnalysis(base), title: '  新标题  ' }, base);

    expect(next.title).toBe('新标题');
    expect(next.story).toBe(base.story);
    expect(next.tags).toEqual(['雨', '巷口']);
    expect(next.params).toEqual(base.params);
    expect(next.score).toEqual(base.score);
    expect(next.whyGood).toEqual(['光线干净']);
    expect(next.improve).toEqual(['再等半秒']);
    expect(next.imitate).toEqual(['低机位']);
  });

  it('标签按中英文逗号拆分，去空白和空项', () => {
    expect(parseTagList('晨雾， 归途,安静, ,')).toEqual(['晨雾', '归途', '安静']);
  });

  it('内容指纹与对象键顺序无关', () => {
    const a = analysis();
    const b: PhotoAnalysis = {
      alt: a.alt,
      mood: a.mood,
      tags: [...a.tags],
      technique: {
        post: a.technique.post,
        lens: a.technique.lens,
        color: a.technique.color,
        lighting: a.technique.lighting,
        composition: a.technique.composition,
      },
      story: a.story,
      title: a.title,
    };

    expect(analysisKey(b)).toBe(analysisKey(a));
    expect(analysisKey({ ...a, title: '改一下' })).not.toBe(analysisKey(a));
  });
});

describe('编辑面板自动落盘', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('改完停手 750ms 自动写回', async () => {
    const save = vi.fn(async () => undefined);
    const initial = analysis();
    const saver = createEditorDraftSaver({ initial, save });
    const edited = analysis({ title: '雨停之后' });

    saver.schedule(edited);
    expect(save).not.toHaveBeenCalled();
    expect(saver.getState().phase).toBe('pending');

    await vi.advanceTimersByTimeAsync(750);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(edited);
    expect(saver.getState().phase).toBe('saved');
  });

  it('打开面板没改内容就不写库（读回来的值不再触发保存）', async () => {
    const save = vi.fn(async () => undefined);
    const initial = analysis();
    const saver = createEditorDraftSaver({ initial, save });

    // 组件挂载时会把库里内容规整一遍再 schedule，和 initial 是同一份
    saver.schedule(draftToAnalysis(draftFromAnalysis(initial), initial));
    await vi.advanceTimersByTimeAsync(2000);

    expect(save).not.toHaveBeenCalled();
  });

  it('重新生成的结果用 persist 立刻写，不等防抖', async () => {
    const save = vi.fn(async () => undefined);
    const saver = createEditorDraftSaver({ initial: analysis(), save });
    const generated = analysis({ title: '新生成' });

    await saver.persist(generated);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(generated);

    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('关闭前 flush 把还没到时间的改动写掉', () => {
    const save = vi.fn(async () => undefined);
    const saver = createEditorDraftSaver({ initial: analysis(), save });
    const edited = analysis({ title: '关之前改的' });

    saver.schedule(edited);
    expect(saver.hasPending()).toBe(true);

    saver.flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(edited);
  });

  it('同一份内容只写一次（重复 schedule / persist 都去重）', async () => {
    const save = vi.fn(async () => undefined);
    const saver = createEditorDraftSaver({ initial: analysis(), save });
    const edited = analysis({ title: '只写一次' });

    saver.schedule(edited);
    saver.schedule(edited);
    await vi.advanceTimersByTimeAsync(750);
    expect(save).toHaveBeenCalledTimes(1);

    await saver.persist(edited);
    expect(save).toHaveBeenCalledTimes(1);

    // 「保存」按钮仍保留立即落库语义
    await saver.persist(edited, { force: true });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('改回原值会撤掉中间值的待写任务，不会把旧内容回写', async () => {
    const save = vi.fn(async () => undefined);
    const initial = analysis();
    const saver = createEditorDraftSaver({ initial, save });

    saver.schedule(analysis({ title: '中间值' }));
    saver.schedule(initial);
    await vi.advanceTimersByTimeAsync(2000);

    expect(save).not.toHaveBeenCalled();
    expect(saver.getState().phase).toBe('idle');
  });

  it('两张照片各自保存，互不串数据', () => {
    const calls: Array<[string, string]> = [];
    const a = analysis({ title: '照片 A' });
    const b = analysis({ title: '照片 B' });

    const saverA = createEditorDraftSaver({
      initial: a,
      save: (next) => {
        calls.push(['a', next.title]);
      },
    });
    const saverB = createEditorDraftSaver({
      initial: b,
      save: (next) => {
        calls.push(['b', next.title]);
      },
    });

    saverA.schedule({ ...a, title: '照片 A 改' });
    saverB.schedule({ ...b, title: '照片 B 改' });

    saverA.dispose();
    saverB.flush();

    expect(calls).toEqual([
      ['a', '照片 A 改'],
      ['b', '照片 B 改'],
    ]);
  });

  it('dispose 会 flush，且之后不再通知状态（卸载时不 setState）', async () => {
    const states: string[] = [];
    const save = vi.fn(async () => undefined);
    const saver = createEditorDraftSaver({
      initial: analysis(),
      save,
      onStateChange: (state) => states.push(state.phase),
    });
    const edited = analysis({ title: '离开前改的' });

    saver.schedule(edited);
    expect(states).toEqual(['pending']);

    // 卸载时 flush：flush 本身会先发一次 saving，之后 saved 就不再回调（cleanup 里不 setState）
    saver.dispose();

    expect(save).toHaveBeenCalledWith(edited);
    expect(states).toEqual(['pending', 'saving']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(states).toEqual(['pending', 'saving']);
    expect(saver.getState().phase).toBe('saved');
  });

  it('写失败进入 error，persist 把错误抛给调用方', async () => {
    const onError = vi.fn();
    const saver = createEditorDraftSaver({
      initial: analysis(),
      save: async () => {
        throw new Error('配额满了');
      },
      onError,
    });

    await expect(saver.persist(analysis({ title: '写不进去' }))).rejects.toThrow('配额满了');

    expect(onError).toHaveBeenCalledTimes(1);
    expect(saver.getState().phase).toBe('error');
  });

  it('自动保存失败不丢内容：内容留在手里并按退避重试，成功后恢复正常', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const saved: string[] = [];
    const states: Array<{ phase: string; retrying?: boolean }> = [];
    const saver = createEditorDraftSaver({
      delayMs: 10,
      initial: analysis(),
      save: async (next) => {
        attempts += 1;
        // 前两次失败（模拟配额满 / 事务中断），第三次成功
        if (attempts <= 2) throw new Error('配额满了');
        saved.push(next.title);
      },
      onStateChange: (state) => states.push({ phase: state.phase, retrying: state.retrying }),
    });

    const edited = analysis({ title: '雨停之后' });
    saver.schedule(edited);
    await vi.advanceTimersByTimeAsync(20);
    expect(saver.getState().phase).toBe('pending');
    expect(saver.hasPending()).toBe(true);

    // 第一次退避后重试
    await vi.advanceTimersByTimeAsync(EDITOR_RETRY_DELAYS_MS[0] + 20);
    expect(saver.getState().phase).toBe('pending');

    // 第二次退避后重试 —— 这次成功
    await vi.advanceTimersByTimeAsync(EDITOR_RETRY_DELAYS_MS[1] + 20);
    expect(saver.getState().phase).toBe('saved');
    expect(saved).toEqual(['雨停之后']);
    expect(saver.hasPending()).toBe(false);
    expect(states.some((s) => s.retrying === true)).toBe(true);
  });

  it('三次退避都失败才报 error，内容仍留在 pending 里等 flush', async () => {
    vi.useFakeTimers();
    const saver = createEditorDraftSaver({
      delayMs: 10,
      initial: analysis(),
      save: async () => {
        throw new Error('一直写不进去');
      },
      onError: () => undefined,
    });

    saver.schedule(analysis({ title: '怎么都写不进去' }));
    await vi.advanceTimersByTimeAsync(20);
    for (const wait of EDITOR_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(wait + 20);
    }

    expect(saver.getState().phase).toBe('error');
    // 关键：内容没有丢，关面板前 flush 还能再搏一次
    expect(saver.hasPending()).toBe(true);
  });
});
