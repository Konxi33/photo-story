// src/app/projects/[projectId]/workbench-client.tsx
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AlertCircle, Loader2 } from 'lucide-react';

import { toast } from 'sonner';

import { cn } from '@/lib/utils';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { AppHeader } from '@/components/workbench/AppHeader';
import { Button } from '@/components/ui/button';
import { BatchToolbar, type PhotoFilter, type PhotoView } from '@/components/workbench/BatchToolbar';
import { BatchTagsDialog } from '@/components/workbench/BatchTagsDialog';
import { ChapterAssignDialog } from '@/components/workbench/ChapterAssignDialog';
import { ChapterMenu } from '@/components/workbench/ChapterMenu';
import { ExportDialog } from '@/components/workbench/ExportDialog';
import { FilterSheet } from '@/components/workbench/FilterSheet';
import { GenStyleSheet } from '@/components/workbench/GenStyleSheet';
import { PhotoEditorSheet } from '@/components/workbench/PhotoEditorSheet';
import { PhotoGrid } from '@/components/workbench/PhotoGrid';
import { SettingsDialog } from '@/components/workbench/SettingsDialog';
import { ShortcutSheet } from '@/components/workbench/ShortcutSheet';
import { StatusBar } from '@/components/workbench/StatusBar';
import { TitleClinicDialog } from '@/components/workbench/TitleClinicDialog';
import { UploadDropzone } from '@/components/workbench/UploadDropzone';
import {
  API_ROUTES,
  DEFAULT_CONCURRENCY,
  DEFAULT_MAX_RETRIES,
  DEFAULT_TIMEOUT_MS,
  ROUTES,
  STORAGE_KEY_APP_SETTINGS,
} from '@/config/app';
import {
  DEFAULT_TITLE_RANGE,
  DEFAULT_TITLE_STYLE,
  clampTitleRange,
  normalizeTitleStyle,
} from '@/config/styles';
import { analyzePhotoLocally, runBatchAnalysis } from '@/lib/ai';
import { loadAnalyzeStyle } from '@/lib/ai/analyze-style';
import { deriveSceneTitle, isPropLabelTitle } from '@/lib/ai/polish';
import { pageHint } from '@/lib/export/blocks';
import { scorePhoto } from '@/lib/score/dispatch';
import { isTextEntryTarget } from '@/lib/shortcuts';
import { AssetRepository, KvRepository, PhotoRepository, ProjectRepository } from '@/lib/db';
import { isRegenerable, repairStuckPhotos } from '@/lib/db/repair';
import { recallProject, rememberProject } from '@/lib/db/session-cache';
import { veilIn, veilOut } from '@/lib/page-veil';
import {
  describeRegenerateConfirm,
  formatSelectionSummary,
  planRegenerateAll,
  planRetryFailed,
  planSelectedRegenerate,
  summarizeSelection,
  type RegeneratePlan,
} from '@/lib/workbench/batch-select';
import {
  assignPhotos,
  chapterLabel,
  chapterMap,
  createChapterWithPhotos,
  describeMove,
  pruneChapters,
  removePhotos,
  summarizeChapters,
  type ChapterSummary,
} from '@/lib/workbench/chapter-ops';
import { resolveWorkbenchShortcut, stepIndex } from '@/lib/workbench/keyboard';
import {
  EMPTY_FILTER,
  DEFAULT_SORT_ID,
  collectTags,
  countActiveFilters,
  filterPhotos,
  formatFilterCount,
  loadView,
  saveView,
  sortPhotos,
  type WorkbenchFilter,
} from '@/lib/workbench/photo-filter';
import {
  buildAdoption,
  diagnoseTitles,
  quickTitleWarnings,
  type TitleClinicResult,
} from '@/lib/workbench/title-clinic';
import { createChapter, readBook, writeBook, type BookChapter } from '@/lib/book/store';
import type {
  AiConfigPublic,
  AppSettings,
  BatchRunState,
  NarrativeStyle,
  Photo,
  PhotoError,
  Project,
  StoryLength,
  TitleRange,
  TitleStyle,
} from '@/types/domain';

type LoadStatus = 'loading' | 'ready' | 'missing';

/** 0.8.8：缩略图预览的并行批量。8 张一批是「第一次出图够快」和「别一次性压满 IO」的折中。 */
const PREVIEW_BATCH = 8;

interface GenSettings {
  concurrency: number;
  timeoutMs: number;
  maxRetries: number;
  titleStyle: TitleStyle;
  /** 0.8.2 补丁：标题字数范围，用户可在写作面板里改 */
  titleRange: TitleRange;
  narrativeStyle: NarrativeStyle;
  storyLength: StoryLength;
}

/**
 * 0.9.4：从 URL 路径里取项目 id，而不是 useParams()。
 *
 * 静态导出（真本地程序）时 /projects/[projectId] 只预渲染了一个模板页
 * /projects/__id__.html，任何真实 id 都由 Electron 的协议层回退到它。
 * 实测在这种回退下 useParams() 拿到的是模板里的哨兵值「__id__」，
 * 而 usePathname() 拿到的是地址栏里的真实路径 —— 所以 id 从路径解析。
 */
function projectIdFromPath(pathname: string | null): string {
  if (!pathname) return '';
  const rest = pathname.replace(/^\/projects\/?/, '').replace(/\/+$/, '');
  const seg = rest.split('/')[0] ?? '';
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export default function WorkbenchPage() {
  const pathname = usePathname();
  const router = useRouter();
  const projectId = projectIdFromPath(pathname);

  const [status, setStatus] = useState<LoadStatus>(() => (recallProject(projectId) ? 'ready' : 'loading'));
  const [project, setProject] = useState<Project | null>(() => recallProject(projectId));
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [filter, setFilter] = useState<PhotoFilter>('all');
  const [hasKey, setHasKey] = useState(false);
  const [previews, setPreviews] = useState<Record<string, string>>({});

  const [settingsOpen, setSettingsOpen] = useState(false);
  // 0.7.7：「写法」面板——标题风格/叙事笔法/故事长度，项目里直接改
  const [styleOpen, setStyleOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [editingPhotoId, setEditingPhotoId] = useState<string | null>(null);
  const [batchTagsOpen, setBatchTagsOpen] = useState(false);

  const [batchStatus, setBatchStatus] = useState<BatchRunState>({
    status: 'idle',
    done: 0,
    total: 0,
  });
  const [scoring, setScoring] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenStopping, setRegenStopping] = useState(false);
  const [regenProgress, setRegenProgress] = useState({ done: 0, total: 0 });
  /** 0.8.9：「重新生成所选」的二次确认——勾选里有已生成内容时才挂这一份计划 */
  const [regenConfirm, setRegenConfirm] = useState<RegeneratePlan | null>(null);
  const [photosPending, setPhotosPending] = useState(false);
  /** 0.8.8：第一批缩略图还没落地。帷幕要等它 —— 否则揭开的是空格子。 */
  const [previewsPending, setPreviewsPending] = useState(false);
  const [deleteMode, setDeleteMode] = useState<'selected' | 'all' | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const stopRef = useRef(false);
  /** 0.8.8：页面是否还挂在树上。批量生成跑起来要几十秒，用户很可能已经走了。 */
  const mountedRef = useRef(true);

  // ---- 0.9.0：工作台的视图层 --------------------------------------------------
  // 筛选与排序是「看的方式」，不进数据库：排序绝不改写 photo.order，筛选绝不改 selected。
  const [workFilter, setWorkFilter] = useState<WorkbenchFilter>(EMPTY_FILTER);
  const [sortId, setSortId] = useState<string>(DEFAULT_SORT_ID);
  const [filterOpen, setFilterOpen] = useState(false);
  const [chapters, setChapters] = useState<BookChapter[]>([]);
  /** 章节移入对话框：null 关闭；count 是要移的张数 */
  const [chapterMove, setChapterMove] = useState<{ mode: 'list' | 'create'; count: number } | null>(null);
  const [clinic, setClinic] = useState<TitleClinicResult | null>(null);
  const [clinicBusy, setClinicBusy] = useState(false);
  /** 键盘光标：J/K 移动的那张。和「选中」是两件事，光标只是看。 */
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /**
   * 0.9.0：批量生成 / 重新生成 / 批量补评分的互斥闸门。
   * 以前两条循环各自只看自己的 state，能同时开跑同一批照片 —— AI 请求翻倍、
   * 停止时两边一起停、最终状态由最后写入者决定（可能把成功的写回失败）。
   */
  const busyRef = useRef<'batch' | 'regen' | 'score' | null>(null);
  /** 视图偏好只恢复一次，之后由用户的选择说了算 */
  const viewRestoredRef = useRef(false);
  /**
   * 键盘流要读到「当前看到的那一屏」（筛选 + 排序之后）和光标那一张，
   * 但它们在组件下半部分才算得出来。用一个每次渲染刷新的引用桥接，
   * 免得把整段键盘逻辑挪到文件末尾、离状态声明太远。
   */
  const kbRef = useRef<{ list: Photo[]; active: Photo | null }>({ list: [], active: null });

  /**
   * 0.8.1：从书架点进来时，列表页先盖了一层帷幕（见 lib/page-veil）。
   * 工作台挂载、首帧画完之后把帷幕抹掉，配合根节点上的 ps-workbench-enter
   * 就是「镜头推进去、落定」。
   *
   * 0.8.5：改成等数据真的就位再揭幕。
   * 0.8.1 是挂载就揭，底下其实还是空壳，揭完 60ms 内容才长出来 ——
   * 盖一下、揭一下、再跳一下，看起来就成了「一闪屏就到下一个界面」。
   *
   * 0.8.8：条件从「status === 'ready'」收紧成
   *   status==='ready' && 照片列表已到 && 第一批缩略图已落地（或本来就没有照片）
   * 因为 status 在 ProjectRepository.get 一返回就是 ready —— 那只是项目这一条记录，
   * 早于照片列表（20 条）和预览 objectURL。于是：雾散 → 空格子 → 缩略图逐张淡入
   * → 统计条（photos.length>0 才渲染）和进度条突然出现把内容下推。
   * 这一串就是用户说的「一闪一闪」。
   *
   * 兜底：veilOut 内部还有 SAFETY_MS（不删），真有哪一步卡住，雾也会自己退场。
   */
  const veilLifted = useRef(false);
  /**
   * 0.8.5：工作台的「落定」动画不再在挂载时自己播，而是等帷幕揭开的**同一刻**再播
   * （veilOut 的 onReveal）。默认 false = 不加动画类，
   * 页面本身就是可见的（动画没来也不会白屏）。
   */
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (veilLifted.current) return;
    // 0.8.8：status 只是「项目这一条记录读到了」；照片和缩略图各有自己的旗子。
    // previews 那条还要再等等：照片刚 setPhotos 的那一帧，预览 effect 还没来得及
    // 把 previewsPending 立起来，光看旗子会在这一帧就把帷幕揭开 —— 又回到空格子。
    // 所以直接要求「已经有第一批缩略图」；真一张都解析不出来，2s 的 SAFETY_MS 兜底。
    // 「项目不存在」要立刻揭：那块提示本身就是终点，没有内容会再来，
    // 让它多蒙 2 秒只会像卡死。
    if (status === 'missing') {
      veilLifted.current = true;
      veilOut(0);
      return;
    }
    const previewsReady = photos.length === 0 || Object.keys(previews).length > 0;
    if (status !== 'ready' || photosPending || previewsPending || !previewsReady) return;
    veilLifted.current = true;
    // 两帧：一帧让照片墙完成布局，一帧让首帧样式生效，然后再揭
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        veilOut(0, () => setSettling(true));
      });
    });
  }, [status, photosPending, previewsPending, photos.length, previews]);
  const [genSettings, setGenSettings] = useState<GenSettings>({
    concurrency: DEFAULT_CONCURRENCY,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxRetries: DEFAULT_MAX_RETRIES,
    titleStyle: DEFAULT_TITLE_STYLE,
    titleRange: DEFAULT_TITLE_RANGE,
    narrativeStyle: 'essay',
    storyLength: 'medium',
  });

  // 视图偏好：网格 / 照片墙 + 列数，存本地
  const [view, setView] = useState<PhotoView>('grid');
  const [columns, setColumns] = useState<number>(3);

  /**
   * 0.8.8：离开工作台时掐掉还在跑的批量生成。
   * 以前用户点了「批量生成」又马上返回书架，那个循环会继续跑到底：
   * 每张照片都往一个已经不存在的页面 setState，还占着 IndexedDB 和模型额度；
   * 返回再进来时又叠上第二次读照片，于是「卡卡的」。
   * stopRef 是 runBatchAnalysis 的 shouldStop 钩子，置 true 后它会在当前这批之后停下。
   */
  useEffect(
    () => () => {
      mountedRef.current = false;
      stopRef.current = true;
    },
    [],
  );

  useEffect(() => {
    void (async () => {
      try {
        const saved = await KvRepository.get<{ view: PhotoView; columns: number }>(
          'ui:workbenchView',
        );
        if (saved) {
          setView(saved.view === 'wall' ? 'wall' : 'grid');
          if (typeof saved.columns === 'number') setColumns(saved.columns);
        }
      } catch {
        // 用默认视图
      }
    })();
  }, []);

  const changeView = (next: PhotoView): void => {
    setView(next);
    void KvRepository.set('ui:workbenchView', { view: next, columns }).catch(() => undefined);
  };

  /**
   * 0.9.0：筛选与排序偏好按项目存在 localStorage。
   * 刷新页面后「只看 80 分以上、带『夜景』标签」还在，不用重新点一遍。
   */
  useEffect(() => {
    if (viewRestoredRef.current) return;
    viewRestoredRef.current = true;
    const saved = loadView(projectId);
    if (!saved) return;
    setWorkFilter(saved.filter);
    setSortId(saved.sortId);
  }, [projectId]);

  useEffect(() => {
    saveView(projectId, { filter: workFilter, sortId, columns });
  }, [projectId, workFilter, sortId, columns]);

  const resetWorkFilter = (): void => {
    setWorkFilter({ ...EMPTY_FILTER });
    setSortId(DEFAULT_SORT_ID);
  };

  /** 0.9.0：章节归属存在 ps:book 里（成书编排用的同一份数据），工作台只是另一个入口。 */
  const reloadChapters = useCallback(async (): Promise<void> => {
    try {
      const book = await readBook(projectId);
      setChapters(book?.chapters ?? []);
    } catch {
      setChapters([]);
    }
  }, [projectId]);

  useEffect(() => {
    void reloadChapters();
  }, [reloadChapters]);

  const persistChapters = useCallback(
    async (next: BookChapter[]): Promise<void> => {
      const cleaned = pruneChapters(next, new Set(photos.map((photo) => photo.id)));
      setChapters(cleaned);
      try {
        await writeBook({ projectId, chapters: cleaned, updatedAt: Date.now() });
      } catch {
        toast.error('章节没存上，请再试一次');
        void reloadChapters();
      }
    },
    [photos, projectId, reloadChapters],
  );

  const changeColumns = (next: number): void => {
    setColumns(next);
    void KvRepository.set('ui:workbenchView', { view, columns: next }).catch(() => undefined);
  };

  const loadGenSettings = async (): Promise<void> => {
    try {
      const saved = await KvRepository.get<AppSettings>(STORAGE_KEY_APP_SETTINGS);
      if (saved) {
        setGenSettings({
          concurrency: saved.concurrency,
          timeoutMs: saved.timeoutMs,
          maxRetries: saved.maxRetries,
          titleStyle: normalizeTitleStyle(saved.titleStyle),
          titleRange: clampTitleRange(saved.titleRange),
          narrativeStyle: saved.narrativeStyle ?? 'essay',
          storyLength: saved.storyLength ?? 'medium',
        });
      }
    } catch {
      // 读取失败就用默认值
    }
  };

  useEffect(() => {
    void loadGenSettings();
  }, []);

  /**
   * 0.9.0：工作台键盘流（Ctrl+Enter 也在这里，一起收口）。
   *
   * 老版本这里只有 Ctrl+Enter，而且不看事件来源 —— 照片编辑器开着、在故事框里按
   * Ctrl+Enter 会悄悄开跑批量生成并覆盖正在编辑的内容。现在统一走
   * `resolveWorkbenchShortcut`（排除输入框、AltGr、输入法组字、修饰键组合），
   * 弹窗/面板打开时只保留 Esc，避免在确认框里按 X 把背后的照片取消选中。
   */
  const overlayOpen =
    editingPhotoId !== null ||
    settingsOpen ||
    styleOpen ||
    exportOpen ||
    batchTagsOpen ||
    filterOpen ||
    chapterMove !== null ||
    clinic !== null ||
    preflightOpen ||
    deleteMode !== null ||
    regenConfirm !== null ||
    shortcutsOpen;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Ctrl/Cmd + Enter：批量生成（输入框里的组合键留给输入框，例如编辑器里保存）
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Enter') {
        if (isTextEntryTarget(e.target) || e.isComposing || overlayOpen) return;
        e.preventDefault();
        void handleBatchGenerate();
        return;
      }

      const action = resolveWorkbenchShortcut(e, { overlayOpen });
      if (!action) return;

      const { list, active } = kbRef.current;

      const step = (delta: number): void => {
        if (list.length === 0) return;
        const current = activePhotoId
          ? list.findIndex((photo) => photo.id === activePhotoId)
          : -1;
        const next = stepIndex(current, delta, list.length);
        if (next >= 0) setActivePhotoId(list[next].id);
      };

      switch (action) {
        case 'next-photo':
          e.preventDefault();
          step(1);
          return;
        case 'prev-photo':
          e.preventDefault();
          step(-1);
          return;
        case 'open-editor': {
          e.preventDefault();
          const target =
            (activePhotoId && photos.find((photo) => photo.id === activePhotoId)) ??
            list[0] ??
            photos[0];
          if (target) setEditingPhotoId(target.id);
          return;
        }
        case 'toggle-select': {
          e.preventDefault();
          const target = active ?? list[0] ?? photos[0];
          if (target) void handleToggleSelect(target.id);
          return;
        }
        case 'select-all':
          e.preventDefault();
          void handleSelectAllVisible();
          return;
        case 'delete-selected': {
          e.preventDefault();
          if (!photos.some((photo) => photo.selected)) {
            toast('还没有选中照片', { description: '按 X 勾选，或 Shift + A 全选' });
            return;
          }
          setDeleteMode('selected');
          return;
        }
        case 'batch-generate':
          e.preventDefault();
          void handleBatchGenerate();
          return;
        case 'help-shortcuts':
          e.preventDefault();
          setShortcutsOpen(true);
          return;
        case 'escape': {
          // Esc 只关最上面那一层；都关着才取消选择
          if (filterOpen) setFilterOpen(false);
          else if (chapterMove !== null) setChapterMove(null);
          else if (clinic !== null) setClinic(null);
          else if (shortcutsOpen) setShortcutsOpen(false);
          else if (deleteMode !== null) setDeleteMode(null);
          else if (preflightOpen) setPreflightOpen(false);
          else if (regenConfirm !== null) setRegenConfirm(null);
          else if (editingPhotoId !== null) setEditingPhotoId(null);
          else if (settingsOpen) setSettingsOpen(false);
          else if (styleOpen) setStyleOpen(false);
          else if (batchTagsOpen) setBatchTagsOpen(false);
          else if (photos.some((photo) => photo.selected)) void handleClearSelection();
          return;
        }
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    photos,
    activePhotoId,
    overlayOpen,
    filterOpen,
    chapterMove,
    clinic,
    shortcutsOpen,
    deleteMode,
    preflightOpen,
    regenConfirm,
    editingPhotoId,
    settingsOpen,
    styleOpen,
    batchTagsOpen,
    exportOpen,
    batchStatus.status,
    genSettings,
  ]);

  /* 0.5.6：命令面板搜到某张照片会带 ?photo=<id> 过来，直接把这页详情打开 */
  useEffect(() => {
    if (photos.length === 0) return;
    const target = new URLSearchParams(window.location.search).get('photo');
    if (!target) return;
    if (!photos.some((photo) => photo.id === target)) return;
    setEditingPhotoId((prev) => prev ?? target);
    // 用完把参数擦掉，免得刷新/返回时又弹一次
    window.history.replaceState(null, '', window.location.pathname);
  }, [photos]);

  useEffect(() => {
    let cancelled = false;
    // 0.7.3：记住「上次在哪个项目」，首页的「继续上次」直接用它
    try {
      window.localStorage.setItem('ps:last-project', projectId);
    } catch {
      /* 隐身模式 / 配额满：不影响使用 */
    }
    // 有缓存就先画出来（标题、操作栏立刻可见），再去后台刷新真实数据
    const cached = recallProject(projectId);
    if (cached) {
      setProject(cached);
      setStatus('ready');
      // 照片列表还没到手：先亮出「照片还在读」，别让人以为页面是空的
      setPhotosPending(true);
    } else {
      setStatus('loading');
      setPhotosPending(false);
    }

    void (async () => {
      // 0.6.4：先拿项目本身（一条记录，秒回），照片列表单独拿。
      // 之前是 Promise.all 一起等：批量重生成正往库里写 20 张大图时，
      // 读照片会被拖住，页面就停在骨架屏上 —— 用户看到的就是「点项目进不去」。
      try {
        const loadedProject = await ProjectRepository.get(projectId);
        if (cancelled) return;
        if (!loadedProject) {
          if (!cached) setStatus('missing');
          return;
        }
        setProject(loadedProject);
        rememberProject(loadedProject);
        setStatus('ready');
      } catch (error) {
        if (cancelled) return;
        // 读失败但有缓存时不要把已经画出来的页面又打回骨架屏
        if (cached) return;
        setStatus('missing');
        toast.error('加载项目失败', { description: (error as Error).message });
        return;
      }

      const loadPhotos = async (): Promise<void> => {
        setPhotosPending(true);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const loadedPhotos = await Promise.race([
            PhotoRepository.listByProject(projectId),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), 8000);
            }),
          ]);
          if (cancelled) return;
          if (loadedPhotos) setPhotos(loadedPhotos);
          // 超时就先空着，界面给「重新读取」按钮，绝不让用户对着骨架屏干等
        } catch (error) {
          if (cancelled) return;
          toast.error('读取照片失败', { description: (error as Error).message });
        } finally {
          if (timer) clearTimeout(timer);
          // 0.8.8 修：原来 `setPhotosPending(false)` 只在成功分支里调，
          // 8 秒超时/读失败这两条路走完 pending 永远停在 true ——
          // 「照片还在读」的横幅和骨架就一直挂着，页面看着像卡死。
          if (!cancelled) setPhotosPending(false);
        }
      };
      await loadPhotos();

      // 0.9.0：上次批量中途崩溃/强退会在库里留下「永远处理中」的照片。
      // 首页加载时会兜底修，但用户直接进工作台（或一直不关这个页面）就没人修；
      // 这些照片既不会显示完成，也不会被批量生成挑中。这里修一次，修好了几张就重读列表。
      void repairStuckPhotos(projectId).then((n) => {
        if (cancelled || n === 0) return;
        void PhotoRepository.listByProject(projectId)
          .then((list) => {
            if (!cancelled) setPhotos(list);
          })
          .catch(() => undefined);
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(API_ROUTES.settings, { cache: 'no-store' });
        const data = (await res.json()) as AiConfigPublic;
        if (!cancelled) setHasKey(Boolean(data.hasKey));
      } catch {
        if (!cancelled) setHasKey(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const urlsRef = useRef<Map<string, string>>(new Map());

  /**
   * 0.8.8：缩略图预览改成**每批 8 张并行**，且每批一到就 setPreviews。
   *
   * 以前是一个 for 循环里 `await` 单张，20 张照片 = 20 次串行的 IndexedDB 往返，
   * 最后才一次性 setPreviews。于是帷幕揭开时格子全是空的，然后缩略图一张一张淡入
   * —— 用户看到的「一闪一闪」有一半是这个。现在第一批（≤8 张）就位就能揭幕。
   */
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const alive = new Set(photos.map((p) => p.id));

      for (const [id, url] of urlsRef.current) {
        if (!alive.has(id)) {
          URL.revokeObjectURL(url);
          urlsRef.current.delete(id);
        }
      }

      // 已经在手上的（上一轮解析过的）先并进去，避免重新读一遍
      const known: Record<string, string> = {};
      for (const photo of photos) {
        const cached = urlsRef.current.get(photo.id);
        if (cached) known[photo.id] = cached;
      }
      if (!cancelled && Object.keys(known).length > 0) {
        setPreviews((prev) => ({ ...prev, ...known }));
      }

      const missing = photos.filter((photo) => !urlsRef.current.has(photo.id));
      // 没有待解析的就不要再挂「预览还在读」的旗子，否则帷幕只能等 2s 兜底
      if (!cancelled) setPreviewsPending(missing.length > 0);

      for (let i = 0; i < missing.length; i += PREVIEW_BATCH) {
        const batch = missing.slice(i, i + PREVIEW_BATCH);
        const urls = await Promise.all(
          batch.map(async (photo): Promise<[string, string] | null> => {
            try {
              const asset = await AssetRepository.get(photo.id, 'preview');
              if (!asset || cancelled) return null;
              const url = URL.createObjectURL(asset.blob);
              urlsRef.current.set(photo.id, url);
              return [photo.id, url];
            } catch {
              // 单张缩略图失败不影响其他卡片
              return null;
            }
          }),
        );
        if (cancelled) return;
        const done: Record<string, string> = {};
        for (const hit of urls) if (hit) done[hit[0]] = hit[1];
        // 每批落地就补一次：格子是一批一批亮起来的，不是最后一口气全亮
        if (Object.keys(done).length > 0) setPreviews((prev) => ({ ...prev, ...done }));
        // 第一批到了就允许揭幕（哪怕一张都没解析出来，也不能一直盖着）
        setPreviewsPending(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [photos]);

  useEffect(() => {
    const map = urlsRef.current;
    return () => {
      for (const url of map.values()) URL.revokeObjectURL(url);
      map.clear();
    };
  }, []);

  const stats = useMemo(() => {
    const total = photos.length;
    const success = photos.filter((p) => p.status === 'success').length;
    const failed = photos.filter((p) => p.status === 'failed').length;
    const processing = photos.filter((p) => p.status === 'processing').length;
    const pending = photos.filter((p) => p.status === 'idle').length;
    const selected = photos.filter((p) => p.selected).length;
    return { total, success, failed, processing, pending, selected };
  }, [photos]);

  // 0.8.9：勾选里有多少张已经有内容，「重新生成所选」据此决定是否弹确认
  const selectionSummary = useMemo(() => summarizeSelection(photos), [photos]);
  const selectionText = formatSelectionSummary(selectionSummary);

  // 0.7.7：生成完成度（0–100）。100 时界面不再画进度条，见体征条里的注释。
  const doneRatio = Math.round((stats.success / Math.max(1, stats.total)) * 100);
  const handleToggleSelect = async (id: string): Promise<void> => {
    const target = photos.find((p) => p.id === id);
    if (!target) return;
    try {
      const updated = await PhotoRepository.update(id, { selected: !target.selected });
      setPhotos((prev) => prev.map((p) => (p.id === id ? updated : p)));
    } catch (error) {
      toast.error('更新勾选失败', { description: (error as Error).message });
    }
  };

  /**
   * 0.4.2：按评分选片——挑高分照片做「精选集」时，不必一张张点。
   * 只动勾选状态，不碰照片内容。
   */
  const handleSelectByScore = async (minScore: number): Promise<void> => {
    const hits = photos.filter(
      (p) => typeof p.analysis?.score?.overall === 'number' && (p.analysis?.score?.overall ?? 0) >= minScore,
    );

    if (hits.length === 0) {
      toast.error(`没有 ${minScore} 分以上的照片`, { description: '先去评分页补评分' });
      return;
    }

    const checkedIds = new Set(hits.map((p) => p.id));
    try {
      await PhotoRepository.updateMany(
        photos.map((p) => p.id),
        { selected: false },
      );
      await PhotoRepository.updateMany([...checkedIds], { selected: true });
      setPhotos((prev) => prev.map((p) => ({ ...p, selected: checkedIds.has(p.id) })));
      toast.success(`已选 ${hits.length} 张`, { description: `评分 ≥ ${minScore} 的照片` });
    } catch (error) {
      toast.error('选片失败', { description: (error as Error).message });
    }
  };

  /**
   * 0.5.0：智能精选。
   *
   * 挑「最好的 N 张」时，纯按分数选出来往往全是同一类片子（一组夜景里分最高的
   * 五张全是长曝车轨）。所以按分数从高到低走一遍，同时限制同一题材的占比，
   * 选不满再回填，保证成书里题材不重复。
   */
  const handleSmartSelect = async (target: number): Promise<void> => {
    const pool = photos.filter(
      (p) =>
        p.status === 'success' &&
        typeof p.analysis?.score?.overall === 'number' &&
        p.analysis?.score,
    );

    if (pool.length === 0) {
      toast.error('还没有可用于精选的评分', { description: '先在评分页批量补分' });
      return;
    }

    const sorted = [...pool].sort(
      (a, b) => (b.analysis?.score?.overall ?? 0) - (a.analysis?.score?.overall ?? 0),
    );
    const cap = Math.max(1, Math.ceil(target / 3));
    const used = new Map<string, number>();
    const picked: string[] = [];

    for (const photo of sorted) {
      if (picked.length >= target) break;
      const key = photo.analysis?.tags?.[0] ?? photo.analysis?.mood ?? '';
      if (key) {
        const count = used.get(key) ?? 0;
        if (count >= cap && sorted.length > target) continue;
        used.set(key, count + 1);
      }
      picked.push(photo.id);
    }

    for (const photo of sorted) {
      if (picked.length >= target) break;
      if (!picked.includes(photo.id)) picked.push(photo.id);
    }

    const set = new Set(picked);
    try {
      await PhotoRepository.updateMany(
        photos.map((p) => p.id),
        { selected: false },
      );
      await PhotoRepository.updateMany(picked, { selected: true });
      setPhotos((prev) => prev.map((p) => ({ ...p, selected: set.has(p.id) })));
      toast.success(`已精选 ${picked.length} 张`, {
        description: '按评分从高到低，同题材最多占三分之一',
      });
    } catch (error) {
      toast.error('精选失败', { description: (error as Error).message });
    }
  };

  /**
   * 0.8.9：全选只选「当前看得见」的照片。
   * 筛选（成功/失败/已选）和搜索关键字生效时，屏幕上是三张，就不该把
   * 看不见的二十张也勾上——尤其是紧接着要「重新生成所选」，看不见的会被一起重跑。
   */
  const handleSelectAllVisible = async (): Promise<void> => {
    // 0.9.0：跟着「当前看到的那一屏」走 —— 筛选面板里的条件与排序都算在内
    const ids = filteredPhotos.map((photo) => photo.id);
    if (ids.length === 0) {
      toast('当前没有可勾选的照片', { description: '换一个筛选条件或清空搜索' });
      return;
    }
    const checked = new Set(ids);
    try {
      await PhotoRepository.updateMany(ids, { selected: true });
      setPhotos((prev) =>
        prev.map((p) => (checked.has(p.id) ? { ...p, selected: true } : p)),
      );
      toast.success(`已勾选 ${ids.length} 张`, {
        description:
          activeFilterCount > 0 ? '只含当前筛出来的照片' : undefined,
      });
    } catch (error) {
      toast.error('批量更新失败', { description: (error as Error).message });
    }
  };

  /** 清空选择：所有照片都取消，不受筛选影响（免得看不见的还留着勾） */
  const handleClearSelection = async (): Promise<void> => {
    const ids = photos.map((p) => p.id);
    try {
      await PhotoRepository.updateMany(ids, { selected: false });
      setPhotos((prev) => prev.map((p) => ({ ...p, selected: false })));
    } catch (error) {
      toast.error('批量更新失败', { description: (error as Error).message });
    }
  };

  const handleDelete = async (id: string): Promise<void> => {
    const photo = photos.find((p) => p.id === id);
    if (!photo) return;

    try {
      // 0.5.6：删到回收站（不再是直接抹掉），点撤销就地恢复
      await PhotoRepository.softDelete([id]);
      setPhotos((prev) => prev.filter((p) => p.id !== id));
      toast('已移到回收站', {
        description: '8 秒内可撤销，也可以在「回收站」里找回',
        action: {
          label: '撤销',
          onClick: () => {
            void (async () => {
              await PhotoRepository.restore([id]);
              setPhotos(await PhotoRepository.listByProject(projectId));
              toast.success('已恢复 1 张');
            })();
          },
        },
        duration: 8000,
      });
    } catch (error) {
      toast.error('删除失败', { description: (error as Error).message });
    }
  };

  /** 0.4.0：批量删除（所选 / 全部），调用前已二次确认；0.5.6 起进回收站 */
  const handleDeleteBatch = async (mode: 'selected' | 'all'): Promise<void> => {
    const targets = mode === 'all' ? photos : photos.filter((p) => p.selected);
    if (targets.length === 0) {
      toast('没有可删除的照片', { description: '先勾选照片，或改用「全部删除」' });
      return;
    }

    const ids = targets.map((p) => p.id);
    try {
      await PhotoRepository.softDelete(ids);
      const idSet = new Set(ids);
      setPhotos((prev) => prev.filter((p) => !idSet.has(p.id)));
      toast.success('已移到回收站 ' + ids.length + ' 张', {
        description: '8 秒内可撤销，也可以在「回收站」里找回',
        action: {
          label: '撤销',
          onClick: () => {
            void (async () => {
              await PhotoRepository.restore(ids);
              setPhotos(await PhotoRepository.listByProject(projectId));
              toast.success('已恢复 ' + ids.length + ' 张');
            })();
          },
        },
        duration: 8000,
      });
    } catch (error) {
      toast.error('删除失败', { description: (error as Error).message });
      setPhotos(await PhotoRepository.listByProject(projectId).catch(() => photos));
    }
  };

  const handleRename = async (name: string): Promise<void> => {
    try {
      const updated = await ProjectRepository.rename(projectId, name);
      setProject(updated);
      rememberProject(updated);
    } catch (error) {
      toast.error('重命名失败', { description: (error as Error).message });
    }
  };

  const handleBatchGenerate = async (): Promise<void> => {
    if (batchStatus.status === 'running' || batchStatus.status === 'stopping') return;
    // 0.9.0：和「重新生成」「批量补评分」共用一把闸门，绝不两条循环同时写同一批照片
    if (busyRef.current && busyRef.current !== 'batch') {
      toast('正在生成，先等这一批跑完', { description: '同时跑两批会让 AI 请求翻倍，也更难停' });
      return;
    }

    const targets = photos.filter((p) => p.selected && isRegenerable(p));

    if (targets.length === 0) {
      toast('没有待处理的照片', { description: '请先选择未处理或失败的照片' });
      return;
    }

    busyRef.current = 'batch';
    stopRef.current = false;
    setBatchStatus({ status: 'running', done: 0, total: targets.length });

    try {
      const summary = await runBatchAnalysis({
        photos: targets,
        concurrency: genSettings.concurrency,
        maxRetries: genSettings.maxRetries,
        timeoutMs: genSettings.timeoutMs,
        style: {
          titleStyle: genSettings.titleStyle,
          titleRange: genSettings.titleRange,
          narrativeStyle: genSettings.narrativeStyle,
          storyLength: genSettings.storyLength,
          existingTitles: photos
            .map((p) => p.analysis?.title)
            .filter((t): t is string => Boolean(t && t.trim())),
          // 0.5.7：文案跟着导出版面走（用户拼好的那一页印不下长文）
          pageHint: project ? pageHint(project.exportSettings) : undefined,
        },
        onPhotoStart: (id) => {
          if (!mountedRef.current) return;
          setPhotos((prev) =>
            prev.map((p) => (p.id === id ? { ...p, status: 'processing', error: undefined } : p)),
          );
        },
        onPhotoSuccess: (id, _result, persisted) => {
          if (!mountedRef.current) return;
          setPhotos((prev) =>
            prev.map((p) => (p.id === id ? (persisted ?? { ...p, status: 'success' }) : p)),
          );
          setBatchStatus((prev) => ({ ...prev, done: prev.done + 1 }));
        },
        onPhotoError: (id, error, persisted) => {
          if (!mountedRef.current) return;
          setPhotos((prev) =>
            prev.map((p) => (p.id === id ? (persisted ?? { ...p, status: 'failed', error }) : p)),
          );
          setBatchStatus((prev) => ({ ...prev, done: prev.done + 1 }));
        },
        shouldStop: () => stopRef.current,
      });

      if (!mountedRef.current) return;
      setBatchStatus({
        status: 'finished',
        done: summary.succeeded + summary.failed,
        total: summary.total,
        summary,
      });

      if (summary.canceled > 0) {
        toast('已停止：成功 ' + summary.succeeded + ' / 失败 ' + summary.failed, {
          description: summary.canceled + ' 张未开始处理',
        });
      } else {
        toast('生成完成：成功 ' + summary.succeeded + ' / 失败 ' + summary.failed, {
          description: '耗时 ' + Math.round((summary.finishedAt - summary.startedAt) / 1000) + ' 秒',
        });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setBatchStatus({ status: 'idle', done: 0, total: 0 });
      toast.error('批量生成失败', { description: (error as Error).message });
    } finally {
      if (busyRef.current === 'batch') busyRef.current = null;
    }
  };

  const handleStopBatch = (): void => {
    stopRef.current = true;
    setBatchStatus((prev) => ({ ...prev, status: 'stopping' }));
    toast('正在停止…', { description: '已在处理的照片会完成本次请求' });
  };

  const handleRetry = async (id: string): Promise<void> => {
    const target = photos.find((p) => p.id === id);
    if (!target) return;

    setPhotos((prev) =>
      prev.map((p) => (p.id === id ? { ...p, status: 'processing', error: undefined } : p)),
    );

    try {
      await PhotoRepository.update(id, { status: 'processing', error: undefined });

      const asset = await AssetRepository.get(id, 'ai');
      if (!asset) throw new Error('找不到这张照片的识别用图');

      // 0.8.5：单张「重新识别」也要带写法设置，否则标题走默认口径、字数/故事长度全不生效。
      // 顺手把同项目其它照片的标题当「已占用」传下去，避免重新识别撞出同名标题。
      const style = await loadAnalyzeStyle(
        photos
          .filter((p) => p.id !== id)
          .map((p) => p.analysis?.title)
          .filter((t): t is string => Boolean(t && t.trim())),
      );
      const result = await analyzePhotoLocally(id, asset.blob, asset.mime, undefined, style);

      if (!result.ok) {
        const failed = await PhotoRepository.update(id, { status: 'failed', error: result.error });
        setPhotos((prev) => prev.map((p) => (p.id === id ? failed : p)));
        toast.error('重新识别失败', { description: result.error.message });
        return;
      }

      const now = Date.now();
      const updated = await PhotoRepository.update(id, {
        status: 'success',
        analysis: result.analysis,
        error: undefined,
        isEdited: false,
        meta: {
          model: result.meta.model,
          promptVersion: result.meta.promptVersion,
          temperature: result.meta.temperature,
          source: 'vision',
          createdAt: now,
          updatedAt: now,
          warnings: result.meta.warnings,
          usage: result.usage
            ? {
                promptTokens: result.usage.promptTokens,
                completionTokens: result.usage.completionTokens,
              }
            : undefined,
        },
      });

      setPhotos((prev) => prev.map((p) => (p.id === id ? updated : p)));
      toast.success('识别完成');
    } catch (error) {
      const photoError: PhotoError = {
        code: 'UNKNOWN',
        message: (error as Error).message,
        retryable: true,
        at: Date.now(),
      };
      await PhotoRepository.update(id, { status: 'failed', error: photoError }).catch(
        () => undefined,
      );
      setPhotos((prev) =>
        prev.map((p) => (p.id === id ? { ...p, status: 'failed', error: photoError } : p)),
      );
      toast.error('重新识别失败', { description: photoError.message });
    }
  };

  /**
   * 单独给一张照片评分：不重写标题/故事，只补 score 与 scoreAdvice。
   * 老照片（0.3.2 之前生成的）没有评分，靠这个入口补。
   */
  const handleScore = async (id: string): Promise<boolean> => {
    const target = photos.find((p) => p.id === id);
    if (!target) return false;
    if (!target.analysis) {
      toast.error('这张照片还没有文字内容', { description: '请先「重新识别」，再评分' });
      return false;
    }

    try {
      const asset = await AssetRepository.get(id, 'ai');
      if (!asset) throw new Error('找不到这张照片的识别用图');

      const result = await scorePhoto(id, asset.blob, asset.mime);
      if (!result.ok) {
        toast.error('评分失败', { description: result.error.message });
        return false;
      }

      // 0.9.0 修复：批量补评分是串行的（每张一次网络往返，可能跑几分钟），
      // 期间用户可能已经编辑了这一张（改了标题/故事、isEdited=true）。
      // 以前用 render 时的闭包快照 `target.analysis` 整体覆盖 —— 会把用户刚写的
      // 内容静默还原。现在重读一次，只补 score / scoreAdvice。
      const fresh = await PhotoRepository.get(id);
      const base = fresh?.analysis ?? target.analysis;
      const updated = await PhotoRepository.update(id, {
        analysis: {
          ...base,
          score: result.score,
          scoreAdvice: result.scoreAdvice,
        },
      });
      if (!mountedRef.current) return true;
      setPhotos((prev) => prev.map((p) => (p.id === id ? updated : p)));
      return true;
    } catch (error) {
      toast.error('评分失败', { description: (error as Error).message });
      return false;
    }
  };

  /**
   * 批量补评分：只处理已成功但没有 score 的照片。
   * 0.9.0：接入统一闸门与停止机制 —— 以前是裸 for 循环，既停不下来，
   * 卸载后还会继续发请求、继续 setState。
   */
  const handleBatchScore = async (): Promise<void> => {
    if (busyRef.current && busyRef.current !== 'score') {
      toast('正在生成，先等这一批跑完', { description: '评分和生成同时跑会把 API 配额挤爆' });
      return;
    }
    const targets = photos.filter((p) => p.status === 'success' && p.analysis && !p.analysis.score);
    if (targets.length === 0) {
      toast('没有需要评分的照片', { description: '已生成的照片都已有评分' });
      return;
    }

    busyRef.current = 'score';
    stopRef.current = false;
    setScoring(true);
    let done = 0;
    let scored = 0;
    let stopped = false;
    try {
      for (const photo of targets) {
        if (stopRef.current || !mountedRef.current) {
          stopped = true;
          break;
        }
        const ok = await handleScore(photo.id);
        if (!mountedRef.current) return;
        done += 1;
        if (ok) {
          scored += 1;
          toast.success('评分 ' + done + '/' + targets.length, { description: photo.fileName });
        }
      }
      if (!mountedRef.current) return;
      if (stopped) {
        toast('已停止评分', { description: `已补 ${scored} 张，剩下的 ${targets.length - done} 张没动` });
      } else {
        toast.success('评分完成', { description: '共处理 ' + done + ' 张，成功 ' + scored + ' 张' });
      }
    } finally {
      if (busyRef.current === 'score') busyRef.current = null;
      if (mountedRef.current) setScoring(false);
    }
  };

  /**
   * 0.7.7：整批修「道具标题」。
   * 老版本模型爱把画面里一件东西念成标题（「副驾那只白摆件」「一圈白杆」），
   * 这里用本地规则照出来，再从各自的故事里取一句有局面的短句替换。
   * 全程不调模型、不花钱，也不动故事与评分。
   */
  const handleFixPropTitles = async (): Promise<void> => {
    const targets = photos.filter((p) => p.analysis?.title && isPropLabelTitle(p.analysis.title));
    if (targets.length === 0) {
      toast('没有发现道具式标题', { description: '现在的标题都带着局面，不用改。' });
      return;
    }

    const used = photos.map((p) => p.analysis?.title).filter((t): t is string => Boolean(t));
    let changed = 0;
    const patches = new Map<string, Photo>();

    for (const photo of targets) {
      const next = deriveSceneTitle(photo.analysis?.story ?? '', used);
      if (!next) continue;
      const updated = await PhotoRepository.update(photo.id, {
        analysis: { ...photo.analysis!, title: next },
        isEdited: true,
      }).catch(() => null);
      if (!updated) continue;
      used.push(next);
      patches.set(photo.id, updated);
      changed += 1;
    }

    if (changed > 0) {
      setPhotos((prev) => prev.map((p) => patches.get(p.id) ?? p));
    }
    toast(`改了 ${changed} 个标题`, {
      description:
        changed === targets.length
          ? '都从各自的故事里重新取了一句，没调模型、没花钱。'
          : `还有 ${targets.length - changed} 个故事里找不到合适的句子，建议单独重写。`,
    });
  };

  /**
   * 0.8.9：重生成的共用骨架，「全部」和「所选」都走这里，避免两份循环漂移。
   *
   * 与「批量生成」的区别：不看状态，勾中的成功/失败/待处理都会重跑；
   * existingTitles 用**未入选**照片的现有标题，防止新标题跟没重做的照片撞车。
   */
  const runRegenerate = async (plan: RegeneratePlan): Promise<void> => {
    if (plan.targets.length === 0) return;
    if (regenerating) return;
    // 0.9.0：与批量生成共用一把闸门
    if (busyRef.current && busyRef.current !== 'regen') {
      toast('正在生成，先等这一批跑完', { description: '同时跑两批会让 AI 请求翻倍，也更难停' });
      return;
    }

    busyRef.current = 'regen';
    setRegenerating(true);
    setRegenStopping(false);
    setRegenConfirm(null);
    setRegenProgress({ done: 0, total: plan.targets.length });
    stopRef.current = false;
    try {
      const summary = await runBatchAnalysis({
        photos: plan.targets,
        concurrency: genSettings.concurrency,
        maxRetries: genSettings.maxRetries,
        timeoutMs: genSettings.timeoutMs,
        style: {
          titleStyle: genSettings.titleStyle,
          titleRange: genSettings.titleRange,
          narrativeStyle: genSettings.narrativeStyle,
          storyLength: genSettings.storyLength,
          // 0.8.9：只把没重做的照片的标题当「已占用」，勾中的标题会被替换掉
          existingTitles: plan.existingTitles,
          pageHint: project ? pageHint(project.exportSettings) : undefined,
        },
        onPhotoStart: (id) => {
          if (!mountedRef.current) return;
          setPhotos((prev) =>
            prev.map((p) =>
              p.id === id ? { ...p, status: 'processing', error: undefined } : p,
            ),
          );
        },
        onPhotoSuccess: (id, _result, persisted) => {
          if (!mountedRef.current) return;
          setPhotos((prev) =>
            prev.map((p) => (p.id === id ? (persisted ?? { ...p, status: 'success' }) : p)),
          );
          setRegenProgress((prev) => ({ ...prev, done: prev.done + 1 }));
        },
        // 0.6.4：失败也要把 status 写进界面状态。原来的实现只塞了 error，
        // 于是那几张在屏幕上永远停在「处理中」，而库里早就是 failed —— 重开软件
        // 才「突然」变成 17 完成 3 失败，用户自然觉得软件在骗他。
        onPhotoError: (id, error, persisted) => {
          if (!mountedRef.current) return;
          setPhotos((prev) =>
            prev.map((p) =>
              p.id === id ? (persisted ?? { ...p, status: 'failed', error }) : p,
            ),
          );
          setRegenProgress((prev) => ({ ...prev, done: prev.done + 1 }));
        },
        shouldStop: () => stopRef.current,
      });

      // 以数据库为准重新拉一遍：批量过程里界面状态是「乐观更新」，
      // 收尾时对齐真实的库，避免出现「显示 20 全成功、重开变 17/3」。
      const fresh = await PhotoRepository.listByProject(projectId).catch(() => photos);
      if (!mountedRef.current) return;
      setPhotos(fresh);

      if (summary.canceled > 0) {
        toast('已停止：成功 ' + summary.succeeded + ' / 失败 ' + summary.failed, {
          description: summary.canceled + ' 张未开始处理',
        });
      } else {
        toast.success('重生成完成', {
          description: '成功 ' + summary.succeeded + ' 张 · 失败 ' + summary.failed + ' 张',
        });
      }
    } catch (error) {
      if (mountedRef.current) toast.error('重生成失败', { description: (error as Error).message });
    } finally {
      if (busyRef.current === 'regen') busyRef.current = null;
      if (mountedRef.current) {
        setRegenerating(false);
        setRegenStopping(false);
        setRegenProgress({ done: 0, total: 0 });
      }
    }
  };

  const handleStopRegenerate = (): void => {
    stopRef.current = true;
    setRegenStopping(true);
    toast('正在停止…', { description: '已在处理的照片会完成本次请求' });
  };

  /**
   * 0.8.9：重新生成所选——用户原话是「挑几张重做」。
   * 勾中的照片不看状态一律重跑；含已有内容的先弹确认，避免悄悄覆盖。
   */
  const handleRegenerateSelected = (): void => {
    const plan = planSelectedRegenerate(photos);
    if (plan.targets.length === 0) {
      toast('没有勾选照片', { description: '先勾选要重新生成的照片' });
      return;
    }
    if (regenerating || batchStatus.status === 'running' || batchStatus.status === 'stopping') {
      toast('还有任务在跑', { description: '等它结束，或先停止' });
      return;
    }
    const copy = describeRegenerateConfirm(plan);
    if (copy.needed) {
      setRegenConfirm(plan);
      return;
    }
    void runRegenerate(plan);
  };

  /**
   * 0.3.5：一键重生成（换模型后尤其有用）。
   * 对所有已成功 / 失败的照片重跑整篇识别，文字与评分一起刷新。
   */
  const handleRegenerateAll = async (): Promise<void> => {
    if (regenerating || batchStatus.status === 'running' || batchStatus.status === 'stopping') {
      toast('正在生成，先等这一批跑完', { description: '等它结束，或先停止' });
      return;
    }
    const plan = planRegenerateAll(photos);
    if (plan.targets.length === 0) {
      toast('没有可重生成的照片', { description: '先批量生成，再用这里重跑' });
      return;
    }
    await runRegenerate(plan);
  };

  /**
   * 0.9.0：一键重试失败项。
   * 只挑 status === 'failed' 的照片，已成功的一张都不碰 —— 用户点「重试」时
   * 想要的是补齐，不是把跑好的二十张再跑一遍。
   */
  const handleRetryFailed = (): void => {
    const plan = planRetryFailed(photos);
    if (plan.targets.length === 0) {
      toast('没有失败的照片', { description: '全部照片都处理完了' });
      return;
    }
    if (regenerating || batchStatus.status === 'running' || batchStatus.status === 'stopping') {
      toast('正在生成，先等这一批跑完', { description: '等它结束，或先停止' });
      return;
    }
    const copy = describeRegenerateConfirm(plan);
    if (copy.needed) {
      setRegenConfirm(plan);
      return;
    }
    void runRegenerate(plan);
  };

  /** 0.4.1：把全部文案复制成纯文本 */
  const handleCopyAllText = async (): Promise<void> => {
    const ready = photos.filter((p) => p.status === 'success' && p.analysis);
    if (ready.length === 0) {
      toast('还没有可复制的文案', { description: '先批量生成' });
      return;
    }

    const text = ready
      .map((photo) => {
        const a = photo.analysis;
        if (!a) return '';
        const score =
          typeof a.score?.overall === 'number' ? `（${a.score.overall.toFixed(1)} 分）` : '';
        return `${a.title || photo.fileName}${score}\n${a.story ?? ''}`.trim();
      })
      .filter(Boolean)
      .join('\n\n———\n\n');

    try {
      await navigator.clipboard.writeText(text);
      toast.success('已复制 ' + ready.length + ' 段文案', {
        description: '标题 + 正文，可直接粘贴',
      });
    } catch (error) {
      toast.error('复制失败', { description: (error as Error).message });
    }
  };

  /**
   * 0.9.0：旧的关键词输入框（工具栏搜索框）与新的筛选对象并存。
   * 工具栏里的搜索框写 `keyword`，筛选面板写 `workFilter.keyword`，两个都要能用：
   * 面板里填的优先，没填才回落到搜索框。
   */
  const effectiveFilter = useMemo<WorkbenchFilter>(() => {
    const kw = keyword.trim();
    if (!kw || workFilter.keyword.trim()) return workFilter;
    return { ...workFilter, keyword: kw };
  }, [workFilter, keyword]);

  const chapterOf = useMemo(() => chapterMap(chapters), [chapters]);

  const presetFilter = useMemo<WorkbenchFilter>(
    () => ({ ...effectiveFilter, preset: filter }),
    [effectiveFilter, filter],
  );

  /** 生效中的筛选条数（徽标）：preset 单独算一条，它来自工具栏的分段选择 */
  const activeFilterCount = useMemo(
    () => countActiveFilters(effectiveFilter) + (filter === 'all' ? 0 : 1),
    [effectiveFilter, filter],
  );

  /**
   * 排序是视图层：`sortPhotos` 在「手动顺序」时直接返回原数组引用，
   * 所以拖拽排序看到的永远是 photo.order，不会被别的排序覆盖持久化顺序。
   */
  const filteredPhotos = useMemo(
    () => sortPhotos(filterPhotos(photos, presetFilter, { chapterOf }), sortId),
    [photos, presetFilter, chapterOf, sortId],
  );

  const chapterSummaries = useMemo<ChapterSummary[]>(() => summarizeChapters(chapters), [chapters]);

  /** 照片 → 章节名（卡片上的小标签）。同名章节取第一次出现。 */
  const chapterNameOf = useMemo(() => {
    const map = new Map<string, string>();
    chapters.forEach((chapter, index) => {
      const label = chapterLabel(chapter.title, index);
      for (const id of chapter.photoIds) {
        if (!map.has(id)) map.set(id, label);
      }
    });
    return map;
  }, [chapters]);

  /** 卡片右上角的「小三角」：轻量诊断，不开药（开药在标题诊所里做） */
  const titleWarnings = useMemo(
    () => quickTitleWarnings(photos, genSettings.titleRange),
    [photos, genSettings.titleRange],
  );

  /** 筛选面板里的标签 chips：项目里出现过的标签，按张数降序 */
  const projectTags = useMemo(() => collectTags(photos), [photos]);

  /** 键盘光标所在的那张（J/K 移动）。光标和「选中」是两件事。 */
  const activePhoto = useMemo(
    () => (activePhotoId ? filteredPhotos.find((photo) => photo.id === activePhotoId) ?? null : null),
    [activePhotoId, filteredPhotos],
  );
  // 每次渲染把「当前视野」交给键盘流的监听器（见上面的 kbRef）
  kbRef.current = { list: filteredPhotos, active: activePhoto };

  /** 0.4.2：导出前体检——把「缺文案 / 没评分 / 没封面」摆出来，避免导出一份残缺的册子 */
  const preflight = useMemo(() => {
    const ready = photos.filter((p) => p.status === 'success' && p.analysis);
    const missingText = photos.filter((p) => !p.analysis);
    const missingScore = ready.filter((p) => !p.analysis?.score);
    const failed = photos.filter((p) => p.status === 'failed');

    return {
      total: photos.length,
      ready: ready.length,
      missingText: missingText.length,
      missingScore: missingScore.length,
      failed: failed.length,
      hasCover: Boolean(project?.coverPhotoId),
      ok: photos.length > 0 && missingText.length === 0 && failed.length === 0,
    };
  }, [photos, project?.coverPhotoId]);

  /** 0.5.0：入选照片的字数与页数粗估（每页放一张图 + 一段说明） */
  const estimate = useMemo(() => {
    const picked = photos.filter(
      (p) =>
        p.selected &&
        p.analysis &&
        (p.status === 'success' || project?.exportSettings?.includeSkipped === true),
    );
    const words = picked.reduce((sum, p) => {
      const text = `${p.analysis?.title ?? ''}${p.analysis?.story ?? ''}`;
      return sum + text.replace(/\s/g, '').length;
    }, 0);
    // 一页约 260 字上下的图注排版，封面与目录各占一页
    const pages = Math.max(2, picked.length + 2);
    return { photos: picked.length, words, pages };
  }, [photos, project?.exportSettings]);

  const handleBack = (): void => {
    // 0.8.1：回书架也是「过门」——先盖帷幕，再跳，列表页的 AppShell 挂载后会抹掉它
    veilIn();
    router.push(ROUTES.projects);
  };

  const handleReorder = async (orderedIds: string[]): Promise<void> => {
    const byId = new Map(photos.map((p) => [p.id, p]));
    const moved = orderedIds.map((id) => byId.get(id)).filter((p): p is Photo => Boolean(p));
    // 0.9.0：万一传进来的是子集（筛选没关干净），没提到的照片接在后面而不是消失
    const seen = new Set(orderedIds);
    const rest = photos.filter((p) => !seen.has(p.id));
    setPhotos([...moved, ...rest]);

    try {
      await PhotoRepository.reorder(orderedIds);
    } catch (error) {
      toast.error('排序保存失败，已恢复原顺序', { description: (error as Error).message });
      setPhotos(await PhotoRepository.listByProject(projectId).catch(() => photos));
    }
  };

  const handleSetCover = async (id: string): Promise<void> => {
    try {
      const updated = await ProjectRepository.update(projectId, { coverPhotoId: id });
      setProject(updated);
      rememberProject(updated);
      toast.success('已设为封面');
    } catch (error) {
      toast.error('设置封面失败', { description: (error as Error).message });
    }
  };

  // ---- 0.9.0：章节 -----------------------------------------------------------

  /** 请求把「本张」或「选中的 N 张」移入章节 */
  const requestChapterMove = (mode: 'current' | 'selected', open: 'list' | 'create' = 'list'): void => {
    const selectedIds = photos.filter((p) => p.selected).map((p) => p.id);
    const targets = mode === 'selected' ? selectedIds : activePhoto ? [activePhoto.id] : [];
    if (targets.length === 0) {
      toast(mode === 'selected' ? '还没有选中照片' : '先把光标停在一张照片上', {
        description:
          mode === 'selected' ? '按 X 勾选，或 Shift + A 全选' : '按 J / K 移动光标',
      });
      return;
    }
    setChapterMove({ mode: open, count: targets.length });
  };

  const handleMoveIntoChapter = async (chapterId: string): Promise<void> => {
    const ids = photos.filter((p) => p.selected).map((p) => p.id);
    const targets = ids.length > 0 ? ids : activePhoto ? [activePhoto.id] : [];
    if (targets.length === 0) return;
    const next = assignPhotos(chapters, chapterId, targets);
    setChapterMove(null);
    await persistChapters(next);
    const chapter = next.find((c) => c.id === chapterId);
    const label = chapter ? chapterLabel(chapter.title, next.indexOf(chapter)) : '章节';
    toast.success(describeMove(targets.length, label));
  };

  const handleCreateChapter = async (title: string): Promise<void> => {
    const ids = photos.filter((p) => p.selected).map((p) => p.id);
    const targets = ids.length > 0 ? ids : activePhoto ? [activePhoto.id] : [];
    if (targets.length === 0) return;
    const { chapters: created, id } = createChapterWithPhotos(chapters, title, targets, createChapter);
    setChapterMove(null);
    await persistChapters(created);
    const chapter = created.find((c) => c.id === id);
    const label = chapter ? chapterLabel(chapter.title, created.indexOf(chapter)) : title.trim();
    toast.success(`已新建「${label}」并移入 ${targets.length} 张`);
  };

  const handleClearChapter = async (): Promise<void> => {
    const targets = new Set(
      photos.filter((p) => p.selected).map((p) => p.id).length > 0
        ? photos.filter((p) => p.selected).map((p) => p.id)
        : activePhoto
          ? [activePhoto.id]
          : [],
    );
    if (targets.size === 0) return;
    const next = removePhotos(chapters, targets);
    await persistChapters(next);
    toast.success(targets.size === 1 ? '已取消章节归属' : `已取消 ${targets.size} 张的章节归属`);
  };

  // ---- 0.9.0：标题诊所 -------------------------------------------------------

  /** 扫描全项目已生成的标题，本地开药（零成本，不调 AI） */
  const handleOpenTitleClinic = (): void => {
    setClinicBusy(true);
    try {
      const result = diagnoseTitles(photos, {
        range: genSettings.titleRange,
        style: genSettings.titleStyle,
      });
      setClinic(result);
    } finally {
      setClinicBusy(false);
    }
  };

  const handleAdoptTitles = async (photoIds: string[]): Promise<void> => {
    if (!clinic) return;
    const patches = buildAdoption(photoIds, clinic);
    if (patches.length === 0) {
      setClinic(null);
      return;
    }
    setClinicBusy(true);
    try {
      const byId = new Map(photos.map((p) => [p.id, p]));
      const updated = new Map<string, Photo>();
      for (const patch of patches) {
        const base = byId.get(patch.photoId);
        if (!base?.analysis) continue;
        const row = await PhotoRepository.update(patch.photoId, {
          analysis: { ...base.analysis, title: patch.title },
          isEdited: true,
        });
        updated.set(patch.photoId, row);
      }
      if (!mountedRef.current) return;
      if (updated.size > 0) {
        setPhotos((prev) => prev.map((p) => updated.get(p.id) ?? p));
      }
      toast.success(`已改好 ${updated.size} 条标题`, { description: '原来的标题可以再跑一次标题诊所找回' });
      setClinic(null);
    } catch (error) {
      toast.error('标题没存上', { description: (error as Error).message });
      void reloadChapters();
    } finally {
      if (mountedRef.current) setClinicBusy(false);
    }
  };

  if (status === 'loading') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 text-[13px] text-ink-faint">
        <Loader2 className="h-5 w-5 animate-spin" />
        加载中…
      </div>
    );
  }

  if (status === 'missing' || !project) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-ink-faint">
          <AlertCircle className="h-5 w-5" strokeWidth={1.4} />
        </span>
        <div>
          <p className="text-[15px] font-medium text-ink">项目不存在</p>
          <p className="mt-1 text-[12.5px] text-ink-faint">可能已被删除，或链接有误。</p>
        </div>
        <Button size="sm" className="rounded-full" onClick={handleBack}>
          返回项目列表
        </Button>
      </div>
    );
  }

  const editingPhoto = editingPhotoId
    ? (photos.find((p) => p.id === editingPhotoId) ?? null)
    : null;

  const exportPhotos = photos.filter(
    (p) => p.selected && (p.status === 'success' || project.exportSettings?.includeSkipped),
  );

  // 0.8.9：确认框的文案跟着待确认的计划走；没挂计划时不渲染
  const regenCopy = regenConfirm ? describeRegenerateConfirm(regenConfirm) : null;

  return (
    <div
      className={`min-h-dvh bg-paper ${settling ? 'ps-workbench-enter' : ''}`}
    >
      <AppHeader
        projectName={project.name}
        onBack={handleBack}
        onRename={(name) => void handleRename(name)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenStyle={() => setStyleOpen(true)}
        onExport={() => setPreflightOpen(true)}
      />

      {/* 0.7.3：项目体征条——进项目第一眼就知道这册书走到哪一步了（原来要往下看才知道） */}
      {photos.length > 0 && (
        <div className="border-b border-line/60 bg-surface/55">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-5 py-2 md:px-6">            {[
              { label: '照片', value: photos.length, copper: false },
              { label: '已生成', value: photos.filter((p) => p.status === 'success').length, copper: false },
              {
                label: '已评分',
                value: photos.filter((p) => p.status === 'success' && p.analysis?.score).length,
                copper: false,
              },
              { label: '已选', value: photos.filter((p) => p.selected).length, copper: true },
            ].map((item) => (
              <span key={item.label} className="flex items-baseline gap-1.5">
                <span className="text-[10px] tracking-[0.08em] text-ink-faint">{item.label}</span>
                <span className={cn('ps-stat text-[13px] leading-none', item.copper ? 'text-copper' : 'text-ink')}>
                  {item.value}
                </span>
              </span>
            ))}

            {/* 0.7.7：全部生成完就不再画满宽进度条——100% 那根深色横杠一点信息也没有，
                只占地方。只有还没跑完时才出现。 */}
            {doneRatio < 100 && (
              <div className="ml-auto flex min-w-[148px] flex-1 items-center gap-2">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-line/50">
                  {/* 0.8.8：transition-[width] 每帧触发一次布局；12 张照片并发时
                      这条进度条会连着重排整条体征栏。宽度照旧写，过渡去掉。 */}
                  <div
                    className="h-full rounded-full bg-ink/55"
                    style={{ width: `${doneRatio}%` }}
                  />
                </div>
                <span className="text-[10.5px] tabular-nums text-ink-faint">{doneRatio}%</span>
              </div>
            )}
          </div>
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl px-5 pb-24 md:px-6">
        {!hasKey && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-50/80 px-4 py-2.5 text-[12.5px] text-amber-900 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="flex-1">尚未配置模型与 API Key，暂时无法生成照片故事。</span>
            <Button size="sm" variant="outline" className="h-7 rounded-full" onClick={() => setSettingsOpen(true)}>
              去设置
            </Button>
          </div>
        )}

        {photosPending && photos.length === 0 && (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-line/70 bg-surface-2 px-3 py-2 text-[12px] text-ink-soft">
            <span>照片还在读（批量任务正在写库时会慢一点）</span>
            <button
              type="button"
              className="rounded-md px-2 py-1 font-medium text-ink hover:bg-surface-3"
              onClick={() => void PhotoRepository.listByProject(projectId).then((list) => {
                setPhotos(list);
                setPhotosPending(false);
              })}
            >
              重新读取
            </button>
          </div>
        )}

        <div className="mt-3">
          <UploadDropzone
            projectId={projectId}
            compact={photos.length > 0}
            onUploaded={(photo) => setPhotos((prev) => [...prev, photo])}
          />
        </div>

        <BatchToolbar
          pendingCount={stats.pending}
          filter={filter}
          onFilterChange={setFilter}
          onBatchGenerate={() => void handleBatchGenerate()}
          onSelectAll={() => void handleSelectAllVisible()}
          onClearSelection={() => void handleClearSelection()}
          running={batchStatus.status === 'running' || batchStatus.status === 'stopping'}
          onStop={handleStopBatch}
          regenerating={regenerating}
          regenStopping={regenStopping}
          onStopRegenerate={handleStopRegenerate}
          onRegenerateSelected={handleRegenerateSelected}
          selectedGeneratedCount={selectionSummary.generated}
          selectionText={selectionText}
          view={view}
          onViewChange={changeView}
          columns={columns}
          onColumnsChange={changeColumns}
          unscoredCount={
            photos.filter((p) => p.status === 'success' && p.analysis && !p.analysis.score).length
          }
          scoring={scoring}
          onBatchScore={() => void handleBatchScore()}
          regenDone={regenProgress.done}
          regenTotal={regenProgress.total}
          onRegenerateAll={() => void handleRegenerateAll()}
          canRegenerate={photos.length > 0}
          selectedCount={photos.filter((p) => p.selected).length}
          totalCount={photos.length}
          onDeleteSelected={() => setDeleteMode('selected')}
          onDeleteAll={() => setDeleteMode('all')}
          onCopyAllText={() => void handleCopyAllText()}
          keyword={keyword}
          onKeywordChange={setKeyword}
          onSelectByScore={(min) => void handleSelectByScore(min)}
          onSmartSelect={(count) => void handleSmartSelect(count)}
          onFixPropTitles={() => void handleFixPropTitles()}
          propTitleCount={
            photos.filter((p) => p.analysis?.title && isPropLabelTitle(p.analysis.title)).length
          }
          onOpenBook={() => router.push(ROUTES.book)}
          onOpenFlip={() => router.push(ROUTES.flip)}
          onBatchTags={() => setBatchTagsOpen(true)}
          /* ---- 0.9.0 新增 ---- */
          filterCount={activeFilterCount}
          matchText={
            activeFilterCount > 0 || sortId !== DEFAULT_SORT_ID
              ? formatFilterCount(filteredPhotos.length, photos.length)
              : undefined
          }
          onOpenFilter={() => setFilterOpen(true)}
          sortId={sortId}
          onSortChange={setSortId}
          onOpenTitleClinic={handleOpenTitleClinic}
          titleIssueCount={titleWarnings.size}
          chapterMenu={
            <ChapterMenu
              chapters={chapterSummaries}
              currentChapterLabel={activePhotoId ? chapterNameOf.get(activePhotoId) ?? null : null}
              hasCurrent={Boolean(activePhotoId)}
              selectedCount={photos.filter((p) => p.selected).length}
              disabled={batchStatus.status === 'running' || batchStatus.status === 'stopping' || regenerating}
              onRequestMove={(target) => requestChapterMove(target)}
              onRequestCreate={(target) => requestChapterMove(target, 'create')}
              onClearChapter={() => void handleClearChapter()}
              onFilterChapter={(chapterId) => setWorkFilter((prev) => ({ ...prev, chapterId }))}
            />
          }
        />

        <PhotoGrid
          photos={filteredPhotos}
          filter={filter}
          previews={previews}
          photosPending={photosPending}
          coverPhotoId={project.coverPhotoId}
          view={view}
          columns={columns}
          activePhotoId={activePhotoId}
          chapterNameOf={chapterNameOf}
          warningOf={titleWarnings}
          sortableEnabled={sortId === DEFAULT_SORT_ID && filter === 'all'}
          onResetFilter={resetWorkFilter}
          onToggleSelect={(id) => void handleToggleSelect(id)}
          onEdit={(id) => setEditingPhotoId(id)}
          onRetry={(id) => void handleRetry(id)}
          onRegenerate={(id) => void handleRetry(id)}
          onDelete={(id) => void handleDelete(id)}
          onSetCover={(id) => void handleSetCover(id)}
          onReorder={(ids) => void handleReorder(ids)}
          onScore={handleScore}
        />
      </main>

      <StatusBar
        total={stats.total}
        success={stats.success}
        failed={stats.failed}
        processing={stats.processing}
        selected={stats.selected}
        progressValue={batchStatus.total > 0 ? (batchStatus.done / batchStatus.total) * 100 : 0}
        pending={photosPending}
        onRetryFailed={() => handleRetryFailed()}
        retryFailedDisabled={
          regenerating || batchStatus.status === 'running' || batchStatus.status === 'stopping'
        }
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) void loadGenSettings();
        }}
      />

      {/* ---- 0.9.0：筛选面板 / 标题诊所 / 章节移入 / 快捷键说明 ---- */}
      <FilterSheet
        open={filterOpen}
        onOpenChange={setFilterOpen}
        filter={workFilter}
        onChange={setWorkFilter}
        chapters={chapterSummaries}
        tags={projectTags}
        shown={filteredPhotos.length}
        total={photos.length}
        onSelectShown={() => void handleSelectAllVisible()}
      />

      {clinic && (
        <TitleClinicDialog
          open
          onOpenChange={(open) => {
            if (!open) setClinic(null);
          }}
          result={clinic}
          busy={clinicBusy}
          onAdopt={(ids) => void handleAdoptTitles(ids)}
        />
      )}

      <ChapterAssignDialog
        open={chapterMove !== null}
        onOpenChange={(open) => {
          if (!open) setChapterMove(null);
        }}
        count={chapterMove?.count ?? 1}
        initialMode={chapterMove?.mode ?? 'list'}
        chapters={chapterSummaries}
        onMoveInto={(chapterId) => void handleMoveIntoChapter(chapterId)}
        onCreateAndMove={(title) => void handleCreateChapter(title)}
      />

      <ShortcutSheet open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

      <GenStyleSheet
        open={styleOpen}
        onOpenChange={setStyleOpen}
        value={{
          titleStyle: genSettings.titleStyle,
          titleRange: genSettings.titleRange,
          narrativeStyle: genSettings.narrativeStyle,
          storyLength: genSettings.storyLength,
        }}
        onSaved={(next) => setGenSettings((prev) => ({ ...prev, ...next }))}
      />

      {/* 0.4.2：导出前体检 */}
      <AlertDialog open={preflightOpen} onOpenChange={setPreflightOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {preflight.ok ? '可以导出了' : '导出前还有几件事'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              共 {preflight.total} 张，{preflight.ready} 张已就绪。
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="grid gap-1.5 text-[13px]">
            <PreflightRow
              ok={preflight.missingText === 0}
              label={preflight.missingText === 0 ? '全部照片都有文案' : `${preflight.missingText} 张还没有文案`}
              action={
                preflight.missingText > 0 && (
                  <button
                    type="button"
                    className="text-[11px] underline underline-offset-2 hover:text-ink"
                    onClick={() => {
                      setPreflightOpen(false);
                      toast('已筛选未生成的照片', { description: '勾选后点「批量生成」即可' });
                    }}
                  >
                    去看看
                  </button>
                )
              }
            />
            <PreflightRow
              ok={preflight.failed === 0}
              label={preflight.failed === 0 ? '没有识别失败的照片' : `${preflight.failed} 张识别失败`}
            />
            <PreflightRow
              ok={preflight.missingScore === 0}
              label={
                preflight.missingScore === 0
                  ? '都有评分'
                  : `${preflight.missingScore} 张还没评分（不影响导出）`
              }
            />
            <PreflightRow
              ok={preflight.hasCover}
              label={preflight.hasCover ? '已设置封面' : '未设置封面，导出时会用第一张'}
            />
          </div>

          {/* 0.5.0：成书体量预估——导出前先知道大概多厚，避免打出来才发现只有 6 页 */}
          <div className="grid grid-cols-3 gap-2 rounded-xl border border-line/60 bg-surface-2/50 px-3 py-2.5 text-center">
            <div>
              <div className="text-[17px] font-semibold tabular-nums text-ink">{estimate.photos}</div>
              <div className="mt-0.5 text-[10.5px] text-ink-faint">入选照片</div>
            </div>
            <div>
              <div className="text-[17px] font-semibold tabular-nums text-ink">
                {estimate.words.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[10.5px] text-ink-faint">正文字数</div>
            </div>
            <div>
              <div className="text-[17px] font-semibold tabular-nums text-ink">{estimate.pages}</div>
              <div className="mt-0.5 text-[10.5px] text-ink-faint">预估页数</div>
            </div>
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel>返回修改</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setPreflightOpen(false);
                setExportOpen(true);
              }}
            >
              继续导出
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 0.4.0：批量删除二次确认 */}
      <AlertDialog open={deleteMode !== null} onOpenChange={(v) => !v && setDeleteMode(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteMode === 'all' ? '把本项目全部照片移到回收站？' : '把所选照片移到回收站？'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              共{' '}
              {deleteMode === 'all' ? photos.length : photos.filter((p) => p.selected).length}{' '}
              张照片会移到回收站，随时能恢复；要彻底清掉图片文件，请到「回收站」里删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                const mode = deleteMode;
                setDeleteMode(null);
                if (mode) void handleDeleteBatch(mode);
              }}
            >
              移到回收站
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 0.8.9：重新生成所选——勾选里含已生成内容时，先说清楚会覆盖几张 */}
      <AlertDialog open={regenConfirm !== null} onOpenChange={(v) => !v && setRegenConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{regenCopy?.title ?? '重新生成所选照片？'}</AlertDialogTitle>
            <AlertDialogDescription>
              {regenCopy?.description ?? ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const plan = regenConfirm;
                setRegenConfirm(null);
                if (plan) void runRegenerate(plan);
              }}
            >
              {regenCopy?.confirmLabel ?? '重新生成'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        project={project}
        photos={photos}
        selectedPhotos={exportPhotos}
      />
      <BatchTagsDialog
        open={batchTagsOpen}
        onOpenChange={setBatchTagsOpen}
        photos={photos.filter((p) => p.selected)}
        onDone={() => {
          void PhotoRepository.listByProject(projectId).then(setPhotos);
        }}
      />
      <PhotoEditorSheet
        photo={editingPhoto}
        previewUrl={editingPhoto ? previews[editingPhoto.id] : undefined}
        onClose={() => setEditingPhotoId(null)}
        onSaved={(updated) => {
          setPhotos((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          setEditingPhotoId(null);
        }}
      />
    </div>
  );
}

/** 体检项：一行状态 + 可选操作 */
function PreflightRow({
  ok,
  label,
  action,
}: {
  ok: boolean;
  label: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line/60 bg-surface/60 px-2.5 py-1.5">
      <span
        className={
          'flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] text-paper ' +
          (ok ? 'bg-emerald-600' : 'bg-amber-500')
        }
      >
        {ok ? '✓' : '!'}
      </span>
      <span className="min-w-0 flex-1 truncate text-ink-mid">{label}</span>
      {action}
    </div>
  );
}