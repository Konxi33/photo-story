// src/lib/ai/__tests__/copy-consistency.test.ts
// 0.9.2（v17）：评分与「好在哪 / 还能怎么改」的语气一致性。
// 判据全是可数的词表，因此这一层最怕两件事：误伤正常的好评、放过明显的打架。

import { describe, expect, it } from 'vitest';

import { auditCopyConsistency, type AuditCode } from '@/lib/ai/quality-gate';

const codes = (issues: { code: AuditCode }[]): AuditCode[] => issues.map((issue) => issue.code);

describe('高分（≥85）与否定判断', () => {
  it('85 分说画面杂乱 → COPY_SCORE_TONE_MISMATCH', () => {
    const issues = auditCopyConsistency({
      score: { overall: 88 },
      whyGood: ['光线落在半张桌上', '画面右侧略显杂乱'],
      improve: ['机位再低一点'],
    });
    expect(codes(issues)).toContain('COPY_SCORE_TONE_MISMATCH');
  });

  it('高分正常夸奖不拦（这是最常见的合格形态）', () => {
    const issues = auditCopyConsistency({
      score: { overall: 91 },
      whyGood: ['左侧门框压住画面重心', '光只照亮半张桌'],
      improve: ['快门再慢一档，让走过的人留影'],
    });
    expect(issues).toHaveLength(0);
  });

  it('84 分（差一分）就不该被这条规则管住', () => {
    const issues = auditCopyConsistency({
      score: { overall: 84 },
      whyGood: ['画面右侧略显杂乱'],
      improve: ['机位再低一点'],
    });
    expect(codes(issues)).not.toContain('COPY_SCORE_TONE_MISMATCH');
  });

  it('分数用不带对象的数字传进来同样生效', () => {
    const issues = auditCopyConsistency({
      score: 92,
      whyGood: ['主体不清，边缘有多余的人'],
    });
    expect(codes(issues)).toContain('COPY_SCORE_TONE_MISMATCH');
  });
});

describe('高分建议重拍', () => {
  it('90 分却说「建议重拍」→ COPY_SCORE_ADVICE_ON_HIGH', () => {
    const issues = auditCopyConsistency({
      score: { overall: 90 },
      whyGood: ['光比很大，暗部还有细节'],
      improve: ['建议重拍一次'],
    });
    expect(codes(issues)).toContain('COPY_SCORE_ADVICE_ON_HIGH');
  });

  it('高分提具体下一步（不重拍）不拦', () => {
    const issues = auditCopyConsistency({
      score: { overall: 89 },
      whyGood: ['光比很大，暗部还有细节'],
      improve: ['左上角那片高光压一点'],
    });
    expect(issues).toHaveLength(0);
  });

  it('70 分建议重拍完全合理，不拦', () => {
    const issues = auditCopyConsistency({
      score: { overall: 70 },
      whyGood: ['构图还算稳'],
      improve: ['这张建议重拍，把左边的人让开'],
    });
    expect(codes(issues)).not.toContain('COPY_SCORE_ADVICE_ON_HIGH');
  });
});

describe('低分（≤60）与无保留夸奖', () => {
  it('55 分说「无可挑剔」→ COPY_SCORE_PRAISE_ON_LOW', () => {
    const issues = auditCopyConsistency({
      score: { overall: 55 },
      whyGood: ['色彩近乎无可挑剔'],
      improve: ['对焦再确认一下'],
    });
    expect(codes(issues)).toContain('COPY_SCORE_PRAISE_ON_LOW');
  });

  it('低分克制地夸一点点不拦', () => {
    const issues = auditCopyConsistency({
      score: { overall: 58 },
      whyGood: ['右下角那只手的位置还算准'],
      improve: ['主体太小，换近一点'],
    });
    expect(issues).toHaveLength(0);
  });

  it('61 分正好在阈值之外，这条规则不管', () => {
    const issues = auditCopyConsistency({
      score: { overall: 61 },
      whyGood: ['这张几乎无可挑剔'],
    });
    expect(codes(issues)).not.toContain('COPY_SCORE_PRAISE_ON_LOW');
  });
});

describe('边界与输入形态', () => {
  it('没有分数时一律不判（自检不该凭空造问题）', () => {
    expect(
      auditCopyConsistency({ whyGood: ['画面杂乱'], improve: ['建议重拍'] }),
    ).toHaveLength(0);
    expect(auditCopyConsistency({ score: null, whyGood: ['画面杂乱'] })).toHaveLength(0);
  });

  it('whyGood / improve 缺失或为空时不抛异常', () => {
    expect(auditCopyConsistency({ score: 90 })).toHaveLength(0);
    expect(auditCopyConsistency({ score: 90, whyGood: [], improve: [] })).toHaveLength(0);
  });

  it('whyGood 传字符串与传数组等价', () => {
    const asArray = auditCopyConsistency({ score: 88, whyGood: ['画面杂乱'] });
    const asString = auditCopyConsistency({ score: 88, whyGood: '画面杂乱' });
    expect(codes(asString)).toEqual(codes(asArray));
  });

  it('分数不是有限数（NaN / Infinity）时当作没有分数', () => {
    expect(auditCopyConsistency({ score: Number.NaN, whyGood: ['画面杂乱'] })).toHaveLength(0);
    expect(auditCopyConsistency({ score: { overall: Number.POSITIVE_INFINITY } })).toHaveLength(0);
  });

  it('全部是 warn：不改分数，也不拦交付', () => {
    const issues = auditCopyConsistency({
      score: 90,
      whyGood: ['画面杂乱'],
      improve: ['建议重拍'],
    });
    expect(issues).toHaveLength(2);
    for (const issue of issues) {
      expect(issue.severity).toBe('warn');
      expect(issue.suggestion.length).toBeGreaterThan(0);
    }
  });

  it('纯函数：同样输入两次结果相同，且不修改入参', () => {
    const input = { score: { overall: 90 }, whyGood: ['画面杂乱'], improve: ['建议重拍'] };
    const snapshot = JSON.stringify(input);
    expect(auditCopyConsistency(input)).toEqual(auditCopyConsistency(input));
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
