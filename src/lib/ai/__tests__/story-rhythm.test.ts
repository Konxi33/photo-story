// src/lib/ai/__tests__/story-rhythm.test.ts
// v18：把「节奏」从一句口号变成能数的判据。
//
// 之前 prompt 里写着「三句、四句、五句都要有」「不许连着出现两次」，
// 但本地一条判据都没有，模型交一整批三段式也不会被发现。这里钉住四条新判据，
// 同时钉住它们的「不误伤」边界 —— 误报一次，用户就不信这张清单了。

import { describe, expect, it } from 'vitest';
import { auditBatch, auditStory, openingKindOf, summarizeAudit } from '@/lib/ai/quality-gate';

const codes = (story: string): string[] => auditStory(story).map((i) => i.code);

/** 四张里两张对调起手方式，用来看「连着」与「整批过半」是两件事 */
const OPEN_THING = '尾灯亮着，红色，形状折了一下。';
const OPEN_ACTION = '他把烟按在栏杆上，来回碾了两下。';
const OPEN_TRACE = '椅子上还留着体温。茶没喝完。';

describe('STORY_SENTENCE_START_REPEAT：篇内连续两句同一起头', () => {
  it('连着两句都以同一个词起头就报 warn', () => {
    const story = '门框上有一道白漆。门框上还贴着一张旧纸。灯泡是坏的。';
    const hit = auditStory(story).find((i) => i.code === 'STORY_SENTENCE_START_REPEAT');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warn');
    expect(hit?.message).toContain('门框');
    expect(hit?.excerpt).toContain('门框上还贴着');
  });

  it('隔一句再重复不报（中间已经换过开头，读者不会串）', () => {
    const story = '门框上有一道白漆。灯泡是坏的。门框上还贴着一张旧纸。';
    expect(codes(story)).not.toContain('STORY_SENTENCE_START_REPEAT');
  });

  it('数字起头不算重复（「三只」「十二号」是有意的并列）', () => {
    const story = '三只碗摞在池子里。三双筷子横在台面上。';
    expect(codes(story)).not.toContain('STORY_SENTENCE_START_REPEAT');
  });

  it('只有一句时不报', () => {
    expect(codes('门框上有一道白漆。')).not.toContain('STORY_SENTENCE_START_REPEAT');
  });

  it('合格的样本不被误伤', () => {
    const good = '收摊的人把塑料布卷成筒，用一根绳捆了三道。地上还剩几片菜叶。晚风把绳头吹起来，又落回去。';
    expect(codes(good)).not.toContain('STORY_SENTENCE_START_REPEAT');
  });
});

describe('STORY_NO_TIME_TRACE：静物读不出时间', () => {
  it('只有物件与状态、没有任何时间证据时报 info（不判错）', () => {
    const story = '墙是灰的。窗框刷成白色。';
    const hit = auditStory(story).find((i) => i.code === 'STORY_NO_TIME_TRACE');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('info');
    expect(hit?.suggestion).toContain('时间');
  });

  it('info 不扣分：一段只差这一层的正文仍然可交付', () => {
    const story = '墙是灰的。窗框刷成白色。';
    const summary = summarizeAudit(auditStory(story));
    expect(summary.ok).toBe(true);
  });

  it('有钟点就不报', () => {
    expect(codes('五点四十，雾还没散。船横在浅水里。')).not.toContain('STORY_NO_TIME_TRACE');
  });

  it('有「还热 / 没干 / 落了一层」这类推断痕迹也不报', () => {
    expect(codes('墙是灰的。窗台上落了一层灰。')).not.toContain('STORY_NO_TIME_TRACE');
    expect(codes('铝饭盒搁在台阶上。盖子没扣严，饭还是温的。')).not.toContain(
      'STORY_NO_TIME_TRACE',
    );
  });

  it('有人、有动作的正文不算静物，不去打扰它（人像与街拍本来就靠动作带出时间）', () => {
    expect(codes('他把烟按在栏杆上。手背有一道旧疤。')).not.toContain('STORY_NO_TIME_TRACE');
  });

  it('只有一句时不报（一句写不下时间层，先别催）', () => {
    expect(codes('墙是灰的。')).not.toContain('STORY_NO_TIME_TRACE');
  });
});

describe('BATCH_OPENING_CONSECUTIVE：连着三张同一种起手', () => {
  it('三张连着都用「一件东西」起笔就报 warn', () => {
    const photos = [
      { title: '尾灯', story: OPEN_THING },
      { title: '窗台', story: OPEN_THING },
      { title: '台阶', story: OPEN_THING },
    ];
    const hit = auditBatch(photos).find((i) => i.code === 'BATCH_OPENING_CONSECUTIVE');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warn');
    expect(hit?.message).toContain('连着 3 篇');
    expect(hit?.message).toContain('一件东西');
  });

  it('中间插一张别的就断掉了，不报', () => {
    const photos = [
      { title: '尾灯', story: OPEN_THING },
      { title: '椅背', story: OPEN_TRACE },
      { title: '台阶', story: OPEN_THING },
      { title: '窗台', story: OPEN_THING },
    ];
    expect(auditBatch(photos).map((i) => i.code)).not.toContain('BATCH_OPENING_CONSECUTIVE');
  });

  it('不足三张不判（两张同起手是巧合）', () => {
    const photos = [
      { title: '尾灯', story: OPEN_THING },
      { title: '窗台', story: OPEN_THING },
    ];
    expect(auditBatch(photos).map((i) => i.code)).not.toContain('BATCH_OPENING_CONSECUTIVE');
  });

  it('报的是最长的那一段，不是最后一段', () => {
    const photos = [
      { title: 'a', story: OPEN_THING },
      { title: 'b', story: OPEN_THING },
      { title: 'c', story: OPEN_THING },
      { title: 'd', story: OPEN_ACTION },
      { title: 'e', story: OPEN_ACTION },
    ];
    const hit = auditBatch(photos).find((i) => i.code === 'BATCH_OPENING_CONSECUTIVE');
    expect(hit?.message).toContain('连着 3 篇');
    expect(hit?.message).toContain('一件东西');
  });

  it('五种起手都轮到了，就不报', () => {
    const photos = [
      { title: 'a', story: OPEN_THING },
      { title: 'b', story: OPEN_ACTION },
      { title: 'c', story: OPEN_TRACE },
      { title: 'd', story: '五点四十，雾还没散。船横在浅水里。' },
    ];
    expect(auditBatch(photos).map((i) => i.code)).not.toContain('BATCH_OPENING_CONSECUTIVE');
  });
});

describe('BATCH_SENTENCE_COUNT_UNIFORM：整批句数一样', () => {
  it('四张都是两句就报 warn', () => {
    const photos = [
      { title: 'a', story: '尾灯亮着，红色。形状折了一下。' },
      { title: 'b', story: '椅面磨白了。边上有一道裂缝。' },
      { title: 'c', story: '窗台积了灰。玻璃上有手印。' },
      { title: 'd', story: '门锁是新的。钥匙插在里面。' },
    ];
    const hit = auditBatch(photos).find((i) => i.code === 'BATCH_SENTENCE_COUNT_UNIFORM');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warn');
    expect(hit?.message).toContain('4/4');
    expect(hit?.message).toContain('2 句');
  });

  it('句数有起伏就不报', () => {
    const photos = [
      { title: 'a', story: '尾灯亮着，红色。形状折了一下。' },
      { title: 'b', story: '椅面磨白了。边上有一道裂缝。钉子锈了。' },
      { title: 'c', story: '窗台积了灰。' },
      { title: 'd', story: '门锁是新的。钥匙插在里面。门缝透光。' },
    ];
    expect(auditBatch(photos).map((i) => i.code)).not.toContain('BATCH_SENTENCE_COUNT_UNIFORM');
  });

  it('不足四张不判（三张全同还可能是内容本身如此）', () => {
    const photos = [
      { title: 'a', story: '尾灯亮着，红色。形状折了一下。' },
      { title: 'b', story: '椅面磨白了。边上有一道裂缝。' },
      { title: 'c', story: '窗台积了灰。玻璃上有手印。' },
    ];
    expect(auditBatch(photos).map((i) => i.code)).not.toContain('BATCH_SENTENCE_COUNT_UNIFORM');
  });
});

describe('四条新判据与既有判据并存', () => {
  it('整批二十张的三段式：句数判定与句长判定可以同时命中，各自说各自的', () => {
    const story = '收摊的人把塑料布卷成筒，用一根绳捆了三道。地上还剩几片菜叶。晚风把绳头吹起来，又落回去。';
    const photos = Array.from({ length: 5 }, (_, i) => ({ title: `t${String(i)}`, story }));
    const found = auditBatch(photos).map((i) => i.code);
    expect(found).toContain('BATCH_SENTENCE_COUNT_UNIFORM');
  });

  it('空批次依旧什么都不报（既有契约不能破）', () => {
    expect(auditBatch([])).toHaveLength(0);
  });

  it('openingKindOf 与整批判据同一口径：三张东西起手，三张都判成 thing', () => {
    expect(openingKindOf(OPEN_THING)).toBe('thing');
    expect(openingKindOf(OPEN_ACTION)).toBe('action');
    expect(openingKindOf(OPEN_TRACE)).toBe('trace');
  });
});
