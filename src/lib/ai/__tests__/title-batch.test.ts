// src/lib/ai/__tests__/title-batch.test.ts
// v18：一批标题排在一起像不像同一个模具印出来的。
//
// 这些用例不是在测「某一条标题写得好不好」（那是 auditTitle 的事），
// 而是钉住一个之前完全没人管的现象：单条都合格，整批读起来像模板。
// 阈值必须经得起两种误判：三条里两条同构要放过（那是节奏），
// 三条全同构要报（那是模具）。

import { describe, expect, it } from 'vitest';
import {
  TITLE_SKELETON_LABELS,
  auditTitleBatch,
  titleLengthBandOf,
  titleSkeletonOf,
} from '@/lib/ai/quality-gate';

const codes = (titles: string[]): string[] => auditTitleBatch(titles).map((i) => i.code);

describe('titleSkeletonOf：把「长得像」的标题归到同一个骨架', () => {
  it('「X 的 Y」是最典型的模板骨架', () => {
    expect(titleSkeletonOf('熄火的车')).toBe('de');
    expect(titleSkeletonOf('副驾驶的玩偶')).toBe('de');
    expect(titleSkeletonOf('伸进雨棚底下的那只手')).toBe('de');
  });

  it('两个字的词单独一档（它是刻意的短，不是模板）', () => {
    expect(titleSkeletonOf('空椅')).toBe('short');
    expect(titleSkeletonOf('绝望')).toBe('short');
  });

  it('并置 / 破折号 / 逗号分句各归各档，不被「的」抢走', () => {
    expect(titleSkeletonOf('乳汁与肌肉')).toBe('parallel');
    expect(titleSkeletonOf('旧墙与新灯')).toBe('parallel');
    expect(titleSkeletonOf('广州塔—立交桥')).toBe('dash');
    expect(titleSkeletonOf('青石桥，清晨五点')).toBe('clause');
  });

  it('没命中任何结构的专名落到 proper', () => {
    expect(titleSkeletonOf('纳米布')).toBe('proper');
    expect(titleSkeletonOf('空间之间')).toBe('proper');
  });

  it('顺序稳定：并置优先于「的」，避免一条标题被数进两组', () => {
    // 「他的椅子与灯」既有「的」也有「与」——只算一次，算并置
    expect(titleSkeletonOf('他的椅子与灯')).toBe('parallel');
  });

  it('空串不抛错', () => {
    expect(() => titleSkeletonOf('   ')).not.toThrow();
    expect(titleSkeletonOf('   ')).toBe('short');
  });

  it('每个骨架都有中文标签（界面直接拿去显示）', () => {
    for (const label of Object.values(TITLE_SKELETON_LABELS)) {
      expect(label.length).toBeGreaterThan(1);
    }
  });
});

describe('titleLengthBandOf：字数档', () => {
  it('按 2 / 3–4 / 5–6 / 7+ 分四档', () => {
    expect(titleLengthBandOf('绝望')).toBe('two');
    expect(titleLengthBandOf('空椅子')).toBe('threeFour');
    expect(titleLengthBandOf('后视镜红布')).toBe('fiveSix');
    expect(titleLengthBandOf('伸进雨棚底下的手')).toBe('sevenPlus');
  });

  it('空白不计入字数（与 charCount 同一口径）', () => {
    expect(titleLengthBandOf(' 无题 ')).toBe('two');
  });
});

describe('auditTitleBatch：不足三条不谈分布', () => {
  it('空数组不报（让调用方少写一个 if）', () => {
    expect(auditTitleBatch([])).toHaveLength(0);
  });

  it('一条、两条都不报，哪怕它们一模一样', () => {
    expect(auditTitleBatch(['熄火的车'])).toHaveLength(0);
    expect(auditTitleBatch(['熄火的车', '熄火的车'])).toHaveLength(0);
  });

  it('空串与纯空白被剔掉，不参与分母', () => {
    expect(auditTitleBatch(['', '   ', '熄火的车'])).toHaveLength(0);
  });

  it('纯函数：不改入参', () => {
    const titles = ['熄火的车', '潮湿的墙', '褪色的门'];
    const copy = [...titles];
    auditTitleBatch(titles);
    expect(titles).toEqual(copy);
  });
});

describe('首字重复', () => {
  it('三条都以同一个字开头就报', () => {
    const issues = auditTitleBatch(['旧墙', '旧灯', '旧椅子']);
    const head = issues.find((i) => i.code === 'BATCH_TITLE_HEAD_REPEAT');
    expect(head).toBeDefined();
    expect(head?.severity).toBe('warn');
    expect(head?.message).toContain('3/3');
    expect(head?.message).toContain('旧');
    expect(head?.suggestion.length).toBeGreaterThan(6);
  });

  it('三条里只有两条同首字不报（那是巧合，不是模具）', () => {
    expect(codes(['旧墙', '旧灯', '空椅子'])).not.toContain('BATCH_TITLE_HEAD_REPEAT');
  });

  it('首字和其余判据可以同时命中，各自独立', () => {
    const found = codes(['旧墙的东西', '旧灯的东西', '旧椅子的东西']);
    expect(found).toContain('BATCH_TITLE_HEAD_REPEAT');
    expect(found).toContain('BATCH_TITLE_SKELETON_REPEAT');
  });
});

describe('尾字重复', () => {
  it('三条都收在同一个字上就报（「…的人」这类）', () => {
    const issues = auditTitleBatch(['骑车的人', '等船的人', '收摊的人']);
    const tail = issues.find((i) => i.code === 'BATCH_TITLE_TAIL_REPEAT');
    expect(tail).toBeDefined();
    expect(tail?.severity).toBe('warn');
    expect(tail?.message).toContain('人');
  });

  it('尾字本身是标点时不误判（「之后」这类收尾要按字判）', () => {
    const issues = auditTitleBatch(['散场之后', '雨停之后', '收工之后']);
    expect(issues.some((i) => i.code === 'BATCH_TITLE_TAIL_REPEAT')).toBe(true);
  });
});

describe('句式骨架重复', () => {
  it('三条「X 的 Y」就是模板：必须报', () => {
    const issues = auditTitleBatch(['熄火的车', '潮湿的墙', '褪色的门']);
    const skeleton = issues.find((i) => i.code === 'BATCH_TITLE_SKELETON_REPEAT');
    expect(skeleton).toBeDefined();
    expect(skeleton?.message).toContain(TITLE_SKELETON_LABELS.de);
    expect(skeleton?.excerpt).toBe(TITLE_SKELETON_LABELS.de);
  });

  it('三条「X 与 Y」同样报（并置用滥了也是模板）', () => {
    expect(codes(['旧墙与新灯', '椅子与雨', '乳汁与肌肉'])).toContain('BATCH_TITLE_SKELETON_REPEAT');
  });

  it('三种骨架各一条不报（这才是想看到的分布）', () => {
    expect(codes(['空椅', '旧墙与新灯', '青石桥，清晨五点'])).not.toContain(
      'BATCH_TITLE_SKELETON_REPEAT',
    );
  });

  it('两条同骨架 + 其余各异不报（阈值是三条）', () => {
    expect(codes(['熄火的车', '潮湿的墙', '空椅', '青石桥，清晨五点'])).not.toContain(
      'BATCH_TITLE_SKELETON_REPEAT',
    );
  });
});

describe('长度分布', () => {
  it('三条都在五到六字就报（翻页像在念清单）', () => {
    const issues = auditTitleBatch(['后视镜红布', '旧墙上的白漆', '门口三个空瓶']);
    const flat = issues.find((i) => i.code === 'BATCH_TITLE_LENGTH_FLAT');
    expect(flat).toBeDefined();
    expect(flat?.message).toContain('五到六字');
  });

  it('长短拉开就不报', () => {
    expect(codes(['绝望', '空椅子', '后视镜红布', '伸进雨棚底下的手'])).not.toContain(
      'BATCH_TITLE_LENGTH_FLAT',
    );
  });

  it('只有两条挤在同一档时不报', () => {
    expect(codes(['后视镜红布', '门口三个空瓶', '绝望'])).not.toContain('BATCH_TITLE_LENGTH_FLAT');
  });
});

describe('四条判据互不替代', () => {
  it('一批二十条的真实模板：首字、尾字、骨架、长度全部命中', () => {
    const titles = [
      '旧墙的东西',
      '旧灯的东西',
      '旧椅子的东西',
      '旧门的东西',
      '旧窗的东西',
      '旧桌的东西',
    ];
    const found = codes(titles);
    expect(found).toContain('BATCH_TITLE_HEAD_REPEAT');
    expect(found).toContain('BATCH_TITLE_TAIL_REPEAT');
    expect(found).toContain('BATCH_TITLE_SKELETON_REPEAT');
    expect(found).toContain('BATCH_TITLE_LENGTH_FLAT');
  });

  it('一条好批次里当然可以什么都不报', () => {
    const titles = ['空椅', '旧墙与新灯', '广州塔—立交桥', '青石桥，清晨五点', '绝望', '纳米布'];
    expect(auditTitleBatch(titles)).toHaveLength(0);
  });

  it('全部是 warn，不会挡住交付（批次多样性是口味问题，不是硬伤）', () => {
    for (const item of auditTitleBatch(['旧墙的东西', '旧灯的东西', '旧椅子的东西'])) {
      expect(item.severity).toBe('warn');
    }
  });
});
