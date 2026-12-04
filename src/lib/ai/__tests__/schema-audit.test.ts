// src/lib/ai/__tests__/schema-audit.test.ts
// 0.9.1：生成后自检接进归一化流程了没有。
//
// quality-gate 本身是纯函数，单独有测试；这里钉住的是「它真的被 schema.ts 调用了，
// 而且只把硬伤（error）写进 warnings」——两条约束：
// 1) 用户能看到的提示里必须出现自检结论（否则这一层等于没接）；
// 2) 口味类问题不该刷屏（一段合格的文案不应该凭空多出几条提示）。

import { describe, expect, it } from 'vitest';
import { normalizePhotoAnalysis, parsePhotoAnalysis } from '@/lib/ai/schema';
import type { PhotoAnalysis } from '@/types/domain';

function story(overrides: Partial<PhotoAnalysis> = {}): string {
  return JSON.stringify({
    title: '未熄',
    story: '后视镜上挂着一条红布。风停了，它垂下来，贴着车门。车门上有一道白漆，是别人蹭的。',
    technique: {
      composition: '车占左边',
      lighting: '路灯从右上方来',
      color: '红与灰',
      lens: '贴近拍',
      post: '压高光',
    },
    params: {
      focalLength: '35mm',
      aperture: 'f/2',
      shutter: '1/60s',
      iso: 'ISO 800',
      colorGrade: '冷暖对半',
    },
    whyGood: ['红布在大片灰里只有一处', '白漆说明了这辆车停过别人身边'],
    improve: ['再等一会儿让路灯亮'],
    imitate: ['找这种一红一灰的对比'],
    score: {
      overall: 78,
      breakdown: {
        composition: 78,
        lighting: 76,
        color: 80,
        subject: 77,
        timing: 78,
        technique: 79,
      },
    },
    scoreAdvice: ['机位再低一点'],
    tags: ['红布', '后视镜', '夜'],
    mood: '冷·静',
    alt: '一辆车停在墙边，后视镜挂着红布',
    ...overrides,
  });
}

describe('schema 接上自检', () => {
  it('合格文案不产生自检提示（口味问题不刷屏）', () => {
    const outcome = parsePhotoAnalysis(story());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.warnings.some((w) => w.startsWith('文案自检：'))).toBe(false);
  });

  it('升华结尾这类硬伤会出现在 warnings 里', () => {
    // 模型爱写的收尾：前三句都合格，最后一句落到升华套话上。
    const bad =
      '后视镜上挂着一条红布。风停了，它垂下来，贴着车门。车门上有一道白漆。' +
      '这一刻，时间仿佛停住了，一切都值得被记住。';
    const outcome = parsePhotoAnalysis(story({ story: bad }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const auditLines = outcome.warnings.filter((w) => w.startsWith('文案自检：'));
    expect(auditLines.length).toBeGreaterThan(0);
    expect(auditLines.join('')).toContain('建议：');
  });

  it('正文里写器材参数会被点出来（收尾层删不掉这类句子）', () => {
    const bad = '红布挂在后视镜上。风停了，它贴着车门垂下来。参数是 50mm，光圈 f/1.8，白漆是别人蹭的。';
    const outcome = parsePhotoAnalysis(story({ story: bad }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.warnings.join('')).toContain('文案自检');
  });

  it('自检只报硬伤：两段式标题只算 warn，不进 warnings', () => {
    const parsed = JSON.parse(story({ title: '青石桥，清晨五点' })) as PhotoAnalysis & { mood: unknown };
    const input: PhotoAnalysis = { ...parsed, mood: '冷 静' };
    const out = normalizePhotoAnalysis(input, { titleRange: { min: 2, max: 12 } });
    expect(out.data.title.length).toBeGreaterThan(0);
    expect(out.warnings.some((w) => w.includes('TITLE_TEMPLATE_COMMA'))).toBe(false);
  });

  it('最多只报三条，不刷屏', () => {
    const bad =
      '这张照片里，画面左侧的斜线把人引向远处。用的是 50mm 镜头，光圈开到 f/1.8。' +
      '我在门口站了很久，才按下快门。这一刻，时间仿佛停住了。';
    const outcome = parsePhotoAnalysis(story({ story: bad, title: '粤B·8LZ09' }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.warnings.filter((w) => w.startsWith('文案自检：')).length).toBeLessThanOrEqual(3);
  });
});