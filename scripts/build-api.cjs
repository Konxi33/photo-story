/**
 * scripts/build-api.cjs
 * 0.9.4：把 src/lib/api（框架无关的接口业务层）打成一个能被 Electron 主进程 require 的 CJS。
 *
 * 为什么需要这一步：
 * 以前这些逻辑住在 Next 的 route.ts 里，只有 Next 的服务端运行时能跑，
 * 所以安装包里得塞一个 node 服务器（56MB node_modules）来伺候它。
 * 现在主进程要直接调用它们，但主进程不会去跑 TypeScript、也不会解析 `@/` 别名 ——
 * 所以构建时先打成一个普通 CJS 文件，运行时 require 即可。
 *
 * 三个必须注意的点：
 *  1. `server-only` 在 Next 之外被 import 会直接 throw，这里用 alias 映射成空模块；
 *  2. 只 external 掉 electron / node: 内置模块，openai 与 zod 打进来（安装包里没有 node_modules）；
 *  3. 产物是 electron/api-bundle.cjs，会被 electron-builder 的 files（electron/**）带进 app.asar。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'electron', 'api-bundle.cjs');
const EMPTY_MODULE = path.join(ROOT, 'electron', '.empty-module.cjs');

function build() {
  let esbuild;
  try {
    // esbuild 是 next 的传递依赖，node_modules 里一定有；不额外声明成直接依赖，
    // 免得 package.json 多一条「其实只是构建期用一下」的依赖。
    esbuild = require('esbuild');
  } catch {
    console.error('[build-api] 找不到 esbuild（next 的依赖里应该有）。请先 npm install。');
    process.exit(1);
  }

  fs.writeFileSync(EMPTY_MODULE, 'module.exports = {};\n', 'utf8');

  const started = Date.now();
  const result = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', 'lib', 'api', 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: OUT,
    // jsx 不需要：这一层是纯数据逻辑，没有组件
    logLevel: 'warning',
    sourcemap: false,
    minify: true,
    legalComments: 'none',
    // Electron 33 带的是 Node 20，内置模块与 electron 都交给运行时
    external: ['electron'],
    alias: {
      'server-only': EMPTY_MODULE,
    },
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    banner: {
      js: '/* 由 scripts/build-api.cjs 生成，不要手改。源码在 src/lib/api/。 */',
    },
  });

  if (result.errors && result.errors.length > 0) {
    console.error('[build-api] 打包失败：');
    for (const error of result.errors) console.error('  - ' + (error.text || error));
    process.exit(1);
  }

  fs.rmSync(EMPTY_MODULE, { force: true });

  const size = fs.statSync(OUT).size;
  const text = fs.readFileSync(OUT, 'utf8');
  if (text.includes('\uFFFD')) {
    console.error('[build-api] 产物里出现替换字符，编码有问题');
    process.exit(1);
  }

  console.log(
    '[build-api] OK：electron/api-bundle.cjs ' +
      (size / 1024).toFixed(0) +
      ' KB，用时 ' +
      (Date.now() - started) +
      'ms',
  );
}

build();
