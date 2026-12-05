// src/lib/export/__tests__/ppt-book-type.test.ts
// 0.9.4：PPT book 版式「按页自适应字号」的单元测试。
//
// 为什么钉这几条：0.9.1 是每块各自拟合、单页再放大一轮，同一份册子里出现
// 24.4 / 13.42 / 12.92 / 7.4 四档字号，翻页时字号一跳观感就散。
// 改成「先全书扫一遍定一个字号，剩余高度全给段间呼吸」之后，
// 需要保证的是：满页收紧、空页拉开，而字号只有一档。
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BODY_PT_MAX,
  BODY_PT_MIN,
  GAP_BASE,
  PAGE_TAIL_AIR,
  bookBlocks,
  bodyFitFor,
  columnHeightAt,
  groupBookColumns,
  type BookItem,
} from '@/lib/export/pptx';

const item = (patch: Partial<BookItem>): BookItem => ({
  id: 'story',
  x: 5.2,
  y: 1.6,
  w: 3.6,
  h: 2.4,
  fontPt: 11,
  text: '雨夜里那家老面馆的招牌还亮着，玻璃上凝着水汽。',
  isTitle: false,
  boxW: 3.54,
  inline: false,
  labelH: 0.17,
  ...patch,
});

describe('bookBlocks', () => {
  it('字号越大占的高度越大（同一块文字）', () => {
    const block = item({});
    expect(bookBlocks(block, 13)).toBeGreaterThan(bookBlocks(block, 11));
  });

  it('行内块不单独占标签行，比非行内块矮约一个标签的高度', () => {
    const inline = item({ inline: true, labelH: 0.17 });
    const stacked = item({ inline: false, labelH: 0.17 });
    expect(bookBlocks(stacked, 11) - bookBlocks(inline, 11)).toBeCloseTo(0.17, 5);
  });

  it('永远不小于 0.12in —— 再短的块也要能点得中', () => {
    expect(bookBlocks(item({ text: '雨' }), 9)).toBeGreaterThanOrEqual(0.12);
  });
});

describe('columnHeightAt', () => {
  it('等于各块高度之和加上段间距', () => {
    const list = [item({ id: 'a' }), item({ id: 'b' }), item({ id: 'c' })];
    const sum = list.reduce((acc, it) => acc + bookBlocks(it, 12), 0);
    expect(columnHeightAt(list, 12, 20, 0.4)).toBeCloseTo(sum + 2 * 0.4, 6);
  });

  it('单块没有段间距', () => {
    const list = [item({})];
    expect(columnHeightAt(list, 12, 20, 0.4)).toBeCloseTo(bookBlocks(list[0], 12), 6);
  });

  it('标题块用标题字号，正文块用正文字号', () => {
    const list = [item({ id: 'title', isTitle: true, inline: false, labelH: 0 })];
    const asTitle = columnHeightAt(list, 11, 26, GAP_BASE);
    const asBody = columnHeightAt(list, 11, 11, GAP_BASE);
    expect(asTitle).toBeGreaterThan(asBody);
  });
});

describe('bodyFitFor', () => {
  it('空间充足时给到上限，不会无限放大', () => {
    const list = [item({})];
    expect(bodyFitFor(list, 20, 20, BODY_PT_MAX)).toBeCloseTo(BODY_PT_MAX, 5);
  });

  it('空间不够时给出「刚好放得下」的那个字号', () => {
    const list = [item({ text: '雨夜里那家老面馆的招牌还亮着，玻璃上凝着水汽。'.repeat(6) })];
    const budget = 1.8;
    const size = bodyFitFor(list, 20, budget, BODY_PT_MAX);
    expect(size).toBeLessThan(BODY_PT_MAX);
    // 取到的这一档必须真的放得下
    expect(columnHeightAt(list, size, 20, GAP_BASE)).toBeLessThanOrEqual(budget + 1e-9);
  });

  it('再挤也不低于下限 —— 低于它就不像正文了，宁可整栏缩放', () => {
    const list = [item({ text: '雨'.repeat(400) })];
    expect(bodyFitFor(list, 20, 0.5, BODY_PT_MAX)).toBeCloseTo(BODY_PT_MIN, 5);
  });

  it('文字越多，定出来的字号越小（满页收紧）', () => {
    const light = bodyFitFor([item({ text: '雨夜里那家老面馆的招牌还亮着。' })], 20, 3, BODY_PT_MAX);
    const heavy = bodyFitFor(
      [item({ text: '雨夜里那家老面馆的招牌还亮着，玻璃上凝着水汽。'.repeat(8) })],
      20,
      3,
      BODY_PT_MAX,
    );
    expect(heavy).toBeLessThan(light);
  });

  it('空页不会被抬高上限之外：充盈靠段间距，不靠字号', () => {
    // 同一份空页，无论预算多富余，字号都停在 cap
    const list = [item({ text: '雨' })];
    expect(bodyFitFor(list, 20, 5, 13)).toBeCloseTo(13, 5);
    expect(bodyFitFor(list, 20, 12, 13)).toBeCloseTo(13, 5);
  });
});

describe('groupBookColumns', () => {
  it('同一左边界归为一栏，栏内按画布上下排序', () => {
    const cols = groupBookColumns([
      item({ id: 'b', x: 5.2, y: 3.2 }),
      item({ id: 'a', x: 5.2, y: 1.6 }),
      item({ id: 'c', x: 0.55, y: 1.2 }),
    ]);
    expect(cols.size).toBe(2);
    const right = [...cols.entries()].find(([key]) => key > 300)?.[1] ?? [];
    expect(right.map((it) => it.id)).toEqual(['a', 'b']);
  });

  it('浮点抖动不会把同一栏拆成两栏', () => {
    const cols = groupBookColumns([item({ x: 5.2 }), item({ x: 5.2000001 })]);
    expect(cols.size).toBe(1);
  });
});

describe('页底安全余量', () => {
  it('PAGE_TAIL_AIR 小于一个标签行高，否则页底会看起来空一截', () => {
    expect(PAGE_TAIL_AIR).toBeLessThan(0.25);
    expect(PAGE_TAIL_AIR).toBeGreaterThan(0.1);
  });

  beforeEach(() => {
    expect(GAP_BASE).toBeGreaterThan(0);
  });

  it('段间距的起点必须大于 0，否则块会粘在一起', () => {
    expect(GAP_BASE).toBeGreaterThanOrEqual(0.15);
  });
});
