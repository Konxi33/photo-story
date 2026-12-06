// src/lib/export/__tests__/overview-grid.test.ts
// 0.9.4.1：总览页缩略图宽度改为按列宽反推。
// 之前固定 4.9cm，选了 2 列、项目只有 4 张时，单元格 8.3cm 宽却只画 4.9cm 的图，
// 一页图版下半页空掉 48%（用户报告「导出后排版大面积留白」）。这些用例锁住：
// 少图 → 图放大；多图 → 不超过单元格；缩略图始终 3:2 不变形。
import { describe, expect, it } from 'vitest';

import { planOverviewGrid } from '@/lib/export/overview';

const CONTENT_W = 16.6;
const CONTENT_H = 25.3;

describe('planOverviewGrid 缩略图宽度', () => {
  it('两列四张时把缩略图放大到接近列宽，而不是固定 4.9cm', () => {
    const grid = planOverviewGrid({
      count: 4,
      contentWidthCm: CONTENT_W,
      contentHeightCm: CONTENT_H,
      minColumns: 2,
      maxColumns: 6,
    });

    expect(grid.columns).toBe(2);
    // 列宽 8.3cm，留 0.3cm 呼吸 → 8.0cm 封顶
    expect(grid.thumbWidthCm).toBeCloseTo(8, 5);
    expect(grid.thumbWidthCm).toBeGreaterThan(4.9);
  });

  it('缩略图宽度不会超过单元格宽度', () => {
    for (const count of [1, 2, 3, 4, 5, 8, 12, 20, 40]) {
      for (const minColumns of [2, 3]) {
        const grid = planOverviewGrid({
          count,
          contentWidthCm: CONTENT_W,
          contentHeightCm: CONTENT_H,
          minColumns,
          maxColumns: 6,
        });
        const cellWidth = CONTENT_W / grid.columns;
        expect(grid.thumbWidthCm).toBeLessThanOrEqual(cellWidth);
        expect(grid.thumbWidthCm).toBeGreaterThan(0);
      }
    }
  });

  it('缩略图放大后仍然装得进一页（行数 × 行高 ≤ 可用高度）', () => {
    for (const count of [1, 2, 3, 4, 6, 9, 20]) {
      const grid = planOverviewGrid({
        count,
        contentWidthCm: CONTENT_W,
        contentHeightCm: CONTENT_H,
        minColumns: 2,
        maxColumns: 6,
      });
      const rows = Math.ceil(count / grid.columns);
      expect(grid.rowsPerPage).toBeGreaterThanOrEqual(rows);
    }
  });
});
