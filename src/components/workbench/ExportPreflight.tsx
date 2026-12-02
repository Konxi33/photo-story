// src/components/workbench/ExportPreflight.tsx
// 0.9.0：导出前预检 —— 导出按钮上方那一条。
//
// 设计上刻意「常驻一行、点开才展开」：不展开时它只占一行高度，告诉你有几件事、
// 要不要紧；展开后才逐条给「去处理 / 忽略」。有 bad 级问题也不拦着导出 ——
// 用户可能是故意先导一版看效果，拦下来只会让人绕路。
'use client';

import { ChevronDown } from 'lucide-react';

import { summarizePreflight, type PreflightItem } from '@/lib/export/preflight';
import { cn } from '@/lib/utils';

interface ExportPreflightProps {
  items: PreflightItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 「去处理」：关掉对话框并跳到对应页面 */
  onFix: (item: PreflightItem) => void;
  /** 「忽略」：这次导出不再提这一项 */
  onIgnore: (item: PreflightItem) => void;
  /** 导出中不允许跳走 */
  disabled?: boolean;
}

const LEVEL_DOT: Record<PreflightItem['level'], string> = {
  bad: 'bg-destructive',
  warn: 'bg-amber-500',
  info: 'bg-ink-faint/60',
};

const LEVEL_TEXT: Record<PreflightItem['level'], string> = {
  bad: 'text-destructive',
  warn: 'text-ink',
  info: 'text-ink-soft',
};

export function ExportPreflight({
  items,
  open,
  onOpenChange,
  onFix,
  onIgnore,
  disabled,
}: ExportPreflightProps) {
  const summary = summarizePreflight(items);
  const tone =
    summary.tone === 'bad'
      ? 'border-destructive/30 bg-destructive/[0.06]'
      : summary.tone === 'warn'
        ? 'border-amber-500/30 bg-amber-500/[0.06]'
        : 'border-line/60 bg-surface-2/40';

  return (
    <div className={cn('rounded-xl border px-3 py-2', tone)}>
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left"
        disabled={items.length === 0}
      >
        <span
          className={cn(
            'h-1.5 w-1.5 shrink-0 rounded-full',
            summary.tone === 'bad'
              ? 'bg-destructive'
              : summary.tone === 'warn'
                ? 'bg-amber-500'
                : 'bg-emerald-500/70',
          )}
        />
        <span className="text-[12px] text-ink-faint">预检</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">
          {summary.tone === 'ok' ? summary.text : `${items.length} 项 · ${summary.text}`}
        </span>
        {items.length > 0 ? (
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-150',
              open && 'rotate-180',
            )}
          />
        ) : null}
      </button>

      {/* 不在这里单独滚：整个底部区域只有一条滚动条，多一层就容易「搞不清在滚哪」 */}
      {open && items.length > 0 ? (
        <ul className="ps-fade-in mt-2 grid gap-1.5 border-t border-line/40 pt-2">
          {items.map((item) => (
            <li key={item.id} className="grid gap-1">
              <div className="flex items-start gap-1.5">
                <span className={cn('mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full', LEVEL_DOT[item.level])} />
                <span className={cn('min-w-0 flex-1 text-[12.5px]', LEVEL_TEXT[item.level])}>
                  {item.label}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onFix(item)}
                    className="rounded-full border border-line/70 px-2 py-[1px] text-[11.5px] text-ink-soft transition-colors hover:border-ink/25 hover:text-ink disabled:opacity-40"
                  >
                    {item.fixLabel}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onIgnore(item)}
                    className="rounded-full px-1.5 py-[1px] text-[11.5px] text-ink-faint transition-colors hover:text-ink disabled:opacity-40"
                  >
                    忽略
                  </button>
                </div>
              </div>
              <p className="pl-3 text-[11px] leading-relaxed text-ink-faint">{item.hint}</p>
            </li>
          ))}
        </ul>
      ) : null}

      {/* 「可以先导，但…」那句放在导出按钮旁边，这里不再重复一遍 */}
    </div>
  );
}
