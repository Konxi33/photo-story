import { normalizeText } from './text-measure';

/** 固定页无法容纳正文时拒绝生成残缺成品，源数据始终不改。 */
export function requireCompleteText(original: string, rendered: string, context: string): void {
  if (normalizeText(original) !== normalizeText(rendered)) {
    throw new Error(`${context}文字超出版面，已停止导出以免丢字。请增大文字区域、减少同页积木或改用更大纸张后重试。`);
  }
}
