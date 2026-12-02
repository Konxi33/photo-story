// src/components/page-hero.tsx
// 页面统一页首（0.9.0 收紧）。
//
// 0.7.1 给了它铜色短标尺、右侧图示槽和渐隐分隔线；
// 0.9.0 的问题是它只有一种尺寸：每个模块页都用 44px 的衬线大标题，
// 连「回收站」「更新日志」都撑满一屏，页首比内容还抢眼。现在分成两档：
//   size="display" —— 首页 / 项目页这类「入口页」，保留大标题；
//   size="compact" —— 模块页，用与正文同一套的紧凑标题，页首只是内容上方的抬头。
// 同时把眉标→标题、标题→说明的间距按档位分开，读数贴到说明行右侧。
//
// 只负责排版，不接管数据或交互。

'use client';

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

interface PageHeroProps {
  /** 顶部小字，例如 GALLERY / STUDIO */
  eyebrow?: string;
  /** 眉标左侧的序号（可选），印刷感的 01 / 02… */
  index?: string;
  title: string;
  description?: ReactNode;
  /** 标题右侧的补充读数，如「32 / 140 张」 */
  meta?: ReactNode;
  /** 右上角动作区（按钮、下拉等） */
  actions?: ReactNode;
  /** 右侧图示槽：放一个迷你网格、缩略图或统计数据 */
  aside?: ReactNode;
  /** 页首下面是否带分隔线 */
  divider?: boolean;
  /** 0.9.0：display = 入口页大标题；compact = 模块页紧凑标题（默认 compact 之外请显式传） */
  size?: 'display' | 'compact';
  className?: string;
}

export function PageHero({
  eyebrow,
  index,
  title,
  description,
  meta,
  actions,
  aside,
  divider = true,
  size = 'display',
  className,
}: PageHeroProps) {
  const compact = size === 'compact';

  return (
    // 0.8.8：页首不再挂 ps-enter。它和父层的页面转场（ps-page-shell 的
    // opacity+translate）是同一段时间里的两套动画，同一块内容被推两次 ——
    // 页首是最先被眼睛抓住的东西，重复入场最容易被读成「卡一下」。
    // 路由挂载后只保留一套动画：页面级只做 opacity（见 app-shell 的 WAAPI 转场）。
    <header className={cn('relative', className)}>
      <div
        className={cn(
          'flex flex-wrap items-end justify-between gap-x-8',
          compact ? 'gap-y-3' : 'gap-y-5',
          aside && 'lg:flex-nowrap',
        )}
      >
        <div className="min-w-0 flex-1">
          {(eyebrow || index) && (
            <p className="flex items-center gap-2.5">
              {/* 0.7.2：序号从小字改成一枚铜色方章 —— 印刷书里章节号的常见处理，
                  也让每页开头有个明确的小锚点 */}
              {index ? (
                <span className="ps-num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] bg-copper/12 px-1 text-[10px] font-semibold tracking-[0.08em] text-copper">
                  {index}
                </span>
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    'rounded-full bg-gradient-to-r from-copper to-copper/25',
                    compact ? 'h-[2px] w-5' : 'h-[3px] w-6',
                  )}
                />
              )}
              {eyebrow && (
                <span
                  className={cn(
                    'font-medium tracking-[0.2em] text-ink-faint uppercase',
                    compact ? 'text-[10px]' : 'text-[10.5px]',
                  )}
                >
                  {eyebrow}
                </span>
              )}
            </p>
          )}

          {/* 0.9.0：compact 档不再用 44px 衬线大标题 —— 模块页的页首是「抬头」，
              不是封面；同一屏里它不该比内容卡片更响。 */}
          <div
            className={cn(
              'flex flex-wrap items-baseline gap-x-3.5 gap-y-1',
              compact ? 'mt-2' : 'mt-3',
            )}
          >
            <h1
              className={cn(
                compact
                  ? 'ps-page-title-compact text-ink'
                  : 'ps-serif ps-display text-[clamp(28px,3.4vw,44px)] leading-[1.02] tracking-[0.01em] text-ink',
              )}
            >
              {title}
            </h1>
            {meta && (
              <span className="ps-num shrink-0 pb-0.5 text-[11.5px] text-ink-faint">{meta}</span>
            )}
          </div>

          {description && (
            <p
              className={cn(
                'text-ink-mid',
                compact
                  ? 'ps-page-desc mt-2'
                  : 'mt-3.5 max-w-[46rem] text-[12.5px] leading-[1.8]',
              )}
            >
              {description}
            </p>
          )}
        </div>

        {aside && <div className="hidden shrink-0 lg:block">{aside}</div>}

        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 lg:pb-1">{actions}</div>
        )}
      </div>

      {divider && (
        <div
          aria-hidden
          className={cn(
            'h-px w-full bg-[linear-gradient(90deg,color-mix(in_srgb,var(--copper)_34%,transparent),color-mix(in_srgb,var(--color-line)_60%,transparent)_34%,transparent_88%)]',
            compact ? 'mt-5' : 'mt-7',
          )}
        />
      )}
    </header>
  );
}
