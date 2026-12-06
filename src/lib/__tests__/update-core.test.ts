// @vitest-environment node
// 更新判定逻辑的单测。electron/update-core.cjs 是纯 CJS、不依赖 Electron，
// 所以能直接在 node 环境里 require 进来（主进程里也用同一份，不再各写一套）。
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

interface DecideResult {
  ok: boolean;
  current: string;
  latest: string;
  currentBuild: string | null;
  latestBuild: string | null;
  repack: boolean;
  hasUpdate: boolean;
  assetName: string | null;
  assetUrl: string | null;
}

interface UpdateCore {
  compareVersion: (a: string, b: string) => number;
  compareBuild: (a: string | null, b: string | null) => number;
  readBuildStamp: (body: string) => string | null;
  pickSetupAsset: (assets: unknown) => { name: string; url: string | null; size: number | null } | null;
  normalizeRelease: (release: unknown, source?: string) => Record<string, unknown>;
  pickLatestRelease: (releases: unknown[]) => Record<string, unknown> | null;
  decideUpdate: (input: { current: string; currentBuild?: string | null; release: unknown }) => DecideResult;
}

const nodeRequire = createRequire(import.meta.url);
const core = nodeRequire('../../../electron/update-core.cjs') as UpdateCore;

const release = (tag: string, body = '', assets: unknown[] = []) => ({
  tag_name: tag,
  body,
  assets,
  published_at: '2026-11-28T00:00:00Z',
});

const setupAsset = { name: 'PhotoStory-0.8.2-setup.exe', browser_download_url: 'https://x/y.exe', size: 86 };

describe('compareVersion', () => {
  it('识别四段热修版本以及打包用的数字后缀', () => {
    expect(core.compareVersion('0.9.4.1', '0.9.4')).toBe(1);
    expect(core.compareVersion('0.9.4-1', '0.9.4.1')).toBe(0);
    expect(core.compareVersion('0.9.4.2', '0.9.4.1')).toBe(1);
    expect(core.compareVersion('0.9.5', '0.9.4.1')).toBe(1);
  });
  it('比主次修订号', () => {
    expect(core.compareVersion('0.8.2', '0.8.1')).toBe(1);
    expect(core.compareVersion('v0.8.1', '0.8.1')).toBe(0);
    expect(core.compareVersion('0.9.0', '0.10.0')).toBe(-1);
  });

  it('解析不出来的当相等，不误报有新版', () => {
    expect(core.compareVersion('abc', '0.8.1')).toBe(0);
  });
});

describe('build 标记', () => {
  it('能从 Release 正文里读出来（大小写不敏感，读成小写）', () => {
    expect(core.readBuildStamp('说明\n<!-- build:20261128A -->\n')).toBe('20261128a');
    expect(core.readBuildStamp('没有标记')).toBeNull();
  });

  it('日期加当日序号，按字符串比大小就够', () => {
    expect(core.compareBuild('20261128b', '20261128a')).toBe(1);
    expect(core.compareBuild('20261128a', '20261128a')).toBe(0);
    // 缺一侧当作不知道，不据此提示更新
    expect(core.compareBuild(null, '20261128a')).toBe(0);
  });
});

describe('pickSetupAsset', () => {
  it('认 GitHub 的 -setup.exe', () => {
    expect(core.pickSetupAsset([setupAsset])?.name).toBe('PhotoStory-0.8.2-setup.exe');
    expect(core.pickSetupAsset([{ name: 'PhotoStory-0.8.2.zip' }])).toBeNull();
    expect(core.pickSetupAsset(null)).toBeNull();
  });

  it('也认 Gitee 的「照片故事-x.y.z-安装版.exe」', () => {
    const giteeAsset = {
      name: '照片故事-0.9.2-安装版.exe',
      browser_download_url: 'https://gitee.com/a/b.exe',
    };
    const picked = core.pickSetupAsset([giteeAsset]);
    expect(picked?.name).toBe('照片故事-0.9.2-安装版.exe');
    expect(picked?.url).toBe('https://gitee.com/a/b.exe');
    expect(picked?.size).toBeNull();
  });

  it('跳过卸载器', () => {
    expect(
      core.pickSetupAsset([
        { name: '照片故事-0.9.2-卸载版.exe' },
        { name: 'PhotoStory-0.9.2-setup.exe', browser_download_url: 'https://x/y.exe' },
      ])?.name,
    ).toBe('PhotoStory-0.9.2-setup.exe');
  });
});

describe('两个源合流', () => {
  const giteeRelease = (tag: string, body = '') => ({
    tag_name: tag,
    body,
    assets: [{ name: `照片故事-${tag.replace(/^v/, '')}-安装版.exe`, browser_download_url: 'https://g/x.exe' }],
    created_at: '2026-12-04T21:36:21+08:00',
    prerelease: false,
  });

  it('Gitee 的 created_at 补成 published_at，并记住来源', () => {
    const normalized = core.normalizeRelease(giteeRelease('v0.9.2'), 'gitee');
    expect(normalized.published_at).toBe('2026-12-04T21:36:21+08:00');
    expect(normalized.source).toBe('gitee');
    expect(normalized.draft).toBe(false);
  });

  it('两个源都有时取版本最大的那份', () => {
    const picked = core.pickLatestRelease([
      core.normalizeRelease(release('v0.9.1', '', [setupAsset]), 'github'),
      core.normalizeRelease(giteeRelease('v0.9.2'), 'gitee'),
    ]);
    expect(picked?.tag_name).toBe('v0.9.2');
    expect(picked?.source).toBe('gitee');
  });

  it('同版本优先带安装包的、再优先 Gitee', () => {
    const withAsset = core.normalizeRelease(release('v0.9.2', '', [setupAsset]), 'github');
    const withoutAsset = core.normalizeRelease(release('v0.9.2'), 'gitee');
    expect(core.pickLatestRelease([withAsset, withoutAsset])?.source).toBe('github');

    const giteeWithAsset = core.normalizeRelease(giteeRelease('v0.9.2'), 'gitee');
    expect(core.pickLatestRelease([withAsset, giteeWithAsset])?.source).toBe('gitee');
  });

  it('跳过 draft / prerelease，全都不是就返回 null', () => {
    const draft = { ...giteeRelease('v1.0.0'), draft: true };
    const pre = { ...giteeRelease('v1.0.0'), prerelease: true };
    expect(core.pickLatestRelease([core.normalizeRelease(draft, 'gitee')])).toBeNull();
    expect(core.pickLatestRelease([core.normalizeRelease(pre, 'gitee')])).toBeNull();
  });
});

describe('decideUpdate', () => {
  it('版本更高：有更新，不是重打包', () => {
    const result = core.decideUpdate({
      current: '0.8.2',
      currentBuild: '20261128a',
      release: release('v0.8.3', '<!-- build:20261201a -->', [setupAsset]),
    });
    expect(result.hasUpdate).toBe(true);
    expect(result.repack).toBe(false);
    expect(result.latest).toBe('0.8.3');
    expect(result.assetUrl).toBe('https://x/y.exe');
  });

  it('版本相同、云上标记更新：算重打的修复包，也要提示', () => {
    const result = core.decideUpdate({
      current: '0.8.2',
      currentBuild: '20261128a',
      release: release('v0.8.2', '<!-- build:20261129b -->', [setupAsset]),
    });
    expect(result.hasUpdate).toBe(true);
    expect(result.repack).toBe(true);
    expect(result.latestBuild).toBe('20261129b');
  });

  it('版本相同、标记一样：已是最新', () => {
    const result = core.decideUpdate({
      current: '0.8.2',
      currentBuild: '20261128a',
      release: release('v0.8.2', '<!-- build:20261128a -->', [setupAsset]),
    });
    expect(result.hasUpdate).toBe(false);
    expect(result.repack).toBe(false);
  });

  it('本机版本更低就提示（老安装包里没有 build 逻辑，靠版本号救）', () => {
    const result = core.decideUpdate({
      current: '0.8.1',
      currentBuild: null,
      release: release('v0.8.2', '', [setupAsset]),
    });
    expect(result.hasUpdate).toBe(true);
  });

  it('没有 tag_name 就是失败结果，不会崩', () => {
    const result = core.decideUpdate({ current: '0.8.2', release: { tag_name: '' } });
    expect(result.ok).toBe(false);
  });
});
