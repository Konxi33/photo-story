// src/lib/__tests__/web-paths.test.ts
// 协议层的路径规则：这一层错了就是白屏或 404，所以每条规则都要钉住。
//
// 被测对象是 electron/web-paths.cjs（纯 CJS，不依赖 electron）。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const paths = require('../../../electron/web-paths.cjs') as {
  mimeOf: (f: string) => string;
  cacheControlFor: (f: string, p: string) => string;
  remapDynamic: (p: string) => { pathname: string; hit: boolean };
  resolveFile: (root: string, p: string) => string | null;
  isInside: (root: string, abs: string) => boolean;
};

describe('mimeOf', () => {
  it('常见类型都认得', () => {
    expect(paths.mimeOf('a.html')).toBe('text/html; charset=utf-8');
    expect(paths.mimeOf('a.txt')).toBe('text/plain; charset=utf-8');
    expect(paths.mimeOf('a.js')).toBe('text/javascript; charset=utf-8');
    expect(paths.mimeOf('a.css')).toBe('text/css; charset=utf-8');
    expect(paths.mimeOf('a.woff2')).toBe('font/woff2');
  });
  it('未知扩展名不崩', () => {
    expect(paths.mimeOf('a.zzz')).toBe('application/octet-stream');
    expect(paths.mimeOf('noext')).toBe('application/octet-stream');
  });
});

describe('cacheControlFor', () => {
  it('带哈希的静态资源长缓存', () => {
    expect(paths.cacheControlFor('/x/_next/static/chunks/a.js', '/_next/static/chunks/a.js')).toBe(
      'public, max-age=31536000, immutable',
    );
  });
  it('页面与 RSC payload 不缓存', () => {
    expect(paths.cacheControlFor('/x/home.html', '/home')).toBe('no-store');
    expect(paths.cacheControlFor('/x/home.txt', '/home')).toBe('no-store');
  });
  it('其它资源一小时', () => {
    expect(paths.cacheControlFor('/x/favicon.svg', '/favicon.svg')).toBe('public, max-age=3600');
  });
});

describe('remapDynamic', () => {
  it('真实项目 id 回退到模板', () => {
    const r = paths.remapDynamic('/projects/ef2d7e60-9257-443b-aa19-345e4183cd4b');
    expect(r.hit).toBe(true);
    expect(r.pathname).toBe('/projects/__id__');
  });

  it('RSC payload 也要带上 .txt 后缀回退（否则点进项目页会预取 404）', () => {
    const r = paths.remapDynamic('/projects/ef2d7e60-9257-443b-aa19-345e4183cd4b.txt');
    expect(r.hit).toBe(true);
    expect(r.pathname).toBe('/projects/__id__.txt');
  });

  it('带 .html 后缀同理', () => {
    const r = paths.remapDynamic('/projects/abc.html');
    expect(r.pathname).toBe('/projects/__id__.html');
  });

  it('模板页本身不改写', () => {
    expect(paths.remapDynamic('/projects/__id__')).toEqual({ pathname: '/projects/__id__', hit: false });
    expect(paths.remapDynamic('/projects/__id__.txt')).toEqual({
      pathname: '/projects/__id__.txt',
      hit: false,
    });
  });

  it('项目列表页（没有子段）不改写', () => {
    expect(paths.remapDynamic('/projects').hit).toBe(false);
    expect(paths.remapDynamic('/projects/').hit).toBe(false);
  });

  it('不相关路由不动', () => {
    expect(paths.remapDynamic('/gallery').hit).toBe(false);
    expect(paths.remapDynamic('/home.txt').hit).toBe(false);
  });
});

describe('resolveFile', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-web-'));
    fs.writeFileSync(path.join(root, 'index.html'), 'home');
    fs.writeFileSync(path.join(root, 'home.html'), 'home page');
    fs.writeFileSync(path.join(root, 'home.txt'), 'rsc');
    fs.writeFileSync(path.join(root, '404.html'), 'nope');
    fs.mkdirSync(path.join(root, 'projects'));
    fs.writeFileSync(path.join(root, 'projects', '__id__.html'), 'project');
    fs.mkdirSync(path.join(root, '_next'));
  });
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('/ 给 index.html', () => {
    expect(paths.resolveFile(root, '/')).toBe(path.join(root, 'index.html'));
  });
  it('/home 给 home.html', () => {
    expect(paths.resolveFile(root, '/home')).toBe(path.join(root, 'home.html'));
  });
  it('/home.txt 给 RSC payload', () => {
    expect(paths.resolveFile(root, '/home.txt')).toBe(path.join(root, 'home.txt'));
  });
  it('模板页能读到', () => {
    expect(paths.resolveFile(root, '/projects/__id__.html')).toBe(path.join(root, 'projects', '__id__.html'));
  });
  it('找不到时退回 404.html', () => {
    expect(paths.resolveFile(root, '/nope')).toBe(path.join(root, '404.html'));
  });
  it('目录穿越被挡住', () => {
    const escaped = paths.resolveFile(root, '/../../etc/passwd');
    expect(escaped === null || escaped.startsWith(root)).toBe(true);
  });
  it('URL 编码的中文目录不受影响', () => {
    expect(paths.resolveFile(root, '/%68ome')).toBe(path.join(root, 'home.html'));
  });
});
