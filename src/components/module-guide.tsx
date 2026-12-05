// src/components/module-guide.tsx
// 模块页首的「这是干什么用的」说明（0.9.0 重做）。
//
// 0.5.5 的版本第一次进某个模块就自动展开一张大卡（200px 以上），点「知道了」
// 之后才收起。对每天都要进来干活的常客来说，等于每次都要先被教一遍 ——
// 这是整屏「半成品感」里最伤的一处。
//
// 现在：默认只留一枚细 chip（放在页首标题下方/右侧），点开是一栏贴着页首的
// 窄条说明（左侧铜线 + 三步横排）。只有「全新安装」——本地没有 ps:onboarded、
// 且一个项目都还没有——才自动展开一次；写完 ps:onboarded 后永不再自动展开。

'use client';

import { type CSSProperties, useEffect, useState } from 'react';
import { ArrowRight, HelpCircle, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { getModule } from '@/config/modules';
import { ProjectRepository } from '@/lib/db';
import { cn, withTimeout } from '@/lib/utils';

/** 单个模块的「已经看过」标记（保留旧键，老用户不用重新看一遍） */
const KEY_PREFIX = 'ps:guide:';
/** 整机层面「引导已经走过一遍」。写进去之后，任何模块都不再自动展开 */
const ONBOARD_KEY = 'ps:onboarded';

interface ModuleGuideProps {
  moduleId: string;
  /** 传 false 时永远不自动展开（照片库这类满屏工作台用） */
  autoOpen?: boolean;
  className?: string;
  /** 「现在试一下」按钮，传了才显示 */
  onTry?: () => void;
}

export function ModuleGuide({ moduleId, autoOpen = true, className, onTry }: ModuleGuideProps) {
  const doc = getModule(moduleId);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [showDetail, setShowDetail] = useState(false);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;

    void (async () => {
      let seen = false;
      let onboarded = true;
      try {
        seen = localStorage.getItem(KEY_PREFIX + moduleId) === '1';
        // 读不到 localStorage（隐私模式）时按「已经走过」处理，不要每次都弹
        onboarded = localStorage.getItem(ONBOARD_KEY) === '1';
      } catch {
        onboarded = true;
      }

      let fresh = false;
      if (autoOpen && !seen && !onboarded) {
        // 全新安装的判定还要看「有没有项目」：装好就建过项目的人其实不算新用户。
        // 读失败一律当成不展开 —— 宁可少教一次，也不要误弹。
        const projects = await withTimeout(ProjectRepository.list(), 1200, null);
        fresh = Array.isArray(projects) && projects.length === 0;
      }

      if (cancelled) return;
      setOpen(fresh);
      setReady(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [moduleId, autoOpen, doc]);

  if (!doc) return null;
  if (!ready) return null;

  const dismiss = (): void => {
    setOpen(false);
    try {
      localStorage.setItem(KEY_PREFIX + moduleId, '1');
      localStorage.setItem(ONBOARD_KEY, '1');
    } catch {
      /* 隐私模式下写不进去，也不影响本次收起 */
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        className={cn(
          'ps-chip group h-8 gap-1.5 pr-2.5 text-[11.5px] text-ink-faint hover:text-ink',
          className,
        )}
      >
        <HelpCircle
          className="h-3.5 w-3.5 text-copper/75 transition-colors group-hover:text-copper"
          strokeWidth={1.7}
        />
        {doc.name}是干什么的
      </button>
    );
  }

  return (
    <section
      aria-label={`${doc.name}使用说明`}
      className={cn('ps-guide ps-enter', className)}
      style={{ '--ps-delay': '60ms' } as CSSProperties}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-[13px] font-semibold text-ink">{doc.name}</span>
          <span className="text-[12px] text-ink-mid">{doc.tagline}</span>
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="收起说明"
          className="-mt-0.5 rounded-md p-1 text-ink-faint transition-colors duration-200 hover:bg-surface-2 hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <p className="mt-1 text-[12px] leading-[1.75] text-ink-mid">
        {doc.detail.split('。')[0]}。
        <button
          type="button"
          onClick={() => setShowDetail((v) => !v)}
          className="ml-1.5 text-[11.5px] text-ink-faint underline decoration-[color:var(--hairline)] underline-offset-2 transition-colors hover:text-copper"
        >
          {showDetail ? '收起' : '细说'}
        </button>
      </p>
      {showDetail && (
        <p className="ps-fade-in mt-1 text-[11.5px] leading-[1.75] text-ink-faint">{doc.detail}</p>
      )}

      <ol className="ps-guide-steps mt-2.5">
        {doc.steps.map((step, index) => (
          <li key={step} className="ps-guide-step">
            <span className="ps-guide-index">{String(index + 1).padStart(2, '0')}</span>
            <span className="min-w-0">{step}</span>
          </li>
        ))}
      </ol>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="inline-flex min-w-0 items-start gap-1.5 text-[11px] leading-[1.65] text-ink-faint">
          <span className="shrink-0 font-medium text-ink-mid">小提示</span>
          <span className="min-w-0">{doc.tip}</span>
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {onTry && (
            <Button size="sm" className="h-8 rounded-full px-3 text-[11.5px]" onClick={dismiss}>
              {doc.action ?? '现在试一下'}
              <ArrowRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-8 rounded-full px-2.5 text-[11.5px] text-ink-faint hover:text-ink"
            onClick={dismiss}
          >
            知道了
          </Button>
        </span>
      </div>
    </section>
  );
}
