// scripts/preview-web.js
// 只是预览：用 node 起一个静态服务器，把 next build 导出的 out/ 当普通网站打开。
//
// 用途：改了界面想在浏览器里快速看一眼、或者跑截图脚本。真正发布走的是
// Electron 的协议层（electron/web-server.cjs），两者读的是同一份 out/。
// 注意：预览模式下没有 /api/*（那是 Electron 主进程里的本地接口），
// AI 相关按钮会报「接口不可用」，这是预期的。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(process.cwd(), 'out');
const port = Number(process.env.PREVIEW_PORT) || 4000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('找不到 out/index.html —— 先跑 npm run build。');
  process.exit(1);
}

function resolveFile(urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    p = urlPath;
  }
  p = p.split('?')[0].split('#')[0].replace(/\/{2,}/g, '/');
  const abs = path.join(root, p);
  if (!abs.startsWith(root)) return null;

  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    for (const name of ['index.html', 'index.txt']) {
      const f = path.join(abs, name);
      if (fs.existsSync(f)) return f;
    }
  }
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
  for (const suffix of ['.html', '.txt', '/index.html', '/index.txt']) {
    const f = abs + suffix;
    if (fs.existsSync(f)) return f;
  }
  return null;
}

http
  .createServer((req, res) => {
    const file = resolveFile(req.url || '/');
    if (!file) {
      const notFound = path.join(root, '404.html');
      if (fs.existsSync(notFound)) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(notFound));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || ext === '.txt' ? 'no-store' : 'public, max-age=60',
    });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, '127.0.0.1', () => {
    console.log('预览：http://127.0.0.1:' + port + '（out/ 静态预览，没有本地接口）');
  });
