// src/lib/workbench/__tests__/title-clinic.test.ts
// 0.9.0：标题诊所 —— 识别模板化/超长/过短/重复，并给出可采纳的建议。

import { describe, expect, it } from 'vitest';

import {
  buildAdoption,
  describeClinicResult,
  diagnoseTitles,
  quickTitleWarnings,
  similarity,
  suffixVariant,
  titleChars,
  titleFingerprint,
} from '@/lib/workbench/title-clinic';
import type { Photo, PhotoAnalysis } from '@/types/domain';

function makePhoto(id: string, title: string, story = '', order = 0): Photo {
  const analysis: PhotoAnalysis = {
    title,
    story,
    technique: { composition: '', lighting: '', color: '', lens: '', post: '' },
    tags: [],
    mood: '',
    alt: '',
  };
  return {
    id,
    projectId: 'p1',
    order,
    fileName: `${id}.jpg`,
    mimeType: 'image/jpeg',
    fileSize: 1,
    width: 100,
    height: 100,
    status: 'success',
    selected: false,
    isEdited: false,
    createdAt: 0,
    updatedAt: 0,
    analysis,
  } as Photo;
}

const range = { min: 1, max: 12 };

describe('标题诊所：诊断', () => {
  it('完全重复：后出现的那条被标记，前一条保留', () => {
    const photos = [makePhoto('a', '桥', '', 0), makePhoto('b', '桥', '', 1)];
    const result = diagnoseTitles(photos, { range });
    expect(result.byKind.duplicate).toBe(1);
    expect(result.fixes).toHaveLength(1);
    expect(result.fixes[0]!.photoId).toBe('b');
    expect(result.fixes[0]!.issues.some((i) => i.kind === 'duplicate')).toBe(true);
  });

  it('近重复：标点/空格不同、或只差一个字', () => {
    const photos = [
      makePhoto('a', '桥底，凌晨', '', 0),
      makePhoto('b', '桥底 凌晨', '', 1),
      makePhoto('c', '桥底，凌晨三点', '', 2),
    ];
    const result = diagnoseTitles(photos, { range });
    expect(result.fixes.map((f) => f.photoId)).toContain('b');
    expect(result.fixes.map((f) => f.photoId)).toContain('c');
    expect(result.fixes.map((f) => f.photoId)).not.toContain('a');
  });

  it('模板化：破折号结构第 3 张起才建议改，前两张保留', () => {
    const photos = [
      makePhoto('a', '广州塔—立交桥', '广州塔下的立交桥，夜里车流不断', 0),
      makePhoto('b', '汉阳—夜', '汉阳的夜里，江风很冷', 1),
      makePhoto('c', '山路—No.1', '山路拐弯处，雾很大', 2),
      makePhoto('d', '楼—水', '楼下的水面倒映着灯', 3),
    ];
    const result = diagnoseTitles(photos, { range });
    const templated = result.fixes.filter((f) => f.issues.some((i) => i.kind === 'templated'));
    expect(templated.map((f) => f.photoId)).toEqual(['c', 'd']);
    expect(templated[0]!.issues[0]!.detail).toContain('破折号');
  });

  it('超长与过短分别被识别，并给出不同的建议', () => {
    const long = '雨夜街边的面馆灯箱还亮着最后一盏';
    const photos = [makePhoto('a', long, '雨夜街边，面馆灯箱还亮着，最后一盏', 0), makePhoto('b', '雾', '雾从河面升起来', 1)];
    const result = diagnoseTitles(photos, { range: { min: 2, max: 12 } });
    expect(result.byKind['too-long']).toBe(1);
    expect(result.byKind['too-short']).toBe(1);
    const fixedLong = result.fixes.find((f) => f.photoId === 'a')!;
    expect(fixedLong.to).not.toBeNull();
    expect(titleChars(fixedLong.to!)).toBeLessThanOrEqual(range.max);
    expect(fixedLong.note).toBeTruthy();
  });

  it('干净的标题不产生建议', () => {
    const photos = [makePhoto('a', '青石桥', '清晨五点，青石桥边的雾还没散', 0)];
    const result = diagnoseTitles(photos, { range });
    expect(result.problemCount).toBe(0);
    expect(describeClinicResult(result)).toContain('没有需要整理');
  });

  it('没有标题的照片不参与；空项目不报错', () => {
    const blank = makePhoto('x', '');
    blank.analysis = undefined;
    expect(diagnoseTitles([blank], { range }).scanned).toBe(0);
    expect(diagnoseTitles([], { range }).fixes).toEqual([]);
  });

  it('建议的标题不会撞上已采用的标题', () => {
    const photos = [
      makePhoto('a', '桥', '桥下，凌晨三点', 0),
      makePhoto('b', '桥', '桥下，凌晨三点', 1),
    ];
    const result = diagnoseTitles(photos, { range });
    const adopted = result.fixes.filter((f) => f.to).map((f) => f.to!);
    expect(new Set(adopted).size).toBe(adopted.length);
  });
});

describe('标题诊所：采纳', () => {
  const photos = [makePhoto('a', '桥', '', 0), makePhoto('b', '桥', '', 1), makePhoto('c', '桥', '', 2)];

  it('只采纳勾选的条目，且只输出有建议的', () => {
    const result = diagnoseTitles(photos, { range });
    const all = buildAdoption(
      result.fixes.map((f) => f.photoId),
      result,
    );
    expect(all.length).toBe(result.fixes.filter((f) => f.to).length);
    const one = buildAdoption(['b'], result);
    expect(one.every((item) => item.photoId === 'b')).toBe(true);
  });

  it('采纳后标题不再重复', () => {
    const result = diagnoseTitles(photos, { range });
    const patch = new Map(buildAdoption(result.fixes.map((f) => f.photoId), result).map((p) => [p.photoId, p.title]));
    const next = photos.map((p) => ({ ...p, analysis: { ...p.analysis!, title: patch.get(p.id) ?? p.analysis!.title } }));
    const titles = next.map((p) => p.analysis!.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('文案里有分类计数', () => {
    const result = diagnoseTitles(photos, { range });
    expect(describeClinicResult(result)).toContain('重复');
  });
});

describe('文本工具', () => {
  it('指纹去标点空白并小写', () => {
    expect(titleFingerprint('桥底，凌晨 · A')).toBe(titleFingerprint('桥底凌晨a'));
  });

  it('相似度：自己 1、无关 0 附近、近似高', () => {
    expect(similarity('桥底，凌晨', '桥底 凌晨')).toBe(1);
    expect(similarity('桥底，凌晨', '山路的尽头')).toBeLessThan(0.3);
    expect(similarity('桥底，凌晨', '桥底，凌晨三点')).toBeGreaterThanOrEqual(0.5);
  });

  it('字数按 Unicode 字算', () => {
    expect(titleChars('桥底，凌晨')).toBe(5);
    expect(titleChars(' a b ')).toBe(2);
  });

  it('撞名兜底加编号并控制字数上限', () => {
    expect(suffixVariant('桥', ['桥'], { min: 1, max: 12 })).toBe('桥 2');
    const long = suffixVariant('十二个字的标题啊啊啊', ['十二个字的标题啊啊啊'], { min: 1, max: 6 });
    expect(long).not.toBeNull();
    expect(titleChars(long!)).toBeLessThanOrEqual(6);
  });
});

describe('卡片用的轻量诊断（quickTitleWarnings）', () => {
  it('重复标题的每一张都带提示', () => {
    const map = quickTitleWarnings(
      [makePhoto('a', '桥底，凌晨'), makePhoto('b', '桥底 凌晨'), makePhoto('c', '山路')],
      { min: 1, max: 12 },
    );
    expect(map.get('a')).toContain('重复');
    expect(map.get('b')).toContain('重复');
    expect(map.has('c')).toBe(false);
  });

  it('超长与过短按字数区间提示', () => {
    const map = quickTitleWarnings(
      [makePhoto('a', '这是一个明显超过上限的长标题'), makePhoto('b', '光')],
      { min: 2, max: 8 },
    );
    expect(map.get('a')).toContain('超长');
    expect(map.get('b')).toContain('过短');
  });

  it('同一结构 ≥3 张时提示模板化，但「重复/超长」优先', () => {
    const map = quickTitleWarnings(
      [
        makePhoto('a', '桥底—凌晨'),
        makePhoto('b', '山路—正午'),
        makePhoto('c', '海边—黄昏'),
        makePhoto('d', '海边—黄昏'),
      ],
      { min: 1, max: 12 },
    );
    expect(map.get('a')).toContain('模板');
    expect(map.get('c')).toContain('重复');
  });

  it('干净标题不产生提示', () => {
    const map = quickTitleWarnings([makePhoto('a', '桥底的凌晨'), makePhoto('b', '山路尽头起雾')], {
      min: 1,
      max: 12,
    });
    expect(map.size).toBe(0);
  });
});

