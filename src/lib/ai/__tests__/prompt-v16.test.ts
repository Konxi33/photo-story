import { describe, expect, it } from 'vitest';
import {
  PROMPT_JSON_SCHEMA,
  PROMPT_JSON_SCHEMA_NAME,
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  buildAnalyzePrompt,
} from '@/config/prompts';

const prompt = buildAnalyzePrompt({
  hasImage: true,
  style: { titleStyle: 'scene', existingTitles: ['空椅', '旧墙与新灯'] },
});

describe('PROMPT_VERSION', () => {
  it('是 v16', () => {
    expect(PROMPT_VERSION).toBe('v16');
  });
});

describe('v16：标题反模式', () => {
  it('把「物件 + 状态」写成第二个主论点，并给三条替换方向', () => {
    expect(SYSTEM_PROMPT).toContain('物件 + 状态');
    expect(SYSTEM_PROMPT).toContain('熄火的车');
    expect(SYSTEM_PROMPT).toContain('潮湿的墙');
    for (const direction of ['写变化', '写关系', '只有这一张才有的那一点']) {
      expect(SYSTEM_PROMPT).toContain(direction);
    }
  });

  it('给出可执行的删词检查法', () => {
    expect(SYSTEM_PROMPT).toContain('把标题里的形容词和「的」全部划掉');
  });

  it('v13 的真获奖标题仍在（不能被删）', () => {
    for (const title of ['《信号》', '《趴在抹香鲸上的北极熊》', '《空间之间》']) {
      expect(SYSTEM_PROMPT).toContain(title);
    }
  });

  it('五种写法与命名法标签仍在（界面按它们渲染）', () => {
    for (const label of ['就地命名', '处境', '关系', '临界点', '无题 / 编号']) {
      expect(SYSTEM_PROMPT).toContain(label);
    }
  });
});

describe('v16：故事反模式', () => {
  it('硬指标里点名三段式，并给「填一个空」的判据', () => {
    expect(SYSTEM_PROMPT).toContain('三段式');
    expect(SYSTEM_PROMPT).toContain('这帧里有一处说不上来的地方');
  });

  it('禁止结尾比开头抽象、禁止「地点 + 状态」开头', () => {
    expect(SYSTEM_PROMPT).toContain('结尾不许比开头抽象');
    expect(SYSTEM_PROMPT).toContain('地点 + 状态');
  });

  it('保留 v15 的两条底线：不写拍摄过程、不写器材参数', () => {
    expect(SYSTEM_PROMPT).toContain('不写拍摄过程');
    expect(SYSTEM_PROMPT).toContain('不写器材与参数');
    expect(SYSTEM_PROMPT).toContain('取景框');
  });

  it('仍然禁仿佛 / 似乎 / 宛如 / 犹如', () => {
    expect(SYSTEM_PROMPT).toContain('仿佛');
    expect(SYSTEM_PROMPT).toContain('宛如');
  });
});

describe('v16：九条自写范例', () => {
  it('进入实际下发的 prompt，而不是只定义在文件里', () => {
    expect(prompt).toContain('合格线样本');
  });

  it('覆盖五种题材', () => {
    for (const kind of ['人像', '街拍', '静物', '风景', '日常']) {
      expect(prompt).toContain(kind);
    }
  });

  it('范例条数与标题写法都够（九条、每条一个书名式标题）', () => {
    const sampleIndex = prompt.indexOf('合格线样本');
    const section = prompt.slice(sampleIndex, prompt.indexOf('同一批之间不许重复', sampleIndex));
    const titles = section.match(/标题「[^」]+」/g) ?? [];
    expect(titles.length).toBeGreaterThanOrEqual(9);
  });

  it('范例里不出现被禁的软比喻词与升华套话', () => {
    const sampleIndex = prompt.indexOf('合格线样本');
    const section = prompt.slice(sampleIndex, prompt.indexOf('同一批之间不许重复', sampleIndex));
    for (const bad of ['仿佛', '似乎', '宛如', '犹如', '这一刻', '定格']) {
      expect(section).not.toContain(bad);
    }
  });
});

describe('v16：同批不重复变成可数规则', () => {
  it('六条规则都写进了下发的 prompt', () => {
    const rules = prompt.slice(prompt.indexOf('【同一批之间不许重复'));
    expect(rules).toContain('不许连着出现两次');
    expect(rules).toContain('不超过三分之一');
    expect(rules).toContain('最多出现两次');
    expect(rules).toContain('至少用到三个');
  });

  it('起手方式有 A–E 五个编号', () => {
    for (const letter of ['A 一件东西', 'B 一个动作', 'C 一格时间或天气', 'D 别人的话', 'E 一处错位']) {
      expect(prompt).toContain(letter);
    }
  });
});

describe('JSON schema 不变', () => {
  it('仍是十二个字段的 photo_analysis', () => {
    expect(PROMPT_JSON_SCHEMA_NAME).toBe('photo_analysis');
    expect(PROMPT_JSON_SCHEMA).toMatchObject({
      type: 'object',
      additionalProperties: false,
    });
    const schema = PROMPT_JSON_SCHEMA as unknown as {
      required?: readonly string[];
      properties?: Record<string, unknown>;
    };
    expect(schema.required?.length).toBe(12);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      [
        'alt',
        'imitate',
        'improve',
        'mood',
        'params',
        'score',
        'scoreAdvice',
        'story',
        'tags',
        'technique',
        'title',
        'whyGood',
      ].sort(),
    );
  });
});

describe('既有约束不被 v16 推翻', () => {
  it('不出现英文命名法 id', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/literary|cinematic|concise|poetic/);
  });

  it('破折号与逗号模板的额度提示仍在下发', () => {
    const crowded = buildAnalyzePrompt({
      hasImage: true,
      style: { titleStyle: 'scene', existingTitles: ['楼—水', '桥—灯'] },
    });
    expect(crowded).toContain('额度用完');
  });
});