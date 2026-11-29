// src/lib/ai/__tests__/story-length.test.ts
// 0.8.5：故事长度设置必须真的生效（用户：「那个故事长度的字数好像也没有用」）。

import { describe, expect, it } from 'vitest';

import { countStoryChars, fitStoryToRange } from '@/lib/ai/story-length';

const sentence = (n: number) => '雨从傍晚开始下，'.padEnd(n, '像');

describe('countStoryChars', () => {
  it('按字计数，空格不算', () => {
    expect(countStoryChars('雨 停 了')).toBe(3);
    expect(countStoryChars('無題 No.04')).toBe(7);
  });
});

describe('fitStoryToRange', () => {
  it('短的故事原样返回', () => {
    const text = '雨停了。屋檐还在滴水。';
    const out = fitStoryToRange(text, { min: 1, max: 100 });
    expect(out.text).toBe(text);
    expect(out.trimmed).toBe(false);
  });

  it('超上限按整句裁，不留半句', () => {
    const text = '雨从傍晚开始下。面馆的灯先亮了。门口的塑料椅翻着。街对面有人在收摊。巷子里传来收音机的声音。';
    const out = fitStoryToRange(text, { min: 20, max: 40 });
    expect(out.trimmed).toBe(true);
    expect(countStoryChars(out.text)).toBeLessThanOrEqual(40);
    // 一定是完整的句子结尾
    expect(/[。！？…]$/.test(out.text)).toBe(true);
    // 没被切掉一半的句子
    expect(text.startsWith(out.text)).toBe(true);
  });

  it('单句超长时在逗号处下刀', () => {
    const text = sentence(140) + '。';
    const out = fitStoryToRange(text, { min: 20, max: 40 });
    expect(countStoryChars(out.text)).toBeLessThanOrEqual(41);
    expect(/[。，]$/.test(out.text)).toBe(true);
  });

  it('低于下限不硬撑，只标 short', () => {
    const out = fitStoryToRange('雨停了。', { min: 80, max: 120 });
    expect(out.text).toBe('雨停了。');
    expect(out.short).toBe(true);
    expect(out.trimmed).toBe(false);
  });

  it('落在区间内不动', () => {
    const text = sentence(60) + '。';
    const out = fitStoryToRange(text, { min: 40, max: 120 });
    expect(out.text).toBe(text);
    expect(out.trimmed).toBe(false);
    expect(out.short).toBe(false);
  });
});
