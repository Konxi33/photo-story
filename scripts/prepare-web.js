// scripts/prepare-web.js
// next build（静态导出）之后执行：核对 out/ 是不是一份完整的界面产物，并顺手瘦身。
//
// 0.9.4 之前这里做的是「把 .next/static 与 public 拷进 standalone」——因为应用还要
// spawn 一个 node 服务器。现在界面是纯静态的，由 Electron 的协议层直接读文件
// （electron/web-server.cjs），所以这一步只剩核对与清理。
//
// 会做的事：
//   1. 确认 out/index.html 存在（静态导出失败时这里会立刻报错，不用等到打包完）；
//   2. 删掉 *.map（发布包里没人用，几十 MB）；
//   3. 打印界面产物的体积，方便对比瘦身效果。

import { access, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'out');

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** 递归删掉所有 *.map，返回删掉的字节数与个数 */
async function stripMaps(dir, acc) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await stripMaps(full, acc);
      continue;
    }
    if (entry.name.endsWith('.map')) {
      const info = await stat(full).catch(() => null);
      await rm(full, { force: true });
      if (info) {
        acc.bytes += info.size;
        acc.count += 1;
      }
    }
  }
  return acc;
}

/** 目录总大小 */
async function totalSize(dir) {
  let sum = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sum += await totalSize(full);
    else {
      const info = await stat(full).catch(() => null);
      if (info) sum += info.size;
    }
  }
  return sum;
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

async function main() {
  if (!(await exists(path.join(outDir, 'index.html')))) {
    console.error(
      '找不到 out/index.html。请确认 next.config.ts 里是 output: "export"，并先执行 next build。',
    );
    process.exit(1);
  }

  const before = await totalSize(outDir);
  const stripped = await stripMaps(outDir, { bytes: 0, count: 0 });
  const after = await totalSize(outDir);

  console.log('界面产物 out/：' + mb(before) + ' → ' + mb(after));
  if (stripped.count > 0) {
    console.log('  删掉 source map ' + stripped.count + ' 个（' + mb(stripped.bytes) + '）');
  }

  // 页面清单：一眼看出哪些路由进了包，漏了谁
  const htmlFiles = [];
  async function collectHtml(dir, prefix) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '_next') continue;
        await collectHtml(full, prefix + entry.name + '/');
      } else if (entry.name.endsWith('.html')) {
        htmlFiles.push('/' + prefix + entry.name);
      }
    }
  }
  await collectHtml(outDir, '');
  htmlFiles.sort();
  console.log('  页面 ' + htmlFiles.length + ' 个：' + htmlFiles.join(' '));
}

main().catch((error) => {
  console.error('整理界面产物失败：', error);
  process.exit(1);
});
