// src/components/workbench/ExportProgress.tsx
'use client';

// 0.9.2：导出进度条。
//
// 以前只有一根 1.5px 的细进度条 + 一句话，而这句话在「准备第 30/30 张」之后就不再变了 ——
// 30 张的册子排版要好几秒、主进程渲染 PDF 又要几秒，用户看着 100% 不动，以为卡死了。
// 现在把导出拆成四步（准备 / 排版 / 生成 / 存盘），每一步都由导出器真实报上来；
// 当前步给一个走过的高光，已经完成的步打勾，后面没到的步是灰的。
//
// 另一件事：给出「已用 12 秒」。等待最难受的是不知道还要多久，真实秒数比转圈稳。

import { Check } from 'lucide-react';

import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import type { ExportProgress as ExportProgressState, ExportStage } from '@/types/domain';

/** 把 encoding 归到「准备照片」这一格（两者都是「在准备素材」） */
const STEP_INDEX: Partial<Record<ExportStage, number>> = {
  collecting: 0,
  encoding: 0,
  rendering: 1,
  packing: 2,
  done: 3,
};

const VISIBLE_STEPS = [
  { id: 0, label: '准备照片', hint: '按导出精度重编码、套相框与水印' },
  { id: 1, label: '排版', hint: '逐页量字，把内容撑满版心' },
  { id: 2, label: '生成文件', hint: '写 XML、压包、落到磁盘' },
] as const;

export interface ExportProgressProps {
  /** 当前进度；null 表示刚点下去还没报第一步 */
  progress: ExportProgressState | null;
  /** 正在跑的格式（多格式串行时写「第 2/3 个」） */
  label?: string;
  /** 已用秒数，由调用方每秒刷一次 */
  elapsedSec: number;
  className?: string;
}

export function ExportProgressPanel({
  progress,
  label,
  elapsedSec,
  className,
}: ExportProgressProps) {
  const activeIndex = progress ? (STEP_INDEX[progress.stage] ?? 0) : 0;
  const percent =
    progress && progress.total > 0
      ? Math.max(3, Math.min(100, Math.round((progress.current / progress.total) * 100)))
      : 4;

  return (
    <div
      className={cn('grid gap-2 rounded-xl border border-line/60 bg-surface-2/40 px-3 py-2.5', className)}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[12.5px] font-medium text-ink">
          {progress?.message ?? '准备中…'}
        </p>
        <p className="shrink-0 font-mono text-[11.5px] tabular-nums text-ink-faint">
          {label ? label + ' · ' : ''}
          {formatElapsed(elapsedSec)}
        </p>
      </div>

      <Progress value={percent} className="h-1.5" />

      <ol className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {VISIBLE_STEPS.map((step, index) => {
          const done = index < activeIndex;
          const active = index === activeIndex;
          return (
            <li key={step.label} className="flex items-center gap-1.5" title={step.hint}>
              <span
                className={cn(
                  'grid size-3.5 shrink-0 place-items-center rounded-full border transition-colors duration-200',
                  done && 'border-emerald-600/40 bg-emerald-600/15 text-emerald-700',
                  active && 'border-[color:var(--color-brass)]/60 bg-[color:var(--color-brass)]/20',
                  !done && !active && 'border-line/70 bg-transparent',
                )}
              >
                {done ? (
                  <Check className="size-2.5" strokeWidth={3} aria-hidden />
                ) : active ? (
                  <span className="size-1.5 rounded-full bg-[color:var(--color-brass)]" aria-hidden />
                ) : null}
              </span>
              <span
                className={cn(
                  'text-[11.5px] transition-colors duration-200',
                  done && 'text-ink-soft',
                  active && 'font-medium text-ink',
                  !done && !active && 'text-ink-faint/70',
                )}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>

      {progress?.detail ? (
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{progress.detail}</p>
      ) : null}
    </div>
  );
}

function formatElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0 秒';
  if (sec < 60) return `${Math.round(sec)} 秒`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分`;
}
