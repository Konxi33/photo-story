// src/components/workbench/BatchToolbar.tsx
// 0.5.1：工具栏重排——主操作（批量生成/停止）在最左，搜索居中，次级动作全收进「更多」，
// 右侧只剩「视图 + 列数 + 筛选」三个紧凑控件；整体改成玻璃浮条，滚动时贴在顶栏下方。

'use client';

import {
  ArrowDownUp,
  BookOpen,
  BookOpenCheck,
  ClipboardCopy,
  Eraser,
  Gauge,
  Grid2x2,
  LayoutGrid,
  ListChecks,
  MoreHorizontal,
  PenLine,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Tags,
  Trash2,
  Wallpaper,
  Wand2,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { SORT_OPTIONS, findSortOption } from '@/lib/workbench/photo-filter';

export type PhotoFilter = 'all' | 'success' | 'pending' | 'failed' | 'selected';
export type PhotoView = 'grid' | 'wall';

export const PHOTO_FILTER_LABELS: Record<PhotoFilter, string> = {
  all: '全部',
  success: '成功',
  pending: '待处理',
  failed: '失败',
  selected: '已选',
};

const FILTER_ORDER: PhotoFilter[] = ['all', 'success', 'pending', 'failed', 'selected'];
const COLUMN_OPTIONS = [2, 3, 4, 5];

interface BatchToolbarProps {
  pendingCount: number;
  filter: PhotoFilter;
  onFilterChange: (filter: PhotoFilter) => void;
  onBatchGenerate: () => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  running?: boolean;
  onStop?: () => void;
  view?: PhotoView;
  onViewChange?: (view: PhotoView) => void;
  columns?: number;
  onColumnsChange?: (columns: number) => void;
  /** 0.3.2：批量补评分 */
  unscoredCount?: number;
  scoring?: boolean;
  onBatchScore?: () => void;
  /** 0.3.5：一键重生成全部（换模型后用） */
  regenerating?: boolean;
  /** 0.6.4：重生成进度，让用户看见它真的在动 */
  regenDone?: number;
  regenTotal?: number;
  onRegenerateAll?: () => void;
  canRegenerate?: boolean;
  /** 0.8.9：重新生成所选——只重跑勾选的照片，不看状态 */
  onRegenerateSelected?: () => void;
  /** 0.8.9：已点停止、还在等当前这张跑完 */
  regenStopping?: boolean;
  onStopRegenerate?: () => void;
  /** 0.8.9：勾选里有几张已经生成过内容 */
  selectedGeneratedCount?: number;
  /** 0.8.9：「已选 5 张 · 其中 3 张已生成」 */
  selectionText?: string;
  /** 0.4.0：批量删除 */
  selectedCount?: number;
  totalCount?: number;
  onDeleteSelected?: () => void;
  onDeleteAll?: () => void;
  /** 0.4.1：一键复制全部文案 */
  onCopyAllText?: () => void;
  /** 0.4.1：项目内搜索 */
  keyword?: string;
  onKeywordChange?: (value: string) => void;
  /** 0.5.0：按分数选择 */
  onSelectByScore?: (minScore: number) => void;
  /** 0.5.2：跳到编排台，把这一批照片排成章节 */
  onOpenBook?: () => void;
  onOpenFlip?: () => void;
  /** 0.5.6：批量改标签 / 氛围（作用于所选照片） */
  onBatchTags?: () => void;
  /** 0.5.0：智能精选（按分数 + 题材分散） */
  onSmartSelect?: (count: number) => void;
  /** 0.7.7：整批修「道具式标题」（本地规则替换，不花 API） */
  onFixPropTitles?: () => void;
  /** 0.7.7：当前有几张标题是「某物 + 的 + 某物」这种道具标签 */
  propTitleCount?: number;
  /* ----------------------------- 0.9.0 新增 ----------------------------- */
  /** 生效中的高级筛选条数（0 = 没开筛选） */
  filterCount?: number;
  onOpenFilter?: () => void;
  /** 「筛出 12 / 共 30 张」 */
  matchText?: string;
  /** 排序方案 id，详见 SORT_OPTIONS */
  sortId?: string;
  onSortChange?: (id: string) => void;
  /** 标题诊所：本地整理重复 / 模板化 / 超长标题，不调模型 */
  onOpenTitleClinic?: () => void;
  titleIssueCount?: number;
  /** 「章节」下拉（由页面传进来，避免工具栏知道 BookChapter 的细节） */
  chapterMenu?: React.ReactNode;
}

export function BatchToolbar({
  pendingCount,
  filter,
  onFilterChange,
  onBatchGenerate,
  onSelectAll,
  onClearSelection,
  running = false,
  onStop,
  view = 'grid',
  onViewChange,
  columns = 3,
  onColumnsChange,
  unscoredCount = 0,
  scoring = false,
  onBatchScore,
  regenerating = false,
  regenDone = 0,
  regenTotal = 0,
  onRegenerateAll,
  canRegenerate = true,
  onRegenerateSelected,
  regenStopping = false,
  onStopRegenerate,
  selectedGeneratedCount = 0,
  selectionText = '',
  selectedCount = 0,
  totalCount = 0,
  onDeleteSelected,
  onDeleteAll,
  onCopyAllText,
  keyword = '',
  onKeywordChange,
  onSelectByScore,
  onOpenBook,
  onOpenFlip,
  onBatchTags,
  onSmartSelect,
  onFixPropTitles,
  propTitleCount = 0,
  filterCount = 0,
  onOpenFilter,
  matchText = '',
  sortId,
  onSortChange,
  onOpenTitleClinic,
  titleIssueCount = 0,
  chapterMenu,
}: BatchToolbarProps) {
  /** 0.9.0：任何一个长任务在跑，其它长任务入口都要关掉（互斥由页面维护，这里只负责显示） */
  const busy = running || regenerating || scoring;
  return (
    <div className="sticky top-[calc(3.5rem+1px)] z-20 -mx-1 mb-4 rounded-xl border border-line/50 bg-paper/80 px-2 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] backdrop-blur-xl">
      <div role="group" aria-label="生成与选择" className="flex flex-wrap items-center gap-1.5 pb-2">
      <span className="mr-1 text-[11px] font-medium text-ink-light">生成与选择</span>
      {regenerating ? (
        <Button
          size="sm"
          variant="outline"
          className="h-8 rounded-full border-destructive/30 px-3 text-destructive hover:bg-destructive/8 hover:text-destructive"
          onClick={onStopRegenerate}
          disabled={regenStopping}
          title="停止后，正在处理的这张会做完本次请求"
        >
          <Square className="mr-1.5 h-3 w-3" />
          {regenStopping ? '正在停止…' : '停止重生成'}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="h-8 rounded-full px-3"
          onClick={onRegenerateSelected}
          disabled={selectedCount === 0 || busy}
          title={
            selectedCount === 0
              ? '先勾选照片'
              : busy
                ? '正在生成，先等这一批跑完'
                : selectedGeneratedCount > 0
                  ? `重新生成所选 ${selectedCount} 张，其中 ${selectedGeneratedCount} 张已有内容，会被覆盖`
                  : `重新生成所选 ${selectedCount} 张`
          }
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          重新生成所选
          {selectedCount > 0 && (
            <span className="ml-1.5 rounded-full bg-ink/8 px-1.5 text-[10.5px] tabular-nums">
              {selectedCount}
            </span>
          )}
        </Button>
      )}

      {running || scoring ? (
        <Button
          size="sm"
          variant="outline"
          className="h-8 rounded-full border-destructive/30 px-3 text-destructive hover:bg-destructive/8 hover:text-destructive"
          onClick={onStop}
        >
          <Square className="mr-1.5 h-3 w-3" />
          {scoring && !running ? '停止评分' : '停止生成'}
        </Button>
      ) : (
        <Button
          size="sm"
          className="h-8 rounded-full px-3.5"
          onClick={onBatchGenerate}
          disabled={pendingCount === 0 || busy}
          title={
            busy
              ? '正在生成，先等这一批跑完'
              : pendingCount === 0
                ? '没有待处理的照片'
                : '快捷键：G 或 Ctrl + Enter'
          }
        >
          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
          批量生成
          {pendingCount > 0 && (
            <span className="ml-1.5 rounded-full bg-paper/20 px-1.5 text-[10.5px] tabular-nums">
              {pendingCount}
            </span>
          )}
        </Button>
      )}

      <span className="mx-0.5 h-4 w-px bg-line/70" />

      {/* 全选 / 反选 */}
      <button
        type="button"
        onClick={onSelectAll}
        title={running || regenerating ? '任务运行中，先停止再全选' : '全选当前筛选与搜索里的照片'}
        className="ps-pressable h-8 rounded-full px-2.5 text-[12px] text-ink-mid transition-colors hover:bg-ink/6 hover:text-ink"
      >
        全选
      </button>
      <button
        type="button"
        onClick={onClearSelection}
        title="清空选择"
        className="ps-pressable h-8 rounded-full px-2.5 text-[12px] text-ink-mid transition-colors hover:bg-ink/6 hover:text-ink"
      >
        取消选择
      </button>

      {/* 搜索：占据剩余空间，宽度足够长标题 */}
      <div className="relative flex h-8 min-w-[9rem] flex-1 items-center">
        <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-faint" />
        <Input
          value={keyword}
          onChange={(e) => onKeywordChange?.(e.target.value)}
          placeholder="搜标题 / 文件名 / 标签"
          aria-label="搜索照片"
          className="h-8 rounded-full pr-8 pl-8 text-[12.5px]"
        />
        {keyword && (
          <button
            type="button"
            onClick={() => onKeywordChange?.('')}
            aria-label="清空搜索"
            className="absolute right-2.5 text-ink-faint transition-colors hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* 0.8.9：勾选状态与「其中几张已有内容」，重生成前看这里 */}
      {selectionText && (
        <span
          className="hidden shrink-0 whitespace-nowrap text-[11.5px] tabular-nums text-ink-faint sm:inline"
          title={
            selectedGeneratedCount > 0
              ? '已生成的这些照片重新生成会覆盖原有标题与正文'
              : '勾选的照片还没有生成内容'
          }
        >
          {selectionText}
        </span>
      )}

      {/* 0.9.0：筛选结果的张数，比「已选」更常看 */}
      {matchText && (
        <span className="hidden shrink-0 whitespace-nowrap text-[11.5px] tabular-nums text-ink-faint md:inline">
          {matchText}
        </span>
      )}

      {/* 次级动作收进「更多」 */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 rounded-full px-2.5 text-ink-mid"
            title="更多操作"
            aria-label="更多操作"
          >
            <MoreHorizontal className="h-4 w-4" />
            {selectedCount > 0 && (
              <span className="ml-1 rounded-full bg-ink px-1.5 text-[10px] tabular-nums text-paper">
                {selectedCount}
              </span>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          {onOpenBook && (
            <>
              <DropdownMenuItem onSelect={() => onOpenBook()}>
                <BookOpen className="mr-2 h-3.5 w-3.5" />
                编排成书
              </DropdownMenuItem>
              {onOpenFlip && (
                <DropdownMenuItem onSelect={() => onOpenFlip()}>
                  <BookOpenCheck className="mr-2 h-3.5 w-3.5" />
                  翻页预览
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          {onRegenerateSelected && (
            <DropdownMenuItem
              disabled={regenerating || running || selectedCount === 0}
              onSelect={() => onRegenerateSelected()}
            >
              <RefreshCw className={cn('mr-2 h-3.5 w-3.5', regenerating && 'animate-spin')} />
              {selectedCount === 0
                ? '重新生成所选 · 先勾选照片'
                : regenerating && regenTotal > 0
                  ? `重生成中 ${Math.min(regenDone, regenTotal)}/${regenTotal}`
                  : `重新生成所选 ${selectedCount} 张`}
            </DropdownMenuItem>
          )}
          {onRegenerateAll && (
            <DropdownMenuItem
              disabled={regenerating || running || !canRegenerate}
              onSelect={() => onRegenerateAll()}
            >
              <RefreshCw className={cn('mr-2 h-3.5 w-3.5', regenerating && 'animate-spin')} />
              {regenerating
                ? regenTotal > 0
                  ? `重生成中 ${Math.min(regenDone, regenTotal)}/${regenTotal}`
                  : '重生成中…'
                : '重新生成全部'}
            </DropdownMenuItem>
          )}
          {onCopyAllText && (
            <DropdownMenuItem onSelect={() => onCopyAllText()}>
              <ClipboardCopy className="mr-2 h-3.5 w-3.5" />
              复制全部文案
            </DropdownMenuItem>
          )}
          {onBatchScore && (
            <DropdownMenuItem disabled={scoring || unscoredCount === 0} onSelect={() => onBatchScore()}>
              <Gauge className="mr-2 h-3.5 w-3.5" />
              {scoring
                ? '评分中…'
                : unscoredCount > 0
                  ? `补评分 (${unscoredCount})`
                  : '补评分 · 无缺项'}
            </DropdownMenuItem>
          )}

          {onSelectByScore && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>按分数选择</DropdownMenuLabel>
              {[80, 70, 60].map((min) => (
                <DropdownMenuItem key={min} onSelect={() => onSelectByScore(min)}>
                  <ListChecks className="mr-2 h-3.5 w-3.5" />
                  选 ≥ {min} 分
                </DropdownMenuItem>
              ))}
            </>
          )}

          {onSmartSelect && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>智能精选 · 高分且题材分散</DropdownMenuLabel>
              {[6, 9, 12, 18].map((n) => (
                <DropdownMenuItem key={n} onSelect={() => onSmartSelect(n)}>
                  <Wand2 className="mr-2 h-3.5 w-3.5" />
                  精选 {n} 张
                </DropdownMenuItem>
              ))}
            </>
          )}

          {onFixPropTitles && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onFixPropTitles()}>
                <PenLine className="mr-2 h-3.5 w-3.5" />
                修一遍标题
                <span className="ml-auto pl-3 text-[10.5px] text-ink-faint">
                  {propTitleCount > 0 ? `${propTitleCount} 张像道具名` : '本地改，不花钱'}
                </span>
              </DropdownMenuItem>
            </>
          )}

          {/* 0.9.0：标题诊所——重复 / 模板化 / 超长，本地给建议 */}
          {onOpenTitleClinic && (
            <DropdownMenuItem onSelect={() => onOpenTitleClinic()}>
              <Sparkles className="mr-2 h-3.5 w-3.5" />
              标题诊所
              <span className="ml-auto pl-3 text-[10.5px] text-ink-faint">
                {titleIssueCount > 0 ? `${titleIssueCount} 条要整理` : '本地整理，不花钱'}
              </span>
            </DropdownMenuItem>
          )}

          {onBatchTags && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={selectedCount === 0}
                onSelect={() => onBatchTags()}
              >
                <Tags className="mr-2 h-3.5 w-3.5" />
                批量标签{selectedCount > 0 ? ` (${selectedCount})` : ''}
              </DropdownMenuItem>
            </>
          )}

          {(onDeleteSelected || onDeleteAll) && (
            <>
              <DropdownMenuSeparator />
              {onDeleteSelected && (
                <DropdownMenuItem
                  disabled={selectedCount === 0}
                  className="text-destructive focus:text-destructive"
                  onSelect={() => onDeleteSelected()}
                >
                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                  删除所选{selectedCount > 0 ? ` (${selectedCount})` : ''}
                </DropdownMenuItem>
              )}
              {onDeleteAll && (
                <DropdownMenuItem
                  disabled={totalCount === 0}
                  className="text-destructive focus:text-destructive"
                  onSelect={() => onDeleteAll()}
                >
                  <Eraser className="mr-2 h-3.5 w-3.5" />
                  全部删除
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      </div>
      <div role="group" aria-label="浏览与筛选" className="flex flex-wrap items-center gap-1.5 border-t border-line/50 pt-2">
        <span className="mr-1 text-[11px] font-medium text-ink-light">浏览与筛选</span>
        {/* 0.9.0：章节——在工作台里直接归章 */}
        {chapterMenu}

        {onViewChange && (
          <Segmented
            size="sm"
            ariaLabel="视图"
            value={view}
            onChange={onViewChange}
            options={[
              { value: 'grid', label: <LayoutGrid className="h-3.5 w-3.5" />, title: '网格视图' },
              { value: 'wall', label: <Wallpaper className="h-3.5 w-3.5" />, title: '照片墙' },
            ]}
          />
        )}

        {onColumnsChange && (
          <Select value={String(columns)} onValueChange={(v) => onColumnsChange(Number(v))}>
            <SelectTrigger className="h-8 w-[72px] rounded-full" title="每行几张">
              <Grid2x2 className="mr-1 h-3.5 w-3.5 shrink-0 text-ink-faint" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COLUMN_OPTIONS.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n} 列
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {/* 0.9.0：排序——只改看着的顺序，不碰成书顺序 */}
        {onSortChange && (
          <Select value={sortId ?? 'manual'} onValueChange={onSortChange}>
            <SelectTrigger
              className="h-8 w-[104px] rounded-full"
              title={`排序：${findSortOption(sortId ?? 'manual').label}（只改显示顺序，不写成书顺序）`}
            >
              <ArrowDownUp className="mr-1 h-3.5 w-3.5 shrink-0 text-ink-faint" />
              {/* 0.9.4.1：触发器里显示短名（「手动」「时间 ↓」），完整说明留给下拉列表与 title。
                  以前直接渲染 <SelectValue />，Radix 会把整段选中项文案塞进来，
                  「手动顺序（拖拽排列）」比 104px 宽得多，文字溢出后压在右边「全部」上，
                  看起来就是两个控件重叠。 */}
              <span className="min-w-0 flex-1 truncate text-left">
                {findSortOption(sortId ?? 'manual').short}
              </span>
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Select value={filter} onValueChange={(v) => onFilterChange(v as PhotoFilter)}>
          <SelectTrigger className="h-8 w-[86px] rounded-full" title="筛选">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTER_ORDER.map((key) => (
              <SelectItem key={key} value={key}>
                {PHOTO_FILTER_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* 0.9.0：更多条件（状态 / 评分 / 章节 / 标签 / 配文） */}
        {onOpenFilter && (
          <Button
            size="sm"
            variant={filterCount > 0 ? 'default' : 'outline'}
            className="h-8 rounded-full px-2.5"
            onClick={onOpenFilter}
            title={filterCount > 0 ? `已设 ${filterCount} 个筛选条件` : '更多筛选条件'}
            aria-label="更多筛选条件"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {filterCount > 0 && (
              <span className="ml-1 text-[10.5px] tabular-nums">{filterCount}</span>
            )}
          </Button>
        )}
      </div>
    </div>
  );
}
