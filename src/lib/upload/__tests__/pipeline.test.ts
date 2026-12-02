// src/lib/upload/__tests__/pipeline.test.ts
// 回归：
// 1) 上传策略（预览/长边压缩、压缩开关、保留原图）必须真的读设置 —— 以前全是常量；
// 2) 返回的必须是落库后的记录（带 takenAt / exif），以前返回写回前构造的对象，
//    新上传的照片刷新前没有拍摄日期、相机。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const kvGet = vi.fn();
const photoCreate = vi.fn();
const photoDelete = vi.fn();
const photoNextOrder = vi.fn();
const assetPut = vi.fn();
const decodeImageFile = vi.fn();
const deriveVariants = vi.fn();
const readExifFromBlob = vi.fn();

vi.mock('@/lib/db', () => ({
  KvRepository: { get: (...a: unknown[]) => kvGet(...a) },
  PhotoRepository: {
    create: (...a: unknown[]) => photoCreate(...a),
    delete: (...a: unknown[]) => photoDelete(...a),
    nextOrder: (...a: unknown[]) => photoNextOrder(...a),
  },
  AssetRepository: { put: (...a: unknown[]) => assetPut(...a) },
}));

vi.mock('@/lib/image', () => ({
  decodeImageFile: (...a: unknown[]) => decodeImageFile(...a),
  deriveVariants: (...a: unknown[]) => deriveVariants(...a),
  ImageError: class ImageError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock('@/lib/image/exif', () => ({
  readExifFromBlob: (...a: unknown[]) => readExifFromBlob(...a),
}));

import {
  DEFAULT_APP_SETTINGS,
  DOC_IMAGE_EDGES,
  MAX_UPLOAD_BYTES,
  STORAGE_KEY_APP_SETTINGS,
} from '@/config/app';
import { uploadOnePhoto } from '@/lib/upload/pipeline';
import type { AppSettings } from '@/types/domain';

const variant = (edge: number) => ({
  blob: new Blob(['x'], { type: 'image/jpeg' }),
  width: edge,
  height: edge,
});

const exif = {
  takenAt: 1700000000000,
  camera: { make: 'FUJIFILM', model: 'X100V' },
  lens: '23mm',
  aperture: 2,
  shutter: 0.008,
  iso: 400,
};

function file(): File {
  return new File(['x'], 'a.jpg', { type: 'image/jpeg', lastModified: 1600000000000 });
}

beforeEach(() => {
  kvGet.mockReset().mockResolvedValue(undefined);
  photoNextOrder.mockReset().mockResolvedValue(0);
  photoCreate.mockReset().mockImplementation((photo: unknown) => Promise.resolve(photo));
  photoDelete.mockReset().mockResolvedValue(undefined);
  assetPut.mockReset().mockResolvedValue(undefined);
  decodeImageFile.mockReset().mockResolvedValue({
    bitmap: { width: 4000, height: 3000, close: vi.fn() },
    width: 4000,
    height: 3000,
  });
  deriveVariants.mockReset().mockImplementation(() =>
    Promise.resolve({ preview: variant(1), ai: variant(2), doc: variant(3) }),
  );
  readExifFromBlob.mockReset().mockResolvedValue(exif);
});

describe('上传策略读设置', () => {
  it('派生图的长边用设置里的值，而不是写死的常量', async () => {
    kvGet.mockResolvedValue({
      previewMaxEdge: 400,
      aiImageMaxEdge: 800,
    } as Partial<AppSettings>);

    await uploadOnePhoto(file(), 'proj');

    expect(kvGet).toHaveBeenCalledWith(STORAGE_KEY_APP_SETTINGS);
    const edges = deriveVariants.mock.calls[0][1] as {
      preview: number;
      ai: number;
      doc: number;
    };
    expect(edges).toEqual({ preview: 400, ai: 800, doc: DOC_IMAGE_EDGES.high });
  });

  it('没存过设置时回落到默认长边', async () => {
    await uploadOnePhoto(file(), 'proj');
    const edges = deriveVariants.mock.calls[0][1] as { preview: number; ai: number };
    expect(edges.preview).toBe(DEFAULT_APP_SETTINGS.previewMaxEdge);
    expect(edges.ai).toBe(DEFAULT_APP_SETTINGS.aiImageMaxEdge);
  });

  it('compressOnUpload=false 时不缩小，派生图按原图长边', async () => {
    kvGet.mockResolvedValue({ compressOnUpload: false } as Partial<AppSettings>);

    await uploadOnePhoto(file(), 'proj');

    expect(deriveVariants.mock.calls[0][1]).toEqual({ preview: 4000, ai: 4000, doc: 4000 });
  });

  it('keepOriginal=false 时不写原图档位，其余档位照旧', async () => {
    kvGet.mockResolvedValue({ keepOriginal: false } as Partial<AppSettings>);

    await uploadOnePhoto(file(), 'proj');

    const variantsWritten = assetPut.mock.calls.map((call) => call[1]);
    expect(variantsWritten).toEqual(['preview', 'ai', 'doc']);
  });

  it('keepOriginal 默认保留原图', async () => {
    await uploadOnePhoto(file(), 'proj');
    expect(assetPut.mock.calls.map((call) => call[1])).toContain('original');
  });
});

describe('返回落库后的记录', () => {
  it('返回 PhotoRepository.create 的返回值（含 takenAt / exif）', async () => {
    const persisted = { id: 'persisted', takenAt: 1700000000000, exif };
    photoCreate.mockResolvedValueOnce(persisted);

    const photo = await uploadOnePhoto(file(), 'proj');

    expect(photo).toBe(persisted);
    // 落库前也把 EXIF 带上了
    const written = photoCreate.mock.calls[0][0] as { takenAt?: number; exif?: unknown };
    expect(written.takenAt).toBe(1700000000000);
    expect(written.exif).toEqual(exif);
  });

  it('没有 EXIF 时退到文件修改时间', async () => {
    readExifFromBlob.mockResolvedValueOnce(null);

    await uploadOnePhoto(file(), 'proj');

    const written = photoCreate.mock.calls[0][0] as { takenAt?: number };
    expect(written.takenAt).toBe(1600000000000);
  });

  it('超过体积上限直接拒绝，不落库', async () => {
    const big = file();
    Object.defineProperty(big, 'size', { value: MAX_UPLOAD_BYTES + 1 });

    await expect(uploadOnePhoto(big, 'proj')).rejects.toThrow('体积超过上限');
    expect(photoCreate).not.toHaveBeenCalled();
  });
});
