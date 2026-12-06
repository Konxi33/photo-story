/** 搜索结果默认展开，但用户仍可收起；搜索状态不覆盖普通浏览状态。 */
export function isChangelogOpen(version: string, open: ReadonlySet<string>, searching: boolean, overrides: ReadonlyMap<string, boolean>): boolean {
  return searching ? (overrides.get(version) ?? true) : open.has(version);
}

/** 只改变当前可见版本，保留被筛选隐藏的版本状态。 */
export function setChangelogOpen(open: ReadonlySet<string>, versions: readonly string[], expanded: boolean): Set<string> {
  const next = new Set(open);
  for (const version of versions) {
    if (expanded) next.add(version);
    else next.delete(version);
  }
  return next;
}
