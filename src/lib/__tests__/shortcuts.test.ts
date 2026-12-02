// @vitest-environment jsdom
// src/lib/__tests__/shortcuts.test.ts
// 回归：Ctrl+K / Ctrl+N / Ctrl+, 不能在输入框里触发。
// 以前只有 `?` 做了输入框守卫，在项目重命名、设置输入框里按 Ctrl+, 会直接跳去设置页。
import { describe, expect, it } from 'vitest';

import { isTextEntryTarget, resolveGlobalShortcut } from '@/lib/shortcuts';

const key = (
  k: string,
  target: EventTarget | null,
  mods: { ctrl?: boolean; meta?: boolean; alt?: boolean } = {},
): ReturnType<typeof resolveGlobalShortcut> =>
  resolveGlobalShortcut({
    key: k,
    ctrlKey: mods.ctrl ?? false,
    metaKey: mods.meta ?? false,
    altKey: mods.alt ?? false,
    target,
  });

const input = (): HTMLInputElement => document.createElement('input');
const textarea = (): HTMLTextAreaElement => document.createElement('textarea');
const select = (): HTMLSelectElement => document.createElement('select');
const div = (): HTMLDivElement => document.createElement('div');

describe('isTextEntryTarget', () => {
  it('识别输入类控件与可编辑区', () => {
    expect(isTextEntryTarget(input())).toBe(true);
    expect(isTextEntryTarget(textarea())).toBe(true);
    expect(isTextEntryTarget(select())).toBe(true);

    const editable = div();
    editable.setAttribute('contenteditable', 'true');
    expect(isTextEntryTarget(editable)).toBe(true);

    const inner = document.createElement('span');
    editable.appendChild(inner);
    expect(isTextEntryTarget(inner)).toBe(true);
  });

  it('普通元素与 null 不算', () => {
    expect(isTextEntryTarget(div())).toBe(false);
    expect(isTextEntryTarget(null)).toBe(false);
    expect(isTextEntryTarget(document.body)).toBe(false);
  });
});

describe('resolveGlobalShortcut', () => {
  it('正常位置：四个快捷键都生效', () => {
    expect(key('?', document.body)).toBe('help');
    expect(key('k', document.body, { ctrl: true })).toBe('palette');
    expect(key('K', document.body, { meta: true })).toBe('palette');
    expect(key('n', document.body, { ctrl: true })).toBe('new-project');
    expect(key(',', document.body, { ctrl: true })).toBe('settings');
  });

  it('输入框里 Ctrl+K / Ctrl+N / Ctrl+, 一律不触发', () => {
    for (const target of [input(), textarea(), select()]) {
      expect(key('k', target, { ctrl: true })).toBeNull();
      expect(key('n', target, { ctrl: true })).toBeNull();
      expect(key(',', target, { ctrl: true })).toBeNull();
    }
  });

  it('contenteditable 里同样不触发', () => {
    const editable = div();
    editable.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    editable.appendChild(inner);

    expect(key('k', inner, { ctrl: true })).toBeNull();
    expect(key('n', inner, { ctrl: true })).toBeNull();
    expect(key(',', inner, { ctrl: true })).toBeNull();
  });

  it('输入框里打 `?` 就是打问号，不弹快捷键清单', () => {
    expect(key('?', input())).toBeNull();
    expect(key('?', textarea())).toBeNull();
  });

  it('不带修饰键的普通字母不抢', () => {
    expect(key('k', document.body)).toBeNull();
    expect(key('n', document.body)).toBeNull();
    expect(key('a', document.body, { ctrl: true })).toBeNull();
  });

  it('Alt 组合与 ? 不再冲突', () => {
    expect(key('?', document.body, { alt: true })).toBeNull();
    expect(key('?', document.body, { ctrl: true })).toBeNull();
  });
});
