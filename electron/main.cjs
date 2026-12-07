// electron/main.cjs
// Electron 主进程。
//
// 0.9.4：从「内置 node 服务器」改成真本地程序 —— 不再 spawn server.js、不再扫端口，
// 页面与接口都由 electron/web-server.cjs 在**本进程内**用 protocol.handle('http') 应答。
// 对外 URL 仍然是 http://127.0.0.1:3939（IndexedDB 按 origin 存，换地址等于丢数据）。
// 命名为 .cjs 是因为 package.json 里是 "type": "module"。

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  shell,
  ipcMain,
  nativeTheme,
  screen,
  net,
} = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  windowStateFile,
  readWindowState,
  writeWindowState,
  fitBoundsToWorkArea,
} = require('./window-state.cjs');

const { ORIGIN, registerWebProtocol } = require('./web-server.cjs');

// 0.9.4：端口不再是「扫出来的」，只是 IndexedDB 的 origin 前缀 —— 没有人真的监听它。
const HOST = '127.0.0.1';
const PREFERRED_PORT = Number(process.env.PHOTO_STORY_PORT) || 3939;
let PORT = PREFERRED_PORT;
let APP_URL = ORIGIN;
// 0.9.4 起不再有端口回退（没有真实监听，也就不会撞端口），保留字段是为了
// 老前端读 storageInfo 时结构不变。
const portFallback = null;
// 协议层句柄（web-server.cjs 返回），退出前 dispose。
let webProtocol = null;

let mainWindow = null;

/* ─────────────────────────── 本地资源位置（0.9.4） ───────────────────────────
 * 打包后静态文件在 resources/web（由 electron-builder 的 extraResources 放进去），
 * 开发时是 out/（next build 的静态导出产物）。
 * 接口包是 electron/api-bundle.cjs，由 scripts/build-api.cjs 在构建时生成。
 */
function resolveWebRoot() {
  return app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'out');
}

function resolveApiBundle() {
  return app.isPackaged
    ? path.join(app.getAppPath(), 'electron', 'api-bundle.cjs')
    : path.join(__dirname, 'api-bundle.cjs');
}

/** 兜底：静态目录缺失时给出人能看懂的话，而不是一片白屏 */
function assertWebRoot() {
  const root = resolveWebRoot();
  if (fs.existsSync(path.join(root, 'index.html'))) return root;
  throw new Error(
    '界面文件缺失：' +
      root +
      '\n\n安装包可能不完整，请重新安装；如果是自己打的包，请确认先跑了 next build 与 npm run build:api。',
  );
}

/** 窗口状态文件放在 userData 下，随用户配置一起保留 */
function windowStatePath() {
  return windowStateFile(app.getPath('userData'));
}

/** 读取上次关闭时的窗口位置/尺寸/最大化状态；无效则返回 null */
function loadWindowState() {
  return readWindowState(windowStatePath());
}

/** 关闭前把窗口状态写盘；最大化时用 normalBounds，才能记住还原后的尺寸 */
function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    writeWindowState(windowStatePath(), { ...bounds, maximized });
  } catch {
    // 写失败不影响关闭流程
  }
}

function createWindow() {
  // 0.5.2：窗口尺寸按屏幕可用区域收敛。
  // 之前固定 1280×860，在 125%/150% 缩放的笔记本上（可用高度常常只有 800 左右）
  // 窗口比桌面还高，右侧和底部会被桌面直接切掉，用户必须手动拉一下窗口才会重排。
  const primaryWa = screen.getPrimaryDisplay().workAreaSize;
  const margin = 32;
  const fallbackWidth = Math.max(960, Math.min(1280, primaryWa.width - margin));
  const fallbackHeight = Math.max(640, Math.min(860, primaryWa.height - margin));

  // 0.8.x：恢复上次关闭时的窗口位置 / 尺寸 / 最大化状态
  const saved = loadWindowState();
  const savedWa = saved
    ? screen.getDisplayMatching({
        x: saved.x,
        y: saved.y,
        width: saved.width,
        height: saved.height,
      }).workAreaSize
    : primaryWa;
  const width = saved
    ? Math.max(Math.min(960, savedWa.width), Math.min(saved.width, savedWa.width))
    : fallbackWidth;
  const height = saved
    ? Math.max(Math.min(640, savedWa.height), Math.min(saved.height, savedWa.height))
    : fallbackHeight;

  const windowOptions = {
    width,
    height,
    minWidth: Math.min(1024, width),
    minHeight: Math.min(700, height),
    useContentSize: false,
    show: false,
    autoHideMenuBar: true,
    // 0.4.0：Windows 11 亚克力背景——桌面透过窗口显示，再由 DWM 做模糊，
    // 配合 CSS 的半透明底色，才能真的「看到桌面」而不是只透明到窗口背景。
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    // 0.7.1：原来固定 'active'，窗口失焦（用户去点别的窗口）时 DWM 仍在每帧
    // 重算亚克力模糊，表现为「点别的窗口卡得点不到」。改成 followWindow 后，
    // 窗口不活跃时自动停掉亚克力合成，重新聚焦再恢复。
    visualEffectState: 'followWindow',
    title: '照片故事',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (saved) {
    windowOptions.x = saved.x;
    windowOptions.y = saved.y;
  } else {
    windowOptions.center = true;
  }

  mainWindow = new BrowserWindow(windowOptions);

  /** 窗口是否完整落在某个显示器的可用区域内 */
  const fitsScreen = () => {
    if (!mainWindow) return true;
    const b = mainWindow.getBounds();
    const { workArea } = screen.getDisplayMatching(b);
    return (
      b.x >= workArea.x - 2 &&
      b.y >= workArea.y - 2 &&
      b.x + b.width <= workArea.x + workArea.width + 2 &&
      b.y + b.height <= workArea.y + workArea.height + 2
    );
  };

  /** 放不下就缩到可用区域内并居中（用户手动缩放过的正常尺寸不会被改） */
  const ensureInsideScreen = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { workArea } = screen.getDisplayMatching(mainWindow.getBounds());
    mainWindow.setBounds(fitBoundsToWorkArea(mainWindow.getBounds(), workArea));
  };

  // 0.5.3：透明 + 亚克力窗口在部分机器上首帧只画了左上角一块，
  // 右侧和底部空白/被裁，用户拖动一下窗口才恢复。
  // 这里做一次「不可见的一次性重排」：把窗口尺寸 +1px 再还原，等价于用户手动拉一下，
  // 但发生在 show 之后 80ms，肉眼看不到。
  let nudged = false;
  const nudgeRepaint = () => {
    if (nudged) return;
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
    if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    nudged = true;
    const b = mainWindow.getBounds();
    mainWindow.setBounds({ ...b, height: b.height + 1 });
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.setBounds(b);
    }, 40);
  };

  mainWindow.once('ready-to-show', () => {
    // 隐藏白色菜单栏，但保留菜单（快捷键仍然有效）
    mainWindow?.setMenuBarVisibility(false);
    ensureInsideScreen();
    if (saved?.maximized) mainWindow?.maximize();
    mainWindow?.show();
    setTimeout(nudgeRepaint, 80);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    // 页面内容加载完再核对一次（此时布局尺寸才稳定）
    ensureInsideScreen();
    setTimeout(nudgeRepaint, 120);
  });
  mainWindow.setMenuBarVisibility(false);

  // 0.6.4 诊断：渲染进程卡死/崩溃时写日志，用来定位「重生成后点不进项目」
  const runtimeLog = path.join(app.getPath('userData'), 'logs');
  const writeRuntimeLog = (event, detail) => {
    try {
      fs.mkdirSync(runtimeLog, { recursive: true });
      fs.appendFileSync(
        path.join(runtimeLog, 'renderer.log'),
        `${new Date().toISOString()} ${event} ${detail ? JSON.stringify(detail) : ''}\n`,
        'utf8',
      );
    } catch {
      /* 日志失败不影响主流程 */
    }
  };
  writeRuntimeLog('boot', { version: APP_DISPLAY_VERSION });
  mainWindow.on('unresponsive', () => writeRuntimeLog('unresponsive'));
  mainWindow.on('responsive', () => writeRuntimeLog('responsive'));
  mainWindow.webContents.on('render-process-gone', (_e, d) =>
    writeRuntimeLog('render-process-gone', { reason: d.reason, exitCode: d.exitCode }),
  );
  mainWindow.webContents.on('preload-error', (_e, p, err) =>
    writeRuntimeLog('preload-error', { p, message: err.message }),
  );
  app.on('child-process-gone', (_e, d) =>
    writeRuntimeLog('child-process-gone', { type: d.type, reason: d.reason }),
  );

  // 每 5 秒探一次渲染进程能不能执行 JS：卡死时日志里会连续出现 eval-timeout
  let lastVerdict = 'ok';
  setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const started = Date.now();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      if (lastVerdict !== 'timeout') {
        lastVerdict = 'timeout';
        writeRuntimeLog('eval-timeout', { ms: Date.now() - started });
      }
    }, 4000);
    mainWindow.webContents
      .executeJavaScript('1')
      .then(() => {
        settled = true;
        clearTimeout(timer);
        if (lastVerdict === 'timeout') {
          lastVerdict = 'ok';
          writeRuntimeLog('eval-ok-again');
        }
      })
      .catch(() => {
        settled = true;
        clearTimeout(timer);
      });
  }, 5000);

  mainWindow.loadURL(APP_URL);

  // 换显示器 / 改缩放比例后，窗口可能又跑到屏幕外
  screen.on('display-metrics-changed', ensureInsideScreen);
  screen.on('display-removed', ensureInsideScreen);
  mainWindow.on('maximize', () => {
    if (!fitsScreen()) ensureInsideScreen();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(APP_URL)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  // 关闭前记住窗口位置/尺寸/最大化状态，下次启动恢复
  mainWindow.on('close', () => saveWindowState(mainWindow));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function buildMenu() {
  // 0.3.4：菜单栏不再显示（它固定白底，与深色主题冲突），
  // 但菜单本身要保留——Windows 上 Ctrl+C / Ctrl+V / Ctrl+Z 的加速键来自菜单角色。
  // 可见操作（刷新、缩放、开发者工具）已收进「设置 → 应用」。
  const template = [
    {
      label: '应用',
      submenu: [
        { role: 'reload', label: '刷新' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        // 0.3.5：不再挂 selectAll 角色。Ctrl+A 由渲染进程按「是否打开项目」决定放行，
        // 否则菜单加速键会先于页面生效，整页文字被选中。
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------ 桌面能力 IPC ----------------------------- */

/**
 * 0.3.6：确保开始菜单里有「卸载照片故事」。
 * NSIS 的 customInstall 在不同打包参数下不一定执行，这里用 Electron 自己的 API 兜底。
 */
function ensureUninstallShortcut() {
  if (!app.isPackaged) return;
  try {
    const dir = path.dirname(process.execPath);
    const uninstaller = fs
      .readdirSync(dir)
      .find((name) => /^Uninstall.*\.exe$/i.test(name));
    if (!uninstaller) return;

    const programs = path.join(
      app.getPath('appData'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
    );
    const link = path.join(programs, '卸载照片故事.lnk');
    if (fs.existsSync(link)) return;

    shell.writeShortcutLink(link, 'create', {
      target: path.join(dir, uninstaller),
      description: '卸载照片故事（保留照片数据）',
      cwd: dir,
    });
  } catch {
    // 没权限或路径异常时静默跳过
  }
}

/**
 * 1.0.0.1：桌面快捷方式的图标要跟着换。
 *
 * 为什么需要这一步：NSIS 在覆盖安装时只会重建 .lnk，不会让资源管理器丢掉
 * 旧图标。Windows 会把 .lnk 的图标按「目标 exe + 图标序号」缓存在
 * %LOCALAPPDATA%\Microsoft\Windows\Explorer\iconcache_*.db 里，只要 exe 路径没变，
 * 它就继续用缓存那份 —— 于是一路升级到 1.0.0.1，桌面还是最早那张墨绿书本。
 * （实测：exe 里的图标早就是新的，ExtractAssociatedIcon 抽出来也是新的，
 *   只有资源管理器显示旧的，这就是纯缓存问题。）
 *
 * 做法：每次启动时读一次 .lnk 里记录的图标「指纹」（图标文件的修改时间 + 大小），
 * 与本机记下的对比；不一致就重写一遍快捷方式，并用 SHChangeNotify 通知资源管理器
 * 重新取图标。重写 .lnk 会让图标缓存 key 变化，比直接删 iconcache 温和得多
 * （删缓存需要重启 explorer，用户正在用的窗口全会被关掉）。
 *
 * 只在打包态执行；开发态没有安装目录也不该动用户的快捷方式。
 */
function refreshDesktopShortcutIcon() {
  if (!app.isPackaged) return;
  try {
    const desktop = app.getPath('desktop');
    const link = path.join(desktop, '照片故事.lnk');
    if (!fs.existsSync(link)) return;

    const exe = process.execPath;
    const stat = fs.statSync(exe);
    // 用「exe 大小 + 修改时间」当图标指纹：每次重新打包，这两者至少有一个会变
    const fingerprint = `${stat.size}:${Math.round(stat.mtimeMs)}`;

    const markPath = path.join(app.getPath('userData'), 'shortcut-icon.json');
    let previous = null;
    try {
      previous = JSON.parse(fs.readFileSync(markPath, 'utf8')).fingerprint || null;
    } catch {
      previous = null;
    }
    if (previous === fingerprint) return;

    shell.writeShortcutLink(link, 'update', {
      target: exe,
      icon: exe,
      iconIndex: 0,
      description: '照片故事',
      cwd: path.dirname(exe),
    });

    // 通知外壳：关联图标变了，请重新取（SHCNE_ASSOCCHANGED）
    try {
      const { execFile } = require('node:child_process');
      execFile(
        'ie4uinit.exe',
        ['-show'],
        { windowsHide: true, timeout: 5000 },
        () => {},
      );
    } catch {
      /* 没有 ie4uinit 的极简系统上忽略 */
    }

    fs.mkdirSync(path.dirname(markPath), { recursive: true });
    fs.writeFileSync(markPath, JSON.stringify({ fingerprint, at: Date.now() }), 'utf8');
  } catch {
    // 桌面被重定向/没权限时静默跳过，不能因为图标影响启动
  }
}

/* ---------------------------- 应用内更新（0.5.7） ---------------------------- */
/*
 * 注意：这里一律走 Electron 的 net.fetch / net.request（Chromium 网络栈），
 * 不能用 Node 的 fetch / https —— 这台机器的 TLS 被中间设备接管，Node 直连
 * api.github.com 会直接 “fetch failed”。Chromium 栈能正常走系统代理与证书。
 */
/*
 * 0.5.7：不要用 /releases/latest —— GitHub 的「latest」是「最近创建」而不是「版本号最大」，
 * 补建旧版本（如 v0.3.0）会把指针改回去，实测返回 latest=0.3.0 导致永远不提示更新。
 * 改成拉列表按语义化版本取最大值。
 *
 * 0.9.3：两个源一起查。GitHub 在国内时通时不通，Gitee 是镜像 —— 两边都拉列表，
 * 取版本号最大的那份；同版本优先带安装包的、再优先 Gitee（下载快）。
 * 只有两边都失败才算检查失败，错误信息里说明各自的原因。
 */
const UPDATE_SOURCES = [
  {
    id: 'github',
    api: 'https://api.github.com/repos/Konxi33/photo-story/releases?per_page=30',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'photo-story' },
    label: 'GitHub',
  },
  {
    id: 'gitee',
    api: 'https://gitee.com/api/v5/repos/konxi33/photo-story/releases?per_page=100',
    headers: { Accept: 'application/json', 'User-Agent': 'photo-story' },
    label: 'Gitee',
  },
];
/** 两个源任一个限流都不该影响另一个；1 小时内复用上次结果 */
const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000;
let updateCheckCache = null; // { at: number, payload: object }

/*
 * 本安装包的构建标记（0.8.2）。
 * 版本号相同、只是重打了安装包时，靠它来判断「云上那个包比本机新」——
 * 否则已经装了同版本旧包的人永远得到「已是最新」。
 * 每次重新打包都要改这里，并且 Release 正文里写同值的 <!-- build:20261128b -->。
 */
const BUILD_STAMP = '20261207a';

const {
  parseVersionParts,
  compareVersion,
  decideUpdate,
  normalizeRelease,
  pickLatestRelease,
  normalizeDisplayVersion,
} = require('./update-core.cjs');

/**
 * 本机版本号（用户看到的四段号）。
 * app.getVersion() 在开发态（未打包）返回的是 Electron 自己的版本 33.4.11，
 * 直接拿去跟 Release 比会把每个版本都判成「很旧」。所以以 package.json 为准。
 */
function readOwnVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    return normalizeDisplayVersion(pkg.displayVersion || pkg.version);
  } catch {
    return normalizeDisplayVersion(app.getVersion());
  }
}
const APP_DISPLAY_VERSION = readOwnVersion();

/** 只允许从官方 Release 下载，防止渲染进程被注入任意 URL 后被当成下载器 */
const UPDATE_DOWNLOAD_ALLOWLIST = [
  'https://github.com/Konxi33/photo-story/releases/download/',
  'https://objects.githubusercontent.com/',
  'https://gitee.com/konxi33/photo-story/releases/download/',
];

function isAllowedDownloadUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  return UPDATE_DOWNLOAD_ALLOWLIST.some((prefix) => url.startsWith(prefix));
}

/** 安装包文件名只保留 ASCII 安全字符，避免路径穿越与中文名乱码 */
function sanitizeDownloadName(rawName) {
  const safe = String(rawName || '').replace(/[^A-Za-z0-9._-]/g, '');
  // Gitee 的附件叫「照片故事-0.9.2-安装版.exe」，去掉中文后会剩个 "-0.9.2-.exe"，
  // 能装但不好看；这种（扩展名之外没有实质英文名的）换成规范名。
  const stem = safe.replace(/\.exe$/i, '');
  if (!safe || safe === '.' || safe === '..' || !/[A-Za-z]{3}/.test(stem)) {
    const version = String(rawName || '').match(/(\d+\.\d+\.\d+)/);
    return version ? `photo-story-${version[1]}-setup.exe` : 'photo-story-update.exe';
  }
  return safe;
}

/** 渲染进程的窗口可能已经销毁，webContents 也可能为 null */
function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send(channel, payload);
}

function registerIpc() {
  // 0.9.0：告诉渲染进程「本地数据是按 origin 存的那一个库」。
  // 0.9.4：不再有端口回退（没有真实监听），字段保留成固定值，前端结构不用改。
  ipcMain.handle('app:storageInfo', () => ({
    origin: APP_URL,
    port: PORT,
    preferredPort: PREFERRED_PORT,
    fallbackPort: portFallback ? portFallback.actual : 0,
    dataRelinked: Boolean(portFallback && portFallback.relinked),
    userData: app.getPath('userData'),
    // 0.9.4 新增：本地程序标记，前端据此显示「本地运行」而不是「网页」
    local: true,
  })),
  ipcMain.handle('app:paths', () => ({
    userData: app.getPath('userData'),
    dataDir: path.join(app.getPath('userData'), 'data'),
    downloads: app.getPath('downloads'),
  }));

  ipcMain.handle('app:openPath', async (_event, target) => {
    if (typeof target !== 'string' || !target) return { ok: false };
    const result = await shell.openPath(target);
    return { ok: result === '', message: result };
  });

  // 原生标题栏跟随应用主题（Windows 11 会一起变深/变浅）
  ipcMain.handle('app:setThemeSource', (_event, mode) => {
    const next = mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : 'system';
    nativeTheme.themeSource = next;
    const dark = nativeTheme.shouldUseDarkColors;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(dark ? '#101012' : '#FBFAF7');
    }
    return { ok: true, dark };
  });

  // 设置页里的应用操作（替代原「应用 / 视图」菜单）
  ipcMain.handle('app:reload', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
  });

  ipcMain.handle('app:toggleDevTools', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.toggleDevTools();
  });

  ipcMain.handle('app:setZoom', (_event, factor) => {
    if (!mainWindow || mainWindow.isDestroyed()) return 1;
    const z = Math.min(2, Math.max(0.6, Number(factor) || 1));
    mainWindow.webContents.setZoomFactor(z);
    return z;
  });

  ipcMain.handle('app:getZoom', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return 1;
    return mainWindow.webContents.getZoomFactor();
  });

  // 0.5.4：让用户挑一个固定的导出目录（设置页里用）
  ipcMain.handle('app:chooseDirectory', async (_event, current) => {
    const fallback = app.getPath('documents');
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: '选择导出文件夹',
      defaultPath: typeof current === 'string' && current ? current : fallback,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '就用这里',
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, path: result.filePaths[0] };
  });

  /**
   * 0.5.4：把文档直接写进固定目录，不再弹保存框。
   * 同名文件不覆盖，自动加 (2)(3) 后缀，避免把上一次的成书冲掉。
   */
  ipcMain.handle('file:saveToDirectory', async (_event, payload) => {
    const dir = payload && typeof payload.dir === 'string' ? payload.dir.trim() : '';
    const rawName = payload && typeof payload.fileName === 'string' ? payload.fileName.trim() : '';
    const data = payload && payload.data;
    if (!dir) return { ok: false, error: '没有设置导出目录' };
    if (!rawName) return { ok: false, error: '缺少文件名' };
    if (!data) return { ok: false, error: '缺少文件内容' };

    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const ext = path.extname(rawName);
      const stem = path.basename(rawName, ext);
      let target = path.join(dir, path.basename(rawName));
      let n = 1;
      while (fs.existsSync(target) && n < 500) {
        n += 1;
        target = path.join(dir, stem + ' (' + n + ')' + ext);
      }
      const buffer = Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data));
      await fs.promises.writeFile(target, buffer);
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // 在资源管理器里选中刚导出的文件
  ipcMain.handle('app:showItemInFolder', (_event, target) => {
    if (typeof target !== 'string' || !target) return { ok: false };
    if (!fs.existsSync(target)) return { ok: false, error: 'not found' };
    shell.showItemInFolder(target);
    return { ok: true };
  });

  // 0.3.6：从应用内启动卸载程序（只删程序文件与注册表，照片数据保留）
  ipcMain.handle('app:uninstall', async () => {
    const dir = path.dirname(process.execPath);
    let target = null;
    try {
      const name = fs
        .readdirSync(dir)
        .find((entry) => /^Uninstall.*\.exe$/i.test(entry));
      if (name) target = path.join(dir, name);
    } catch {
      target = null;
    }

    if (!target) {
      return { ok: false, message: '未找到卸载程序（便携版没有卸载器，直接删除文件即可）' };
    }

    spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 400);
    return { ok: true, path: target };
  });

  // 用 Chromium 排版后导出 PDF（文字仍是矢量，不是截图）
  ipcMain.handle('export:pdf', async (_event, payload) => {
    const html = payload && payload.html;
    if (typeof html !== 'string' || !html) return { ok: false, error: '缺少 HTML' };

    const tmpFile = path.join(os.tmpdir(), 'photo-story-' + Date.now() + '.html');
    let win = null;

    try {
      fs.writeFileSync(tmpFile, html, 'utf8');

      win = new BrowserWindow({
        show: false,
        width: 1240,
        height: 1754,
        webPreferences: { offscreen: true, sandbox: true, javascript: true },
      });

      await win.loadFile(tmpFile);
      // 等图片解码完成，避免 PDF 里出现空白图
      await win.webContents.executeJavaScript(
        'Promise.all(Array.from(document.images).map(function (img) { return img.decode ? img.decode().catch(function () {}) : Promise.resolve(); }))',
        true,
      ).catch(() => undefined);

      // 0.8.9：导出体检 —— 在**已经排好版的这一张页面上**量一遍，随结果一起返回。
      // 只读：不改 DOM、不改文件；量不到就当没有，绝不让体检把导出搞失败。
      let audit = null;
      try {
        const { MEASURE_SCRIPT } = require('./page-audit.cjs');
        audit = await win.webContents.executeJavaScript(MEASURE_SCRIPT, true);
      } catch {
        audit = null;
      }


      // 0.5.4：纸张、方向、页边距与装订线都跟设置走；不传则退回 A4 + 默认边距
      const mmToInch = (mm) => Math.round((Number(mm) || 0) / 25.4 * 1000) / 1000;
      const paperSize = payload && payload.pageSize === 'A5' ? 'A5' : 'A4';
      const hasMargins = payload && Number(payload.marginMm) > 0;
      const printOptions = {
        pageSize: paperSize,
        landscape: Boolean(payload && payload.landscape),
        printBackground: true,
      };
      // 0.8.5：**一律不要 printToPDF 的页边距**。
      // 版心留白现在由 HTML 自己算（每页 .page 用 padding 让出页边距、背景铺满整张纸），
      // printToPDF 再套一层 margin，纸色就只铺在内容区、四周留下一圈白边 ——
      // 用户选「米白纸」却看到白底，就是这个原因。
      printOptions.margins = { marginType: 'none' };

      const data = await win.webContents.printToPDF(printOptions);

      const defaultName =
        (payload && payload.defaultName) || '照片故事_' + Date.now() + '.pdf';

      // 0.5.4：设置里指定了固定导出目录就直接写进去，不再打扰用户选位置
      const fixedDir = payload && typeof payload.dir === 'string' ? payload.dir.trim() : '';
      if (fixedDir) {
        try {
          await fs.promises.mkdir(fixedDir, { recursive: true });
          const ext = path.extname(defaultName) || '.pdf';
          const stem = path.basename(defaultName, ext);
          let target = path.join(fixedDir, path.basename(defaultName));
          let n = 1;
          while (fs.existsSync(target) && n < 500) {
            n += 1;
            target = path.join(fixedDir, stem + ' (' + n + ')' + ext);
          }
          fs.writeFileSync(target, data);
          return { ok: true, filePath: target, audit };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }

      const saved = await dialog.showSaveDialog({
        title: '导出 PDF',
        defaultPath: path.join(app.getPath('downloads'), defaultName),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });

      if (saved.canceled || !saved.filePath) return { ok: false, canceled: true };

      fs.writeFileSync(saved.filePath, data);
      return { ok: true, filePath: saved.filePath, audit };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (win) win.destroy();
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // 忽略
      }
    }
  });

  /*
   * 0.9.3：同时查 GitHub 与 Gitee Release，取版本号最大的那一份。
   * 入参：{ force?: boolean }（force 跳过 1 小时缓存）
   * 返回：{ ok: true, current, latest, hasUpdate, source, notes, assetUrl, assetName, assetSize, publishedAt }
   *       或 { ok: false, error }（网络/解析失败不 throw 到渲染进程）
   */
  ipcMain.handle('update:check', async (_event, options) => {
    const force = Boolean(options && options.force);
    const now = Date.now();
    if (!force && updateCheckCache && now - updateCheckCache.at < UPDATE_CHECK_TTL_MS) {
      return updateCheckCache.payload;
    }

    /** 拉一个源，成功返回 Release 列表，失败把原因带回来（不抛） */
    const fetchSource = async (source) => {
      try {
        const response = await net.fetch(source.api, { headers: source.headers });
        if (!response.ok) {
          const hint =
            response.status === 403 || response.status === 429
              ? source.label + ' 接口调用太频繁，请过一会儿再试'
              : source.label + ' 返回 HTTP ' + response.status;
          return { id: source.id, ok: false, reason: hint };
        }
        const list = await response.json();
        if (!Array.isArray(list) || list.length === 0) {
          return { id: source.id, ok: false, reason: source.label + ' 上还没有任何 Release' };
        }
        return { id: source.id, ok: true, releases: list.map((item) => normalizeRelease(item, source.id)) };
      } catch (error) {
        return {
          id: source.id,
          ok: false,
          reason:
            source.label + ' 连不上：' + (error instanceof Error ? error.message : String(error)),
        };
      }
    };

    try {
      const outcomes = await Promise.all(UPDATE_SOURCES.map(fetchSource));
      const okSources = outcomes.filter((item) => item.ok);
      const collected = okSources.flatMap((item) => item.releases);

      if (collected.length === 0) {
        const reasons = outcomes.map((item) => item.reason).filter(Boolean);
        return { ok: false, error: '检查更新失败：' + (reasons.join('；') || '两个源都没读到') };
      }

      const release = pickLatestRelease(collected);
      if (!release || !parseVersionParts(release.tag_name)) {
        return { ok: false, error: 'Release 里没有读到版本号' };
      }

      // 0.8.2：判定交给 update-core（版本号优先；同版本但 Release 正文里的
      // <!-- build:… --> 比本机新，也提示更新，用来发同版本修复包）
      const payload = decideUpdate({
        current: APP_DISPLAY_VERSION,
        currentBuild: BUILD_STAMP,
        release,
      });
      if (!payload.ok) return payload;

      updateCheckCache = { at: now, payload };
      return payload;
    } catch (error) {
      return {
        ok: false,
        error: '检查更新失败：' + (error instanceof Error ? error.message : String(error)),
      };
    }
  });

  /*
   * 0.5.7：流式下载安装包到 %TEMP%\photo-story-update。
   * 入参：{ url, fileName }
   * 返回：{ ok: true, filePath } 或 { ok: false, error }
   * 下载过程中通过 'update:progress' 事件上报 { received, total }。
   */
  ipcMain.handle('update:download', async (_event, payload) => {
    const url = payload && typeof payload.url === 'string' ? payload.url : '';
    const rawName = payload && typeof payload.fileName === 'string' ? payload.fileName : '';

    if (!isAllowedDownloadUrl(url)) {
      return { ok: false, error: '下载地址不在允许范围内（只允许官方 Release 地址）' };
    }

    const dir = path.join(app.getPath('temp'), 'photo-story-update');
    const filePath = path.join(dir, sanitizeDownloadName(rawName));

    try {
      await fs.promises.mkdir(dir, { recursive: true });
    } catch (error) {
      return {
        ok: false,
        error: '创建下载目录失败：' + (error instanceof Error ? error.message : String(error)),
      };
    }

    const file = fs.createWriteStream(filePath);
    let received = 0;
    let total = 0;
    let lastSentAt = 0;
    let settled = false;

    return await new Promise((resolve) => {
      const settle = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const fail = (message) => {
        if (settled) return;
        settled = true;
        try {
          file.destroy();
        } catch {
          // 忽略
        }
        try {
          fs.unlink(filePath, () => undefined);
        } catch {
          // 忽略
        }
        resolve({ ok: false, error: message });
      };

      const request = net.request({ method: 'GET', url, redirect: 'follow' });
      request.setHeader('User-Agent', 'photo-story');
      request.setHeader('Accept', 'application/octet-stream');

      // 进度最多 5 次/秒，避免刷爆渲染进程
      const report = (force) => {
        const at = Date.now();
        if (!force && at - lastSentAt < 200) return;
        lastSentAt = at;
        sendToRenderer('update:progress', { received, total });
      };

      request.on('response', (response) => {
        const status = Number(response.statusCode) || 0;
        if (status !== 200) {
          response.on('error', () => undefined);
          try {
            response.resume();
          } catch {
            // 忽略
          }
          try {
            request.abort();
          } catch {
            // 忽略
          }
          fail('下载失败：HTTP ' + status);
          return;
        }

        total = Number(response.headers['content-length']) || 0;
        report(true);

        response.on('data', (chunk) => {
          if (settled) return;
          received += chunk.length;
          file.write(chunk);
          report(false);
        });

        response.on('end', () => {
          if (settled) return;
          file.end(() => {
            if (settled) return;
            report(true);
            settle({ ok: true, filePath });
          });
        });

        response.on('error', (error) => {
          fail('下载中断：' + (error instanceof Error ? error.message : String(error)));
        });
      });

      request.on('error', (error) => {
        fail('下载失败：' + (error instanceof Error ? error.message : String(error)));
      });

      file.on('error', (error) => {
        try {
          request.abort();
        } catch {
          // 忽略
        }
        fail('写入安装包失败：' + (error instanceof Error ? error.message : String(error)));
      });

      request.end();
    });
  });

  /*
   * 0.5.7：启动 NSIS 安装包，然后退出应用让安装程序接管。
   * 入参：filePath（update:download 返回的路径）
   * 返回：{ ok: true } 或 { ok: false, error }
   */
  ipcMain.handle('update:install', async (_event, filePath) => {
    const target = typeof filePath === 'string' ? filePath.trim() : '';
    if (!target) return { ok: false, error: '缺少安装包路径' };
    if (!/\.exe$/i.test(target)) return { ok: false, error: '不是有效的安装程序' };
    if (!fs.existsSync(target)) return { ok: false, error: '安装包不存在，请重新下载' };

    try {
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
      // 给渲染进程留出显示「安装程序已启动」的时间
      setTimeout(() => app.quit(), 800);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: '启动安装程序失败：' + (error instanceof Error ? error.message : String(error)),
      };
    }
  });
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    buildMenu();
    registerIpc();
    ensureUninstallShortcut();
    refreshDesktopShortcutIcon();

    // 0.9.4：接口跑在主进程里，AI 配置的落盘位置必须在这里定好。
    // 以前是 spawn 服务器时通过 env 传的，现在没人替我们传了 ——
    // 不设的话配置会写到「当前工作目录/data」，换个启动方式就找不到自己的 Key。
    if (!process.env.PHOTO_STORY_DATA_DIR) {
      process.env.PHOTO_STORY_DATA_DIR = path.join(app.getPath('userData'), 'data');
    }

    const isDev = process.env.PHOTO_STORY_DEV === '1';

    try {
      if (isDev) {
        // 开发模式：Next 的 dev server 负责热更新（跑在 3940），
        // 3939 这个 origin 归协议层，非接口请求转发给 dev server。
        APP_URL = ORIGIN;
        webProtocol = registerWebProtocol({
          webRoot: resolveWebRoot(),
          apiBundle: resolveApiBundle(),
          devOrigin: process.env.PHOTO_STORY_DEV_ORIGIN || 'http://127.0.0.1:3940',
        });
        createWindow();
        return;
      }
      // 0.9.4：不再有服务器要等。静态文件与接口都在本进程里应答，
      // 窗口打开的那一瞬间页面就已经能画了（启动时间是 0.9.3 的零头）。
      const webRoot = assertWebRoot();
      webProtocol = registerWebProtocol({
        webRoot,
        apiBundle: resolveApiBundle(),
      });
      PORT = PREFERRED_PORT;
      APP_URL = ORIGIN;
      createWindow();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox('启动失败', detail);
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    disposeWebProtocol();
  });
}

/** 退出前摘掉协议处理器（不摘的话热重启会报「already handled」） */
function disposeWebProtocol() {
  if (!webProtocol) return;
  try {
    webProtocol.dispose();
  } catch {
    // 退出路径上失败也没关系
  }
  webProtocol = null;
}

process.on('uncaughtException', (error) => {
  console.error('[main] uncaught exception', error);
});

process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandled rejection', reason);
});

