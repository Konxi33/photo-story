// src/components/workbench/ExportAuditSheet.tsx
'use client';

// 0.8.9：导出体检 —— 导完之后立刻量一遍，再让模型判「这份能不能交出去」。
//
// 为什么要有：排版台再准，最后一步（Word 装订线、PDF 分页、PPT 出血）都可能出岔子，
// 而用户往往是把文件发出去之后才发现某一页空了、某个字被裁了。
// 所以导出成功后先量：压出页边 / 内容重叠 / 被父级裁掉 / 空白页 / 版心太空，
// 这几个数不需要模型就能定性；再把体检单交给模型，请它按「排版总监验收」的口径
// 给出结论、按页列出问题、给几条能直接照做的修改建议。
//
// 原则：体检失败绝不影响导出本身 —— 文件已经落在磁盘上了，这里只是补一张验收单。

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Loader2, ScanLine } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import {
  VERDICT_LABEL,
  VERDICT_TONE,
  auditExportReport,
} from '@/lib/ai/exportAudit';
import type { ExportAuditReport, PageAudit } from '@/lib/export/audit';
import type { ExportAuditIssue, ExportAuditResult, ExportAuditVerdict } from '@/types/domain';

const FORMAT_LABEL: Record<ExportAuditReport['format'], string> = {
  pdf: 'PDF',
  docx: 'Word',
  pptx: 'PPT',
};

const KIND_LABEL: Record<PageAudit['kind'], string> = {
  cover: '封面',
  overview: '总览',
  chapter: '章扉',
  figure: '照片页',
  slide: '幻灯片',
  prose: '卷首',
  blank: '空白页',
};

const TONE_CLASS: Record<'good' | 'warn' | 'bad', string> = {
  good: 'border-emerald-600/25 bg-emerald-600/8 text-emerald-800',
  warn: 'border-[color:var(--color-brass)]/35 bg-[color:var(--color-brass)]/10 text-[#7a5a1e]',
  bad: 'border-destructive/30 bg-destructive/8 text-destructive',
};

interface ExportAuditSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: ExportAuditReport | null;
  /** 导出的文件名（报告里也有，但调用方可能更准） */
  fileName?: string;
  filePath?: string;
  /** 关掉「导出后体检」时，只显示本地量测，不调模型 */
  aiEnabled: boolean;
  onReveal?: (path: string) => void;
}

/** 本地规则就能给出的结论 —— 没开 AI、或 AI 失败时用它兜底 */
function localResult(report: ExportAuditReport): ExportAuditResult {
  const issues: ExportAuditIssue[] = report.localIssues
    .filter((issue) => issue.level !== 'info')
    .slice(0, 12)
    .map((issue) => ({
      level: issue.level === 'bad' ? 'bad' : 'warn',
      page: issue.page,
      message: issue.message,
    }));
  const bad = report.localIssues.some((issue) => issue.level === 'bad');
  const verdict: ExportAuditVerdict = bad ? 'needs_touchup' : 'print_ready';
  return {
    verdict,
    summary: bad
      ? '本地量测发现了要看一眼的地方，下面按页列出来。'
      : '本地量测没有发现压出页边、内容重叠、文字被裁或空白页。',
    issues,
    fixes: [],
    meta: { model: '本地规则', promptVersion: 'local', latencyMs: 0, responseFormat: 'text' },
  };
}

export function ExportAuditSheet({
  open,
  onOpenChange,
  report,
  fileName,
  filePath,
  aiEnabled,
  onReveal,
}: ExportAuditSheetProps) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ExportAuditResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // 每次（重新）打开都重新体检一次：用户可能刚回去改了两张照片又导出。
  useEffect(() => {
    if (!open || !report) return;
    setError(null);
    setResult(localResult(report));

    if (!aiEnabled) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    void auditExportReport(report, { signal: controller.signal }).then((call) => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (call.ok && call.result) setResult(call.result);
      else setError(call.error ?? '体检没跑完');
    });

    return () => {
      controller.abort();
      abortRef.current = null;
    };
  }, [open, report, aiEnabled]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  if (!open || !report) return null;

  const tone = result ? VERDICT_TONE[result.verdict] : 'warn';
  const totals = report.totals;
  const stats: { label: string; value: string; bad: boolean }[] = [
    { label: '页数', value: String(report.pageCount), bad: false },
    { label: '压出页边', value: totals.outside ? String(totals.outside) : '无', bad: totals.outside > 0 },
    { label: '内容重叠', value: totals.overlaps ? String(totals.overlaps) : '无', bad: totals.overlaps > 0 },
    { label: '文字被裁', value: totals.clipped ? String(totals.clipped) : '无', bad: totals.clipped > 0 },
    { label: '空白页', value: totals.empty ? String(totals.empty) : '无', bad: totals.empty > 0 },
    { label: '版心偏空', value: totals.sparse ? String(totals.sparse) + ' 页' : '无', bad: false },
  ];

  // 只列真正有数字的页：没问题的照片页不用占篇幅。
  const problemPages = report.pages.filter(
    (page) =>
      (page.outside ?? 0) > 0 ||
      (page.overlaps ?? 0) > 0 ||
      (page.clipped ?? 0) > 0 ||
      (page.dropped?.length ?? 0) > 0 ||
      (page.kind === 'blank') ||
      (typeof page.fill === 'number' && page.fill < 0.55) ||
      (typeof page.bottomGapMm === 'number' && page.bottomGapMm > 42),
  );

  const badIssues = (result?.issues ?? []).filter((issue) => issue.level === 'bad');
  const warnIssues = (result?.issues ?? []).filter((issue) => issue.level === 'warn');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-3 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ScanLine className="size-4 text-ink-soft" aria-hidden />
            导出体检
          </DialogTitle>
          <DialogDescription>
            {FORMAT_LABEL[report.format]} · {fileName ?? report.fileName} · 共 {report.pageCount} 页、
            {report.photoCount} 张照片。{aiEnabled ? '先量版面，再请模型判一次。' : '只做本地量测（AI 体检已在设置里关掉）。'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain pr-1">
          {/* 结论 */}
          <div className={cn('rounded-lg border px-3.5 py-3', TONE_CLASS[tone])}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {tone === 'good' ? (
                <CheckCircle2 className="size-4 shrink-0" aria-hidden />
              ) : (
                <AlertTriangle className="size-4 shrink-0" aria-hidden />
              )}
              <span className="text-[14px] font-semibold">
                {result ? VERDICT_LABEL[result.verdict] : loading ? '正在看版面…' : '体检没跑完'}
              </span>
              {result?.meta.model && result.meta.model !== '本地规则' ? (
                <span className="text-[11.5px] opacity-70">{result.meta.model}</span>
              ) : null}
              {loading ? (
                <span className="ml-auto inline-flex items-center gap-1.5 text-[11.5px] opacity-80">
                  <Loader2 className="size-3 animate-spin" aria-hidden />
                  模型复审中
                </span>
              ) : null}
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed">
              {loading && !result ? '正在把量出来的数字整理成体检单…' : (result?.summary ?? '')}
            </p>
            {error ? (
              <p className="mt-1 text-[12px] opacity-80">模型复审没完成：{error}（本地量测结果仍然有效）</p>
            ) : null}
          </div>

          {/* 本地量测 */}
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-ink-soft">版面量测</div>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
              {stats.map((stat) => (
                <div
                  key={stat.label}
                  className={cn(
                    'rounded-lg border px-2 py-1.5 text-center',
                    stat.bad ? 'border-destructive/30 bg-destructive/6' : 'border-line/70 bg-surface-2/40',
                  )}
                >
                  <div className={cn('text-[15px] leading-tight font-semibold tabular-nums', stat.bad ? 'text-destructive' : 'text-ink')}>
                    {stat.value}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-ink-soft">{stat.label}</div>
                </div>
              ))}
            </div>
          </div>

          {/* 必须改 */}
          {badIssues.length > 0 ? (
            <IssueGroup title="必须看一眼" issues={badIssues} tone="bad" />
          ) : null}
          {warnIssues.length > 0 ? <IssueGroup title="建议打磨" issues={warnIssues} tone="warn" /> : null}

          {/* 怎么改 */}
          {result && result.fixes.length > 0 ? (
            <div>
              <div className="mb-1.5 text-[12px] font-medium text-ink-soft">怎么改</div>
              <ol className="grid gap-1.5">
                {result.fixes.map((fix, index) => (
                  <li key={fix} className="flex gap-2 text-[13px] leading-relaxed text-ink-mid">
                    <span className="mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center rounded-full bg-ink/8 text-[10.5px] font-semibold text-ink-soft tabular-nums">
                      {index + 1}
                    </span>
                    <span className="min-w-0">{fix}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {/* 有问题的页 */}
          {problemPages.length > 0 ? (
            <details className="rounded-lg border border-line/70 bg-surface-2/30 px-3 py-2">
              <summary className="cursor-pointer text-[12.5px] font-medium text-ink-soft">
                逐页明细（{problemPages.length} 页需要看一眼）
              </summary>
              <ul className="mt-1.5 grid gap-1">
                {problemPages.slice(0, 30).map((page) => (
                  <li key={page.page} className="text-[12.5px] leading-relaxed text-ink-mid">
                    <span className="mr-1.5 font-medium text-ink tabular-nums">第 {page.page} 页</span>
                    <span className="text-ink-soft">{KIND_LABEL[page.kind]}</span>
                    {page.blocks && page.blocks.length > 0 ? (
                      <span className="text-ink-soft"> · 印了 {page.blocks.length} 块</span>
                    ) : null}
                    {page.dropped && page.dropped.length > 0 ? (
                      <span className="text-destructive"> · 省略：{page.dropped.join('、')}</span>
                    ) : null}
                    {typeof page.fill === 'number' ? (
                      <span className="text-ink-soft"> · 占版心 {Math.round(page.fill * 100)}%</span>
                    ) : null}
                    {typeof page.bottomGapMm === 'number' && page.bottomGapMm > 20 ? (
                      <span className="text-ink-soft"> · 页底空 {Math.round(page.bottomGapMm)}mm</span>
                    ) : null}
                    {typeof page.outside === 'number' && page.outside > 0 ? (
                      <span className="text-destructive">
                        {' '}
                        · 压出页边 {page.outside} 处{page.overflowMm ? `（最多 ${page.overflowMm.toFixed(1)}mm）` : ''}
                      </span>
                    ) : null}
                    {typeof page.overlaps === 'number' && page.overlaps > 0 ? (
                      <span className="text-destructive"> · 重叠 {page.overlaps} 处</span>
                    ) : null}
                    {typeof page.clipped === 'number' && page.clipped > 0 ? (
                      <span className="text-destructive"> · 被裁 {page.clipped} 处</span>
                    ) : null}
                  </li>
                ))}
                {problemPages.length > 30 ? (
                  <li className="text-[12px] text-ink-soft">还有 {problemPages.length - 30} 页…</li>
                ) : null}
              </ul>
            </details>
          ) : null}
        </div>

        <DialogFooter className="flex-row items-center justify-between gap-2 border-t border-line/70 pt-3">
          <p className="mr-auto text-[11.5px] leading-snug text-ink-soft">
            体检只读不写：不会改动已导出的文件。
            {aiEnabled ? '' : '想让它再说两句，可以在设置里打开「导出后体检」。'}
          </p>
          {filePath && onReveal ? (
            <Button variant="outline" size="sm" onClick={() => onReveal(filePath)}>
              <ArrowUpRight className="size-3.5" aria-hidden />
              打开文件
            </Button>
          ) : null}
          <Button size="sm" onClick={() => onOpenChange(false)}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function IssueGroup({
  title,
  issues,
  tone,
}: {
  title: string;
  issues: ExportAuditIssue[];
  tone: 'bad' | 'warn';
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-2 text-[12px] font-medium text-ink-soft">
        {title}
        <span className="text-[11px] opacity-70">{issues.length} 条</span>
      </div>
      <ul className="grid gap-1.5">
        {issues.map((issue, index) => (
          <li
            key={`${tone}-${index}-${issue.message.slice(0, 12)}`}
            className={cn(
              'flex gap-2 rounded-lg border px-2.5 py-1.5 text-[13px] leading-relaxed',
              tone === 'bad'
                ? 'border-destructive/25 bg-destructive/5 text-ink'
                : 'border-line/70 bg-surface-2/40 text-ink-mid',
            )}
          >
            <span
              className={cn(
                'mt-1.5 inline-block size-1.5 shrink-0 rounded-full',
                tone === 'bad' ? 'bg-destructive' : 'bg-[color:var(--color-brass)]',
              )}
              aria-hidden
            />
            <span className="min-w-0">
              {issue.page ? (
                <span className="mr-1.5 font-medium text-ink tabular-nums">第 {issue.page} 页</span>
              ) : null}
              {issue.message}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
