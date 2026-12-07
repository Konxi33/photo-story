// src/types/domain.ts
// 领域模型：浏览器与服务端共用的纯类型，不含任何运行时依赖。

// 0.5.7：板块 id 定义在导出模块里，这里只用类型，避免运行时循环依赖。
import type { PhotoBlockId } from '@/lib/export/blocks';

export const DOMAIN_SCHEMA_VERSION = 1 as const;

export type PhotoStatus = 'idle' | 'processing' | 'success' | 'failed';
export type AnalysisSource = 'vision' | 'manual-description' | 'manual-edit';
export type ImageQuality = 'standard' | 'high' | 'ultra';
export type LayoutMode = 'compact' | 'loose';
export type AssetVariant = 'original' | 'preview' | 'ai' | 'doc';

/**
 * 标题命名法（0.9.0 从十种收成五种）。
 *
 * 用户的原话是「可以选择的标题生成手法太多了，我感觉都很死，直接浓缩精简一些」——
 * 十种里有一半（单词 / 引语 / 专名 / 尺度）落到模型手里都会滑成「四到十个字的描述短语」，
 * 选哪种都一样。现在只留五种**句法形状互不重叠**的写法：地名加时刻、处境、关系、临界点、无题编号。
 * 旧 id 的迁移映射在 src/config/styles.ts 的 normalizeTitleStyle 里。
 */
export type TitleStyle =
  | 'scene' // 地点与时刻（「青石桥，清晨五点」「1978，汉口」）—— 默认
  | 'state' // 处境（「绝望」「日间沉睡者」「最后一班」）
  | 'relation' // 关系与对立，两物并置（「乳汁与肌肉」「看与被看」）
  | 'moment' // 动作的临界点，短动宾（「离开栖息处」「最后一盏熄灭」）
  | 'symbol'; // 无题·编号（「无题 No.07」）

/** 叙事风格 */
export type NarrativeStyle =
  | 'essay' // 照片随笔
  | 'documentary' // 冷静纪实
  | 'prose-poem' // 散文诗
  | 'diary' // 日记体
  | 'terse'; // 短句硬朗

/** 故事字数档位 */
export type StoryLength = 'short' | 'medium' | 'long';

/**
 * 标题字数范围（0.8.2 补丁）。
 * max 是硬约束：清洗层一定会把标题截到这个数以内；
 * min 是给模型的要求，本地不硬撑——一个词的写法本来就可能只有一两个字。
 */
export interface TitleRange {
  min: number;
  max: number;
}

/** 生成风格选项（随请求下发，不落库到项目） */
export interface AnalyzeStyleOptions {
  titleStyle?: TitleStyle;
  titleRange?: TitleRange;
  narrativeStyle?: NarrativeStyle;
  storyLength?: StoryLength;
  /** 同批次已用标题，要求模型避开重复 */
  existingTitles?: string[];
  /**
   * 0.5.7：这一页最终会印成什么样（由导出板块推导）。
   * 文案要跟着版面走 —— 极简画册只有一行图注，就不该产出 200 字正文。
   */
  pageHint?: string;
  /**
   * 0.9.2（v17）：这一批前面几张已经用掉的起手方式，折成一句约束随本张下发。
   *
   * 由 `src/lib/ai/batch-context.ts` 的 `buildBatchContextHint()` 生成，
   * 由 `src/lib/ai/client-queue.ts` 在每张之前按已完成的正文现数。
   * 不传时提示词与 v16 逐字相同（见 `buildAnalyzePrompt`）。
   */
  batchHint?: string;
  /**
   * 0.9.4（v18）：是否追加「正文节奏」规则块（句子怎么排、长短怎么错开、静物怎么写时间）。
   *
   * 批量生成时由 `src/lib/ai/client-queue.ts` 打开；单张重写时不传，
   * 提示词与 v17 **逐字节相同**（见 `buildAnalyzePrompt` 的约定）。
   */
  rhythmRules?: boolean;
}


export type PhotoErrorCode =
  | 'UPLOAD_FAILED'
  | 'IMAGE_UNSUPPORTED'
  | 'IMAGE_TOO_LARGE'
  | 'NO_VISION_SUPPORT'
  | 'AI_AUTH'
  | 'AI_RATE_LIMIT'
  | 'AI_TIMEOUT'
  | 'AI_HTTP'
  | 'JSON_PARSE'
  | 'SCHEMA_INVALID'
  | 'NETWORK'
  | 'INTERRUPTED'
  | 'CONFIG_MISSING'
  | 'DB_UNAVAILABLE'
  | 'EXPORT_FAILED'
  | 'UNKNOWN';

export interface Technique {
  composition: string;
  lighting: string;
  color: string;
  lens: string;
  post: string;
}

/** 0.3.1：拍摄参数（模型推断，可编辑） */
export interface ShootingParams {
  /** 等效焦段，例如 23mm */
  focalLength: string;
  /** 光圈，例如 f/1.8 */
  aperture: string;
  /** 快门，例如 1/125s */
  shutter: string;
  /** 感光度，例如 ISO 100 */
  iso: string;
  /** 调色风格，例如 徕卡经典 · 低饱和偏冷 */
  colorGrade: string;
}

export interface PhotoAnalysis {
  title: string;
  story: string;
  technique: Technique;
  tags: string[];
  mood: string;
  alt: string;
  /** 0.3.1 新增（旧数据可缺失） */
  params?: ShootingParams;
  /** 为什么好看：2–3 条短句 */
  whyGood?: string[];
  /** 提升建议：1–2 条 */
  improve?: string[];
  /** 模仿建议：1–2 条 */
  imitate?: string[];
  /** 0.3.2 评分与优化建议 */
  score?: PhotoScore;
  scoreAdvice?: string[];
}

/** 0.3.2：评分小项（0–100，保留一位小数） */
export interface ScoreBreakdown {
  composition: number;
  lighting: number;
  color: number;
  subject: number;
  timing: number;
  technique: number;
}

/** 0.3.2：100 分制评分 */
export interface PhotoScore {
  overall: number;
  breakdown: ScoreBreakdown;
}

export interface AnalysisMeta {
  model: string;
  promptVersion: string;
  temperature: number;
  source: AnalysisSource;
  createdAt: number;
  updatedAt: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
  warnings?: string[];
}

export interface PhotoError {
  code: PhotoErrorCode;
  message: string;
  raw?: string;
  attempts?: number;
  retryable: boolean;
  at: number;
}

export interface Photo {
  id: string;
  projectId: string;
  order: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  width: number;
  height: number;
  status: PhotoStatus;
  selected: boolean;
  isEdited: boolean;
  analysis?: PhotoAnalysis;
  meta?: AnalysisMeta;
  error?: PhotoError;
  createdAt: number;
  updatedAt: number;
  /** 0.4.2：完整拍摄参数（相机/镜头/光圈/快门/ISO/焦距） */
  exif?: import('@/lib/image/exif').ExifInfo;
  /** 0.3.1：拍摄时间（EXIF DateTimeOriginal，读不到时用文件修改时间） */
  takenAt?: number;
  /** 0.5.6：软删除时间戳。有值即在回收站里，列表/导出/统计默认都不再算它。 */
  deletedAt?: number;
}

export type PhotoAnalysisPatch = Partial<Omit<PhotoAnalysis, 'technique'>> & {
  technique?: Partial<Technique>;
};

export interface ExportSettings {
  includeCover: boolean;
  coverPhotoId?: string;
  includeOverview: boolean;
  includeStory: boolean;
  includeTechnique: boolean;
  includeTags: boolean;
  includeMood: boolean;
  includeAlt: boolean;
  pageBreakPerPhoto: boolean;
  layout: LayoutMode;
  imageQuality: ImageQuality;
  overviewColumns: 2 | 3;
  includeSkipped: boolean;
  showHeader: boolean;
  /** 0.3.0 新增：更多排版自定义 */
  orientation: 'portrait' | 'landscape';
  margins: 'narrow' | 'normal' | 'wide';
  bodyColumns: 1 | 2;
  lineSpacing: 1.4 | 1.6 | 1.8;
  showIndex: boolean;
  /** 0.5.4：面向打印的纸张与装订*/
  paperSize: 'a4' | 'a5';
  /** 装订线宽度（cm），左侧额外留白 */
  gutter: 0 | 0.5 | 1;
  /** 图片下方是否印一行器材与曝光参数 */
  captionUnderImage: boolean;
  /**
   * 0.5.5：图注写什么。
   *   title —— 编号 + 标题（摄影集常规做法，参数移进书末技术附录）
   *   param —— 编号 + 器材参数（技术流画册）
   *   both  —— 编号 + 标题 + 参数（信息最全，但一行偏长）
   */
  captionStyle: 'title' | 'param' | 'both';
  /**
   * 0.5.4：是否印「参数表 + 评分卡 + 三块建议」这一整块解读内容。
   * 默认关掉 —— 它占掉整页一半高度，开着的话图只能缩到 6~8cm，
   * 打印出来像图表报告；关掉后每页一张大图，才像摄影集。
   */
  includeScoreDetail: boolean;
  /**
   * 0.8.1：末尾补 1–3 页空白，把整本书凑成 4 的倍数。
   * 印刷厂一张纸正反印 4 面，页数不是倍数时最后一叠会空出半张。
   */
  padSignature?: boolean;
  /** 0.3.1：相框与水印 */
  frame: FrameStyle;
  watermark: boolean;
  watermarkText?: string;
  watermarkAuthor?: string;
  /**
   * 0.5.7：照片页里各板块的顺序（用户拖出来的就是它）。
   * 不填时由旧的布尔开关推导（见 src/lib/export/blocks.ts 的 resolveBlocks），
   * 所以老项目升级上来版式不会变。
   */
  blocks?: PhotoBlockId[];
  /** 0.5.7：上次套用的模板 id，UI 用来显示「当前是摄影集模板」 */
  templateId?: string;
  /**
   * 0.6.0：一页照片的「积木排版」（12 列 × 24 行的网格）。
   * 有它就按它画，没有则由 blocks/旧开关推导成竖排（老项目升级版式不变）。
   * 名字避开了 layout（那是排版密度 compact/loose）。
   */
  grid?: import('@/lib/export/layout').PageLayout;
  /**
   * 这一次导出要不要按 grid 画（默认 true）。用户在导出对话框里关掉
   * 「按排版台的位置印」时写 false——grid 本身仍保留，不会被清掉。
   */
  useGrid?: boolean;
  /**
   * 0.6.4：这一次导出要不要按排版台的画布印。
   * 与 useGrid 分开是因为 0.6.1–0.6.3 期间导出对话框会把 useGrid 写成 true 存进项目，
   * 老项目升级上来就被它劫持、永远看不到新版式。所以要退出积木版必须由
   * 用户这一次显式打开（或排版台按保存时写入 true）。
   */
  useCanvas?: boolean;
  /** 0.6.3：正文字体（宋体/楷体/仿宋/黑体），PDF 与 Word 共用同一个定义 */
  bodyFont?: 'song' | 'hei' | 'kai' | 'fang' | 'deng' | 'zhongsong' | 'simhei' | 'yuanyuan';
  /**
   * 0.8.8：标题字体（书名/章名/照片标题）。不填跟微软雅黑（画册最常见的层级对比：
   * 标题无衬线、正文衬线）。选「和正文一样」就是把 headFont 设成同一个值。
   */
  headFont?: 'song' | 'hei' | 'kai' | 'fang' | 'deng' | 'zhongsong' | 'simhei' | 'yuanyuan';
  /** 0.6.3：纸面底色（纯白/米白/浅灰/墨黑） */
  paper?: 'white' | 'ivory' | 'gray' | 'night';
  /** 0.6.3：卷首语标题（默认「写在前面」） */
  prefaceTitle?: string;
  /** 0.6.3：卷首语正文，留空就不印这一页 */
  preface?: string;
  /** 0.6.3：后记，留空就不印 */
  afterword?: string;
  /**
   * 0.6.4：版式预设。
   *   album   —— 极简画册（大图 + 小字，图片居中）
   *   essay   —— 文艺随笔（图小字多、留白衬底、一点赭色）
   *   archive —— 技术档案（参数与手法双列小字、图带细边）
   * 不填等于 album，老项目升级上来版面直接变好看，但内容不变。
   */
  pageStyle?: 'album' | 'essay' | 'archive';
  /** 0.6.4：照片圆角（mm）。画册惯例是 0，商业画册可以给 2–4mm */
  photoRadius?: number;
  /**
   * 0.8.3：封面上要不要印导出日期。
   * 打印/送人的册子常常不想让「2026 年 11 月 28 日」占据封面（用户明确要求可选）。
   * 不填 = 印（保持老行为）。
   */
  showDate?: boolean;
  /**
   * 0.8.7：PPT 版式（以前写死「图左文右」，用户说「PPT 固定排版不能自定义」）。
   *   split   —— 图左、文右（横排讲解稿，默认）
   *   stacked —— 图占上半、文字带在下（竖构图照片不被裁）
   *   full    —— 整页大图，标题与一行说明压在左下（放映用，像画册跨页）
   */
  /** 0.8.8：'book' = 跟着排版台 · PPT 摆的版面前排；其余三条是固定快捷版式 */
  pptLayout?: 'book' | 'split' | 'stacked' | 'full';
  /** 0.8.7：PPT 画幅。wide = 16:9（默认），standard = 4:3（老投影仪/打印讲义） */
  pptAspect?: 'wide' | 'standard';
  /**
   * 0.9.1：PPT 动效档位 —— 让导出的 PPT 真能当幻灯片放映，而不是一堆静态页。
   *   none      不动（和 0.9.0 一样）
   *   subtle    克制：每页淡入 + 照片缓慢推近 + 文字分步淡入（默认）
   *   cinematic 电影感：转场更慢、推近幅度更大、偶尔推入换气
   */
  pptMotion?: 'none' | 'subtle' | 'cinematic';
  /** 0.9.1：自动放映时每页停留秒数。0 或不填 = 手动点（PPT 里按 F5 手动翻） */
  pptAutoAdvanceSec?: number;
  /** 0.9.1：放映到最后一页后循环回第一页（展台 / 循环播放用） */
  pptLoop?: boolean;
  /**
   * 0.8.8：每种导出格式各存一份「书的版面」（版式气质 + 积木画布 + 封面 + 总览页）。
   * PDF / Word 是 A4 竖版 12×24 网格；PPT 是 16:9 横版 16×9 网格，所以必须分开存 ——
   * 这正是「给 Word 和 PPT 各做一个排版台」的意思。
   * 不填时由 `resolveEdition(settings, format)` 从老设置推一份，老项目升级后版面不变。
   */
  editions?: Partial<Record<'pdf' | 'word' | 'ppt', import('@/lib/export/edition').BookEdition>>;
  /**
   * 0.9.0：导出文件名模板，支持 {项目名} {日期} {格式} {张数}。
   * 不填用默认「{项目名}_{日期}」（见 src/lib/export/file-name.ts）。
   * 放在设置里而不是 app:settings，是为了「方案」能各自带一套命名习惯。
   */
  fileNameTemplate?: string;
}

/** 相框样式 */
export type FrameStyle = 'none' | 'white' | 'leica' | 'film';

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  coverPhotoId?: string;
  exportSettings: ExportSettings;
  schemaVersion: number;
}

export interface AppSettings {
  lastExportSettings?: ExportSettings;
  concurrency: number;
  timeoutMs: number;
  maxRetries: number;
  aiImageMaxEdge: number;
  previewMaxEdge: number;
  storageNoticeDismissed: boolean;

  /** 0.3.0：生成风格默认值 */
  titleStyle?: TitleStyle;
  /** 0.8.2 补丁：标题字数范围（设置里可自定义） */
  titleRange?: TitleRange;
  narrativeStyle?: NarrativeStyle;
  storyLength?: StoryLength;

  /**
   * 0.3.0：外观与照片墙
   * 1.0.0.1：`theme` 以前是四处散落的中文字面量，且没有任何 CSS 消费。
   * 现在收成具名类型 BackgroundTheme，由 applyAppearance 落到 <html data-bg>。
   */
  theme?: BackgroundTheme;
  backgroundBlur?: number; // 0-24 px
  animations?: boolean;
  wallColumns?: 2 | 3 | 4 | 5;
  wallView?: 'grid' | 'wall';

  /** 0.3.0：上传策略 */
  compressOnUpload?: boolean;
  keepOriginal?: boolean;

  /** 0.3.1：外观与照片库 */
  darkMode?: boolean;
  glass?: boolean;
  /** 0.3.4：主题模式（跟随系统 / 浅色 / 深色） */
  themeMode?: ThemeMode;
  /** 0.3.4：字体方案 */
  fontFamily?: FontFamily;
  hoverLift?: boolean;
  gallerySort?: 'added' | 'taken';
  gallerySortDir?: 'asc' | 'desc';
  galleryColumns?: 3 | 4 | 5 | 6;
  /** 0.3.6：照片库是否显示日期分组 */
  galleryShowDates?: boolean;
  /** 0.3.6：左侧功能栏模式 */
  sidebarMode?: 'always' | 'hover';
  /** 0.4.0：常驻模式下折叠为图标栏 */
  sidebarCollapsed?: boolean;
  /** 0.4.0：评分引擎，ai=模型主观，local=本地像素 */
  scoreEngine?: 'ai' | 'local';
  defaultFrame?: FrameStyle;
  /** 0.3.2：玻璃模糊强度（px） */
  glassBlur?: number;
  /** 0.5.4：固定的导出目录（空 = 每次导出由系统询问位置） */
  exportDir?: string;
  /** 0.5.4：导出完成后是否在资源管理器中选中文件 */
  revealAfterExport?: boolean;
  /** 0.6.1：打开软件先落在哪一页（home = 主菜单，projects = 项目，keep = 上次的页面） */
  startPage?: 'home' | 'projects' | 'keep';
  /** 0.6.1：排版台新建版式时的默认模板 id（见 layout.ts 的 LAYOUT_PRESETS） */
  defaultLayoutPreset?: string;
  /** 0.5.7：启动时是否自动检查新版本（默认开） */
  autoCheckUpdates?: boolean;
  /** 0.8.0：动效偏好（档位 + 分区域开关），见 src/lib/motion-prefs.ts */
  motion?: MotionSettings;
  /**
   * 0.8.9：导出完成后自动体检。
   * 打出来的稿子先用本地几何规则量一遍（压出页边 / 重叠 / 截字 / 空白页 / 版心太空），
   * 确认有硬伤就把量出来的数字交给模型判一次「能不能交出去」，并把问题列给用户看。
   * 关掉后不量也不调模型。
   */
  exportAudit?: boolean;

  /* ------------------------------------------------------------------ *
   * 0.9.2：界面 / 交互偏好
   * 这些字段由 src/lib/ui-prefs.ts 落成 <html data-*> 属性，
   * CSS 侧的选择器约定见该文件顶部注释。老数据缺字段时按
   * DEFAULT_APP_SETTINGS 回退（mergeAppSettings 负责合并）。
   * ------------------------------------------------------------------ */

  /** 0.9.2：界面密度（操作行高、卡片内边距）→ data-density */
  uiDensity?: UiDensity;
  /** 0.9.2：侧栏滚动条（随滚动浮现 / 一直显示）→ data-rail-scrollbar */
  railScrollbar?: RailScrollbar;
  /** 0.9.2：侧栏宽度（窄 / 标准 / 宽）→ data-rail-width */
  railWidth?: RailWidth;
  /** 0.9.2：滚动时自动隐藏顶栏（默认关）→ data-auto-hide-header */
  autoHideHeader?: boolean;
  /** 0.9.2：圆角强度（柔和 / 标准 / 锋利）→ data-corner */
  cornerStyle?: CornerStyle;
  /** 0.9.2：照片墙悬停放大（默认开）→ data-wall-hover-zoom */
  wallHoverZoom?: boolean;
  /** 0.9.2：照片库单击行为（打开编辑 / 仅选中）→ data-photo-click */
  photoClickAction?: PhotoClickAction;
}

/** 0.9.2：界面密度，宽松 = 行更高留白更多 */
export type UiDensity = 'relaxed' | 'normal' | 'compact';

/** 0.9.2：侧栏滚动条显示策略 */
export type RailScrollbar = 'auto' | 'always';

/** 0.9.2：侧栏宽度档位 */
export type RailWidth = 'narrow' | 'normal' | 'wide';

/** 0.9.2：圆角强度档位 */
export type CornerStyle = 'soft' | 'normal' | 'sharp';

/** 0.9.2：照片库单击行为 */
export type PhotoClickAction = 'edit' | 'select';

/** AI 服务商预设 */
export type AiProvider = 'deepseek' | 'zhipu' | 'custom';

/** 推理强度：off 最省，high 最准 */
export type ReasoningLevel = 'off' | 'low' | 'high';

/** 图片细节：low 缩到 512（省 token），high 保留原图 */
export type ImageDetailLevel = 'low' | 'high';

/** 0.3.4：主题模式 */
export type ThemeMode = 'system' | 'light' | 'dark';

/**
 * 1.0.0.1：背景色调（设置 → 外观 → 背景主题）。
 * 以前这四项只写进 kv，CSS 里没人读，属于「点了没反应」。
 * 现在落在 <html data-bg>，覆盖纸色、卡片色与两团背景柔光。
 */
export type BackgroundTheme = 'paper' | 'warm' | 'cool' | 'dark';

/** 0.3.4：字体方案 */
export type FontFamily = 'round' | 'system' | 'song';

/** 0.8.0：动效档位 */
export type MotionLevel = 'full' | 'normal' | 'minimal' | 'off';

/** 0.8.0：可以单独开关的动效区域 */
export type MotionRegion = 'page' | 'cards' | 'wall' | 'sidebar' | 'dialogs' | 'numbers' | 'background';

/** 0.8.0：动效偏好 */
export interface MotionSettings {
  level: MotionLevel;
  regions: Record<MotionRegion, boolean>;
}

export interface AiConfigPublic {
  provider: AiProvider;
  baseURL: string;
  model: string;
  temperature: number;
  maxTokens: number;
  visionEnabled: boolean;
  reasoning: ReasoningLevel;
  imageDetail: ImageDetailLevel;
  hasKey: boolean;
  keyHint: string | null;
  keySource: 'file' | 'env' | 'builtin' | 'none';
  updatedAt: number;
}

export type ImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type ResponseFormatMode = 'json_schema' | 'json_object' | 'text';

export interface AnalyzeRequest {
  photoId: string;
  imageBase64?: string;
  mimeType?: ImageMimeType;
  userDescription?: string;
  promptVersion?: string;
  /** 0.3.0：风格与去重信息 */
  style?: AnalyzeStyleOptions;
}

export interface AnalyzeUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AnalyzeResponseMeta {
  model: string;
  promptVersion: string;
  temperature: number;
  latencyMs: number;
  responseFormat: ResponseFormatMode;
  warnings: string[];
}

export interface AnalyzeResponse {
  ok: true;
  analysis: PhotoAnalysis;
  meta: AnalyzeResponseMeta;
  usage?: AnalyzeUsage;
}

export interface AnalyzeErrorResponse {
  ok: false;
  error: PhotoError;
}

export type AnalyzeResult = AnalyzeResponse | AnalyzeErrorResponse;

/** 0.3.2：只要评分的响应 */
export interface ScoreResponse {
  ok: true;
  score: PhotoScore;
  scoreAdvice: string[];
  meta: AnalyzeResponseMeta;
  usage?: AnalyzeUsage;
}

export type ScoreResult = ScoreResponse | AnalyzeErrorResponse;

export interface SettingsUpdateRequest {
  provider?: AiProvider;
  baseURL?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  visionEnabled?: boolean;
  reasoning?: ReasoningLevel;
  imageDetail?: ImageDetailLevel;
  apiKey?: string;
}

export interface SettingsTestResponse {
  ok: boolean;
  latencyMs?: number;
  model?: string;
  message?: string;
}

export type UploadStage = 'decoding' | 'deriving' | 'persisting' | 'done' | 'failed';

export interface UploadTask {
  id: string;
  fileName: string;
  stage: UploadStage;
  progress: number;
  error?: PhotoError;
}

export interface BatchRunSummary {
  total: number;
  succeeded: number;
  failed: number;
  canceled: number;
  skipped: number;
  startedAt: number;
  finishedAt: number;
}

export type BatchRunStatus = 'idle' | 'running' | 'stopping' | 'finished';

export interface BatchRunState {
  status: BatchRunStatus;
  done: number;
  total: number;
  summary?: BatchRunSummary;
}

export type ExportStage =
  | 'collecting'
  | 'encoding'
  | 'rendering'
  | 'packing'
  | 'done'
  | 'failed';

export interface ExportProgress {
  stage: ExportStage;
  current: number;
  total: number;
  message: string;
  detail?: string;
}

export interface ExportError {
  code: PhotoErrorCode;
  message: string;
  raw?: string;
}

/* ------------------------- 0.8.9：导出体检 ------------------------- */

/** AI 对一份导出稿的判定 */
export type ExportAuditVerdict = 'print_ready' | 'needs_touchup' | 'broken';

export interface ExportAuditIssue {
  level: 'bad' | 'warn';
  /** 第几页（1 起）；不填表示整份文档 */
  page?: number;
  message: string;
}

export interface ExportAuditResult {
  verdict: ExportAuditVerdict;
  summary: string;
  issues: ExportAuditIssue[];
  /** 具体怎么改，按影响排序 */
  fixes: string[];
  meta: {
    model: string;
    promptVersion: string;
    latencyMs: number;
    responseFormat: ResponseFormatMode;
  };
  usage?: AnalyzeUsage;
}

export interface ExportResult {
  ok: boolean;
  fileName?: string;
  bytes?: number;
  photoCount?: number;
  durationMs?: number;
  skippedCount?: number;
  downgraded?: boolean;
  /** 0.5.4：固定导出目录下保存的完整路径（Desktop 才有） */
  filePath?: string;
  /**
   * 0.9.0：指定目录写失败、回退成浏览器下载时的原因。
   * 非空就意味着文件不在用户选的那个文件夹里 —— 对话框必须说清楚它落在哪。
   */
  failedReason?: string;
  error?: ExportError;
}

export type ExportTaskStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface ExportTaskState {
  status: ExportTaskStatus;
  progress: ExportProgress | null;
  result?: ExportResult;
}

export interface AssetRecord {
  /** \`\${photoId}:\${variant}\` */
  key: string;
  photoId: string;
  variant: AssetVariant;
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  createdAt: number;
  coverPhotoId?: string;
  photoCount: number;
  successCount: number;
  failedCount: number;
}

export interface StorageUsage {
  usage: number;
  quota: number;
  persisted: boolean;
}

export interface ProjectBackup {
  kind: 'photo-story-backup';
  schemaVersion: number;
  exportedAt: number;
  project: Project;
  photos: Array<{
    photo: Photo;
    assets: Partial<Record<AssetVariant, { mime: string; base64: string }>>;
  }>;
}
