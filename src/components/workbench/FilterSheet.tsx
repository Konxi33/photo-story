// src/components/workbench/FilterSheet.tsx
// 0.9.0：筛选面板 —— 关键词之外，还能按「状态 / 评分 / 章节 / 标签 / 有没有配文」收窄，
// 底部实时显示「筛出 N / 共 M 张」，并且能一键把筛出来的全部选中。
//
// 为什么用弹窗而不是一条超长的工具栏：条件有五个维度，摊平在浮条里会把
// 「批量生成」挤到看不见的地方。面板里的改动即时生效（所见即所得），底部给结论。

'use client';

import { RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { ChapterSummary } from '@/lib/workbench/chapter-ops';
import {
  EMPTY_FILTER,
  SCORE_CRITERIA,
  STATUS_CRITERIA,
  UNASSIGNED_CHAPTER,
  countActiveFilters,
  formatFilterCount,
  type ScoreCriterion,
  type StatusCriterion,
  type WorkbenchFilter,
} from '@/lib/workbench/photo-filter';
import { cn } from '@/lib/utils';

export interface FilterTagOption {
  tag: string;
  count: number;
}

interface FilterSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: WorkbenchFilter;
  onChange: (next: WorkbenchFilter) => void;
  /** 项目里的章节（含每章张数），用于「章节」这一维 */
  chapters: ChapterSummary[];
  /** 已经出现过的标签（按张数降序） */
  tags: FilterTagOption[];
  shown: number;
  total: number;
  /** 把当前筛出的照片一次性选中 */
  onSelectShown: () => void;
}

export function FilterSheet({
  open,
  onOpenChange,
  filter,
  onChange,
  chapters,
  tags,
  shown,
  total,
  onSelectShown,
}: FilterSheetProps) {
  const active = countActiveFilters(filter);

  const patch = (next: Partial<WorkbenchFilter>): void => onChange({ ...filter, ...next });

  const toggleStatus = (value: StatusCriterion): void => {
    patch({
      status: filter.status.includes(value)
        ? filter.status.filter((item) => item !== value)
        : [...filter.status, value],
    });
  };

  const toggleScore = (value: ScoreCriterion): void => {
    patch({ score: filter.score === value ? null : value });
  };

  const toggleTag = (tag: string): void => {
    patch({
      tags: filter.tags.includes(tag)
        ? filter.tags.filter((item) => item !== tag)
        : [...filter.tags, tag],
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg gap-0 p-0">
        <DialogHeader className="border-b border-line/60 px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <SlidersHorizontal className="h-4 w-4 text-ink-faint" strokeWidth={1.6} />
            筛选照片
            {active > 0 && (
              <span className="rounded-full bg-ink px-1.5 py-0.5 text-[10px] leading-none text-paper tabular-nums">
                {active}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="text-[12px] text-ink-faint">
            条件可以叠加，标签取交集。设置会被记住，刷新页面不会丢。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[58vh] space-y-4 overflow-y-auto px-5 py-4">
          {/* 关键词 */}
          <section className="space-y-1.5">
            <p className="text-[11px] font-medium tracking-[0.06em] text-ink-faint">关键词</p>
            <div className="relative flex h-9 items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-faint" />
              <Input
                value={filter.keyword}
                onChange={(e) => patch({ keyword: e.target.value })}
                placeholder="标题 / 正文 / 标签 / 文件名"
                className="h-9 rounded-lg pl-8 text-[12.5px]"
              />
              {filter.keyword && (
                <button
                  type="button"
                  onClick={() => patch({ keyword: '' })}
                  aria-label="清空关键词"
                  className="absolute right-2.5 text-ink-faint transition-colors hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </section>

          {/* 状态 */}
          <section className="space-y-1.5">
            <p className="text-[11px] font-medium tracking-[0.06em] text-ink-faint">状态</p>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_CRITERIA.map((item) => (
                <Chip
                  key={item.value}
                  active={filter.status.includes(item.value)}
                  title={item.hint}
                  onClick={() => toggleStatus(item.value)}
                >
                  {item.label}
                </Chip>
              ))}
            </div>
          </section>

          {/* 评分 */}
          <section className="space-y-1.5">
            <p className="text-[11px] font-medium tracking-[0.06em] text-ink-faint">评分</p>
            <div className="flex flex-wrap gap-1.5">
              {SCORE_CRITERIA.map((item) => (
                <Chip
                  key={item.value}
                  active={filter.score === item.value}
                  onClick={() => toggleScore(item.value)}
                >
                  {item.label}
                </Chip>
              ))}
            </div>
          </section>

          {/* 章节 */}
          {chapters.length > 0 && (
            <section className="space-y-1.5">
              <p className="text-[11px] font-medium tracking-[0.06em] text-ink-faint">章节</p>
              <div className="flex flex-wrap gap-1.5">
                <Chip
                  active={filter.chapterId === UNASSIGNED_CHAPTER}
                  onClick={() =>
                    patch({
                      chapterId: filter.chapterId === UNASSIGNED_CHAPTER ? null : UNASSIGNED_CHAPTER,
                    })
                  }
                >
                  未归章
                </Chip>
                {chapters.map((chapter) => (
                  <Chip
                    key={chapter.id}
                    active={filter.chapterId === chapter.id}
                    onClick={() => patch({ chapterId: filter.chapterId === chapter.id ? null : chapter.id })}
                  >
                    {chapter.label}
                    <span className="ml-1 opacity-55 tabular-nums">{chapter.count}</span>
                  </Chip>
                ))}
              </div>
            </section>
          )}

          {/* 标签（交集） */}
          {tags.length > 0 && (
            <section className="space-y-1.5">
              <p className="text-[11px] font-medium tracking-[0.06em] text-ink-faint">
                标签
                <span className="ml-1 font-normal tracking-normal text-ink-faint/80">
                  （选中多个时，照片要同时带这些标签）
                </span>
              </p>
              <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pr-1">
                {tags.slice(0, 40).map((item) => (
                  <Chip
                    key={item.tag}
                    active={filter.tags.includes(item.tag)}
                    onClick={() => toggleTag(item.tag)}
                  >
                    {item.tag}
                    <span className="ml-1 opacity-55 tabular-nums">{item.count}</span>
                  </Chip>
                ))}
              </div>
            </section>
          )}

          {/* 配文 */}
          <section className="flex items-center justify-between rounded-lg border border-line/60 bg-surface-2/40 px-3 py-2">
            <div>
              <p className="text-[12.5px] text-ink">只看有配文的</p>
              <p className="mt-0.5 text-[11px] text-ink-faint">正文空着的照片先不参与挑选</p>
            </div>
            <Switch
              checked={filter.withStory}
              onCheckedChange={(next) => patch({ withStory: next })}
              aria-label="只看有配文的照片"
            />
          </section>
        </div>

        <DialogFooter className="flex-row items-center justify-between gap-3 border-t border-line/60 px-5 py-3 sm:justify-between">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 rounded-full px-2.5 text-ink-mid"
              disabled={active === 0}
              onClick={() => onChange({ ...EMPTY_FILTER, preset: filter.preset })}
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              重置
            </Button>
            <span className="text-[11.5px] tabular-nums text-ink-faint">
              {formatFilterCount(shown, total)}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 rounded-full px-3 text-[12.5px]"
              disabled={shown === 0}
              onClick={onSelectShown}
            >
              选中筛出的 {shown} 张
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 rounded-full px-3.5"
              onClick={() => onOpenChange(false)}
            >
              完成
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Chip({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={cn(
        'ps-pressable inline-flex h-7 items-center rounded-full border px-2.5 text-[12px] transition-colors',
        active
          ? 'border-ink/25 bg-ink text-paper'
          : 'border-line/70 bg-surface/60 text-ink-mid hover:border-ink/20 hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}
