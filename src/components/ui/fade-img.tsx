// src/components/ui/fade-img.tsx
// 0.5.1：图片解码完成后再淡入，避免照片墙在切换/滚动时一片闪白。
// 缓存命中的图可能在挂载前就已解码，所以挂载后补一次 complete 检查。
//
// 0.8.8：新增 width / height（或只给 aspect）。
// 以前 <img> 不带任何尺寸信息，浏览器加载前不知道它多高，瀑布流里每张图
// 一来就把整列往下顶一次 —— 20 张照片就是 20 次重排（用户说的「一闪一闪」）。
// 现在把照片真实的宽高比写进 aspect-ratio，位置在图片到达前就占好了。

'use client';

import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

interface FadeImgProps {
  src: string;
  alt: string;
  className?: string;
  /** 未解码时垫在下面的占位（默认骨架微光） */
  placeholderClassName?: string;
  /** 原始像素宽（来自 Photo.width / asset.width），用来算占位比例 */
  width?: number;
  /** 原始像素高 */
  height?: number;
  /** 已知比例时可直接给（如 '4 / 3'），优先于 width/height */
  aspect?: string;
}

export function FadeImg({
  src,
  alt,
  className,
  placeholderClassName,
  width,
  height,
  aspect,
}: FadeImgProps) {
  const ref = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    const el = ref.current;
    if (el?.complete && el.naturalWidth > 0) setLoaded(true);
  }, [src]);

  // 宽高都没给就不写 style，保持老行为（容器自己用 aspect-* 撑住）
  const ratio =
    aspect ?? (width && height && width > 0 && height > 0 ? `${width} / ${height}` : undefined);

  return (
    <>
      {!loaded && (
        <span
          aria-hidden
          className={cn('ps-skeleton absolute inset-0 block', placeholderClassName)}
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={ref}
        src={src}
        alt={alt}
        draggable={false}
        loading="lazy"
        decoding="async"
        width={width}
        height={height}
        onLoad={() => setLoaded(true)}
        style={ratio ? { aspectRatio: ratio } : undefined}
        className={cn(
          'transition-opacity duration-[520ms] ease-[var(--ease-out)]',
          loaded ? 'opacity-100' : 'opacity-0',
          className,
        )}
      />
    </>
  );
}
