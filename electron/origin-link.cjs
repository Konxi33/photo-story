// electron/origin-link.cjs
//
// 0.9.0b：把「默认端口」的本地库接到「实际端口」上。
//
// 背景：项目的照片、文案都存在 Chromium 的 IndexedDB 里，而 IndexedDB 是按
// origin 分目录存的：%APPDATA%\photo-story\IndexedDB\http_127.0.0.1_<端口>。
// 端口一旦变化（3939 被别的程序占着 → 换 3940），浏览器就换了一套空目录，
// 用户打开后看到一个空库，以为项目全丢了。
//
// 这里在窗口创建（会话开始读写 IDB）之前，把默认端口的目录用 junction
// 接到实际端口上：零拷贝，两个端口读写的是同一份数据。junction 建不了
// （极少数文件系统）才退化成复制。目标目录里如果已经有东西，先改名留底，
// 绝不直接删——宁可多占几十 MB，也不能有丢数据的可能。

'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** 一个 origin 在 IndexedDB 下对应的两个目录名（leveldb 主库 + blob 大对象） */
function originDirNames(port) {
  return ['http_127.0.0.1_' + port + '.indexeddb.leveldb', 'http_127.0.0.1_' + port + '.indexeddb.blob'];
}

/**
 * 清掉目标位置：junction/symlink 只删链接本身（里面的数据属于别的 origin，
 * 绝不能跟着删），真目录改名留底。
 * @returns {boolean} 目标位置现在是否空出来了
 */
function clearTarget(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return true; // 本来就不存在
  }
  try {
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(target);
    } else {
      fs.renameSync(target, target + '.bak-' + Date.now());
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 把 fromPort 的库接到 toPort 上。必须在新窗口/新会话开始之前调用。
 * @param {{ userData: string, fromPort: number, toPort: number, log?: (msg: string) => void }} options
 * @returns {{ ok: boolean, linked: string[], copied: string[], skipped: string[] }}
 */
function linkOriginData(options) {
  const { userData, fromPort, toPort } = options || {};
  const log = (options && options.log) || (() => undefined);
  const result = { ok: false, linked: [], copied: [], skipped: [] };

  if (!userData || !fromPort || !toPort || fromPort === toPort) return result;

  const root = path.join(userData, 'IndexedDB');
  const fromNames = originDirNames(fromPort);
  const toNames = originDirNames(toPort);

  for (let i = 0; i < fromNames.length; i += 1) {
    const from = path.join(root, fromNames[i]);
    const to = path.join(root, toNames[i]);
    if (!fs.existsSync(from)) continue;

    try {
      fs.mkdirSync(root, { recursive: true });
    } catch {
      /* 目录已存在 */
    }
    if (!clearTarget(to)) {
      log('目标目录被占用，跳过：' + to);
      result.skipped.push(toNames[i]);
      continue;
    }

    try {
      fs.symlinkSync(from, to, 'junction');
      result.linked.push(toNames[i]);
      continue;
    } catch (error) {
      log('junction 失败，改用复制：' + (error instanceof Error ? error.message : String(error)));
    }

    try {
      fs.cpSync(from, to, { recursive: true });
      result.copied.push(toNames[i]);
    } catch (error) {
      log('复制也失败：' + (error instanceof Error ? error.message : String(error)));
      result.skipped.push(toNames[i]);
    }
  }

  result.ok = result.linked.length + result.copied.length > 0;
  return result;
}

module.exports = { originDirNames, linkOriginData };
