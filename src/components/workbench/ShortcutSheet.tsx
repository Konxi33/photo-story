// src/components/workbench/ShortcutSheet.tsx
// 0.9.0：工作台键盘流说明书。顶栏那个键盘图标的弹窗——原来这套键位
// 只写在代码里，用户永远不知道 J/K 能翻片，等于没做。

'use client';

import { Keyboard } from 'lucide-react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { WORKBENCH_SHORTCUT_HINTS } from '@/lib/workbench/keyboard';

interface ShortcutSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutSheet({ open, onOpenChange }: ShortcutSheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-0 p-0">
        <DialogHeader className="gap-1 border-b border-line/60 px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Keyboard className="h-4 w-4 text-ink-mid" strokeWidth={1.7} />
            工作台快捷键
          </DialogTitle>
          <DialogDescription className="text-[12px] text-ink-faint">
            光标停在照片上时直接按，不用先点选。在输入框里打字不会触发。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[58vh] overflow-y-auto px-5 py-3">
          <dl className="divide-y divide-line/50">
            {WORKBENCH_SHORTCUT_HINTS.map((hint) => (
              <div
                key={hint.keys.join('+')}
                className="flex items-center justify-between gap-4 py-2"
              >
                <dt className="text-[12.5px] text-ink-mid">{hint.label}</dt>
                <dd className="flex shrink-0 items-center gap-1">
                  {hint.keys.map((key) => (
                    <kbd
                      key={key}
                      className="rounded-[5px] border border-line/80 bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-ink"
                    >
                      {key}
                    </kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <DialogFooter className="border-t border-line/60 px-5 py-3 text-[11.5px] text-ink-faint">
          全局快捷键（帮助、命令面板、新建项目）在任何页面都可用。
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
