// electron/web-server.cjs
// 0.9.4：把「内置 node 服务器 + 端口扫描」换成进程内的协议应答。
//
// 改造前：主进程 spawn 一个 node 去跑 resources/standalone/server.js，扫一个空闲端口，
// 等它起来（最多 40 秒），再用 loadURL 打开。装出来的包里 56MB 的 node_modules
// 就是为了这一个服务器。
//
// 改造后：next build 直接导出一堆静态文件（out/），主进程用 protocol.handle('http')
// 在**自己的进程里**应答。不起服务器、不占真实端口、不需要等待。
//
// 为什么坚持保留 http://127.0.0.1:3939 这个 origin：
// 用户所有项目、照片、文档都存在 IndexedDB 里，而 Chromium 是按 origin 分目录存的
// （%APPDATA%/photo-story/IndexedDB/http_127.0.0.1_<端口>）。换 origin 等于换一个空数据库，
// 用户打开软件会发现「我的照片全没了」。所以 URL 一个字节都不改，只是不再有人监听那个端口。
//
// 这一层做三件事：
//   1. /api/*        → 直接调用 src/lib/api 里打好的本地函数（api-bundle.cjs）
//   2. /projects/<id> → 动态路由回退到预渲染模板 /projects/__id__.html
//   3. 其它           → 从 resources/web 读静态文件，找不到给 404.html
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const { protocol, net } = require('electron');

/** 固定 origin —— IndexedDB 数据按它分目录，改一个字都是丢数据 */
const ORIGIN = 'http://127.0.0.1:3939';

// 路径解析、动态路由改写、MIME、缓存头都放在 web-paths.cjs 里。
// 它们不依赖 electron，所以能被 vitest 直接测（src/lib/__tests__/web-paths.test.ts）——
// 这一层判错就是白屏，必须钉住。
const { mimeOf, cacheControlFor, remapDynamic, resolveFile } = require('./web-paths.cjs');

/* ------------------------------- API 分发 ------------------------------- */

/**
 * 路由表：pathname → { method, run }
 * body 约定见 src/lib/api/README.md：解析失败传 undefined，handler 自己回 400。
 */
function apiRoutes(api) {
  return {
    '/api/settings': {
      GET: () => api.handleGetSettings(),
      PUT: (body) => api.handlePutSettings(body),
    },
    '/api/settings/test': {
      POST: () => api.handleTestSettings(),
    },
    '/api/system': {
      GET: () => api.handleSystemInfo(),
    },
    '/api/analyze': {
      POST: (body, signal) => api.handleAnalyze(body, signal),
    },
    '/api/export-audit': {
      POST: (body) => api.handleExportAudit(body),
    },
    '/api/layout-review': {
      POST: (body) => api.handleLayoutReview(body),
    },
  };
}

/** 读请求体并解析 JSON：解析失败给 undefined（等价于原来 request.json() 抛异常） */
async function readJson(request) {
  let text;
  try {
    text = await request.text();
  } catch {
    return { failed: true };
  }
  if (!text || !text.trim()) return { failed: true };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { failed: true };
  }
}

async function handleApi(request, pathname, routes) {
  // 去掉尾斜杠，/api/settings/ 与 /api/settings 等价
  const key = pathname.replace(/\/+$/, '') || '/';
  const route = routes[key];
  if (!route) {
    return new Response(JSON.stringify({ ok: false, error: '未知的接口：' + key }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  const method = (request.method || 'GET').toUpperCase();
  // HEAD 当作 GET 处理（浏览器偶尔用它探活）
  const runner = route[method] || (method === 'HEAD' ? route.GET : undefined);
  if (!runner) {
    return new Response(JSON.stringify({ ok: false, error: '不支持的请求方法：' + method }), {
      status: 405,
      headers: { 'Content-Type': 'application/json; charset=utf-8', Allow: Object.keys(route).join(', ') },
    });
  }

  let body;
  if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    const parsed = await readJson(request);
    body = parsed.failed ? undefined : parsed.value;
  }

  try {
    const result = await runner(body, request.signal);
    return new Response(result.body, {
      status: result.status,
      headers: { ...result.headers, 'Cache-Control': result.headers['Cache-Control'] || 'no-store' },
    });
  } catch (error) {
    // handler 内部理论上都自己兜住了；真漏出来也得给前端一个能读的结构，
    // 否则客户端只会看到 NETWORK 错误，用户完全不知道发生了什么。
    const message = error && error.message ? String(error.message) : '本地接口出错';
    process.stderr.write('[api] ' + key + ' 抛出未捕获错误：' + (error && error.stack ? error.stack : message) + '\n');
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'INTERNAL', message, retryable: false, attempts: 1, at: Date.now() },
      }),
      { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }
}

async function serveFile(file, pathname) {
  const url = pathToFileURL(file).toString();
  const res = await net.fetch(url);
  const headers = new Headers();
  headers.set('Content-Type', mimeOf(file));
  headers.set('Cache-Control', cacheControlFor(file, pathname));
  // 静态文件不需要 CORS，但加上无害，方便以后手机端/调试工具读取
  headers.set('Access-Control-Allow-Origin', ORIGIN);
  return new Response(res.body, { status: file.endsWith('404.html') ? 404 : 200, headers });
}

/* ------------------------------ 开发模式转发 ------------------------------ */

/**
 * 开发模式下 Next 的 dev server 仍然需要（热更新、按需编译），
 * 但它必须让出 3939 —— 那个 origin 归协议层，否则 IndexedDB 又会被分到另一个目录。
 * 所以 dev server 监听 3940，这里把非 /api 请求转发过去。
 */
function proxyToDev(request, devOrigin, pathname) {
  return new Promise((resolve) => {
    const target = new URL(devOrigin);
    const body = request.body;
    const options = {
      hostname: target.hostname,
      port: target.port || 80,
      path: pathname,
      method: request.method || 'GET',
      headers: Object.fromEntries(request.headers.entries()),
    };
    const req = http.request(options, (res) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
        else headers.set(key, String(value));
      }
      resolve(
        new Response(res, {
          status: res.statusCode || 200,
          headers,
        }),
      );
    });
    req.on('error', (error) => {
      resolve(
        new Response('开发服务器未就绪：' + error.message, {
          status: 502,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      );
    });
    if (body) {
      // 转发的请求体一般很小（API 都在本地处理），整体读进来最简单可靠
      (async () => {
        try {
          const buffer = Buffer.from(await new Response(body).arrayBuffer());
          req.end(buffer);
        } catch {
          req.end();
        }
      })();
    } else {
      req.end();
    }
  });
}

/* --------------------------------- 注册 --------------------------------- */

/**
 * 注册协议处理器。
 * @param {object} options
 * @param {string} options.webRoot      静态文件根目录（打包后是 resources/web，开发时是 out/）
 * @param {string} [options.apiBundle]  api-bundle.cjs 的绝对路径
 * @param {string} [options.devOrigin]  开发模式下的 Next dev server 地址（如 http://127.0.0.1:3940）
 * @returns {{ origin: string, dispose: () => void }}
 */
function registerWebProtocol(options) {
  const webRoot = options.webRoot;
  const devOrigin = options.devOrigin || null;

  let api = null;
  if (options.apiBundle) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      api = require(options.apiBundle);
    } catch (error) {
      process.stderr.write('[web] 本地接口包加载失败：' + (error && error.stack) + '\n');
    }
  }

  if (!fs.existsSync(webRoot)) {
    process.stderr.write('[web] 静态目录不存在：' + webRoot + '\n');
  }

  const routes = api ? apiRoutes(api) : {};

  protocol.handle('http', async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('bad request', { status: 400 });
    }

    // 只接管自己的 origin，其它 http 请求（外链、更新包下载）原样放行
    if (url.origin !== ORIGIN) {
      return net.fetch(request);
    }

    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      if (!api) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: { code: 'API_UNAVAILABLE', message: '本地接口包没有加载成功，请重新安装软件', retryable: false, attempts: 1, at: Date.now() },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
        );
      }
      return handleApi(request, pathname, routes);
    }

    if (devOrigin) {
      return proxyToDev(request, devOrigin, pathname + url.search);
    }

    const remapped = remapDynamic(pathname);
    let file = resolveFile(webRoot, remapped.pathname);
    // 回退模板本身没被打出来时（比如构建配置又改了），别把用户丢进 404
    if (!file && remapped.hit) file = resolveFile(webRoot, pathname);
    if (!file) {
      return new Response('找不到资源：' + pathname, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    return serveFile(file, pathname);
  });

  return {
    origin: ORIGIN,
    dispose() {
      protocol.unhandle('http');
    },
  };
}

module.exports = {
  ORIGIN,
  registerWebProtocol,
  // 导出给单测/调试用
  _internals: { resolveFile, remapDynamic, mimeOf, cacheControlFor, apiRoutes, readJson },
};
