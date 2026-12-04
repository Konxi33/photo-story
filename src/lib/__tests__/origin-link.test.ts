// src/lib/__tests__/origin-link.test.ts
// 0.9.0b：端口变了也不丢项目的关键保证 —— 默认端口的本地库要能接到新端口上，
// 而且目标目录里原有的东西只能改名留底，绝不能被直接删掉。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { originDirNames, linkOriginData } = require('../../../electron/origin-link.cjs') as {
  originDirNames: (port: number) => string[];
  linkOriginData: (options: {
    userData?: string;
    fromPort?: number;
    toPort?: number;
    log?: (msg: string) => void;
  }) => { ok: boolean; linked: string[]; copied: string[]; skipped: string[] };
};

let tmpDir = '';
function makeUserData(): string {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-origin-'));
  return tmpDir;
}

afterEach(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = '';
});

describe('linkOriginData', () => {
  it('没有数据时不乱建目录，也不算成功', () => {
    const userData = makeUserData();
    const result = linkOriginData({ userData, fromPort: 3939, toPort: 3940 });
    expect(result.ok).toBe(false);
    expect(result.linked.length + result.copied.length).toBe(0);
  });

  it('把源库接到目标端口，两个端口看到同一份数据', () => {
    const userData = makeUserData();
    const root = path.join(userData, 'IndexedDB');
    const [level, blob] = originDirNames(3939);
    fs.mkdirSync(path.join(root, level), { recursive: true });
    fs.mkdirSync(path.join(root, blob), { recursive: true });
    fs.writeFileSync(path.join(root, level, 'CURRENT'), 'MANIFEST-000005\n');
    fs.writeFileSync(path.join(root, blob, 'big'), 'blob-bytes');

    const result = linkOriginData({ userData, fromPort: 3939, toPort: 3940 });
    expect(result.ok).toBe(true);

    const [level2, blob2] = originDirNames(3940);
    expect(fs.readFileSync(path.join(root, level2, 'CURRENT'), 'utf8')).toBe('MANIFEST-000005\n');
    expect(fs.readFileSync(path.join(root, blob2, 'big'), 'utf8')).toBe('blob-bytes');
    // 源库必须还在（junction 不能被当成普通目录删掉）
    expect(fs.readFileSync(path.join(root, level, 'CURRENT'), 'utf8')).toBe('MANIFEST-000005\n');
  });

  it('目标端口已有旧库时改名留底，不直接删', () => {
    const userData = makeUserData();
    const root = path.join(userData, 'IndexedDB');
    const [level] = originDirNames(3939);
    const [level2] = originDirNames(3940);
    fs.mkdirSync(path.join(root, level), { recursive: true });
    fs.mkdirSync(path.join(root, level2), { recursive: true });
    fs.writeFileSync(path.join(root, level, 'CURRENT'), 'NEW');
    fs.writeFileSync(path.join(root, level2, 'CURRENT'), 'OLD');

    linkOriginData({ userData, fromPort: 3939, toPort: 3940 });

    expect(fs.readFileSync(path.join(root, level2, 'CURRENT'), 'utf8')).toBe('NEW');
    const backups = fs.readdirSync(root).filter((name) => name.includes('.bak-'));
    expect(backups.length).toBe(1);
    expect(fs.readFileSync(path.join(root, backups[0], 'CURRENT'), 'utf8')).toBe('OLD');
  });

  it('同端口/坏参数直接放弃，不抛异常', () => {
    expect(linkOriginData({ userData: 'C:/nope', fromPort: 3939, toPort: 3939 }).ok).toBe(false);
    expect(linkOriginData({}).ok).toBe(false);
  });
});
