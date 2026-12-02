// src/components/workbench/ChapterMenu.tsx
// 0.9.0：「章节」下拉 —— 在工作台里就能把照片归章，不用先跑一趟编排台。
//
// 章节目录存在 BookChapter.photoIds 里（src/lib/book/store.ts），工作台只做「归属」，
// 顺序与排版仍然归编排台。所以这里只提供三件事：移入、新建并移入、取消归属；
// 每个章后面带张数，点章名则把筛选取到这一章（看一遍再决定）。

'use client';

import { BookMarked, FolderPlus, FolderX, MoveRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ChapterSummary } from '@/lib/workbench/chapter-ops';

interface ChapterMenuProps {
  chapters: ChapterSummary[];
  /** 当前照片所在章节名；null 表示不在任何章节（或没有当前照片） */
  currentChapterLabel: string | null;
  hasCurrent: boolean;
  selectedCount: number;
  /** 有任务在跑时禁用（避免一边跑一边改结构） */
  disabled?: boolean;
  onRequestMove: (target: 'current' | 'selected') => void;
  onRequestCreate: (target: 'current' | 'selected') => void;
  onClearChapter: () => void;
  onFilterChapter: (chapterId: string) => void;
}

export function ChapterMenu({
  chapters,
  currentChapterLabel,
  hasCurrent,
  selectedCount,
  disabled = false,
  onRequestMove,
  onRequestCreate,
  onClearChapter,
  onFilterChapter,
}: ChapterMenuProps) {
  const target = selectedCount > 0 ? 'selected' : 'current';
  const targetCount = selectedCount > 0 ? selectedCount : 1;
  const canAct = selectedCount > 0 || hasCurrent;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          className="h-8 rounded-full px-2.5 text-[12px] text-ink-mid"
          title={
            hasCurrent
              ? `当前照片：${currentChapterLabel ?? '未归章'}｜${chapters.length} 个章节`
              : `章节：${chapters.length} 个`
          }
        >
          <BookMarked className="mr-1 h-3.5 w-3.5" />
          <span className="hidden sm:inline">章节</span>
          {chapters.length > 0 && (
            <span className="ml-1 rounded-full bg-ink/8 px-1.5 text-[10.5px] tabular-nums">
              {chapters.length}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="flex items-baseline justify-between gap-2">
          <span>当前照片</span>
          <span className="truncate text-[11px] font-normal text-ink-faint">
            {hasCurrent ? (currentChapterLabel ?? '未归章') : '没有选中'}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!canAct} onSelect={() => onRequestMove(target)}>
          <MoveRight className="mr-2 h-3.5 w-3.5" />
          {selectedCount > 0 ? `选中 ${selectedCount} 张移入…` : '本张移入…'}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canAct} onSelect={() => onRequestCreate(target)}>
          <FolderPlus className="mr-2 h-3.5 w-3.5" />
          新建章节并移入 {targetCount} 张…
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!canAct || currentChapterLabel === null}
          onSelect={() => onClearChapter()}
        >
          <FolderX className="mr-2 h-3.5 w-3.5" />
          取消章节归属
        </DropdownMenuItem>

        {chapters.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>各章张数 · 点一下只看这一章</DropdownMenuLabel>
            {chapters.map((chapter) => (
              <DropdownMenuItem key={chapter.id} onSelect={() => onFilterChapter(chapter.id)}>
                <span className="min-w-0 flex-1 truncate">{chapter.label}</span>
                <span className="ml-3 shrink-0 text-[10.5px] tabular-nums text-ink-faint">
                  {chapter.count} 张
                </span>
              </DropdownMenuItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
