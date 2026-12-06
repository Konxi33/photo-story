// src/lib/backup.ts
'use client';

// 项目备份：把项目、照片元数据与全部图片档位打包成单个 JSON 文件下载；
// 导入时生成全新 id，避免与现有项目冲突。

import { cleanChapters, readBook, writeBook, type BookChapter } from '@/lib/book/store';
import { DEFAULT_EXPORT_SETTINGS } from '@/config/app';
import { AssetRepository, PhotoRepository, ProjectRepository } from '@/lib/db';
import { formatDateTime, randomId } from '@/lib/utils';
import { DOMAIN_SCHEMA_VERSION } from '@/types/domain';
import type {
  AssetVariant,
  ExportSettings,
  Photo,
  Project,
  ProjectBackup,
} from '@/types/domain';

const VARIANTS: AssetVariant[] = ['original', 'preview', 'ai', 'doc'];

/**
 * 备份文件格式版本。
 *   1 = 0.9.0 之前：只有 project + photos（+ assets）
 *   2 = 0.9.0：多了 book（章节编排：章名、题记、照片归属、顺序）
 *
 * 导入时不做严格版本校验（老文件继续能读、新文件也不因为版本高就拒收），
 * 缺 book 就当作「这本书没有编排」——旧用户的备份照样能恢复照片与项目。
 */
export const BACKUP_SCHEMA_VERSION = 2;

/** 备份里携带的章节编排；旧文件没有这个字段 */
export type BackupBook = { chapters: BookChapter[] };

type BackupFile = ProjectBackup & {
  book?: BackupBook | null;
};

const newChapterId = (): string =>
  `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

/**
 * 校验并归一化备份里的 book 字段。
 * 结构不认识（不是对象 / chapters 不是数组）时返回 null：不因为章节坏掉就拒绝整份备份。
 */
function readBackupChapters(raw: unknown): BookChapter[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const chapters = (raw as { chapters?: unknown }).chapters;
  if (!Array.isArray(chapters)) return null;

  const out: BookChapter[] = [];
  for (const item of chapters) {
    if (!item || typeof item !== 'object') continue;
    const chapter = item as Partial<BookChapter>;
    const photoIds = Array.isArray(chapter.photoIds)
      ? chapter.photoIds.filter((id): id is string => typeof id === 'string')
      : [];
    out.push({
      id: newChapterId(),
      title: typeof chapter.title === 'string' ? chapter.title : '',
      note: typeof chapter.note === 'string' ? chapter.note : '',
      photoIds,
    });
  }
  return out;
}

/**
 * 把备份里的章节按「旧照片 id → 新照片 id」重映射。
 *
 * - 备份里引用了、但导入时并不存在的照片（用户删过、或那份备份本身就没有这张图）
 *   → 只把该 id 剔掉，不报错；
 * - 章节顺序、章名、题记原样保留，被剔空的章节也留着（用户只想改照片，不想丢章节结构）；
 * - 同一张照片在多个章节里重复出现时只保留第一次（cleanChapters 的语义）。
 */
export function remapBackupChapters(
  chapters: BookChapter[],
  idMap: Map<string, string>,
): BookChapter[] {
  const remapped = chapters.map((chapter) => ({
    ...chapter,
    photoIds: chapter.photoIds
      .map((oldId) => idMap.get(oldId))
      .filter((id): id is string => typeof id === 'string'),
  }));
  return cleanChapters(remapped, new Set(idMap.values()));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  const head = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  const mimeMatch = head.match(/data:(.*?);base64/);
  const mime = (mimeMatch && mimeMatch[1]) || 'application/octet-stream';

  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function blobSize(blob: Blob): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: 0, height: 0 };
  }
}

/** 打包当前项目为 JSON 字符串；项目不存在返回 null */
export async function exportProjectBackup(projectId: string): Promise<string | null> {
  const project = await ProjectRepository.get(projectId);
  if (!project) return null;

  const photos = await PhotoRepository.listByProject(projectId);

  const entries: ProjectBackup['photos'] = [];
  for (const photo of photos) {
    const assets: ProjectBackup['photos'][number]['assets'] = {};
    for (const variant of VARIANTS) {
      const record = await AssetRepository.get(photo.id, variant);
      if (record) {
        assets[variant] = { mime: record.mime, base64: await blobToDataUrl(record.blob) };
      }
    }
    entries.push({ photo, assets });
  }

  // 章节编排存在 kv 的 ps:book 里，不在 projects/photos/assets 三张表内。
  // 不带上它，用户换机/清库后照片都在、章节全丢，而且重新导出就变成无章节的一整本。
  const book = await readBook(projectId);
  const chapters = book?.chapters ?? [];

  const backup: BackupFile = {
    kind: 'photo-story-backup',
    schemaVersion: Math.max(DOMAIN_SCHEMA_VERSION, BACKUP_SCHEMA_VERSION),
    exportedAt: Date.now(),
    project,
    photos: entries,
    book: { chapters },
  };

  return JSON.stringify(backup);
}

export function downloadBackup(json: string, projectName: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = '照片故事备份_' + projectName + '_' + formatDateTime(Date.now()) + '.json';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 从备份 JSON 恢复为新项目，返回新项目 id 与照片数 */
export async function importProjectBackup(
  json: string,
): Promise<{ projectId: string; photoCount: number }> {
  let parsed: BackupFile;
  try {
    parsed = JSON.parse(json) as BackupFile;
  } catch {
    throw new Error('文件不是有效的 JSON');
  }

  if (!parsed || parsed.kind !== 'photo-story-backup') {
    throw new Error('不是照片故事的备份文件');
  }
  if (!parsed.project || typeof parsed.project !== 'object' || Array.isArray(parsed.project)) {
    throw new Error('备份文件缺少项目信息，无法导入');
  }
  if (!Array.isArray(parsed.photos)) {
    throw new Error('备份文件里的照片列表格式不正确，无法导入');
  }
  const seenPhotoIds = new Set<string>();
  for (const entry of parsed.photos) {
    if (!entry || typeof entry !== 'object' || !entry.photo || typeof entry.photo.id !== 'string' || !entry.photo.id.trim()) {
      throw new Error('备份文件里有无法识别的照片记录，无法导入');
    }
    // 同一个旧 id 会映射到同一个新 id，put 会悄悄覆盖前一张照片。
    // 必须在第一次写库前拒绝，不能显示「恢复成功」却丢失记录。
    if (seenPhotoIds.has(entry.photo.id)) {
      throw new Error('备份文件含有重复的照片编号，无法安全导入');
    }
    seenPhotoIds.add(entry.photo.id);
    if (entry.assets != null && (typeof entry.assets !== 'object' || Array.isArray(entry.assets))) {
      throw new Error('备份文件里的图片资源格式不正确，无法导入');
    }
  }

  const newProjectId = randomId();
  const idMap = new Map<string, string>();
  for (const entry of parsed.photos) {
    idMap.set(entry.photo.id, randomId());
  }

  // 旧备份可能缺 exportSettings（ProjectRepository.create 不会补默认值），
  // 归一成完整默认值，否则项目页读 includeSkipped 会在渲染时抛错。
  const exportSettings: ExportSettings = {
    ...DEFAULT_EXPORT_SETTINGS,
    ...(parsed.project.exportSettings ?? {}),
  };

  const project: Project = {
    ...parsed.project,
    id: newProjectId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    exportSettings,
    coverPhotoId: parsed.project.coverPhotoId
      ? (idMap.get(parsed.project.coverPhotoId) ?? undefined)
      : undefined,
  };

  try {
    await ProjectRepository.create(project);

    for (const entry of parsed.photos) {
      const newId = idMap.get(entry.photo.id);
      if (!newId) continue;

      const photo: Photo = {
        ...entry.photo,
        id: newId,
        projectId: newProjectId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await PhotoRepository.create(photo);

      for (const [variant, asset] of Object.entries(entry.assets ?? {})) {
        if (!asset) continue;
        const blob = dataUrlToBlob(asset.base64);
        const size = await blobSize(blob);
        await AssetRepository.put(newId, variant as AssetVariant, blob, {
          mime: asset.mime,
          width: size.width,
          height: size.height,
        });
      }
    }

    // 章节编排：按新的照片 id 重映射。备份里引用了「已删除 / 未导出」照片的章节，
    // 只把这些 id 剔掉，章名、题记、章节顺序、剩余照片的先后都原样保留；
    // 被剔空的章节也保留章名（用户可能只想改照片，不想丢章节结构）。
    // 旧备份没有 book 字段 → readBackupChapters 返回 null → 跳过，不影响照片恢复。
    const backupChapters = readBackupChapters(parsed.book);
    if (backupChapters && backupChapters.length > 0) {
      await writeBook({
        projectId: newProjectId,
        chapters: remapBackupChapters(backupChapters, idMap),
        updatedAt: Date.now(),
      });
    }
  } catch (error) {
    // 导入中途失败：删掉刚写入的项目（连带照片与图片资源），不留脏数据。
    await ProjectRepository.delete(newProjectId).catch(() => undefined);
    throw error;
  }

  return { projectId: newProjectId, photoCount: parsed.photos.length };
}
