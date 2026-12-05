// src/lib/export/__tests__/word-band-budget.test.ts
// 0.9.4：Word 照片页「纵向预算」的单元测试。
//
// 为什么单独钉这几条：0.9.1 出来的册子 26 页里有 4 页是「一整页只有一行类别：雨夜」，
// 根因全在这一层算术 —— 图高预算算多了、窄栏宽度换算口径不一致。
// 这些是纯函数，能把「文字 + 图 绝不超过版心」这条底线钉死在测试里。
import { describe, expect, it } from 'vitest';
import {
  imageBudgetCm,
  narrowTextWidthCm,
  NARROW_TEXT_INSET_CM,
  PAGE_TAIL_RESERVE_CM,
} from '@/lib/export/word-grid';

const A4_CONTENT_CM = 16.6; // 版心宽
const A4_HEIGHT_CM = 25.28; // 版心高

describe('imageBudgetCm', () => {
  it('文字 + 图 永远不超过「版心高 − 页底余量」', () => {
    const text = 8;
    const { fillCm } = imageBudgetCm({
      contentHeightCm: A4_HEIGHT_CM,
      contentCm: A4_CONTENT_CM,
      headingCm: 0,
      textHeightCm: text,
      aspect: 3 / 2,
    });
    expect(text + fillCm).toBeLessThanOrEqual(A4_HEIGHT_CM - PAGE_TAIL_RESERVE_CM + 1e-9);
  });

  it('横构图照片被纸宽锁死：多给的纵向空间它用不上', () => {
    const { frameCm, fillCm } = imageBudgetCm({
      contentHeightCm: A4_HEIGHT_CM,
      contentCm: A4_CONTENT_CM,
      headingCm: 0,
      textHeightCm: 2,
      aspect: 3 / 2,
    });
    // 高度预算还剩二十来厘米，但 16.6cm 宽的 3:2 图最高只有 11.07cm
    expect(frameCm).toBeGreaterThan(11.5);
    expect(fillCm).toBeCloseTo(A4_CONTENT_CM / 1.5, 5);
  });

  it('竖构图照片吃满纵向预算（不被宽度卡住）', () => {
    const { fillCm } = imageBudgetCm({
      contentHeightCm: A4_HEIGHT_CM,
      contentCm: A4_CONTENT_CM,
      headingCm: 0,
      textHeightCm: 12,
      aspect: 2 / 3,
    });
    expect(fillCm).toBeCloseTo(A4_HEIGHT_CM - 12 - PAGE_TAIL_RESERVE_CM, 5);
  });

  it('章头占的高度从照片预算里扣掉，而不是让正文自己挤', () => {
    const noHeading = imageBudgetCm({
      contentHeightCm: A4_HEIGHT_CM,
      contentCm: A4_CONTENT_CM,
      headingCm: 0,
      textHeightCm: 10,
      aspect: 2 / 3,
    });
    const withHeading = imageBudgetCm({
      contentHeightCm: A4_HEIGHT_CM,
      contentCm: A4_CONTENT_CM,
      headingCm: 2.4,
      textHeightCm: 10,
      aspect: 2 / 3,
    });
    expect(noHeading.fillCm - withHeading.fillCm).toBeCloseTo(2.4, 5);
  });

  it('文字再多也至少留 4.6cm 给照片（不会缩成一条）', () => {
    const { frameCm } = imageBudgetCm({
      contentHeightCm: A4_HEIGHT_CM,
      contentCm: A4_CONTENT_CM,
      headingCm: 2.4,
      textHeightCm: A4_HEIGHT_CM,
      aspect: 3 / 2,
    });
    expect(frameCm).toBeCloseTo(4.6, 5);
  });

  it('版心特别高时照片高度封顶 18cm（再多就不像画册内页了）', () => {
    const { frameCm } = imageBudgetCm({
      contentHeightCm: 40,
      contentCm: A4_CONTENT_CM,
      headingCm: 0,
      textHeightCm: 1,
      aspect: 2 / 3,
    });
    expect(frameCm).toBeCloseTo(18, 5);
  });
});

describe('narrowTextWidthCm', () => {
  it('并排页右栏的可用宽度比栏宽窄一个内边距', () => {
    expect(narrowTextWidthCm(6)).toBeCloseTo(6 - NARROW_TEXT_INSET_CM, 10);
  });

  it('内边距要盖住 Word 的栏间距，否则估算比实排少一行', () => {
    // COLUMN_GAP_TWIPS = 300 twips = 0.529cm，内边距必须不小于它
    expect(NARROW_TEXT_INSET_CM).toBeGreaterThanOrEqual(0.529 - 1e-9);
  });
});
