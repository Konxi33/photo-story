import { describe, expect, it } from 'vitest';

import {
  entryChannel,
  groupChangelogItems,
  isExplicitDetail,
  isExplicitHighlight,
  isMajorVersion,
  matchesQuery,
  parseVersionLabel,
  queryTerms,
  scoreChangelogItem,
  splitByChannel,
  splitByQuery,
  stripItemMarker,
  versionTierText,
} from '../changelog-view';

const makeEntry = (items: string[]) => ({
  version: '0.8.8',
  date: '2026-12-01',
  title: '测试版本',
  items,
});

describe('stripItemMarker', () => {
  it('剥掉【要点】前缀与多余空白', () => {
    expect(stripItemMarker('【要点】 胶片预览重写')).toBe('胶片预览重写');
    expect(stripItemMarker('[要点]预览重写')).toBe('预览重写');
    expect(stripItemMarker('【细节】顺手修了一个空指针')).toBe('顺手修了一个空指针');
  });

  it('去掉 ** 加粗标记但保留文字', () => {
    expect(stripItemMarker('**胶片预览**重写')).toBe('胶片预览重写');
  });

  it('没有标记时原样返回（保留内容本身，不改写）', () => {
    expect(stripItemMarker('修复导出对话框在 1280 宽下溢出')).toBe('修复导出对话框在 1280 宽下溢出');
  });
});

describe('isExplicitHighlight / isExplicitDetail', () => {
  it('识别显式前缀', () => {
    expect(isExplicitHighlight('【要点】x')).toBe(true);
    expect(isExplicitHighlight('  【重点】x')).toBe(true);
    expect(isExplicitHighlight('修复 x')).toBe(false);
    expect(isExplicitDetail('【细节】x')).toBe(true);
    expect(isExplicitDetail('【其他】x')).toBe(true);
    expect(isExplicitDetail('x')).toBe(false);
  });

  it('含 ** 的条目算显式要点', () => {
    expect(isExplicitHighlight('**胶片预览**重写')).toBe(true);
  });
});

describe('groupChangelogItems：显式标注优先', () => {
  it('显式标注的条目进 highlights，且前缀被剥掉', () => {
    const group = groupChangelogItems(
      makeEntry([
        '修复缩略图偶尔灰掉',
        '【要点】胶片预览整页重写，改用真实颗粒模拟',
        '【要点】导出对话框重排，小屏不再横向溢出',
        '顺手清理了两个测试用例',
        '【细节】补了一条 README 说明',
      ]),
    );
    expect(group.highlights).toEqual([
      '胶片预览整页重写，改用真实颗粒模拟',
      '导出对话框重排，小屏不再横向溢出',
    ]);
    expect(group.details).toEqual([
      '修复缩略图偶尔灰掉',
      '顺手清理了两个测试用例',
      '补了一条 README 说明',
    ]);
    for (const item of [...group.highlights, ...group.details]) {
      expect(item).not.toContain('【');
    }
  });

  it('【细节】条目即使含关键词也不被推成要点', () => {
    const group = groupChangelogItems(
      makeEntry(['【细节】新增了十二条测试用例', '把时间轴拖拽从逐帧重写一遍']),
    );
    expect(group.highlights).toEqual(['把时间轴拖拽从逐帧重写一遍']);
    expect(group.details).toEqual(['新增了十二条测试用例']);
  });

  it('显式要点超过上限时按顺序截断，其余落入细节', () => {
    const items = ['【要点】a', '【要点】b', '【要点】c', '【要点】d', '【要点】e', '【要点】f', '【要点】g'];
    const group = groupChangelogItems(makeEntry(items));
    expect(group.highlights).toHaveLength(6);
    expect(group.details).toEqual(['g']);
  });

  it('原文顺序保持不变', () => {
    const group = groupChangelogItems(
      makeEntry(['修复 b', '【要点】要点 z', '修复 a', '【要点】要点 y']),
    );
    expect(group.highlights).toEqual(['要点 z', '要点 y']);
    expect(group.details).toEqual(['修复 b', '修复 a']);
  });
});

describe('groupChangelogItems：无标注时按分数推断', () => {
  it('小版本最多 3 条要点', () => {
    const group = groupChangelogItems(
      makeEntry([
        '重写胶片预览的渲染管线，真因是旧的缓存没有按卷号失效',
        '修复导出对话框在小屏上横向溢出',
        '新增批量导出时的进度提示',
        '顺手清理了两个测试用例',
        '补了一条 README 说明',
      ]),
    );
    expect(group.highlights.length).toBeLessThanOrEqual(3);
    expect(group.highlights.length).toBeGreaterThan(0);
    expect(group.highlights).toContain('重写胶片预览的渲染管线，真因是旧的缓存没有按卷号失效');
    expect(group.details).toContain('顺手清理了两个测试用例');
  });

  it('条目多的版本最多 4 条要点', () => {
    const items = [
      '重写胶片预览的渲染管线，真因是旧的缓存没有按卷号失效',
      '新增 Word 装订线的读写支持',
      '修复导出对话框在小屏上横向溢出',
      '不再按固定 9:16 铺版，改成跟纸张比例走',
      '清理测试用例',
      '补文档',
      '顺手改了变量名',
      '调整字号',
      '更新版本号',
      '改了一个注释',
      '修了一个空指针',
      '重构工具栏的状态管理',
      '重排导出对话框的分区',
      '支持多选拖拽',
      '修复缩略图灰掉',
      '修了右键菜单的定位',
    ];
    const group = groupChangelogItems(makeEntry(items));
    expect(group.highlights.length).toBeLessThanOrEqual(4);
    expect(group.highlights.length).toBeGreaterThanOrEqual(2);
    // 噪声条目不应该被推成要点
    for (const noise of ['清理测试用例', '补文档', '更新版本号']) {
      expect(group.highlights).not.toContain(noise);
    }
    expect(group.highlights.length + group.details.length).toBe(items.length);
  });

  it('没有条目过线时兜底取前几条（不会返回空要点）', () => {
    const group = groupChangelogItems(makeEntry(['改了一下颜色', '调了间距', '换了个图标']));
    expect(group.highlights.length).toBeGreaterThan(0);
    expect(group.highlights[0]).toBe('改了一下颜色');
    expect(group.highlights.length + group.details.length).toBe(3);
  });

  it('条目很少时全部进要点、细节为空', () => {
    const group = groupChangelogItems(makeEntry(['修复导出崩溃']));
    expect(group.highlights).toEqual(['修复导出崩溃']);
    expect(group.details).toEqual([]);
  });

  it('空 items 返回空数组而不是崩溃', () => {
    expect(groupChangelogItems(makeEntry([]))).toEqual({ highlights: [], details: [] });
  });

  it('忽略空白条目', () => {
    const group = groupChangelogItems(makeEntry(['   ', '修复导出崩溃', '']));
    expect(group.highlights.concat(group.details)).toEqual(['修复导出崩溃']);
  });

  it('高亮与细节拼起来等于原始条目（只去标记、不丢内容）', () => {
    const items = [
      '修复导出对话框在 1280 宽下溢出',
      '新增 Word 装订线的读写支持',
      '顺手清理了两个测试用例',
    ];
    const group = groupChangelogItems(makeEntry(items));
    const merged = [...group.highlights, ...group.details];
    expect(new Set(merged)).toEqual(new Set(items));
    expect(merged).toHaveLength(items.length);
  });
});

describe('scoreChangelogItem', () => {
  it('「重写/真因」这类强信号比「顺手清理测试」得分高', () => {
    const strong = scoreChangelogItem('重写导出流程，真因是状态没有重置', 0);
    const weak = scoreChangelogItem('顺手清理了两个测试用例', 4);
    expect(strong).toBeGreaterThan(weak);
  });

  it('位置越靠前分越高（同样的内容）', () => {
    const text = '修复了缩略图偶尔灰掉的问题';
    expect(scoreChangelogItem(text, 0)).toBeGreaterThan(scoreChangelogItem(text, 9));
  });

  it('测试/文档/版本号这类噪声是负分', () => {
    expect(scoreChangelogItem('补文档并更新版本号', 0)).toBeLessThan(
      scoreChangelogItem('修复了一个空指针', 0),
    );
  });
});

describe('isMajorVersion', () => {
  it('x.y.0 的 minor 版本算大版本', () => {
    expect(isMajorVersion({ ...makeEntry([]), version: '0.9.0' })).toBe(true);
    expect(isMajorVersion({ ...makeEntry([]), version: '1.0.0' })).toBe(true);
  });

  it('补丁版本默认不是大版本，但条目特别多也算', () => {
    expect(isMajorVersion({ ...makeEntry(['a']), version: '0.8.1' })).toBe(false);
    const many = Array.from({ length: 20 }, (_, i) => `改动 ${i}`);
    expect(isMajorVersion(makeEntry(many))).toBe(true);
  });
});

describe('搜索工具', () => {
  it('queryTerms 去重、去空白、小写化', () => {
    expect(queryTerms('  导出  对话 导出 ')).toEqual(['导出', '对话']);
    expect(queryTerms('   ')).toEqual([]);
  });

  it('matchesQuery 多词取交集、大小写不敏感', () => {
    expect(matchesQuery('修复 Word 导出的装订线', 'word 装订')).toBe(true);
    expect(matchesQuery('修复 Word 导出的装订线', 'word 缺失')).toBe(false);
    expect(matchesQuery('任何内容', '   ')).toBe(true);
  });

  it('splitByQuery 命中片段标记为 match', () => {
    const segments = splitByQuery('修复导出对话框的溢出', '导出');
    expect(segments.map((s) => s.text).join('')).toBe('修复导出对话框的溢出');
    expect(segments.filter((s) => s.match).map((s) => s.text)).toEqual(['导出']);
  });

  it('splitByQuery 处理正则特殊字符与多次命中', () => {
    const text = 'C++ 与 C# 都支持，C++ 优先';
    const segments = splitByQuery(text, 'c++');
    expect(segments.map((s) => s.text).join('')).toBe(text);
    expect(segments.filter((s) => s.match)).toHaveLength(2);
    expect(splitByQuery('a.b.c', '.')).toHaveLength(5);
  });

  it('splitByQuery 无命中时返回整段', () => {
    expect(splitByQuery('胶片预览', '导出')).toEqual([{ text: '胶片预览', match: false }]);
    expect(splitByQuery('胶片预览', '   ')).toEqual([{ text: '胶片预览', match: false }]);
  });
});

describe('parseVersionLabel：四段版本号', () => {
  it('四段号按段拆开，第 4 段是补丁', () => {
    const label = parseVersionLabel('1.2.3.4');
    expect(label.parts).toEqual([1, 2, 3, 4]);
    expect(label.fourPart).toBe(true);
    expect(label.tier).toBe('patch');
  });

  it('第 4 段为 0、第 3 段大于 0 是小版本', () => {
    const label = parseVersionLabel('1.0.2.0');
    expect(label.tier).toBe('minor');
    expect(label.channel).toBe('release');
  });

  it('第 3、4 段都为 0、第 2 段大于 0 是内测大版本，归到内测渠道', () => {
    const label = parseVersionLabel('1.3.0.0');
    expect(label.tier).toBe('beta-major');
    expect(label.channel).toBe('beta');
  });

  it('全 0 后两段是正式大版本', () => {
    const label = parseVersionLabel('1.0.0.0');
    expect(label.tier).toBe('major');
    expect(label.channel).toBe('release');
  });

  it('三段的老版本不硬凑成四段，保持原样', () => {
    const label = parseVersionLabel('0.9.4');
    expect(label.fourPart).toBe(false);
    expect(label.parts).toBeNull();
    expect(label.tier).toBe('minor');
  });

  it('0.9.4.1 这种老「热修号」不当成四段号，按 0.x 归内测', () => {
    const label = parseVersionLabel('0.9.4.1');
    expect(label.fourPart).toBe(false);
    expect(label.parts).toBeNull();
    expect(label.channel).toBe('beta');
    // 第 4 段就是「第 3 段上面的补丁」，和四段号里第 4 段叫补丁是同一件事。
    expect(label.tier).toBe('patch');
  });

  it('0.x 整条线都是内测，1.0.0 起才是正式版', () => {
    expect(parseVersionLabel('0.3.0').channel).toBe('beta');
    expect(parseVersionLabel('0.8.10').channel).toBe('beta');
    expect(parseVersionLabel('0.9.4').channel).toBe('beta');
    expect(parseVersionLabel('1.0.0').channel).toBe('release');
  });

  it('0.x.0 是内测大版本，不会显示成「正式大版本」', () => {
    const label = parseVersionLabel('0.9.0');
    expect(label.tier).toBe('beta-major');
    expect(label.channel).toBe('beta');
    expect(versionTierText(label.tier)).toBe('内测大版本');
    // 0.9.4 这种线上的小版本仍是小版本
    expect(parseVersionLabel('0.9.4').tier).toBe('minor');
  });

  it('v 前缀与 -beta 后缀都能识别', () => {
    expect(parseVersionLabel('v1.0.0.1').parts).toEqual([1, 0, 0, 1]);
    expect(parseVersionLabel('1.1.0.0-beta').channel).toBe('beta');
    expect(parseVersionLabel('1.1.0.0-release').channel).toBe('release');
  });

  it('解析不了的版本号归为 unknown，不抛错', () => {
    const label = parseVersionLabel('热修');
    expect(label.tier).toBe('unknown');
    expect(label.parts).toBeNull();
  });
});

describe('versionTierText / entryChannel / splitByChannel', () => {
  it('等级都有中文名', () => {
    expect(versionTierText('major')).toBe('正式大版本');
    expect(versionTierText('beta-major')).toBe('内测大版本');
    expect(versionTierText('minor')).toBe('小版本');
    expect(versionTierText('patch')).toBe('补丁');
    expect(versionTierText('unknown')).toBe('版本');
  });

  it('entryChannel 显式 channel 优先于版本号推断', () => {
    expect(entryChannel({ version: '1.3.0.0' })).toBe('beta');
    expect(entryChannel({ version: '1.3.0.0', channel: 'release' })).toBe('release');
    expect(entryChannel({ version: '1.0.0.1' })).toBe('release');
  });

  it('splitByChannel 两边都保持原顺序', () => {
    const entries = [
      { version: '1.0.0.1' },
      { version: '1.1.0.0' },
      { version: '0.9.4' },
      { version: '1.2.1.0' },
    ];
    const { release, beta } = splitByChannel(entries);
    expect(release.map((entry) => entry.version)).toEqual(['1.0.0.1']);
    expect(beta.map((entry) => entry.version)).toEqual(['1.1.0.0', '0.9.4', '1.2.1.0']);
  });
});

describe('isMajorVersion：四段号口径', () => {
  it('内测大版本也算大版本，补丁与小版本不算', () => {
    expect(isMajorVersion({ ...makeEntry(['a']), version: '1.0.0.0' })).toBe(true);
    expect(isMajorVersion({ ...makeEntry(['a']), version: '1.2.0.0' })).toBe(true);
    expect(isMajorVersion({ ...makeEntry(['a']), version: '1.0.1.0' })).toBe(false);
    expect(isMajorVersion({ ...makeEntry(['a']), version: '1.0.0.1' })).toBe(false);
  });
});
