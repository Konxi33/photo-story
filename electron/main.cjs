// electron/main.cjs
// Electron 涓昏繘绋嬶細鍚姩 Next.js standalone server 鈫?绛夊緟灏辩华 鈫?鎵撳紑绐楀彛銆?
// 鍛藉悕涓?.cjs 鏄洜涓?package.json 閲屾槸 "type": "module"銆?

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
const nodeNet = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  windowStateFile,
  readWindowState,
  writeWindowState,
  fitBoundsToWorkArea,
} = require('./window-state.cjs');

const HOST = '127.0.0.1';
// 0.7.1锛氱鍙ｄ笉鍐嶅啓姝汇€傝€佺増鏈浐瀹?3939锛屼竴鏃?3939 琚埆鐨勭▼搴忥紙渚嬪寮€鍙戞椂鐨?
// `npm run dev`锛屾垨涓婃寮傚父閫€鍑虹暀涓嬬殑瀛ゅ効 server.js锛夊崰鐫€锛岀敤鎴峰氨浼氱湅鍒?
// 銆屽惎鍔ㄥけ璐ワ細Next.js 鏈嶅姟杩涚▼鎰忓閫€鍑猴紝鍙兘鍘熷洜锛?939 绔彛琚崰鐢ㄣ€嶃€?
// 鐜板湪浠?3939 寮€濮嬪線鍚庢壘涓€涓湡姝ｇ┖闂茬殑绔彛锛岀敤鍝釜灏卞紑鍝釜銆?
const PREFERRED_PORT = Number(process.env.PHOTO_STORY_PORT) || 3939;
const PORT_SCAN_RANGE = 40;
let PORT = PREFERRED_PORT;
let APP_URL = 'http://' + HOST + ':' + PORT;

/** 鍦?[start, start+range) 閲屾壘涓€涓兘 listen 鐨勭┖闂茬鍙?*/
function findFreePort(start, range) {
  return new Promise((resolve) => {
    const tryPort = (port, attempt) => {
      if (attempt >= range) {
        resolve(0); // 鍏ㄨ鍗犱簡锛氫氦缁欑郴缁熷垎閰?
        return;
      }
      const srv = nodeNet.createServer();
      srv.unref();
      srv.on('error', () => {
        srv.close(() => tryPort(port + 1, attempt + 1));
      });
      srv.listen(port, HOST, () => {
        srv.close(() => resolve(port));
      });
    };
    tryPort(start, 0);
  });
}

let serverProcess = null;
let mainWindow = null;

function resolveServerEntry() {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'standalone')
    : path.join(__dirname, '..', '.next', 'standalone');

  return { dir: base, entry: path.join(base, 'server.js') };
}

function startServer() {
  const resolved = resolveServerEntry();

  serverProcess = spawn(process.execPath, [resolved.entry], {
    cwd: resolved.dir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(PORT),
      HOSTNAME: HOST,
      // 閰嶇疆鐩綍鍥哄畾鍒扮敤鎴锋暟鎹洰褰曪紝閬垮厤 portable 鐗堟瘡娆¤В鍘嬪埌涓存椂鐩綍瀵艰嚧 Key 涓㈠け
      PHOTO_STORY_DATA_DIR: path.join(app.getPath('userData'), 'data'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  serverProcess.stdout?.on('data', (chunk) => {
    console.log('[next]', String(chunk).trimEnd());
  });
  serverProcess.stderr?.on('data', (chunk) => {
    console.error('[next]', String(chunk).trimEnd());
  });
  serverProcess.on('exit', (code) => {
    console.log('[next] exited with code', code);
    serverProcess = null;
  });
}

async function waitForServer(timeoutMs) {
  const limit = timeoutMs || 40000;
  const deadline = Date.now() + limit;

  while (Date.now() < deadline) {
    if (serverProcess === null) {
      throw new Error('Next.js 鏈嶅姟杩涚▼鎰忓閫€鍑猴紝璇锋煡鐪嬫棩蹇?);
    }
    try {
      const res = await fetch(APP_URL + '/api/settings', {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok || res.status === 400) return;
    } catch {
      // 杩樻病璧锋潵锛岀户缁瓑
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error('Next.js 鏈嶅姟鍚姩瓒呮椂锛?0 绉掞級');
}

function stopServer() {
  if (!serverProcess) return;
  const child = serverProcess;
  serverProcess = null;

  try {
    child.kill();
  } catch {
    // 蹇界暐
  }

  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      // 蹇界暐
    }
  }
}

/** 绐楀彛鐘舵€佹枃浠舵斁鍦?userData 涓嬶紝闅忕敤鎴烽厤缃竴璧蜂繚鐣?*/
function windowStatePath() {
  return windowStateFile(app.getPath('userData'));
}

/** 璇诲彇涓婃鍏抽棴鏃剁殑绐楀彛浣嶇疆/灏哄/鏈€澶у寲鐘舵€侊紱鏃犳晥鍒欒繑鍥?null */
function loadWindowState() {
  return readWindowState(windowStatePath());
}

/** 鍏抽棴鍓嶆妸绐楀彛鐘舵€佸啓鐩橈紱鏈€澶у寲鏃剁敤 normalBounds锛屾墠鑳借浣忚繕鍘熷悗鐨勫昂瀵?*/
function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    writeWindowState(windowStatePath(), { ...bounds, maximized });
  } catch {
    // 鍐欏け璐ヤ笉褰卞搷鍏抽棴娴佺▼
  }
}

function createWindow() {
  // 0.5.2锛氱獥鍙ｅ昂瀵告寜灞忓箷鍙敤鍖哄煙鏀舵暃銆?
  // 涔嬪墠鍥哄畾 1280脳860锛屽湪 125%/150% 缂╂斁鐨勭瑪璁版湰涓婏紙鍙敤楂樺害甯稿父鍙湁 800 宸﹀彸锛?
  // 绐楀彛姣旀闈㈣繕楂橈紝鍙充晶鍜屽簳閮ㄤ細琚闈㈢洿鎺ュ垏鎺夛紝鐢ㄦ埛蹇呴』鎵嬪姩鎷変竴涓嬬獥鍙ｆ墠浼氶噸鎺掋€?
  const primaryWa = screen.getPrimaryDisplay().workAreaSize;
  const margin = 32;
  const fallbackWidth = Math.max(960, Math.min(1280, primaryWa.width - margin));
  const fallbackHeight = Math.max(640, Math.min(860, primaryWa.height - margin));

  // 0.8.x锛氭仮澶嶄笂娆″叧闂椂鐨勭獥鍙ｄ綅缃?/ 灏哄 / 鏈€澶у寲鐘舵€?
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
    // 0.4.0锛歐indows 11 浜氬厠鍔涜儗鏅€斺€旀闈㈤€忚繃绐楀彛鏄剧ず锛屽啀鐢?DWM 鍋氭ā绯婏紝
    // 閰嶅悎 CSS 鐨勫崐閫忔槑搴曡壊锛屾墠鑳界湡鐨勩€岀湅鍒版闈€嶈€屼笉鏄彧閫忔槑鍒扮獥鍙ｈ儗鏅€?
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    // 0.7.1锛氬師鏉ュ浐瀹?'active'锛岀獥鍙ｅけ鐒︼紙鐢ㄦ埛鍘荤偣鍒殑绐楀彛锛夋椂 DWM 浠嶅湪姣忓抚
    // 閲嶇畻浜氬厠鍔涙ā绯婏紝琛ㄧ幇涓恒€岀偣鍒殑绐楀彛鍗″緱鐐逛笉鍒般€嶃€傛敼鎴?followWindow 鍚庯紝
    // 绐楀彛涓嶆椿璺冩椂鑷姩鍋滄帀浜氬厠鍔涘悎鎴愶紝閲嶆柊鑱氱劍鍐嶆仮澶嶃€?
    visualEffectState: 'followWindow',
    title: '鐓х墖鏁呬簨',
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

  /** 绐楀彛鏄惁瀹屾暣钀藉湪鏌愪釜鏄剧ず鍣ㄧ殑鍙敤鍖哄煙鍐?*/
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

  /** 鏀句笉涓嬪氨缂╁埌鍙敤鍖哄煙鍐呭苟灞呬腑锛堢敤鎴锋墜鍔ㄧ缉鏀捐繃鐨勬甯稿昂瀵镐笉浼氳鏀癸級 */
  const ensureInsideScreen = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { workArea } = screen.getDisplayMatching(mainWindow.getBounds());
    mainWindow.setBounds(fitBoundsToWorkArea(mainWindow.getBounds(), workArea));
  };

  // 0.5.3锛氶€忔槑 + 浜氬厠鍔涚獥鍙ｅ湪閮ㄥ垎鏈哄櫒涓婇甯у彧鐢讳簡宸︿笂瑙掍竴鍧楋紝
  // 鍙充晶鍜屽簳閮ㄧ┖鐧?琚锛岀敤鎴锋嫋鍔ㄤ竴涓嬬獥鍙ｆ墠鎭㈠銆?
  // 杩欓噷鍋氫竴娆°€屼笉鍙鐨勪竴娆℃€ч噸鎺掋€嶏細鎶婄獥鍙ｅ昂瀵?+1px 鍐嶈繕鍘燂紝绛変环浜庣敤鎴锋墜鍔ㄦ媺涓€涓嬶紝
  // 浣嗗彂鐢熷湪 show 涔嬪悗 80ms锛岃倝鐪肩湅涓嶅埌銆?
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
    // 闅愯棌鐧借壊鑿滃崟鏍忥紝浣嗕繚鐣欒彍鍗曪紙蹇嵎閿粛鐒舵湁鏁堬級
    mainWindow?.setMenuBarVisibility(false);
    ensureInsideScreen();
    if (saved?.maximized) mainWindow?.maximize();
    mainWindow?.show();
    setTimeout(nudgeRepaint, 80);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    // 椤甸潰鍐呭鍔犺浇瀹屽啀鏍稿涓€娆★紙姝ゆ椂甯冨眬灏哄鎵嶇ǔ瀹氾級
    ensureInsideScreen();
    setTimeout(nudgeRepaint, 120);
  });
  mainWindow.setMenuBarVisibility(false);

  // 0.6.4 璇婃柇锛氭覆鏌撹繘绋嬪崱姝?宕╂簝鏃跺啓鏃ュ織锛岀敤鏉ュ畾浣嶃€岄噸鐢熸垚鍚庣偣涓嶈繘椤圭洰銆?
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
      /* 鏃ュ織澶辫触涓嶅奖鍝嶄富娴佺▼ */
    }
  };
  writeRuntimeLog('boot', { version: app.getVersion() });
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

  // 姣?5 绉掓帰涓€娆℃覆鏌撹繘绋嬭兘涓嶈兘鎵ц JS锛氬崱姝绘椂鏃ュ織閲屼細杩炵画鍑虹幇 eval-timeout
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

  // 鎹㈡樉绀哄櫒 / 鏀圭缉鏀炬瘮渚嬪悗锛岀獥鍙ｅ彲鑳藉張璺戝埌灞忓箷澶?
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

  // 鍏抽棴鍓嶈浣忕獥鍙ｄ綅缃?灏哄/鏈€澶у寲鐘舵€侊紝涓嬫鍚姩鎭㈠
  mainWindow.on('close', () => saveWindowState(mainWindow));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function buildMenu() {
  // 0.3.4锛氳彍鍗曟爮涓嶅啀鏄剧ず锛堝畠鍥哄畾鐧藉簳锛屼笌娣辫壊涓婚鍐茬獊锛夛紝
  // 浣嗚彍鍗曟湰韬淇濈暀鈥斺€擶indows 涓?Ctrl+C / Ctrl+V / Ctrl+Z 鐨勫姞閫熼敭鏉ヨ嚜鑿滃崟瑙掕壊銆?
  // 鍙鎿嶄綔锛堝埛鏂般€佺缉鏀俱€佸紑鍙戣€呭伐鍏凤級宸叉敹杩涖€岃缃?鈫?搴旂敤銆嶃€?
  const template = [
    {
      label: '搴旂敤',
      submenu: [
        { role: 'reload', label: '鍒锋柊' },
        { role: 'toggleDevTools', label: '寮€鍙戣€呭伐鍏? },
        { type: 'separator' },
        { role: 'quit', label: '閫€鍑? },
      ],
    },
    {
      label: '缂栬緫',
      submenu: [
        { role: 'undo', label: '鎾ら攢' },
        { role: 'redo', label: '閲嶅仛' },
        { type: 'separator' },
        { role: 'cut', label: '鍓垏' },
        { role: 'copy', label: '澶嶅埗' },
        { role: 'paste', label: '绮樿创' },
        // 0.3.5锛氫笉鍐嶆寕 selectAll 瑙掕壊銆侰trl+A 鐢辨覆鏌撹繘绋嬫寜銆屾槸鍚︽墦寮€椤圭洰銆嶅喅瀹氭斁琛岋紝
        // 鍚﹀垯鑿滃崟鍔犻€熼敭浼氬厛浜庨〉闈㈢敓鏁堬紝鏁撮〉鏂囧瓧琚€変腑銆?
      ],
    },
    {
      label: '瑙嗗浘',
      submenu: [
        { role: 'resetZoom', label: '瀹為檯澶у皬' },
        { role: 'zoomIn', label: '鏀惧ぇ' },
        { role: 'zoomOut', label: '缂╁皬' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '鍏ㄥ睆' },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------ 妗岄潰鑳藉姏 IPC ----------------------------- */

/**
 * 0.3.6锛氱‘淇濆紑濮嬭彍鍗曢噷鏈夈€屽嵏杞界収鐗囨晠浜嬨€嶃€?
 * NSIS 鐨?customInstall 鍦ㄤ笉鍚屾墦鍖呭弬鏁颁笅涓嶄竴瀹氭墽琛岋紝杩欓噷鐢?Electron 鑷繁鐨?API 鍏滃簳銆?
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
    const link = path.join(programs, '鍗歌浇鐓х墖鏁呬簨.lnk');
    if (fs.existsSync(link)) return;

    shell.writeShortcutLink(link, 'create', {
      target: path.join(dir, uninstaller),
      description: '鍗歌浇鐓х墖鏁呬簨锛堜繚鐣欑収鐗囨暟鎹級',
      cwd: dir,
    });
  } catch {
    // 娌℃潈闄愭垨璺緞寮傚父鏃堕潤榛樿烦杩?
  }
}

/* ---------------------------- 搴旂敤鍐呮洿鏂帮紙0.5.7锛?---------------------------- */
/*
 * 娉ㄦ剰锛氳繖閲屼竴寰嬭蛋 Electron 鐨?net.fetch / net.request锛圕hromium 缃戠粶鏍堬級锛?
 * 涓嶈兘鐢?Node 鐨?fetch / https 鈥斺€?杩欏彴鏈哄櫒鐨?TLS 琚腑闂磋澶囨帴绠★紝Node 鐩磋繛
 * api.github.com 浼氱洿鎺?鈥渇etch failed鈥濄€侰hromium 鏍堣兘姝ｅ父璧扮郴缁熶唬鐞嗕笌璇佷功銆?
 */
/*
 * 0.5.7锛氫笉瑕佺敤 /releases/latest 鈥斺€?GitHub 鐨勩€宭atest銆嶆槸銆屾渶杩戝垱寤恒€嶈€屼笉鏄€岀増鏈彿鏈€澶с€嶏紝
 * 琛ュ缓鏃х増鏈紙濡?v0.3.0锛変細鎶婃寚閽堟敼鍥炲幓锛屽疄娴嬭繑鍥?latest=0.3.0 瀵艰嚧姘歌繙涓嶆彁绀烘洿鏂般€?
 * 鏀规垚鎷夊垪琛ㄦ寜璇箟鍖栫増鏈彇鏈€澶у€笺€?
 */
const UPDATE_RELEASES_API = 'https://api.github.com/repos/Konxi33/photo-story/releases?per_page=30';
/** GitHub 鏈櫥褰曡姹傞檺娴?60 娆?灏忔椂锛? 灏忔椂鍐呭鐢ㄤ笂娆＄粨鏋?*/
const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000;
let updateCheckCache = null; // { at: number, payload: object }

/*
 * 鏈畨瑁呭寘鐨勬瀯寤烘爣璁帮紙0.8.2锛夈€?
 * 鐗堟湰鍙风浉鍚屻€佸彧鏄噸鎵撲簡瀹夎鍖呮椂锛岄潬瀹冩潵鍒ゆ柇銆屼簯涓婇偅涓寘姣旀湰鏈烘柊銆嶁€斺€?
 * 鍚﹀垯宸茬粡瑁呬簡鍚岀増鏈棫鍖呯殑浜烘案杩滃緱鍒般€屽凡鏄渶鏂般€嶃€?
 * 姣忔閲嶆柊鎵撳寘閮借鏀硅繖閲岋紝骞朵笖 Release 姝ｆ枃閲屽啓鍚屽€肩殑 <!-- build:20261128b -->銆?
 */
const BUILD_STAMP = '20261202c';

const {
  parseVersionParts,
  compareVersion,
  decideUpdate,
} = require('./update-core.cjs');

/** 鍙厑璁镐粠瀹樻柟 Release 涓嬭浇锛岄槻姝㈡覆鏌撹繘绋嬭娉ㄥ叆浠绘剰 URL 鍚庤褰撴垚涓嬭浇鍣?*/
const UPDATE_DOWNLOAD_ALLOWLIST = [
  'https://github.com/Konxi33/photo-story/releases/download/',
  'https://objects.githubusercontent.com/',
];

function isAllowedDownloadUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  return UPDATE_DOWNLOAD_ALLOWLIST.some((prefix) => url.startsWith(prefix));
}

/** 瀹夎鍖呮枃浠跺悕鍙繚鐣?ASCII 瀹夊叏瀛楃锛岄伩鍏嶈矾寰勭┛瓒婁笌涓枃鍚嶄贡鐮?*/
function sanitizeDownloadName(rawName) {
  const safe = String(rawName || '').replace(/[^A-Za-z0-9._-]/g, '');
  if (!safe || safe === '.' || safe === '..') return 'photo-story-setup.exe';
  return safe;
}

/** 娓叉煋杩涚▼鐨勭獥鍙ｅ彲鑳藉凡缁忛攢姣侊紝webContents 涔熷彲鑳戒负 null */
function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send(channel, payload);
}

function registerIpc() {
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

  // 鍘熺敓鏍囬鏍忚窡闅忓簲鐢ㄤ富棰橈紙Windows 11 浼氫竴璧峰彉娣?鍙樻祬锛?
  ipcMain.handle('app:setThemeSource', (_event, mode) => {
    const next = mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : 'system';
    nativeTheme.themeSource = next;
    const dark = nativeTheme.shouldUseDarkColors;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(dark ? '#101012' : '#FBFAF7');
    }
    return { ok: true, dark };
  });

  // 璁剧疆椤甸噷鐨勫簲鐢ㄦ搷浣滐紙鏇夸唬鍘熴€屽簲鐢?/ 瑙嗗浘銆嶈彍鍗曪級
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

  // 0.5.4锛氳鐢ㄦ埛鎸戜竴涓浐瀹氱殑瀵煎嚭鐩綍锛堣缃〉閲岀敤锛?
  ipcMain.handle('app:chooseDirectory', async (_event, current) => {
    const fallback = app.getPath('documents');
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: '閫夋嫨瀵煎嚭鏂囦欢澶?,
      defaultPath: typeof current === 'string' && current ? current : fallback,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '灏辩敤杩欓噷',
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, path: result.filePaths[0] };
  });

  /**
   * 0.5.4锛氭妸鏂囨。鐩存帴鍐欒繘鍥哄畾鐩綍锛屼笉鍐嶅脊淇濆瓨妗嗐€?
   * 鍚屽悕鏂囦欢涓嶈鐩栵紝鑷姩鍔?(2)(3) 鍚庣紑锛岄伩鍏嶆妸涓婁竴娆＄殑鎴愪功鍐叉帀銆?
   */
  ipcMain.handle('file:saveToDirectory', async (_event, payload) => {
    const dir = payload && typeof payload.dir === 'string' ? payload.dir.trim() : '';
    const rawName = payload && typeof payload.fileName === 'string' ? payload.fileName.trim() : '';
    const data = payload && payload.data;
    if (!dir) return { ok: false, error: '娌℃湁璁剧疆瀵煎嚭鐩綍' };
    if (!rawName) return { ok: false, error: '缂哄皯鏂囦欢鍚? };
    if (!data) return { ok: false, error: '缂哄皯鏂囦欢鍐呭' };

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

  // 鍦ㄨ祫婧愮鐞嗗櫒閲岄€変腑鍒氬鍑虹殑鏂囦欢
  ipcMain.handle('app:showItemInFolder', (_event, target) => {
    if (typeof target !== 'string' || !target) return { ok: false };
    if (!fs.existsSync(target)) return { ok: false, error: 'not found' };
    shell.showItemInFolder(target);
    return { ok: true };
  });

  // 0.3.6锛氫粠搴旂敤鍐呭惎鍔ㄥ嵏杞界▼搴忥紙鍙垹绋嬪簭鏂囦欢涓庢敞鍐岃〃锛岀収鐗囨暟鎹繚鐣欙級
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
      return { ok: false, message: '鏈壘鍒板嵏杞界▼搴忥紙渚挎惡鐗堟病鏈夊嵏杞藉櫒锛岀洿鎺ュ垹闄ゆ枃浠跺嵆鍙級' };
    }

    spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 400);
    return { ok: true, path: target };
  });

  // 鐢?Chromium 鎺掔増鍚庡鍑?PDF锛堟枃瀛椾粛鏄煝閲忥紝涓嶆槸鎴浘锛?
  ipcMain.handle('export:pdf', async (_event, payload) => {
    const html = payload && payload.html;
    if (typeof html !== 'string' || !html) return { ok: false, error: '缂哄皯 HTML' };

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
      // 绛夊浘鐗囪В鐮佸畬鎴愶紝閬垮厤 PDF 閲屽嚭鐜扮┖鐧藉浘
      await win.webContents.executeJavaScript(
        'Promise.all(Array.from(document.images).map(function (img) { return img.decode ? img.decode().catch(function () {}) : Promise.resolve(); }))',
        true,
      ).catch(() => undefined);

      // 0.8.9锛氬鍑轰綋妫€ 鈥斺€?鍦ㄥ悓涓€寮犲凡鎺掑ソ鐨勯〉闈笂閲忓昂瀵革紙鍘嬮〉杈?琚/閲嶅彔/鍗犵増姣斾緥锛夛紝
      // 鎷垮洖娓叉煋杩涚▼浜ょ粰 AI 鍒ゃ€岃繖浠界瀛愯兘涓嶈兘浜ゅ嚭鍘汇€嶃€傞噺涓嶅埌涓嶅奖鍝嶅鍑恒€?
      let audit = null;
      try {
        const { MEASURE_SCRIPT } = require('./page-audit.cjs');
        audit = await win.webContents.executeJavaScript(MEASURE_SCRIPT, true);
      } catch {
        audit = null;
      }

      // 0.5.4锛氱焊寮犮€佹柟鍚戙€侀〉杈硅窛涓庤璁㈢嚎閮借窡璁剧疆璧帮紱涓嶄紶鍒欓€€鍥?A4 + 榛樿杈硅窛
      const mmToInch = (mm) => Math.round((Number(mm) || 0) / 25.4 * 1000) / 1000;
      const paperSize = payload && payload.pageSize === 'A5' ? 'A5' : 'A4';
      const hasMargins = payload && Number(payload.marginMm) > 0;
      const printOptions = {
        pageSize: paperSize,
        landscape: Boolean(payload && payload.landscape),
        printBackground: true,
      };
      // 0.8.5锛?*涓€寰嬩笉瑕?printToPDF 鐨勯〉杈硅窛**銆?
      // 鐗堝績鐣欑櫧鐜板湪鐢?HTML 鑷繁绠楋紙姣忛〉 .page 鐢?padding 璁╁嚭椤佃竟璺濄€佽儗鏅摵婊℃暣寮犵焊锛夛紝
      // printToPDF 鍐嶅涓€灞?margin锛岀焊鑹插氨鍙摵鍦ㄥ唴瀹瑰尯銆佸洓鍛ㄧ暀涓嬩竴鍦堢櫧杈?鈥斺€?
      // 鐢ㄦ埛閫夈€岀背鐧界焊銆嶅嵈鐪嬪埌鐧藉簳锛屽氨鏄繖涓師鍥犮€?
      printOptions.margins = { marginType: 'none' };

      const data = await win.webContents.printToPDF(printOptions);

      const defaultName =
        (payload && payload.defaultName) || '鐓х墖鏁呬簨_' + Date.now() + '.pdf';

      // 0.5.4锛氳缃噷鎸囧畾浜嗗浐瀹氬鍑虹洰褰曞氨鐩存帴鍐欒繘鍘伙紝涓嶅啀鎵撴壈鐢ㄦ埛閫変綅缃?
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
        title: '瀵煎嚭 PDF',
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
        // 蹇界暐
      }
    }
  });

  /*
   * 0.5.7锛氭鏌?GitHub Release 鏈夋病鏈夋柊鐗堟湰銆?
   * 鍏ュ弬锛歿 force?: boolean }锛坒orce 璺宠繃 1 灏忔椂缂撳瓨锛?
   * 杩斿洖锛歿 ok: true, current, latest, hasUpdate, notes, assetUrl, assetName, assetSize, publishedAt }
   *       鎴?{ ok: false, error }锛堢綉缁?瑙ｆ瀽澶辫触涓?throw 鍒版覆鏌撹繘绋嬶級
   */
  ipcMain.handle('update:check', async (_event, options) => {
    const force = Boolean(options && options.force);
    const now = Date.now();
    if (!force && updateCheckCache && now - updateCheckCache.at < UPDATE_CHECK_TTL_MS) {
      return updateCheckCache.payload;
    }

    try {
      const response = await net.fetch(UPDATE_RELEASES_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'photo-story',
        },
      });

      if (!response.ok) {
        const hint =
          response.status === 403 || response.status === 429
            ? 'GitHub 鎺ュ彛璋冪敤澶绻侊紙姣忓皬鏃?60 娆★級锛岃杩囦竴浼氬効鍐嶈瘯'
            : 'GitHub 杩斿洖 HTTP ' + response.status;
        return { ok: false, error: hint };
      }

      const list = await response.json();
      if (!Array.isArray(list) || list.length === 0) {
        return { ok: false, error: 'GitHub 涓婅繕娌℃湁浠讳綍 Release' };
      }

      // 鍙繚鐣欐寮忕増鏈紙璺宠繃 draft / prerelease锛夛紝鍐嶆寜鐗堟湰鍙峰彇鏈€澶?
      const candidates = list.filter(
        (item) => item && !item.draft && !item.prerelease && parseVersionParts(item.tag_name),
      );
      if (candidates.length === 0) return { ok: false, error: 'Release 閲屾病鏈夎鍒扮増鏈彿' };
      const release = candidates.reduce((best, item) =>
        compareVersion(item.tag_name, best.tag_name) > 0 ? item : best,
      );

      // 0.8.2锛氬垽瀹氫氦缁?update-core锛堢増鏈彿浼樺厛锛涘悓鐗堟湰浣?Release 姝ｆ枃閲岀殑
      // <!-- build:鈥?--> 姣旀湰鏈烘柊锛屼篃鎻愮ず鏇存柊锛岀敤鏉ュ彂鍚岀増鏈慨澶嶅寘锛?
      const payload = decideUpdate({
        current: app.getVersion(),
        currentBuild: BUILD_STAMP,
        release,
      });
      if (!payload.ok) return payload;

      updateCheckCache = { at: now, payload };
      return payload;
    } catch (error) {
      return {
        ok: false,
        error: '妫€鏌ユ洿鏂板け璐ワ細' + (error instanceof Error ? error.message : String(error)),
      };
    }
  });

  /*
   * 0.5.7锛氭祦寮忎笅杞藉畨瑁呭寘鍒?%TEMP%\photo-story-update銆?
   * 鍏ュ弬锛歿 url, fileName }
   * 杩斿洖锛歿 ok: true, filePath } 鎴?{ ok: false, error }
   * 涓嬭浇杩囩▼涓€氳繃 'update:progress' 浜嬩欢涓婃姤 { received, total }銆?
   */
  ipcMain.handle('update:download', async (_event, payload) => {
    const url = payload && typeof payload.url === 'string' ? payload.url : '';
    const rawName = payload && typeof payload.fileName === 'string' ? payload.fileName : '';

    if (!isAllowedDownloadUrl(url)) {
      return { ok: false, error: '涓嬭浇鍦板潃涓嶅湪鍏佽鑼冨洿鍐咃紙鍙厑璁稿畼鏂?Release 鍦板潃锛? };
    }

    const dir = path.join(app.getPath('temp'), 'photo-story-update');
    const filePath = path.join(dir, sanitizeDownloadName(rawName));

    try {
      await fs.promises.mkdir(dir, { recursive: true });
    } catch (error) {
      return {
        ok: false,
        error: '鍒涘缓涓嬭浇鐩綍澶辫触锛? + (error instanceof Error ? error.message : String(error)),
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
          // 蹇界暐
        }
        try {
          fs.unlink(filePath, () => undefined);
        } catch {
          // 蹇界暐
        }
        resolve({ ok: false, error: message });
      };

      const request = net.request({ method: 'GET', url, redirect: 'follow' });
      request.setHeader('User-Agent', 'photo-story');
      request.setHeader('Accept', 'application/octet-stream');

      // 杩涘害鏈€澶?5 娆?绉掞紝閬垮厤鍒风垎娓叉煋杩涚▼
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
            // 蹇界暐
          }
          try {
            request.abort();
          } catch {
            // 蹇界暐
          }
          fail('涓嬭浇澶辫触锛欻TTP ' + status);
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
          fail('涓嬭浇涓柇锛? + (error instanceof Error ? error.message : String(error)));
        });
      });

      request.on('error', (error) => {
        fail('涓嬭浇澶辫触锛? + (error instanceof Error ? error.message : String(error)));
      });

      file.on('error', (error) => {
        try {
          request.abort();
        } catch {
          // 蹇界暐
        }
        fail('鍐欏叆瀹夎鍖呭け璐ワ細' + (error instanceof Error ? error.message : String(error)));
      });

      request.end();
    });
  });

  /*
   * 0.5.7锛氬惎鍔?NSIS 瀹夎鍖咃紝鐒跺悗閫€鍑哄簲鐢ㄨ瀹夎绋嬪簭鎺ョ銆?
   * 鍏ュ弬锛歠ilePath锛坲pdate:download 杩斿洖鐨勮矾寰勶級
   * 杩斿洖锛歿 ok: true } 鎴?{ ok: false, error }
   */
  ipcMain.handle('update:install', async (_event, filePath) => {
    const target = typeof filePath === 'string' ? filePath.trim() : '';
    if (!target) return { ok: false, error: '缂哄皯瀹夎鍖呰矾寰? };
    if (!/\.exe$/i.test(target)) return { ok: false, error: '涓嶆槸鏈夋晥鐨勫畨瑁呯▼搴? };
    if (!fs.existsSync(target)) return { ok: false, error: '瀹夎鍖呬笉瀛樺湪锛岃閲嶆柊涓嬭浇' };

    try {
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
      // 缁欐覆鏌撹繘绋嬬暀鍑烘樉绀恒€屽畨瑁呯▼搴忓凡鍚姩銆嶇殑鏃堕棿
      setTimeout(() => app.quit(), 800);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: '鍚姩瀹夎绋嬪簭澶辫触锛? + (error instanceof Error ? error.message : String(error)),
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

    const isDev = process.env.PHOTO_STORY_DEV === '1';

    try {
      if (isDev) {
        // 寮€鍙戞ā寮忥細涓嶈嚜甯?Next 鏈嶅姟锛岀洿鎺ヨ繛 `npm run dev` 璧风殑閭ｄ釜绔彛
        // 锛堢敤 PHOTO_STORY_PORT 鎸囧畾锛岄粯璁?3939锛夈€?
        PORT = PREFERRED_PORT;
        APP_URL = 'http://' + HOST + ':' + PORT;
        createWindow();
        return;
      }
      PORT = (await findFreePort(PREFERRED_PORT, PORT_SCAN_RANGE)) || PREFERRED_PORT;
      APP_URL = 'http://' + HOST + ':' + PORT;
      startServer();
      await waitForServer(40000);
      createWindow();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox(
        '鍚姩澶辫触',
        detail +
          '\n\n宸插皾璇曠鍙?' +
          PORT +
          '銆傚鏋滃弽澶嶅嚭鐜帮紝璇锋鏌ヤ换鍔＄鐞嗗櫒閲屾槸鍚﹁繕鏈夋畫鐣欑殑銆岀収鐗囨晠浜嬨€嶈繘绋嬶紝' +
          '缁撴潫瀹冧箣鍚庡啀鎵撳紑銆?,
      );
      stopServer();
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    stopServer();
  });
}

process.on('uncaughtException', (error) => {
  console.error('[main] uncaught exception', error);
  stopServer();
});

process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandled rejection', reason);
});

