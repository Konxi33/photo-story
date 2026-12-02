// src/components/workbench/StatusBar.tsx
// 0.5.1：底部状态条改成玻璃浮条——不再贴死屏幕边缘通栏，
// 而是居中悬浮的小胶囊，两侧留出呼吸；进度出现/消失用淡入淡出衔接。

'use client';

import { RotateCcw } from 'lucide-react';

import { cn, clamp } from '@/lib/utils';

interface StatusBarProps {
  total: number;
  success: number;
  failed: number;
  processing: number;
  selected: number;
  progressValue: number;
  /** 0.8.8：照片列表还没读完。这时不能说「还没有照片」——那是错话，
   *  而且会和读完之后「有照片」的状态互相打脸（用户看到的就是一闪一闪）。 */
  pending?: boolean;
  /** 0.9.0：失败的照片 > 0 时给一个一键重试入口 */
  onRetryFailed?: () => void;
  /** 0.9.0：重试正在跑 / 已选无法重试时禁用 */
  retryFailedDisabled?: boolean;
}

export function StatusBar({
  total,
  success,
  failed,
  processing,
  selected,
  progressValue,
  pending = false,
  onRetryFailed,
  retryFailedDisabled = false,
}: StatusBarProps) {
  const percent = Math.round(clamp(progressValue, 0, 100));
  const running = processing > 0;
  const active = percent > 0 || running;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center pb-3">
      <div className="pointer-events-auto flex h-10 items-center gap-2.5 rounded-full border border-line/50 bg-paper/82 px-4 text-[11.5px] text-ink-mid shadow-[0_10px_30px_-16px_rgba(0,0,0,0.45)] backdrop-blur-xl">
        <span className="inline-flex items-baseline gap-1">
          <b className="font-semibold text-ink tabular-nums">{total}</b>
          <span className="text-ink-faint">张</span>
        </span>

        <span className="h-3 w-px bg-line/80" />

        <span className="inline-flex items-center gap-1" title={`已生成 ${success} 张`}>
          <i className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span className="tabular-nums text-ink">{success}</span>
        </span>
        <span
          className={cn('inline-flex items-center gap-1', failed > 0 && 'text-destructive')}
          title={`失败 ${failed} 张`}
        >
          <i className={cn('h-1.5 w-1.5 rounded-full', failed > 0 ? 'bg-red-500' : 'bg-line')} />
          <span className="tabular-nums">{failed}</span>
        </span>
        <span className="inline-flex items-center gap-1" title={`处理中 ${processing} 张`}>
          <i
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              running ? 'animate-pulse bg-blue-500' : 'bg-line',
            )}
          />
          <span className="tabular-nums text-ink">{processing}</span>
        </span>

        <span className="h-3 w-px bg-line/80" />

        <span className="text-ink-faint">
          已选 <b className="font-medium tabular-nums text-ink">{selected}</b>
        </span>

        {/* 0.9.0：失败的照片不该只留一个红点让人自己去找 —— 一键重试 */}
        {failed > 0 && onRetryFailed && (
          <button
            type="button"
            onClick={onRetryFailed}
            disabled={retryFailedDisabled}
            title={`重试这 ${failed} 张失败的照片`}
            className="ps-pressable -mr-1 inline-flex h-6 items-center gap-1 rounded-full border border-destructive/25 bg-destructive/8 px-2 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/14 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RotateCcw className="h-3 w-3" />
            重试失败
            <span className="tabular-nums">{failed}</span>
          </button>
        )}

        {/* 0.5.0：空闲时不再挂一根 0% 的进度条，那看着像坏了 */}
        <span
          className={cn(
            'grid items-center overflow-hidden transition-[grid-template-columns,opacity] duration-[320ms] ease-[var(--ease-out)]',
            active ? 'grid-cols-[auto_auto] gap-2 opacity-100' : 'grid-cols-[0px_0px] opacity-0',
          )}
        >
          <span
            className="block h-[3px] w-24 overflow-hidden rounded-full bg-ink/10"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="批量生成进度"
          >
            {/* 0.8.8：宽度过渡改成 scaleX —— transition-[width] 每帧都触发布局，
                底部这条 3px 的进度一动，整条状态栏都要重排。 */}
            <span
              className={cn(
                'block h-full w-full origin-left rounded-full bg-ink/70 transition-transform duration-500 ease-[var(--ease-out)]',
                running && 'ps-pulse-soft',
              )}
              style={{ transform: `scaleX(${clamp(percent, 0, 100) / 100})` }}
            />
          </span>
          <span className="w-7 text-right tabular-nums text-ink-faint" aria-live="polite">
            {percent}%
          </span>
        </span>

        {!active && (
          <span className="text-ink-faint">{pending ? '读取中…' : total > 0 ? '全部就绪' : '还没有照片'}</span>
        )}
      </div>
    </div>
  );
}
