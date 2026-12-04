import { describe, expect, it } from 'vitest';
import {
  auditBatch,
  auditCopy,
  auditStory,
  auditTitle,
  formatAuditReport,
  groupIssuesByField,
  hasBlockingIssue,
  openingKindOf,
  repairTitle,
  summarizeAudit,
  templateShare,
} from '@/lib/ai/quality-gate';

/** 一段干净的故事：有短句、有长短差、不起时间、不升华 */
const GOOD_STORY =
  '收摊的人把塑料布卷成筒，用一根绳捆了三道。地上还剩几片菜叶。晚风把绳头吹起来，又落回去。';

/** 画面里确实有「车」有「墙」，用来给 repairTitle 提供取词来源 */
const SCENE_STORY = '墙根下停着一辆车，后视镜上挂着一条红布，风一停它就垂下来。';

const codes = (issues: { code: string }[]): string[] => issues.map((i) => i.code);
const errors = (issues: { severity: string }[]) => issues.filter((i) => i.severity === 'error');

describe('auditTitle：好标题不拦', () => {
  it('具体、短、只属于这张的标题不报错', () => {
    for (const title of ['未熄', '守夜人', '两堵墙', '无题 No.07']) {
      expect(hasBlockingIssue(auditTitle(title))).toBe(false);
    }
  });

  it('「青石桥，清晨五点」这类两段式只记 warn，不当硬伤', () => {
    const issues = auditTitle('青石桥，清晨五点', { titleRange: { min: 2, max: 12 } });
    expect(codes(issues)).toContain('TITLE_TEMPLATE_COMMA');
    expect(hasBlockingIssue(issues)).toBe(false);
  });
});

describe('auditTitle：模板与越界', () => {
  it('地名—名词的目录索引是硬伤', () => {
    const issues = auditTitle('广州塔—立交桥', { titleRange: { min: 2, max: 14 } });
    expect(codes(issues)).toContain('TITLE_TEMPLATE_DASH');
    expect(hasBlockingIssue(issues)).toBe(true);
  });

  it('标签词串成搜索关键词是硬伤', () => {
    expect(codes(auditTitle('雨·夜·车灯', { titleRange: { min: 2, max: 14 } }))).toContain('TITLE_TAG_SOUP');
    expect(codes(auditTitle('雨·夜·车灯', { titleRange: { min: 2, max: 14 } }))).not.toContain('TITLE_SERIAL');
  });

  it('车牌 / 型号当标题是硬伤，且建议里给出编号写法', () => {
    const issues = auditTitle('粤B·8LZ09');
    expect(codes(issues)).toContain('TITLE_SERIAL');
    expect(issues.find((i) => i.code === 'TITLE_SERIAL')?.suggestion).toContain('无题 No.07');
  });

  it('道具标签（只说了有什么、没给局面）是硬伤', () => {
    const issues = auditTitle('副驾驶的玩偶', { titleRange: { min: 2, max: 12 } });
    expect(codes(issues)).toContain('TITLE_PROP_LABEL');
  });

  it('与同批标题重复或近义改写是硬伤', () => {
    const issues = auditTitle('一把空椅', { existingTitles: ['空椅'] });
    expect(codes(issues)).toContain('TITLE_DUPLICATE');
  });

  it('超出 clampTitleRange 上限是硬伤，建议是砍修饰而不是截字', () => {
    const issues = auditTitle('伸进雨棚底下的那只手', { titleRange: { min: 2, max: 6 } });
    const tooLong = issues.find((i) => i.code === 'TITLE_TOO_LONG');
    expect(tooLong).toBeDefined();
    expect(tooLong?.message).toContain('6');
  });

  it('空标题直接判 error', () => {
    expect(hasBlockingIssue(auditTitle('   '))).toBe(true);
  });
});

describe('auditStory：起笔', () => {
  it('时间起笔记 warn，并认得出「五点四十」这类钟点', () => {
    const text = '五点四十，雾还没散。船横在浅水里，缆绳绷着。';
    expect(openingKindOf(text)).toBe('time');
    expect(codes(auditStory(text))).toContain('STORY_TIME_OPENING');
  });

  it('「这张照片里」报幕词起笔是硬伤', () => {
    const text = '这张照片里，老人坐在门槛上。手里一只搪瓷缸。';
    expect(openingKindOf(text)).toBe('boilerplate');
    expect(codes(auditStory(text))).toContain('STORY_BOILERPLATE_OPENING');
  });

  it('构图分析起笔是硬伤', () => {
    const text = '画面左侧的斜线把人引向远处那盏灯。街上没有别人。';
    expect(codes(auditStory(text))).toContain('STORY_COMPOSITION_OPENING');
  });

  it('干净的故事没有 error', () => {
    expect(errors(auditStory(GOOD_STORY))).toHaveLength(0);
  });
});

describe('auditStory：内容越界与腔调', () => {
  it('器材参数是硬伤', () => {
    const text = '门框上挂着灯泡。用的是 50mm 镜头，光圈开到 f/1.8。';
    expect(codes(auditStory(text))).toContain('STORY_EQUIPMENT');
  });

  it('拍摄过程是硬伤', () => {
    const text = '我在门口站了很久，才按下快门。灯一直亮着。';
    expect(codes(auditStory(text))).toContain('STORY_PHOTO_PROCESS');
  });

  it('仿佛 / 宛如这类软比喻是硬伤', () => {
    const text = '灯泡亮着。影子仿佛被钉在墙上。门开着。';
    expect(codes(auditStory(text))).toContain('STORY_METAPHOR');
  });

  it('结尾升华套话是硬伤', () => {
    const text = '灯泡亮着。影子被钉在墙上。这一刻，时间仿佛停住了。';
    const issues = auditStory(text);
    expect(codes(issues)).toContain('STORY_CLICHE_ENDING');
    expect(issues.find((i) => i.code === 'STORY_CLICHE_ENDING')?.suggestion).toContain('砍掉这一句');
  });

  it('句子长度全部接近会被点出来', () => {
    const text = '门口的灯泡一直亮着没有关过。墙上的影子被拉得很长很长。路上的行人早就已经走光了。';
    expect(codes(auditStory(text))).toContain('STORY_FLAT_RHYTHM');
  });

  it('感叹号与省略号会被点出来', () => {
    const text = '灯泡亮着！影子钉在墙上……门开着。';
    expect(codes(auditStory(text))).toContain('STORY_PUNCT_TONE');
  });
});

describe('auditBatch：整批', () => {
  it('三张标题同一句式会被点出来', () => {
    const photos = ['旧墙与新灯', '椅子与雨', '乳汁与肌肉'].map((title) => ({ title, story: GOOD_STORY }));
    expect(codes(auditBatch(photos, { titleRange: { min: 2, max: 8 } }))).toContain('BATCH_TITLE_SHAPE_REPEAT');
  });

  it('破折号模板超过两张是硬伤', () => {
    const photos = ['广州塔—立交桥', '山路—No.1', '汉阳—夜'].map((title) => ({ title, story: GOOD_STORY }));
    const issues = auditBatch(photos, { titleRange: { min: 2, max: 14 } });
    expect(codes(issues)).toContain('BATCH_TITLE_DASH_BUDGET');
    expect(templateShare(['广州塔—立交桥', '汉阳—夜']).dash).toBeCloseTo(1);
  });

  it('时间起笔超过三分之一会被点出来', () => {
    const photos = [
      { title: '渡口', story: '五点四十，雾还没散。船横在浅水里，缆绳绷着。' },
      { title: '末班', story: '天黑了以后，站台上只剩一个人。车还没来。' },
      { title: '空椅', story: '树下一把折叠椅。椅面上落了两片叶子。' },
      { title: '饭盒', story: '铝饭盒搁在台阶上。盖子没扣严。' },
    ];
    const issues = auditBatch(photos, { titleRange: { min: 2, max: 8 } });
    expect(codes(issues)).toContain('BATCH_OPENING_TIME_OVERFLOW');
  });

  it('批内撞车的标题是硬伤', () => {
    const photos = [
      { title: '空椅', story: GOOD_STORY },
      { title: '一把空椅', story: GOOD_STORY },
    ];
    expect(codes(auditBatch(photos))).toContain('BATCH_TITLE_NEAR_DUPLICATE');
  });

  it('空批不报任何问题', () => {
    expect(auditBatch([])).toHaveLength(0);
  });
});

describe('汇总与报告', () => {
  it('error 扣 12、warn 扣 4，且没有 error 才算可交付', () => {
    const clean = summarizeAudit([]);
    expect(clean).toMatchObject({ errors: 0, warnings: 0, score: 100, ok: true });

    const mixed = summarizeAudit([
      { code: 'TITLE_SERIAL', severity: 'error', message: 'm', suggestion: 's' },
      { code: 'TITLE_TEMPLATE_COMMA', severity: 'warn', message: 'm', suggestion: 's' },
    ]);
    expect(mixed).toMatchObject({ errors: 1, warnings: 1, score: 84, ok: false });
  });

  it('按字段分组，标题 / 故事 / 整批各归各位', () => {
    const grouped = groupIssuesByField(auditCopy({ title: '广州塔—立交桥', story: '这一刻，时间仿佛停住了。' }));
    expect(grouped.title.length).toBeGreaterThan(0);
    expect(grouped.story.length).toBeGreaterThan(0);
  });

  it('报告在没有问题时写「自检通过」，有问题时逐条给建议', () => {
    expect(formatAuditReport([])).toBe('自检通过');
    const report = formatAuditReport(auditTitle('粤B·8LZ09'));
    expect(report).toContain('TITLE_SERIAL');
    expect(report).toContain('建议：');
  });
});

describe('repairTitle：只在硬伤上动手，且绝不改得更糟', () => {
  it('干净标题原样返回', () => {
    const out = repairTitle('未熄', { story: SCENE_STORY, titleRange: { min: 2, max: 8 } });
    expect(out.changed).toBe(false);
    expect(out.title).toBe('未熄');
  });

  it('改完之后不能还剩 error；宁可退回原标题', () => {
    for (const title of ['广州塔—立交桥', '蓝牌的车', '副驾驶的玩偶', '伸进雨棚底下的那只手']) {
      const out = repairTitle(title, { story: SCENE_STORY, titleRange: { min: 2, max: 8 } });
      if (out.changed) {
        expect(hasBlockingIssue(out.remaining)).toBe(false);
        expect(out.title).not.toBe(title);
      } else {
        expect(out.title).toBe(title);
      }
    }
  });

  it('改写只在有硬伤时触发，且保留原有问题记录', () => {
    const out = repairTitle('粤B·8LZ09', { story: SCENE_STORY, titleRange: { min: 2, max: 8 } });
    expect(codes(out.issues)).toContain('TITLE_SERIAL');
    expect(hasBlockingIssue(out.issues)).toBe(true);
  });
});

describe('纯函数约定', () => {
  it('同样的输入两次得到同样的结论', () => {
    const a = auditCopy({ title: '广州塔—立交桥', story: GOOD_STORY }, { existingTitles: ['汉阳—夜'] });
    const b = auditCopy({ title: '广州塔—立交桥', story: GOOD_STORY }, { existingTitles: ['汉阳—夜'] });
    expect(a).toEqual(b);
  });

  it('不修改传入的 existingTitles', () => {
    const used = ['空椅'];
    auditTitle('空椅', { existingTitles: used });
    expect(used).toEqual(['空椅']);
  });
});