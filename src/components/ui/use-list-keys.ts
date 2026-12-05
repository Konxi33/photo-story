'use client';

// 列表的键盘操作（0.9.4）
//
// 为什么要有这个：照片库、评分、项目列表都是「一眼扫，再点那张想看的」。
// 手离开键盘去够鼠标，再回到键盘改一个参数 —— 一天里要发生几百次。
// 所以给列表补上最省力的三个键：
//   j / k    往下 / 往上挪一格（不用离开键盘就能扫完整个列表）
//   Enter    打开当前这一格
//   Esc      先退掉「选中」，再按一次才是退页面（逐层关，不会一下子退太远）
//
// 三条守卫，防止和别处的键位打架：
//   1. 正在输入框 / 文本域 / 下拉 / 可编辑区里打字时，一个键都不抢 ——
//      j、k 是正经字母，用户可能就是要在备注里写 "jk"。
//   2. 有弹层开着（radix 的 dialog / menu、命令面板）时不接管：那层自己有键位，
//      抢过来会让 Esc 变成「同时关两层」。
//   3. 照片库的大图预览（role="dialog"）开着时也不接管，预览层里 j/k 是上一张 / 下一张。

import { useCallback, useEffect, useRef, useState } from 'react';

/** 选中的东西是否刚从别处切过来（用来决定要不要「滚到可见」） */
export interface ListKeysOptions {
  /** 列表长度；变了之后旧的高亮下标会被夹回合法范围 */
  count: number;
  /** 打开第 index 项。必须自己用 useCallback 稳定住，否则每次渲染都会重挂键盘监听 */
  onOpen: (index: number) => void;
  /** 关掉时完全不接管键盘（例如弹窗开着、加载中）。默认 true */
  enabled?: boolean;
}

export interface ListKeys {
  /** 当前高亮的下标，-1 表示没有选中 */
  activeIndex: number;
  /** 手动设 / 清选中（-1 清空），比如鼠标点过某一格之后同步过来 */
  setActiveIndex: (index: number) => void;
  /**
   * 挂到每一格上：返回 data 属性与 class。
   * 高亮用的是 `data-list-active`，样式写在两边共用的全局类里，
   * 这样不用给每个页面再抄一遍 border / ring 的组合。
   */
  itemProps: (index: number) => {
    'data-list-active': boolean;
    className: string;
  };
  /** 空列表时给屏幕阅读器播报（也顺便让页面上有个可观察的状态） */
  liveText: string;
}

/** 正在打字的地方：一个键都不抢 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  if (el.closest('[contenteditable="true"]')) return true;
  // radix 的 Select 触发器等用 role=combobox 的地方也算「正在操作控件」
  if (el.closest('[role="combobox"]')) return true;
  return false;
}

/** 有没有弹层开着（对话框、命令面板、大图预览、右键菜单） */
function layerOpen(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [data-ps-layer="open"]',
    ),
  );
}

export function useListKeys({ count, onOpen, enabled = true }: ListKeysOptions): ListKeys {
  const [activeIndex, setActive] = useState(-1);
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const countRef = useRef(count);
  countRef.current = count;

  // 列表变短（换筛选、删照片）时把高亮夹回合法范围，避免停在已经不存在的一格上
  useEffect(() => {
    setActive((prev) => {
      if (prev < 0) return prev;
      if (count === 0) return -1;
      return prev >= count ? count - 1 : prev;
    });
  }, [count]);

  const setActiveIndex = useCallback((index: number) => {
    setActive(index < 0 ? -1 : index);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      const total = countRef.current;
      if (total === 0) return;
      if (layerOpen()) return;

      const key = event.key;
      const isJ = key === 'j' || key === 'J';
      const isK = key === 'k' || key === 'K';

      if (isJ || isK) {
        event.preventDefault();
        setActive((prev) => {
          // 第一次按 j 直接落到第一格，而不是从 -1 跳到 0 再等第二次
          if (prev < 0) return isJ ? 0 : total - 1;
          const next = isJ ? prev + 1 : prev - 1;
          // 到头就停住，不绕回另一端 —— 列表有尽头，绕回会让人以为漏看了什么
          return Math.min(total - 1, Math.max(0, next));
        });
        return;
      }

      if (key === 'Enter') {
        setActive((prev) => {
          if (prev >= 0 && prev < total) {
            // 放到微任务里：避免在 setState 的更新函数里直接触发外部副作用
            queueMicrotask(() => openRef.current(prev));
            event.preventDefault();
          }
          return prev;
        });
        return;
      }

      if (key === 'Escape') {
        setActive((prev) => {
          if (prev < 0) return prev;
          event.preventDefault();
          return -1;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  // 高亮跟着滚动走：键盘连按时选中项不能跑到屏幕外，否则等于没选中
  useEffect(() => {
    if (activeIndex < 0) return;
    const el = document.querySelector<HTMLElement>(`[data-list-active="true"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeIndex]);

  const itemProps = useCallback((index: number) => {
    return {
      'data-list-active': index === activeIndex,
      className: index === activeIndex ? 'ps-list-active' : '',
    };
  }, [activeIndex]);

  return {
    activeIndex,
    setActiveIndex,
    itemProps,
    liveText: activeIndex >= 0 ? `已选中第 ${activeIndex + 1} 项，共 ${count} 项` : '',
  };
}

/**
 * `/` 聚焦当前页的搜索框。
 *
 * 为什么不让各页面自己写：全站有七八个搜索框，键位必须是同一个约定；
 * 而且 `Cmd/Ctrl+F` 在 Electron 里会开出浏览器自带的查找条（那玩意儿在桌面软件里
 * 就是一个突兀的浮层），所以用 `/` —— 和 Gmail、GitHub、Notion 一样。
 *
 * 没找到搜索框时什么都不做，不抢键。
 */
export function useSearchFocus(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (layerOpen()) return;
      const input = document.querySelector<HTMLInputElement>('[data-ps-search]');
      if (!input) return;
      event.preventDefault();
      input.focus();
      // 进到框里就把已有内容全选，直接打字就是新的一轮搜索
      input.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
