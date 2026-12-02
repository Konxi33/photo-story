'use client';

// 更新日志：先给「这一版最重要的几件事」，细节按需展开。
// 0.8.9：以前每个版本的所有条目平铺成一长串，读者抓不到重点。现在：
//   - 每版按 src/lib/changelog-view.ts 的规则分成「要点 / 细节」，要点字号更大、带编号；
//   - 细节默认折叠成「还有 N 项改动」；
//   - 默认只展开最新版本，历史版本收成一行（版本号 · 日期 · 标题 · N 项）；
//   - 顶部搜索命中高亮、没有结果的版本隐藏；「只看要点」只留要点。

import { useMemo, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';

import { AppShell } from '@/components/app-shell';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { APP_VERSION } from '@/config/app';
import { CHANGELOGS } from '@/config/changelogs';
import { groupChangelogItems, isMajorVersion, matchesQuery, splitByQuery } from '@/lib/changelog-view';
import { cn } from '@/lib/utils';

/** 正文行宽：中文约 34 字一行，比整页宽读起来稳 */
const MEASURE = 'max-w-[72ch]';
/** 折叠动画时长，和设计令牌 --dur-2 一致 */
const EASE = 'duration-200 ease-[var(--ease-out)]';

/** 把文本按搜索词切开，命中的片段加底色 */
function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const segments = splitByQuery(text, query);
  if (!segments.some((segment) => segment.match)) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark
            key={index}
            className="rounded-[2px] bg-copper/15 px-[1px] text-ink [box-decoration-break:clone]"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** 折叠面板：grid-rows 0fr ↔ 1fr，高度自适应且能过渡；收起时从无障碍树里摘掉 */
function Collapse({
  id,
  open,
  children,
}: {
  id: string;
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      id={id}
      aria-hidden={!open}
      className={cn(
        'grid transition-[grid-template-rows,opacity]',
        EASE,
        open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
      )}
    >
      <div className="overflow-hidden">{children}</div>
    </div>
  );
}

export default function ChangelogPage() {
  const [query, setQuery] = useState('');
  const [highlightsOnly, setHighlightsOnly] = useState(false);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [openDetails, setOpenDetails] = useState<Set<string>>(() => new Set());

  const versions = useMemo(
    () =>
      CHANGELOGS.map((entry) => ({
        entry,
        group: groupChangelogItems(entry),
        major: isMajorVersion(entry),
        total: entry.items.length,
      })),
    [],
  );

  const totalItems = useMemo(
    () => versions.reduce((sum, version) => sum + version.total, 0),
    [versions],
  );

  const latestVersion = useMemo(() => {
    const hit = versions.find((version) => version.entry.version === APP_VERSION);
    return (hit ?? versions[0])?.entry.version ?? '';
  }, [versions]);

  const searching = query.trim().length > 0;

  // 搜索时版本与条目都过滤一遍：没有命中的版本直接不渲染。
  // 只展示命中的那几条（要点命中仍用大字号，细节命中用小字），
  // 版本号/标题/日期命中但条目都没命中的，只留一行「标题命中」。
  const results = useMemo(() => {
    if (!searching) {
      return versions.map((version) => ({
        ...version,
        highlights: version.group.highlights,
        details: version.group.details,
        versionHit: false,
        itemHits: version.total,
        countLabel: `${version.total} 项`,
      }));
    }
    return versions.flatMap((version) => {
      const { entry, group } = version;
      const versionHit = matchesQuery(`${entry.version} ${entry.title} ${entry.date}`, query);
      const highlights = group.highlights.filter((item) => matchesQuery(item, query));
      const details = group.details.filter((item) => matchesQuery(item, query));
      const itemHits = highlights.length + details.length;
      if (!versionHit && itemHits === 0) return [];
      return [
        {
          ...version,
          highlights,
          details,
          versionHit,
          itemHits,
          countLabel: itemHits > 0 ? `${itemHits} 项命中` : '标题命中',
        },
      ];
    });
  }, [versions, query, searching]);

  const toggle = (version: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(version)) next.delete(version);
      else next.add(version);
      return next;
    });
  };

  const toggleDetails = (version: string) => {
    setOpenDetails((prev) => {
      const next = new Set(prev);
      if (next.has(version)) next.delete(version);
      else next.add(version);
      return next;
    });
  };

  const allOpen = versions.every(
    (version) => version.entry.version === latestVersion || open.has(version.entry.version),
  );

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-3xl px-5 py-9 md:px-8">
        <header className="mb-5">
          <p className="ps-eyebrow">Changelog</p>
          <h1 className="ps-page-title mt-2">更新日志</h1>
          <p className="ps-page-desc mt-2">
            当前版本 v{APP_VERSION} · 共 {versions.length} 个版本、{totalItems} 条改动
          </p>
        </header>

        {/* 搜索 + 只看要点 */}
        <div className="sticky top-0 z-10 -mx-1 mb-1 flex flex-col gap-2 bg-paper/85 px-1 py-2 backdrop-blur-sm sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
            />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索版本、标题或改动"
              aria-label="搜索更新日志"
              className="h-9 pr-9 pl-8 text-[13px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="ps-pressable absolute top-1/2 right-2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-ink-light transition-colors hover:bg-surface-3/70 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1">
            <label
              htmlFor="changelog-highlights-only"
              className="ps-pressable flex cursor-pointer items-center gap-2 rounded-full px-2.5 py-1.5 text-[12px] text-ink-mid transition-colors select-none hover:bg-surface-2/60 hover:text-ink"
            >
              <Switch
                id="changelog-highlights-only"
                checked={highlightsOnly}
                onCheckedChange={setHighlightsOnly}
                aria-label="只看要点"
              />
              只看要点
            </label>
            {!searching && !highlightsOnly && (
              <button
                type="button"
                onClick={() =>
                  setOpen(allOpen ? new Set() : new Set(versions.map((v) => v.entry.version)))
                }
                className="ps-pressable shrink-0 rounded-full px-3 py-1.5 text-[12px] whitespace-nowrap text-ink-light transition-colors hover:bg-surface-2/70 hover:text-ink"
              >
                {allOpen ? '全部收起' : '全部展开'}
              </button>
            )}
          </div>
        </div>

        {/* 结果概览 */}
        <p className="mb-2 px-1 text-[11.5px] text-ink-light tabular-nums" aria-live="polite">
          {searching
            ? `${results.length} 个版本命中`
            : highlightsOnly
              ? '只显示每个版本的要点'
              : '最新版本默认展开，点版本行看历史'}
        </p>

        {/* 版本列表 */}
        <div className="relative mt-1 pl-6">
          <span
            aria-hidden
            className="absolute top-3 bottom-3 left-[5px] w-px bg-gradient-to-b from-line via-line/70 to-transparent"
          />

          {results.map((version, index) => {
            const { entry, major, highlights, details, versionHit, countLabel } = version;
            const isLatest = entry.version === latestVersion;
            const canToggle = !isLatest && !searching && !highlightsOnly;
            const isOpen = isLatest || searching || highlightsOnly || open.has(entry.version);
            // 搜索时命中的细节直接摊开（不然命中点藏在折叠区里）；平时按用户点击
            const detailsOpen = searching || openDetails.has(entry.version);
            const panelId = `changelog-panel-${entry.version.replace(/\./g, '-')}`;
            const detailsId = `changelog-details-${entry.version.replace(/\./g, '-')}`;
            const showDetails = !highlightsOnly && details.length > 0;

            return (
              <article
                key={entry.version}
                id={`changelog-v-${entry.version.replace(/\./g, '-')}`}
                data-version={entry.version}
                data-open={isOpen ? 'true' : 'false'}
                className="ps-enter ps-reveal relative scroll-mt-24 pb-2"
                style={{ ['--ps-delay' as string]: `${Math.min(index, 8) * 45}ms` }}
              >
                <span
                  aria-hidden
                  className={cn(
                    'absolute top-[17px] -left-6 h-[11px] w-[11px] rounded-full border-2 transition-colors duration-200',
                    isLatest
                      ? 'border-ink bg-ink shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-ink)_10%,transparent)]'
                      : 'border-line bg-paper',
                  )}
                />

                <button
                  type="button"
                  onClick={() => {
                    if (canToggle) toggle(entry.version);
                  }}
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  className={cn(
                    'group flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-all duration-200 ease-[var(--ease-out)]',
                    isOpen
                      ? 'border-line/70 bg-surface-2/50'
                      : 'border-transparent hover:border-line/60 hover:bg-surface-2/40',
                    canToggle ? 'ps-pressable' : 'cursor-default',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span
                        className={cn(
                          'font-serif text-[16px] leading-none font-semibold tracking-[0.01em] transition-colors',
                          isLatest ? 'text-ink' : 'text-ink-mid group-hover:text-ink',
                        )}
                      >
                        v{entry.version}
                      </span>
                      {isLatest && (
                        <span className="inline-flex items-center rounded-full bg-ink px-1.5 py-0.5 text-[9px] leading-none text-paper">
                          当前
                        </span>
                      )}
                      {major && (
                        <span className="inline-flex items-center rounded-full border border-line px-1.5 py-0.5 text-[9px] leading-none text-ink-light">
                          大版本
                        </span>
                      )}
                      <span className="ml-auto shrink-0 pl-2 text-[10.5px] text-ink-light tabular-nums">
                        {countLabel}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-baseline gap-2">
                      <time className="shrink-0 font-mono text-[10.5px] tracking-tight text-ink-light tabular-nums">
                        {entry.date}
                      </time>
                      <span aria-hidden className="h-2.5 w-px shrink-0 bg-line" />
                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-mid">
                        {entry.title}
                      </span>
                    </div>
                  </div>

                  <ChevronDown
                    aria-hidden
                    className={cn(
                      'mt-0.5 h-4 w-4 shrink-0 text-ink-faint transition-transform duration-200 ease-[var(--ease-out)]',
                      isOpen && 'rotate-180',
                    )}
                  />
                </button>

                <Collapse id={panelId} open={isOpen}>
                  <div className="pt-3 pb-4 pl-1 md:pl-2">
                    {highlights.length > 0 ? (
                      <ol className={cn('grid gap-3', MEASURE)}>
                        {highlights.map((item, itemIndex) => (
                          <li
                            key={`hl-${itemIndex}`}
                            className="grid grid-cols-[2.25ch_1fr] items-start gap-x-2"
                          >
                            <span
                              aria-hidden
                              className="pt-[5px] font-serif text-[11px] leading-none text-copper tabular-nums"
                            >
                              {String(itemIndex + 1).padStart(2, '0')}
                            </span>
                            <p className="min-w-0 text-[14px] leading-[1.8] tracking-[0.005em] break-words text-ink">
                              <Highlighted text={item} query={query} />
                            </p>
                          </li>
                        ))}
                      </ol>
                    ) : searching ? (
                      versionHit &&
                      details.length === 0 && (
                        <p className="text-[12.5px] leading-[1.75] break-words text-ink-mid">
                          标题命中：{entry.title}
                        </p>
                      )
                    ) : (
                      <p className="text-[12.5px] text-ink-light">
                        {highlightsOnly ? '这一版没有单独标出的要点。' : '这一版没有推断出要点。'}
                      </p>
                    )}

                    {showDetails && (
                      <div className={cn('mt-4 border-t border-line/50 pt-2.5', MEASURE)}>
                        {searching ? (
                          <>
                            <p className="mb-1.5 text-[11px] tracking-[0.02em] text-ink-light">
                              细节 · {details.length}
                            </p>
                            <ul className="grid gap-1.5">
                              {details.map((item, itemIndex) => (
                                <li
                                  key={`dt-${itemIndex}`}
                                  className="flex items-start gap-2 rounded-lg px-1 py-0.5"
                                >
                                  <span
                                    aria-hidden
                                    className="mt-[10px] h-[3px] w-[3px] shrink-0 rounded-full bg-ink-faint/70"
                                  />
                                  <p className="min-w-0 text-[12.5px] leading-[1.85] break-words text-ink-mid">
                                    <Highlighted text={item} query={query} />
                                  </p>
                                </li>
                              ))}
                            </ul>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => toggleDetails(entry.version)}
                              aria-expanded={detailsOpen}
                              aria-controls={detailsId}
                              className="ps-pressable flex items-center gap-1 rounded-md py-1 text-[11.5px] text-ink-light transition-colors hover:text-ink"
                            >
                              还有 {details.length} 项改动
                              <ChevronDown
                                aria-hidden
                                className={cn(
                                  'h-3 w-3 transition-transform duration-200',
                                  detailsOpen && 'rotate-180',
                                )}
                              />
                            </button>
                            <Collapse id={detailsId} open={detailsOpen}>
                              <ul className="grid gap-1.5 pt-1">
                                {details.map((item, itemIndex) => (
                                  <li
                                    key={`dt-${itemIndex}`}
                                    className="flex items-start gap-2 rounded-lg px-1 py-0.5 transition-colors hover:bg-surface-2/50"
                                  >
                                    <span
                                      aria-hidden
                                      className="mt-[10px] h-[3px] w-[3px] shrink-0 rounded-full bg-ink-faint/70"
                                    />
                                    <p className="min-w-0 text-[12.5px] leading-[1.85] break-words text-ink-mid">
                                      {item}
                                    </p>
                                  </li>
                                ))}
                              </ul>
                            </Collapse>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </Collapse>
              </article>
            );
          })}

          {results.length === 0 && (
            <div className="py-14 text-center">
              <p className="text-[13px] text-ink-mid">没有找到与「{query.trim()}」相关的改动</p>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="ps-pressable mt-3 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-mid transition-colors hover:border-ink/20 hover:bg-surface hover:text-ink"
              >
                清空搜索
              </button>
            </div>
          )}
        </div>

        <p className="mt-6 border-t border-line/50 pt-4 text-center text-[11px] text-ink-light">
          文中的【要点】【细节】标记只用于分级，显示时会去掉。
        </p>
      </div>
    </AppShell>
  );
}
