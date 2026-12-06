// src/lib/api/analyze.ts
// 0.9.4：/api/analyze 的业务逻辑（与宿主无关）。
//
// 这个文件里不许 import 任何 Next 的宿主 API —— 同一份代码要被 Next 路由（薄壳）和
// Electron 主进程（esbuild 打包后 require）两边共用。

import { z } from 'zod';

import { PHOTO_ERROR_LABELS, PHOTO_ERROR_RETRYABLE } from '@/config/app';
import { PROMPT_VERSION } from '@/config/prompts';
import { SCORE_PROMPT_VERSION } from '@/config/scorePrompt';
import { normalizeTitleStyle } from '@/config/styles';
import { AiServiceError, analyzeImage, readAiConfig } from '@/lib/ai/server';
import { parsePhotoAnalysis, parsePhotoScore } from '@/lib/ai/schema';
import type { AnalyzeErrorResponse, AnalyzeResponse, PhotoErrorCode } from '@/types/domain';

import { json, type ApiResult } from './http';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const AnalyzeRequestSchema = z
  .object({
    photoId: z.string().min(1),
    imageBase64: z.string().min(1).optional(),
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
    userDescription: z.string().min(5).max(2000).optional(),
    promptVersion: z.string().max(20).optional(),
    mode: z.enum(['full', 'score']).optional(),
    /** 评审室：三评委身份，只对 mode='score' 生效 */
    judge: z.enum(['editor', 'curator', 'tech']).optional(),
    style: z
      .object({
        // 0.9.0：十种命名法收成五种（必须与 src/config/styles.ts 的 TITLE_STYLES 一致）。
        // 旧客户端/旧项目还会发 'literary'、'plain' 这类 id，所以这里**认**它们、
        // 在入口处就用 normalizeTitleStyle 归并成新写法 —— 既不会 400，也不会让旧 id
        // 一路漏到提示词里变成「不认识的命名法」。
        titleStyle: z
          .enum([
            'scene',
            'state',
            'relation',
            'moment',
            'symbol',
            'literary',
            'plain',
            'poetic',
            'cinematic',
            'concise',
            'scale',
          ])
          .optional()
          .transform((value) => (value === undefined ? undefined : normalizeTitleStyle(value))),
        narrativeStyle: z
          .enum(['essay', 'documentary', 'prose-poem', 'diary', 'terse'])
          .optional(),
        storyLength: z.enum(['short', 'medium', 'long']).optional(),
        // 0.8.2 补丁：标题字数范围（下限交给模型，上限在清洗层硬截）
        titleRange: z
          .object({ min: z.number().int().min(1).max(24), max: z.number().int().min(1).max(24) })
          .optional(),
        existingTitles: z.array(z.string().max(40)).max(200).optional(),
        pageHint: z.string().max(400).optional(),
        // 0.9.2：同批前面几张已经用掉的起手方式（buildBatchContextHint 生成），
        // 由 client-queue 每张现算后随 style 一起发上来，服务端原样塞进提示词。
        batchHint: z.string().max(1200).optional(),
        // 0.9.4（v18）：批量生成时打开「正文节奏」规则块；不传时提示词与 v17 逐字节相同。
        rhythmRules: z.boolean().optional(),
      })
      .optional(),
  })
  .strict()
  .refine((v) => Boolean(v.imageBase64) || Boolean(v.userDescription), {
    message: 'imageBase64 与 userDescription 至少提供一个',
    path: ['imageBase64'],
  })
  .refine((v) => !v.imageBase64 || Boolean(v.mimeType), {
    message: '提供图片时必须同时提供 mimeType',
    path: ['mimeType'],
  });

function fail(code: PhotoErrorCode, message: string, httpStatus: number, raw?: string): ApiResult {
  const body: AnalyzeErrorResponse = {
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
export async function handleAnalyze(body: unknown, signal?: AbortSignal): Promise<ApiResult> {
  if (body === undefined) {
    return fail('SCHEMA_INVALID', '请求体不是合法 JSON', 400);
  }

  const parsed = AnalyzeRequestSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const detail = first
      ? (first.path.join('.') || '(root)') + '：' + first.message
      : '参数不合法';
    return fail('SCHEMA_INVALID', detail, 400);
  }

  const req = parsed.data;

  try {
    const config = await readAiConfig();

    // 只评分模式：不重写标题/故事，返回 score + scoreAdvice
    if (req.mode === 'score') {
      const result = await analyzeImage({
        config,
        signal,
        imageBase64: req.imageBase64,
        mimeType: req.mimeType,
        mode: 'score',
        judge: req.judge,
      });

      const scored = parsePhotoScore(result.raw);
      if (!scored.ok) {
        return fail(scored.error.code, scored.error.message, 422, scored.error.raw);
      }

      return json(
        {
          ok: true,
          score: scored.score,
          scoreAdvice: scored.scoreAdvice,
          meta: {
            model: result.model,
            promptVersion: SCORE_PROMPT_VERSION,
            temperature: result.temperature,
            latencyMs: result.latencyMs,
            responseFormat: result.responseFormat,
            warnings: [],
          },
          usage: result.usage,
        },
        { headers: NO_STORE },
      );
    }

    const result = await analyzeImage({
      config,
      signal,
      imageBase64: req.imageBase64,
      mimeType: req.mimeType,
      userDescription: req.userDescription,
      style: req.style,
      // 0.9.2：批次约束跟着 style 一起上来，单独取出来传给提示词；
      // 不传时 buildAnalyzePrompt 的产物与 v16 逐字相同。
      batchHint: req.style?.batchHint,
      // 0.9.4（v18）：批量生成才带节奏规则；单张重写保持 v17 的提示词。
      rhythmRules: req.style?.rhythmRules,
    });

    // 0.8.0：把同批已占用的标题传下去，收尾时才能把「空椅 / 一把空椅」这类近义改写换掉
    const outcome = parsePhotoAnalysis(result.raw, {
      usedTitles: req.style?.existingTitles,
      titleStyle: req.style?.titleStyle,
      titleRange: req.style?.titleRange,
      // 0.8.5：故事长度本地兜底 —— 用户在设置里选「短」，模型写长也会被按句裁回去
      storyLength: req.style?.storyLength,
    });
    if (!outcome.ok) {
      return fail(outcome.error.code, outcome.error.message, 422, outcome.error.raw);
    }

    const responseBody: AnalyzeResponse = {
      ok: true,
      analysis: outcome.data,
      meta: {
        model: result.model,
        promptVersion: PROMPT_VERSION,
        temperature: result.temperature,
        latencyMs: result.latencyMs,
        responseFormat: result.responseFormat,
        warnings: outcome.warnings,
      },
      usage: result.usage,
    };
    return json(responseBody, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof AiServiceError) {
      return fail(error.code, error.message, error.code === 'CONFIG_MISSING' ? 400 : 502);
    }
    return fail('UNKNOWN', PHOTO_ERROR_LABELS.UNKNOWN, 500);
  }
}
