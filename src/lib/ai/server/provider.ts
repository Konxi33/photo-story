import 'server-only';

import OpenAI from 'openai';

import {
  PROMPT_JSON_SCHEMA,
  PROMPT_JSON_SCHEMA_NAME,
  SYSTEM_PROMPT,
  buildAnalyzePrompt,
} from '@/config/prompts';
import {
  SCORE_JSON_SCHEMA,
  SCORE_JSON_SCHEMA_NAME,
  SCORE_USER_PROMPT,
  buildJudgeSystemPrompt,
  type JudgeId,
} from '@/config/scorePrompt';
import type { AnalyzeStyleOptions, AnalyzeUsage, ResponseFormatMode } from '@/types/domain';

import { AiServiceError, type AiConfigInternal } from './config';

export interface AnalyzeImageParams {
  config: AiConfigInternal;
  imageBase64?: string;
  mimeType?: string;
  userDescription?: string;
  timeoutMs?: number;
  /** 调用者取消时终止格式降级和补生成。 */
  signal?: AbortSignal;
  /** 标题/叙事/字数风格与同批已用标题 */
  style?: AnalyzeStyleOptions;
  /**
   * 同批已经用掉的起手方式（0.9.2）。
   * 由 client-queue 每张之前按已完成的 story 现数，折成一句约束塞进 prompt，
   * 让「这一张别再这么开头」在生成时就成立，而不是生成完再靠自检挑出来重写。
   */
  batchHint?: string;
  /**
   * v18：是否把「整批节奏硬规则」一并下发（连着三张同起手 / 句数要拉开 /
   * 静物必须写出看不见的时间）。默认 false，与 v17 逐字节相同，可整体回退。
   *
   * 只在这一层开关、不写进 API 的 style 白名单：那条 zod schema 是 strict，
   * 加字段属于 API 契约变更，由 API 层自己决定什么时候放开。
   */
  rhythmRules?: boolean;
  /** 'full' 整篇生成（默认）/ 'score' 只评分 */
  mode?: 'full' | 'score';
  /** 评审室：指定评委身份，只对 mode='score' 生效 */
  judge?: JudgeId;
}

export interface AnalyzeImageResult {
  raw: string;
  usage?: AnalyzeUsage;
  latencyMs: number;
  model: string;
  temperature: number;
  responseFormat: ResponseFormatMode;
}

/**
 * SDK 侧兜底超时（毫秒）。
 *
 * 真正的超时由 analyzeImage 整次调用共用的 AbortController 决定，
 * 这里只防止请求永远挂着。以前写死 30000：用户在设置里调到 60/90/180 秒，
 * 30 秒仍会被 SDK 掐断并报 AI_TIMEOUT，随后按重试再跑一遍（双计费）。
 * 因此 SDK 超时必须不小于业务超时，取 Math.max(timeoutMs, 180000)。
 */
const SDK_FALLBACK_TIMEOUT_MS = 180_000;

export function createClient(
  config: AiConfigInternal,
  timeoutMs: number = SDK_FALLBACK_TIMEOUT_MS,
): OpenAI {
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    timeout: Math.max(timeoutMs, SDK_FALLBACK_TIMEOUT_MS),
    maxRetries: 0,
  });
}

/**
 * DeepSeek 思考模式参数：
 *   off  → 关闭思考（最省，批量生成用这个）
 *   low  → 开启 + 低强度
 *   high → 开启 + 高强度（评分/复杂判断用）
 * 只有 DeepSeek 端点才发送，其他服务商不认识这些字段会 400。
 */
function thinkingParams(config: AiConfigInternal): Record<string, unknown> {
  const isDeepSeek =
    config.provider === 'deepseek' || config.baseURL.includes('api.deepseek.com');
  if (!isDeepSeek) return {};

  if (config.reasoning === 'off') {
    return { thinking: { type: 'disabled' } };
  }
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
    return {
      type: 'json_schema',
      json_schema: {
        name: schemaName,
        strict: true,
        schema,
      },
    };
  }
  if (mode === 'json_object') return { type: 'json_object' };
  return undefined;
}

/**
 * 是否应该降级 response_format。
 * 智谱等国内厂商对不支持的参数返回中文 400 报错，关键词匹配抓不到，
 * 所以放宽为「400 一律降级」：降级不会更糟，最坏情况是三级都失败后报原始错误。
 */
function isFormatUnsupported(error: unknown): boolean {
  if (!(error instanceof OpenAI.APIError)) return false;
  return error.status === 400 &&
    (error.param === 'response_format' || /response.?format|json.?schema|json.?object|结构化输出|输出格式|响应格式/i.test(error.message));
}

function mapUpstreamError(error: unknown): AiServiceError {
  if (error instanceof AiServiceError) return error;

  // SDK 的超时/取消异常继承 APIError，必须先于通用 HTTP 映射。
  if (error instanceof Error && ['APIConnectionTimeoutError', 'APIUserAbortError', 'AbortError', 'TimeoutError'].includes(error.name)) {
    return new AiServiceError('AI_TIMEOUT', '识别超时，可重试一次', 504, error);
  }

  if (error instanceof OpenAI.APIError) {
    const status = error.status ?? 0;
    if (status === 401 || status === 403) {
      return new AiServiceError('AI_AUTH', 'API Key 无效或已过期，请到设置中检查', status, error);
    }
    if (status === 429) {
      return new AiServiceError('AI_RATE_LIMIT', '请求过于频繁，稍后会自动重试', status, error);
    }
    if (status === 408 || status === 504) {
      return new AiServiceError('AI_TIMEOUT', '识别超时，可重试一次', status, error);
    }
    return new AiServiceError(
      'AI_HTTP',
      '模型服务返回错误（' + (status || '未知') + '）',
      status,
      error,
    );
  }

  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new AiServiceError('AI_TIMEOUT', '识别超时，可重试一次', 504, error);
  }

  return new AiServiceError('AI_HTTP', '调用模型服务失败', 502, error);
}

export async function analyzeImage(params: AnalyzeImageParams): Promise<AnalyzeImageResult> {
  const { config, imageBase64, mimeType } = params;
  const timeoutMs = params.timeoutMs ?? 60000;
  const scoreOnly = params.mode === 'score';

  const promptText = scoreOnly
    ? SCORE_USER_PROMPT
    : buildAnalyzePrompt({
        hasImage: Boolean(imageBase64),
        userDescription: params.userDescription,
        style: params.style,
        batchHint: params.batchHint,
        rhythmRules: params.rhythmRules,
      });
  const systemPrompt = scoreOnly
    ? buildJudgeSystemPrompt(params.judge)
    : SYSTEM_PROMPT;
  const jsonSchema = scoreOnly ? SCORE_JSON_SCHEMA : PROMPT_JSON_SCHEMA;
  const jsonSchemaName = scoreOnly ? SCORE_JSON_SCHEMA_NAME : PROMPT_JSON_SCHEMA_NAME;

  const userContent: OpenAI.Chat.ChatCompletionContentPart[] = imageBase64
    ? [
        { type: 'text', text: promptText },
        {
          type: 'image_url',
          image_url: {
            url: 'data:' + (mimeType ?? 'image/jpeg') + ';base64,' + imageBase64,
            // low = 缩到 512×512（省 token），high = 保留原图（识别更准）
            detail: config.imageDetail,
          },
        },
      ]
    : [{ type: 'text', text: promptText }];

  const client = createClient(config, timeoutMs);
  const modes: ResponseFormatMode[] = ['json_schema', 'json_object', 'text'];
  const startedAt = Date.now();

  const controller = new AbortController();
  const onAbort = (): void => controller.abort(params.signal?.reason);
  params.signal?.addEventListener('abort', onAbort, { once: true });
  if (params.signal?.aborted) onAbort();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const checkAbort = (): void => {
    if (params.signal?.aborted) throw new AiServiceError('INTERRUPTED', '生成已取消', 499);
    if (controller.signal.aborted) throw new AiServiceError('AI_TIMEOUT', '识别超时，可重试一次', 504);
  };
  const usage: AnalyzeUsage = {};
  let lastError: unknown = null;
  try {

  for (const mode of modes) {
    try {
      // 思考模式会吃掉 completion token，导致 content 为空；
      // 这里先按当前设置请求，空内容就自动关思考重试一次。
      let thinkingEnabled = (config.provider === 'deepseek' || config.baseURL.includes('api.deepseek.com')) && config.reasoning !== 'off';
      // 0.8.9：max_tokens 抬升档位。DeepSeek 的思考 token 和正文共用这个预算，
      // reasoning=low 时思考常常吃掉一大半，正文写到 700 字就被硬截断
      // （finish_reason='length'），JSON 缺右括号 → 整张照片报 JSON_PARSE。
      // 以前从不看 finish_reason，用户看到的就是「约一半照片生成失败」。
      let tokenScale = 1;
      let completion: Awaited<ReturnType<typeof client.chat.completions.create>> | null = null;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const effectiveConfig = thinkingEnabled
          ? config
          : { ...config, reasoning: 'off' as const };

        checkAbort();
        completion = await client.chat.completions.create(
          {
            model: config.model,
            temperature: config.temperature,
            // 开思考时预留额外空间，避免正文被思考挤没
            max_tokens: Math.round(
              (thinkingEnabled ? Math.max(config.maxTokens, 4096) : config.maxTokens) * tokenScale,
            ),
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userContent },
            ],
            response_format: buildResponseFormat(mode, jsonSchema, jsonSchemaName) as never,
            // DeepSeek 的思考模式开关与强度（其他服务商不发送，避免 400）
            ...thinkingParams(effectiveConfig),
          },
          { signal: controller.signal },
        );

        checkAbort();
        for (const [key, value] of [
          ['promptTokens', completion.usage?.prompt_tokens],
          ['completionTokens', completion.usage?.completion_tokens],
          ['totalTokens', completion.usage?.total_tokens],
        ] as const) {
          if (value !== undefined) usage[key] = (usage[key] ?? 0) + value;
        }
        const text = completion.choices[0]?.message?.content ?? '';
        const finish = completion.choices[0]?.finish_reason ?? null;

        // 被 length 截断的 JSON 一定是坏 JSON：先降思考，再抬预算，
        // 都试过还是截断就明确报「输出太长」，不要把它当成格式错误。
        if (finish === 'length') {
          if (thinkingEnabled) {
            thinkingEnabled = false;
            continue;
          }
          if (tokenScale < 2) {
            tokenScale = 2;
            continue;
          }
          throw new AiServiceError(
            'AI_HTTP',
            '模型输出被长度上限截断（这条照片的文字太长），已重试两次仍不够，请重试或把故事长度调短',
            502,
          );
        }

        if (text.trim()) break;

        if (thinkingEnabled) {
          thinkingEnabled = false;
          continue;
        }
        throw new AiServiceError('AI_HTTP', '模型返回了空内容', 502);
      }

      const raw = completion?.choices[0]?.message?.content ?? '';
      if (!raw.trim()) throw new AiServiceError('AI_HTTP', '模型返回了空内容', 502);

      return {
        raw,
        usage,
        latencyMs: Date.now() - startedAt,
        model: completion?.model || config.model,
        temperature: config.temperature,
        responseFormat: mode,
      };
    } catch (error) {
      checkAbort();
      lastError = error;
      if (mode !== 'text' && isFormatUnsupported(error)) continue;
      throw mapUpstreamError(error);
    }
  }

  throw mapUpstreamError(lastError);
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onAbort);
  }
}
