// src/lib/ai/__tests__/situation.test.ts
// 0.9.2（v17）：七种局面的本地判据。
// 这一层的价值全在「正例会误伤吗、反例会漏吗」这两件事上，因此每一类都给一对。

import { describe, expect, it } from 'vitest';

import {
  SITUATION_CODES,
  SITUATION_GUIDE,
  detectSituationFailures,
  formatSituationGuide,
  opensWithPlaceState,
  situationLabel,
  type SituationKind,
} from '@/lib/ai/situation';

const codes = (story: string): string[] =>
  detectSituationFailures(story).map((hit) => hit.code);

describe('SITUATION_GUIDE 结构', () => {
  it('七种局面齐全，顺序固定（提示词按顺序编号）', () => {
    expect(SITUATION_GUIDE).toHaveLength(7);
    expect(SITUATION_GUIDE.map((item) => item.kind)).toEqual([
      'decisive',
      'still',
      'relation',
      'space',
      'trace',
      'coincidence',
      'abstract',
    ] satisfies SituationKind[]);
  });

  it('每一种都有 label / judge / how / example / failure / rule', () => {
    for (const item of SITUATION_GUIDE) {
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.judge.length).toBeGreaterThan(10);
      expect(item.how.length).toBeGreaterThan(10);
      expect(item.example.length).toBeGreaterThan(10);
      expect(item.failure.length).toBeGreaterThan(5);
      expect(item.rule.length).toBeGreaterThan(10);
    }
  });

  it('六个局面各挂一个判定码，空间结构不另开码', () => {
    const mapped = SITUATION_GUIDE.filter((item) => item.code !== null).map((item) => item.code);
    expect(mapped).toHaveLength(6);
    expect([...mapped].sort()).toEqual([...SITUATION_CODES].sort());
    expect(SITUATION_GUIDE.find((item) => item.kind === 'space')?.code).toBeNull();
  });

  it('每一条失败例都真的能被自己的判定码抓住', () => {
    for (const item of SITUATION_GUIDE) {
      const hitCodes = codes(item.failure);
      if (item.code === null) {
        // 空间结构那条失败例靠既有构图判定，这里只要求它不含别的局面特征
        expect(hitCodes.filter((code) => code !== 'STORY_ABSTRACT_NOUN')).toHaveLength(0);
        continue;
      }
      expect(hitCodes).toContain(item.code);
    }
  });

  it('每一条正例一条都不命中', () => {
    for (const item of SITUATION_GUIDE) {
      expect(codes(item.example)).toHaveLength(0);
    }
  });
});

describe('formatSituationGuide', () => {
  it('用中文序号列出七种局面，且带四件套', () => {
    const text = formatSituationGuide();
    for (const ordinal of ['一、', '二、', '三、', '四、', '五、', '六、', '七、']) {
      expect(text).toContain(ordinal);
    }
    for (const marker of ['怎么认：', '怎么写：', '照这样写：', '不许这样写：', '本地会查：']) {
      expect(text).toContain(marker);
    }
  });

  it('收尾说明判错时的退路，而不是让人硬判', () => {
    const text = formatSituationGuide();
    expect(text).toContain('时间痕迹');
    expect(text).toContain('三段式');
  });

  it('不含被禁的软比喻词（这一段会被塞进 SYSTEM_PROMPT）', () => {
    const text = formatSituationGuide();
    for (const bad of ['仿佛', '似乎', '宛如', '犹如', '这一刻', '定格']) {
      expect(text).not.toContain(bad);
    }
  });
});

describe('situationLabel', () => {
  it('每个 kind 都有中文名，且与 guide 一致', () => {
    for (const item of SITUATION_GUIDE) {
      expect(situationLabel(item.kind)).toBe(item.label);
    }
  });
});

describe('决定性瞬间：预告腔', () => {
  const good = '他的鞋尖已经离了地，另一只还踩在台阶边上。';
  const bad = [
    '他马上就要迈上第三级台阶了。',
    '发令枪即将响，她提起一只脚。',
    '眼看就要落下去，手还举在半空。',
    '下一秒，球就进了。',
    '他正打算把门推开。',
  ];

  it('把已经发生的那一半写出来，不拦', () => {
    expect(codes(good)).toHaveLength(0);
  });

  it('预告未来一律拦下，且是 warn 不是 error', () => {
    for (const story of bad) {
      expect(codes(story)).toContain('STORY_ANTICIPATION');
      const hit = detectSituationFailures(story).find((item) => item.code === 'STORY_ANTICIPATION');
      expect(hit?.severity).toBe('warn');
      expect(hit?.kind).toBe('decisive');
    }
  });
});

describe('静物：清点式罗列', () => {
  const good = '两个杯子挨着放，第三个倒扣着，底下压住一张收据。';
  const bad = [
    '桌上有杯子、碗、筷子、酱油瓶和抹布。',
    '柜子里摆着盐罐、糖罐、茶叶罐、还有一摞盘子。',
  ];

  it('写两件东西的关系，不拦', () => {
    expect(codes(good)).toHaveLength(0);
  });

  it('一句话顿号超过三个算清点，拦下', () => {
    for (const story of bad) {
      expect(codes(story)).toContain('STORY_LISTING');
    }
  });

  it('顿号恰好在三个以内不算清点（避免误伤正常的并列）', () => {
    expect(codes('桌上一只碗、一双筷子，碗里剩着半勺汤。')).not.toContain('STORY_LISTING');
  });
});

describe('人物关系：读心腔', () => {
  const good = '她站着，他坐着。她的手离他的肩膀还有半尺。';
  const bad = [
    '他心里其实很舍不得她走。',
    '她大概在想该不该开口。',
    '他知道这一走就不会回来了。',
    '她想起了十年前的那个下午。',
  ];

  it('只写位置差与动作差，不拦', () => {
    expect(codes(good)).toHaveLength(0);
  });

  it('替画面里的人想事情，属于 error', () => {
    for (const story of bad) {
      const hit = detectSituationFailures(story).find((item) => item.code === 'STORY_OFF_CANVAS');
      expect(hit?.severity).toBe('error');
    }
  });
});

describe('时间痕迹：开头「地点 + 状态」', () => {
  const good = '抹布搭在把手上，边角还在往下滴水。';
  const bad = [
    '厨房里，很安静，抹布还湿着。',
    '巷子里，下了雨，地上积着水。',
    '院子里，一片安静。',
    '车厢里，很暗。',
  ];

  it('从物上的痕迹写起，不拦', () => {
    expect(codes(good)).toHaveLength(0);
  });

  it('「地点，状态」开头是 error（这条比 v16 的纯提示硬一档）', () => {
    for (const story of bad) {
      expect(codes(story)).toContain('STORY_PLACE_STATE_OPENING');
      const hit = detectSituationFailures(story).find(
        (item) => item.code === 'STORY_PLACE_STATE_OPENING',
      );
      expect(hit?.severity).toBe('error');
    }
  });

  it('「地点 + 具体物」不算「地点 + 状态」，不能误伤', () => {
    expect(opensWithPlaceState('第三个桥墩上挂着一件雨衣。')).toBe(false);
    expect(opensWithPlaceState('桥上，风很大。')).toBe(true);
    // 非首句的地点开头不受限
    expect(opensWithPlaceState('灯泡亮着。厨房里，很安静。')).toBe(false);
  });
});

describe('幽默巧合：解释腔', () => {
  const good = '招牌上画着一只黄狗，蹲在门口那只也是黄狗，也是这个姿势。';
  const bad = [
    '有趣的是，他身上的衣服和海报上撞了。',
    '巧合的是，两个人穿了同一件外套。',
    '之所以看着好笑，是因为两个人的节奏一模一样。',
  ];

  it('并排写两件事就停，不拦', () => {
    expect(codes(good)).toHaveLength(0);
  });

  it('替画面解释因果或笑点，拦下', () => {
    for (const story of bad) {
      expect(codes(story)).toContain('STORY_CAUSAL_TELL');
    }
  });
});

describe('抽象构成：抽象审美词', () => {
  const good = '半边是墙的白，半边是门框的黑，中间一条红。';
  const bad = [
    '画面富有几何感与节奏感。',
    '色块的秩序感很强。',
    '留白与韵律构成了一种张力。',
  ];

  it('用方向、长短、颜色说话，不拦', () => {
    expect(codes(good)).toHaveLength(0);
  });

  it('换成抽象名词就拦下', () => {
    for (const story of bad) {
      expect(codes(story)).toContain('STORY_ABSTRACT_NOUN');
    }
  });
});

describe('不会误伤真实合格的正文', () => {
  const stories = [
    '收摊的人把塑料布卷成筒，用一根绳捆了三道。地上还剩几片菜叶。晚风把绳头吹起来，又落回去。',
    '后视镜上挂着一条红布。风停了，它垂下来，贴着车门。车门上有一道白漆，是别人蹭的。',
    '椅子腿压在砖缝上，左脚那块砖有点翘。桌上两只碗，一只已经空了。',
    '二十一级台阶，只有第七级上搁着一只白碗。',
    '她的左手还搭在门把上，右手已经把钥匙抽出来了。',
  ];

  it('五段好文案零命中', () => {
    for (const story of stories) {
      expect(codes(story)).toHaveLength(0);
    }
  });
});

describe('同句同码只报一次', () => {
  it('同一句里两个读心词也只出一条 STORY_OFF_CANVAS', () => {
    const hits = detectSituationFailures('他心里想着她，大概在想怎么开口。');
    expect(hits.filter((hit) => hit.code === 'STORY_OFF_CANVAS')).toHaveLength(1);
  });

  it('不同句各报一条', () => {
    const hits = detectSituationFailures('他心里想着她。她大概在想怎么开口。');
    expect(hits.filter((hit) => hit.code === 'STORY_OFF_CANVAS')).toHaveLength(2);
  });
});

describe('边界', () => {
  it('空串与纯空白返回空数组', () => {
    expect(detectSituationFailures('')).toEqual([]);
    expect(detectSituationFailures('   \n  ')).toEqual([]);
  });

  it('纯函数：同样输入两次结果相同', () => {
    expect(detectSituationFailures('厨房里，很安静，抹布还湿着。')).toEqual(
      detectSituationFailures('厨房里，很安静，抹布还湿着。'),
    );
  });
});
