// src/lib/ai/__tests__/score-praise.test.ts
// v18：90 分以上，「好在哪」必须是具体赞美。
//
// 之前只有 85 分（别写差评）和 60 分（别写好评）两档，中间那段最贵的分数反而没人管：
// 分数给到门面级别，理由却是一句「构图很棒」，换一张照片照样成立。
// 这一档的难点全在**不误伤**：一条具体就该放过，空缺更不该报。

import { describe, expect, it } from 'vitest';
import { auditCopyConsistency } from '@/lib/ai/quality-gate';

const codes = (input: Parameters<typeof auditCopyConsistency>[0]): string[] =>
  auditCopyConsistency(input).map((i) => i.code);

describe('COPY_SCORE_VAGUE_PRAISE：高分却只有空泛形容词', () => {
  it('90 分 + 纯空泛夸奖 → 报 warn', () => {
    const issues = auditCopyConsistency({ score: 92, whyGood: ['构图很美', '光影很漂亮'] });
    const hit = issues.find((i) => i.code === 'COPY_SCORE_VAGUE_PRAISE');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warn');
    expect(hit?.message).toContain('92');
    expect(hit?.suggestion).toContain('证据');
  });

  it('95 分 + 一句空泛 → 报（阈值是 90，不是恰好 90）', () => {
    expect(codes({ score: 95, whyGood: ['很有氛围'] })).toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('分数恰好 90 也要报（边界算在「以上」里）', () => {
    expect(codes({ score: 90, whyGood: ['很好看'] })).toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('字符串与数组两种形态一视同仁', () => {
    expect(codes({ score: 93, whyGood: '很出色' })).toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('分号 / 换行拆开的多条理由，每一条都空泛才报', () => {
    expect(codes({ score: 91, whyGood: '构图很棒；色彩很漂亮' })).toContain(
      'COPY_SCORE_VAGUE_PRAISE',
    );
  });
});

describe('不误伤：具体赞美、空缺、分数不够都不报', () => {
  it('只要有一条具体锚点就放过（其余空泛是写作习惯，不是分数问题）', () => {
    const issues = auditCopyConsistency({
      score: 93,
      whyGood: ['构图很棒', '光只照亮了半张桌，左上是全黑的'],
    });
    expect(issues.map((i) => i.code)).not.toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('91 分 + 两条都具体 → 一条都不报（既有断言不能破）', () => {
    const issues = auditCopyConsistency({
      score: 91,
      whyGood: ['左侧门框压住画面重心', '光只照亮半张桌'],
      improve: ['快门再慢一档，让走过的人留影'],
    });
    expect(issues).toHaveLength(0);
  });

  it('89 分不在这一档（差一分就不是门面）', () => {
    expect(codes({ score: 89, whyGood: ['构图很美'] })).not.toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('84 分不在这一档', () => {
    expect(codes({ score: 84, whyGood: ['很美'] })).not.toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('只有分数、没有「好在哪」时不报（没有理由可判）', () => {
    expect(auditCopyConsistency({ score: 90 })).toHaveLength(0);
    expect(auditCopyConsistency({ score: 90, whyGood: [], improve: [] })).toHaveLength(0);
  });

  it('「好在哪」是空的字符串不报', () => {
    expect(auditCopyConsistency({ score: 90, whyGood: '', improve: '' })).toHaveLength(0);
  });
});

describe('与既有三档共存', () => {
  it('90 分 + 差评词 + 劝重拍 → 仍然是 2 条（新档不许在这里多插一条）', () => {
    const issues = auditCopyConsistency({
      score: 90,
      whyGood: ['画面杂乱'],
      improve: ['建议重拍'],
    });
    expect(issues).toHaveLength(2);
    expect(issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['COPY_SCORE_TONE_MISMATCH', 'COPY_SCORE_ADVICE_ON_HIGH']),
    );
    expect(issues.map((i) => i.code)).not.toContain('COPY_SCORE_VAGUE_PRAISE');
  });

  it('一条文案最多同时踩两个高分档的坑：差评 + 空泛，各报各的', () => {
    const found = codes({ score: 91, whyGood: ['构图很美，但主体不清'], improve: ['建议重拍'] });
    expect(found).toContain('COPY_SCORE_TONE_MISMATCH');
    expect(found).toContain('COPY_SCORE_ADVICE_ON_HIGH');
  });

  it('纯函数：不改入参，也不随时间变', () => {
    const input = { score: 93, whyGood: ['构图很美'], improve: ['再等一会儿'] };
    const snapshot = JSON.stringify(input);
    auditCopyConsistency(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(auditCopyConsistency(input)).toEqual(auditCopyConsistency(input));
  });

  it('NaN / Infinity / 缺失分数一律不判', () => {
    expect(auditCopyConsistency({ score: Number.NaN, whyGood: ['很美'] })).toHaveLength(0);
    expect(auditCopyConsistency({ score: Number.POSITIVE_INFINITY, whyGood: ['很美'] })).toHaveLength(0);
    expect(auditCopyConsistency({ whyGood: ['很美'] })).toHaveLength(0);
  });
});
