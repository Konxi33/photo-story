// src/lib/ai/story-length.ts
//
// 0.8.5：把「故事长度」真正落地。
//
// 设置里一直有「短 80–120 / 中 120–200 / 长 200–300 字」，但以前只是把区间写进提示词，
// 模型写多长就多长 —— 用户设了「短」，导出的画册里正文照样占掉大半页
// （用户原话：「那个故事长度的字数好像也没有用」）。
//
// 这里做本地兜底：按句裁剪到区间内，**只在句末下刀**，不切半句、不留半个标点。
// 低于下限不硬撑（把句子拉长只会更像 AI 写的），只标记一下。

export interface StoryRange {
  min: number;
  max: number;
}

/** 中文按字算：用 Array.from 而不是 .length，避免 emoji / 生僻字算成两个 */
export function countStoryChars(text: string): number {
  return Array.from(text.replace(/\s+/g, '')).length;
}

/** 句末（含中文标点与换行），保留标点本身 */
const SENTENCE_CHUNK = /[^。！？!?…\n]*[。！？!?…\n]+|[^。！？!?…\n]+/g;

function splitSentences(text: string): string[] {
  const chunks = text.match(SENTENCE_CHUNK);
  if (!chunks) return text.trim() ? [text.trim()] : [];
  return chunks.map((s) => s.trim()).filter(Boolean);
}

/** 单句就超长时在逗号处下刀；逗号也没有才硬截（极少见） */
function cutLongSentence(sentence: string, max: number): string {
  const chars = Array.from(sentence);
  if (chars.length <= max) return sentence;
  const head = chars.slice(0, max);
  for (let i = head.length - 1; i > Math.max(4, Math.floor(max * 0.5)); i -= 1) {
    const ch = head[i]!;
    if ('，、；：,;:'.includes(ch)) {
      return head.slice(0, i).join('') + '。';
    }
  }
  return head.join('').replace(/[，、；：,;:]+$/, '') + '。';
}

const SENTENCE_END = /[。！？!?…]$/;

/**
 * 0.8.9：把「半句话」收干净。
 *
 * 模型偶尔会被长度上限截断（finish_reason='length'），或者自己写到一半停下，
 * 正文最后会留下 `再看，他右脚旁那片草，` 这种尾巴。以前这种文本照样落库、
 * 照样印进画册，读者一眼就能看出是机器写的。
 *
 * 这里只做一件事：如果结尾不是句号/问号/叹号/省略号，就退到最后一个完整句；
 * 整段都没有句末标点（很短的一段话）就原样保留，不把内容清空。
 */
export function trimDanglingTail(story: string): string {
  const text = story.replace(/\r\n/g, '\n').trimEnd();
  if (!text || SENTENCE_END.test(text)) return story;
  const chunks = splitSentences(text);
  if (chunks.length === 0) return story;
  const kept: string[] = [];
  for (const chunk of chunks) {
    if (SENTENCE_END.test(chunk)) kept.push(chunk);
    else if (kept.length === 0) return story; // 第一句就没写完：宁可原样，也不清空
    else break;
  }
  const result = kept.join('');
  return result.trim() ? result : story;
}

/**
 * 按区间裁剪故事。
 * - 超上限：整句整句地减，直到落进区间；最后一句实在放不下就丢掉它
 * - 低于下限：原样返回（不硬撑），`short` 标 true，调用方可以提示一句
 */
export function fitStoryToRange(
  story: string,
  range: StoryRange,
): { text: string; trimmed: boolean; short: boolean } {
  const text = story.replace(/\r\n/g, '\n').trim();
  if (!text) return { text: '', trimmed: false, short: false };

  const max = Math.max(1, Math.floor(range.max));
  const min = Math.max(1, Math.min(Math.floor(range.min), max));
  const total = countStoryChars(text);
  if (total <= max) {
    // 0.8.9：长度合格也要把截断留下的半句话收干净
    const tidy = trimDanglingTail(text);
    return { text: tidy, trimmed: tidy !== text, short: countStoryChars(tidy) < min };
  }

  const sentences = splitSentences(text);
  const kept: string[] = [];
  let used = 0;
  for (const sentence of sentences) {
    const size = countStoryChars(sentence);
    if (used + size <= max) {
      kept.push(sentence);
      used += size;
      continue;
    }
    // 这一句装不下：剩下还有余地（≥ 下限的一半）就把它截短放进来
    const room = max - used;
    if (room >= Math.max(8, Math.floor(min * 0.5)) && size > room) {
      kept.push(cutLongSentence(sentence, room));
      used += room;
    }
    break;
  }

  if (kept.length === 0) {
    // 第一句就爆：直接截
    const cut = cutLongSentence(sentences[0] ?? text, max);
    return { text: cut, trimmed: cut.length !== text.length, short: countStoryChars(cut) < min };
  }

  const result = kept.join('');
  return {
    text: result,
    trimmed: result !== text,
    short: countStoryChars(result) < min,
  };
}
