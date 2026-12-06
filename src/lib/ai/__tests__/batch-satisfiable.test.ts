import { describe, expect, it } from 'vitest';
import { buildBatchContextHint } from '../batch-context';
import { buildAnalyzePrompt } from '@/config/prompts';

describe('固定批次：约束可满足性', () => {
  it('三种起手各两张时，不把整个轮换池禁掉', () => {
    const stories = ['尾灯亮着，红色，形状折了一下。', '他把烟按在栏杆上，来回碾了两下。', '椅子上还留着体温。茶没喝完。'];
    const hint = buildBatchContextHint([...stories, ...stories]);
    expect(hint).not.toContain('这一张不许再用');
    expect(hint).toContain('以画面证据为准');
  });
  it('用户只要两字标题时，不强制三字以上或三个长度档', () => {
    const prompt = buildAnalyzePrompt({ hasImage: true, style: { titleRange: { min: 2, max: 2 }, existingTitles: ['灯下', '散场', '余温'] } });
    expect(prompt).not.toContain('这张必须 ≥3 字');
    expect(prompt).not.toContain('至少用到三个');
    expect(prompt).toContain('2–2 字');
  });
});
