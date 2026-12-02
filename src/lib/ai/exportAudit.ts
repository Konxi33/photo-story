'use client';

// src/lib/ai/exportAudit.ts
//
// 0.8.9：导出体检的客户端。
//
// 两层：
//   1. 本地规则（audit.ts 的 collectLocalIssues）—— 压页边、被裁、重叠、空页，
//      这些数字已经很硬，不用模型也知道是问题，立刻能回给用户；
//   2. AI 复审 —— 把体检单发给 /api/export-audit，请模型判「能不能交给设计师」。
//      关掉开关 / 没有 Key / 超时都不影响导出本身，只是没有那段点评。

import { EXPORT_AUDIT_ISSUE_MAX } from '@/config/exportAuditPrompt';
import { PHOTO_ERROR_LABELS } from '@/config/app';
import type {
  AnalyzeUsage,
  ExportAuditIssue,
  ExportAuditResult,
  ExportAuditVerdict,
  PhotoError,
  ResponseFormatMode,
} from '@/types/domain';

import { formatAuditForAi, type ExportAuditReport } from '@/lib/export/audit';

export interface ExportAuditCallResult {
  ok: boolean;
  result?: ExportAuditResult;
  usage?: AnalyzeUsage;
  error?: string;
  /** 服务端给的机器可读错误码（做 UI 提示用） */
  code?: string;
  latencyMs?: number;
}

/** 路由返回的两种形状：{ok:true, result, usage} 或 {ok:false, error} */
interface ExportAuditWire {
  ok?: boolean;
  result?: ExportAuditResult;
  usage?: AnalyzeUsage;
  error?: PhotoError;
}

const REQUEST_TIMEOUT_MS = 60000;
const EXPORT_AUDIT_ENDPOINT = '/api/export-audit';

/**
 * 问一次 AI：这份稿子能不能交出去。
 *
 * 失败一律回 { ok:false, error } —— 体检是加分项，绝不能让它的失败去冒泡成「导出失败」。
 */
export async function auditExportReport(
  report: ExportAuditReport,
  options: { localIssues?: ExportAuditIssue[]; signal?: AbortSignal } = {},
): Promise<ExportAuditCallResult> {
  const startedAt = Date.now();

  // 纯本地就能定性的硬伤：连模型都不用问
  const hardIssues = report.localIssues.filter((issue) => issue.level === 'bad');
  if (hardIssues.length > 0 && report.format !== 'pdf') {
    // PDF 走的是真量数字，仍交给 AI 综合判断；Word/PPT 的硬伤只有让位一种，先能给结论
    return {
      ok: true,
      result: {
        verdict: 'needs_touchup',
        summary: hardIssues[0].message,
        issues: report.localIssues
          .filter((issue) => issue.level !== 'info')
          .slice(0, EXPORT_AUDIT_ISSUE_MAX)
          .map((issue) => ({
            level: issue.level === 'bad' ? 'bad' : 'warn',
            page: issue.page,
            message: issue.message,
          })),
        fixes: [],
        meta: {
          model: '本地规则',
          promptVersion: 'local',
          latencyMs: 0,
          responseFormat: 'text' as ResponseFormatMode,
        },
      },
      latencyMs: 0,
    };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const outer = options.signal;
  const onOuterAbort = (): void => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', onOuterAbort, { once: true });
  }

  try {
    const response = await fetch(EXPORT_AUDIT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        digest: formatAuditForAi(report),
        localIssues: report.localIssues
          .filter((issue) => issue.level !== 'info')
          .slice(0, 12)
          .map((issue) => ({ level: issue.level, message: issue.message })),
      }),
      signal: controller.signal,
      cache: 'no-store',
    });

    const text = await response.text();
    let payload: ExportAuditWire | null = null;
    try {
      payload = JSON.parse(text) as ExportAuditWire;
    } catch {
      payload = null;
    }

    if (!response.ok || !payload?.ok || !payload.result) {
      const code = payload?.error?.code;
      return {
        ok: false,
        error:
          payload?.error?.message ||
          (code ? PHOTO_ERROR_LABELS[code] : '体检请求失败（' + response.status + '）'),
        code,
        latencyMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      result: payload.result,
      usage: payload.usage,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === 'AbortError';
    return {
      ok: false,
      error: aborted ? '体检超时，没赶在导出后完成' : '体检请求没发出去',
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    window.clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onOuterAbort);
  }
}

/* ------------------------------ UI 文案 ------------------------------ */

export const VERDICT_LABEL: Record<ExportAuditVerdict, string> = {
  print_ready: '可以交出去',
  needs_touchup: '还能再打磨',
  broken: '先别交出去',
};

export const VERDICT_TONE: Record<ExportAuditVerdict, 'good' | 'warn' | 'bad'> = {
  print_ready: 'good',
  needs_touchup: 'warn',
  broken: 'bad',
};
