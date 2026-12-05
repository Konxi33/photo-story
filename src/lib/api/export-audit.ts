// src/lib/api/export-audit.ts
// 0.9.4：/api/export-audit 的业务逻辑（与宿主无关）。
//
// 不许 import 任何 Next 的宿主 API —— 同一份代码要被 Next 路由（薄壳）和
// Electron 主进程（esbuild 打包后 require）两边共用。

import OpenAI from 'openai';
import { z } from 'zod';

import { PHOTO_ERROR_LABELS, PHOTO_ERROR_RETRYABLE } from '@/config/app';
import {
  EXPORT_AUDIT_FIX_LIMIT,
  EXPORT_AUDIT_FIX_MAX,
  EXPORT_AUDIT_ISSUE_LIMIT,
  EXPORT_AUDIT_ISSUE_MAX,
  EXPORT_AUDIT_JSON_SCHEMA,
  EXPORT_AUDIT_JSON_SCHEMA_NAME,
  EXPORT_AUDIT_PROMPT_VERSION,
  EXPORT_AUDIT_SUMMARY_LIMIT,
  EXPORT_AUDIT_SYSTEM_PROMPT,
  buildExportAuditUserPrompt,
} from '@/config/exportAuditPrompt';
import { AiServiceError, createClient, readAiConfig, type AiConfigInternal } from '@/lib/ai/server';
import type {
  AnalyzeUsage,
  ExportAuditResult,
  ExportAuditVerdict,
  PhotoError,
  PhotoErrorCode,
  ResponseFormatMode,
} from '@/types/domain';

import { json, type ApiResult } from './http';

/**
 * /api/export-audit —— 导出后 AI 体检。
 *
 * 只收一份「体检单文本」（已经在客户端把量到的数字压成短文），
 * 不发图片、不发正文，一次调用很便宜 —— 用户开着这个功能天天导出也不会心疼。
 * 服务端只做两件事：调模型、把模型的话整理进固定结构。
 */

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const MODEL_TIMEOUT_MS = 45000;

function thinkingParams(config: AiConfigInternal): Record<string, unknown> {
  const isDeepSeek =
    config.provider === 'deepseek' || config.baseURL.includes('api.deepseek.com');
  if (!isDeepSeek) return {};
  if (config.reasoning === 'off') return { thinking: { type: 'disabled' } };
  return {
    thinking: { type: 'enabled' },
    reasoning_effort: config.reasoning === 'high' ? 'high' : 'low',
  };
}

function buildResponseFormat(
  mode: ResponseFormatMode,
  schema: Record<string, unknown>,
  schemaName: string,
): Record<string, unknown> | undefined {
  if (mode === 'json_schema') {
    return { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } };
  }
  if (mode === 'json_object') return { type: 'json_object' };
  return undefined;
}

function toServiceError(error: unknown): AiServiceError {
  if (error instanceof AiServiceError) return error;
  if (error instanceof OpenAI.APIError) {
    const status = error.status ?? 0;
    if (status === 401 || status === 403) {
      return new AiServiceError('AI_AUTH', 'API Key 无效或已过期，请到设置中检查', status, error);
    }
    if (status === 429) {
      return new AiServiceError('AI_RATE_LIMIT', '请求过于频繁，稍后会自动重试', status, error);
    }
    if (status === 408 || status === 504) {
      return new AiServiceError('AI_TIMEOUT', '检查超时，可重试一次', status, error);
    }
    return new AiServiceError(
      'AI_HTTP',
      '模型服务返回错误（' + (status || '未知') + '）',
      status,
      error,
    );
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new AiServiceError('AI_TIMEOUT', '检查超时，可重试一次', 504, error);
  }
  return new AiServiceError('AI_HTTP', '调用模型服务失败', 502, error);
}

/* ------------------------------ 请求体 ------------------------------ */

const RequestSchema = z
  .object({
    /** 体检单正文（客户端已压好） */
    digest: z.string().trim().min(20).max(8000),
    /** 本地规则已经确定的问题，一并给模型参考 */
    localIssues: z
      .array(
        z
          .object({
            level: z.enum(['bad', 'warn', 'info']),
            message: z.string().trim().max(300),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();

/* ------------------------------ 返回值 ------------------------------ */

const TextList = z.array(z.union([z.string(), z.number(), z.null()])).catch([]);

const ModelSchema = z.object({
  verdict: z.union([z.string(), z.null()]).catch('needs_touchup'),
  summary: z.union([z.string(), z.number(), z.null()]).catch(''),
  issues: z
    .array(
      z.object({
        level: z.union([z.string(), z.null()]).catch('warn'),
        page: z.union([z.number(), z.string(), z.null()]).catch(null),
        message: z.union([z.string(), z.number(), z.null()]).catch(''),
      }),
    )
    .catch([]),
  fixes: TextList,
});

function clampText(value: unknown, limit: number): string {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean;
}

function extractJson(raw: string): unknown | null {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  const candidates = [unfenced];
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(unfenced.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // 换下一种切法
    }
  }
  return null;
}

function normalizeVerdict(value: string): ExportAuditVerdict {
  if (value === 'print_ready' || value === 'broken') return value;
  return 'needs_touchup';
}

function fail(
  code: PhotoErrorCode,
  message: string,
  httpStatus: number,
  raw?: string,
): ApiResult {
  const body: { ok: false; error: PhotoError } = {
    ok: false,
    error: {
      code,
      message,
      retryable: PHOTO_ERROR_RETRYABLE[code],
      attempts: 1,
      at: Date.now(),
      raw,
    },
  };
  return json(body, { status: httpStatus, headers: NO_STORE });
}

/**
 * @param body 已经解析好的请求体；`undefined` 表示调用方解析失败
 *   （原来 `await request.json()` 抛异常的那条分支）。
 */
export async function handleExportAudit(body: unknown): Promise<ApiResult> {
  if (body === undefined) {
    return fail('SCHEMA_INVALID', '请求体不是合法 JSON', 400);
  }

  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const detail = first ? (first.path.join('.') || '(root)') + '：' + first.message : '参数不合法';
    return fail('SCHEMA_INVALID', detail, 400);
  }

  const { digest, localIssues } = parsed.data;
  const prompt = buildExportAuditUserPrompt(
    localIssues && localIssues.length > 0
      ? digest +
          '\n\n本地规则已经判定的问题（可直接采用，不必重复推测）：\n' +
          localIssues.map((issue) => '- ' + issue.message).join('\n')
      : digest,
  );

  try {
    const config = await readAiConfig();
    const client = createClient(config);
    const modes: ResponseFormatMode[] = ['json_schema', 'json_object', 'text'];
    const startedAt = Date.now();

    let raw = '';
    let model = config.model;
    let usedMode: ResponseFormatMode = 'text';
    let usage: AnalyzeUsage | undefined;
    let lastError: unknown = null;

    for (const mode of modes) {
      try {
        let thinkingEnabled = config.reasoning !== 'off';
        let completion: Awaited<ReturnType<typeof client.chat.completions.create>> | null = null;

        for (let attempt = 0; attempt < 2; attempt += 1) {
          const effectiveConfig = thinkingEnabled
            ? config
            : { ...config, reasoning: 'off' as const };

          completion = await client.chat.completions.create(
            {
              model: config.model,
              temperature: Math.min(0.35, config.temperature),
              max_tokens: thinkingEnabled ? Math.max(config.maxTokens, 2048) : 1536,
              messages: [
                { role: 'system', content: EXPORT_AUDIT_SYSTEM_PROMPT },
                { role: 'user', content: prompt },
              ],
              response_format: buildResponseFormat(
                mode,
                EXPORT_AUDIT_JSON_SCHEMA as unknown as Record<string, unknown>,
                EXPORT_AUDIT_JSON_SCHEMA_NAME,
              ) as never,
              ...thinkingParams(effectiveConfig),
            },
            { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) },
          );

          const text = completion.choices[0]?.message?.content ?? '';
          if (text.trim()) break;
          if (thinkingEnabled) {
            thinkingEnabled = false;
            continue;
          }
          throw new AiServiceError('AI_HTTP', '模型返回了空内容', 502);
        }

        raw = completion?.choices[0]?.message?.content ?? '';
        if (!raw.trim()) throw new AiServiceError('AI_HTTP', '模型返回了空内容', 502);

        model = completion?.model || config.model;
        usedMode = mode;
        usage = {
          promptTokens: completion?.usage?.prompt_tokens,
          completionTokens: completion?.usage?.completion_tokens,
          totalTokens: completion?.usage?.total_tokens,
        };
        break;
      } catch (error) {
        lastError = error;
        if (mode !== 'text' && error instanceof OpenAI.APIError && error.status === 400) continue;
        throw toServiceError(error);
      }
    }

    if (!raw.trim()) throw toServiceError(lastError);

    const parsedJson = extractJson(raw);
    if (parsedJson === null) {
      return fail('JSON_PARSE', PHOTO_ERROR_LABELS.JSON_PARSE, 422, raw.slice(0, 500));
    }

    const modelResult = ModelSchema.safeParse(parsedJson);
    if (!modelResult.success) {
      return fail('SCHEMA_INVALID', PHOTO_ERROR_LABELS.SCHEMA_INVALID, 422, raw.slice(0, 500));
    }

    const data = modelResult.data;

    const issues = data.issues
      .map((issue) => {
        const pageRaw = issue.page;
        const page =
          typeof pageRaw === 'number' && Number.isFinite(pageRaw) && pageRaw > 0
            ? Math.round(pageRaw)
            : typeof pageRaw === 'string' && /^\d+$/.test(pageRaw.trim())
              ? Number(pageRaw.trim())
              : undefined;
        return {
          level: issue.level === 'bad' ? ('bad' as const) : ('warn' as const),
          page,
          message: clampText(issue.message, EXPORT_AUDIT_ISSUE_LIMIT),
        };
      })
      .filter((issue) => issue.message.length > 0)
      .slice(0, EXPORT_AUDIT_ISSUE_MAX);

    const fixes = data.fixes
      .map((item) => clampText(item, EXPORT_AUDIT_FIX_LIMIT))
      .filter((item) => item.length > 0)
      .slice(0, EXPORT_AUDIT_FIX_MAX);

    const verdict = normalizeVerdict(String(data.verdict ?? '').trim());

    const result: ExportAuditResult = {
      verdict,
      summary:
        clampText(data.summary, EXPORT_AUDIT_SUMMARY_LIMIT) ||
        (verdict === 'print_ready'
          ? '版面无硬伤，可以直接交出去'
          : verdict === 'broken'
            ? '有必须修的硬伤，先别交出去'
            : '基本成型，还有几处能让设计师挑刺'),
      issues,
      fixes,
      meta: {
        model,
        promptVersion: EXPORT_AUDIT_PROMPT_VERSION,
        latencyMs: Date.now() - startedAt,
        responseFormat: usedMode,
      },
      usage,
    };

    return json(
      { ok: true, result } satisfies { ok: true; result: ExportAuditResult },
      { headers: NO_STORE },
    );
  } catch (error) {
    if (error instanceof AiServiceError) {
      return fail(error.code, error.message, error.code === 'CONFIG_MISSING' ? 400 : 502);
    }
    return fail('UNKNOWN', PHOTO_ERROR_LABELS.UNKNOWN, 500);
  }
}
