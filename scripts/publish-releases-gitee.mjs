#!/usr/bin/env node
/**
 * 把 docs/更新日志_<版本>.md 发布成 Gitee Releases（GitHub 的国内镜像）。
 *
 * 用法（PowerShell）：
 *   $env:GITEE_TOKEN = "私人令牌"          # 需要 projects 权限
 *   $env:GITEE_REPO  = "konxi33/photo-story"
 *   node scripts/publish-releases-gitee.mjs            # 先看会发什么（dry run）
 *   node scripts/publish-releases-gitee.mjs --apply     # 真正创建
 *   node scripts/publish-releases-gitee.mjs --apply --only 0.9.0
 *   node scripts/publish-releases-gitee.mjs --apply --asset-dir 安装包
 *
 * 约定：
 * - 标签名 v<版本>；Release 说明 = docs/更新日志_<版本>.md 全文
 * - 附件：<asset-dir>/<版本>/照片故事-<版本>-安装版.exe（存在才挂）
 * - 已存在的 Release 不重复创建；加 --update-body 会用更新日志覆盖说明
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const APPLY = process.argv.includes('--apply');
const UPDATE_BODY = process.argv.includes('--update-body');
const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const ONLY = argOf('--only');
const ASSET_DIR = argOf('--asset-dir');

const TOKEN = process.env.GITEE_TOKEN || process.env.GITEE_ACCESS_TOKEN;
const REPO = process.env.GITEE_REPO || 'konxi33/photo-story';
if (APPLY && !TOKEN) {
  console.error('缺少 GITEE_TOKEN（Gitee 私人令牌，需要 projects 权限）');
  process.exit(1);
}

const compare = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

const NOTES_DIR = 'docs';
const notes = readdirSync(NOTES_DIR)
  .map((name) => /^更新日志_(\d+\.\d+\.\d+(?:\.\d+)?)\.md$/.exec(name))
  .filter(Boolean)
  .map((m) => ({ version: m[1], file: `${NOTES_DIR}/${m[0]}` }))
  .sort((a, b) => compare(a.version, b.version))
  .filter((n) => !ONLY || n.version === ONLY);

if (notes.length === 0) {
  console.error(ONLY ? `docs/更新日志_${ONLY}.md 不存在` : 'docs/ 下没有 更新日志_<版本>.md');
  process.exit(1);
}

const API = 'https://gitee.com/api/v5';

async function api(path, init = {}) {
  const sep = path.includes('?') ? '&' : '?';
  const url = `${API}${path}${sep}access_token=${encodeURIComponent(TOKEN || '')}`;
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) throw new Error(`${res.status} ${path} → ${text.slice(0, 300)}`);
  return json;
}

/** Gitee 附件上传走 multipart，用内置 FormData + Blob（Node 20+） */
async function uploadAsset(releaseId, filePath, fileName) {
  const form = new FormData();
  form.append('access_token', TOKEN);
  form.append('file', new Blob([readFileSync(filePath)]), fileName);
  const res = await fetch(`${API}/repos/${REPO}/releases/${releaseId}/attach_files`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) throw new Error(`上传附件失败 ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const existing = new Map();
if (APPLY) {
  try {
    const list = await api(`/repos/${REPO}/releases`);
    for (const r of list || []) existing.set(r.tag_name, r);
  } catch (error) {
    console.error(`读取现有 Release 失败：${error.message}`);
  }
}

for (const { version, file } of notes) {
  const body = readFileSync(file, 'utf8');
  const tag = `v${version}`;
  const title = `照片故事 ${version}`;

  let asset = null;
  if (ASSET_DIR) {
    const candidate = join(ASSET_DIR, version, `照片故事-${version}-安装版.exe`);
    if (existsSync(candidate)) asset = candidate;
  }

  const had = existing.get(tag);
  console.log(
    `\n== ${tag} — ${title}${asset ? `  (+${(statSync(asset).size / 1048576).toFixed(1)} MB 附件)` : ''}${
      had ? '  [已存在]' : ''
    }`,
  );
  if (!APPLY) continue;

  try {
    let release = had;
    if (!release) {
      release = await api(`/repos/${REPO}/releases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag_name: tag,
          name: title,
          body,
          target_commitish: 'main',
          prerelease: false,
        }),
      });
      console.log(`   已创建 https://gitee.com/${REPO}/releases/tag/${tag}`);
    } else if (UPDATE_BODY) {
      release = await api(`/repos/${REPO}/releases/${release.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag_name: tag, name: title, body }),
      });
      console.log('   说明已更新');
    }

    if (asset) {
      const files = (await api(`/repos/${REPO}/releases/${release.id}/attach_files`)) || [];
      const fileName = `照片故事-${version}-安装版.exe`;
      if (files.some((f) => f.name === fileName)) {
        console.log('   附件已存在，跳过');
      } else {
        await uploadAsset(release.id, asset, fileName);
        console.log('   附件已上传');
      }
    }
  } catch (error) {
    console.error(`   失败：${error.message}`);
    process.exitCode = 1;
  }
}

if (!APPLY) console.log('\n（dry run，加 --apply 才会真的创建）');
