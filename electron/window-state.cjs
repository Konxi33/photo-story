// electron/window-state.cjs
// 窗口尺寸 / 位置 / 最大化状态的持久化与校正。
//
// 单独成一个模块（只依赖 node:fs / node:path）是为了能在 vitest 里直接测：
// 「上次关窗时最大化，下次启动仍是最大化」「上次的位置落在已拔掉的副屏上时，
// 要收回主屏」这类事，只有把纯逻辑拿出来才验得了。

'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** 窗口状态文件名 */
const WINDOW_STATE_FILE = 'window-state.json';

function windowStateFile(userDataDir) {
  return path.join(String(userDataDir), WINDOW_STATE_FILE);
}

/**
 * 校验从 json 读出来的对象；缺字段、NaN、尺寸过小一律返回 null。
 * @returns {{x:number,y:number,width:number,height:number,maximized:boolean}|null}
 */
function normalizeWindowState(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { x, y, width, height } = parsed;
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return null;
  if (width < 320 || height < 240) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    maximized: parsed.maximized === true,
  };
}

/** 读状态文件；不存在 / 坏文件 / 字段无效都当没有（下次按默认尺寸开） */
function readWindowState(file) {
  try {
    return normalizeWindowState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

/** 写状态文件；写不进去不影响关窗流程 */
function writeWindowState(file, state) {
  try {
    const normalized = normalizeWindowState(state);
    if (!normalized) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(normalized), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 把窗口矩形收回某个工作区：
 * 放得下就原样返回（用户手动调的尺寸不被改），放不下就等比收进工作区并居中。
 */
function fitBoundsToWorkArea(bounds, workArea) {
  const b = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height)),
  };
  const wa = workArea;
  const inside =
    b.x >= wa.x - 2 &&
    b.y >= wa.y - 2 &&
    b.x + b.width <= wa.x + wa.width + 2 &&
    b.y + b.height <= wa.y + wa.height + 2;
  if (inside) return b;

  const width = Math.min(b.width, wa.width);
  const height = Math.min(b.height, wa.height);
  return {
    x: Math.floor(wa.x + (wa.width - width) / 2),
    y: Math.floor(wa.y + (wa.height - height) / 2),
    width,
    height,
  };
}

module.exports = {
  WINDOW_STATE_FILE,
  windowStateFile,
  normalizeWindowState,
  readWindowState,
  writeWindowState,
  fitBoundsToWorkArea,
};
