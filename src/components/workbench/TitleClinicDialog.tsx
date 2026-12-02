// src/components/workbench/TitleClinicDialog.tsx
// 0.9.0：标题诊所 —— 把整个项目的标题扫一遍，列出「现在的 → 建议的」，可逐条或一键采纳。
//
// 全部用本地规则（src/lib/ai/title-doctor.ts），不调模型、不花钱、点完立刻有结果。
// 这里只负责展示与选择，写库与刷新在页面里做，采纳后 isEdited 会置 true（用户认可的才算定稿）。

'use client';

import { Check, CheckCheck, Sparkles, TriangleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  TITLE_ISSUE_LABELS,
  describeClinicResult,
  type TitleClinicResult,
  type TitleFix,
} from '@/lib/workbench/title-clinic';
import { cn } from '@/lib/utils';

interface TitleClinicDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  result: TitleClinicResult;
  /** 正在写库 */
  busy?: boolean;
  /** 采纳其中若干条（photoId 列表） */
  onAdopt: (photoIds: string[]) => void;
}

export function TitleClinicDialog({
  open,
  onOpenChange,
  result,
  busy = false,
  onAdopt,
}: TitleClinicDialogProps) {
  const adoptable = result.fixes.filter((fix) => fix.to !== null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl gap-0 p-0">
        <DialogHeader className="border-b border-line/60 px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Sparkles className="h-4 w-4 text-ink-faint" strokeWidth={1.6} />
            标题诊所
          </DialogTitle>
          <DialogDescription className="text-[12px] text-ink-faint">
            {result.scanned === 0
              ? '还没有可整理的标题，先批量生成一批。'
              : `${describeClinicResult(result)}。建议由本地规则给出，不调用模型、不产生费用。`}
          </DialogDescription>
        </DialogHeader>

        {result.fixes.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
              <CheckCheck className="h-5 w-5" strokeWidth={1.6} />
            </span>
            <p className="text-[14px] font-medium text-ink">标题都很干净</p>
            <p className="max-w-sm text-[12px] text-ink-faint">
              没有重复、没有超长，句式也没有扎堆。等新的照片生成完可以再来扫一次。
            </p>
          </div>
        ) : (
          <div className="max-h-[58vh] divide-y divide-line/50 overflow-y-auto">
            {result.fixes.map((fix) => (
              <FixRow
                key={fix.photoId}
                fix={fix}
                busy={busy}
                onAdopt={() => onAdopt([fix.photoId])}
              />
            ))}
          </div>
        )}

        <DialogFooter className="flex-row items-center justify-between gap-3 border-t border-line/60 px-5 py-3 sm:justify-between">
          <span className="text-[11.5px] tabular-nums text-ink-faint">
            {result.problemCount === 0
              ? '没有需要整理的标题'
              : `${result.problemCount} 条有问题 · ${adoptable.length} 条有建议`}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 rounded-full px-3"
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 rounded-full px-3.5"
              disabled={busy || adoptable.length === 0}
              onClick={() => onAdopt(result.fixes.map((fix) => fix.photoId))}
            >
              <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
              全部采纳 {adoptable.length} 条
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FixRow({
  fix,
  busy,
  onAdopt,
}: {
  fix: TitleFix;
  busy: boolean;
  onAdopt: () => void;
}) {
  const blocked = fix.to === null;
  return (
    <div className="flex items-start gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1">
          {fix.issues.map((issue) => (
            <span
              key={issue.kind}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] leading-none',
                issue.kind === 'too-short' || issue.kind === 'duplicate'
                  ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                  : 'bg-ink/6 text-ink-mid',
              )}
              title={issue.detail}
            >
              <TriangleAlert className="h-2.5 w-2.5" />
              {TITLE_ISSUE_LABELS[issue.kind]}
            </span>
          ))}
          <span className="ml-0.5 truncate text-[10.5px] text-ink-faint" title={fix.fileName}>
            {fix.fileName}
          </span>
        </div>

        <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[13px]">
          <span className="text-ink-faint line-through decoration-ink/25">{fix.from}</span>
          <span className="text-ink-faint">→</span>
          <span className={cn('font-medium', blocked ? 'text-ink-faint' : 'text-ink')}>
            {fix.to ?? '本地改不动，建议手动改'}
          </span>
        </p>

        {fix.note && <p className="mt-0.5 text-[11px] text-ink-faint">{fix.note}</p>}
      </div>

      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-0.5 h-7 shrink-0 rounded-full px-2.5 text-[11.5px]"
        disabled={busy || blocked}
        onClick={onAdopt}
      >
        <Check className="mr-1 h-3 w-3" />
        采纳
      </Button>
    </div>
  );
}
