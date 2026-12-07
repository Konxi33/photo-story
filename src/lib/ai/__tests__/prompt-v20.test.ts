import { describe, expect, it } from 'vitest';

import { PROMPT_VERSION, SYSTEM_PROMPT, USER_PROMPT_TEMPLATE, buildAnalyzePrompt } from '@/config/prompts';
import { getStoryLength } from '@/config/styles';

const prompt = buildAnalyzePrompt({
  hasImage: true,
  style: { titleStyle: 'scene', existingTitles: ['空椅', '旧墙与新灯'] },
});

describe('v20 版本号', () => {
  it('1.0.0.1 用 v20', () => {
    expect(PROMPT_VERSION).toBe('v20');
  });
});

describe('v20：落笔前先取证', () => {
  it('取证块在 USER_PROMPT_TEMPLATE 里，且排在图与字段之前', () => {
    expect(USER_PROMPT_TEMPLATE).toContain('落笔前先取证');
    // 取证必须在「字段与字数」之前：先看再写，顺序本身就是约束
    expect(USER_PROMPT_TEMPLATE.indexOf('落笔前先取证')).toBeLessThan(
      USER_PROMPT_TEMPLATE.indexOf('字段与字数'),
    );
  });

  it('六项都在：主体与数量 / 文字与标识 / 光 / 天气与时杂 / 三层空间 / 动作停在半空', () => {
    for (const item of ['主体与数量', '文字与标识', '天气与时辰', '三层空间', '动作是否停在半空']) {
      expect(USER_PROMPT_TEMPLATE).toContain(item);
    }
    // 第 3 项是光，措辞里必须问到「光从哪来」「影子朝哪」
    expect(USER_PROMPT_TEMPLATE).toContain('光从哪来');
    expect(USER_PROMPT_TEMPLATE).toContain('影子朝哪');
  });

  it('取证要求每一句都找到出处，写不出来就删，不用常识补', () => {
    expect(USER_PROMPT_TEMPLATE).toContain('每一句都必须能在上面某一项里找到出处');
    expect(USER_PROMPT_TEMPLATE).toContain('不要用常识补');
    expect(USER_PROMPT_TEMPLATE).toContain('宁可少写一句');
  });

  it('「看不见就别说」清单覆盖画面外物件、声音气味温度、别人的想法、动作前后一秒、看不见的时间证据', () => {
    expect(USER_PROMPT_TEMPLATE).toContain('看不见就别说');
    for (const item of [
      '画面外或画面边缘外的物件',
      '声音、气味、温度',
      '别人的想法与情绪',
      '动作的前一秒和后一秒',
      '看不见的时间证据',
      '远处的细节',
    ]) {
      expect(USER_PROMPT_TEMPLATE).toContain(item);
    }
    // 用 v19 实测被抓到的两类编造做反例，钉住提示词里点名它们
    expect(USER_PROMPT_TEMPLATE).toContain('灯泡还温着');
    expect(USER_PROMPT_TEMPLATE).toContain('他刚离开');
  });

  it('看不见的东西只能用「像/大概/看起来」，且全篇最多两处', () => {
    expect(USER_PROMPT_TEMPLATE).toContain('全篇最多两处');
    expect(USER_PROMPT_TEMPLATE).toContain('看起来');
  });

  it('自检里有取证对账与看不见的东西两条', () => {
    expect(prompt).toContain('取证对账');
    expect(prompt).toContain('逐个名词问');
    expect(prompt).toContain('有没有混进来');
  });
});

describe('v20：故事长度是硬区间', () => {
  const length = getStoryLength('medium');

  it('保留「故事长度：」前缀并写明是硬区间', () => {
    expect(prompt).toContain('故事长度：');
    expect(prompt).toContain(`${length.min}–${length.max} 字`);
    expect(prompt).toContain('硬区间');
    expect(prompt).toContain('不是目标值');
  });

  it('不够字数时只许从材质/光的落点/身体动作/环境线索四处补', () => {
    for (const source of ['材质与磨损', '光的落点', '身体动作', '环境的可见线索']) {
      expect(prompt).toContain(source);
    }
    // 环境线索是「看得见的声音来源」，不是写声音
    expect(prompt).toContain('不是声音');
  });

  it('点名不许拿来凑字数的六样东西', () => {
    expect(prompt).toContain('不许拿来凑字数');
    for (const banned of ['形容词叠加', '心里活动', '意义升华', '画面外的交代']) {
      expect(prompt).toContain(banned);
    }
  });

  it('超长要整句删，不许删成半句', () => {
    expect(prompt).toContain('整句删掉');
    expect(prompt).toContain('不要删成半句');
  });

  it('三种长度各自给出自己的区间（没有写死 120–200）', () => {
    for (const key of ['short', 'medium', 'long'] as const) {
      const range = getStoryLength(key);
      const text = buildAnalyzePrompt({ hasImage: true, style: { storyLength: key } });
      expect(text).toContain(`${range.min}–${range.max} 字`);
    }
  });
});

describe('v20：标题批内去同构', () => {
  it('落笔前先分配角度，同一角度一批最多派两次', () => {
    expect(prompt).toContain('这批标题先分角度');
    expect(prompt).toContain('同一个角度不许派第三次');
  });

  it('六个角度都在', () => {
    for (const angle of ['就地命名', '处境', '关系', '临界点', '数量与秩序', '缺席']) {
      expect(prompt).toContain(angle);
    }
  });

  it('「地点 + 名词」句式整批最多一次，且之后不许再以地点词起头', () => {
    expect(prompt).toContain('整批最多用一次');
    expect(prompt).toContain('不许再以地点词起头');
  });
});

describe('v20：起手同构', () => {
  it('自检里加了方位起手那一条', () => {
    expect(prompt).toContain('方位起手');
    expect(prompt).toContain('左边');
    expect(prompt).toContain('前景');
  });
});

describe('v20：方位式标题额度是算出来的，不是喊出来的', () => {
  it('同批还没有方位式标题时，说额度还没用掉', () => {
    const text = buildAnalyzePrompt({
      hasImage: true,
      style: { existingTitles: ['副歌第二遍', '半行字母'] },
    });
    expect(text).toContain('整批额度只有一条');
    expect(text).toContain('还没有「方位/地点 + 名词」式');
  });

  it('一旦用过一条，就明确告诉模型额度已用完、并点名禁掉哪些起头', () => {
    const text = buildAnalyzePrompt({
      hasImage: true,
      style: { existingTitles: ['峡湾崖沿', '副歌第二遍'] },
    });
    expect(text).toContain('整批额度只有一条');
    expect(text).toContain('已经用完');
    expect(text).toContain('不许以「左边 / 右边 / 前景');
    expect(text).toContain('不许停在「边 / 沿 / 缘 / 角 / 口 / 底 / 旁 / 里 / 中 / 尽头」上');
    expect(text).toContain('X 那/这 + 量词 + 名词');
  });

  it('两字标题不算方位式模具（另有两字额度在管）', () => {
    const text = buildAnalyzePrompt({ hasImage: true, style: { existingTitles: ['空椅'] } });
    expect(text).toContain('还没有「方位/地点 + 名词」式');
  });
});

describe('v20：没有破坏既有契约', () => {
  it('SYSTEM_PROMPT 仍然保留 v16–v19 的关键约束', () => {
    for (const phrase of ['物件 + 状态', '结尾不许比开头抽象', '地点 + 状态', '落笔前先判局面']) {
      expect(SYSTEM_PROMPT).toContain(phrase);
    }
  });

  it('无图时仍然抛错', () => {
    expect(() => buildAnalyzePrompt({ hasImage: false })).toThrow(/userDescription/);
  });

  it('不传 batchHint / rhythmRules 时逐字节一致（v20 没有偷偷加代码块）', () => {
    const a = buildAnalyzePrompt({ hasImage: true });
    const b = buildAnalyzePrompt({ hasImage: true, rhythmRules: false });
    expect(a).toBe(b);
  });
});
