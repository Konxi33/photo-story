// src/app/projects/page.tsx
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowUpRight,
  Download,
  Package,
  FolderOpen,
  HardDrive,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';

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
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { FadeImg } from '@/components/ui/fade-img';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useListKeys } from '@/components/ui/use-list-keys';
import { Label } from '@/components/ui/label';
import {
  APP_DESCRIPTION,
  DEFAULT_EXPORT_SETTINGS,
  ROUTES,
} from '@/config/app';
import { downloadBackup, exportProjectBackup, importProjectBackup } from '@/lib/backup';
import {
  downloadZpgs,
  exportProjectToZpgs,
  importProjectFromZpgs,
} from '@/lib/package/zpgs';
import { AssetRepository, ProjectRepository } from '@/lib/db';
import { repairInterruptedPhotos } from '@/lib/db/repair';
import { getStorageUsage } from '@/lib/storage/usage';
import { veilIn } from '@/lib/page-veil';
import { cn, formatBytes, formatDate, randomId } from '@/lib/utils';
import { DOMAIN_SCHEMA_VERSION } from '@/types/domain';
import type { Project, ProjectSummary, StorageUsage } from '@/types/domain';

/** IndexedDB 卡住时不要让页面一直转圈 */
const LOAD_TIMEOUT_MS = 5000;

export default function ProjectsPage() {
  const router = useRouter();

  /**
   * 0.8.1：所有「进项目」的入口都走这一个函数。
   * 项目工作台不经过 AppShell，所以拿不到普通页面的 3D 转场；这里先把帷幕
   * 盖上再跳，工作台挂载后再抹掉。veilIn 只加一层 DOM、不拦默认行为，所以
   * 卡片本身的 Link 语义（中键、Ctrl+点击）都还在。
   */
  const openProject = (id: string, projectName?: string): void => {
    veilIn(projectName);
    router.push(ROUTES.project(id));
  };

  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [usage, setUsage] = useState<StorageUsage | null>(null);

  // 0.9.4：书架先扫一遍再决定打开哪一本 —— j / k 移一格、Enter 打开。
  // 书架最多八本，用键盘扫比把指针从页面中间移到右上角再点省事得多。
  const listKeys = useListKeys({
    count: projects?.length ?? 0,
    onOpen: useCallback(
      (index: number) => {
        const target = projects?.[index];
        if (target) openProject(target.id, target.name);
      },
      // openProject 是每次渲染新建的函数，但它只依赖 router，用不到进依赖
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [projects],
    ),
  });

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);

  const [renameTarget, setRenameTarget] = useState<ProjectSummary | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      // 0.9.0：超时**不能**用空数组把列表覆盖掉 —— 库大或首次打开 IndexedDB 慢的时候，
      // 用户会看到「一个项目都没有」，比一直转圈更像数据丢了。
      // 现在超时只结束 loading 并提示「读得慢，点重试」，真正的结果回来再渲染。
      let timedOut = false;
      const list = await Promise.race([
        ProjectRepository.list(),
        new Promise<null>((resolve) =>
          setTimeout(() => {
            timedOut = true;
            resolve(null);
          }, LOAD_TIMEOUT_MS),
        ),
      ]);
      if (list) setProjects(list);
      if (timedOut) {
        toast.warning('读取项目列表有点慢', {
          description: '库比较大或本地磁盘正在忙，稍等一下或点右上角重试。你的项目都还在。',
        });
      }
    } catch (error) {
      toast.error('读取项目列表失败', { description: (error as Error).message });
      setProjects([]);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      // 中断修复不能阻塞列表加载：IndexedDB 慢或被锁时会一直等下去
      void repairInterruptedPhotos().catch(() => undefined);
      // 0.9.0：本地数据是按 origin 存进 IndexedDB 的（http://127.0.0.1:<端口>）。
      // 3939 被别的程序占着时主进程会换端口启动，用户看到的是一个空库，很容易以为项目丢了。
      // 这里把真实原因说出来，并提供「重启回到默认端口」。
      void (async () => {
        try {
          // 桥的类型声明在 src/types/desktop.d.ts 里由主进程维护；这一项还没写进去时
          // 用局部类型兜住，避免整个项目 tsc 挂掉（运行时仍然是同一个 window.photoStory）。
          const bridge = window.photoStory as
            | (typeof window.photoStory & {
                getStorageInfo?: () => Promise<{
                  // 0 = 用的就是默认端口；非 0 = 实际端口
                  fallbackPort?: number;
                  preferredPort?: number;
                  port?: number;
                  dataRelinked?: boolean;
                }>;
              })
            | undefined;
          const info = await bridge?.getStorageInfo?.();
          if (info?.fallbackPort) {
            if (info.dataRelinked) {
              // 库已经接到新端口了，项目照常可见 —— 只做一次安静的说明，不吓人
              toast.info('默认端口被占用，已改用 ' + info.fallbackPort + ' 端口', {
                description: '这次用的是 ' + info.fallbackPort + ' 端口，本地项目已经一并接过来，数据不受影响。',
                duration: 8000,
              });
            } else {
              toast.warning('这次没能用默认端口打开', {
                description:
                  '端口 ' +
                  info.preferredPort +
                  ' 被别的程序占着，应用这次改用 ' +
                  info.fallbackPort +
                  ' 端口，所以暂时看不到原来的项目。关掉占用 ' +
                  info.preferredPort +
                  ' 的程序后重启即可恢复。',
                duration: 12000,
                action: {
                  label: '知道了',
                  onClick: () => undefined,
                },
              });
            }
          }
        } catch {
          /* 网页模式下没有这个桥，忽略 */
        }
      })();
      await refresh();
      setUsage(await getStorageUsage().catch(() => null));
    })();
  }, [refresh]);

  // 0.6.4：批量识别时，本机同一个源上的长请求会把浏览器的连接占满，
  // 这时点项目卡要等好几秒到几十秒才跳（用户感受就是「点项目进不去」）。
  // 列表出来后就把每个项目页的 RSC 载荷预先取回来，点进去直接用缓存，不再等网络。
  useEffect(() => {
    if (!projects || projects.length === 0) return;
    projects.slice(0, 24).forEach((project) => {
      router.prefetch(ROUTES.project(project.id));
    });
  }, [projects, router]);

  const handleCreate = async (): Promise<void> => {
    // 回车与点击可能在同一帧连发，用创建中的状态挡掉重复提交
    if (creating) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error('请输入项目名');
      return;
    }

    setCreating(true);
    try {
      const project: Project = {
        id: randomId(),
        name: trimmed,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        exportSettings: { ...DEFAULT_EXPORT_SETTINGS },
        schemaVersion: DOMAIN_SCHEMA_VERSION,
      };
      await ProjectRepository.create(project);
      setName('');
      setOpen(false);
      openProject(project.id, project.name);
    } catch (error) {
      toast.error('创建项目失败', { description: (error as Error).message });
    } finally {
      setCreating(false);
    }
  };

  const handleRename = async (): Promise<void> => {
    if (renaming) return;
    const trimmed = renameName.trim();
    if (!renameTarget || !trimmed) {
      toast.error('请输入项目名');
      return;
    }
    setRenaming(true);
    try {
      await ProjectRepository.rename(renameTarget.id, trimmed);
      setRenameTarget(null);
      await refresh();
      toast.success('已重命名');
    } catch (error) {
      toast.error('重命名失败', { description: (error as Error).message });
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteProject = async (): Promise<void> => {
    if (!deleteTarget) return;
    try {
      await ProjectRepository.delete(deleteTarget.id);
      setDeleteTarget(null);
      await refresh();
      toast.success('项目已删除', { description: '照片与图片资源已一并清理' });
    } catch (error) {
      toast.error('删除失败', { description: (error as Error).message });
    }
  };

  const handleBackup = async (target: ProjectSummary): Promise<void> => {
    try {
      const json = await exportProjectBackup(target.id);
      if (!json) throw new Error('项目不存在');
      downloadBackup(json, target.name);
      toast.success('备份已生成', {
        description: '包含 ' + target.photoCount + ' 张照片的原图与生成内容',
      });
    } catch (error) {
      toast.error('备份失败', { description: (error as Error).message });
    }
  };

  /** 0.3.4：打包成 .zpgs，可拿到另一台电脑打开 */
  const handleExportZpgs = async (target: ProjectSummary): Promise<void> => {
    try {
      const result = await exportProjectToZpgs(target.id);
      if (!result) throw new Error('项目不存在');
      downloadZpgs(result.blob, result.fileName);
      toast.success('项目包已生成', {
        description: target.photoCount + ' 张照片 · 可在另一台电脑用「打开项目包」导入',
      });
    } catch (error) {
      toast.error('打包失败', { description: (error as Error).message });
    }
  };

  const handleImportFile = async (file: File | null): Promise<void> => {
    if (!file || importing) return;
    setImporting(true);
    try {
      // .zpgs 是二进制项目包，JSON 是旧版备份，按扩展名分流
      if (file.name.toLowerCase().endsWith('.zpgs')) {
        const result = await importProjectFromZpgs(file);
        await refresh();
        toast.success('项目包已打开', {
          description: result.projectName + ' · ' + result.photoCount + ' 张照片',
        });
        openProject(result.projectId, result.projectName);
      } else {
        const text = await file.text();
        const result = await importProjectBackup(text);
        await refresh();
        toast.success('导入成功', { description: '已恢复 ' + result.photoCount + ' 张照片' });
        openProject(result.projectId);
      }
    } catch (error) {
      toast.error('导入失败', { description: (error as Error).message });
    } finally {
      setImporting(false);
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const totalPhotos = (projects ?? []).reduce((sum, p) => sum + p.photoCount, 0);

  return (
    <AppShell
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="ps-pressable shrink-0 text-ink-mid"
          disabled={importing}
          onClick={() => importInputRef.current?.click()}
        >
          {importing ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : (
            <Upload className="mr-1.5 h-4 w-4" />
          )}
          <span className="hidden sm:inline">导入备份</span>
        </Button>
      }
    >
    <div className="ps-page pb-10">

      <input
        ref={importInputRef}
        type="file"
        accept=".zpgs,.json,application/json,application/zip"
        className="hidden"
        onChange={(e) => void handleImportFile(e.target.files?.[0] ?? null)}
      />

      {/* Hero
          0.8.8：这里原来是 4 个 ps-enter（0/60/120/180ms）叠在 ps-page-next 里面 ——
          一层透明位移 + 四个各自带位移的淡入 + 底下列表的 ps-stagger，
          同一次导航播三套动画，眼睛看到的就是「抖」。路由转场现在只做 opacity，
          这个 header 跟着页面一起淡进来就够，不再自己动。 */}
      <header className="pt-7 pb-8">
        <p className="ps-cap flex items-center gap-2">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-copper" />
          Photo Story
        </p>
        <h1 className="ps-display mt-3.5 text-[30px] text-ink sm:text-[40px]">
          把照片，写成一册
        </h1>
        <p className="mt-3.5 max-w-[34rem] text-[13px] leading-[1.75] break-words text-ink-mid">
          {APP_DESCRIPTION}。挑一组照片交给它，写标题、故事与拍摄手法，最后排成一册 Word。
        </p>

        <div className="mt-7 flex flex-wrap items-center gap-2.5">
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="lg" className="ps-sheen h-10 px-5">
                <Plus className="mr-1.5 h-4 w-4" />
                新建项目
              </Button>
            </DialogTrigger>

            <DialogContent className="sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>新建项目</DialogTitle>
                <DialogDescription>给这段照片一个名字，之后可以随时改。</DialogDescription>
              </DialogHeader>

              <div className="grid gap-2 py-2">
                <Label htmlFor="project-name">项目名</Label>
                <Input
                  id="project-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：2026 秋 · 皖南"
                  maxLength={40}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreate();
                  }}
                />
              </div>

              <DialogFooter>
                <Button variant="ghost" onClick={() => setOpen(false)} disabled={creating}>
                  取消
                </Button>
                <Button onClick={() => void handleCreate()} disabled={creating}>
                  {creating ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                  确定
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Button
            size="lg"
            variant="outline"
            className="h-10 px-5"
            onClick={() => importInputRef.current?.click()}
            disabled={importing}
          >
            <Upload className="mr-1.5 h-4 w-4" />
            导入备份
          </Button>

          <span className="ml-1 text-[11.5px] text-ink-faint tabular-nums">
            {totalPhotos > 0
              ? `${projects?.length ?? 0} 个项目 · ${totalPhotos} 张照片`
              : '所有数据只存在这台电脑'}
          </span>
        </div>
      </header>

      {/* 列表 */}
      <section className="flex-1">
        <div className="mb-4 flex items-baseline gap-3">
          <h2 className="ps-eyebrow">我的项目</h2>
          <span aria-hidden className="h-px flex-1 bg-line/60" />
          <span className="text-[11px] text-ink-faint tabular-nums">
            {projects === null ? '读取中…' : `共 ${projects.length} 个`}
          </span>
        </div>

        {projects === null ? (
          // 0.8.8：骨架和真卡必须**同一套几何**：
          // 第一本占两格 + aspect-16/9，其余 aspect-16/10，页脚同高。
          // 以前骨架一律 aspect-16/10、页脚两行字，换成真卡时整块高度跳一下 = 闪一下。
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className={cn(
                  'overflow-hidden rounded-[14px] border border-line/60',
                  i === 0 && 'sm:col-span-2',
                )}
              >
                <div className={cn('ps-skeleton', i === 0 ? 'aspect-16/9' : 'aspect-16/10')} />
                <div className="flex items-center gap-2 px-4 py-3">
                  <div className="ps-skeleton h-5 w-14 rounded-md" />
                  <div className="ps-skeleton h-3 w-20 rounded" />
                  <div className="ps-skeleton ml-auto h-3 w-16 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : projects.length === 0 ? (
          <EmptyState
            onCreate={() => setOpen(true)}
            onImport={() => importInputRef.current?.click()}
          />
        ) : (
          <div className="ps-stagger grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((project, index) => (
              <ProjectCard
                key={project.id}
                project={project}
                active={listKeys.activeIndex === index}
                // 0.7.5：第一本占两格、封面更宽 —— 书架不该是等大的九宫格，
                // 最近在做的这一本应该一眼就能认出来。
                featured={index === 0}
                onOpen={() => openProject(project.id, project.name)}
                onRename={() => {
                  setRenameTarget(project);
                  setRenameName(project.name);
                }}
                onBackup={() => void handleBackup(project)}
                onPackage={() => void handleExportZpgs(project)}
                onDelete={() => setDeleteTarget(project)}
              />
            ))}

            {/* 0.7.3：书架别留半宫格空着 —— 末尾放一块虚线「新建」，空状态也算入口 */}
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="group flex min-h-[190px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line/70 bg-surface-2/20 text-[12px] text-ink-faint transition-colors duration-300 hover:border-copper/45 hover:bg-surface-2/40 hover:text-ink"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-line/70 bg-surface-2/60 transition-colors group-hover:border-copper/40 group-hover:text-copper">
                <Plus className="h-4 w-4" strokeWidth={1.8} />
              </span>
              新建一本
            </button>
          </div>
        )}
      </section>

      {/* 重命名 */}
      <Dialog open={renameTarget !== null} onOpenChange={(v) => !v && setRenameTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>重命名项目</DialogTitle>
            <DialogDescription>改完点确定，立即生效。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-2">
            <Label htmlFor="rename-name">项目名</Label>
            <Input
              id="rename-name"
              value={renameName}
              maxLength={40}
              autoFocus
              onChange={(e) => setRenameName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRename();
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRenameTarget(null)}>
              取消
            </Button>
            <Button onClick={() => void handleRename()} disabled={renaming}>确定</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              删除项目「{deleteTarget?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              项目里的 {deleteTarget?.photoCount ?? 0} 张照片、生成的内容与图片资源会一并删除，无法恢复。建议先备份。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void handleDeleteProject()}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 页脚 */}
      <footer className="mt-14 border-t border-line/50 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-ink-faint">
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="h-3 w-3" />
            本地存储
          </span>
          {usage && usage.quota > 0 ? (
            <div className="flex items-center gap-2.5">
              <div className="h-[3px] w-36 overflow-hidden rounded-full bg-ink/8">
                <div
                  className="h-full rounded-full bg-ink/45 transition-[width] duration-700 ease-[var(--ease-out)]"
                  style={{
                    width: `max(4px, ${Math.min(100, Math.round((usage.usage / usage.quota) * 100))}%)`,
                  }}
                />
              </div>
              <span className="tabular-nums">
                已用 {formatBytes(usage.usage)} / 可用约 {formatBytes(usage.quota)}
              </span>
            </div>
          ) : (
            <span>统计中…</span>
          )}
        </div>
      </footer>
    </div>
    </AppShell>
  );
}

/* -------------------------------- 项目卡片 ------------------------------- */

function ProjectCard({
  project,
  featured = false,
  active = false,
  onOpen,
  onRename,
  onBackup,
  onPackage,
  onDelete,
}: {
  project: ProjectSummary;
  featured?: boolean;
  /** 键盘扫书架时，当前正停在这一本上（j / k 移动） */
  active?: boolean;
  onOpen: () => void;
  onRename: () => void;
  onBackup: () => void;
  onPackage: () => void;
  onDelete: () => void;
}) {
  const isComplete = project.successCount >= project.photoCount && project.photoCount > 0;
  return (
    <article
      className={cn(
        'group relative overflow-hidden rounded-[14px] border border-line/60 bg-surface transition-[transform,box-shadow,border-color] duration-[380ms] ease-[var(--ease-out)] hover:-translate-y-1 hover:border-ink/15 hover:shadow-[var(--elev-hover)]',
        featured && 'sm:col-span-2',
        active && 'ps-list-active',
      )}
    >
      {/* 0.6.4 修：整张卡改成真正的链接。重生成进行中时 React 的 onClick 偶发丢失，
          以前靠 onClick 跳转就会「点项目进不去」；链接由浏览器兜底，点了就一定能进。 */}
      <Link
        href={ROUTES.project(project.id)}
        // 0.8.5：改成按下就盖帷幕。onClick 要等松开鼠标，那几十毫秒里
        // 导航可能已经提交了，帷幕还没盖上 —— 看起来就是「一闪」。
        onPointerDown={() => veilIn(project.name)}
        onClick={() => veilIn(project.name)}
        aria-label={`打开项目 ${project.name}`}
        className="block cursor-pointer rounded-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink/40"
      >
      <div className={cn('relative overflow-hidden bg-surface-2', featured ? 'aspect-16/9' : 'aspect-16/10')}>
        <ProjectCover coverPhotoId={project.coverPhotoId} fallback={project.name} />

        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/72 via-black/22 to-transparent px-4 pt-12 pb-3">
          <h3
            className={cn(
              'truncate font-semibold tracking-[-0.01em] text-white drop-shadow-sm',
              featured ? 'ps-card-title-serif text-[clamp(18px,2.1vw,24px)]' : 'text-[16px]',
            )}
          >
            {project.name}
          </h3>
        </div>

        {/* 0.4.2：封面底部进度条——不用点进去就知道这个项目做完了没有 */}
        {project.photoCount > 0 && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 flex h-[3px] bg-white/25"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={project.photoCount}
            aria-valuenow={project.successCount}
            aria-label="生成进度"
          >
            {/* 0.8.8：去掉 transition-[width]。原来的 500ms 过渡会让这条 3px 的进度条
                逐帧改宽度 → 每帧一次布局，卡片网格跟着重排。
                现在宽度只在数据变化时写一次（静态宽度不产生逐帧布局），所以直接跳变。 */}
            <span
              className="h-full bg-copper/90"
              style={{ width: `${(project.successCount / project.photoCount) * 100}%` }}
            />
            <span
              className="h-full bg-rose-400/80"
              style={{ width: `${(project.failedCount / project.photoCount) * 100}%` }}
            />
          </div>
        )}

        <span className="pointer-events-none absolute top-2.5 left-2.5 flex h-6 -translate-y-1 items-center gap-1 rounded-md bg-black/55 px-2 text-[10.5px] text-white opacity-0 transition-all duration-300 group-hover:translate-y-0 group-hover:opacity-100">
          打开
          <ArrowUpRight className="h-3 w-3" />
        </span>
      </div>

      <div className="flex items-center gap-2 px-4 py-3">
        <span className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-mid tabular-nums">
          {project.photoCount} 张
        </span>
        <span
          className={cn(
            'inline-flex items-center gap-1 text-[11px] tabular-nums',
            isComplete ? 'text-ink-faint' : 'text-amber-600 dark:text-amber-500',
          )}
        >
          <i
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              isComplete ? 'bg-copper' : 'bg-amber-500',
            )}
          />
          {isComplete ? '全部完成' : `完成 ${project.successCount}/${project.photoCount}`}
        </span>
        {project.failedCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[11px] text-destructive">
            <i className="h-1.5 w-1.5 rounded-full bg-red-500" />
            失败 {project.failedCount}
          </span>
        )}
        <span className="ml-auto text-[11px] text-ink-faint tabular-nums">
          {formatDate(project.updatedAt)}
        </span>
        <ArrowUpRight className="h-3.5 w-3.5 text-ink-faint opacity-0 transition-all duration-300 group-hover:translate-x-0.5 group-hover:opacity-100" />
      </div>
      </Link>

      <div className="absolute top-2.5 right-2.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`${project.name} 的更多操作`}
              className="h-7 w-7 rounded-md bg-black/55 text-white opacity-0 transition-all duration-300 group-hover:opacity-100 hover:bg-black/55"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onOpen}>打开</DropdownMenuItem>
            <DropdownMenuItem onClick={onRename}>
              <Pencil className="mr-2 h-3.5 w-3.5" />
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onBackup}>
              <Download className="mr-2 h-3.5 w-3.5" />
              备份
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onPackage}>
              <Package className="mr-2 h-3.5 w-3.5" />
              打包为 .zpgs
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={onDelete}>
              <Trash2 className="mr-2 h-3.5 w-3.5" />
              删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  );
}

function ProjectCover({ coverPhotoId, fallback }: { coverPhotoId?: string; fallback: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!coverPhotoId) return;

    let cancelled = false;
    let objectUrl: string | null = null;

    void (async () => {
      try {
        const asset = await AssetRepository.get(coverPhotoId, 'preview');
        if (!asset || cancelled) return;
        objectUrl = URL.createObjectURL(asset.blob);
        setUrl(objectUrl);
      } catch {
        // 封面读不到就用文字占位
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [coverPhotoId]);

  if (url) {
    return (
      <FadeImg
        src={url}
        alt={`${fallback} 的封面`}
        className="h-full w-full object-cover transition-transform duration-[900ms] ease-[var(--ease-out)] group-hover:scale-[1.045]"
      />
    );
  }

  // 没有封面：用项目名首字做淡色大字水印，比灰块体面
  return (
    <div className="flex h-full w-full items-center justify-center bg-surface-2">
      <span className="text-[58px] leading-none font-semibold tracking-[-0.04em] text-ink/8 select-none">
        {fallback.slice(0, 1)}
      </span>
    </div>
  );
}

function EmptyState({ onCreate, onImport }: { onCreate: () => void; onImport: () => void }) {
  return (
    // 0.9.0：空态从「一块虚线大白 + 居中文字」改成左边说清楚能做什么、
    // 右边三本压着灰条的书脊占位 —— 用户第一眼看到的是成品的样子。
    <div className="ps-empty ps-content-in">
      <div className="ps-empty-inner">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span className="ps-empty-mark">
              <FolderOpen className="h-4 w-4" strokeWidth={1.6} />
            </span>
            <p className="ps-empty-title">还没有项目</p>
          </div>
          <p className="ps-empty-desc mt-2.5">
            一个项目就是一册书。新建一个，把一次旅行、一段日子的照片放进去，
            它会按拍摄日期分好章，写好每一页的标题和故事。
          </p>
          <p className="mt-1.5 text-[11.5px] text-ink-faint">
            支持 JPG / PNG / WebP · 数据只保存在这台电脑
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button size="sm" className="h-8 rounded-full px-3.5" onClick={onCreate}>
              <Plus className="mr-1.5 h-4 w-4" />
              新建第一个项目
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8 rounded-full px-3.5"
              onClick={onImport}
            >
              <Upload className="mr-1.5 h-4 w-4" />
              导入备份
            </Button>
          </div>
        </div>
        <div aria-hidden className="hidden w-[236px] shrink-0 grid-cols-3 items-end gap-2 sm:grid">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className={cn('ps-sample-card px-1.5 pt-1.5 pb-2', index === 1 && 'pb-4')}
            >
              <span className="ps-skeleton block aspect-[3/4] w-full rounded-[5px]" />
              <span className="mx-auto mt-2 block h-1.5 w-3/4 rounded bg-ink/10" />
              <span className="mx-auto mt-1 block h-1.5 w-1/2 rounded bg-ink/[0.06]" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
