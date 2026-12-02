// src/components/workbench/ChapterAssignDialog.tsx
// 0.9.0：移入章节 / 新建章节并移入 —— 从「章节」下拉点进来的唯一一个表单。
//
// 只有一件正事：这些照片归到哪一章。已有的章一列点完就走，
// 没有合适的就在下面现取个名字新建一章（新章创建后照片直接跟着进去）。

'use client';

import { useEffect, useState } from 'react';
import { BookMarked, Plus } from 'lucide-react';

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
import { CHAPTER_TITLE_MAX, type ChapterSummary } from '@/lib/workbench/chapter-ops';
import { cn } from '@/lib/utils';

interface ChapterAssignDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 要移动的张数（1 张时文案用「这张照片」） */
  count: number;
  chapters: ChapterSummary[];
  /** 打开时默认聚焦「新建」输入框（从「新建章节并移入」进来的） */
  initialMode?: 'list' | 'create';
  onMoveInto: (chapterId: string) => void;
  onCreateAndMove: (title: string) => void;
}

export function ChapterAssignDialog({
  open,
  onOpenChange,
  count,
  chapters,
  initialMode = 'list',
  onMoveInto,
  onCreateAndMove,
}: ChapterAssignDialogProps) {
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (open) setTitle('');
  }, [open]);

  const trimmed = title.trim();
  const subject = count === 1 ? '这张照片' : `选中的 ${count} 张`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-0 p-0">
        <DialogHeader className="border-b border-line/60 px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <BookMarked className="h-4 w-4 text-ink-faint" strokeWidth={1.6} />
            把{subject}移入…
          </DialogTitle>
          <DialogDescription className="text-[12px] text-ink-faint">
            章节只影响成书的分章与目录，不改照片内容，也不会动已选的导出范围。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[52vh] space-y-3 overflow-y-auto px-5 py-4">
          {chapters.length > 0 ? (
            <div className="space-y-1">
              {chapters.map((chapter) => (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => onMoveInto(chapter.id)}
                  className={cn(
                    'ps-pressable flex w-full items-center gap-2 rounded-lg border border-transparent px-2.5 py-2 text-left text-[13px] text-ink transition-colors',
                    'hover:border-line/70 hover:bg-surface-2/70',
                    initialMode === 'list' && 'first:bg-transparent',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{chapter.label}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">
                    {chapter.count} 张
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-line/70 bg-surface-2/40 px-3 py-6 text-center text-[12.5px] text-ink-faint">
              还没有章节。在下面取个名字，新建一章就能直接移入。
            </p>
          )}
        </div>

        <div className="space-y-2 border-t border-line/60 px-5 py-3">
          <p className="text-[11px] font-medium tracking-[0.06em] text-ink-faint">
            或者新建一章
          </p>
          <div className="flex items-center gap-2">
            <Input
              autoFocus={initialMode === 'create'}
              value={title}
              maxLength={CHAPTER_TITLE_MAX}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && trimmed) {
                  e.preventDefault();
                  onCreateAndMove(trimmed);
                }
              }}
              placeholder="章节名，如「雨夜」「回程」"
              className="h-9 rounded-lg text-[12.5px]"
            />
            <Button
              type="button"
              size="sm"
              className="h-9 shrink-0 rounded-lg px-3"
              disabled={!trimmed}
              onClick={() => onCreateAndMove(trimmed)}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              建并移入
            </Button>
          </div>
        </div>

        <DialogFooter className="border-t border-line/60 px-5 py-3">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 rounded-full px-3"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
