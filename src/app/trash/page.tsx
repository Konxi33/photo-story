'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';

import { AppShell } from '@/components/app-shell';
import { PageHero } from '@/components/page-hero';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { AssetRepository, PhotoRepository, ProjectRepository } from '@/lib/db/repository';
import type { Photo } from '@/types/domain';

interface TrashRow {
  photo: Photo;
  projectName: string;
  url?: string;
}

function formatStamp(value: number | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function TrashPage() {
  const [rows, setRows] = useState<TrashRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 缩略图 blob URL 用 ref 记着，在普通循环里 revoke（setState updater 里 revoke
  // 在卸载时根本不会执行，StrictMode 下还会执行两次）。
  const urlsRef = useRef<string[]>([]);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const [photos, projects] = await Promise.all([
        PhotoRepository.listDeleted(),
        ProjectRepository.list(),
      ]);
      const names = new Map(projects.map((item) => [item.id, item.name]));
      const next: TrashRow[] = [];
      for (const photo of photos) {
        let url: string | undefined;
        try {
          const asset = await AssetRepository.get(photo.id, 'preview');
          if (asset) url = URL.createObjectURL(asset.blob);
        } catch {
          // 缩略图缺失就不显示，不影响恢复
        }
        next.push({ photo, projectName: names.get(photo.projectId) ?? '已删除的项目', url });
      }
      for (const url of urlsRef.current) URL.revokeObjectURL(url);
      urlsRef.current = next
        .map((row) => row.url)
        .filter((url): url is string => typeof url === 'string');
      setRows(next);
    } catch (error) {
      toast.error('读取回收站失败', { description: (error as Error).message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      for (const url of urlsRef.current) URL.revokeObjectURL(url);
      urlsRef.current = [];
    };
  }, [load]);

  const totalSize = useMemo(
    () => rows.reduce((sum, row) => sum + (row.photo.fileSize || 0), 0),
    [rows],
  );

  const handleRestore = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      await PhotoRepository.restore(ids);
      await load();
      toast.success('已恢复 ' + ids.length + ' 张', { description: '照片回到原来的项目里了' });
    } catch (error) {
      toast.error('恢复失败', { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handlePurge = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      await PhotoRepository.purge(ids);
      await load();
      toast.success('已彻底删除 ' + ids.length + ' 张', { description: '这一步不能撤销' });
    } catch (error) {
      toast.error('彻底删除失败', { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell
      actions={
        rows.length > 0 ? (
          <div className="flex items-center gap-2">
            <Button
              disabled={busy}
              onClick={() => void handleRestore(rows.map((row) => row.photo.id))}
              size="sm"
              variant="ghost"
            >
              <Undo2 className="size-4" />
              全部恢复
            </Button>
            <Button
              disabled={busy}
              onClick={() => setConfirmOpen(true)}
              size="sm"
              variant="ghost"
            >
              <Trash2 className="size-4" />
              清空
            </Button>
          </div>
        ) : null
      }
    >
      <div className="ps-page grid gap-5">
        <PageHero
          size="compact"
          eyebrow="Trash"
          title="回收站"
          description="删除的照片会先来这里，随时能恢复。确认不要了再彻底删除——那一步才真的把图片从磁盘上抹掉。"
          divider={false}
          className="mb-0"
        />

        {loading ? (
          <div className="grid gap-3">
            {[0, 1, 2].map((index) => (
              <div className="ps-skeleton h-[86px] rounded-2xl" key={index} />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="ps-empty ps-content-in">
            <div className="ps-empty-inner">
              <div className="flex min-w-0 gap-3">
                <span className="ps-empty-mark">
                  <Trash2 className="h-4 w-4" strokeWidth={1.6} />
                </span>
                <div className="min-w-0">
                  <p className="ps-empty-title">回收站是空的</p>
                  <p className="ps-empty-desc mt-1">
                    在项目里删照片时，它们会先落到这里，8 秒内还能撤销；超过 8 秒也仍可恢复，
                    只有点「彻底删除」才会真的从磁盘上抹掉。
                  </p>
                </div>
              </div>
              <div className="ps-empty-sample hidden w-[224px] shrink-0 grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-1.5 text-[10px] text-ink-faint sm:grid">
                <span className="ps-sample-card py-2 text-center">删除</span>
                <span aria-hidden>→</span>
                <span className="ps-sample-card py-2 text-center">可撤销</span>
                <span aria-hidden>→</span>
                <span className="ps-sample-card py-2 text-center">回收站</span>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-soft">
              <span className="tabular-nums">{rows.length} 张</span>
              <span className="text-ink-faint">·</span>
              <span className="tabular-nums">{(totalSize / 1024 / 1024).toFixed(1)} MB</span>
              <span className="text-ink-faint">· 恢复后会回到原来项目的原位置</span>
            </div>

            <ul className="ps-list ps-content-in">
              {rows.map((row) => (
                <li className="ps-list-row gap-4" data-interactive="true" key={row.photo.id}>
                  <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-[10px] bg-ink/6">
                    {row.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        alt={row.photo.fileName}
                        className="size-full object-cover"
                        src={row.url}
                      />
                    ) : (
                      <span className="text-[10px] text-ink-faint">无预览</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] text-ink">
                      {row.photo.analysis?.title?.trim() || row.photo.fileName}
                    </p>
                    <p className="mt-0.5 truncate text-[11.5px] text-ink-faint">
                      {row.projectName} · 删除于 {formatStamp(row.photo.deletedAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      aria-label={'恢复 ' + row.photo.fileName}
                      disabled={busy}
                      onClick={() => void handleRestore([row.photo.id])}
                      size="sm"
                      variant="ghost"
                    >
                      <RotateCcw className="size-4" />
                      恢复
                    </Button>
                    <Button
                      aria-label={'彻底删除 ' + row.photo.fileName}
                      disabled={busy}
                      onClick={() => void handlePurge([row.photo.id])}
                      size="sm"
                      variant="ghost"
                    >
                      <Trash2 className="size-4" />
                      彻底删除
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <AlertDialog onOpenChange={setConfirmOpen} open={confirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空回收站？</AlertDialogTitle>
            <AlertDialogDescription>
              这会彻底删除 {rows.length} 张照片和它们的原图、预览，无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmOpen(false);
                void handlePurge(rows.map((row) => row.photo.id));
              }}
            >
              彻底删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
