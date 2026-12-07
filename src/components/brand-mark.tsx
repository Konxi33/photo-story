// src/components/brand-mark.tsx
// 1.0.0.1：侧栏左上角那块「应用身份」以前是 lucide 的 Images 图标 + 一个铜点，
// 和安装包图标（一张暖色落日照片）完全不是同一个东西 —— 用户看到的品牌有两套。
// 这里把 build/icon-source-small.svg 的形体内联成组件，跟 exe 图标同源同色，
// 一个 <BrandMark /> 走遍侧栏、关于页、更新日志页。
//
// 为什么内联而不是 <img src="/icon.svg">：
//   1. 静态导出后 public 里的图要多一次请求，首帧会闪一个空方块；
//   2. 深色模式下要换描边与纸色，内联 SVG 能用 CSS 变量跟着主题走。
// 尺寸用 size 控制，默认 36（侧栏），16~32 会自动切到「只留一张照片」的简化形体。
import { cn } from '@/lib/utils';

interface BrandMarkProps {
  size?: number;
  className?: string;
  /** 圆角：默认按 size 的 22% 取，跟安装包图标一致 */
  radius?: number;
  title?: string;
}

export function BrandMark({ size = 36, className, radius, title }: BrandMarkProps) {
  const r = radius ?? Math.round(size * 0.22);
  const small = size <= 32;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={title ?? '照片故事'}
      className={cn('shrink-0', className)}
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id="psBrandBg" x1="0.05" y1="0" x2="0.55" y2="1">
          <stop stopColor="#4A3524" />
          <stop offset="0.55" stopColor="#2E1D13" />
          <stop offset="1" stopColor="#180E09" />
        </linearGradient>
        <linearGradient id="psBrandSky" x1="0" y1="0" x2="0.1" y2="1">
          <stop stopColor="#FFDFA8" />
          <stop offset="0.4" stopColor="#F79A4E" />
          <stop offset="1" stopColor="#BC4A31" />
        </linearGradient>
        <linearGradient id="psBrandSea" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#42606A" />
          <stop offset="1" stopColor="#14232B" />
        </linearGradient>
        <clipPath id="psBrandArt">
          <rect x="8.5" y="12.5" width="47" height={small ? 36 : 34} rx="1.4" />
        </clipPath>
      </defs>

      {/* 底板：暖炭色，跟安装包图标同一支渐变 */}
      <rect width="64" height="64" rx={Math.round((r / size) * 64)} fill="url(#psBrandBg)" />

      {/* 后面那张旧照片：只在 ≥40px 时露一道边，暗示「一叠」。
          small 档不画 —— 16px 会糊成灰块。 */}
      {!small && (
        <rect
          x="15.5"
          y="6.5"
          width="46"
          height="42"
          rx="3"
          fill="#6E563F"
          opacity="0.55"
          transform="rotate(6 38 27)"
        />
      )}

      {/* 相纸 */}
      <rect x="5" y="9" width="54" height="46" rx="3.4" fill="#FCF4E6" />

      {/* 画心：落日海面 */}
      <g clipPath="url(#psBrandArt)">
        <rect x="8.5" y="12.5" width="47" height={small ? 36 : 34} fill="url(#psBrandSky)" />
        <circle cx="39" cy={small ? 26.5 : 25.5} r={small ? 8 : 7.4} fill="#FFF2D6" />
        <rect x="8.5" y={small ? 33 : 32} width="47" height={small ? 15.5 : 14.5} fill="url(#psBrandSea)" />
        <rect x="29" y={small ? 35 : 34} width="19" height="2.8" rx="1.4" fill="#FFD79B" />
        <rect
          x="23"
          y={small ? 40 : 39}
          width="27"
          height="2.4"
          rx="1.2"
          fill="#FFB871"
          opacity="0.8"
        />
      </g>

      {/* 相纸下沿的题字线：铜色 + 米色，两笔 */}
      <rect x="12" y="48.5" width="17" height="2.8" rx="1.4" fill="#C87A43" />
      <rect x="33" y="48.5" width="18" height="2.8" rx="1.4" fill="#D9C9B4" />
    </svg>
  );
}
