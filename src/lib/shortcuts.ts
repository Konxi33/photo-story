// src/lib/shortcuts.ts
// 全局快捷键的判定（外壳里的 Ctrl+N / Ctrl+K / Ctrl+, / ?）。
//
// 单独拆出来是因为「在输入框里不该触发」这条规则以前只盖住了 `?`：
// 用户在项目重命名框里按 Ctrl+K 会弹出命令面板、按 Ctrl+, 会直接跳去设置页，
// 输入到一半的页面就没了。判定集中在这里，测试也能直接覆盖。

export type GlobalShortcut = 'help' | 'palette' | 'new-project' | 'settings';

interface ShortcutTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

interface ShortcutEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/** 事件目标是否是「正在被用户输入」的地方 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as ShortcutTarget | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable === true) return true;
  try {
    return Boolean(el.closest?.('[contenteditable="true"]'));
  } catch {
    return false;
  }
}

/**
 * 把键盘事件翻成动作；不该处理时返回 null。
 * 输入框里：只管住 `?` 由调用方决定（这里统一返回 null，避免在输入框里弹出清单）。
 */
export function resolveGlobalShortcut(event: ShortcutEvent): GlobalShortcut | null {
  const editing = isTextEntryTarget(event.target);

  if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    return editing ? null : 'help';
  }

  if (editing) return null;

  if (!event.ctrlKey && !event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'k') return 'palette';
  if (key === 'n') return 'new-project';
  if (key === ',') return 'settings';
  return null;
}
