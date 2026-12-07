import { describe, expect, it } from 'vitest';

import { getStoryLength } from '@/config/styles';
import {
  auditBatch,
  auditStory,
  auditTitleBatch,
  countDirectionalOpenings,
  isDirectionalOpening,
  type AuditIssue,
} from '@/lib/ai/quality-gate';
import { countStoryChars } from '@/lib/ai/story-length';
import { isPlaceAnchoredTitle } from '@/lib/ai/title-doctor';

const codes = (issues: AuditIssue[]): string[] => issues.map((i) => i.code);
const find = (issues: AuditIssue[], code: string): AuditIssue | undefined =>
  issues.find((i) => i.code === code);

/** 实测正文（照 v19 真模型在 p01 上的输出形态重写，135 字，落在 medium 区间内）—— 这条不许被判红 */
const REAL_MEDIUM_LONG =
  '崖台上站着一群游客，有人把手机举过头顶，有人双手插在外套口袋里。' +
  '护栏是深灰色的，漆掉了几处，露出底下更浅的一层。' +
  '风把最边上那个女孩的头发吹到脸上，她没有抬手，只眯了一下眼。' +
  '崖壁从右侧压下来，峡湾的水在很下面，颜色是那种灰蓝，一块一块地亮着。' +
  '远处有一条船，小得像一粒石子。';

describe('v20：字数是硬区间（上下限都判）', () => {
  it('低于下限：strictLength 时提成 error（v19 只是 warn，用户看不见）', () => {
    const story = '灯灭了。她把信收进抽屉。';
    const n = countStoryChars(story);
    const issues = auditStory(story, { minChars: n + 5, maxChars: 200, strictLength: true });
    const hit = find(issues, 'STORY_TOO_SHORT');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('error');
    expect(hit?.message).toContain(String(n));
  });

  it('低于下限：不传 strictLength 时保持 v19 的 warn（内部调用不被政治正确判红）', () => {
    const story = '灯灭了。她把信收进抽屉。';
    const n = countStoryChars(story);
    const issues = auditStory(story, { minChars: n + 5 });
    expect(find(issues, 'STORY_TOO_SHORT')?.severity).toBe('warn');
  });

  it('恰好等于下限不算短；恰好等于上限不算长（边界是闭区间）', () => {
    const story = '灯灭了。她把信收进抽屉。';
    const n = countStoryChars(story);
    const issues = auditStory(story, { minChars: n, maxChars: n, strictLength: true });
    expect(codes(issues)).not.toContain('STORY_TOO_SHORT');
    expect(codes(issues)).not.toContain('STORY_TOO_LONG');
  });

  it('超过上限：STORY_TOO_LONG 是 error，并给出「整句删」的建议', () => {
    const story = '灯灭了。她把信收进抽屉。窗台上有两只杯子。';
    const n = countStoryChars(story);
    const issues = auditStory(story, { minChars: 1, maxChars: n - 1, strictLength: true });
    const hit = find(issues, 'STORY_TOO_LONG');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('error');
    expect(hit?.message).toContain(String(n));
    expect(hit?.suggestion).toContain('整句');
  });

  it('没给 maxChars 时永远不报 STORY_TOO_LONG（历史调用与 repair 不受影响）', () => {
    const story = REAL_MEDIUM_LONG;
    expect(codes(auditStory(story, { minChars: 10 }))).not.toContain('STORY_TOO_LONG');
    expect(codes(auditStory(story))).not.toContain('STORY_TOO_LONG');
  });

  it('没有「正文」时仍然只报一条 STORY_TOO_SHORT error', () => {
    const issues = auditStory('   ');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.severity).toBe('error');
  });

  it('锁住实测分布：medium 的真实产出（147 字上限）不能被判红', () => {
    const range = getStoryLength('medium');
    expect(range.min).toBe(120);
    expect(range.max).toBe(200);
    const n = countStoryChars(REAL_MEDIUM_LONG);
    // 实测五张是 115/117/117/127/147，最长的一张落在区间内
    expect(n).toBeGreaterThanOrEqual(120);
    expect(n).toBeLessThanOrEqual(200);
    const issues = auditStory(REAL_MEDIUM_LONG, {
      minChars: range.min,
      maxChars: range.max,
      strictLength: true,
    });
    expect(codes(issues)).not.toContain('STORY_TOO_SHORT');
    expect(codes(issues)).not.toContain('STORY_TOO_LONG');
  });

  it('锁住实测分布：v19 交过的 115 / 117 字在 medium 下确实是 error', () => {
    const range = getStoryLength('medium');
    const short = '巷底停着两台垃圾桶，蓝色那台盖子扣得严，桶沿上有一道白漆。';
    const n = countStoryChars(short);
    expect(n).toBeLessThan(range.min);
    const issues = auditStory(short, {
      minChars: range.min,
      maxChars: range.max,
      strictLength: true,
    });
    expect(find(issues, 'STORY_TOO_SHORT')?.severity).toBe('error');
  });
});

describe('v20：方位词起手单独统计（不动 OpeningKind）', () => {
  it('方位词起手能认出来', () => {
    expect(isDirectionalOpening('左边砖墙上有一行白漆涂鸦。巷子尽头没有人。')).toBe(true);
    expect(isDirectionalOpening('前景是一圈湿的苔藓。瀑布在后面。')).toBe(true);
    expect(isDirectionalOpening('远处那截海岸线上有一座白房子。')).toBe(true);
  });

  it('从一件东西 / 一个动作起笔不算方位起手', () => {
    expect(isDirectionalOpening('尾灯亮着，红色，形状折了一下。')).toBe(false);
    expect(isDirectionalOpening('他把烟按在栏杆上，来回碾了两下。')).toBe(false);
    expect(isDirectionalOpening('椅子上还留着体温。茶没喝完。')).toBe(false);
  });

  it('时间起手与报幕词起手不重复计入方位（各有自己的码）', () => {
    expect(isDirectionalOpening('五点四十，雾还没散。船横在浅水里。')).toBe(false);
    expect(isDirectionalOpening('这张照片里，老人坐在门槛上。')).toBe(false);
  });

  it('空正文不算', () => {
    expect(isDirectionalOpening('')).toBe(false);
    expect(isDirectionalOpening('   ')).toBe(false);
  });

  it('countDirectionalOpenings 给出 total / directional / share', () => {
    const stat = countDirectionalOpenings([
      '左边是一排砖墙。',
      '右边有一台蓝色的桶。',
      '前景的苔藓是湿的。',
      '尾灯亮着。',
      '',
    ]);
    expect(stat.total).toBe(4);
    expect(stat.directional).toBe(3);
    expect(stat.share).toBeCloseTo(3 / 4);
    expect(stat.stories).toHaveLength(3);
  });

  it('整批三张里两张方位起手不报，三张全方位起手才报', () => {
    const two = auditBatch([
      { title: '甲', story: '左边是一排砖墙。' },
      { title: '乙', story: '右边有一台蓝色的桶。' },
      { title: '丙', story: '尾灯亮着。' },
    ]);
    expect(codes(two)).not.toContain('BATCH_OPENING_DIRECTIONAL');

    const three = auditBatch([
      { title: '甲', story: '左边是一排砖墙。' },
      { title: '乙', story: '右边有一台蓝色的桶。' },
      { title: '丙', story: '前景的苔藓是湿的。' },
    ]);
    const hit = find(three, 'BATCH_OPENING_DIRECTIONAL');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warn');
    expect(hit?.message).toContain('3/3');
    expect(hit?.message).toContain('方位词起笔');
    expect(hit?.excerpt).toContain('左边');
  });

  it('只有两张时即使全是方位起手也不报（一次只看得到 2 张）', () => {
    const issues = auditBatch([
      { title: '甲', story: '左边是一排砖墙。' },
      { title: '乙', story: '右边有一台蓝色的桶。' },
    ]);
    expect(codes(issues)).not.toContain('BATCH_OPENING_DIRECTIONAL');
  });
});

describe('v20：整批标题的「方位/地点 + 名词」模具', () => {
  it('认出实测里那三张（v20 第二轮真模型输出）', () => {
    expect(isPlaceAnchoredTitle('峡湾崖沿')).toBe(true);
    expect(isPlaceAnchoredTitle('消防梯拐角')).toBe(true);
    expect(isPlaceAnchoredTitle('铁网边')).toBe(true);
    expect(isPlaceAnchoredTitle('左边的十二个人')).toBe(true);
  });

  it('也认出「X 那/这 + 量词 + 名词」这一种（v20 第三轮实测）', () => {
    expect(isPlaceAnchoredTitle('坡上那件背心')).toBe(true);
    expect(isPlaceAnchoredTitle('爪尖那撮白毛')).toBe(true);
  });

  it('还认得出「位置语素 + 一件东西」的变体（第三轮真模型交的）', () => {
    for (const title of ['巷尾蓝旗', '台口地灯', '崖口', '石台尽头']) {
      expect(isPlaceAnchoredTitle(title), title).toBe(true);
    }
  });

  it('不误伤普通命名：专名、物件、关系、抽象词、衣服', () => {
    for (const title of ['纳米布', '汉阳', '空椅', '绝望', '旧墙与新灯', '后视镜红布', '副歌第二遍', '半行字母', '背心上的字']) {
      expect(isPlaceAnchoredTitle(title), title).toBe(false);
    }
  });

  it('一批里三条方位式就报 warn，两条不报', () => {
    const three = auditTitleBatch(['峡湾崖沿', '消防梯拐角', '铁网边']);
    const hit = find(three, 'BATCH_TITLE_PLACE_REPEAT');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warn');
    expect(hit?.message).toContain('3/3');
    expect(hit?.excerpt).toBe('峡湾崖沿');

    const two = auditTitleBatch(['峡湾崖沿', '消防梯拐角', '副歌第二遍', '半行字母']);
    expect(codes(two)).not.toContain('BATCH_TITLE_PLACE_REPEAT');
  });

  it('原有六条好样本仍然一条都不报（不把正常批次判红）', () => {
    const titles = ['空椅', '旧墙与新灯', '广州塔—立交桥', '青石桥，清晨五点', '绝望', '纳米布'];
    expect(auditTitleBatch(titles)).toHaveLength(0);
  });
});
