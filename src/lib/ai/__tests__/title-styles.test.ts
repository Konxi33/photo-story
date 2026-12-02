// 0.9.0：命名法从十种收成五种后的守门测试。
//
// 这一轮要守住三件事：
//  1. 五种 id 与标签就是定下来的那五个，别又悄悄加回去；
//  2. 老项目里存的旧 id（literary / plain / poetic / cinematic / concise / scale）
//     读出来要落到对应的新写法上，不能回落成默认值 —— 用户会以为自己选的风格被吞了；
//  3. polishTitle 别把本来就成立的短标题改坏（编号、单词式短名、地名+时刻）。
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TITLE_STYLE,
  TITLE_EXAMPLES,
  TITLE_STYLES,
  getTitleStyle,
  normalizeTitleStyle,
  styleExamples,
} from '@/config/styles';
import { SYSTEM_PROMPT, buildAnalyzePrompt } from '@/config/prompts';
import { polishTitle } from '@/lib/ai/polish';
import type { TitleStyle } from '@/types/domain';

describe('标题命名法目录（五种）', () => {
  it('正好是 scene / state / relation / moment / symbol 五种，且各自有标签与例子', () => {
    expect(TITLE_STYLES.map((s) => s.id)).toEqual(['scene', 'state', 'relation', 'moment', 'symbol']);
    for (const style of TITLE_STYLES) {
      expect(style.label.length).toBeGreaterThan(0);
      expect(style.hint).toContain('例：');
      expect(style.note.length).toBeGreaterThan(0);
      // 每种至少五个例子：模型靠例子学句法，例子不够它就退回描述句
      expect(styleExamples(style).length).toBeGreaterThanOrEqual(5);
    }
  });

  it('默认命名法是地点与时刻', () => {
    expect(DEFAULT_TITLE_STYLE).toBe('scene');
    expect(TITLE_STYLES[0]!.id).toBe('scene');
  });

  it('语感参照只有这五类的写法，且不含破折号模板', () => {
    expect(TITLE_EXAMPLES).toContain('青石桥，清晨五点');
    expect(TITLE_EXAMPLES).toContain('绝望');
    expect(TITLE_EXAMPLES).toContain('乳汁与肌肉');
    expect(TITLE_EXAMPLES).toContain('离开栖息处');
    expect(TITLE_EXAMPLES).toContain('无题 No.07');
    // 上一版的示例里有一条「香豌豆—友谊」，正是它把模型带进 X—Y 模板
    expect(TITLE_EXAMPLES.some((t) => t.includes('—'))).toBe(false);
  });

  it('未知 id 回落到默认写法', () => {
    expect(getTitleStyle(undefined).id).toBe('scene');
    expect(getTitleStyle('nonsense').id).toBe('scene');
    expect(getTitleStyle('').id).toBe('scene');
  });
});

describe('旧 id 归一化（老项目不回落默认值）', () => {
  const legacy: Array<[string, string]> = [
    ['literary', 'state'],
    ['plain', 'scene'],
    ['poetic', 'relation'],
    ['cinematic', 'scene'],
    ['concise', 'scene'],
    ['scale', 'relation'],
  ];

  it.each(legacy)('%s → %s', (oldId, newId) => {
    expect(normalizeTitleStyle(oldId)).toBe(newId);
    expect(getTitleStyle(oldId).id).toBe(newId);
  });

  it('现行五种 id 原样通过', () => {
    for (const id of ['scene', 'state', 'relation', 'moment', 'symbol']) {
      expect(normalizeTitleStyle(id)).toBe(id);
    }
  });

  it('空值 / 空白回落默认', () => {
    expect(normalizeTitleStyle(undefined)).toBe('scene');
    expect(normalizeTitleStyle('   ')).toBe('scene');
  });
});

describe('提示词里的命名法', () => {
  const build = (titleStyle: string, existingTitles: string[] = []): string =>
    buildAnalyzePrompt({
      hasImage: true,
      style: { titleStyle: titleStyle as unknown as TitleStyle, existingTitles },
    });

  it('旧 id 进提示词时已经被归一成新写法', () => {
    const prompt = build('literary');
    expect(prompt).toContain('处境');
    expect(prompt).not.toContain('标题命名法：引语');
  });

  it('提示词里有五种写法的名字，没有旧 id 的英文名', () => {
    // 五种写法那一节在 SYSTEM_PROMPT 里（buildAnalyzePrompt 只拼「本次写作要求」）
    for (const label of ['地点与时刻', '处境', '关系', '临界点', '无题 / 编号']) {
      expect(SYSTEM_PROMPT).toContain(label);
    }
    expect(/literary|cinematic|concise|poetic/.test(SYSTEM_PROMPT)).toBe(false);
    // 22 条获奖标题都带着「那张照片是什么」的一句注，模型才能学「标题 → 处境」的映射
    expect(SYSTEM_PROMPT).toContain('《信号》');
    expect(SYSTEM_PROMPT).toContain('《趴在抹香鲸上的北极熊》');
    expect(SYSTEM_PROMPT).toContain('《空间之间》');
  });

  it('已经用过两张破折号模板时，明确告诉模型额度用完了', () => {
    const prompt = build('scene', ['楼—水', '桥—灯']);
    expect(prompt).toContain('额度用完');
  });

  it('一张都没用时只提醒额度', () => {
    const prompt = build('scene', ['青石桥，清晨五点']);
    expect(prompt).toContain('整本额度两张');
  });
});

describe('polishTitle：别把成立的好标题改坏', () => {
  it('无题 / 编号保留数字与空格', () => {
    const { title } = polishTitle('无题 No.04', { titleStyle: 'symbol' });
    expect(title).toBe('无题 No.04');
  });

  it('地名加时刻不动', () => {
    const { title } = polishTitle('青石桥，清晨五点', { story: '青石桥在河边，清晨五点开市。', titleStyle: 'scene' });
    expect(title).toBe('青石桥，清晨五点');
  });

  it('关系式两物并置不动', () => {
    const { title } = polishTitle('乳汁与肌肉', { titleStyle: 'relation' });
    expect(title).toBe('乳汁与肌肉');
  });

  it('摄影腔形容词仍会被剔掉', () => {
    const { title } = polishTitle('静谧的盐', { titleStyle: 'scene' });
    expect(title).not.toContain('静谧');
  });

  it('超长标题压到 14 字以内', () => {
    const { title } = polishTitle('这是一句非常长的描述画面中所有人都在做的事的标题');
    expect(title.length).toBeLessThanOrEqual(14);
  });

  it('道具标签仍会被换成正文里的局面', () => {
    const { title } = polishTitle('蓝牌的车', { story: '车停在没人的路边，刚熄火，车灯还亮着。' });
    expect(title).not.toBe('蓝牌的车');
    expect(title.length).toBeGreaterThan(1);
  });
});
