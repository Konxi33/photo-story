// src/components/workbench/ExportDialog.tsx
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  rectSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  FileText,
  FolderOpen,
  GripVertical,
  LayoutTemplate,
  Loader2,
  ChevronDown,
  Minus,
  Plus,
  Presentation,
  Printer,
  ScanLine,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ProjectRepository, KvRepository } from '@/lib/db';
import { STORAGE_KEY_APP_SETTINGS } from '@/config/app';
import { ExportAuditSheet } from '@/components/workbench/ExportAuditSheet';
import type { ExportAuditReport } from '@/lib/export/audit';
import { readBook } from '@/lib/book/store';
import { padForBook } from '@/lib/book/signature';
import { PAGE_STYLES } from '@/lib/export/typography';
import { StylePreview } from '@/components/workbench/style-preview';
import { clearImageCache, exportToDocx, exportToPdf, exportToPptx } from '@/lib/export';
import {
  BLOCKS,
  BLOCK_MAP,
  DEFAULT_BLOCKS,
  TEMPLATES,
  applyBlocks,
  getTemplate,
  planPhotoPage,
  resolveBlocks,
  type PhotoBlockId,
} from '@/lib/export/blocks';
import {
  BODY_FONT_OPTIONS,
  DEFAULT_HEAD_FONT,
  PAPER_TINY_OPTIONS,
  type BookBodyFont,
  type PaperTintId,
} from '@/lib/export/bookStyle';
import { exportContentCm, exportContentHeightCm } from '@/lib/export/metrics';
import { DEFAULT_MOTION_LEVEL, type PptMotionLevel } from '@/lib/export/pptx-motion';
import { planLayoutPage, type PageLayout } from '@/lib/export/layout';
import Link from 'next/link';
import { ROUTES } from '@/config/app';
import { FRAME_PRESETS } from '@/lib/export/frame';
import {
  applyPreset,
  listPresets,
  removePreset,
  renamePreset,
  savePreset,
  togglePinPreset,
  type ExportPreset,
} from '@/lib/export/presets';
import {
  readExportDir,
  readRevealAfterExport,
  revealFile,
  writeExportDir,
} from '@/lib/export/output';
// 0.9.0：导出体验四件事 —— 方案、预检、历史、文件名模板
import { ExportPresetBar } from '@/components/workbench/ExportPresetBar';
import { ExportPreflight } from '@/components/workbench/ExportPreflight';
import { ExportHistoryList } from '@/components/workbench/ExportHistoryList';
import { ExportProgressPanel } from '@/components/workbench/ExportProgress';
import {
  DEFAULT_FILE_NAME_TEMPLATE,
  FILE_NAME_TOKENS,
  FORMAT_LABEL,
  renderFileName,
} from '@/lib/export/file-name';
import {
  appendHistory,
  clearHistory,
  readHistory,
  type ExportHistoryEntry,
} from '@/lib/export/history';
import { blockHint, runPreflight, type PreflightItem } from '@/lib/export/preflight';
import { FORMAT_TEXT, exportQueue, readLastChoice, writeLastChoice } from '@/lib/export/last-used';
import { cn, formatBytes, formatDuration } from '@/lib/utils';
import type {
  AppSettings,
  ExportProgress,
  ExportSettings,
  ExportStage,
  FrameStyle,
  ImageQuality,
  LayoutMode,
  Photo,
  Project,
} from '@/types/domain';

/** 0.8.8：PPT 版式 —— book 跟着排版台，其余三条是固定快捷版式 */
type PptLayoutChoice = 'book' | 'split' | 'stacked' | 'full';

type Format = 'docx' | 'pptx' | 'pdf';

const FORMATS: { id: Format; label: string; desc: string; icon: typeof FileText }[] = [
  { id: 'docx', label: 'Word', desc: '.docx 可继续编辑', icon: FileText },
  { id: 'pptx', label: 'PPT', desc: '.pptx 一页一张', icon: Presentation },
  { id: 'pdf', label: 'PDF', desc: '.pdf 适合打印', icon: Printer },
];

/** 0.9.0：一次导出里某个格式的结果（多格式串行导出时逐条显示） */
interface RunResult {
  format: Format;
  ok: boolean;
  fileName: string;
  /** 固定目录写入成功后的真实路径 */
  filePath?: string;
  /** 指定目录写不进去、回退成下载时的原因 */
  failedReason?: string;
  /** 回退成下载时文件真正落在的地方（下载目录 + 文件名） */
  downloadPath?: string;
  pages?: number;
  bytes?: number;
  error?: string;
  /** 用户在保存框里点了取消 —— 不算失败，也不再继续下一个格式 */
  canceled?: boolean;
  /** 浏览器里没有桌面 PDF 能力时退回打印窗口 */
  fallback?: boolean;
  /** 这一项的体检单（只有 PDF 会在全部导完后弹） */
  report?: ExportAuditReport;
}

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: Project;
  photos: Photo[];
  selectedPhotos: Photo[];
}

export function ExportDialog({
  open,
  onOpenChange,
  project,
  photos,
  selectedPhotos,
}: ExportDialogProps) {
  const router = useRouter();
  const [format, setFormat] = useState<Format>('docx');

  const [showAdvanced, setShowAdvanced] = useState(false);
  // 0.8.8：清单默认收起 —— 一屏放得下的才是好面板，想改顺序再展开
  const [showBlocks, setShowBlocks] = useState(false);
  const [includeCover, setIncludeCover] = useState(true);
  const [includeOverview, setIncludeOverview] = useState(true);
  const [pageBreakPerPhoto, setPageBreakPerPhoto] = useState(true);
  const [layout, setLayout] = useState<LayoutMode>('compact');
  const [imageQuality, setImageQuality] = useState<ImageQuality>('high');
  const [overviewColumns, setOverviewColumns] = useState<'2' | '3'>('3');

  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [margins, setMargins] = useState<'narrow' | 'normal' | 'wide'>('normal');
  const [bodyColumns, setBodyColumns] = useState<'1' | '2'>('1');
  const [lineSpacing, setLineSpacing] = useState<'1.4' | '1.6' | '1.8'>('1.6');
  const [showIndex, setShowIndex] = useState(true);

  // 0.5.4 打印向：纸张 / 装订线 / 图下参数行
  const [paperSize, setPaperSize] = useState<'a4' | 'a5'>('a4');
  const [gutter, setGutter] = useState<'0' | '0.5' | '1'>('0');
  const [captionUnderImage, setCaptionUnderImage] = useState(true);
  // 0.5.5：图注写什么 —— 摄影集默认只写编号 + 标题，参数进书末技术附录
  const [captionStyle, setCaptionStyle] = useState<'title' | 'param' | 'both'>('title');
  const [includeScoreDetail, setIncludeScoreDetail] = useState(false);
  /** 0.8.1：末尾补白页，把页数凑成 4 的倍数（印刷厂按印张装订） */
  const [padSignature, setPadSignature] = useState(false);

  // 0.6.3：整本书的「字」与「纸」——字体、纸色、卷首语、后记
  const [bodyFont, setBodyFont] = useState<BookBodyFont>('song');
  // 0.8.8：标题字体单独可调（封面书名/章节标题/照片标题）
  const [headFont, setHeadFont] = useState<BookBodyFont>(DEFAULT_HEAD_FONT);
  // 0.8.8：字体与纸面默认收起（摘要里显示当前选择），常用项一屏放得下
  const [showLook, setShowLook] = useState(false);
  const bodyFontLabel = BODY_FONT_OPTIONS.find((f) => f.id === bodyFont)?.label ?? '宋体';
  const headFontLabel = BODY_FONT_OPTIONS.find((f) => f.id === headFont)?.label ?? '微软雅黑';
  const [paper, setPaper] = useState<PaperTintId>('white');
  // 0.8.7：PPT 版式与画幅（以前写死「图左文右、16:9」）
  // 0.8.8：默认 book —— 跟着「排版台 · PPT」摆的版面前排，三条固定版式留作快捷方式
  const [pptLayout, setPptLayout] = useState<PptLayoutChoice>('book');
  const [pptAspect, setPptAspect] = useState<'wide' | 'standard'>('wide');
  // 0.9.1：PPT 动效 —— 让导出的 PPT 能直接按 F5 放映，不用再手动加动画
  const [pptMotion, setPptMotion] = useState<PptMotionLevel>(DEFAULT_MOTION_LEVEL);
  /** 每页停留秒数，'0' = 不自动翻页 */
  const [pptAutoAdvance, setPptAutoAdvance] = useState<string>('0');
  const [pptLoop, setPptLoop] = useState(false);
  // 0.6.4：版式预设与照片圆角
  const [pageStyleId, setPageStyleId] = useState<'album' | 'essay' | 'archive'>('album');
  const [photoRadius, setPhotoRadius] = useState<0 | 2 | 4>(0);
  /** 0.8.3：封面上要不要印导出日期（送人的册子常常不想让日期占住封面） */
  const [showDate, setShowDate] = useState(true);
  const [prefaceTitle, setPrefaceTitle] = useState('');
  const [preface, setPreface] = useState('');
  const [afterword, setAfterword] = useState('');

  // 0.5.7：这一页印哪些板块、按什么顺序 —— 用户拖出来的就是它
  const [blocks, setBlocks] = useState<PhotoBlockId[]>(DEFAULT_BLOCKS);
  const [templateId, setTemplateId] = useState('');

  // 0.6.0：排版台摆好的位置。有它就以画布为准，下面的顺序只在关掉它时才生效。
  const [studioGrid, setStudioGrid] = useState<PageLayout | null>(null);
  const [useStudio, setUseStudio] = useState(false);

  // 0.5.6：导出预设——把一整套排版选项存成「方案」，换项目也能一键套用
  const [presets, setPresets] = useState<ExportPreset[]>([]);
  const [presetId, setPresetId] = useState('');

  // 0.9.0：同时导出（格式仍可单选，勾上就串行多导几个）
  const [also, setAlso] = useState<Format[]>([]);
  /** 0.9.0：文件名模板 —— 实时预览最终文件名 */
  const [fileNameTemplate, setFileNameTemplate] = useState(DEFAULT_FILE_NAME_TEMPLATE);
  /** 0.9.0：这一次导出里每个格式的结果，失败时留在面板上可重试 */
  const [results, setResults] = useState<RunResult[]>([]);
  const [history, setHistory] = useState<ExportHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);
  /** 用户点过「忽略」的预检项（只对本次面板有效） */
  const [ignoredChecks, setIgnoredChecks] = useState<string[]>([]);
  /** 正在导出第几个（多格式串行时用来写「第 2/3 个」） */
  const [runStep, setRunStep] = useState<{ index: number; total: number; format: Format } | null>(null);
  /** 上次往当前导出目录写失败的原因（没有就说明没失败过） */
  const [dirIssue, setDirIssue] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  /** 0.9.2：导出耗时 —— 印前等待最难受的是「不知道还要多久」，给个真实秒数比转圈稳 */
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  /** 上一次导出实际花掉的毫秒数（面板关掉后 elapsed 归零，总结条要留住这个数） */
  const [lastRunMs, setLastRunMs] = useState(0);

  // 0.8.9：导出体检 —— 导完立刻量版面，再让模型看一眼
  const [auditReport, setAuditReport] = useState<ExportAuditReport | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditFileName, setAuditFileName] = useState<string | undefined>(undefined);
  const [auditFilePath, setAuditFilePath] = useState<string | undefined>(undefined);
  const [auditEnabled, setAuditEnabled] = useState(true);

  // 0.3.1 相框与水印
  const [frame, setFrame] = useState<FrameStyle>('none');
  /**
   * 1.0.0.1：设置页的「导出默认相框」。
   * 以前这一项存了却没人读，导出面板永远从「无边框」开局。
   * 打开面板时先读进 ref，再灌表单 —— 存档里显式选过相框（s.frame 有值）仍以存档为准。
   */
  const defaultFrameRef = useRef<FrameStyle>('none');
  const [watermark, setWatermark] = useState(false);
  const [watermarkText, setWatermarkText] = useState('Xiaomi 14 Ultra');
  const [watermarkAuthor, setWatermarkAuthor] = useState('');
  const [chapterCount, setChapterCount] = useState(0);
  // 0.5.4：PDF 版也要按编排分章，所以整份章节结构都留着（不只是数量）
  const [chapters, setChapters] = useState<
    { id: string; title: string; note: string; photoIds: string[] }[]
  >([]);

  // 0.5.4：固定的导出目录（设置页里配一次，之后导出不再问位置）
  const [outputDir, setOutputDir] = useState('');
  const [revealAfter, setRevealAfter] = useState(true);

  // 0.5.6：印前提示用的暗部统计（只看有评分、且光线分偏低的照片）
  const darkPhotos = useMemo(
    () =>
      selectedPhotos.filter((photo) => {
        const lighting = photo.analysis?.score?.breakdown?.lighting;
        return typeof lighting === 'number' && lighting > 0 && lighting < 70;
      }),
    [selectedPhotos],
  );

  // 0.6.1：印刷账 —— 一张纸两面的书，页数得取 4 的倍数才好装订成帖
  const pageEstimate = useMemo(() => {
    if (selectedPhotos.length === 0) return null;
    const picked = new Set(selectedPhotos.map((photo) => photo.id));
    const openers = chapters.filter(
      (chapter) => chapter.photoIds.filter((id) => picked.has(id)).length >= 4,
    ).length;
    const appendix = (captionStyle ?? 'title') !== 'both';
    const total =
      (includeCover ? 1 : 0) + (includeOverview ? 1 : 0) + selectedPhotos.length + openers + (appendix ? 1 : 0);
    return { total, appendix, pad4: (4 - (total % 4)) % 4 };
  }, [selectedPhotos, chapters, includeCover, includeOverview, captionStyle]);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      setOutputDir(await readExportDir());
      setRevealAfter(await readRevealAfterExport());
    })();
  }, [open]);

  /** 0.9.2：导出中每秒刷一次已用时间 —— 三十张的册子排一次要几十秒，光转圈太慌 */
  useEffect(() => {
    if (!exporting) {
      setElapsed(0);
      return;
    }
    const from = startedAt ?? Date.now();
    setElapsed(Math.round((Date.now() - from) / 1000));
    const timer = window.setInterval(() => {
      setElapsed(Math.round((Date.now() - from) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [exporting, startedAt]);

  useEffect(() => {
    if (!open) return;
    setChapterCount(0);
    setChapters([]);
    void (async () => {
      try {
        const book = await readBook(project.id);
        setChapterCount(book?.chapters.length ?? 0);
        setChapters(book?.chapters ?? []);
      } catch {
        setChapterCount(0);
        setChapters([]);
      }
    })();
  }, [open, project.id]);

  /** 0.5.6：把一整套设置灌进表单——打开对话框时用项目存档，选预设时用预设 */
  const applySettings = (s: ExportSettings): void => {
    setIncludeCover(s.includeCover);
    setIncludeOverview(s.includeOverview);
    setPageBreakPerPhoto(s.pageBreakPerPhoto);
    setLayout(s.layout);
    setImageQuality(s.imageQuality);
    setOverviewColumns(s.overviewColumns === 2 ? '2' : '3');
    setOrientation(s.orientation ?? 'portrait');
    setMargins(s.margins ?? 'normal');
    setBodyColumns(s.bodyColumns === 2 ? '2' : '1');
    setLineSpacing(String(s.lineSpacing ?? 1.6) as '1.4' | '1.6' | '1.8');
    setShowIndex(s.showIndex ?? true);
    setFrame(s.frame ?? defaultFrameRef.current);
    setWatermark(s.watermark ?? false);
    setWatermarkText(s.watermarkText ?? 'Xiaomi 14 Ultra');
    setWatermarkAuthor(s.watermarkAuthor ?? '');
    setPaperSize(s.paperSize ?? 'a4');
    setGutter(String(s.gutter ?? 0) as '0' | '0.5' | '1');
    setCaptionUnderImage(s.captionUnderImage !== false);
    setCaptionStyle(s.captionStyle ?? 'title');
    setBodyFont((s.bodyFont as BookBodyFont) ?? 'song');
    setHeadFont((s.headFont as BookBodyFont) ?? DEFAULT_HEAD_FONT);
    setPaper((s.paper as PaperTintId) ?? 'white');
    setPptLayout(s.pptLayout ?? 'book');
    setPptAspect(s.pptAspect ?? 'wide');
    setPptMotion(s.pptMotion ?? DEFAULT_MOTION_LEVEL);
    setPptAutoAdvance(String(s.pptAutoAdvanceSec ?? 0));
    setPptLoop(s.pptLoop === true);
    setPageStyleId((s.pageStyle as 'album' | 'essay' | 'archive') ?? 'album');
    setPhotoRadius(((s.photoRadius ?? 0) as 0 | 2 | 4));
    setShowDate(s.showDate !== false);
    setPrefaceTitle(s.prefaceTitle ?? '');
    setPreface(s.preface ?? '');
    setAfterword(s.afterword ?? '');
    setIncludeScoreDetail(s.includeScoreDetail === true);
    setPadSignature(s.padSignature === true);
    setBlocks(resolveBlocks(s));
    setTemplateId(s.templateId ?? '');
    const grid = s.grid && Array.isArray(s.grid.items) && s.grid.items.length > 0 ? s.grid : null;
    setStudioGrid(grid);
    setUseStudio(grid ? s.useCanvas === true : false);
  };

  useEffect(() => {
    if (!open) return;
    // 1.0.0.1：先把设置里的「默认相框」读进 ref，再灌表单。
    // 顺序很重要：下面 applySettings(project.exportSettings) 里 s.frame === undefined 时会回落到这个 ref，
    // 所以读设置必须发生在它之前。用 ref 而不是 state，是为了不让 applySettings 变成异步、表单闪一下旧值。
    let cancelled = false;
    void (async () => {
      const saved = await KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS).catch(() => null);
      if (cancelled) return;
      defaultFrameRef.current = saved?.defaultFrame ?? 'none';
      applySettings(project.exportSettings);
    })();
    setProgress(null);
    setResults([]);
    setRunStep(null);
    setIgnoredChecks([]);
    setPreflightOpen(false);
    // 0.9.0：记住上次的选择（格式、同时导出组合、方案、文件名模板），
    // 以前换个面板就全回默认，常导同一种格式的人每次都要重选一遍。
    const last = readLastChoice();
    setFormat(last.format);
    setAlso(last.also);
    setFileNameTemplate(last.fileNameTemplate || DEFAULT_FILE_NAME_TEMPLATE);
    try {
      window.localStorage.setItem('ps:export-format', last.format);
    } catch {
      /* 忽略：存不下不影响这次导出 */
    }
    // 面板关掉时丢掉这次读设置的结果，免得迟到的异步回来又灌一遍表单
    return () => {
      cancelled = true;
    };
  }, [open, project.exportSettings]);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      setPresets(await listPresets());
      setPresetId(readLastChoice().presetId ?? '');
      setHistory(await readHistory());
      setHistoryOpen(false);
    })();
  }, [open]);

  /** 预设的默认名字：一眼能认出这套方案是什么 */
  const handleSavePreset = async (name: string): Promise<void> => {
    try {
      const next = await savePreset(name, buildSettings());
      setPresets(next);
      const saved = next.find((row) => row.name === name.trim().slice(0, 24));
      if (saved) {
        setPresetId(saved.id);
        writeLastChoice({ presetId: saved.id });
      }
      toast.success('已存为方案', { description: saved?.name ?? name });
    } catch (error) {
      toast.error('保存方案失败', { description: (error as Error).message });
    }
  };

  /** 套用方案：只换排版，不动封面照片、卷首语、排版台位置和「导出哪些照片」 */
  const handlePickPreset = (id: string): void => {
    setPresetId(id);
    writeLastChoice({ presetId: id });
    const preset = presets.find((row) => row.id === id);
    if (!preset) return;
    applySettings(applyPreset(buildSettings(), preset));
    toast.info(`已套用「${preset.name}」`, {
      description: preset.builtin ? '内置方案只改排版，不会动项目自己的内容。' : undefined,
    });
  };

  const handleRenamePreset = async (id: string, name: string): Promise<boolean> => {
    const next = await renamePreset(id, name);
    if (!next) {
      toast.error('这个方案名已经有了');
      return false;
    }
    setPresets(next);
    toast.success('方案已改名', { description: name });
    return true;
  };

  const handleTogglePinPreset = async (id: string): Promise<void> => {
    setPresets(await togglePinPreset(id));
  };

  const handleRemovePreset = async (id: string): Promise<void> => {
    const next = await removePreset(id);
    setPresets(next);
    if (presetId === id) setPresetId('');
    writeLastChoice({ presetId: undefined });
    toast.success('方案已删除');
  };

  const disabled = selectedPhotos.length === 0 || exporting;

  const buildSettings = (): ExportSettings =>
    applyBlocks(
      {
        ...project.exportSettings,
        includeCover,
        includeOverview,
        pageBreakPerPhoto,
        layout,
        imageQuality,
        overviewColumns: overviewColumns === '2' ? 2 : 3,
        orientation,
        margins,
        bodyColumns: bodyColumns === '2' ? 2 : 1,
        lineSpacing: Number(lineSpacing) as 1.4 | 1.6 | 1.8,
        showIndex,
        frame,
        watermark,
        watermarkText,
        watermarkAuthor,
        // 0.8.8：字与纸也要落库 —— 之前 bodyFont 只在对话框里当状态用，
        // 选完导出一次就丢，下次打开又回宋体。
        bodyFont,
        headFont,
        paperSize,
        gutter: Number(gutter) as 0 | 0.5 | 1,
        captionUnderImage,
        captionStyle,
        includeScoreDetail,
        padSignature,
        blocks,
        templateId,
        // grid 始终留着（排版台的位置不能因为这次关掉开关就丢），
        // 用 useCanvas 记录「这次按不按画布印」。
        grid: studioGrid ?? undefined,
        useGrid: useStudio,
        useCanvas: useStudio,
        pageStyle: pageStyleId,
        photoRadius,
        // 0.8.5：纸面底色一直漏写 —— 用户选米白，buildSettings 却没带上 paper，
        // 落盘的永远是项目默认的纯白，所以「选米白导出还是白纸」。
        paper,
        showDate,
        // 0.8.7：PPT 版式随导出设置落库，下次打开对话框还是上次选的那一种
        pptLayout,
        pptAspect,
        // 0.9.1：PPT 动效与自动放映跟着设置落库
        pptMotion,
        pptAutoAdvanceSec: Number(pptAutoAdvance) || 0,
        pptLoop,
        // 0.9.0：文件名模板跟着设置走，方案也能各带一套命名习惯
        fileNameTemplate: fileNameTemplate.trim() || DEFAULT_FILE_NAME_TEMPLATE,
      },
      blocks,
    );

  /** 套用固定模板：把板块顺序与相关开关一起灌进去 */
  const handlePickTemplate = (id: string): void => {
    const template = getTemplate(id);
    if (!template) return;
    const next: ExportSettings = {
      ...buildSettings(),
      ...template.patch,
      blocks: template.blocks,
      templateId: id,
    };
    applySettings(next);
    setBlocks(template.blocks);
    setTemplateId(id);
    // 模板给的是「竖着排」的一套顺序，跟画布上的自由摆位冲突，所以套模板就关掉画布
    if (useStudio) {
      setUseStudio(false);
      toast.info('已按模板重排', { description: '想保留排版台的位置，把它上面的开关再打开。' });
    }
    toast.success(`已套用「${template.name}」`, { description: template.hint });
  };

  const toggleBlock = (id: PhotoBlockId): void => {
    setTemplateId('');
    setUseStudio(false);
    setBlocks((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 1) {
          toast.error('至少留一个板块');
          return prev;
        }
        return prev.filter((item) => item !== id);
      }
      // 新增的板块按 BLOCKS 的推荐顺序插入，避免用户手动拖到底部
      const recommended = BLOCKS.findIndex((meta) => meta.id === id);
      const out = [...prev];
      const insertAt = out.findIndex((item) => BLOCKS.findIndex((meta) => meta.id === item) > recommended);
      out.splice(insertAt < 0 ? out.length : insertAt, 0, id);
      return out;
    });
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = blocks.indexOf(active.id as PhotoBlockId);
    const to = blocks.indexOf(over.id as PhotoBlockId);
    if (from < 0 || to < 0) return;
    setTemplateId('');
    if (useStudio) {
      setUseStudio(false);
      toast.info('改成按这个顺序排', { description: '想回到画布的位置，把上面的开关再打开。' });
    }
    setBlocks(arrayMove(blocks, from, to));
  };

  const pickOutputDir = async (): Promise<void> => {
    const api = typeof window !== 'undefined' ? window.photoStory : undefined;
    if (!api?.chooseDirectory) {
      toast.error('只有在桌面版里才能选文件夹');
      return;
    }
    const result = await api.chooseDirectory(outputDir);
    if (!result?.ok || !result.path) return;
    setOutputDir(result.path);
    // 换了文件夹，「上次写不进去」这条就过期了
    setDirIssue(null);
    await writeExportDir(result.path).catch(() => undefined);
    toast.success('导出位置已固定', { description: result.path });
  };

  const clearOutputDir = async (): Promise<void> => {
    setOutputDir('');
    setDirIssue(null);
    await writeExportDir('').catch(() => undefined);
    toast.success('已改为每次导出时询问位置');
  };

  /** 0.9.0：这次要导哪些格式 —— 主格式在第一位，勾了「同时导出」就接着串行 */
  const queue = useMemo<Format[]>(() => exportQueue({ format, also }), [format, also]);

  /** 勾掉/取消「同时导出」里的某个格式；主格式不能重复出现在这一排里 */
  const toggleAlso = (target: Format): void => {
    setAlso((prev) =>
      prev.includes(target) ? prev.filter((item) => item !== target) : [...prev, target],
    );
  };

  /** 0.9.0：最终文件名实时预览（非法字符在这里就已经被替换掉了） */
  const fileNamePreview = useMemo(
    () =>
      renderFileName({
        template: fileNameTemplate,
        projectName: project.name,
        format,
        photoCount: selectedPhotos.length,
      }),
    [fileNameTemplate, project.name, format, selectedPhotos.length],
  );

  /** 0.9.0：导出前预检 —— 只提醒，不阻断 */
  const preflightItems = useMemo(
    () =>
      runPreflight({
        photos: selectedPhotos,
        coverPhotoId: project.coverPhotoId ?? null,
        hasCoverPage: includeCover,
        chapterCount,
        outputDir,
        // 上一次往这个目录写失败过，就当它写不进去 —— 桌面版没有「试写一下」这种接口，
        // 与其假装能写、导到一半才失败，不如把上次的真实原因摆出来
        dirError: dirIssue,
        ignored: ignoredChecks,
      }),
    [
      selectedPhotos,
      project.coverPhotoId,
      includeCover,
      chapterCount,
      outputDir,
      dirIssue,
      ignoredChecks,
    ],
  );

  /** 有 bad 级问题时，导出按钮旁边那半句提醒 —— 只提醒，不阻断 */
  const preflightHint = useMemo(() => blockHint(preflightItems), [preflightItems]);

  const handleFixPreflight = async (item: PreflightItem): Promise<void> => {
    // 「导出目录写不进去」不用跳页，在这儿换个位置就行
    if (item.fix === 'dir') {
      await pickOutputDir();
      return;
    }
    onOpenChange(false);
    router.push(item.fix === 'chapter' ? ROUTES.book : ROUTES.project(project.id));
    toast.info(item.fix === 'chapter' ? '去「编排」分章' : '回项目里处理', { description: item.hint });
  };

  const handleIgnorePreflight = (item: PreflightItem): void => {
    setIgnoredChecks((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
  };

  /** 回退成浏览器下载时，文件其实落在「下载」文件夹 —— 记下真实位置 */
  const downloadsFile = async (fileName: string): Promise<string | undefined> => {
    const api = typeof window !== 'undefined' ? window.photoStory : undefined;
    if (!api?.getPaths) return undefined;
    try {
      const paths = await api.getPaths();
      const dir = paths?.downloads;
      if (!dir || !fileName) return undefined;
      const sep = dir.includes('\\') ? '\\' : '/';
      return dir.replace(/[\\/]+$/, '') + sep + fileName;
    } catch {
      return undefined;
    }
  };

  /** 跑完一个格式，把「成功/失败/回退下载」都收成一条结果 */
  const runOneFormat = async (
    target: Format,
    settings: ExportSettings,
    prefix: string,
  ): Promise<RunResult> => {
    const tag = FORMAT_TEXT[target];
    /**
     * 0.9.2：统一收阶段回调。prefix 是「第 2/3 个 · PDF 导出中 · 」这种串行前缀；
     * 详情文案直接进 progress.detail，进度面板会单独一行显示。
     */
    const stage = (s: ExportStage, message: string, detail?: string): void => {
      setProgress({ stage: s, current: 0, total: 0, message: prefix + message, detail });
    };
    try {
      if (target === 'docx') {
        const result = await exportToDocx({
          project,
          photos: selectedPhotos,
          settings,
          outputDir,
          onProgress: (p) =>
            setProgress({ ...p, message: prefix + (p.message ?? `${tag} 导出中…`) }),
        });
        if (!result.ok) {
          return {
            format: target,
            ok: false,
            fileName: result.fileName ?? '',
            error: result.error?.message ?? '未知错误',
          };
        }
        const downloadPath = result.failedReason
          ? await downloadsFile(result.fileName ?? '')
          : undefined;
        return {
          format: target,
          ok: true,
          fileName: result.fileName ?? '',
          filePath: result.filePath,
          failedReason: result.failedReason,
          downloadPath,
          bytes: result.bytes,
          pages: result.report?.pageCount,
          report: result.report,
        };
      }

      if (target === 'pptx') {
        const result = await exportToPptx({
          project,
          photos: selectedPhotos,
          settings,
          imageEdge: imageQuality === 'ultra' ? 2200 : imageQuality === 'high' ? 1600 : 1100,
          outputDir,
          onStage: stage,
          onProgress: (done, total) =>
            setProgress({
              stage: 'rendering',
              current: done,
              total,
              message: prefix + `正在生成第 ${done}/${total} 页…`,
              detail: '每页的文字与图片按版心落位',
            }),
        });
        const downloadPath = result.failedReason
          ? await downloadsFile(result.fileName)
          : undefined;
        return {
          format: target,
          ok: true,
          fileName: result.fileName,
          filePath: result.filePath,
          failedReason: result.failedReason,
          downloadPath,
          bytes: result.bytes,
          pages: result.report?.pageCount,
          report: result.report,
        };
      }

      const result = await exportToPdf({
        project,
        photos: selectedPhotos,
        settings,
        chapters,
        outputDir,
        onStage: stage,
        onProgress: (done, total) =>
          setProgress({
            stage: 'encoding',
            current: done,
            total,
            message: prefix + `正在准备第 ${done}/${total} 张…`,
            detail: '按导出精度重编码，套相框与水印',
          }),
      });
      if (!result.ok) {
        return {
          format: target,
          ok: false,
          canceled: result.canceled,
          fileName: result.report?.fileName ?? '',
          error: result.error ?? (result.canceled ? '已取消保存' : '未知错误'),
        };
      }
      return {
        format: target,
        ok: true,
        fileName: result.report?.fileName ?? renderFileName({
          template: settings.fileNameTemplate,
          projectName: project.name,
          format: 'pdf',
          photoCount: selectedPhotos.length,
        }),
        filePath: result.filePath,
        failedReason: result.failedReason,
        pages: result.report?.pageCount,
        report: result.report,
        fallback: result.fallback,
      };
    } catch (error) {
      return {
        format: target,
        ok: false,
        fileName: '',
        error: (error as Error).message || '未知错误',
      };
    }
  };

  /** 串行跑一串格式：逐项出结果，任何一项失败都留在面板上可以单独重试 */
  const runQueue = async (
    targets: Format[],
    settings: ExportSettings,
    auditOn: boolean,
    reset: boolean,
  ): Promise<void> => {
    if (targets.length === 0) return;
    const runStartedAt = Date.now();
    setExporting(true);
    setStartedAt(runStartedAt);
    setLastRunMs(0);
    setProgress(null);
    if (reset) setResults([]);

    const collected: RunResult[] = [];
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      const prefix =
        targets.length > 1
          ? `第 ${index + 1}/${targets.length} 个 · ${FORMAT_TEXT[target]} 导出中 · `
          : '';
      setRunStep({ index, total: targets.length, format: target });
      const row = await runOneFormat(target, settings, prefix);
      collected.push(row);
      // 写不进选定目录是「位置的问题」，不是「这一次的问题」：记下来，预检会挂着这条，
      // 用户换好文件夹（或取消固定目录）之前不必再用一次失败的导出去发现它
      if (outputDir && row.failedReason) setDirIssue(row.failedReason);
      if (outputDir && row.ok && !row.failedReason) setDirIssue(null);
      setResults((prev) => [...prev.filter((item) => item.format !== target), row]);
      if (row.canceled) break;
      // 每个格式单独记一条历史；失败也记，下次知道哪次没成
      const entry = await appendHistory({
        projectId: project.id,
        projectName: project.name,
        format: target,
        fileName: row.fileName || renderFileName({ template: settings.fileNameTemplate, projectName: project.name, format: target, photoCount: selectedPhotos.length }),
        filePath: row.filePath ?? row.downloadPath,
        pages: row.pages,
        photoCount: selectedPhotos.length,
        ok: row.ok,
        error: row.error,
        settings,
      });
      setHistory(entry);
      if (row.ok && revealAfter && row.filePath) void revealFile(row.filePath);
    }
    setRunStep(null);

    const failed = collected.filter((row) => !row.ok && !row.canceled);
    const succeeded = collected.filter((row) => row.ok);

    if (failed.length > 0) {
      // 不静默关掉：成功的留着，失败的写真原因，可以单独重试
      toast.error(
        failed.length === 1 ? `${FORMAT_TEXT[failed[0].format]} 导出失败` : `有 ${failed.length} 个格式没导成`,
        { description: failed[0].error ?? '未知错误' },
      );
    } else if (succeeded.length > 0) {
      toast.success(
        succeeded.length === 1
          ? `已导出 ${FORMAT_TEXT[succeeded[0].format]}`
          : `已导出 ${succeeded.length} 个格式`,
        {
          description: succeeded
            .map((row) => row.filePath ?? row.downloadPath ?? row.fileName)
            .join('\n'),
        },
      );
    }

    setExporting(false);
    setStartedAt(null);
    setLastRunMs(Date.now() - runStartedAt);
    clearImageCache();

    if (failed.length > 0) return;
    if (collected.length === 0 || collected.every((row) => row.canceled)) return;

    // 全部成功才关面板。0.9.2：体检原来只对 PDF 弹 —— 但 Word 才是大家真正发出去的那份，
    // PPT 又有版式最多（book/split/stacked/full）的一种，跳过它们等于把最该量的漏了。
    // 仍然只弹一次：优先 PDF（打印用，量得最全），否则取队列里第一个带报告的。
    onOpenChange(false);
    const audited = succeeded.find((row) => row.format === 'pdf' && row.report)
      ?? succeeded.find((row) => row.report);
    if (auditOn && audited?.report) {
      setAuditReport(audited.report);
      setAuditFileName(audited.fileName || audited.report.fileName);
      setAuditFilePath(audited.filePath);
      setAuditOpen(true);
    }
  };

  const handleExport = async (): Promise<void> => {
    if (disabled) return;
    const settings = buildSettings();
    try {
      window.localStorage.setItem('ps:export-format', format);
    } catch {
      /* 忽略：存不下不影响这次导出 */
    }
    writeLastChoice({ format, also, fileNameTemplate, presetId: presetId || undefined });
    // 保存到项目时永远保留排版台画布（哪怕这次临时关掉了），
    // 否则「关掉开关导一次」会把在排版台摆好的位置永久清掉。
    await ProjectRepository.update(project.id, {
      exportSettings: { ...settings, grid: studioGrid ?? settings.grid },
    }).catch(() => undefined);

    // 0.8.9：读「导出后体检」开关（默认开）。关掉就完全不量、不调模型。
    const appSettings = await KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS).catch(
      () => null,
    );
    const auditOn = appSettings?.exportAudit !== false;
    setAuditEnabled(auditOn);
    await runQueue(queue, settings, auditOn, true);
  };

  /** 单个格式失败后的「重试这一项」 */
  const handleRetryFormat = async (target: Format): Promise<void> => {
    if (exporting) return;
    await runQueue([target], buildSettings(), auditEnabled, false);
  };

  /**
   * 用同一套设置再导一次：直接把历史里存的那份设置交给导出器，
   * 不经过表单（表单里的开关可能已经被改过，那就不叫「同一套」了）。
   */
  const handleReuseHistory = (entry: ExportHistoryEntry): void => {
    if (!entry.settings || exporting) return;
    setFormat(entry.format);
    setAlso([]);
    applySettings(entry.settings);
    setHistoryOpen(false);
    void runQueue([entry.format], entry.settings, auditEnabled, false);
  };

  const handleOpenHistoryFile = async (entry: ExportHistoryEntry): Promise<void> => {
    const api = typeof window !== 'undefined' ? window.photoStory : undefined;
    const target = entry.filePath;
    if (!target || !api?.openPath) {
      toast.error('这个文件不在本机，或只能在桌面版里打开');
      return;
    }
    const result = await api.openPath(target);
    if (!result?.ok) toast.error('打不开这个文件', { description: result?.message });
  };

  const handleRevealHistory = (entry: ExportHistoryEntry): void => {
    void revealFile(entry.filePath);
  };

  const handleCopyHistoryPath = async (entry: ExportHistoryEntry): Promise<void> => {
    const text = entry.filePath ?? entry.fileName;
    try {
      await navigator.clipboard.writeText(text);
      toast.success('路径已复制', { description: text });
    } catch {
      toast.error('复制失败，可以手动选中路径复制');
    }
  };

  const handleClearHistory = async (): Promise<void> => {
    const next = await clearHistory();
    setHistory(next);
    setHistoryOpen(false);
  };

  const isWordLike = format !== 'pptx';

  /** 0.9.2：总结条用的几个数（一次导出可能成功 1–3 个格式） */
  const doneCount = results.filter((row) => row.ok).length;
  const totalPages = results.reduce((sum, row) => sum + (row.ok && row.pages ? row.pages : 0), 0);
  const totalBytes = results.reduce((sum, row) => sum + (row.ok && row.bytes ? row.bytes : 0), 0);

  /** 从结果区或历史里打开某一份的体检单 */
  const openAuditFor = (row: RunResult): void => {
    if (!row.report) return;
    setAuditReport(row.report);
    setAuditFileName(row.fileName || row.report.fileName);
    setAuditFilePath(row.filePath);
    setAuditOpen(true);
  };

  /** 用一张真实照片试算：图上还能剩多高、会不会被迫让位 */
  const pageFit = useMemo(() => {
    if (!isWordLike || selectedPhotos.length === 0) return null;
    const sample = selectedPhotos.find((photo) => photo.status === 'success') ?? selectedPhotos[0];
    const settings: ExportSettings = applyBlocks(
      {
        ...project.exportSettings,
        layout,
        orientation,
        margins,
        showIndex,
        paperSize,
        gutter: Number(gutter) as 0 | 0.5 | 1,
        captionUnderImage,
        captionStyle,
        includeScoreDetail,
        blocks,
      },
      blocks,
    );
    const contentCm = exportContentCm(settings);
    const contentHeightCm = exportContentHeightCm(settings);
    // 有画布时试算也要按画布算，否则提示的「图片最高约 Xcm」跟印出来不一致
    if (useStudio && studioGrid) {
      const plan = planLayoutPage({ photo: sample, index: 0, settings, contentCm, contentHeightCm });
      const imageItem = plan.items.find((item) => item.item.id === 'image');
      return {
        mode: 'grid' as const,
        dropped: [] as PhotoBlockId[],
        imageRoomCm: imageItem ? imageItem.heightCm : 0,
        fillRatio: 1,
        warnings: plan.warnings,
        contentHeightCm,
      };
    }
    const fit = planPhotoPage({
      photo: sample,
      settings,
      contentCm,
      contentHeightCm,
    });
    return {
      mode: 'flow' as const,
      dropped: fit.dropped,
      imageRoomCm: fit.imageRoomCm,
      fillRatio: fit.fillRatio,
      warnings: [] as string[],
      contentHeightCm,
    };
  }, [
    isWordLike,
    selectedPhotos,
    project.exportSettings,
    layout,
    orientation,
    margins,
    showIndex,
    paperSize,
    gutter,
    captionUnderImage,
    captionStyle,
    includeScoreDetail,
    blocks,
    useStudio,
    studioGrid,
  ]);

  const unusedBlocks = BLOCKS.filter((meta) => !blocks.includes(meta.id));

  // 提示「会补几页」：和导出时用的是同一个函数，不会两处算得不一样
  const padPagesForExport = useMemo(
    () =>
      padForBook(
        chapters.map((chapter) => ({
          title: chapter.title,
          note: chapter.note,
          photoIds: chapter.photoIds,
        })),
        {
          flatPhotoCount: selectedPhotos.length,
          hasCover: includeCover,
          hasOverview: includeOverview,
          hasAppendix: true,
        },
      ),
    [chapters, selectedPhotos.length, includeCover, includeOverview],
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-3 overflow-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>导出</DialogTitle>
          <DialogDescription>选择格式与排版，导出后自动下载或保存到本机</DialogDescription>
        </DialogHeader>

        {/* 一段「导出什么」：主格式单选（保持原来的行为），下面一排是「顺带也导出来」 */}
        <div className="flex items-baseline justify-between gap-3">
          <p className="ps-eyebrow">导出什么</p>
          <p className="text-[11.5px] text-ink-faint">
            将导出 {selectedPhotos.length} 张
          </p>
        </div>

        {/* 格式：同一套分段控件，选中即切换下方选项，带药丸滑动 */}
        <Segmented
          block
          ariaLabel="导出格式"
          value={format}
          onChange={(next) => {
            const picked = next as Format;
            setFormat(picked);
            // 主格式换成了原来勾在「同时导出」里的那个，就从那一排里摘掉，
            // 不然界面上看不见它、却仍然会连着导两次
            setAlso((prev) => prev.filter((item) => item !== picked));
          }}
          options={FORMATS.map((f) => {
            const Icon = f.icon;
            return {
              value: f.id,
              label: (
                <span className="flex items-center gap-1.5">
                  <Icon className="h-3.5 w-3.5" />
                  {f.label}
                </span>
              ),
              title: f.desc,
            };
          })}
        />

        <div className="-mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-[12px] text-ink-faint">
            {FORMATS.find((f) => f.id === format)?.desc}
          </p>
          <span className="h-3 w-px bg-line/70" aria-hidden />
          <span className="text-[12px] text-ink-soft">同时导出</span>
          {FORMATS.filter((f) => f.id !== format).map((f) => {
            const on = also.includes(f.id);
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={on}
                disabled={exporting}
                onClick={() => toggleAlso(f.id)}
                className={cn(
                  'rounded-full border px-2 py-[1px] text-[11.5px] transition-colors duration-150 disabled:opacity-50',
                  on
                    ? 'border-ink/40 bg-ink/10 font-medium text-ink'
                    : 'border-line text-ink-soft hover:border-ink/30 hover:text-ink',
                )}
              >
                {on ? '✓ ' : '+ '}
                {f.label}
              </button>
            );
          })}
          {also.length > 0 && (
            <span className="text-[11.5px] text-ink-faint">
              依次导出 {queue.length} 个，做完一起看结果
            </span>
          )}
        </div>

        {/* 0.8.8：一列改两列 —— 左边是「印什么、怎么排」，右边是「存哪、怎么装、印前提醒」 */}
        <div className="grid min-h-0 flex-1 content-start gap-x-6 gap-y-3 overflow-y-auto overscroll-contain pr-1 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start gap-2.5 rounded-xl border border-line/60 bg-surface/40 p-3">
        {/* 二段「怎么排」：方案在最上面 —— 先决定这本册子照哪套规矩排，再逐项微调 */}
        <p className="ps-eyebrow -mb-0.5">怎么排</p>
        <ExportPresetBar
          presets={presets}
          presetId={presetId}
          onPick={handlePickPreset}
          onSave={handleSavePreset}
          onRename={handleRenamePreset}
          onRemove={handleRemovePreset}
          onTogglePin={handleTogglePinPreset}
          disabled={exporting}
        />



        {isWordLike && (
          <div className="ps-enter grid gap-2.5">
            <SettingRow label="封面页">
              <Switch aria-label="封面页" checked={includeCover} onCheckedChange={setIncludeCover} />
            </SettingRow>
            <SettingRow label="总览页">
              <Switch aria-label="总览页" checked={includeOverview} onCheckedChange={setIncludeOverview} />
            </SettingRow>
            <SettingRow label="每张另起一页">
              <Switch aria-label="每张另起一页" checked={pageBreakPerPhoto} onCheckedChange={setPageBreakPerPhoto} />
            </SettingRow>
            {/* 0.8.1：印刷厂一张纸正反四面，页数凑成 4 的倍数装订出来才不空帖 */}
            <SettingRow label="末尾补白页">
              <Switch
                aria-label="末尾补白页凑成印张"
                checked={padSignature}
                onCheckedChange={setPadSignature}
              />
            </SettingRow>
            {padSignature ? (
              <p className="-mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                会补 {padPagesForExport} 页空白，把整本凑成 4 的倍数。自己打印、不装订的话可以关掉。
              </p>
            ) : null}

            {/* 页面拼装：拖出来的顺序就是印出来的顺序 */}
            <div className="rounded-[12px] border border-line/60 bg-surface/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                  <LayoutTemplate className="h-3.5 w-3.5 text-ink-faint" />
                  一页印什么
                </span>
                <span className="text-[11.5px] text-ink-faint">
                  {useStudio && studioGrid ? '位置来自排版台' : '拖动左侧手柄调顺序'}
                </span>
              </div>

              {studioGrid ? (
                <div
                  className={cn(
                    'mt-2 rounded-lg border px-2.5 py-2',
                    useStudio
                      ? 'border-amber-500/35 bg-amber-500/[0.07]'
                      : 'border-line/60 bg-surface-2/40',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-[11.5px] leading-relaxed text-ink-soft">
                      {useStudio
                        ? '现在按「排版台」画布上的位置印：每块在哪、多大，都以画布为准，下面的顺序不生效。'
                        : '这个项目已经在排版台摆过位置，但现在按下面这个顺序竖着排。'}
                    </p>
                    <Switch
                      aria-label="按排版台的位置印"
                      checked={useStudio}
                      onCheckedChange={setUseStudio}
                    />
                  </div>
                  <Link
                    href={ROUTES.studio}
                    onClick={() => onOpenChange(false)}
                    className="mt-1 inline-block text-[11.5px] text-ink-faint underline decoration-line underline-offset-2 hover:text-ink"
                  >
                    去排版台改位置
                  </Link>
                </div>
              ) : null}

              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-[12px] text-ink-faint">
                  {blocks.length} 块：{blocks.map((id) => BLOCK_MAP[id]?.label ?? id).join('、')}
                </p>
                <button
                  type="button"
                  onClick={() => setShowBlocks((v) => !v)}
                  className="shrink-0 rounded-full border border-line/60 px-2.5 py-[3px] text-[11.5px] text-ink-soft transition-colors duration-150 hover:border-ink/25 hover:text-ink"
                >
                  {showBlocks ? '收起清单' : '调顺序 / 加减'}
                </button>
              </div>

              {showBlocks ? (
                <>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    title={template.hint}
                    onClick={() => handlePickTemplate(template.id)}
                    className={cn(
                      'rounded-full border px-2.5 py-[5px] text-[12px] leading-none transition-colors duration-150',
                      templateId === template.id
                        ? 'border-ink/70 bg-ink text-surface'
                        : 'border-line/70 text-ink-soft hover:border-ink/25 hover:text-ink',
                    )}
                  >
                    {template.name}
                  </button>
                ))}
              </div>

              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={blocks} strategy={rectSortingStrategy}>
                  <ul className="mt-2.5 grid gap-1 sm:grid-cols-2 sm:gap-x-2">
                    {blocks.map((id, index) => (
                      <BlockRow
                        key={id}
                        id={id}
                        index={index}
                        dropped={pageFit?.dropped.includes(id) ?? false}
                        onRemove={() => toggleBlock(id)}
                        canRemove={blocks.length > 1}
                      />
                    ))}
                  </ul>
                </SortableContext>
              </DndContext>

              {unusedBlocks.length > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line/40 pt-2">
                  <span className="text-[11.5px] text-ink-faint">加一块：</span>
                  {unusedBlocks.map((meta) => (
                    <button
                      key={meta.id}
                      type="button"
                      title={meta.hint}
                      onClick={() => toggleBlock(meta.id)}
                      className="flex items-center gap-0.5 rounded-full border border-line/60 px-2 py-[3px] text-[11.5px] text-ink-soft transition-colors duration-150 hover:border-ink/25 hover:text-ink"
                    >
                      <Plus className="h-2.5 w-2.5" />
                      {meta.label}
                    </button>
                  ))}
                </div>
              ) : null}
                </>
              ) : null}

              {pageFit ? (
                <p
                  className={cn(
                    'mt-2 text-[11.5px] leading-relaxed',
                    pageFit.dropped.length > 0 || pageFit.warnings.length > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-ink-faint',
                  )}
                >
                  {pageFit.mode === 'grid'
                    ? pageFit.warnings.length > 0
                      ? `按画布排：${pageFit.warnings[0]}${pageFit.warnings.length > 1 ? ` 等 ${pageFit.warnings.length} 处` : ''}`
                      : `按画布排：图片格约 ${pageFit.imageRoomCm.toFixed(1)}cm 高，每张照片占满一页，位置与你摆的一致。`
                    : pageFit.dropped.length > 0
                      ? `按这个顺序排，最近那张照片的「${pageFit.dropped
                          .map((id) => BLOCK_MAP[id]?.label ?? id)
                          .join('、')}」放不下，导出时会自动省掉 —— 想全留着就少勾几块。`
                      : `试算：图片最高约 ${pageFit.imageRoomCm.toFixed(1)}cm，整页填充 ${Math.round(
                          pageFit.fillRatio * 100,
                        )}%。一张照片连同文字只占一页，不会被拆到两页。`}
                </p>
              ) : null}

              {/* 想要像素级自由摆放的，去排版台 */}
              <div className="mt-2 border-t border-line/40 pt-2">
                <Link
                  href={ROUTES.studio}
                  onClick={() => onOpenChange(false)}
                  className="flex items-center gap-1 text-[11.5px] text-ink-soft underline decoration-dotted underline-offset-4 transition-colors hover:text-ink"
                >
                  <LayoutTemplate className="h-3 w-3" />
                  想要自己摆位置？去「排版台」把积木拖到纸上
                </Link>
              </div>
            </div>

            {/* 0.8.8：字与纸默认收起 —— 大多数人只在第一次导出时调一次，别挡着常用项 */}
            <button
              type="button"
              onClick={() => setShowLook((v) => !v)}
              className="flex items-center gap-1.5 self-start rounded-lg px-1 py-1 text-[12.5px] text-ink-faint transition-colors hover:text-ink"
              aria-expanded={showLook}
            >
              <ChevronDown
                className={cn('h-3.5 w-3.5 transition-transform duration-200', showLook && 'rotate-180')}
                strokeWidth={1.8}
              />
              {showLook
                ? '收起字体与纸面'
                : `字体与纸面（${headFontLabel} · ${bodyFontLabel} · ${paperSize.toUpperCase()}${paper === 'ivory' ? ' 米白' : paper === 'gray' ? ' 灰' : paper === 'night' ? ' 深色' : ' 白'}）`}
            </button>

            {showLook ? (
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
              <SettingRow label="纸张">
                <Select value={paperSize} onValueChange={(v) => setPaperSize(v === 'a5' ? 'a5' : 'a4')}>
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="a4">A4</SelectItem>
                    <SelectItem value="a5">A5</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingRow label="装订线">
                <Select value={gutter} onValueChange={(v) => setGutter(v as '0' | '0.5' | '1')}>
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">不预留</SelectItem>
                    <SelectItem value="0.5">0.5cm</SelectItem>
                    <SelectItem value="1">1cm</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              {/* 0.6.3：字与纸 —— 画册像不像一本书，八成看这两项 */}
              <SettingRow label="正文字体">
                <Select value={bodyFont} onValueChange={(v) => setBodyFont(v as BookBodyFont)}>
                  <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {BODY_FONT_OPTIONS.map((f) => (
                      <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
              <p className="-mt-1 mb-1 text-[12px] leading-relaxed text-ink-faint">
                {BODY_FONT_OPTIONS.find((f) => f.id === bodyFont)?.hint}
              </p>
              {/* 0.8.8：标题字体也能选 —— 以前写死微软雅黑，画册书名想用宋/中宋就没得选 */}
              <SettingRow label="标题字体">
                <Select value={headFont} onValueChange={(v) => setHeadFont(v as BookBodyFont)}>
                  <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {BODY_FONT_OPTIONS.map((f) => (
                      <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
              <p className="-mt-1 mb-1 text-[12px] leading-relaxed text-ink-faint">
                {BODY_FONT_OPTIONS.find((f) => f.id === headFont)?.hint}
                {' '}封面书名、章节标题、照片标题都用它。
              </p>

              <SettingRow label="纸面底色">
                <Select value={paper} onValueChange={(v) => setPaper(v as PaperTintId)}>
                  <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAPER_TINY_OPTIONS.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
              <p className="-mt-1 mb-1 text-[12px] leading-relaxed text-ink-faint">
                {PAPER_TINY_OPTIONS.find((p) => p.id === paper)?.hint}
              </p>

              {/* 0.6.4：版式预设 —— 换的是「这一页怎么组织」，不是换个皮肤 */}
              <div className="col-span-2 grid gap-1.5">
                <span className="text-[14px] font-medium text-ink">版式</span>
                {/* 0.7.1：三选改成三张纸面缩略图，一眼看出「图多大、字在哪」 */}
                <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="版式">
                  {PAGE_STYLES.map((s) => (
                    <StylePreview
                      key={s.id}
                      id={s.id}
                      label={s.label}
                      active={pageStyleId === s.id}
                      onPick={() => setPageStyleId(s.id)}
                    />
                  ))}
                </div>
                <p className="text-[12px] leading-relaxed text-ink-faint">
                  {PAGE_STYLES.find((s) => s.id === pageStyleId)?.hint}
                </p>
              </div>

              <SettingRow label="照片圆角">
                <Select
                  value={String(photoRadius)}
                  onValueChange={(v) => setPhotoRadius(Number(v) as 0 | 2 | 4)}
                >
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">直角</SelectItem>
                    <SelectItem value="2">2mm</SelectItem>
                    <SelectItem value="4">4mm</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>
              <p className="-mt-1 mb-1 text-[12px] leading-relaxed text-ink-faint">
                摄影画册惯例是直角；生活类册子可以给一点圆角
              </p>

              {/* 0.8.3：封面日期可选 —— 送人的册子不想让「导出日期」印在封面上 */}
              <SettingRow label="封面印日期">
                <Switch
                  checked={showDate}
                  onCheckedChange={setShowDate}
                  aria-label="封面上印导出日期"
                />
              </SettingRow>
              <p className="-mt-1 mb-1 text-[12px] leading-relaxed text-ink-faint">
                关掉后封面只留书名与张数
              </p>

              <div className="mt-2 grid gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-medium text-ink">卷首语</span>
                  <Input
                    value={prefaceTitle}
                    onChange={(e) => setPrefaceTitle(e.target.value)}
                    placeholder="标题（默认「写在前面」）"
                    className="h-8 flex-1"
                    aria-label="卷首语标题"
                  />
                </div>
                <Textarea
                  value={preface}
                  onChange={(e) => setPreface(e.target.value)}
                  placeholder="写一段“为什么拍这些照片”，导出时会单独占一页放在图版之前。留空就不印。"
                  className="min-h-[76px] text-[14px]"
                  aria-label="卷首语正文"
                />
                <Textarea
                  value={afterword}
                  onChange={(e) => setAfterword(e.target.value)}
                  placeholder="后记（可留空）。导出时排在最后一套图版之后。"
                  className="min-h-[56px] text-[14px]"
                  aria-label="后记"
                />
              </div>
              <SettingRow label="排版密度">
                <Select value={layout} onValueChange={(v) => setLayout(v as LayoutMode)}>
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="compact">紧凑</SelectItem>
                    <SelectItem value="loose">舒展</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingRow label="图片质量">
                <Select value={imageQuality} onValueChange={(v) => setImageQuality(v as ImageQuality)}>
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">标准</SelectItem>
                    <SelectItem value="high">高清</SelectItem>
                    <SelectItem value="ultra">超清</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex items-center gap-1.5 self-start rounded-lg px-1 py-1 text-[12.5px] text-ink-faint transition-colors hover:text-ink"
                aria-expanded={showAdvanced}
              >
                <ChevronDown
                  className={cn('h-3.5 w-3.5 transition-transform duration-200', showAdvanced && 'rotate-180')}
                  strokeWidth={1.8}
                />
                {showAdvanced ? '收起更多选项' : '更多选项（纸张方向、页边距、分栏、行距）'}
              </button>

              {showAdvanced && (
                <>
              <SettingRow label="纸张方向">
                <Select
                  value={orientation}
                  onValueChange={(v) => setOrientation(v as 'portrait' | 'landscape')}
                >
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="portrait">纵向</SelectItem>
                    <SelectItem value="landscape">横向</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingRow label="页边距">
                <Select
                  value={margins}
                  onValueChange={(v) => setMargins(v as 'narrow' | 'normal' | 'wide')}
                >
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="narrow">窄</SelectItem>
                    <SelectItem value="normal">标准</SelectItem>
                    <SelectItem value="wide">宽</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingRow label="正文分栏">
                <Select value={bodyColumns} onValueChange={(v) => setBodyColumns(v === '2' ? '2' : '1')}>
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">单栏</SelectItem>
                    <SelectItem value="2">双栏</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingRow label="正文行距">
                <Select
                  value={lineSpacing}
                  onValueChange={(v) => setLineSpacing(v as '1.4' | '1.6' | '1.8')}
                >
                  <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1.4">1.4</SelectItem>
                    <SelectItem value="1.6">1.6</SelectItem>
                    <SelectItem value="1.8">1.8</SelectItem>
                  </SelectContent>
                </Select>
              </SettingRow>
                </>
              )}
            </div>
            ) : null}

            {showAdvanced && (
            <SettingRow label="总览列数">
              <Select
                value={overviewColumns}
                onValueChange={(v) => setOverviewColumns(v === '2' ? '2' : '3')}
              >
                <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="2">2 列</SelectItem>
                  <SelectItem value="3">3 列</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            )}
          </div>
        )}

        {format === 'pptx' && (
          <div className="grid gap-2.5">
            <SettingRow label="版式">
              <Select
                value={pptLayout}
                onValueChange={(v) => setPptLayout(v as PptLayoutChoice)}
              >
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="book">跟着排版台</SelectItem>
                  <SelectItem value="split">图左文右</SelectItem>
                  <SelectItem value="stacked">图上文下</SelectItem>
                  <SelectItem value="full">整页大图</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            <SettingRow label="画幅">
              <Select value={pptAspect} onValueChange={(v) => setPptAspect(v as 'wide' | 'standard')}>
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="wide">16:9 宽屏</SelectItem>
                  <SelectItem value="standard">4:3 标准</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            <SettingRow label="放映效果">
              <Select value={pptMotion} onValueChange={(v) => setPptMotion(v as PptMotionLevel)}>
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不动</SelectItem>
                  <SelectItem value="subtle">克制</SelectItem>
                  <SelectItem value="cinematic">电影感</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            <SettingRow label="每页停留">
              <Select value={pptAutoAdvance} onValueChange={setPptAutoAdvance}>
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">手动点</SelectItem>
                  <SelectItem value="4">4 秒</SelectItem>
                  <SelectItem value="6">6 秒</SelectItem>
                  <SelectItem value="8">8 秒</SelectItem>
                  <SelectItem value="12">12 秒</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            <SettingRow label="循环放映">
              <div className="flex items-center gap-2">
                <Switch checked={pptLoop} onCheckedChange={setPptLoop} disabled={pptAutoAdvance === '0'} />
                <span className="text-[12px] text-ink-faint">
                  {pptAutoAdvance === '0' ? '选「每页停留」后可循环' : '播完最后一页回到第一页'}
                </span>
              </div>
            </SettingRow>
            <p className="text-[12px] text-ink-faint">
              {pptMotion === 'none'
                ? '不加动效，导出和以前一样的静态页。'
                : pptMotion === 'subtle'
                  ? '每页淡入、照片缓慢推近、标题与正文分步淡入 —— 按 F5 就能放映，不晃眼。'
                  : '转场更慢、推近幅度更大、偶尔推入换气 —— 适合当片头片尾播放。'}
              {pptAutoAdvance !== '0'
                ? ` 放映时每页停 ${pptAutoAdvance} 秒自动翻页${pptLoop ? '，播完循环' : ''}。`
                : ' 放映时手动点击翻页。'}
            </p>
            <SettingRow label="图片质量">
              <Select value={imageQuality} onValueChange={(v) => setImageQuality(v as ImageQuality)}>
                <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">标准</SelectItem>
                  <SelectItem value="high">高清</SelectItem>
                  <SelectItem value="ultra">超清</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
            <p className="text-[12px] text-ink-faint">
              {pptLayout === 'book'
                ? '按「排版台 · PPT」里摆的版面前排每一页 —— 想改就去排版台，切换成 PPT 那格再摆。'
                : pptLayout === 'split'
                  ? '一张照片一页：左侧大图，右侧标题、故事与拍摄手法。'
                  : pptLayout === 'stacked'
                    ? '一张照片一页：上半大图，下方正文与手法分两栏 —— 竖构图照片不再被挤成窄条。'
                    : '一张照片一页：整页大图，标题与参数压在图下 —— 放映时像画册跨页。'}
            </p>
          </div>
        )}
          </div>

          <div className="grid min-w-0 content-start gap-2.5 rounded-xl border border-line/60 bg-surface/40 p-3">
        {/* 三段「怎么导」：存哪、叫什么名字、导完怎么看结果 */}
        <p className="ps-eyebrow -mb-0.5">怎么导</p>

        {/* 0.5.4：输出位置 —— 设一次就不再每次问 */}
        <div className="flex items-center gap-3 rounded-xl border border-line/60 bg-surface-2/50 px-3 py-2.5">
          <FolderOpen className="h-4 w-4 shrink-0 text-ink-faint" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium">
              {outputDir ? '保存到固定文件夹' : '每次导出时询问位置'}
            </p>
            <p
              className="truncate text-[12px] text-ink-faint"
              title={outputDir || undefined}
            >
              {outputDir || '在设置里可以固定一个导出位置，之后一键导出'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {outputDir ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[13px]"
                onClick={() => void revealFile(outputDir)}
              >
                打开
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-[13px]"
              onClick={() => void pickOutputDir()}
            >
              {outputDir ? '更改' : '选择'}
            </Button>
            {outputDir ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[13px] text-ink-faint"
                onClick={() => void clearOutputDir()}
              >
                取消固定
              </Button>
            ) : null}
          </div>
        </div>

        {/* 0.9.0：文件名模板 —— 边说边预览最终文件名，非法字符在这里就换掉了 */}
        <div className="rounded-xl border border-line/60 bg-surface-2/50 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-[13px] font-medium text-ink">文件名</Label>
            <button
              type="button"
              onClick={() => setFileNameTemplate(DEFAULT_FILE_NAME_TEMPLATE)}
              className="rounded-full px-1.5 py-[1px] text-[11.5px] text-ink-faint transition-colors hover:text-ink"
            >
              用默认
            </button>
          </div>
          <Input
            value={fileNameTemplate}
            onChange={(event) => setFileNameTemplate(event.target.value)}
            placeholder={DEFAULT_FILE_NAME_TEMPLATE}
            aria-label="文件名模板"
            className="mt-1.5 h-8 font-mono text-[12.5px]"
          />
          <p className="mt-1.5 truncate text-[11.5px] text-ink-faint" title={fileNamePreview}>
            预览：<span className="text-ink-soft">{fileNamePreview}</span>
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {FILE_NAME_TOKENS.map((token) => (
              <button
                key={token.id}
                type="button"
                title={token.hint}
                onClick={() =>
                  setFileNameTemplate((prev) =>
                    prev.includes(token.id) ? prev : prev.trim() + token.id,
                  )
                }
                className="rounded-full border border-line/70 px-2 py-[1px] text-[11px] text-ink-faint transition-colors hover:border-ink/25 hover:text-ink"
              >
                {token.label}
              </button>
            ))}
          </div>
        </div>

        {/* 0.5.6：预设——常用的排版组合存下来，下次一步到位 */}

        {/* 相框与水印 */}
        <div className="grid gap-2.5 rounded-xl border border-line/60 bg-surface-2/40 p-3">
          <p className="ps-eyebrow">相框与水印</p>
          <div className="grid grid-cols-4 gap-1.5">
            {FRAME_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setFrame(preset.id)}
                className={cn(
                  'rounded-lg border px-2 py-1.5 text-left transition-[background-color,border-color,transform] duration-200 ease-[var(--ease-out)] active:scale-[0.97]',
                  frame === preset.id
                    ? 'border-ink/25 bg-surface shadow-[var(--elev-1)]'
                    : 'border-line/70 hover:border-ink/15 hover:bg-surface/70',
                )}
              >
                <span className="block text-[12px] font-medium text-ink">{preset.label}</span>
                <span className="mt-0.5 block text-[9px] leading-tight text-ink-faint">
                  {preset.note}
                </span>
              </button>
            ))}
          </div>

          <SettingRow label="加水印文字">
            <Switch aria-label="加水印文字" checked={watermark} onCheckedChange={setWatermark} />
          </SettingRow>

          {(watermark || frame === 'leica' || frame === 'film') && (
            <div className="ps-fade-in grid grid-cols-2 gap-2">
              <Input
                value={watermarkText}
                onChange={(e) => setWatermarkText(e.target.value)}
                placeholder="机型，如 Xiaomi 14 Ultra"
                className="h-8 text-[13px]"
              />
              <Input
                value={watermarkAuthor}
                onChange={(e) => setWatermarkAuthor(e.target.value)}
                placeholder="署名（可选）"
                className="h-8 text-[13px]"
              />
            </div>
          )}
          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            水印会带上焦段、光圈、快门、ISO 与调色风格；相框会直接画进照片，三种格式都生效。
          </p>
        </div>

        {exporting && (
          <ExportProgressPanel
            progress={progress}
            label={runStep ? `第 ${runStep.index + 1}/${runStep.total} 个` : undefined}
            elapsedSec={elapsed}
          />
        )}

        <p
          className={cn(
            'text-[12.5px]',
            selectedPhotos.length === 0 ? 'text-destructive' : 'text-ink-faint',
          )}
        >
          {selectedPhotos.length === 0
            ? '没有勾选任何照片'
            : '将导出 ' + selectedPhotos.length + ' 张照片（共 ' + photos.length + ' 张）'}
        </p>

        {chapterCount > 0 && (
          <p className="text-[12.5px] text-ink-faint">
            会按「编排」里的 {chapterCount} 个章节顺序排版，并插入章节扉页。
          </p>
        )}

        {/* 0.6.1：印刷账 —— 一张纸两面的书，页数得取 4 的倍数才好装订成帖 */}
        {pageEstimate && isWordLike && (
          <p className="text-[12.5px] text-ink-faint">
            预计 {pageEstimate.total} 页
            {pageEstimate.appendix ? '（含封面、总览、章扉与技术附录）' : '（含封面与总览）'}
            {pageEstimate.pad4 > 0
              ? ` · 按装订成帖要取 4 的倍数，还差 ${pageEstimate.pad4} 页`
              : ' · 页数正好是 4 的倍数，可以直接装订'}
            。
          </p>
        )}

        {/* 0.5.6：印前提醒——纸上比屏幕更暗，暗部多的照片先提亮 */}
        {darkPhotos.length > 0 && (
          <p className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[12.5px] leading-relaxed text-ink-soft">
            有 {darkPhotos.length} 张照片偏暗（光线分低于 70）。纸面比屏幕更吃暗——
            印前把暗部整体提亮 2~3%、黑色别压到纯黑，印出来才不会糊成一片。
          </p>
        )}
          </div>
        </div>

        {/* 四段「导过的」+ 这次的结果：都固定在滚动区下面，滚多远都能看见。
            它们自己也会长高（预检展开、历史有 30 条），所以给个上限自己滚，
            否则会把「开始导出」挤到面板外面去——按钮看不见比多一条滚动条严重得多 */}
        <div className="grid max-h-[40vh] shrink-0 gap-2 overflow-y-auto overscroll-contain pr-1">
          {/* 0.9.2：这次导出的总结条 —— 一个格式一条结果，但用户真正想知道的是
              「一共几个文件、多少页、多大、花了多久」。以前这些数字散在三条里得自己数。 */}
          {results.length > 0 && (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border border-line/50 bg-surface/60 px-2.5 py-1.5 text-[11.5px] text-ink-faint">
              <span className="font-medium text-ink-soft">
                {doneCount > 0 ? `已导出 ${doneCount} 个格式` : '这次没有导出成功的格式'}
              </span>
              {totalPages > 0 && <span>共 {totalPages} 页</span>}
              {totalBytes > 0 && <span>{formatBytes(totalBytes)}</span>}
              {lastRunMs > 0 && <span>用时 {formatDuration(lastRunMs)}</span>}
              {results.some((row) => row.report) && (
                <button
                  type="button"
                  onClick={() => openAuditFor(results.find((row) => row.report)!)}
                  className="ml-auto inline-flex items-center gap-1 rounded px-1 py-0.5 text-ink-soft transition-colors hover:text-ink"
                >
                  <ScanLine className="size-3" aria-hidden />
                  看导出体检
                </button>
              )}
            </div>
          )}
          {results.length > 0 && (
            <ul className="grid gap-1 rounded-xl border border-line/60 bg-surface-2/40 p-1.5">
              {results.map((row) => {
                const Icon = FORMATS.find((f) => f.id === row.format)?.icon ?? FileText;
                const failed = !row.ok;
                return (
                  <li
                    key={row.format}
                    className={cn(
                      'flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px]',
                      failed ? 'bg-destructive/6' : 'bg-surface/70',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
                    <span className="shrink-0 font-medium">{FORMAT_LABEL[row.format]}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-soft" title={row.fileName}>
                      {row.fileName || '—'}
                    </span>
                    {failed ? (
                      <span className="shrink-0 text-destructive">
                        {row.canceled ? '已取消' : '失败'}
                      </span>
                    ) : (
                      <span className="shrink-0 text-ink-faint">
                        {row.pages ? `${row.pages} 页` : row.bytes ? formatBytes(row.bytes) : '已完成'}
                      </span>
                    )}
                    {!failed && row.filePath && (
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => void handleOpenHistoryFile({
                            ts: Date.now(), projectId: project.id, projectName: project.name,
                            format: row.format, fileName: row.fileName, filePath: row.filePath,
                            photoCount: selectedPhotos.length, ok: true,
                          })}
                          className="rounded p-1 text-ink-faint transition-colors hover:text-ink"
                          title="打开文件"
                          aria-label={`打开 ${row.fileName}`}
                        >
                          <FileText className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void revealFile(row.filePath)}
                          className="rounded p-1 text-ink-faint transition-colors hover:text-ink"
                          title="打开所在文件夹"
                          aria-label={`在文件夹中显示 ${row.fileName}`}
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    {failed && !row.canceled && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 shrink-0 px-2 text-[11.5px]"
                        disabled={exporting}
                        onClick={() => void handleRetryFormat(row.format)}
                      >
                        重试这一项
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* 指定文件夹写不进去时，必须说清文件到底落在哪 —— 不能让用户以为在 D:\ 里 */}
          {results.some((row) => row.failedReason) && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
              {results
                .filter((row) => row.failedReason)
                .map((row) => (
                  <p key={row.format}>
                    {FORMAT_LABEL[row.format]} 没能写入选定的文件夹（{row.failedReason}）。
                    {row.downloadPath
                      ? `文件已存到下载目录：${row.downloadPath}`
                      : '文件已改存到系统下载目录，可以点「打开所在文件夹」找到它。'}
                  </p>
                ))}
            </div>
          )}

          {results.some((row) => !row.ok) && (
            <p className="text-[12px] text-ink-faint">
              失败的格式没有写入任何文件，其余成功的可以在这里直接打开；改完再点「重试这一项」就行。
            </p>
          )}

          <ExportPreflight
            items={preflightItems}
            open={preflightOpen}
            onOpenChange={setPreflightOpen}
            onFix={(item) => void handleFixPreflight(item)}
            onIgnore={handleIgnorePreflight}
            disabled={exporting}
          />

          <ExportHistoryList
            entries={history}
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            onOpenFile={(entry) => void handleOpenHistoryFile(entry)}
            onReveal={handleRevealHistory}
            onCopyPath={(entry) => void handleCopyHistoryPath(entry)}
            onReuse={handleReuseHistory}
            onClear={() => void handleClearHistory()}
            disabled={exporting}
          />
        </div>

        <DialogFooter className="border-t border-line/60 pt-4">
          <div className="mr-auto min-w-0 text-[11.5px] text-ink-faint">
            <span className="truncate">
              {selectedPhotos.length} 张 · 约 {pageEstimate ? pageEstimate.total : '—'} 页 · {fileNamePreview}
            </span>
            {preflightHint ? (
              <span className="ml-2 text-amber-600 dark:text-amber-400">{preflightHint}</span>
            ) : null}
          </div>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={exporting}>
            取消
          </Button>
          <Button className="rounded-full px-4" onClick={() => void handleExport()} disabled={disabled}>
            {exporting ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                {runStep ? `第 ${runStep.index}/${runStep.total} 个 · ${FORMAT_LABEL[runStep.format]}` : '导出中…'}
              </>
            ) : (
              `导出 ${queue.length > 1 ? `${queue.length} 个格式` : FORMAT_TEXT[format]}`
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
      <ExportAuditSheet
        open={auditOpen}
        onOpenChange={setAuditOpen}
        report={auditReport}
        fileName={auditFileName}
        filePath={auditFilePath}
        aiEnabled={auditEnabled}
        onReveal={(path) => void revealFile(path)}
      />
    </>
  );
}

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label className="text-[14px] font-normal text-ink-mid">{label}</Label>
      {children}
    </div>
  );
}

function BlockRow({
  id,
  index,
  dropped,
  canRemove,
  onRemove,
}: {
  id: PhotoBlockId;
  index: number;
  dropped: boolean;
  canRemove: boolean;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const meta = BLOCK_MAP[id];

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 20 : undefined }}
      className={cn(
        'group/block flex items-center gap-1.5 rounded-[8px] border px-1.5 py-[5px] transition-colors duration-150',
        dropped ? 'border-amber-500/40 bg-amber-500/5' : 'border-line/45 bg-surface/60',
        isDragging && 'border-ink/40 shadow-[var(--elev-2)]',
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`拖动「${meta?.label ?? id}」调整顺序`}
        className="cursor-grab touch-none text-ink-faint/50 transition-colors hover:text-ink active:cursor-grabbing"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <span className="w-4 text-center font-mono text-[11px] text-ink-faint/70">{index + 1}</span>
      <span className="text-[13px] text-ink">{meta?.label ?? id}</span>
      <span className="min-w-0 flex-1 truncate text-[11px] text-ink-faint">{dropped ? '装不下会省掉' : meta?.hint}</span>
      <button
        type="button"
        onClick={onRemove}
        disabled={!canRemove}
        aria-label={`不印「${meta?.label ?? id}」`}
        className="shrink-0 rounded p-0.5 text-ink-faint/60 transition-colors hover:text-ink disabled:opacity-30"
      >
        <Minus className="h-3 w-3" />
      </button>
    </li>
  );
}
