// src/app/gallery/page.tsx
// 照片库：一整面可以随手拖动的照片墙。
// 分类筛选 + 模糊搜索 + 时间排序（添加/拍摄，正倒序）保留在墙上方的工具条里，
// 网格/分页换成一张可无限平移、带惯性的画布（见 src/components/photo-wall/）。

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, CalendarDays, Hand, ImageOff, Images, LayoutGrid, Maximize2, Mouse, Search, Waves, X } from 'lucide-react';
import { toast } from 'sonner';

import { AppShell } from '@/components/app-shell';
import { ModuleGuide } from '@/components/module-guide';
import { PhotoWall } from '@/components/photo-wall/photo-wall';
import { loadPreview, peekPreview } from '@/components/photo-wall/preview-cache';
import { PhotoStoryPreview } from '@/components/workbench/PhotoStoryPreview';
import { FadeImg } from '@/components/ui/fade-img';
import { Input } from '@/components/ui/input';
import { useListKeys } from '@/components/ui/use-list-keys';
import { Segmented } from '@/components/ui/segmented';
import { CATEGORY_GROUPS, matchCategories } from '@/config/categories';
import { ROUTES, STORAGE_KEY_APP_SETTINGS } from '@/config/app';
import { KvRepository, PhotoRepository, ProjectRepository } from '@/lib/db';
import { cn, formatDateTime, withTimeout } from '@/lib/utils';
import type { ScreenRect } from '@/lib/motion';
import type { AppSettings, Photo } from '@/types/domain';

interface Item {
  photo: Photo;
  projectName: string;
  projectId: string;
  haystack: string;
  categories: string[];
  when: number;
}

type SortKey = 'added' | 'taken';

/**
 * 0.7.1：照片墙是这一版的新玩法，但网格是大家用惯的方式 —— 两种都留着。
 * 视图选择存在 localStorage（跟外观一样，切页面不丢，也不必等数据库）。
 *
 * 0.8.5：新增「相册」——按天分组、等比方块的手机相册排法。
 * 用户原话：「再新增一个排版，就是一开始那样子像小米相册一样，而不是像这样子堆叠的」。
 * 照片墙是自由拖动、网格是等高卡片（有留白、有标题），都不像手机相册；
 * 相册这一档不显示标题、不留白，只按日期分节铺满方块。
 */
type GalleryView = 'wall' | 'grid' | 'album';
const VIEW_STORAGE_KEY = 'ps:gallery-view';

/**
 * 0.7.2：照片墙方块大小可调。
 * 原来方块边长写死 208 / 126 两档，用户反馈「不能调节照片墙大小」——
 * 现在给一条滑条，范围与当前值都存在 localStorage。
 */
const WALL_SIZE_KEY = 'ps:wall-size';
const WALL_MIN = 120;
const WALL_MAX = 300;

const SORT_LABELS: Record<SortKey, string> = {
  added: '添加时间',
  taken: '拍摄时间',
};

/** 相册视图的日期小标题用 */
const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * 1.0.0.1：相册视图里「这一天的照片很少」时每张要跨几列。
 * 列数以前写死 7，于是 1 张 = 4 列、2 张各 3 列、3 张各 2 列；
 * 列数变成可配（3~6）后按同一比例换算，并保证一整天的照片排满一行不折行：
 * 1 张留一列空（跟原来 4/7 一样不满行，免得变成一张巨幅），2、3 张平分整行。
 */
function albumSpan(count: number, columns: number): number | undefined {
  if (count === 1) return Math.max(1, columns - 1);
  if (count === 2) return Math.max(1, Math.floor(columns / 2));
  if (count === 3) return Math.max(1, Math.floor(columns / 3));
  return undefined;
}

/** 模糊匹配：字序子序列 + 连续命中加权；返回 -1 表示不匹配 */
function fuzzyScore(haystack: string, needle: string): number {
  if (!needle) return 0;
  const direct = haystack.indexOf(needle);
  if (direct >= 0) return 100 + needle.length * 2;

  let score = 0;
  let cursor = 0;
  let streak = 0;
  for (const ch of needle) {
    const found = haystack.indexOf(ch, cursor);
    if (found < 0) return -1;
    streak = found === cursor ? streak + 1 : 0;
    score += 1 + streak * 2;
    cursor = found + 1;
  }
  return score;
}

export default function GalleryPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [category, setCategory] = useState<string>('all');
  const [keyword, setKeyword] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('added');
  const [desc, setDesc] = useState(true);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  // 点开照片时记下缩略图在屏幕上的位置，预览层从这一块放大出来（FLIP）
  const [previewOrigin, setPreviewOrigin] = useState<ScreenRect | null>(null);
  const [view, setView] = useState<GalleryView>('wall');
  const [tileSize, setTileSize] = useState<number>(200);
  /**
   * 0.9.2：设置里的「显示拍摄日期」。
   * 有些人只关心画面，不要日期把相册切成一节一节的；关掉之后仍然按天排序，
   * 只是不再画那行日期标题，方块上的时间也不再出现。
   */
  const [showDates, setShowDates] = useState(true);
  /**
   * 1.0.0.1：设置里的「照片库默认列数」。
   * 以前网格与相册的列数是写死的 Tailwind 断点，这一项存了却没人读。
   * 现在按 data-cols 交给 globals.css 的 .ps-gallery-grid / .ps-album-grid 决定，
   * 窄屏仍然由 <1024px / <640px 的兜底规则压回 2~3 列。
   */
  const [galleryColumns, setGalleryColumns] = useState<3 | 4 | 5 | 6>(4);
  /**
   * 1.0.0.1：设置里的「照片墙列数」。
   * 不传时照片墙仍按自己的自动算法铺（保证其他调用方行为不变）。
   */
  const [wallColumns, setWallColumns] = useState<2 | 3 | 4 | 5>(3);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(VIEW_STORAGE_KEY);
      if (saved === 'grid' || saved === 'wall' || saved === 'album') setView(saved);
      // 0.7.2：方块大小也沿用上次的选择
      const size = Number(window.localStorage.getItem(WALL_SIZE_KEY));
      if (Number.isFinite(size) && size >= WALL_MIN && size <= WALL_MAX) setTileSize(size);
    } catch {
      // 隐私模式下拿不到 localStorage，用默认的墙
    }
  }, []);

  const changeTileSize = useCallback((next: number) => {
    const clamped = Math.min(WALL_MAX, Math.max(WALL_MIN, Math.round(next)));
    setTileSize(clamped);
    try {
      window.localStorage.setItem(WALL_SIZE_KEY, String(clamped));
    } catch {
      // 存不上不影响本次使用
    }
  }, []);

  const changeView = useCallback((next: GalleryView) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // 存不上不影响本次使用
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const saved = await withTimeout(
          KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS),
          3000,
          null,
        );
        if (!cancelled && saved) {
          setSortKey(saved.gallerySort ?? 'added');
          setDesc((saved.gallerySortDir ?? 'desc') === 'desc');
          // 0.9.2：默认视图与日期显示交给设置；本地记住的上次选择优先级更高
          // （用户手动切换过就不再被设置项覆盖，否则「切了又跳回去」）
          const hasLocalView = window.localStorage.getItem(VIEW_STORAGE_KEY) !== null;
          if (!hasLocalView && saved.wallView) setView(saved.wallView);
          setShowDates(saved.galleryShowDates !== false);
          setSelectMode(saved.photoClickAction === 'select');
          // 1.0.0.1：这两项以前只存不读，现在真正决定网格列数与照片墙列数
          setGalleryColumns(saved.galleryColumns ?? 4);
          setWallColumns(saved.wallColumns ?? 3);
        }

        // listAll 一次跨项目取齐，比逐个项目 listByProject 少 N 次事务
        const [projects, allPhotos] = await Promise.all([
          withTimeout(ProjectRepository.list(), 5000, []),
          withTimeout(PhotoRepository.listAll(), 6000, []),
        ]);
        if (cancelled) return;

        const nameById = new Map<string, string>();
        for (const p of projects) nameById.set(p.id, p.name);

        const all: Item[] = allPhotos.map((photo) => {
          const a = photo.analysis;
          const projectName = nameById.get(photo.projectId) ?? '';
          const haystack = [
            a?.title ?? '',
            photo.fileName,
            projectName,
            ...(a?.tags ?? []),
            a?.mood ?? '',
            a?.params?.colorGrade ?? '',
            a?.params?.focalLength ?? '',
            a?.technique.lens ?? '',
          ]
            .join(' ')
            .toLowerCase();

          return {
            photo,
            projectId: photo.projectId,
            projectName,
            haystack,
            categories: matchCategories(haystack),
            when: photo.takenAt ?? photo.createdAt,
          };
        });

        setItems(all);
      } catch {
        if (!cancelled) setItems([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const persistence = useCallback((next: Partial<AppSettings>) => {
    void (async () => {
      try {
        const saved = (await KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS)) ?? {
          concurrency: 2,
          timeoutMs: 60000,
          maxRetries: 1,
          aiImageMaxEdge: 1024,
          previewMaxEdge: 640,
          storageNoticeDismissed: false,
        };
        await KvRepository.set(STORAGE_KEY_APP_SETTINGS, { ...saved, ...next });
      } catch {
        // 存不上不影响使用
      }
    })();
  }, []);

  const toggleSort = (): void => {
    const next = !desc;
    setDesc(next);
    persistence({ gallerySortDir: next ? 'desc' : 'asc' });
  };

  const visible = useMemo(() => {
    const terms = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = (items ?? []).filter((item) => {
      if (category !== 'all' && !item.categories.includes(category)) return false;
      if (terms.length === 0) return true;
      return terms.every((term) => fuzzyScore(item.haystack, term) > 0);
    });

    const sorted = [...list].sort((a, b) =>
      sortKey === 'taken' ? a.when - b.when : a.photo.createdAt - b.photo.createdAt,
    );
    return desc ? sorted.reverse() : sorted;
  }, [items, category, keyword, sortKey, desc]);

  const photos = useMemo(() => visible.map((it) => it.photo), [visible]);

  /**
   * 0.8.5：相册视图按天分组。
   * 日期口径跟排序一致（`item.when` = 拍摄时间，没有则回落到添加时间），
   * 否则同一批照片会被切成两段。分组按 visible 的现有顺序落座，
   * 所以「倒序」时最近的一天仍然在最上面。
   */
  const albumDays = useMemo(() => {
    const groups: { key: string; label: string; weekday: string; items: Item[] }[] = [];
    const seat = new Map<string, number>();
    for (const item of visible) {
      const date = new Date(item.when);
      const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
      const found = seat.get(key);
      if (found === undefined) {
        seat.set(key, groups.length);
        groups.push({
          key,
          label: `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`,
          weekday: WEEKDAY[date.getDay()] ?? '',
          items: [item],
        });
      } else {
        groups[found]!.items.push(item);
      }
    }
    return groups;
  }, [visible]);

  /** 相册方块点开时要的是「在整个 visible 里的第几张」，预览才能左右翻 */
  const orderOf = useMemo(() => new Map(visible.map((it, i) => [it.photo.id, i])), [visible]);

  /**
   * 大图预览要 objectURL。墙上的方块各自懒加载自己的预览，这里只把
   * 当前这一张 ±2 的邻居补进 previews，翻页时不会白屏。
   */
  const hydratePreviews = useCallback(async (list: Photo[], around: number) => {
    const slice = list.slice(Math.max(0, around - 2), around + 3);
    const pairs = await Promise.all(
      slice.map(async (p) => [p.id, (await loadPreview(p.id)) ?? ''] as const),
    );
    setPreviews((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, url] of pairs) {
        if (url && !next[id]) {
          next[id] = url;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  /** 预览层需要的 id → url 表：缓存里已经有的 + 临时补的 */
  const previewMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const p of photos) {
      const url = peekPreview(p.id);
      if (url) out[p.id] = url;
    }
    return { ...out, ...previews };
  }, [photos, previews]);

  // 0.9.4：照片库最常做的事是「往下一张一张看」。
  // j / k 挪高亮、Enter 看大图；照片墙视图有自己的拖动和方向键，这里不接管。
  const openPreviewRef = useRef<(index: number, rect: DOMRect) => void>(() => {});

  const listKeys = useListKeys({
    count: view === 'wall' ? 0 : visible.length,
    onOpen: useCallback(
      (index: number) => {
        const tile = document.querySelector<HTMLElement>(`[data-ps-tile="${index}"]`);
        const rect = tile?.getBoundingClientRect();
        if (!rect) return;
        openPreviewRef.current(index, rect);
      },
      [],
    ),
  });

  const openPreview = useCallback(
    (index: number, rect: DOMRect) => {
      setPreviewOrigin({ x: rect.x, y: rect.y, w: rect.width, h: rect.height });
      setPreviewIndex(index);
      void hydratePreviews(photos, index);
    },
    [hydratePreviews, photos],
  );

  openPreviewRef.current = openPreview;

  const navigatePreview = useCallback(
    (index: number) => {
      setPreviewIndex(index);
      void hydratePreviews(photos, index);
    },
    [hydratePreviews, photos],
  );

  /** 「加入选片」：沿用数据层原来的 selected 字段 */
  const addSelection = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    const set = new Set(ids);
    try {
      await PhotoRepository.updateMany(ids, { selected: true });
      setItems((prev) =>
        prev
          ? prev.map((it) =>
              set.has(it.photo.id) ? { ...it, photo: { ...it.photo, selected: true } } : it,
            )
          : prev,
      );
      toast.success(`已把 ${ids.length} 张加入选片`);
    } catch {
      toast.error('加入选片失败，请再试一次');
    }
  }, []);

  /**
   * 0.9.2：设置里「照片库单击行为」。选「选片」之后，单击是勾选而不是打开大图，
   * 选中态就是数据层原来的 selected 字段 —— 和照片墙里的选中是同一个东西，
   * 所以在两处选中的照片会互相对得上。
   */
  const [selectMode, setSelectMode] = useState(false);

  const toggleSelected = useCallback(async (id: string, next: boolean) => {
    try {
      await PhotoRepository.updateMany([id], { selected: next });
      setItems((prev) =>
        prev
          ? prev.map((it) => (it.photo.id === id ? { ...it, photo: { ...it.photo, selected: next } } : it))
          : prev,
      );
    } catch {
      toast.error('改不了选中状态，请再试一次');
    }
  }, []);

  return (
    <AppShell
      actions={
        <div className="relative w-44 shrink-0 lg:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="模糊搜索：标题 / 标签 / 调色 / 文件名"
            data-ps-search
            className="h-8 w-full min-w-0 pr-8 pl-8 text-xs"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-faint hover:text-ink"
              aria-label="清空搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      }
    >
      {/* 0.7.2：照片库改成「满屏工作台」——整页不滚，墙面吃满剩余高度。
          以前这一页是普通文档流：页首 + 说明书 + 分类 + 排序把墙推下去，
          墙面只有 198–509px 露在屏幕里，看起来就像「照片墙是空的」。 */}
      <div className="flex h-[calc(100dvh-var(--header-h))] min-h-0 flex-col px-[var(--page-pad-x)] pt-4 pb-4">
        {/* 紧凑页首：一行说完「这是什么 + 有几张」 */}
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            <p className="ps-cap">Gallery</p>
            <h1 className="ps-page-title-compact mt-1.5">
              照片库
            </h1>
          </div>
          <p className="ps-num pb-1 text-[11.5px] text-ink-faint">
            {items === null ? '读取中…' : `${visible.length} / ${items.length} 张`}
            <span className="mx-2 text-line">|</span>
            {selectMode ? '按住拖动 · 单击选中' : '按住拖动 · 单击看大图'}
          </p>
        </div>

        {/* 说明书（收起态是一枚 chip）+ 用法提示，合并成一行，不再各占一段 */}
        <div className="mt-3 mb-3 flex flex-wrap items-center gap-1.5">
          <ModuleGuide moduleId="gallery" autoOpen={false} />
          {view === 'wall' && (
            <>
              <WallHint icon={Hand} text="按住拖动" />
              <WallHint icon={Mouse} text="滚轮缩放" />
              <WallHint icon={Maximize2} text={selectMode ? '双击看大图' : '单击看大图'} />
            </>
          )}
        </div>

        {/* 分类：横向可滚动 + 两端渐隐 */}
        <div className="ps-edge-fade -mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1 pb-1 ps-no-scrollbar">
          <CategoryChip
            active={category === 'all'}
            onClick={() => setCategory('all')}
            label="全部"
            mark="◍"
          />
          {CATEGORY_GROUPS.map((group) => {
            const count = (items ?? []).filter((i) => i.categories.includes(group.id)).length;
            return (
              <CategoryChip
                key={group.id}
                active={category === group.id}
                onClick={() => setCategory(group.id)}
                label={group.label}
                mark={group.mark}
                count={count}
              />
            );
          })}
        </div>

        {/* 排序 */}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented
            size="sm"
            ariaLabel="排序方式"
            value={sortKey}
            onChange={(key) => {
              setSortKey(key);
              persistence({ gallerySort: key });
            }}
            options={[
              { value: 'added' as SortKey, label: SORT_LABELS.added },
              { value: 'taken' as SortKey, label: SORT_LABELS.taken },
            ]}
          />

          <button
            type="button"
            onClick={toggleSort}
            title={desc ? '当前：从新到旧' : '当前：从旧到新'}
            aria-label={desc ? '当前从新到旧，点击切换' : '当前从旧到新，点击切换'}
            className="ps-pressable flex h-8 w-8 items-center justify-center rounded-full border border-line/60 bg-surface-2/80 text-ink-mid transition-colors hover:border-ink/20 hover:bg-surface hover:text-ink"
          >
            {desc ? (
              <ArrowDownWideNarrow className="h-3.5 w-3.5" />
            ) : (
              <ArrowUpNarrowWide className="h-3.5 w-3.5" />
            )}
          </button>

          {/* 0.7.2：方块大小。照片墙的疏密应该由人决定，而不是写死 208px */}
          {view === 'wall' && (
            <label className="ml-auto flex items-center gap-2 text-[11.5px] text-ink-faint">
              <span className="hidden sm:inline">方块</span>
              <input
                type="range"
                min={WALL_MIN}
                max={WALL_MAX}
                step={4}
                value={tileSize}
                onChange={(e) => changeTileSize(Number(e.target.value))}
                aria-label="照片墙方块大小"
                className="ps-slider w-24 sm:w-32"
              />
              <span className="w-7 text-right tabular-nums">{tileSize}</span>
            </label>
          )}

          {/* 视图切换：照片墙（0.7 新玩法）/ 网格（原来那种） */}
          <div
            className={cn(
              'flex items-center gap-0.5 rounded-full border border-line/60 bg-surface-2/70 p-0.5',
              view !== 'wall' && 'ml-auto',
            )}
            role="group"
            aria-label="照片展示方式"
          >
            {(
              [
                { id: 'wall' as GalleryView, label: '照片墙', hint: '拖动查看，像推一块冰', Icon: Waves },
                { id: 'grid' as GalleryView, label: '网格', hint: '铺成格子，一眼看完', Icon: LayoutGrid },
                { id: 'album' as GalleryView, label: '相册', hint: '按天分块，像手机相册', Icon: CalendarDays },
              ]
            ).map(({ id, label, hint, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => changeView(id)}
                aria-pressed={view === id}
                title={hint}
                className={cn(
                  'ps-pressable flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] transition-colors duration-[200ms]',
                  view === id
                    ? 'bg-ink text-paper shadow-[0_1px_3px_rgba(0,0,0,0.18)]'
                    : 'text-ink-mid hover:bg-surface hover:text-ink',
                )}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.7} />
                {label}
              </button>
            ))}
          </div>
        </div>

        {items === null ? (
          // 0.8.8：骨架块的边长跟墙砖的 tileSize 走（以前写死 150，
          // 而墙默认 200 —— 骨架换墙时整面尺寸全变，就是那一下「闪」）。
          <div className="ps-wall ps-wall--fill" aria-busy="true">
            <div className="flex h-full flex-wrap content-start gap-3 overflow-hidden p-4">
              {Array.from({ length: 30 }).map((_, i) => (
                <div
                  key={i}
                  className="ps-skeleton rounded-[11px]"
                  style={{
                    width: `${Math.round(tileSize * 0.86)}px`,
                    height: `${Math.round(tileSize * (i % 3 === 0 ? 1 : 0.7))}px`,
                  }}
                />
              ))}
            </div>
          </div>
        ) : visible.length === 0 ? (
          // 0.9.0：空态不再是一块虚线大白居中两行字 —— 左边说清楚照片从哪来，
          // 右边给一排灰阶的「照片砖」占位，让人知道这面墙将来是满的。
          <div className="ps-empty ps-content-in flex-1">
            <div className="ps-empty-inner">
              <div className="flex min-w-0 gap-3">
                <span className="ps-empty-mark">
                  <Images className="h-4 w-4" strokeWidth={1.6} />
                </span>
                <div className="min-w-0">
                  <p className="ps-empty-title">
                    {items.length === 0 ? '照片墙还是空的' : '没有符合条件的照片'}
                  </p>
                  <p className="ps-empty-desc mt-1">
                    {items.length === 0
                      ? '照片在项目里管理：在项目中导入照片并生成之后，这里会按时间铺满整面墙，可以缩放、拖动、单击看大图。'
                      : '换个分类、清掉搜索词，或者切回「全部」试试 —— 搜索支持只打几个字。'}
                  </p>
                  {items.length === 0 && (
                    <Link href={ROUTES.projects} className="mt-3 inline-flex">
                      <span className="ps-chip h-8 gap-1.5 border-transparent bg-ink px-3.5 text-[11.5px] text-paper transition-opacity hover:opacity-90">
                        去项目里导入照片
                      </span>
                    </Link>
                  )}
                </div>
              </div>
              <div aria-hidden className="hidden w-[248px] shrink-0 flex-wrap gap-1.5 sm:flex">
                {[1, 1.4, 0.8, 1.1, 0.9, 1.3].map((ratio, index) => (
                  <span
                    key={index}
                    className="ps-skeleton rounded-[7px]"
                    style={{ width: 74 * ratio, height: 74 * ratio }}
                  />
                ))}
              </div>
            </div>
          </div>
        ) : view === 'wall' ? (
          <div className="relative min-h-0 flex-1">
            <PhotoWall
              photos={photos}
              onOpen={openPreview}
              selectMode={selectMode}
              onAddSelected={(ids) => void addSelection(ids)}
              tileBase={tileSize}
              columns={wallColumns}
              fill
            />
          </div>
        ) : view === 'album' ? (
          /* 0.8.5：相册 —— 按天分节、等比方块铺满，几乎没有留白 */
          <div className="ps-enter -mx-1 h-full min-h-0 overflow-y-auto px-1 pb-3">
            {albumDays.map((day) => (
              <section key={day.key} className="mb-4 last:mb-0">
                <h3
                  className={cn(
                    'sticky top-0 z-10 mb-1.5 flex items-baseline gap-2 bg-[var(--color-paper)] py-1.5',
                    !showDates && 'hidden',
                  )}
                >
                  <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink">{day.label}</span>
                  <span className="text-[11px] text-ink-faint">{day.weekday}</span>
                  <span className="ml-auto text-[10.5px] tabular-nums text-ink-faint">{day.items.length} 张</span>
                </h3>
                <div className="ps-album-grid" data-cols={galleryColumns}>
                  {day.items.map((item) => (
                    <AlbumTile
                      key={item.photo.id}
                      item={item}
                      index={orderOf.get(item.photo.id) ?? 0}
                      active={listKeys.activeIndex === (orderOf.get(item.photo.id) ?? 0)}
                      url={previewMap[item.photo.id]}
                      /* 0.9.1：一天只有一两张时按原尺寸缩在左上角太像「没加载完」，
                         把稀疏的日子放大成大块。
                         0.9.2：再往满里推一档 —— 7 列里 1 张占 4 列、两张各 3 列、
                         三张各 2 列，右侧不再空出四列；一张占满全宽会变成
                         一张 1000px 高的大方块，反而把后面几天挤出屏幕，所以停在 4。
                         1.0.0.1：列数现在可配（3~6），写死的 4/3/2 是照 7 列算的，
                         到 4 列时「1 张占 4 列」会横跨整行、3 张各占 2 列会折成两行。
                         现在按实际列数取「放得下一行、且尽量像原来那么宽」的跨度：
                         1 张留一列空、2/3 张平分整行。 */
                      span={albumSpan(day.items.length, galleryColumns)}
                      onOpen={(rect) => openPreview(orderOf.get(item.photo.id) ?? 0, rect)}
                      selectMode={selectMode}
                      onToggle={(next) => void toggleSelected(item.photo.id, next)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="ps-enter ps-gallery-grid h-full min-h-0 overflow-y-auto pb-2" data-cols={galleryColumns}>
            {visible.map((item, index) => (
              <GalleryTile
                key={item.photo.id}
                item={item}
                index={index}
                active={listKeys.activeIndex === index}
                url={previewMap[item.photo.id]}
                selectMode={selectMode}
                onToggle={(next) => void toggleSelected(item.photo.id, next)}
                onOpen={(rect) => openPreview(index, rect)}
              />
            ))}
          </div>
        )}
      </div>

      {previewIndex !== null && photos.length > 0 && (
        <PhotoStoryPreview
          photos={photos}
          index={Math.min(previewIndex, photos.length - 1)}
          previews={previewMap}
          origin={previewOrigin}
          onClose={() => setPreviewIndex(null)}
          onNavigate={navigatePreview}
        />
      )}
    </AppShell>
  );
}

function WallHint({ icon: Icon, text }: { icon: typeof Hand; text: string }) {
  return (
    <span
      className="inline-flex select-none items-center gap-1 rounded-full border border-line/50 bg-surface-2/50 px-2 py-1 text-[11px] leading-none text-ink-faint"
      aria-hidden
    >
      <Icon className="h-3 w-3" strokeWidth={1.8} />
      {text}
    </span>
  );
}

/**
 * 0.8.5：相册方块。
 * 跟网格卡片不一样 —— 不显示标题、不加边框、圆角只有 3px、间距 3px，
 * 一屏能看很多张，扫一眼就是「那天的照片」。悬停才浮出时间和拍摄参数。
 */
function AlbumTile({
  item,
  url,
  index,
  active = false,
  span,
  selectMode,
  onOpen,
  onToggle,
}: {
  item: Item;
  url: string | undefined;
  /** 在可见列表里的序号：键盘 j / k 要靠它找到这一格 */
  index?: number;
  /** 键盘扫照片时正停在这一张上 */
  active?: boolean;
  /**
   * 1.0.0.1：这一天只有一两张时跨几列（按设置里的列数换算）。
   * 用数字而不是 class —— `col-span-${n}` 这种拼接 Tailwind 扫不到。
   */
  span?: number;
  selectMode?: boolean;
  onOpen: (rect: DOMRect) => void;
  onToggle?: (next: boolean) => void;
}) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const [own, setOwn] = useState<string | undefined>(url);
  const photo = item.photo;
  const src = url ?? own;
  const label = photo.analysis?.title || photo.fileName;

  useEffect(() => {
    if (url) {
      setOwn(url);
      return;
    }
    const cached = peekPreview(photo.id);
    if (cached) {
      setOwn(cached);
      return;
    }
    let cancelled = false;
    void loadPreview(photo.id).then((next) => {
      if (!cancelled && next) setOwn(next);
    });
    return () => {
      cancelled = true;
    };
  }, [photo.id, url]);

  return (
    <button
      ref={ref}
      type="button"
      data-ps-tile={index}
      data-list-active={active ? 'true' : 'false'}
      onClick={() => {
        // 0.9.2：设置里选了「单击 = 选片」时，单击只勾选，看大图走双击
        if (selectMode) {
          onToggle?.(!photo.selected);
          return;
        }
        const rect = ref.current?.getBoundingClientRect();
        if (rect) onOpen(rect);
      }}
      title={`${label}\n${formatDateTime(item.when)}${selectMode ? '\n单击选中，双击看大图' : ''}`}
      aria-label={selectMode ? `${photo.selected ? '取消选中' : '选中'} ${label}` : `打开 ${label}`}
      className={cn(
        'group relative aspect-square w-full overflow-hidden rounded-[3px] bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink/40',
        active && 'ps-list-active',
      )}
      style={span && span > 1 ? { gridColumn: `span ${span}` } : undefined}
    >
      {src ? (
        <FadeImg
          src={src}
          alt={photo.analysis?.alt ?? photo.fileName}
          className="ps-hover-zoom h-full w-full object-cover transition-transform duration-[420ms] ease-[var(--ease-out)] group-hover:scale-[1.06]"
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center">
          <ImageOff className="h-4 w-4 text-ink-faint" />
        </span>
      )}

      {photo.selected && (
        <span
          className={cn(
            'pointer-events-none absolute top-1 right-1 rounded-full bg-copper ring-2 ring-white/70',
            selectMode ? 'h-2.5 w-2.5' : 'h-1.5 w-1.5',
          )}
        />
      )}

      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/66 to-transparent px-1.5 pt-6 pb-1 text-[9.5px] leading-none text-white/90 opacity-0 transition-opacity duration-[220ms] group-hover:opacity-100"
      >
        <span className="truncate">{formatDateTime(item.when).split(' ')[1] ?? ''}</span>
      </span>
    </button>
  );
}

function GalleryTile({
  item,
  url,
  index,
  active = false,
  selectMode,
  onOpen,
  onToggle,
}: {
  item: Item;
  url: string | undefined;
  /** 在可见列表里的序号：键盘 j / k 要靠它找到这一格 */
  index?: number;
  /** 键盘扫照片时正停在这一张上 */
  active?: boolean;
  selectMode?: boolean;
  onOpen: (rect: DOMRect) => void;
  onToggle?: (next: boolean) => void;
}) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const [own, setOwn] = useState<string | undefined>(url);
  const photo = item.photo;
  const title = photo.analysis?.title || photo.fileName;
  const src = url ?? own;
  const params = photo.analysis?.params;

  // 预览图按需加载：网格一次能看到几十张，不能一进页面就把 blob 全拉出来
  useEffect(() => {
    if (url) {
      setOwn(url);
      return;
    }
    const cached = peekPreview(photo.id);
    if (cached) {
      setOwn(cached);
      return;
    }
    let cancelled = false;
    void loadPreview(photo.id).then((next) => {
      if (!cancelled && next) setOwn(next);
    });
    return () => {
      cancelled = true;
    };
  }, [photo.id, url]);

  return (
    <button
      ref={ref}
      type="button"
      data-ps-tile={index}
      data-list-active={active ? 'true' : 'false'}
      onClick={() => {
        if (selectMode) {
          onToggle?.(!photo.selected);
          return;
        }
        const rect = ref.current?.getBoundingClientRect();
        if (rect) onOpen(rect);
      }}
      title={`${title}\n${formatDateTime(item.when)}${selectMode ? '\n单击选中，双击看大图' : ''}`}
      aria-label={selectMode ? `${photo.selected ? '取消选中' : '选中'} ${title}` : `打开 ${title}`}
      className="ps-tile group relative aspect-square overflow-hidden rounded-xl border border-line/50 bg-surface-2 text-left"
    >
      {src ? (
        <FadeImg
          src={src}
          alt={photo.analysis?.alt ?? photo.fileName}
          className="ps-hover-zoom h-full w-full object-cover transition-transform duration-[420ms] ease-[var(--ease-out)] group-hover:scale-[1.03]"
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center">
          <ImageOff className="h-5 w-5 text-ink-faint" />
        </span>
      )}

      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[#0a0a0c] opacity-0 transition-opacity duration-[380ms] ease-[var(--ease-out)] group-hover:opacity-25"
      />

      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-xl ring-2 ring-white/70 opacity-0 transition-opacity duration-[300ms] ease-[var(--ease-out)] group-hover:opacity-100"
      />

      {photo.selected && (
        <span className="pointer-events-none absolute top-1.5 left-1.5 rounded-md bg-ink/85 px-1.5 py-0.5 text-[9px] font-medium text-paper">
          已选
        </span>
      )}

      {params?.focalLength && (
        <span className="pointer-events-none absolute top-1.5 right-1.5 rounded-md bg-black/45 px-1.5 py-0.5 text-[9px] text-white/85 opacity-0 backdrop-blur-sm transition-opacity duration-300 group-hover:opacity-100">
          {params.focalLength}
        </span>
      )}

      <span className="pointer-events-none absolute inset-x-0 bottom-0 translate-y-1 bg-gradient-to-t from-black/72 to-transparent px-2.5 pt-7 pb-1.5 opacity-0 transition-all duration-[280ms] ease-[var(--ease-out)] group-hover:translate-y-0 group-hover:opacity-100">
        <span className="block truncate text-[11.5px] font-medium text-white">{title}</span>
        <span className="block truncate text-[9px] text-white/60">{item.projectName}</span>
      </span>
    </button>
  );
}

function CategoryChip({
  label,
  mark,
  count,
  active,
  onClick,
}: {
  label: string;
  mark: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'ps-pressable flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] whitespace-nowrap transition-all duration-[240ms] ease-[var(--ease-out)]',
        active
          ? 'border-ink/15 bg-ink text-paper shadow-[0_1px_3px_rgba(0,0,0,0.18)]'
          : 'border-line/60 bg-surface-2/60 text-ink-mid hover:border-ink/20 hover:bg-surface hover:text-ink',
      )}
    >
      <span className="text-[11px] opacity-80">{mark}</span>
      {label}
      {typeof count === 'number' && count > 0 && (
        <span className={cn('tabular-nums text-[10px]', active ? 'text-paper/55' : 'text-ink-faint')}>
          {count}
        </span>
      )}
    </button>
  );
}
