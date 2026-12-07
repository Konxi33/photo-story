// src/types/desktop.d.ts
// Electron preload 注入的桌面 API 类型声明。

export interface DesktopPaths {
  userData: string;
  dataDir: string;
  downloads: string;
}

export interface PdfExportResult {
  ok: boolean;
  filePath?: string;
  canceled?: boolean;
  error?: string;
  /** 0.8.9：导出体检 —— 在同一个已排好的页面上量出来的尺寸指标 */
  audit?: {
    pageCount: number;
    pageWidthMm: number;
    pageHeightMm: number;
    pages: {
      kind: string;
      blocks: number;
      images: number;
      chars: number;
      fill: number;
      bottomGapMm: number;
      outside: number;
      overflowMm: number;
      /** 1.0.0.1：页码/页眉这类浮动部件压出纸面的处数（压出版心属正常，不算） */
      floatOutside?: number;
      floatOverflowMm?: number;
      clipped: number;
      overlaps: number;
    }[];
  } | null;
}

/** 0.5.7：update:check 的返回（失败时只有 ok:false 与 error） */
export interface UpdateCheckResult {
  ok: boolean;
  current?: string;
  latest?: string;
  hasUpdate?: boolean;
  /** 同版本重打的修复包（版本号一样，云上那个安装包的 build 标记更新） */
  repack?: boolean;
  currentBuild?: string | null;
  latestBuild?: string | null;
  /** GitHub Release 的 body（中文更新日志全文） */
  notes?: string;
  assetUrl?: string | null;
  assetName?: string | null;
  assetSize?: number | null;
  /** ISO 时间字符串，如 2026-11-01T12:00:00Z */
  publishedAt?: string | null;
  error?: string;
}

/** 0.5.7：update:download 的返回 */
export interface UpdateDownloadResult {
  ok: boolean;
  filePath?: string;
  error?: string;
}

/** 0.5.7：update:progress 事件载荷（total 为 0 表示服务端没给文件大小） */
export interface UpdateProgressPayload {
  received: number;
  total: number;
}

declare global {
  interface Window {
    photoStory?: {
      isDesktop: boolean;
      versions: { electron: string; chrome: string; node: string };
      getPaths: () => Promise<DesktopPaths>;
      /** 0.9.0b：告诉渲染进程这次用的是哪个 origin，以及换端口时数据有没有接过来 */
      getStorageInfo: () => Promise<{
        origin: string;
        port: number;
        preferredPort: number;
        /** 0 = 用的就是默认端口；非 0 = 实际启用的端口 */
        fallbackPort: number;
        /** true = 默认端口被占，但库已经接到新端口，项目照常可见 */
        dataRelinked: boolean;
        userData: string;
      }>;
      openPath: (target: string) => Promise<{ ok: boolean; message?: string }>;
      exportPdf: (payload: {
        html: string;
        defaultName?: string;
        /** 0.5.4：设置里指定的固定导出目录，给了就直接写进去 */
        dir?: string;
        /** 0.5.4：纸张与版心，按设置传给 printToPDF（不给则退回 A4 默认边距） */
        pageSize?: 'A4' | 'A5';
        landscape?: boolean;
        marginMm?: number;
        gutterMm?: number;
      }) => Promise<PdfExportResult>;
      /** 0.3.4：同步原生标题栏明暗 */
      setThemeSource?: (mode: 'system' | 'light' | 'dark') => Promise<{ ok: boolean }>;
      /** 0.3.4：设置里的应用操作 */
      reload?: () => Promise<void>;
      toggleDevTools?: () => Promise<void>;
      setZoom?: (factor: number) => Promise<number>;
      getZoom?: () => Promise<number>;
      /** 0.3.6：启动卸载程序 */
      uninstall?: () => Promise<{ ok: boolean; path?: string; message?: string }>;
      /** 0.5.4：挑选固定的导出目录 */
      chooseDirectory?: (
        current?: string,
      ) => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
      /** 0.5.4：把文档直接写进固定目录（同名自动加序号） */
      saveToDirectory?: (payload: {
        dir: string;
        fileName: string;
        data: Uint8Array;
      }) => Promise<{ ok: boolean; path?: string; error?: string }>;
      /** 在资源管理器里选中该文件 */
      showItemInFolder?: (target: string) => Promise<{ ok: boolean; error?: string }>;
      /** 0.5.7：联网检查新版本（主进程 net.fetch，失败不 throw） */
      checkForUpdate?: (options?: { force?: boolean }) => Promise<UpdateCheckResult>;
      /** 0.5.7：把安装包下载到临时目录 */
      downloadUpdate?: (assetUrl: string, fileName?: string) => Promise<UpdateDownloadResult>;
      /** 0.5.7：启动安装包并退出应用 */
      installUpdate?: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
      /** 0.5.7：订阅下载进度，返回取消订阅函数 */
      onUpdateProgress?: (cb: (progress: UpdateProgressPayload) => void) => () => void;
    };
  }
}
