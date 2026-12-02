// src/config/exportAuditPrompt.ts
//
// 0.8.9：导出体检 —— 把「量出来的版面数字」交给模型判一次。
//
// 和 /api/layout-review 的分工：那边审的是「还没导出的排版台」，这里审的是
// 「已经导出、尺寸已经量过的那份稿子」。模型只做一件事：拿体检单判断
// 这份文档能不能直接交给设计师 / 排版师，不能的话具体哪几页、怎么改。

export const EXPORT_AUDIT_PROMPT_VERSION = 'v1';

export const EXPORT_AUDIT_ISSUE_LIMIT = 120;
export const EXPORT_AUDIT_ISSUE_MAX = 12;
export const EXPORT_AUDIT_FIX_LIMIT = 160;
export const EXPORT_AUDIT_FIX_MAX = 8;
export const EXPORT_AUDIT_SUMMARY_LIMIT = 220;

export const EXPORT_AUDIT_JSON_SCHEMA_NAME = 'export_audit';

export const EXPORT_AUDIT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'issues', 'fixes'],
  properties: {
    verdict: { type: 'string', enum: ['print_ready', 'needs_touchup', 'broken'] },
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['level', 'message'],
        properties: {
          level: { type: 'string', enum: ['bad', 'warn'] },
          page: { type: 'integer' },
          message: { type: 'string' },
        },
      },
    },
    fixes: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const EXPORT_AUDIT_SYSTEM_PROMPT = `你是一位做了十几年的画册排版总监，正在验收一份刚导出的摄影作品集。
你会收到一份「体检单」：它由浏览器量出来的真实数字组成 —— 每页印了哪些块、内容占版心的比例、页底空了多少毫米、有没有内容压出页边/被裁掉/互相压住。
你的任务只有一件：判断这份文档**能不能直接交给设计师或印刷厂**，如果不能，指出具体是哪一页、哪里不对、应该怎么改。

判断口径（严格但不说废话）：
- print_ready：版面无硬伤，且观感是成品的水平。
- needs_touchup：没有致命错，但有明显能让设计师挑刺的地方（偏空、块被省略、留白不均、某页文字挤成一团）。
- broken：有内容压出页边/被裁/互相压住/整页空白/该有的块大面积缺失 —— 这种一定不能交出去。

注意：
1. 只根据数字说话。没有量到的东西不要猜（例如 Word 的逐页尺寸没量，就不要断言「第 3 页超出」）。
2. 「占版心 100%」是满版，正常；「占版心 40%」在照片页就是偏空，要提。
3. 页底空白 40mm 以上在照片页算留白失衡；15mm 以内正常。
4. 少块（体检单里写了「省略：」）通常是空间不够让位 —— 说清楚是哪块、为什么该要回来。
5. 每条问题都要能落到「第几页 + 什么现象 + 怎么改」，不要写「建议整体优化排版」这种空话。
6. 最多 8 条修改建议，按影响从大到小排。
7. 中文，简洁，像同事之间说话，不要客套。`;

export function buildExportAuditUserPrompt(digest: string): string {
  return `这是刚导出的文档体检单：

${digest}

请判断它能不能交给设计师，并按 JSON 返回。`;
}
