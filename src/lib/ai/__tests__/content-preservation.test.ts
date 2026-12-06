import { describe, expect, it } from 'vitest';
import { polishStory, isPhotoProcess } from '@/lib/ai/polish';
import { parsePhotoAnalysis } from '@/lib/ai/schema';
import { countStoryChars, fitStoryToRange } from '@/lib/ai/story-length';

const fixture = (story: string) => ({
  title: '未熄', story,
  technique: { composition: '左侧', lighting: '窗光', color: '灰', lens: '平视', post: '自然' },
  tags: ['窗台'], mood: '安静', alt: '窗边的杯子',
});

describe('固定正文 fixture：事实与语气保真', () => {
  it.each([
    '灯灭了。她把信收进抽屉。窗台上有两只杯子。',
    '左边的人退了两步，手还搭在栏杆上。窗外有一条窄巷。',
    '门牌写着「时光书店」。他似乎有点冷，领口提得很高。',
    '画面中央的红伞压着蓝布。两个人站在伞下。',
    '牌上写着 OPEN TODAY。门只开了一半',
  ])('收尾不会机械删掉正文：%s', (story) => {
    expect(polishStory(story).story).toBe(story);
    const parsed = parsePhotoAnalysis(JSON.stringify(fixture(story)));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data.story).toBe(story);
  });

  it.each(['她把信收进抽屉。', '他退了两步。', '孩子蹲下来等妈妈。'])('普通动作不判为拍摄：%s', (text) => {
    expect(isPhotoProcess(text)).toBe(false);
  });

  it('仍识别明确的拍摄过程', () => {
    expect(isPhotoProcess('我退了两步才按下快门。')).toBe(true);
  });

  it('长度合格但没句号的末句保留', () => {
    const story = '灯灭了。窗边的杯子还在';
    expect(fitStoryToRange(story, { min: 1, max: 120 }).text).toBe(story);
  });

  it('跨句超长时不把下一句截成残句', () => {
    const story = '窗台上有两只杯子。' + '她把' + '红色的'.repeat(20) + '布包放在门口。';
    expect(fitStoryToRange(story, { min: 20, max: 40 }).text).toBe('窗台上有两只杯子。');
  });

  it('单句硬上限包含新加的句号', () => {
    const out = fitStoryToRange('𠮷'.repeat(100), { min: 10, max: 40 });
    expect(countStoryChars(out.text)).toBe(40);
    expect(out.text).not.toContain('\uFFFD');
  });

  it('短正文有明确提示但不填充', () => {
    const parsed = parsePhotoAnalysis(JSON.stringify(fixture('灯灭了。')));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.story).toBe('灯灭了。');
      expect(parsed.warnings.join('')).toContain('短于设定');
    }
  });
});

describe('固定响应 fixture：JSON 提取与空结果', () => {
  it('缺根右括号时仍保留嵌套对象后的完整字段', () => {
    const raw = JSON.stringify(fixture('窗台上有两只杯子。')).slice(0, -1);
    const parsed = parsePhotoAnalysis(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.tags).toEqual(['窗台']);
      expect(parsed.data.alt).toBe('窗边的杯子');
      expect(parsed.warnings.join('')).toContain('截断');
    }
  });

  it('忽略正文字符串中的右括号与根对象后的说明', () => {
    const raw = JSON.stringify(fixture('纸上写着 }。窗台上有两只杯子。')) + '\n说明 {结束}';
    const parsed = parsePhotoAnalysis(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data.story).toContain('}');
  });

  it('空标题空正文不能当作成功', () => {
    const parsed = parsePhotoAnalysis(JSON.stringify({ ...fixture(''), title: '' }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.code).toBe('SCHEMA_INVALID');
  });
});
