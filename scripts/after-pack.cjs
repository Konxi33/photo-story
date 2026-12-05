// scripts/after-pack.cjs
// electron-builder 打包完应用目录、还没做安装包之前调用。
//
// 0.9.4 的瘦身都放这里，理由：这些文件是 electron-builder 自己解压出来的，
// 只有到这个阶段才存在；放在 extraResources 的 filter 里管不到。
//
// 做两件事：
//   1. locales/ 只留简体中文与英文（Electron 自带 55 个语言包，约 40MB，
//      我们只有中文界面，其它语言包一个字节都用不上）；
//   2. 删掉遗留的 *.map 与 standalone 目录（如果某次构建还留着，不要带进安装包）。
//
// 注意：只删「确定没用」的东西。所有删除前都先确认目标在 appOutDir 里面，
// 绝不接受一个算出来的路径直接递归删。

const fs = require('node:fs');
const path = require('node:path');

const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak', 'zh-TW.pak']);

function dirSize(dir) {
  let sum = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sum += dirSize(full);
    else {
      try {
        sum += fs.statSync(full).size;
      } catch {
        // 忽略
      }
    }
  }
  return sum;
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

/** 只允许删 appOutDir 里面的东西 */
function assertInside(appOutDir, target) {
  const rootReal = fs.realpathSync(appOutDir);
  const parentReal = fs.realpathSync(path.dirname(target));
  if (!parentReal.startsWith(rootReal)) {
    throw new Error('拒绝删除 appOutDir 之外的路径：' + target);
  }
}

exports.default = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  const resourcesDir = path.join(appOutDir, 'resources');

  // 1. 语言包
  const localesDir = path.join(appOutDir, 'locales');
  if (fs.existsSync(localesDir)) {
    const before = dirSize(localesDir);
    const removed = [];
    for (const name of fs.readdirSync(localesDir)) {
      if (!name.endsWith('.pak')) continue;
      if (KEEP_LOCALES.has(name)) continue;
      const full = path.join(localesDir, name);
      assertInside(appOutDir, full);
      fs.rmSync(full, { force: true });
      removed.push(name);
    }
    const after = dirSize(localesDir);
    console.log(
      '[afterPack] locales：' + mb(before) + ' → ' + mb(after) + '（删掉 ' + removed.length + ' 个语言包）',
    );
  }

  // 2. 不该出现的遗留物
  const legacy = [
    path.join(resourcesDir, 'standalone'),
    path.join(appOutDir, 'resources', 'app', 'node_modules'),
  ];
  for (const target of legacy) {
    if (!fs.existsSync(target)) continue;
    assertInside(appOutDir, target);
    const size = dirSize(target);
    fs.rmSync(target, { recursive: true, force: true });
    console.log('[afterPack] 删掉遗留目录 ' + path.basename(target) + '（' + mb(size) + '）');
  }

  // 3. source map（发布包里没有用）
  function stripMaps(dir, acc) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return acc;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stripMaps(full, acc);
        continue;
      }
      if (!entry.name.endsWith('.map')) continue;
      try {
        acc.bytes += fs.statSync(full).size;
        fs.rmSync(full, { force: true });
        acc.count += 1;
      } catch {
        // 忽略
      }
    }
    return acc;
  }
  const stripped = stripMaps(appOutDir, { bytes: 0, count: 0 });
  if (stripped.count > 0) {
    console.log('[afterPack] 删掉 source map ' + stripped.count + ' 个（' + mb(stripped.bytes) + '）');
  }

  // 4. 打印最终体积，方便和上一版对比
  console.log('[afterPack] 应用目录合计 ' + mb(dirSize(appOutDir)));
};
