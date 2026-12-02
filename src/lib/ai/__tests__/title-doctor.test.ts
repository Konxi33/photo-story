// src/lib/ai/__tests__/title-doctor.test.ts
// 这一层是确定性的，所以能钉住 —— 提示词的效果没法单测，但「交付给用户的这一行字」可以。
//
// 0.9.0 的主线：命名法从十种收成五种（scene / state / relation / moment / symbol），
// 并且新增一条判据 looksLikeDashTemplate —— 用户那本画册里有 12 条「广州塔—立交桥」
// 式的破折号模板，一条条单看像展览名，竖排开就是目录索引。这条规则只治破折号，
// **不**重新加回「句式用满三次就机械重写」那条（它才是「人机感」的元凶）。
import { describe, expect, it } from 'vitest';

import { TITLE_RANGES, clampTitleRange } from '@/config/styles';
import {
  countTitleShapes,
  dashTemplateShare,
  fitTitleToRange,
  looksBland,
  looksLikeClause,
  looksLikeDashTemplate,
  looksLikeSerial,
  refineTitle,
  shapeOf,
} from '@/lib/ai/title-doctor';
import { normalizePhotoAnalysis } from '@/lib/ai/schema';
import type { PhotoAnalysis } from '@/types/domain';

const analysis = (patch: Partial<PhotoAnalysis>): PhotoAnalysis => ({
  title: '盐',
  story: '桌上放着一袋盐，袋口没系。',
  mood: '安静',
  alt: '一袋开封的盐',
  tags: ['静物'],
  whyGood: [],
  improve: [],
  imitate: [],
  params: {
    focalLength: '35mm',
    aperture: 'f/2.8',
    shutter: '1/125s',
    iso: 'ISO 200',
    colorGrade: '偏冷',
  },
  technique: {
    composition: '居中',
    lighting: '侧目',
    color: '低饱和',
    lens: '35mm',
    post: '轻微压暗',
  },
  ...patch,
});

/** 用户那本画册里真实出现过的坏标题 */
const BAD_TITLES = [
  '熄火之后',
  '尚未熄火',
  '望楼人',
  '站在圆里',
  '山路—No.1',
  '广州塔—立交桥',
  '汉阳—夜',
  '104—起跑',
  '楼—水',
  '8lcz',
  '楼—灯',
  '街—灯',
  '屋顶—灯',
  '桥—灯',
];

/** 这批坏标题配的正文（有地点、有时刻、有物件、有动作） */
const BAD_STORY = '夜里两点，青石桥的桥头停着一辆熄了火的车，车灯还亮着，雾还没散。';

describe('句式判定', () => {
  it('认出赛事命名的几种句式', () => {
    expect(shapeOf('无题 No.04')).toBe('numbered');
    expect(shapeOf('青石桥，清晨五点')).toBe('place');
    expect(shapeOf('椅子与雨')).toBe('parallel');
    expect(shapeOf('盐')).toBe('single');
  });

  it('判出「散文半句」这类句子感标题', () => {
    expect(looksLikeClause('刚拧干的抹布')).toBe(true);
    expect(looksLikeClause('压着它的还是那块')).toBe(true);
    expect(looksLikeClause('它停在第三级台阶上')).toBe(true);
    expect(looksLikeClause('雨把牌子洗得发白')).toBe(true);
    expect(looksLikeClause('北岸，雨把牌子洗得发白')).toBe(true);
  });

  it('不误伤本来就成立的短标题与专名', () => {
    expect(looksLikeClause('盐')).toBe(false);
    expect(looksLikeClause('老张的船')).toBe(false);
    expect(looksLikeClause('无题 No.04')).toBe(false);
    expect(looksLikeClause('青石桥，清晨五点')).toBe(false);
  });

  it('统计一批标题的句式', () => {
    const counts = countTitleShapes(['盐', '灯', '无题 No.01', '椅子与雨']);
    expect(counts.single).toBe(2);
    expect(counts.numbered).toBe(1);
    expect(counts.parallel).toBe(1);
  });

  it('认出空的套话标题', () => {
    expect(looksBland('时光的痕迹')).toBe(true);
    expect(looksBland('光影之间')).toBe(true);
    expect(looksBland('岁月的温柔')).toBe(true);
    expect(looksBland('城市的呼吸')).toBe(true);
  });

  it('不把好标题当套话（这条最要紧，误判会把对的改坏）', () => {
    expect(looksBland('盐')).toBe(false);
    expect(looksBland('老张的船')).toBe(false);
    expect(looksBland('青石桥，清晨五点')).toBe(false);
    expect(looksBland('乳汁与肌肉')).toBe(false);
  });
});

describe('破折号模板（0.9.0 新增）', () => {
  it('「地名—名词」「地名—No.N」判得出来', () => {
    for (const bad of ['广州塔—立交桥', '山路—No.1', '楼—水', '汉阳—夜里', '屋顶—灯', '桥—灯']) {
      expect(looksLikeDashTemplate(bad), bad).toBe(true);
    }
  });

  it('正常的名字不误伤', () => {
    for (const good of ['青石桥，清晨五点', '乳汁与肌肉', '无题 No.07', '离开栖息处', '绝望', '1987—2001']) {
      expect(looksLikeDashTemplate(good), good).toBe(false);
    }
  });

  it('没有破折号的编号写法不算模板', () => {
    expect(looksLikeDashTemplate('无题 No.07')).toBe(false);
    expect(looksLikeDashTemplate('习作 03')).toBe(false);
  });

  it('带谓词的两段（真的在写动作）不算模板', () => {
    expect(looksLikeDashTemplate('进站—发车')).toBe(false);
    expect(looksLikeDashTemplate('熄火之后')).toBe(false);
  });

  it('一批标题的模板占比', () => {
    expect(dashTemplateShare([])).toBe(0);
    expect(dashTemplateShare(['盐', '绝望'])).toBe(0);
    expect(dashTemplateShare(['楼—水', '桥—灯'])).toBe(1);
    expect(dashTemplateShare(['楼—水', '盐', '桥—灯', '绝望'])).toBe(0.5);
  });
});

describe('把句子换成五种命名法标题', () => {
  it('scene：地名与时刻拼成「地点，时刻」', () => {
    const out = refineTitle('雨把牌子洗得发白', {
      story: '青石桥的桥头，清晨五点半，雾还没散。',
      style: 'scene',
      range: { min: 2, max: 10 },
    });
    expect(out.title).toBe('桥头，清晨');
    expect(out.note).toContain('句子');
  });

  it('state：取正文里最具体的那一个处境词', () => {
    const out = refineTitle('雨把牌子洗得发白', {
      story: '末班车已经走了，渡口只剩最后一班船在等。',
      style: 'state',
      range: { min: 2, max: 10 },
    });
    expect(out.title).not.toContain('雨把');
    expect(looksLikeClause(out.title)).toBe(false);
    expect(out.note).not.toBeNull();
  });

  it('relation：两件事并置，用「与」而不是破折号', () => {
    const out = refineTitle('雨把牌子洗得发白', {
      story: '椅子放在门口，雨落在上面，墙边还有一盏灯。',
      style: 'relation',
      range: { min: 2, max: 12 },
    });
    expect(out.title.includes('与')).toBe(true);
    expect(out.title.includes('—')).toBe(false);
  });

  it('moment：短动宾，收在那件正在变的东西上', () => {
    const out = refineTitle('雨把牌子洗得发白', {
      story: '深夜的车站，车刚熄火，车灯还亮着。',
      style: 'moment',
      range: { min: 2, max: 8 },
    });
    expect(out.title).toContain('熄火');
    expect(looksLikeDashTemplate(out.title)).toBe(false);
  });

  it('symbol：凑不出构件时退到编号，编号永远成立', () => {
    const out = refineTitle('它在那里停了很久', {
      story: '一段没有可用名词的描述。',
      style: 'symbol',
      range: { min: 2, max: 12 },
      index: 7,
    });
    expect(out.title).toBe('无题 No.07');
  });

  // 0.9.0：原来那条「同一种句式用满三次就换一种」的规则是删掉的，别加回来。
  // 用户选的命名法本来就要求整批统一；机械重写只会全变成同一个模子。
  it('两段式用满两张后只去掉逗号，不换掉命名法', () => {
    const out = refineTitle('码头，凌晨', {
      story: '码头上立着一根铁皮杆，雨落在上面。',
      style: 'scene',
      range: { min: 2, max: 10 },
      existingTitles: ['北岸，十一月', '七楼，雨后', '青石桥，清晨五点'],
    });
    // 0.8.9：这批已经有三张「A，B」两段式，第四张会被收回成单个名字（保留原词）
    expect(out.title).toBe('码头');
    expect(out.note).toContain('两段式');
  });

  it('超长的标题按范围截短', () => {
    const out = refineTitle('道路中隐藏的秘密在很远的地方', {
      story: '一条路。',
      style: 'state',
      range: { min: 2, max: 6 },
    });
    expect(out.title.length).toBeLessThanOrEqual(6);
  });

  it('正常的短标题原样放行，不要动它', () => {
    const out = refineTitle('盐', {
      story: '……',
      style: 'scene',
      range: { min: 1, max: 8 },
    });
    expect(out.title).toBe('盐');
    expect(out.note).toBeNull();
  });
});

describe('那 14 条真实的坏标题必须被治好', () => {
  it.each(BAD_TITLES)('%s', (bad) => {
    const out = refineTitle(bad, {
      story: BAD_STORY,
      style: 'scene',
      range: { min: 2, max: 8 },
      index: 3,
    });
    expect(looksLikeDashTemplate(out.title), out.title).toBe(false);
    expect(looksLikeSerial(out.title), out.title).toBe(false);
    expect(looksLikeClause(out.title), out.title).toBe(false);
    expect(out.title.trim().length).toBeGreaterThan(0);
  });

  it('破折号模板一定会给出换掉它的理由', () => {
    for (const bad of ['广州塔—立交桥', '山路—No.1', '楼—水', '汉阳—夜里', '屋顶—灯']) {
      const out = refineTitle(bad, {
        story: BAD_STORY,
        style: 'scene',
        range: { min: 2, max: 8 },
        index: 3,
      });
      expect(out.note, bad).not.toBeNull();
      expect(out.title).not.toBe(bad);
    }
  });

  it('symbol 命名法下不追打破折号（编号是它自己的写法）', () => {
    const out = refineTitle('山路—No.1', {
      story: BAD_STORY,
      style: 'symbol',
      range: { min: 2, max: 8 },
      index: 1,
    });
    expect(out.title).toBe('山路—No.1');
    expect(out.note).toBeNull();
  });
});

describe('标题字数范围', () => {
  it('预设都是从短到长、min ≤ max', () => {
    for (const preset of TITLE_RANGES) {
      expect(preset.min).toBeGreaterThanOrEqual(1);
      expect(preset.max).toBeGreaterThanOrEqual(preset.min);
      expect(preset.max).toBeLessThanOrEqual(24);
    }
  });

  it('越界输入被收回合法区间', () => {
    expect(clampTitleRange({ min: 0, max: 30 })).toEqual({ min: 1, max: 24 });
    expect(clampTitleRange({ min: 8, max: 3 })).toEqual({ min: 8, max: 8 });
    expect(clampTitleRange(undefined)).toEqual({ min: 2, max: 8 });
    expect(clampTitleRange({ min: 2.6, max: 9.2 })).toEqual({ min: 3, max: 9 });
  });

  it('收尾流程遵守范围上限（真跑一次 normalizePhotoAnalysis）', () => {
    const result = normalizePhotoAnalysis(
      analysis({
        title: '这是一条非常安静的清晨街道照片',
        story: '青石桥的桥头，清晨五点半，雾还没散。',
      }),
      { titleRange: { min: 2, max: 6 }, titleStyle: 'scene' },
    );
    expect(result.data.title.length).toBeLessThanOrEqual(6);
  });
});

describe('标题字数双向强制（fitTitleToRange）', () => {
  const countChars = (text: string): number => Array.from(text.replace(/\s+/g, '')).length;
  const ctx = {
    story: '青石桥的桥头，清晨五点半，雾还没散。',
    style: 'scene' as const,
    index: 1,
  };

  it('超上限时在标点处收短', () => {
    const out = fitTitleToRange('青石桥，清晨五点半，雾还没散', { ...ctx, range: { min: 2, max: 6 } });
    expect(countChars(out.title)).toBeLessThanOrEqual(6);
    expect(out.note).not.toBeNull();
  });

  it('低于下限时用故事里的地名/时刻补足，而不是塞形容词', () => {
    const out = fitTitleToRange('雨', { ...ctx, range: { min: 6, max: 10 } });
    expect(countChars(out.title)).toBeGreaterThan(1);
    expect(out.title.includes('青石桥') || out.title.includes('清晨')).toBe(true);
    expect(/安静|美好|温柔|高级感|氛围感/.test(out.title)).toBe(false);
  });

  it('已经落在区间里的标题原样返回', () => {
    const out = fitTitleToRange('桥头，清晨', { ...ctx, range: { min: 2, max: 8 } });
    expect(out.title).toBe('桥头，清晨');
    expect(out.note).toBeNull();
  });

  it('一个字都不许超（收尾流程也守得住）', () => {
    const result = normalizePhotoAnalysis(
      analysis({
        title: '雨夜面馆门口那把翻着的塑料椅',
        story: '青石桥的桥头，清晨五点半，雾还没散。面馆的灯先亮了，门口的塑料椅翻着。',
      }),
      { titleRange: { min: 4, max: 12 }, titleStyle: 'scene', storyLength: 'short' },
    );
    expect(result.data.title.length).toBeGreaterThanOrEqual(4);
    expect(result.data.title.length).toBeLessThanOrEqual(12);
  });

  it('破折号模板进不了最终交付', () => {
    const result = normalizePhotoAnalysis(
      analysis({ title: '广州塔—立交桥', story: BAD_STORY }),
      { titleRange: { min: 2, max: 8 }, titleStyle: 'scene' },
    );
    expect(looksLikeDashTemplate(result.data.title)).toBe(false);
  });
});

describe('标题不是物件上的印刷字（车牌 / 型号 / 参数）', () => {
  const ctx = {
    story: '路边停着一辆车，雨把车顶洗得发亮，尾灯还亮着。',
    style: 'scene' as const,
    range: { min: 2, max: 8 },
  };

  it('车牌被判出来', () => {
    expect(looksLikeSerial('粤B·8Z123')).toBe(true);
    expect(looksLikeSerial('京A12345')).toBe(true);
    expect(looksLikeSerial('X5')).toBe(true);
    expect(looksLikeSerial('ISO 3200')).toBe(true);
  });

  it('正常的名字不误伤', () => {
    expect(looksLikeSerial('等红灯的车')).toBe(false);
    expect(looksLikeSerial('1978，汉口')).toBe(false);
    expect(looksLikeSerial('北岸，十一月')).toBe(false);
  });

  it('车牌进不了最终交付', () => {
    const out = refineTitle('粤B·8Z123', ctx);
    expect(looksLikeSerial(out.title)).toBe(false);
    const fitted = fitTitleToRange('粤B·8Z123', ctx);
    expect(looksLikeSerial(fitted.title)).toBe(false);
  });
});
