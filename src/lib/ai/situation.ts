// src/lib/ai/situation.ts
// 0.9.2（v17）：落笔前先「判局面」。
//
// 为什么要有这一层：v16 的故事硬指标已经能挡住三段式、时间开头、器材参数这些
// **通用**毛病，但它们对「这张照片到底是哪一种照片」没有判断力 —— 模型于是
// 用同一套写法处理所有图：静物照也写人、抽象构成也去猜时间、幽默巧合偏要
// 解释一句「有趣的是」。结果是每段都合格，放在一本画册里却像同一个人套模板。
//
// 这里做两件事：
// 1) 给提示词一段「七种局面 → 各自那条写法」的分支，每种配一条原创正例与一条
//    典型失败例（正例只给一句，篇幅要紧）。
// 2) 把每一种的**失败例**落成本地可判的正则（detectSituationFailures），
//    由 src/lib/ai/quality-gate.ts 接进 auditStory —— 提示词里说的「不许」，
//    生成后能真正数出来，不靠模型自觉。
//
// 约束：本文件不 import 任何东西（避免与 quality-gate 形成环），
// 判据全是纯正则，同样的输入永远得到同样的结果。

/**
 * 七种局面。顺序即提示词里的顺序：从「有动作」到「没有事可讲」，
 * 模型从上往下读，挑第一条说得通的即可，不必逐条排除。
 */
export type SituationKind =
  | 'decisive'
  | 'still'
  | 'relation'
  | 'space'
  | 'trace'
  | 'coincidence'
  | 'abstract';

/**
 * 局面的「典型失败例」在本地对应的判定码。
 * 六个新码由本文件产出，quality-gate 汇总进 AuditCode；
 * 「空间结构」的失败形态与既有的构图判定重复，因此不新增码（见 SituationGuide.code 为 null 那条）。
 */
export type SituationFailureCode =
  | 'STORY_ANTICIPATION'
  | 'STORY_LISTING'
  | 'STORY_OFF_CANVAS'
  | 'STORY_CAUSAL_TELL'
  | 'STORY_PLACE_STATE_OPENING'
  | 'STORY_ABSTRACT_NOUN';

/** 一条命中的局面失败特征 */
export interface SituationHit {
  code: SituationFailureCode;
  severity: 'error' | 'warn';
  /** 这一条对应的局面（报给界面看：「这张按人物关系写，但替他想了心事」） */
  kind: SituationKind;
  /** 命中的那一句 */
  excerpt: string;
  /** 一句话说清判据，行为与 quality-gate 的 suggestion 同构 */
  message: string;
  suggestion: string;
}

export interface SituationGuide {
  kind: SituationKind;
  /** 提示词里的小标题（一、二、三…写在 formatSituationGuide 里） */
  label: string;
  /** 怎么认出这一帧属于这种局面 */
  judge: string;
  /** 落笔用哪一条写法 */
  how: string;
  /** 一句原创正例 */
  example: string;
  /** 一句典型失败例 */
  failure: string;
  /** 失败例在本地由哪个判定码兜住；null 表示复用既有构图判定 */
  code: SituationFailureCode | null;
  /** 失败例的可数判据（给模型看，也给人对照） */
  rule: string;
}

/**
 * 七种局面。正例与失败例都是本版新写的，与 QUALITY_SAMPLES / TITLE_EXAMPLES /
 * STYLE_EXAMPLES 里已有的任何一条都不重复。
 */
export const SITUATION_GUIDE: SituationGuide[] = [
  {
    kind: 'decisive',
    label: '决定性瞬间',
    judge: '画面里有一个动作卡在中间：脚还没落地、线还在手上、门只开了一条缝。',
    how: '只写已经发生的那一半，把下一秒留给读者，不要预告。',
    example: '「他的鞋尖已经离了地，另一只还踩在台阶边上。」',
    failure: '「他马上就要迈上第三级台阶了。」',
    code: 'STORY_ANTICIPATION',
    rule: '出现「即将 / 眼看就要 / 下一秒 / 正打算 / 正准备 / 马上就要」这类预告词即不合格。',
  },
  {
    kind: 'still',
    label: '静物',
    judge: '画面上没有人，靠几件东西的摆放说事。',
    how: '挑一件东西，把它和另一件的关系写出来；不要把这帧清点一遍。',
    example: '「两个杯子挨着放，第三个倒扣着，底下压住一张收据。」',
    failure: '「桌上有杯子、碗、筷子、酱油瓶和抹布。」',
    code: 'STORY_LISTING',
    rule: '一句话里顿号超过三个（清点式罗列）即不合格。',
  },
  {
    kind: 'relation',
    label: '人物关系',
    judge: '两个人或人和动物在同一帧里，谁看谁、谁离谁多远，本身就是内容。',
    how: '只写两个人之间的位置差和动作差，不替他们想事情。',
    example: '「她站着，他坐着。她的手离他的肩膀还有半尺。」',
    failure: '「他心里其实很舍不得她走。」',
    code: 'STORY_OFF_CANVAS',
    rule: '出现「心里想着 / 心想 / 大概在想 / 想起了 / 他知道」这类读心词即不合格。',
  },
  {
    kind: 'space',
    label: '空间结构',
    judge: '画面靠形体、重复和尺度立住，人很小。',
    how: '写尺度差与重复的次数，不要写「对角线」「引导线」这些课上的词。',
    example: '「二十一级台阶，只有第七级上搁着一只白碗。」',
    failure: '「对角线构图把视线引向画面中央。」',
    code: null,
    rule: '构图词已由既有判定兜住（STORY_COMPOSITION_OPENING / STORY_COMPOSITION_TALK），不另开新码。',
  },
  {
    kind: 'trace',
    label: '时间痕迹',
    judge: '人已经不在了，剩下的是痕迹：没喝完的茶、还湿的抹布、椅子上的凹痕。',
    how: '从痕迹写起，让时间从物上露出来；不要在句首报时间，也不要「地点，状态」。',
    example: '「抹布搭在把手上，边角还在往下滴水。」',
    failure: '「厨房里，很安静，抹布还湿着。」',
    code: 'STORY_PLACE_STATE_OPENING',
    rule: '开头是「方位词 + 逗号 + 状态短语」（「厨房里，很安静」）即不合格。',
  },
  {
    kind: 'coincidence',
    label: '幽默巧合',
    judge: '画面里有一处没被安排的错位：两个人穿一样的衣服、狗和招牌上的狗一个姿势。',
    how: '把两件事并排写出来就停，不要告诉读者「这很好笑」。',
    example: '「招牌上画着一只黄狗，蹲在门口那只也是黄狗，也是这个姿势。」',
    failure: '「有趣的是，他身上的衣服和海报上撞了。」',
    code: 'STORY_CAUSAL_TELL',
    rule: '出现「有趣的是 / 巧合的是 / 之所以 / 是因为 / 为了…才 / 恰好是」这类解释性连接即不合格。',
  },
  {
    kind: 'abstract',
    label: '抽象构成',
    judge: '画面里没有一件事可讲，只有形状、色块、明暗的排列。',
    how: '用方向、长短、颜色说话 ——「斜的」「横着」「一块红」，不要换成「秩序」「韵律」。',
    example: '「半边是墙的白，半边是门框的黑，中间一条红。」',
    failure: '「画面富有几何感与节奏感。」',
    code: 'STORY_ABSTRACT_NOUN',
    rule: '出现「秩序 / 韵律 / 张力 / 几何感 / 构图感 / 留白 / 极简」这类抽象审美词即不合格。',
  },
];

const SITUATION_LABELS: Record<SituationKind, string> = {
  decisive: '决定性瞬间',
  still: '静物',
  relation: '人物关系',
  space: '空间结构',
  trace: '时间痕迹',
  coincidence: '幽默巧合',
  abstract: '抽象构成',
};

export function situationLabel(kind: SituationKind): string {
  return SITUATION_LABELS[kind];
}

const ORDINALS = ['一', '二', '三', '四', '五', '六', '七'];

/**
 * 拼成提示词里的那一段。放在 SYSTEM_PROMPT 里（不是【本次写作要求】），
 * 因为它是「怎么看」的方法，与用户选定的风格无关。
 */
export function formatSituationGuide(): string {
  const lines: string[] = [
    '【落笔前先判局面：这一帧属于哪一种，七种里挑一种，用对应那条写法】',
    '',
    '判错局面比写错句子更伤：静物照硬按人物关系写，就会写出画面里没有的心思；',
    '抽象构成硬按时间痕迹写，就会去猜一个根本没有发生的时刻。',
    '判断在一次呼吸之内完成 —— 看这张照片里「有什么正在发生」，挑第一条说得通的即可，不必逐条排除。',
    '',
  ];
  SITUATION_GUIDE.forEach((item, index) => {
    lines.push(`${ORDINALS[index] ?? String(index + 1)}、${item.label}`);
    lines.push(`   怎么认：${item.judge}`);
    lines.push(`   怎么写：${item.how}`);
    lines.push(`   照这样写：${item.example}`);
    lines.push(`   不许这样写：${item.failure}`);
    lines.push(
      item.code === null
        ? '   本地会查：构图词另有一套判定在查，这一条不重复列码。'
        : `   本地会查：${item.rule}`,
    );
    lines.push('');
  });
  lines.push(
    '七种都套不上，就按「时间痕迹」或「空间结构」写 —— 这两条最不挑题材；',
    '但写法必须是那一条的，不许退回「描述画面 → 抒情 → 升华」的三段式。',
  );
  return lines.join('\n');
}

/* ------------------------------ 本地判据 ------------------------------ */

/** 预告腔：把已经发生的事写成「下一秒就要」 */
const ANTICIPATION = /(即将|眼看就要|下一秒|正打算|正准备|马上就要)/;

/** 读心腔：替画面里的人想事情（画面里没有的东西） */
const OFF_CANVAS =
  /(心里想着|心里在想|心里其实|心想|大概在想|应该在想|回忆起|回想起|想起了|他知道|她明白|他明白|明白过来)/;

/** 解释腔：替画面解释因果与笑点 */
const CAUSAL_TELL =
  /(之所以|是因为|因为[^。！？]{0,15}所以|为了[^。！？]{0,8}才|有趣的是|有意思的是|巧合的是|恰好是|原来是)/;

/** 抽象审美词：用评价代替形状 */
const ABSTRACT_NOUN = /(秩序|韵律|张力|几何感|构图感|结构感|留白|极简|平衡感|节奏感)/;

/** 开头「地点 + 逗号 + 状态」：地点模板换了个壳 */
const PLACE_PREFIX =
  /^(?:在)?[\u4e00-\u9fa5]{1,6}(?:上|下|里|中|旁|边|口|前|后|外|内|顶|底|间|侧)[，,、]/;
/**
 * 「地点，X」里那个 X 是状态判断而不是具体物 —— 判据两条之一：
 * ① 带程度副词的状态（「风很大」「很安静」「特别暗」）；
 * ② 直接以状态词 / 天气词起头（「一片安静」「下了雨」「起雾」）。
 * 同理不许把「第三个桥墩上挂着一件雨衣」算进来：那句逗号后是具体物。
 */
const STATE_PHRASE =
  /^(?:[\u4e00-\u9fa5]{0,3}(?:很|挺|太|特别|格外|十分|非常|有些|有点儿)|一片|到处|全是|满是|安静|静悄悄|嘈杂|热闹|下了|下过|下着|飘着|刮着|起雾|亮着|暗着)/;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？…])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 一句里顿号超过三个 = 在清点画面 */
function looksLikeListing(sentence: string): boolean {
  return (sentence.match(/、/g) ?? []).length >= 3;
}

/** 第一句是不是「地点，状态」 */
export function opensWithPlaceState(story: string): boolean {
  const raw = splitSentences(story)[0] ?? '';
  // 引号是排版，不是句子的一部分：范例里带着「」时也要判得准
  const first = raw.replace(/^[「『"'（(]+/, '');
  if (!first) return false;
  const matched = PLACE_PREFIX.exec(first);
  if (!matched) return false;
  const rest = first.slice(matched[0].length);
  return STATE_PHRASE.test(rest);
}

/**
 * 跑一遍局面的失败特征。
 * 返回的每一条都已经带了 severity / message / suggestion，quality-gate 只做搬运。
 */
export function detectSituationFailures(story: string): SituationHit[] {
  const text = story.trim();
  if (!text) return [];
  const sentences = splitSentences(text);
  const hits: SituationHit[] = [];

  // 1) 开头「地点 + 状态」：只看第一句
  if (opensWithPlaceState(text)) {
    hits.push({
      code: 'STORY_PLACE_STATE_OPENING',
      severity: 'error',
      kind: 'trace',
      excerpt: sentences[0] ?? '',
      message: `开头是「地点 + 逗号 + 状态」（「${sentences[0] ?? ''}」），等于把时间模板换了个壳`,
      suggestion: '改成那个地点上具体有什么（「第三级台阶搁着一只白碗」），不要先报地点再下判断',
    });
  }

  // 2) 其余特征按句扫，同一句同一码只报一次
  const seen = new Set<string>();
  for (const sentence of sentences) {
    const push = (
      code: SituationFailureCode,
      kind: SituationKind,
      severity: 'error' | 'warn',
      message: string,
      suggestion: string,
    ): void => {
      const key = `${code}:${sentence}`;
      if (seen.has(key)) return;
      seen.add(key);
      hits.push({ code, severity, kind, excerpt: sentence, message, suggestion });
    };

    if (OFF_CANVAS.test(sentence)) {
      push(
        'STORY_OFF_CANVAS',
        'relation',
        'error',
        `替画面里的人想了事情（「${sentence}」），这是画面里没有的东西`,
        '只写看得见的位置与动作（「她的手离他的肩膀还有半尺」），心思留白',
      );
    }
    if (ANTICIPATION.test(sentence)) {
      push(
        'STORY_ANTICIPATION',
        'decisive',
        'warn',
        `把动作写成了预告（「${sentence}」），读者要的是已经发生的那一半`,
        '把「马上就要」换成已经落下去的那半截动作',
      );
    }
    if (CAUSAL_TELL.test(sentence)) {
      push(
        'STORY_CAUSAL_TELL',
        'coincidence',
        'warn',
        `替画面解释了因果或笑点（「${sentence}」）`,
        '把并排的两件事写出来就停，让读者自己对上，不要加「有趣的是」「之所以」',
      );
    }
    if (looksLikeListing(sentence)) {
      push(
        'STORY_LISTING',
        'still',
        'warn',
        `一句话里清点式罗列了好几样东西（「${sentence}」）`,
        '只留一样，把它和另一样的关系写出来，其余删掉',
      );
    }
    if (ABSTRACT_NOUN.test(sentence)) {
      push(
        'STORY_ABSTRACT_NOUN',
        'abstract',
        'warn',
        `用了抽象审美词代替具体形状（「${sentence}」）`,
        '换成方向、长短、颜色（「一条斜的压住三条横的」）',
      );
    }
  }

  return hits;
}

/** 这些码是不是「局面型」判定（quality-gate 汇总时用来分组与说明） */
export const SITUATION_CODES: SituationFailureCode[] = [
  'STORY_ANTICIPATION',
  'STORY_LISTING',
  'STORY_OFF_CANVAS',
  'STORY_CAUSAL_TELL',
  'STORY_PLACE_STATE_OPENING',
  'STORY_ABSTRACT_NOUN',
];
