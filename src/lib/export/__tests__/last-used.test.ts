// @vitest-environment jsdom
// src/lib/export/__tests__/last-used.test.ts
// 0.9.0：记住上次的导出选择。格式 / 同时导出 / 体检 / 方案 / 文件名模板。
// 重点在于「读旧值不能崩」——用户手改过 localStorage、或者旧版本留下半截数据都要能兜住。
//
// jsdom 默认跑在不透明源上，localStorage 是 undefined，这里自己装一个内存版的。
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_LAST_CHOICE,
  LAST_CHOICE_KEY,
  exportQueue,
  normalizeLastChoice,
  readLastChoice,
  writeLastChoice,
} from '@/lib/export/last-used';

const memory = new Map<string, string>();

const storage: Storage = {
  get length() {
    return memory.size;
  },
  clear: () => memory.clear(),
  getItem: (key: string) => (memory.has(key) ? (memory.get(key) as string) : null),
  key: (index: number) => Array.from(memory.keys())[index] ?? null,
  removeItem: (key: string) => {
    memory.delete(key);
  },
  setItem: (key: string, value: string) => {
    memory.set(key, value);
  },
};

beforeEach(() => {
  memory.clear();
  Object.defineProperty(window, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
});

describe('normalizeLastChoice', () => {
  it('空值全部回默认', () => {
    expect(normalizeLastChoice(null)).toEqual(DEFAULT_LAST_CHOICE);
    expect(normalizeLastChoice(undefined)).toEqual(DEFAULT_LAST_CHOICE);
    expect(normalizeLastChoice('乱写的')).toEqual(DEFAULT_LAST_CHOICE);
  });

  it('同时导出里重复的、和主格式相同的都被去掉', () => {
    const choice = normalizeLastChoice({ format: 'pdf', also: ['pdf', 'docx', 'docx', 'pptx'] });
    expect(choice.also).toEqual(['docx', 'pptx']);
  });

  it('非法格式被丢掉，不影响其余字段', () => {
    const choice = normalizeLastChoice({ format: 'tiff', also: ['word', 'pdf'], audit: false });
    expect(choice.format).toBe('docx');
    expect(choice.also).toEqual(['pdf']);
    expect(choice.audit).toBe(false);
  });

  it('只有明确写了 false 才关掉体检', () => {
    expect(normalizeLastChoice({ audit: false }).audit).toBe(false);
    expect(normalizeLastChoice({}).audit).toBe(true);
    expect(normalizeLastChoice({ audit: 'no' }).audit).toBe(true);
  });

  it('文件名模板为空字符串时回默认，超长截到 60 字', () => {
    expect(normalizeLastChoice({ fileNameTemplate: '   ' }).fileNameTemplate).toBe('{项目名}_{日期}');
    const long = normalizeLastChoice({ fileNameTemplate: '{项目名}'.repeat(40) });
    expect(long.fileNameTemplate?.length).toBeLessThanOrEqual(60);
  });

  it('空的方案 id 当作没选', () => {
    expect(normalizeLastChoice({ presetId: '' }).presetId).toBeUndefined();
    expect(normalizeLastChoice({ presetId: 123 }).presetId).toBeUndefined();
    expect(normalizeLastChoice({ presetId: 'builtin-quick' }).presetId).toBe('builtin-quick');
  });
});

describe('readLastChoice / writeLastChoice', () => {
  it('没存过时返回默认，不抛错', () => {
    expect(readLastChoice()).toEqual(DEFAULT_LAST_CHOICE);
  });

  it('写进去再读出来是同一份', () => {
    writeLastChoice({ format: 'pdf', also: ['docx'], audit: false });
    const choice = readLastChoice();
    expect(choice.format).toBe('pdf');
    expect(choice.also).toEqual(['docx']);
    expect(choice.audit).toBe(false);
  });

  it('部分更新不会冲掉别的字段', () => {
    writeLastChoice({ format: 'pdf', fileNameTemplate: '画册_{日期}' });
    writeLastChoice({ audit: false });
    const choice = readLastChoice();
    expect(choice.format).toBe('pdf');
    expect(choice.fileNameTemplate).toBe('画册_{日期}');
    expect(choice.audit).toBe(false);
  });

  it('localStorage 里是坏 JSON 时回默认，对话框不会白屏', () => {
    memory.set(LAST_CHOICE_KEY, '{oops');
    expect(readLastChoice()).toEqual(DEFAULT_LAST_CHOICE);
  });

  it('localStorage 写不进去（配额满 / 隐私模式）时静默失败', () => {
    const spy = vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => writeLastChoice({ format: 'pdf' })).not.toThrow();
    spy.mockRestore();
  });
});

describe('exportQueue', () => {
  it('主格式始终在第一个，其余按勾选顺序', () => {
    expect(exportQueue({ format: 'docx', also: ['pptx', 'pdf'] })).toEqual(['docx', 'pptx', 'pdf']);
    expect(exportQueue({ format: 'pdf', also: ['docx'] })).toEqual(['pdf', 'docx']);
  });

  it('没勾同时导出时只导一个', () => {
    expect(exportQueue({ format: 'pptx', also: [] })).toEqual(['pptx']);
  });

  it('主格式混进 also 也不会导两遍', () => {
    expect(exportQueue({ format: 'pdf', also: ['pdf', 'docx'] })).toEqual(['pdf', 'docx']);
  });
});
