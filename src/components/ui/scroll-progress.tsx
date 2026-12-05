'use client';

// 页面滚动进度（0.9.4）
//
// 解决的是「我在这一页看到哪儿了、还有多长」—— 评分、更新日志、照片库
// 都会长到两屏以上，光靠滚动条（而且照片库里的滚动条是自绘的细条）看不出比例。
// 做法克制：顶栏上沿一条 2px 铜线，随滚动按比例长出；手一停就淡出，
// 不常驻 —— 常驻的进度条会变成一条和内容无关的装饰线。
//
// 两个细节值得记下来：
//   1. 用 capture 监听：照片库的滚动发生在内层容器里而不是 window 上，
//      只看 window 的话那一页永远没有进度条。
//   2. 侧栏、横向 chip 行、文本域也在滚，但它们不是「页面」。所以设了阈值：
//      纵向可滚距离不到 160px、或宽度不到 480px 的容器一律忽略。

import { useEffect, useRef } from 'react';

const MIN_SCROLLABLE = 160;
const MIN_WIDTH = 480;
/** 手停多久之后淡出（ms） */
const IDLE_HIDE = 900;

export function ScrollProgress(): React.JSX.Element {
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const bar = barRef.current;
    if (!bar) return;

    // 关掉动效时不能有「过渡」—— 只改透明度与位移，不做补间
    const reduce = (): boolean => {
      const scale = getComputedStyle(document.documentElement).getPropertyValue('--motion-scale').trim();
      return scale === '0';
    };

    let queued = false;
    let hideTimer = 0;

    const apply = (): void => {
      queued = false;
      const doc = document.scrollingElement ?? document.documentElement;
      const max = Math.max(1, doc.scrollHeight - window.innerHeight);
      const ratio = doc.scrollHeight - window.innerHeight < 120 ? 0 : window.scrollY / max;
      const clamped = Math.min(1, Math.max(0, ratio));
      // 刚好在顶部或刚好到底：这条线没有信息量，藏起来
      const meaningful = clamped > 0.002 && clamped < 0.998;
      bar.style.transform = `scaleX(${meaningful ? clamped : 0})`;
      bar.style.opacity = meaningful ? '1' : '0';
    };

    const reveal = (): void => {
      if (reduce()) {
        bar.style.transition = 'none';
      } else {
        bar.style.transition = 'opacity 200ms ease-out';
      }
      bar.dataset.visible = 'true';
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        bar.dataset.visible = 'false';
        bar.style.opacity = '0';
      }, IDLE_HIDE);
    };

    const onWindowScroll = (): void => {
      if (queued) return;
      queued = true;
      window.requestAnimationFrame(() => {
        apply();
        reveal();
      });
    };

    const onAnyScroll = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      // window / document 的滚动走上面那条
      if (!target || target === (document.documentElement as unknown as HTMLElement)) return;
      if (typeof target.scrollHeight !== 'number') return;
      if (target.scrollHeight - target.clientHeight < MIN_SCROLLABLE) return;
      if (target.clientWidth < MIN_WIDTH) return;
      onWindowScroll();
    };

    bar.dataset.visible = 'false';
    apply();
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    window.addEventListener('scroll', onAnyScroll, { capture: true, passive: true });
    window.addEventListener('resize', onWindowScroll, { passive: true });
    return () => {
      window.clearTimeout(hideTimer);
      window.removeEventListener('scroll', onWindowScroll);
      window.removeEventListener('scroll', onAnyScroll, true);
      window.removeEventListener('resize', onWindowScroll);
    };
  }, []);

  return (
    <div
      ref={barRef}
      aria-hidden
      className="ps-scroll-progress"
      style={{ opacity: 0, transform: 'scaleX(0)' }}
    />
  );
}
