'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * 0.9.2：侧栏自绘滚动条。
 *
 * 为什么不用原生滚动条：`scrollbar-color` 在 Chromium 里是「不可补间」的属性，
 * 写 `transition: scrollbar-color 200ms` 根本不会动 —— 鼠标一进侧栏，那条灰线
 * 就是硬生生冒出来、鼠标一出去又是硬生生消失。用户说的「小滑条太生硬」就是它。
 *
 * 自绘之后能做三件原生做不到的事：
 *   · 出现/消失有缓动（透明度 + 宽度一起补间，不是二值切换）；
 *   · 滚动时有「跟随感」，滚完 900ms 才淡出，手指离开不会立刻消失；
 *   · 可拖拽（原生 6px 的细条几乎抓不住，这也是「生硬」的一部分）。
 *
 * 位置全部用 transform 写，只读一次布局，不触发重排；滚动期间不 setState，
 * 避免每帧重新渲染整个侧栏。
 */
export function RailScrollbar({ targetRef }: { targetRef: React.RefObject<HTMLDivElement | null> }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef(0);
  const hovering = useRef(false);
  const dragging = useRef(false);

  const show = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    track.dataset.visible = 'true';
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = 0;
      const track = trackRef.current;
      if (!track || hovering.current || dragging.current) return;
      // 0.9.2：设置里选了「一直显示」就别藏 —— 有人靠这条判断侧栏还能不能滚
      if (document.documentElement.dataset.railScrollbar === 'always') {
        track.dataset.visible = 'true';
        return;
      }
      track.dataset.visible = 'false';
    }, 900);
  }, []);

  const measure = useCallback(() => {
    const el = targetRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!el || !track || !thumb) return;

    const viewH = el.clientHeight;
    const contentH = el.scrollHeight;
    // 不需要滚动就整条藏起来（不留一条「死」的滑轨）
    if (contentH <= viewH + 1) {
      track.dataset.scrollable = 'false';
      track.dataset.visible = 'false';
      return;
    }
    track.dataset.scrollable = 'true';
    if (document.documentElement.dataset.railScrollbar === 'always') track.dataset.visible = 'true';

    const thumbH = Math.max(30, Math.round((viewH / contentH) * viewH));
    const maxTop = Math.max(0, viewH - thumbH);
    const maxScroll = contentH - viewH;
    const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0;

    thumb.style.height = `${thumbH}px`;
    thumb.style.transform = `translateY(${ratio * maxTop}px)`;
  }, [targetRef]);

  useEffect(() => {
    const el = targetRef.current;
    const track = trackRef.current;
    if (!el || !track) return;

    measure();
    // 首屏数据是异步来的（最近项目、用量），内容会长高，高度要重算
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);

    // 「一直显示」：能滚就亮着，不滚就藏（不留一条死的滑轨）
    if (document.documentElement.dataset.railScrollbar === 'always') {
      track.dataset.visible = track.dataset.scrollable === 'true' ? 'true' : 'false';
    }

    const onScroll = (): void => {
      measure();
      show();
      scheduleHide();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);

    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
      ro.disconnect();
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, [targetRef, measure, show, scheduleHide]);

  /** 拖拽滑块：细条几乎抓不住，给一条能拖的路 */
  const onThumbDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = targetRef.current;
    if (!el) return;
    event.preventDefault();
    dragging.current = true;
    show();
    const startY = event.clientY;
    const startScroll = el.scrollTop;
    const viewH = el.clientHeight;
    const maxScroll = el.scrollHeight - viewH;
    const thumbH = Math.max(30, Math.round((viewH / el.scrollHeight) * viewH));
    const maxTop = Math.max(1, viewH - thumbH);
    event.currentTarget.setPointerCapture(event.pointerId);

    const move = (ev: PointerEvent): void => {
      const delta = ev.clientY - startY;
      el.scrollTop = startScroll + (delta / maxTop) * maxScroll;
    };
    const up = (): void => {
      dragging.current = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      scheduleHide();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      ref={trackRef}
      className="ps-railbar"
      data-visible="false"
      data-scrollable="false"
      aria-hidden
      onMouseEnter={() => {
        hovering.current = true;
        const track = trackRef.current;
        if (track?.dataset.scrollable === 'true') show();
      }}
      onMouseLeave={() => {
        hovering.current = false;
        scheduleHide();
      }}
    >
      <div ref={thumbRef} className="ps-railbar-thumb" onPointerDown={onThumbDown} />
    </div>
  );
}
