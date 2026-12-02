// src/components/workbench/ExportPresetBar.tsx
// 0.9.0：导出方案 —— 对话框顶部一行。
//
// 以前「方案」是一个藏在左栏的下拉框，只有 Word 时出现，存的名字还自动生成，
// 换台机器/换个项目就不知道自己是哪套。现在它是导出面板的第一段：
// 三条内置方案（画册 / 参赛投稿 / 快速查看）+ 自己存的方案，一眼可选、可改名、可置顶。
'use client';

import { useEffect, useState } from 'react';
import { Bookmark, Check, Pencil, Pin, Plus, Trash2, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { ExportPreset } from '@/lib/export/presets';

interface ExportPresetBarProps {
  presets: ExportPreset[];
  presetId: string;
  onPick: (id: string) => void;
  onSave: (name: string) => Promise<void> | void;
  onRename: (id: string, name: string) => Promise<boolean> | boolean;
  onRemove: (id: string) => Promise<void> | void;
  onTogglePin: (id: string) => Promise<void> | void;
  /** 没勾照片 / 正在导出时禁用改名删除这类动作 */
  disabled?: boolean;
}

type EditMode = { kind: 'save' } | { kind: 'rename'; id: string } | null;

export function ExportPresetBar({
  presets,
  presetId,
  onPick,
  onSave,
  onRename,
  onRemove,
  onTogglePin,
  disabled,
}: ExportPresetBarProps) {
  const [edit, setEdit] = useState<EditMode>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const selected = presets.find((row) => row.id === presetId);
  const canEditSelected = Boolean(selected && !selected.builtin) && !disabled;

  // 换了一条方案（或对话框重开）就把正在编辑的名字收掉，避免把名字改到别的方案上
  useEffect(() => {
    setEdit(null);
    setDraft('');
  }, [presetId]);

  const startSave = (): void => {
    setEdit({ kind: 'save' });
    setDraft(selected && !selected.builtin ? selected.name + ' 副本' : '我的方案');
  };

  const startRename = (): void => {
    if (!canEditSelected || !selected) return;
    setEdit({ kind: 'rename', id: selected.id });
    setDraft(selected.name);
  };

  const commit = async (): Promise<void> => {
    const name = draft.trim();
    if (busy) return;
    if (!name) return;
    setBusy(true);
    try {
      if (edit?.kind === 'rename') {
        const ok = await onRename(edit.id, name);
        if (ok !== false) setEdit(null);
      } else if (edit?.kind === 'save') {
        await onSave(name);
        setEdit(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-line/60 bg-surface-2/50 px-3 py-2">
      <div className="flex items-start gap-2">
        <Bookmark className="mt-[3px] h-3.5 w-3.5 shrink-0 text-ink-faint" />
        <span className="mt-[2px] shrink-0 text-[12px] text-ink-faint">方案</span>

        <div className="flex min-w-0 flex-1 flex-wrap gap-1">
          {presets.map((preset) => {
            const active = preset.id === presetId;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onPick(preset.id)}
                title={preset.builtin ? '内置方案' : `保存于 ${new Date(preset.savedAt).toLocaleDateString()}`}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-[3px] text-[12px] transition-colors duration-150',
                  active
                    ? 'border-ink/30 bg-surface text-ink'
                    : 'border-line/70 text-ink-soft hover:border-ink/25 hover:text-ink',
                )}
              >
                {preset.pinned && !preset.builtin ? (
                  <Pin className="h-2.5 w-2.5 text-ink-faint" />
                ) : null}
                {preset.name}
                {preset.builtin ? (
                  <span className="text-[10px] text-ink-faint/80">内置</span>
                ) : null}
              </button>
            );
          })}
          {!edit ? (
            <button
              type="button"
              onClick={startSave}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-line px-2.5 py-[3px] text-[12px] text-ink-faint transition-colors duration-150 hover:border-ink/25 hover:text-ink"
            >
              <Plus className="h-3 w-3" />
              存为方案
            </button>
          ) : null}
        </div>
      </div>

      {canEditSelected && !edit ? (
        <div className="mt-1.5 flex items-center gap-1 pl-5">
          <span className="mr-auto truncate text-[11.5px] text-ink-faint">
            {selected?.builtin ? '' : `当前：${selected?.name}`}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-[11.5px] text-ink-faint"
            onClick={startRename}
          >
            <Pencil className="h-3 w-3" />
            重命名
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-[11.5px] text-ink-faint"
            onClick={() => void onTogglePin(selected!.id)}
          >
            <Pin className="h-3 w-3" />
            {selected?.pinned ? '取消置顶' : '置顶'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-[11.5px] text-ink-faint hover:text-destructive"
            onClick={() => void onRemove(selected!.id)}
          >
            <Trash2 className="h-3 w-3" />
            删除
          </Button>
        </div>
      ) : null}

      {edit ? (
        <div className="mt-1.5 flex items-center gap-1.5 pl-5">
          <Input
            autoFocus
            value={draft}
            maxLength={24}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void commit();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setEdit(null);
              }
            }}
            placeholder="方案名称，如「A5 双栏 · 参赛」"
            className="h-7 flex-1 text-[12.5px]"
          />
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 px-2 text-[12px]"
            onClick={() => void commit()}
            disabled={busy}
          >
            <Check className="h-3 w-3" />
            {edit.kind === 'rename' ? '改名' : '保存'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-1.5 text-[12px] text-ink-faint"
            onClick={() => setEdit(null)}
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      ) : (
        <p className="mt-1 pl-5 text-[11px] leading-relaxed text-ink-faint">
          {selected?.builtin
            ? '内置方案只覆盖排版；封面照片、卷首语、排版台的位置不会被冲掉。'
            : '套用方案不会动「导出哪些照片」和输出位置，只换排版。'}
        </p>
      )}
    </div>
  );
}
