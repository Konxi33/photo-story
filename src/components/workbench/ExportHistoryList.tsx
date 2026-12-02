// src/components/workbench/ExportHistoryList.tsx
// 0.9.0：导出历史 —— 对话框最底下一段「导过的」。
//
// 常做画册的人一天要导十几次，导完关掉、过两小时想「刚才那版 A5 是怎么导的」就已经想不起来了。
// 这里记最近 30 次，每次给四件事：打开文件、在文件夹里显示、复制路径、用同一套设置再导一次。
'use client';

import { ChevronDown, Copy, FileText, FolderOpen, Loader2, RotateCw, Trash2 } from 'lucide-react';

import { cn } from '@/lib/utils';
import type { ExportHistoryEntry } from '@/lib/export/history';
import { FORMAT_LABEL } from '@/lib/export/file-name';

interface ExportHistoryListProps {
  entries: ExportHistoryEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFile: (entry: ExportHistoryEntry) => void;
  onReveal: (entry: ExportHistoryEntry) => void;
  onCopyPath: (entry: ExportHistoryEntry) => void;
  /** 用这条记录里的设置再导一次（会打开导出面板并套用） */
  onReuse: (entry: ExportHistoryEntry) => void;
  onClear: () => void;
  disabled?: boolean;
}

function timeLabel(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
}

export function ExportHistoryList({
  entries,
  open,
  onOpenChange,
  onOpenFile,
  onReveal,
  onCopyPath,
  onReuse,
  onClear,
  disabled,
}: ExportHistoryListProps) {
  return (
    <div className="rounded-xl border border-line/60 bg-surface-2/30">
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          disabled={entries.length === 0}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          <FileText className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
          <span className="text-[12px] text-ink-faint">最近导出</span>
          <span className="text-[12.5px] text-ink-soft">
            {entries.length > 0 ? `（${entries.length}）` : '（还没有记录）'}
          </span>
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-faint">
            {!open && entries[0]
              ? `${timeLabel(entries[0].ts)} · ${FORMAT_LABEL[entries[0].format]} · ${entries[0].fileName}`
              : ''}
          </span>
          {entries.length > 0 ? (
            <ChevronDown
              className={cn(
                'h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-150',
                open && 'rotate-180',
              )}
            />
          ) : null}
        </button>
        {open && entries.length > 0 ? (
          <button
            type="button"
            onClick={onClear}
            disabled={disabled}
            className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[11.5px] text-ink-faint transition-colors hover:text-destructive disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" />
            清空
          </button>
        ) : null}
      </div>

      {open && entries.length > 0 ? (
        <ul className="ps-fade-in max-h-40 overflow-y-auto overscroll-contain border-t border-line/40 px-2 py-1.5">
          {entries.map((entry) => (
            <li
              key={`${entry.ts}-${entry.format}-${entry.fileName}`}
              className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-surface/70"
            >
              <span className="w-[72px] shrink-0 whitespace-nowrap font-mono text-[11px] text-ink-faint">
                {timeLabel(entry.ts)}
              </span>
              <span className="w-8 shrink-0 text-[11.5px] text-ink-faint">
                {FORMAT_LABEL[entry.format]}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] text-ink" title={entry.filePath || entry.fileName}>
                  {entry.fileName}
                </p>
                <p className="truncate text-[11px] text-ink-faint">
                  {entry.ok
                    ? `${entry.pages ? entry.pages + ' 页 · ' : ''}${entry.photoCount} 张${
                        entry.filePath ? '' : ' · 已下载到「下载」文件夹'
                      }`
                    : `失败：${entry.error ?? '未知原因'}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => onOpenFile(entry)}
                  disabled={!entry.ok || !entry.filePath || disabled}
                  title="打开文件"
                  className="rounded p-1 text-ink-faint transition-colors hover:text-ink disabled:opacity-30"
                >
                  <FileText className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onReveal(entry)}
                  disabled={!entry.filePath || disabled}
                  title="打开所在文件夹"
                  className="rounded p-1 text-ink-faint transition-colors hover:text-ink disabled:opacity-30"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onCopyPath(entry)}
                  disabled={!(entry.filePath || entry.fileName) || disabled}
                  title="复制路径"
                  className="rounded p-1 text-ink-faint transition-colors hover:text-ink disabled:opacity-30"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onReuse(entry)}
                  disabled={!entry.settings || disabled}
                  title={entry.settings ? '用同一套设置再导一次' : '这条记录没存设置'}
                  className="rounded p-1 text-ink-faint transition-colors hover:text-ink disabled:opacity-30"
                >
                  {disabled ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCw className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
