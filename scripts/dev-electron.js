// scripts/dev-electron.js
// 开发调试用：先起 next dev（热更新用），等它通了再开 Electron。
// 不引入 concurrently / wait-on，避免多两个依赖。
//
// 0.9.4：应用的 origin 固定是 http://127.0.0.1:3939，由 Electron 的协议层应答；
// dev server 挪到 3940，协议层把非接口请求转发过去。这样开发时地址、IndexedDB、
// 本地存储全都是同一套，改动在真窗口里就是最终效果，不会出现「dev 能用、打包就坏」。

import { spawn } from 'node:child_process';
import path from 'node:path';

const root = process.cwd();
const children = [];

const DEV_PORT = Number(process.env.PHOTO_STORY_DEV_PORT) || 3940;
const DEV_ORIGIN = `http://127.0.0.1:${DEV_PORT}`;

function run(command, args, options) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  children.push(child);
  return child;
}

function cleanup() {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('exit', cleanup);

async function waitForDevServer(timeoutMs) {
  const limit = timeoutMs || 90000;
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(DEV_ORIGIN + '/', {
        signal: AbortSignal.timeout(2000),
      });
      if (res.status < 500) return true;
    } catch {
      // 继续等
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function main() {
  run(process.platform === 'win32' ? 'npx.cmd' : 'npx', [
    'next',
    'dev',
    '-H',
    '127.0.0.1',
    '-p',
    String(DEV_PORT),
  ]);

  const ready = await waitForDevServer(90000);
  if (!ready) {
    console.error('开发服务器启动超时（端口 ' + DEV_PORT + '）');
    cleanup();
    process.exit(1);
  }

  const electronBin = path.join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  );

  const electron = run(electronBin, ['electron/main.cjs'], {
    env: {
      ...process.env,
      PHOTO_STORY_DEV: '1',
      PHOTO_STORY_DEV_ORIGIN: DEV_ORIGIN,
    },
  });

  electron.on('exit', () => {
    cleanup();
    process.exit(0);
  });
}

void main();
