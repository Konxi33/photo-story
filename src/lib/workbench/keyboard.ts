// src/lib/workbench/keyboard.ts
// 0.9.0：工作台键盘流的映射（纯逻辑）。
//
// 全局快捷键（`?` 帮助、Ctrl+K 命令面板…）在 src/lib/shortcuts.ts，这里刻意只接
// **不带修饰键**的单键，外加 Shift+A：
//  - 任何 Ctrl / Cmd / Alt 组合一律放行给全局，绝不抢 Ctrl+K / Ctrl+N / Ctrl+,；
//  - 输入框（搜索、重命名、编辑面板）里的按键一律不管，沿用 isTextEntryTarget；
//  - 弹窗/面板打开时（overlay=true）只保留 Esc 与 Ctrl+Enter（Esc 关面板靠上层处理），
//    避免在确认框里按 X 把背后的照片取消选中。

import { isTextEntryTarget } from '@/lib/shortcuts';

export type WorkbenchAction =
  | 'next-photo'
  | 'prev-photo'
  | 'open-editor'
  | 'toggle-select'
  | 'select-all'
  | 'escape'
  | 'delete-selected'
  | 'batch-generate'
  | 'help-shortcuts';

interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  /** 事件是否来自输入法组字过程（CompositionEvent / keydown 的 isComposing） */
  isComposing?: boolean;
  /** 键盘事件是否带有真实的 altGraph（AltGr 组合） */
  altGraphKey?: boolean;
  getModifierState?: (key: string) => boolean;
}

export function resolveWorkbenchShortcut(
  event: KeyEventLike,
  options: { overlayOpen?: boolean } = {},
): WorkbenchAction | null {
  if (isTextEntryTarget(event.target)) return null;

  // AltGr 在 Windows 上表现为 Ctrl+Alt，别把它当快捷键
  const altGraph =
    event.altGraphKey === true ||
    (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph'));

  const overlay = options.overlayOpen === true;
  const cmd = (event.ctrlKey || event.metaKey) && !altGraph;
  const alt = event.altKey && !altGraph;

  // Esc 永远只负责「关掉最上面那层」，交给上层
  if (event.key === 'Escape') return 'escape';

  // AltGr 打出来的字符（很多键盘布局上 AltGr 就是 Ctrl+Alt）不是命令
  if (altGraph) return null;
  if (cmd || alt) return null;
  // 输入法组字中（中文拼音还没上屏）的字母/Enter 都是给输入法的
  if (event.isComposing === true) return null;
  if (overlay) return null;

  const simple = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  switch (simple) {
    case 'j':
      return 'next-photo';
    case 'k':
      return 'prev-photo';
    case 'Enter':
    case 'ArrowRight':
      return event.shiftKey ? null : 'open-editor';
    case 'ArrowLeft':
      return event.shiftKey ? null : 'prev-photo';
    case 'ArrowDown':
      return event.shiftKey ? null : 'next-photo';
    case 'x':
      return 'toggle-select';
    case 'a':
      return event.shiftKey ? 'select-all' : null;
    case 'Delete':
    case 'Backspace':
      return 'delete-selected';
    case 'g':
      return 'batch-generate';
    case '?':
      return 'help-shortcuts';
    default:
      return null;
  }
}

export interface WorkbenchShortcutHint {
  keys: string[];
  label: string;
}

export const WORKBENCH_SHORTCUT_HINTS: ReadonlyArray<WorkbenchShortcutHint> = [
  { keys: ['J', 'K'], label: '下一张 / 上一张' },
  { keys: ['↑', '↓'], label: '同上（不需要 Shift）' },
  { keys: ['Enter'], label: '打开当前照片的编辑面板' },
  { keys: ['X'], label: '选中 / 取消当前照片' },
  { keys: ['Shift', 'A'], label: '选中当前筛出的全部照片' },
  { keys: ['G'], label: '对选中的照片批量生成' },
  { keys: ['Delete'], label: '删除选中的照片' },
  { keys: ['Esc'], label: '关闭面板 / 清除选择' },
  { keys: ['Ctrl', 'Enter'], label: '批量生成（沿用原有快捷键）' },
  { keys: ['?'], label: '打开快捷键说明' },
];

/**
 * 键盘焦点在网格里移动：+delta 张，到两端就停住（不循环 —— 循环会让用户
 * 在最后一张按 J 时突然跳回第一张，误以为丢了自己的位置）。
 * 还没有「当前照片」时：向后从第一张开始，向前从最后一张开始。
 */
export function stepIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  if (!Number.isFinite(current) || current < 0) return delta >= 0 ? 0 : length - 1;
  const next = current + delta;
  if (next < 0) return 0;
  if (next > length - 1) return length - 1;
  return next;
}

/** 选中集合切换一张：取消选中后如果集合空了，返回 null（调用方据此清掉「当前照片」） */
export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}
