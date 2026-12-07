import { describe, expect, it } from 'vitest';
import {
  PROMPT_JSON_SCHEMA,
  PROMPT_JSON_SCHEMA_NAME,
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  buildAnalyzePrompt,
} from '@/config/prompts';
import { SITUATION_GUIDE, SITUATION_CODES, formatSituationGuide } from '@/lib/ai/situation';
import { buildBatchContextHint } from '@/lib/ai/batch-context';
import { NARRATIVE_ACTIONS } from '@/config/styles';

const prompt = buildAnalyzePrompt({
  hasImage: true,
  style: { titleStyle: 'scene', existingTitles: ['空椅', '旧墙与新灯'] },
});

describe('PROMPT_VERSION', () => {
  it('1.0.0.1 升到 v20（前置取证 + 长度硬区间 + 标题角度分工）', () => {
    expect(PROMPT_VERSION).toBe('v20');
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
    expect(rules).toContain('尽量不连着出现三次');
    expect(rules).toContain('不超过三分之一');
    expect(rules).toContain('不为配额偏离用户指定的命名法');
    expect(rules).toContain('不强凑三个档');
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

describe('v18：落笔前先判局面', () => {
  it('判局面整段进了 SYSTEM_PROMPT（不是只定义在 situation.ts 里）', () => {
    expect(SYSTEM_PROMPT).toContain('落笔前先判局面');
    expect(SYSTEM_PROMPT).toContain(formatSituationGuide());
  });

  it('七种局面全部点名，一个不少', () => {
    for (const item of SITUATION_GUIDE) {
      expect(SYSTEM_PROMPT).toContain(item.label);
    }
    const labels = SITUATION_GUIDE.map((item) => item.label);
    expect(labels).toEqual([
      '决定性瞬间',
      '静物',
      '人物关系',
      '空间结构',
      '时间痕迹',
      '幽默巧合',
      '抽象构成',
    ]);
  });

  it('每一种都给了「怎么认 / 怎么写 / 正例 / 失败例」四件套', () => {
    for (const item of SITUATION_GUIDE) {
      expect(item.judge.length).toBeGreaterThan(10);
      expect(item.how.length).toBeGreaterThan(10);
      expect(SYSTEM_PROMPT).toContain(item.example);
      expect(SYSTEM_PROMPT).toContain(item.failure);
    }
  });

  it('七条失败例在本地各有判定码（空间结构复用既有构图判定）', () => {
    const coded = SITUATION_GUIDE.filter((item) => item.code !== null);
    expect(coded.length).toBe(6);
    expect(coded.map((item) => item.code)).toEqual(
      expect.arrayContaining(SITUATION_CODES),
    );
    // 空间结构那条明说「不另开新码」，防止以后有人偷偷加码却没人测
    const space = SITUATION_GUIDE.find((item) => item.kind === 'space');
    expect(space?.code).toBeNull();
  });

  it('新增硬指标：第 17 条判局面、第 18 条局面决定用哪几种句子、第 19 条分数口径', () => {
    expect(SYSTEM_PROMPT).toContain('17. 先判局面再落笔');
    expect(SYSTEM_PROMPT).toContain('18. 局面决定用哪几种句子');
    expect(SYSTEM_PROMPT).toContain('19. 分数与评价要一个口径');
  });

  it('把六种判错的典型形态写成了可数判据', () => {
    for (const tell of ['马上就要', '顿号三个以上', '心里其实', '有趣的是', '厨房里，很安静', '几何感']) {
      expect(SYSTEM_PROMPT).toContain(tell);
    }
  });

  it('自检清单里加了一条局面自检', () => {
    expect(SYSTEM_PROMPT).toContain('**局面**');
  });

  it('旧的结构规则第 4 条不再叫「在场句」，与五种句子统一', () => {
    expect(prompt).toContain('位置句（旧称在场句）');
  });

  it('写作要求第 15 条要求先判局面', () => {
    expect(prompt).toContain('15. 落笔前先把这一帧判进七种局面之一');
  });

  it('评分要求里写明分数档与评价档不许打架', () => {
    expect(prompt).toContain('分数与文字必须同口径');
    expect(prompt).toContain('85 分的照片不该被劝重拍');
  });
});

describe('v18：新范例是原创且干净', () => {
  it('七条正例与七条失败例都不与既有三组范例重复', () => {
    const sampleIndex = prompt.indexOf('合格线样本');
    const section = prompt.slice(sampleIndex, prompt.indexOf('同一批之间不许重复', sampleIndex));
    for (const item of SITUATION_GUIDE) {
      const body = item.example.replace(/[「」]/g, '');
      expect(section).not.toContain(body);
    }
  });

  it('局面范例里不出现软比喻词与升华套话', () => {
    const section = formatSituationGuide();
    for (const bad of ['仿佛', '似乎', '宛如', '犹如', '这一刻', '定格']) {
      expect(section).not.toContain(bad);
    }
  });

  it('局面范例全中文、无 emoji', () => {
    const text = `${formatSituationGuide()}${SITUATION_GUIDE.map((i) => `${i.example}${i.failure}`).join('')}`;
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toMatch(/[a-zA-Z][a-zA-Z ]{2,}/);
  });

  it('「合格线样本」到「同一批之间不许重复」之间仍然只有 v16 那九条', () => {
    const sampleIndex = prompt.indexOf('合格线样本');
    const section = prompt.slice(sampleIndex, prompt.indexOf('同一批之间不许重复', sampleIndex));
    // 判局面整段必须在取样区间之外，否则会污染九条范例的计数与用词约束
    expect(section).not.toContain('落笔前先判局面');
    expect(section).not.toContain('决定性瞬间');
  });
});

describe('v18：批次约束注入是可选的，不传就与 v16 逐字相同', () => {
  it('不传 batchHint 时 prompt 里没有批次约束段', () => {
    expect(prompt).not.toContain('【这一批已经写过的');
  });

  it('传空字符串 / 纯空白等于没传（不留下空标题）', () => {
    const withEmpty = buildAnalyzePrompt({ hasImage: true, batchHint: '' });
    const withBlank = buildAnalyzePrompt({ hasImage: true, batchHint: '   \n  ' });
    const without = buildAnalyzePrompt({ hasImage: true });
    expect(withEmpty).toBe(without);
    expect(withBlank).toBe(without);
  });

  it('传进来就原样落到 prompt 末尾（在交付前自检之后）', () => {
    const hint = buildBatchContextHint(['五点四十，雾还没散。船横在浅水里。']);
    const withHint = buildAnalyzePrompt({ hasImage: true, batchHint: hint });
    expect(withHint).toContain(hint);
    // 批次约束必须排在【交付前自检】之后，才能推翻上面那些「四种起笔轮换」的默认建议
    expect(withHint.indexOf(hint)).toBeGreaterThan(withHint.indexOf('交付前自检'));
  });

  it('无图（只有文字描述）时批次约束同样生效，且描述仍完整附在最后', () => {
    const hint = buildBatchContextHint(['五点四十，雾还没散。船横在浅水里。']);
    const withHint = buildAnalyzePrompt({
      hasImage: false,
      userDescription: '街角有一辆旧自行车，后座绑着一捆纸板。',
      batchHint: hint,
    });
    expect(withHint).toContain(hint);
    expect(withHint).toContain('街角有一辆旧自行车');
  });
});

describe('v18：节奏块是可选的，不传时 prompt 与 v17 逐字节相同', () => {
  it('不传 rhythmRules 时没有节奏块', () => {
    expect(prompt).not.toContain('【节奏硬规则');
    expect(prompt).not.toContain('这一批（v18 追加');
  });

  it('传 false 与不传完全等价（逐字节比较，防止以后偷偷改成默认开启）', () => {
    const without = buildAnalyzePrompt({ hasImage: true });
    expect(buildAnalyzePrompt({ hasImage: true, rhythmRules: false })).toBe(without);
  });

  it('传 true 时七条规则才出现，且排在交付前自检之后、批次注入之前', () => {
    const withRules = buildAnalyzePrompt({ hasImage: true, rhythmRules: true });
    const section = withRules.slice(withRules.indexOf('【节奏硬规则'));
    expect(section).toContain('连着三张，就是不合格');
    expect(section).toContain('连续两句不许用同一种方式起头');
    expect(section).toContain('有可见痕迹时');
    expect(section).toContain('三句的、四句的、五句的都要有');
    expect(section).toContain('同一命名法可以重复使用');
    expect(withRules.indexOf('【节奏硬规则')).toBeGreaterThan(withRules.indexOf('交付前自检'));

    const hint = buildBatchContextHint(['五点四十，雾还没散。船横在浅水里。']);
    const both = buildAnalyzePrompt({ hasImage: true, rhythmRules: true, batchHint: hint });
    // 通用节奏在前、这一张的具体约束在后：越靠后越能推翻上面
    expect(both.indexOf(hint)).toBeGreaterThan(both.indexOf('【节奏硬规则'));
  });

  it('节奏块本身不自我矛盾：与九条范例「都是三句」说清关系，不留下两个指令打架', () => {
    const withRules = buildAnalyzePrompt({ hasImage: true, rhythmRules: true });
    expect(withRules).toContain('那是**单条**的合格线，不是整批的节奏模板');
  });

  it('无图（只有文字描述）时节奏块同样生效', () => {
    const withRules = buildAnalyzePrompt({
      hasImage: false,
      userDescription: '街角的椅子上放着一只铝饭盒，盖子没扣严。',
      rhythmRules: true,
    });
    expect(withRules).toContain('【节奏硬规则');
    expect(withRules).toContain('街角的椅子上放着一只铝饭盒');
  });
});

describe('v18：叙事风格从「气质」变成可数动作', () => {
  it('每种叙事风格都有一条数得出来的动作（句数 / 禁词 / 必须出现的成分）', () => {
    for (const action of Object.values(NARRATIVE_ACTIONS)) {
      expect(action.length).toBeGreaterThan(20);
      expect(action).toMatch(/句数|不许|必须/);
    }
    expect(Object.keys(NARRATIVE_ACTIONS).sort()).toEqual(
      ['diary', 'documentary', 'essay', 'prose-poem', 'terse'].sort(),
    );
  });

  it('显式选了叙事风格，动作才进 prompt；不选时不加一个字', () => {
    const without = buildAnalyzePrompt({ hasImage: true });
    expect(without).not.toContain('叙事风格要落到动作上');

    const withDiary = buildAnalyzePrompt({
      hasImage: true,
      style: { narrativeStyle: 'diary' },
    });
    expect(withDiary).toContain('叙事风格要落到动作上');
    expect(withDiary).toContain(NARRATIVE_ACTIONS.diary);
    // 动作紧跟在「叙事风格：…」那一行之后，模型才不会把它当成又一条并列建议
    expect(withDiary.indexOf('叙事风格要落到动作上')).toBeGreaterThan(
      withDiary.indexOf('叙事风格：日记体'),
    );
    expect(withDiary.indexOf('叙事风格要落到动作上')).toBeLessThan(withDiary.indexOf('故事长度：'));
  });

  it('五种叙事风格各自的动作互不复用（不是同一句话套五个标签）', () => {
    const actions = Object.values(NARRATIVE_ACTIONS);
    expect(new Set(actions).size).toBe(actions.length);
  });
});
