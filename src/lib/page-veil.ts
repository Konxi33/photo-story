// src/lib/page-veil.ts
/**
 * 进入项目时的那一下「过门」（0.8.1 起，0.8.5 重做第二版）。
 *
 * 为什么需要它：项目工作台（/projects/[id]）不走 AppShell，它有自己的顶栏和
 * 三栏布局，0.8.0 给普通页面做的 3D 转场根本没机会作用到它身上 —— 从项目列表
 * 点一张卡，是一帧之内直接换成工作台，看起来像「没做动效」。
 *
 * 0.8.5 为什么又重做：第一版把帷幕做成了一张「扉页」——纸白底、居中一行
 * 「正在打开 / 项目名」、一道铜线。它本身挺好看，但它是一个**独立的画面**：
 * 眼睛读到的是「白屏 + 一行字」停半秒，然后「啪」地换成工作台。用户连说了两次
 * 「还是一闪屏就到下一个界面」——病根就在这：过场不该是一张新页面，而应该
 * 是同一段镜头运动。
 *
 * 所以现在改成：
 *   · 帷幕上没有字、没有标题，只是一层极薄的纸色（几乎不改变画面亮度的柔和渐变）；
 *   · 它只负责藏住「路由切换那一帧」，停留很短（MIN_DWELL_MS）；
 *   · 真正读到的动效是揭幕时**工作台自己**从 1.03 收到 1（见 globals.css 的
 *     ps-workbench-settle，由 veilOut 的 onReveal 回调在揭幕同一刻触发）——
 *     一层薄雾散开的同时镜头推进落定，视觉上是连续的一段，而不是两屏。
 *
 * 只做 opacity + transform，且完全不碰 filter —— 0.8.0 已经吃过一次
 * 「每帧全页高斯模糊」的亏（那张页面在软件合成下 20ms/帧）。
 *
 * 尊重设置里的「动效 · 页面转场」：关掉或系统要求减少动态时，这里直接不动
 * （调用方仍然会在首帧后走 onReveal，页面照常出现，只是没有动画）。
 */

import { motionEnabled } from '@/lib/motion-prefs';

const VEIL_ID = 'ps-page-veil';

/** 帷幕从盖上来算起，至少要露这么久。太长就成了「白屏停一下」，太短就是「闪」。 */
const MIN_DWELL_MS = 150;
/** 兜底：万一目标页一直没揭幕（报错、导航被取消），也必须自己退场。 */
const SAFETY_MS = 2000;
/** 盖满用的时间。导航通常在 30–80ms 内提交，这段时间里要已经盖住。 */
const COVER_MS = 80;

let shownAt = 0;
let safetyTimer: number | null = null;
let revealFired = false;

function veilEnabled(): boolean {
  if (typeof document === 'undefined') return false;
  return motionEnabled('page');
}

function ensureVeil(): { el: HTMLElement | null; created: boolean } {
  if (typeof document === 'undefined') return { el: null, created: false };
  const existing = document.getElementById(VEIL_ID);
  if (existing) return { el: existing, created: false };

  const veil = document.createElement('div');
  veil.id = VEIL_ID;
  veil.setAttribute('aria-hidden', 'true');
  veil.dataset.state = 'in';
  veil.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:80',
    'pointer-events:none',
    // 半透的一层雾：纸色、中心略亮、四角压一点点墨。
    // 关键是**别做不透明**：路由本身要 100–500ms 才提交（dev 编译、IndexedDB 读取），
    // 这段时间屏幕上还是项目列表；如果雾是不透明的，那 500ms 就是一块白屏 ——
    // 用户说的「一闪屏」有一半是这么来的。留 30% 的透光，旧页面还看得见轮廓，
    // 读起来是「蒙上一层雾往后走」，不是「换了一屏空白」。
    // 0.8.5：雾要盖得住。第一版是纯纸白（像白屏），第二版太透（能看见底下的骨架屏在加载，
    // 眼睛读到的还是一闪）——这里取中间：中心 94% 纸色、外圈 90% 纸色混一点墨，
    // 底下的内容变化看不出来，但仍有纸的层次与厚度，不像一块死白。
    'background:radial-gradient(120% 100% at 50% 42%, color-mix(in srgb, var(--color-paper) 94%, transparent) 30%, color-mix(in srgb, var(--color-paper) 90%, var(--color-ink) 8%) 100%)',
    'opacity:0',
    'will-change:opacity,transform',
  ].join(';');

  document.body.appendChild(veil);
  return { el: veil, created: true };
}

/**
 * 盖上来。可在 Link 的 onClick / pointerdown 里同步调用 —— 它只加一层 DOM、
 * 不拦默认行为，中键、Ctrl+点击、新标签都不受影响。
 *
 * `projectName` 保留在签名里（调用点很多），但 0.8.5 第二版**不往帷幕上写字**：
 * 一有字，它就变成了「另一屏」，衔接感立刻断。
 */
export function veilIn(_projectName?: string): void {
  if (!veilEnabled()) return;
  const { el: veil, created } = ensureVeil();
  if (!veil) return;

  // 已经盖着了就别再动它。列表卡片上 pointerdown 和 click 会各调一次 veilIn，
  // 中间隔 60–120ms；如果第二次又从 opacity 0 重放一遍，雾会先退回透亮再盖上 ——
  // 新页面在那几十毫秒里露出一帧，看起来就是「闪一下」。这正是要修的东西。
  if (!created) {
    shownAt = Math.min(shownAt || performance.now(), performance.now());
    if (safetyTimer !== null) window.clearTimeout(safetyTimer);
    safetyTimer = window.setTimeout(() => {
      safetyTimer = null;
      veilOut(0);
    }, SAFETY_MS);
    return;
  }

  shownAt = performance.now();
  revealFired = false;

  veil.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: COVER_MS,
    easing: 'cubic-bezier(0.33, 1, 0.68, 1)',
    fill: 'forwards',
  });
  // 盖住之后不用再动：动得越多越像「一个页面」，而不像「一次过渡」。
  // 只留一个几乎看不出来的 1→1.01，让这层雾不是完全静止的死白。
  veil.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.01)' }], {
    duration: 900,
    delay: COVER_MS,
    easing: 'cubic-bezier(0.33, 1, 0.68, 1)',
    fill: 'forwards',
  });

  if (safetyTimer !== null) window.clearTimeout(safetyTimer);
  safetyTimer = window.setTimeout(() => {
    safetyTimer = null;
    veilOut(0);
  }, SAFETY_MS);
}

/**
 * 抹掉帷幕。
 *
 * `onReveal` 在**淡出的同一刻**触发（不是淡完之后）—— 工作台用它启动自己的
 * 「落定」动画，让「雾散」和「镜头收正」是同一段运动，而不是先雾散、再落定。
 */
export function veilOut(delay = 0, onReveal?: () => void): void {
  if (typeof document === 'undefined') {
    onReveal?.();
    return;
  }
  const veil = document.getElementById(VEIL_ID);
  if (!veil) {
    onReveal?.();
    return;
  }
  if (safetyTimer !== null) {
    window.clearTimeout(safetyTimer);
    safetyTimer = null;
  }

  const held = performance.now() - shownAt;
  const wait = Math.max(delay, MIN_DWELL_MS - held);
  const run = () => {
    if (!revealFired) {
      revealFired = true;
      onReveal?.();
    }
    const anim = veil.animate(
      [
        { opacity: 1, transform: 'scale(1.01)' },
        { opacity: 0, transform: 'scale(1.028)' },
      ],
      {
        duration: 260,
        easing: 'cubic-bezier(0.33, 1, 0.68, 1)',
        fill: 'forwards',
      },
    );
    anim.onfinish = () => veil.remove();
    // 兜底：万一 onfinish 没来（标签页切走等），1 秒后强制清掉，别留一层挡路的雾
    window.setTimeout(() => {
      if (veil.isConnected) veil.remove();
    }, 1000);
  };
  if (wait > 0) window.setTimeout(run, wait);
  else run();
}

/** 有没有一层帷幕正盖着（工作台用它决定要不要播「落定」动画）。 */
export function veilPending(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.getElementById(VEIL_ID));
}
