import { describe, expect, it } from 'vitest';
import { isChangelogOpen, setChangelogOpen } from '../changelog-expansion';

describe('更新日志展开状态', () => {
  it('当前版本只默认展开，可以收起再展开', () => {
    const initial = new Set(['0.9.4']);
    const closed = setChangelogOpen(initial, ['0.9.4'], false);
    expect(isChangelogOpen('0.9.4', closed, false, new Map())).toBe(false);
    expect(initial.has('0.9.4')).toBe(true);
    expect(setChangelogOpen(closed, ['0.9.4'], true).has('0.9.4')).toBe(true);
  });
  it('搜索默认展开但允许单条收起，清空搜索还原普通状态', () => {
    const open = new Set(['current']);
    expect(isChangelogOpen('old', open, true, new Map())).toBe(true);
    const overrides = new Map([['old', false], ['current', false]]);
    expect(isChangelogOpen('old', open, true, overrides)).toBe(false);
    expect(isChangelogOpen('current', open, false, overrides)).toBe(true);
    expect(isChangelogOpen('old', open, false, overrides)).toBe(false);
  });
  it('批量收起只作用于可见版本，不清空隐藏版本状态', () => {
    const open = new Set(['current', 'hidden']);
    expect([...setChangelogOpen(open, ['current'], false)]).toEqual(['hidden']);
    expect([...setChangelogOpen(open, [], false)]).toEqual([...open]);
  });
});
