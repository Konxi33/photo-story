// src/lib/export/exporter.ts
'use client';

import { Packer } from 'docx';

import {
  COVER_IMAGE_EDGE,
  DOC_IMAGE_EDGES,
  HARD_SIZE_LIMIT_MB,
  MB,
  OVERVIEW_THUMB_EDGE,
} from '@/config/app';
import { readBook } from '@/lib/book/store';
import { AssetRepository } from '@/lib/db';
import { formatBytes } from '@/lib/utils';
import type {
  ExportProgress,
  ExportResult,
  ExportSettings,
  ImageQuality,
  Photo,
  Project,
} from '@/types/domain';

import { buildDocument } from './document';
import {
  beginWordAudit,
  buildDocxReport,
  endWordAudit,
  type ExportAuditReport,
  type PageKind,
} from './audit';
import { withEdition } from './edition';
import { exportContentCm, exportContentHeightCm } from './metrics';
import { overviewCropMode, planOverviewGrid } from './overview';
import { applyFrame } from './frame';
import { clearImageCache, encodeImageForDocx, type EncodedImage } from './image-encode';
import { renderFileName } from './file-name';
import { saveDocument } from './output';

export interface ExportToDocxParams {
  project: Project;
  photos: Photo[];
  settings: ExportSettings;
  onProgress?: (progress: ExportProgress) => void;
  /** 0.5.4：固定导出目录（给了就直写，不再弹保存框） */
  outputDir?: string;
}

const QUALITY_LADDER: ImageQuality[] = ['ultra', 'high', 'standard'];

const edgeFor = (quality: ImageQuality): number => DOC_IMAGE_EDGES[quality];

async function encodeOne(
  photo: Photo,
  edge: number,
  settings: ExportSettings,
): Promise<EncodedImage | null> {
  const variant = edge > DOC_IMAGE_EDGES.high ? 'original' : 'doc';
  const asset = await AssetRepository.get(photo.id, variant);
  if (!asset) return null;
  try {
    const framed = await frameIfNeeded(asset.blob, photo, settings);
    const key = framed === asset.blob ? photo.id : photo.id + ':frame';
    return await encodeImageForDocx(framed, edge, key);
  } catch {
    return null;
  }
}

/** 导出前叠加相框与水印（关闭时原样返回，不产生额外开销） */
async function frameIfNeeded(
  blob: Blob,
  photo: Photo,
  settings: ExportSettings,
): Promise<Blob> {
  if (settings.frame === 'none' && !settings.watermark) return blob;
  try {
    return await applyFrame(blob, {
      style: settings.frame ?? 'none',
      watermark: settings.watermark,
      device: settings.watermarkText,
      author: settings.watermarkAuthor,
      params: photo.analysis?.params,
    });
  } catch {
    return blob;
  }
}

function qualityLabel(quality: ImageQuality): string {
  if (quality === 'ultra') return '超清';
  if (quality === 'high') return '高清';
  return '标准';
}

/** 0.8.9：体检单里「正文之前有哪些页」—— 只为了给页编号，不影响排版 */
function reportFrontPages(
  settings: ExportSettings,
  photoCount: number,
  chapterCount: number,
): PageKind[] {
  const front: PageKind[] = [];
  if (settings.includeCover) front.push('cover');
  if (settings.includeOverview && photoCount > 0) {
    const grid = planOverviewGrid({
      count: photoCount,
      contentWidthCm: exportContentCm(settings),
      contentHeightCm: exportContentHeightCm(settings),
      minColumns: settings.overviewColumns,
      maxColumns: 6,
    });
    const perPage = Math.max(1, grid.columns * grid.rowsPerPage);
    const pages = Math.max(1, Math.ceil(photoCount / perPage));
    for (let i = 0; i < pages; i += 1) front.push('overview');
  }
  if (settings.preface && settings.preface.trim().length > 0) front.push('prose');
  for (let i = 0; i < chapterCount; i += 1) front.push('chapter');
  return front;
}

export async function exportToDocx(
  params: ExportToDocxParams,
): Promise<ExportResult & { report?: ExportAuditReport }> {
  const { project, photos, onProgress, outputDir } = params;
  // 0.8.8：Word 有自己的一份版面（排版台 · Word）；没单独存过就跟 PDF 那份
  const settings = withEdition(params.settings, 'word');
  const startedAt = Date.now();
  const exportDate = new Date();

  const startIndex = Math.max(0, QUALITY_LADDER.indexOf(settings.imageQuality));
  let currentQuality: ImageQuality = QUALITY_LADDER[startIndex] ?? 'high';
  let downgraded = false;

  try {
    for (let step = startIndex; step < QUALITY_LADDER.length; step += 1) {
      currentQuality = QUALITY_LADDER[step] ?? 'standard';
      if (step > startIndex) {
        downgraded = true;
        clearImageCache();
      }

      const edge = edgeFor(currentQuality);

      const images = new Map<string, EncodedImage>();
      for (const [index, photo] of photos.entries()) {
        onProgress?.({
          stage: 'collecting',
          current: index,
          total: photos.length,
          message:
            '正在准备第 ' + (index + 1) + '/' + photos.length + ' 张照片…',
          detail: '画质：' + qualityLabel(currentQuality),
        });
        const encoded = await encodeOne(photo, edge, settings);
        if (encoded) images.set(photo.id, encoded);
      }

      const thumbs = new Map<string, EncodedImage>();
      if (settings.includeOverview) {
        // 1.0.0.1：cover 才裁 3:2；contain 保留原画幅，让总览页如实呈现竖图的本来比例
        const thumbAspect = overviewCropMode(settings) === 'cover' ? 3 / 2 : undefined;
        for (const photo of photos) {
          const asset = await AssetRepository.get(photo.id, 'preview');
          if (!asset) continue;
          try {
            thumbs.set(
              photo.id,
              // 3:2 中心裁切 —— 总览页是整齐的方阵，宽高比统一的缩略图打印出来才好看
              await encodeImageForDocx(asset.blob, OVERVIEW_THUMB_EDGE, photo.id, thumbAspect),
            );
          } catch {
            // 单张缩略图失败就留空单元格
          }
        }
      }

      let coverImage: EncodedImage | undefined;
      if (settings.includeCover) {
        const coverId = settings.coverPhotoId ?? photos[0]?.id;
        if (coverId) {
          const asset = await AssetRepository.get(coverId, 'doc');
          if (asset) {
            try {
              coverImage = await encodeImageForDocx(asset.blob, COVER_IMAGE_EDGE, coverId);
            } catch {
              coverImage = undefined;
            }
          }
        }
      }

      onProgress?.({
        stage: 'rendering',
        current: photos.length,
        total: photos.length,
        message: '正在排版…',
      });

      // 0.5.2：编排台排过章节就按章节出书；没排过就走原来的平铺
      let chapters: { id: string; title: string; note: string; photoIds: string[] }[] = [];
      try {
        const book = await readBook(project.id);
        if (book && book.chapters.length > 0) {
          const validIds = new Set(photos.map((p) => p.id));
          chapters = book.chapters
            .map((chapter) => ({
              id: chapter.id,
              title: chapter.title,
              note: chapter.note,
              photoIds: chapter.photoIds.filter((id) => validIds.has(id)),
            }))
            .filter((chapter) => chapter.photoIds.length > 0 || chapter.title.trim().length > 0);
        }
      } catch {
        chapters = [];
      }

      // 0.8.9：排版时把「每页印了什么、哪些块被让位」记下来，作为导出体检的原料
      beginWordAudit();
      const document = buildDocument({
        project,
        photos,
        images,
        thumbs,
        coverImage,
        settings,
        exportDate,
        chapters,
      });
      onProgress?.({
        stage: 'packing',
        current: photos.length,
        total: photos.length,
        message: '正在打包文档…',
      });

      const blob = await Packer.toBlob(document);
      const bytes = blob.size;
      const pageNotes = endWordAudit();

      if (bytes > HARD_SIZE_LIMIT_MB * MB) {
        if (step < QUALITY_LADDER.length - 1) continue;

        return {
          ok: false,
          photoCount: photos.length,
          durationMs: Date.now() - startedAt,
          error: {
            code: 'EXPORT_FAILED',
            message:
              '文档约 ' +
              formatBytes(bytes) +
              '，超过 ' +
              HARD_SIZE_LIMIT_MB +
              'MB 上限，建议分两批导出',
          },
        };
      }

      // 0.9.0：文件名走统一模板（项目名里的 / \ : * 等会被清洗，否则 Windows 保存框直接失败）
      const fileName = renderFileName({
        template: settings.fileNameTemplate,
        projectName: project.name,
        date: exportDate,
        format: 'docx',
        photoCount: photos.length,
      });
      const saved = await saveDocument(blob, fileName, outputDir);

      onProgress?.({
        stage: 'done',
        current: photos.length,
        total: photos.length,
        message: '已生成 ' + formatBytes(bytes),
      });

      return {
        ok: true,
        fileName,
        bytes,
        photoCount: photos.length,
        durationMs: Date.now() - startedAt,
        downgraded,
        filePath: saved.filePath,
        failedReason: saved.failedReason,
        report: buildDocxReport({
          fileName,
          photoCount: photos.length,
          front: reportFrontPages(settings, photos.length, chapters.length),
          notes: pageNotes,
        }),
      };
    }

    return {
      ok: false,
      photoCount: photos.length,
      durationMs: Date.now() - startedAt,
      error: { code: 'EXPORT_FAILED', message: '导出版本超出体积上限' },
    };
  } catch (error) {
    return {
      ok: false,
      photoCount: photos.length,
      durationMs: Date.now() - startedAt,
      error: {
        code: 'EXPORT_FAILED',
        message: error instanceof Error ? error.message : '导出失败',
      },
    };
  } finally {
    clearImageCache();
  }
}
