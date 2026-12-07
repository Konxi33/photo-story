'use client';

// 更新日志：模块化呈现 —— 一版一块，块里再分「要点卡片 / 其他改动」两个模块。
//
// 0.9.4.1：之前两版各有一个硬伤，这次整体重做：
//   1. 最新版被写死成「永远展开、点不动」，想收起看一眼历史版本也收不起来；
//   2. 每条改动都被渲染成一整段 3–4 行的长文字（要点编号 01/02/03…），
//      九条就是九个大段落，一屏塞满、根本扫不动 —— 这就是「不如以前直观」的来源。
//
// 1.0.0.1：版本号改成四段（1.2.3.4 = 正式大版本.内测大版本.小版本.补丁），
// 于是日志也要跟着分：
//   1. 顶部加「正式版 / 内测版」两个渠道，默认看正式版；内测版为空时给一句实话。
//   2. 每个版本行标出它是什么级别（正式大版本 / 内测大版本 / 小版本 / 补丁），
//      不再只有一句笼统的「大版本」。
//   3. 四段号拆成四小块显示，哪一段在动一眼能看出来。
//   4. 顶部可展开版本号图例，讲清四段各代表什么。
//
// 数据层不动：CHANGELOGS 仍是 { version, date, title, items, channel? }，
// 分级与渠道判断在 src/lib/changelog-view.ts。

import { useMemo, useState } from 'react';
import { ChevronDown, Info, Search, Star, X } from 'lucide-react';

import { AppShell } from '@/components/app-shell';
import { PageHero } from '@/components/page-hero';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { APP_VERSION } from '@/config/app';
import { CHANGELOGS } from '@/config/changelogs';
import {
  VERSION_PART_HINTS,
  entryChannel,
  groupChangelogItems,
  isMajorVersion,
  matchesQuery,
  parseVersionLabel,
  splitByQuery,
  splitByChannel,
  versionTierText,
  type ChangelogChannel,
  type VersionTier,
} from '@/lib/changelog-view';
import { cn } from '@/lib/utils';
import { isChangelogOpen, setChangelogOpen } from '@/lib/changelog-expansion';

/** 正文行宽 */
const MEASURE = 'max-w-[76ch]';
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
      inert={!open}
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

/**
 * 把一条改动拆成「领句 + 正文」。
 * 条目是散文式写法，开头往往先给一句结论，再用冒号/句号展开（「不再是『把网页包进 exe』：界面文件…」）。
 * 把领句提成一行小标题，扫读时一眼就知道这条在说哪件事，不必逐字读完一整段。
 * 找不到够短的领句就整条当正文，不硬拆。
 */
function splitLead(text: string): { lead: string; rest: string } {
  const match = /^(.{2,24}?)[：。]\s*/.exec(text);
  if (match) return { lead: match[1], rest: text.slice(match[0].length) };
  return { lead: '', rest: text };
}

/** 级别徽标：正式大版本用实心，其余用描边，补丁最轻 */
const TIER_STYLE: Record<VersionTier, string> = {
  major: 'bg-ink text-paper border-ink',
  'beta-major': 'bg-copper/15 text-copper border-copper/35',
  minor: 'text-ink-mid border-line',
  patch: 'text-ink-light border-line/70',
  unknown: 'text-ink-light border-line/70',
};

function TierBadge({ tier, className }: { tier: VersionTier; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[9px] leading-none whitespace-nowrap',
        TIER_STYLE[tier],
        className,
      )}
    >
      {versionTierText(tier)}
    </span>
  );
}

/**
 * 四段版本号：拆成 4 个小块，最后一块（补丁）比前面轻。
 * 三段号（0.9.4 这类历史版本）原样显示，不硬凑成四段 —— 那时候没有第 2 段这回事。
 */
function VersionBadge({ version, active }: { version: string; active: boolean }) {
  const label = parseVersionLabel(version);
  if (!label.parts || !label.fourPart) {
    return (
      <span
        className={cn(
          'shrink-0 font-serif text-[15px] leading-none font-semibold tracking-[0.01em] tabular-nums transition-colors',
          active ? 'text-ink' : 'text-ink-mid group-hover:text-ink',
        )}
      >
        v{version}
      </span>
    );
  }

  return (
    <span
      className={cn(
        'shrink-0 font-serif text-[15px] leading-none font-semibold tracking-[0.01em] tabular-nums transition-colors',
        active ? 'text-ink' : 'text-ink-mid group-hover:text-ink',
      )}
      title={`v${version}`}
    >
      v{label.parts.slice(0, 3).join('.')}
      <span className={cn(active ? 'text-copper' : 'text-copper/75 group-hover:text-copper')}>
        .{label.parts[3]}
      </span>
    </span>
  );
}

/** 要点模块里的一行：铜色序号 + 领句 + 正文 */
function HighlightRow({
  index,
  text,
  query,
}: {
  index: number;
  text: string;
  query: string;
}) {
  const { lead, rest } = splitLead(text);
  return (
    <li className="rounded-xl border border-line/60 bg-surface px-3 py-2.5 transition-colors hover:border-ink/15">
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className="mt-[2px] grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-copper/12 font-serif text-[9.5px] leading-none text-copper tabular-nums"
        >
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          {lead && (
            <p className="text-[12.5px] leading-[1.6] font-medium tracking-[0.005em] text-ink">
              <Highlighted text={lead} query={query} />
            </p>
          )}
          <p
            className={cn(
              'text-[12.5px] leading-[1.72] break-words',
              lead ? 'mt-0.5 text-ink-mid' : 'text-ink',
            )}
          >
            <Highlighted text={rest} query={query} />
          </p>
        </div>
      </div>
    </li>
  );
}

/** 其他改动的一条 */
function DetailRow({ text, query }: { text: string; query: string }) {
  return (
    <li className="flex gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-surface-3/40">
      <span
        aria-hidden
        className="mt-[9px] h-[3px] w-[3px] shrink-0 rounded-full bg-ink-faint/70"
      />
      <p className="min-w-0 text-[12.5px] leading-[1.72] break-words text-ink-mid">
        <Highlighted text={text} query={query} />
      </p>
    </li>
  );
}

/** 版本号图例：讲清四段各代表什么，先给一行拆解再给四句解释 */
function VersionLegend() {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-line/50 bg-surface-2/25">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="ps-pressable flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-2/50"
      >
        <Info aria-hidden className="h-3.5 w-3.5 shrink-0 text-ink-light" />
        <span className="min-w-0 flex-1 text-[11.5px] text-ink-mid">
          版本号怎么读：<span className="font-mono text-ink">1.2.3.4</span>
        </span>
        <ChevronDown
          aria-hidden
          className={cn('h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform', EASE, open && 'rotate-180')}
        />
      </button>
      <Collapse id="changelog-legend" open={open}>
        <div className="border-t border-line/50 px-3 py-2.5">
          <ol className="grid gap-1.5 sm:grid-cols-2">
            {VERSION_PART_HINTS.map((hint, index) => (
              <li key={hint} className="flex items-baseline gap-2 text-[11.5px] leading-[1.6]">
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-surface font-mono text-[11px] text-copper tabular-nums">
                  {index + 1}
                </span>
                <span className="text-ink-mid">{hint}</span>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-[11px] leading-[1.7] text-ink-light">
            举例：<span className="font-mono text-ink-mid">1.0.0.1</span> 是正式大版本 1 的第 0 代内测线、第 0 个小版本上的第 1 个补丁；
            第 2 段大于 0 时说明这一条来自内测线，会单独列在「内测版」里；
            主版本号还是 0 的那一长串历史版本（0.3.0 到 0.9.4）也算内测线。
            手机版用同一套四段号、末尾加 <span className="font-mono text-ink-mid">m</span> 作区分，
            例如 <span className="font-mono text-ink-mid">1.0.0.1.m</span>，这样两端的版本号不会撞在一起。
          </p>
        </div>
      </Collapse>
    </div>
  );
}

const CHANNEL_TABS: { id: ChangelogChannel; label: string; hint: string }[] = [
  { id: 'release', label: '正式版', hint: '装给所有人用的版本' },
  { id: 'beta', label: '内测版', hint: '先在小范围试的版本' },
];

export default function ChangelogPage() {
  const [channel, setChannel] = useState<ChangelogChannel>('release');
  const [query, setQueryValue] = useState('');
  const [searchOpen, setSearchOpen] = useState<Map<string, boolean>>(() => new Map());
  const setQuery = (value: string) => {
    setQueryValue(value);
    setSearchOpen(new Map());
  };
  const [highlightsOnly, setHighlightsOnly] = useState(false);

  // 先把两个渠道分开，再各自做分级 —— 切渠道时不用重算分组。
  const byChannel = useMemo(() => {
    const decorated = CHANGELOGS.map((entry) => ({
      entry,
      channel: entryChannel(entry),
      group: groupChangelogItems(entry),
      major: isMajorVersion(entry),
      total: entry.items.length,
      tier: parseVersionLabel(entry.version).tier,
    }));
    return splitByChannel(decorated, (item) => item.channel);
  }, []);

  const versions = channel === 'beta' ? byChannel.beta : byChannel.release;

  const totalItems = useMemo(
    () => versions.reduce((sum, version) => sum + version.total, 0),
    [versions],
  );

  const latestVersion = useMemo(() => {
    const hit = versions.find((version) => version.entry.version === APP_VERSION);
    return (hit ?? versions[0])?.entry.version ?? '';
  }, [versions]);

  // 0.9.4.1：最新版只是默认展开，不再写死成「永远展开」。
  // 切渠道时重置，避免把另一边的展开状态带过来。
  const [open, setOpen] = useState<Set<string>>(() => new Set([latestVersion]));
  const switchChannel = (next: ChangelogChannel) => {
    if (next === channel) return;
    setChannel(next);
    setSearchOpen(new Map());
    const list = next === 'beta' ? byChannel.beta : byChannel.release;
    const latest = list.find((version) => version.entry.version === APP_VERSION) ?? list[0];
    setOpen(new Set(latest ? [latest.entry.version] : []));
  };

  const searching = query.trim().length > 0;

  // 搜索时按条目命中过滤；只看要点时去掉细节模块。
  const results = useMemo(() => {
    return versions.flatMap((version) => {
      const { entry, group } = version;
      const versionHit = searching && matchesQuery(`${entry.version} ${entry.title} ${entry.date}`, query);
      let highlights = group.highlights;
      let details = group.details;
      if (searching) {
        highlights = highlights.filter((item) => matchesQuery(item, query));
        details = details.filter((item) => matchesQuery(item, query));
      }
      const hits = highlights.length + details.length;
      if (hits === 0 && !versionHit) return [];
      if (highlightsOnly && highlights.length === 0 && !versionHit) return [];
      return [
        {
          ...version,
          highlights,
          details: highlightsOnly ? [] : details,
          hits,
          versionHit,
        },
      ];
    });
  }, [versions, query, searching, highlightsOnly]);

  const shown = results;
  const allOpen = shown.length > 0 && shown.every(({ entry }) =>
    isChangelogOpen(entry.version, open, searching, searchOpen),
  );

  const toggle = (version: string) => {
    if (searching) {
      setSearchOpen((prev) => new Map(prev).set(version, !(prev.get(version) ?? true)));
    } else {
      setOpen((prev) => setChangelogOpen(prev, [version], !prev.has(version)));
    }
  };

  const toggleAll = () => {
    const ids = shown.map(({ entry }) => entry.version);
    if (searching) {
      setSearchOpen((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.set(id, !allOpen);
        return next;
      });
    } else {
      setOpen((prev) => setChangelogOpen(prev, ids, !allOpen));
    }
  };

  return (
    <AppShell>
      <div className="ps-page ps-page-narrow">
        <PageHero
          size="compact"
          eyebrow="Changelog"
          title="更新日志"
          description={`当前版本 v${APP_VERSION} · ${channel === 'beta' ? '内测版' : '正式版'} ${versions.length} 个版本、${totalItems} 条改动`}
          divider={false}
          className="mb-4"
        />

        {/* 渠道切换：正式 / 内测 */}
        <div
          role="tablist"
          aria-label="版本渠道"
          className="mb-2.5 flex items-center gap-1 rounded-xl border border-line/60 bg-surface-2/40 p-1"
        >
          {CHANNEL_TABS.map((tab) => {
            const active = channel === tab.id;
            const count = tab.id === 'beta' ? byChannel.beta.length : byChannel.release.length;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.hint}
                onClick={() => switchChannel(tab.id)}
                className={cn(
                  'ps-pressable flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] transition-all',
                  EASE,
                  active
                    ? 'bg-surface text-ink shadow-[var(--shadow-elev-1)]'
                    : 'text-ink-mid hover:text-ink',
                )}
              >
                <span className="truncate">{tab.label}</span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-1.5 py-[1px] text-[9.5px] leading-none tabular-nums',
                    active ? 'bg-ink/8 text-ink-mid' : 'bg-ink/5 text-ink-faint',
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <VersionLegend />

        {/* 工具栏：搜索 + 只看要点 + 全部收放 */}
        <div className="sticky top-0 z-10 -mx-1 mb-2 flex flex-col gap-2 bg-paper/85 px-1 py-2 backdrop-blur-sm sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
            />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={channel === 'beta' ? '搜索内测版本、标题或改动' : '搜索版本、标题或改动'}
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

          <div className="flex shrink-0 items-center gap-1">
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
            <button
              type="button"
              onClick={toggleAll}
              disabled={shown.length === 0}
              className="ps-pressable shrink-0 rounded-full px-3 py-1.5 text-[12px] whitespace-nowrap text-ink-light transition-colors hover:bg-surface-2/70 hover:text-ink disabled:opacity-40"
            >
              {allOpen ? '全部收起' : '全部展开'}
            </button>
          </div>
        </div>

        {/* 结果概览 */}
        <p className="mb-2 px-1 text-[11.5px] text-ink-light tabular-nums" aria-live="polite">
          {searching
            ? `${results.length} 个版本命中`
            : highlightsOnly
              ? '只展开每个版本的要点'
              : '最新版默认展开，点任意一行收放'}
        </p>

        {/* 版本列表 */}
        <div className="relative mt-1 pl-6">
          <span
            aria-hidden
            className="absolute top-3 bottom-3 left-[5px] w-px bg-gradient-to-b from-line via-line/70 to-transparent"
          />

          {results.map((version, index) => {
            const { entry, highlights, details, major, versionHit, total, tier } = version;
            // 「当前」只认真正在跑的这一版；内测栏里最新那条（0.9.4.1）不是当前版本，
            // 不能给它挂「当前」徽标，否则看起来像装的是 0.9.4.1。
            const isCurrent = entry.version === APP_VERSION;
            const isLatest = entry.version === latestVersion;
            const isOpen = isChangelogOpen(entry.version, open, searching, searchOpen);
            const panelId = `changelog-panel-${entry.version.replace(/\./g, '-')}`;
            const countLabel = searching
              ? highlights.length + details.length > 0
                ? `${highlights.length + details.length} 项命中`
                : '标题命中'
              : total === 1
                ? '1 项'
                : `${total} 项`;

            return (
              <article
                key={entry.version}
                id={`changelog-v-${entry.version.replace(/\./g, '-')}`}
                data-version={entry.version}
                data-tier={tier}
                data-open={isOpen ? 'true' : 'false'}
                className="ps-enter ps-reveal relative scroll-mt-24 pb-1.5"
                style={{ ['--ps-delay' as string]: `${Math.min(index, 8) * 30}ms` }}
              >
                <span
                  aria-hidden
                  className={cn(
                    'absolute top-[15px] -left-6 h-[11px] w-[11px] rounded-full border-2 transition-colors duration-200',
                    isLatest
                      ? 'border-ink bg-ink shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-ink)_10%,transparent)]'
                      : tier === 'beta-major'
                        ? 'border-copper/60 bg-paper'
                        : 'border-line bg-paper',
                  )}
                />

                <button
                  type="button"
                  onClick={() => toggle(entry.version)}
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  className={cn(
                    'ps-pressable group flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-all',
                    EASE,
                    isOpen
                      ? 'border-line/70 bg-surface-2/50'
                      : 'border-transparent hover:border-line/60 hover:bg-surface-2/40',
                  )}
                >
                  <VersionBadge version={entry.version} active={isCurrent} />

                  {isCurrent && (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-ink px-1.5 py-0.5 text-[9px] leading-none text-paper">
                      当前
                    </span>
                  )}
                  <TierBadge
                    tier={tier === 'unknown' && major ? 'major' : tier}
                    className={cn('hidden sm:inline-flex', (isCurrent || isLatest) && 'sm:inline-flex')}
                  />

                  <time className="shrink-0 font-mono text-[10.5px] tracking-tight text-ink-light tabular-nums">
                    {entry.date}
                  </time>

                  <span aria-hidden className="h-3 w-px shrink-0 bg-line/70" />

                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-mid">
                    {versionHit && searching ? (
                      <Highlighted text={entry.title} query={query} />
                    ) : (
                      entry.title
                    )}
                  </span>

                  <span className="shrink-0 text-[10.5px] text-ink-light tabular-nums">
                    {countLabel}
                  </span>

                  <ChevronDown
                    aria-hidden
                    className={cn(
                      'h-4 w-4 shrink-0 text-ink-faint transition-transform',
                      EASE,
                      isOpen && 'rotate-180',
                    )}
                  />
                </button>

                <Collapse id={panelId} open={isOpen}>
                  <div className={cn('grid gap-2.5 pt-2.5 pr-1 pb-3.5 pl-1 md:pl-2', MEASURE)}>
                    {/* 模块一：要点 */}
                    {highlights.length > 0 ? (
                      <section>
                        <header className="mb-1.5 flex items-center gap-1.5 px-1">
                          <Star aria-hidden className="h-3 w-3 text-copper" />
                          <h3 className="text-[11px] font-medium tracking-[0.02em] text-copper">
                            这一版最值得看的
                          </h3>
                          <span className="text-[10.5px] text-ink-faint tabular-nums">
                            {highlights.length}
                          </span>
                        </header>
                        <ol className="grid gap-1.5">
                          {highlights.map((item, itemIndex) => (
                            <HighlightRow
                              key={`hl-${itemIndex}`}
                              index={itemIndex}
                              text={item}
                              query={query}
                            />
                          ))}
                        </ol>
                      </section>
                    ) : searching && versionHit ? (
                      <p className="text-[12.5px] leading-[1.75] break-words text-ink-mid">
                        标题命中：{entry.title}
                      </p>
                    ) : null}

                    {/* 模块二：其他改动 */}
                    {details.length > 0 && (
                      <section className="overflow-hidden rounded-xl border border-line/50">
                        <header className="flex items-center gap-2 border-b border-line/50 bg-surface-2/30 px-3 py-1.5">
                          <span className="text-[11px] tracking-[0.02em] text-ink-light">
                            其他改动
                          </span>
                          <span className="text-[10.5px] text-ink-faint tabular-nums">
                            {details.length}
                          </span>
                        </header>
                        <ul className="grid gap-0.5 p-1.5">
                          {details.map((item, itemIndex) => (
                            <DetailRow key={`dt-${itemIndex}`} text={item} query={query} />
                          ))}
                        </ul>
                      </section>
                    )}
                  </div>
                </Collapse>
              </article>
            );
          })}

          {results.length === 0 && (
            <div className="py-12 text-center">
              {searching ? (
                <>
                  <p className="text-[13px] text-ink-mid">
                    没有找到与「{query.trim()}」相关的改动
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setHighlightsOnly(false);
                    }}
                    className="ps-pressable mt-3 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-mid transition-colors hover:border-ink/20 hover:bg-surface hover:text-ink"
                  >
                    清空筛选
                  </button>
                </>
              ) : (
                <>
                  <p className="text-[13px] text-ink-mid">内测版暂时还是空的</p>
                  <p className="mx-auto mt-2 max-w-[42ch] text-[11.5px] leading-[1.75] text-ink-light">
                    主版本号是 0 的版本（0.3.0 … 0.9.4）和四段号第 2 段大于 0 的版本（例如 1.2.0.0）
                    都算内测线，会列在这里；1.0.0 起的正式版在「正式版」那一栏。
                  </p>
                </>
              )}
            </div>
          )}
        </div>

        <p className="mt-6 border-t border-line/50 pt-4 text-center text-[11px] leading-[1.7] text-ink-light">
          文中的【要点】【细节】标记只用于分级，显示时会去掉。
        </p>
      </div>
    </AppShell>
  );
}
