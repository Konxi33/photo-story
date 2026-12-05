// electron/web-paths.cjs
// 协议层里「纯逻辑」的部分：URL 路径 → 磁盘文件、动态路由改写、MIME、缓存头。
//
// 单独拆出来的原因：这些函数不碰 electron，可以在 vitest 里直接测。
// 打包后它们是判断「一个地址该给哪个文件」的唯一依据，错了就是白屏，
// 所以每一条规则都要有测试钉住（见 src/lib/__tests__/web-paths.test.ts）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

/** 动态路由：路径前缀 → 预渲染模板里的哨兵 id */
const DYNAMIC_ROUTES = [{ prefix: '/projects/', sentinel: '__id__' }];

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/** 静态资源可以长缓存（Next 的产物文件名带内容哈希）；html 绝对不能缓存 */
function cacheControlFor(file, pathname) {
  if (pathname.startsWith('/_next/static/')) return 'public, max-age=31536000, immutable';
  if (file.endsWith('.html') || file.endsWith('.txt')) return 'no-store';
  return 'public, max-age=3600';
}

/**
 * 把 /projects/<真实id>（可带 .html/.txt 后缀）改写成模板页 /projects/__id__。
 *
 * 客户端路由跳转时会先取 `<路由>.txt`（RSC payload），所以后缀必须原样保留；
 * 早期版本没处理后缀，导致点进项目页时那一次预取 404（页面本身还能直开，
 * 但控制台一路红字，且前进/后退会退化成整页刷新）。
 */
function remapDynamic(pathname) {
  for (const route of DYNAMIC_ROUTES) {
    if (!pathname.startsWith(route.prefix)) continue;
    const rest = pathname.slice(route.prefix.length);
    if (!rest) continue;
    const slash = rest.indexOf('/');
    let seg = slash === -1 ? rest : rest.slice(0, slash);
    if (!seg) continue;
    let suffix = '';
    for (const ext of ['.html', '.txt']) {
      if (seg.endsWith(ext)) {
        suffix = ext;
        seg = seg.slice(0, -ext.length);
        break;
      }
    }
    if (!seg) continue;
    // 已经是模板页、或是带扩展名的静态资源，不改写
    if (seg === route.sentinel) return { pathname, hit: false };
    if (seg.includes('.')) return { pathname, hit: false };
    const tail = (slash === -1 ? '' : rest.slice(slash)) + suffix;
    return { pathname: route.prefix + route.sentinel + tail, hit: true };
  }
  return { pathname, hit: false };
}

function isInside(root, abs) {
  const rel = path.relative(root, abs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 把一个 URL 路径解析成磁盘文件。
 *
 * 产物形状是 next build 的静态导出（trailingSlash: false）：
 *   /            → index.html
 *   /home        → home.html
 *   /home.txt    → home.txt（RSC payload）
 *   /_next/...   → 原样
 */
function resolveFile(webRoot, rawPathname) {
  let p;
  try {
    p = decodeURIComponent(rawPathname);
  } catch {
    p = rawPathname;
  }
  p = p.split('?')[0].split('#')[0];
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/{2,}/g, '/');

  const candidates = [];
  if (p.endsWith('/')) {
    candidates.push(p + 'index.html', p + 'index.txt');
  } else {
    const ext = path.extname(p);
    if (ext) {
      candidates.push(p);
    } else {
      candidates.push(p + '.html', p + '.txt', p + '/index.html', p + '/index.txt');
    }
  }

  for (const candidate of candidates) {
    const abs = path.join(webRoot, candidate);
    if (!isInside(webRoot, abs)) continue;
    try {
      if (fs.statSync(abs).isFile()) return abs;
    } catch {
      /* 看下一个 */
    }
  }
  const notFound = path.join(webRoot, '404.html');
  try {
    if (fs.statSync(notFound).isFile()) return notFound;
  } catch {
    /* 没有 404 页 */
  }
  return null;
}

module.exports = {
  MIME,
  DYNAMIC_ROUTES,
  mimeOf,
  cacheControlFor,
  remapDynamic,
  isInside,
  resolveFile,
};
