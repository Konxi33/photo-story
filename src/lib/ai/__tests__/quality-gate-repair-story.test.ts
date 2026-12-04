// src/lib/ai/__tests__/quality-gate-repair-story.test.ts
// 0.9.2（v17）：正文的确定性二次精修。
// 这里最要紧的不是「坏文案被改了」，而是「好文案一根手指都没碰」，
// 以及「改完还不如原文时，必须原样退回」。

import { describe, expect, it } from 'vitest';

import { auditStory, repairStory, type AuditCode } from '@/lib/ai/quality-gate';

const codes = (story: string): AuditCode[] => auditStory(story).map((issue) => issue.code);

/** 四句：前两句合格，末句是升华套话 */
const WITH_CLICHE_END =
  '后视镜上挂着一条红布。风停了，它垂下来，贴着车门。车门上有一道白漆，是别人蹭的。这一刻，时间停住了，一切都值得被记住。';

/** 四句：中间夹一句器材参数 */
const WITH_EQUIPMENT =
  '门框上挂着灯泡。灯丝断了一截，剩下半圈还在亮。用的是 50mm 镜头，光圈开到 f/1.8。墙上的影子只有半人高，边上一道裂缝从门楣斜着下来。';

/** 四句：中间夹一句拍摄过程 */
const WITH_PROCESS =
  '门口的石阶上搁着一只碗。碗底还留着一层米汤，边上压着一双筷子。我在门口站了很久，才按下快门。台阶第二级缺了一角，露出里面的砖。';

const GOOD = '收摊的人把塑料布卷成筒，用一根绳捆了三道。地上还剩几片菜叶。晚风把绳头吹起来，又落回去。';

describe('repairStory：好文案不动', () => {
  it('无硬伤的正文原样返回，notes 为空', () => {
    const result = repairStory(GOOD);
    expect(result.changed).toBe(false);
    expect(result.story).toBe(GOOD);
    expect(result.notes).toEqual([]);
    expect(result.remaining).toEqual(result.issues);
  });

  it('只有 warn 级问题（时间开头）时也不动手', () => {
    const story = '五点四十，雾还没散。船横在浅水里，缆绳绷着。岸上一个人也没有。';
    const result = repairStory(story);
    expect(result.changed).toBe(false);
    expect(result.story).toBe(story);
  });

  it('空串不会被改成非空', () => {
    const result = repairStory('');
    expect(result.changed).toBe(false);
    expect(result.story).toBe('');
  });
});

describe('repairStory：砍结尾升华句', () => {
  it('删掉末句，且 STORY_CLICHE_ENDING 消失', () => {
    const result = repairStory(WITH_CLICHE_END);
    expect(result.changed).toBe(true);
    expect(result.story).not.toContain('这一刻');
    expect(result.story.endsWith('是别人蹭的。')).toBe(true);
    expect(codes(result.story)).not.toContain('STORY_CLICHE_ENDING');
    expect(result.remaining.map((i) => i.code)).not.toContain('STORY_CLICHE_ENDING');
  });

  it('notes 说清动了哪一刀、动了几句', () => {
    const result = repairStory(WITH_CLICHE_END);
    expect(result.notes.join('')).toContain('砍掉结尾升华句');
    expect(result.notes.join('')).toContain('1 句');
  });

  it('连续两句升华就一起砍掉', () => {
    const story =
      '灯泡亮着，灯丝断了一截。墙上的影子拉得很长。台面上落了一层灰，指尖按上去能留下印子。这一刻，时间停住了。岁月就这样流过去。';
    const result = repairStory(story);
    expect(result.changed).toBe(true);
    expect(result.story).not.toContain('这一刻');
    expect(result.story).not.toContain('岁月');
    expect(result.notes.join('')).toContain('2 句');
  });

  it('只剩一句时不许砍到空', () => {
    const story = '这一刻，时间仿佛停住了。';
    const result = repairStory(story);
    expect(result.changed).toBe(false);
    expect(result.story).toBe(story);
  });

  it('砍完会短于 minChars 就退回原文', () => {
    const story = '灯泡亮着。这一刻，时间仿佛停住了。';
    const result = repairStory(story, { minChars: 40 });
    expect(result.changed).toBe(false);
    expect(result.story).toBe(story);
    // 放宽下限后同一段就值得改了
    const loose = repairStory(story, { minChars: 4 });
    expect(loose.changed).toBe(true);
    expect(loose.story).toBe('灯泡亮着。');
  });
});

describe('repairStory：删整句器材 / 拍摄过程', () => {
  it('删掉器材句，保留具体观察', () => {
    const result = repairStory(WITH_EQUIPMENT);
    expect(result.changed).toBe(true);
    expect(result.story).not.toContain('50mm');
    expect(result.story).toContain('门框上挂着灯泡。');
    expect(result.story).toContain('墙上的影子只有半人高');
    expect(result.remaining.map((i) => i.code)).not.toContain('STORY_EQUIPMENT');
  });

  it('删掉拍摄过程句，保留具体观察', () => {
    const result = repairStory(WITH_PROCESS);
    expect(result.changed).toBe(true);
    expect(result.story).not.toContain('按下快门');
    expect(result.story).toContain('门口的石阶上搁着一只碗。');
    expect(result.story).toContain('台阶第二级缺了一角');
    expect(result.remaining.map((i) => i.code)).not.toContain('STORY_PHOTO_PROCESS');
  });

  it('删完只剩一句就退回原文（不成段不如不改）', () => {
    const story = '门框上挂着灯泡。用的是 50mm 镜头，光圈开到 f/1.8。';
    const result = repairStory(story, { minChars: 4 });
    expect(result.changed).toBe(false);
    expect(result.story).toBe(story);
  });

  it('notes 记的是「删了哪一类」，不是「改好了」', () => {
    const result = repairStory(WITH_EQUIPMENT);
    expect(result.notes.join('')).toContain('删掉拍摄过程 / 器材句');
  });
});

describe('repairStory：改写结果必须真的更好', () => {
  it('改完的 error 数严格少于改前', () => {
    for (const story of [WITH_CLICHE_END, WITH_EQUIPMENT, WITH_PROCESS]) {
      const result = repairStory(story);
      expect(result.changed).toBe(true);
      const before = result.issues.filter((i) => i.severity === 'error').length;
      const after = result.remaining.filter((i) => i.severity === 'error').length;
      expect(after).toBeLessThan(before);
    }
  });

  it('changed 为 true 时正文一定变短（只删不加）', () => {
    for (const story of [WITH_CLICHE_END, WITH_EQUIPMENT, WITH_PROCESS]) {
      const result = repairStory(story);
      expect(result.story.length).toBeLessThan(story.length);
    }
  });

  it('不改标点风格，也不新增句号', () => {
    const result = repairStory(WITH_EQUIPMENT);
    expect(result.story.endsWith('。')).toBe(true);
    expect(result.story).not.toContain('。。');
  });

  it('纯函数：同样输入两次结果相同', () => {
    expect(repairStory(WITH_CLICHE_END)).toEqual(repairStory(WITH_CLICHE_END));
  });
});
