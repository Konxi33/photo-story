// src/app/lab/page.tsx
// 文案实验室：一次生成四条不同写法的标题与故事，并排比较，挑一条用。
// 工作台里的「重新生成」是碰运气——不满意就再点一次，不知道下一次会变成什么样。
// 实验室换了个做法：同时给你四个角度，好坏一眼可比，好的直接采用。

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, FlaskConical, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { toast } from 'sonner';

import { AppShell } from '@/components/app-shell';
import { ModuleGuide } from '@/components/module-guide';
import { PageHero } from '@/components/page-hero';
import { Button } from '@/components/ui/button';
import { FadeImg } from '@/components/ui/fade-img';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ROUTES } from '@/config/app';
import { analyzePhotoLocally } from '@/lib/ai/client';
import { AssetRepository, PhotoRepository, ProjectRepository } from '@/lib/db';
import { cn, withTimeout } from '@/lib/utils';
import type { Photo, PhotoAnalysis, ProjectSummary, TitleStyle } from '@/types/domain';

interface Angle {
  id: string;
  label: string;
  note: string;
  titleStyle: TitleStyle;
  narrativeStyle: 'essay' | 'documentary' | 'prose-poem' | 'diary' | 'terse';
}

const ANGLES: Angle[] = [  {
    id: 'essay',
    label: '文学随笔',
    note: '从一个细节起笔，克制，结尾落回画面',
    titleStyle: 'scene',
    narrativeStyle: 'essay',
  },
  {
    id: 'terse',
    label: '四字硬句',
    note: '标题极短，句子短促，靠并置产生意思',
    titleStyle: 'moment',
    narrativeStyle: 'terse',
  },
  {
    id: 'cinema',
    label: '电影纪实',
    note: '像镜头的名字，只写看到的，不写心里话',
    titleStyle: 'state',
    narrativeStyle: 'documentary',
  },
  {
    id: 'symbol',
    label: '隐喻散文诗',
    note: '意象密一点，标题留白到读者自己懂',
    titleStyle: 'symbol',
    narrativeStyle: 'prose-poem',
  },
];

/**
 * 0.9.0：四条候选还没生成时，卡片里先放一段灰阶示例。
 * 空卡片只写「点左边的生成四种写法」等于什么都没说；给一句真实语感的样张，
 * 用户一眼就知道「文学随笔」和「四字硬句」到底差在哪。
 */
const ANGLE_SAMPLES: Record<string, { title: string; story: string }> = {
  essay: {
    title: '雨停之后，屋檐还在滴水',
    story:
      '台阶湿得发亮。她站在门里，没有走出来，也没有回去，像是等一句还没想好的话。',
  },
  terse: {
    title: '雨停 · 屋檐 · 一人',
    story: '雨停。屋檐滴水。人没有动。光从云后出来，落在半张脸上。',
  },
  cinema: {
    title: '门里门外',
    story: '固定机位。前景是滴水的檐口，人物在门框三分之一处，逆光，不说话。',
  },
  symbol: {
    title: '水声替她把话说完',
    story: '屋檐把一场雨慢慢交还给人间，一滴一滴，像有人替她把没说的话说完了。',
  },
};

interface Candidate {
  angleId: string;
  status: 'loading' | 'ok' | 'error';
  analysis?: PhotoAnalysis;
  error?: string;
  applied?: boolean;
}

type CandidateMap = Record<string, Record<string, Candidate>>;

export default function LabPage() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [projectId, setProjectId] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [activeId, setActiveId] = useState<string>('');
  const [candidates, setCandidates] = useState<CandidateMap>({});
  const [busy, setBusy] = useState(false);

  const urlsRef = useRef<Record<string, string>>({});
  const cancelRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const list = await withTimeout(ProjectRepository.list(), 5000, []);
      if (cancelled) return;
      setProjects(list);
      if (list.length > 0) setProjectId((prev) => prev || list[0]!.id);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void (async () => {
      const list = await withTimeout(PhotoRepository.listByProject(projectId), 5000, []);
      if (cancelled) return;
      const usable = list.filter((p) => p.status === 'success');
      setPhotos(usable);
      setActiveId((prev) => (usable.some((p) => p.id === prev) ? prev : (usable[0]?.id ?? '')));

      for (const url of Object.values(urlsRef.current)) URL.revokeObjectURL(url);
      urlsRef.current = {};
      const urls: Record<string, string> = {};
      for (const photo of usable) {
        try {
          const asset =
            (await AssetRepository.get(photo.id, 'preview')) ??
            (await AssetRepository.get(photo.id, 'original'));
          if (asset) urls[photo.id] = URL.createObjectURL(asset.blob);
        } catch {
          // 单张失败忽略
        }
      }
      if (!cancelled) {
        urlsRef.current = urls;
        setPreviews(urls);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(
    () => () => {
      for (const url of Object.values(urlsRef.current)) URL.revokeObjectURL(url);
    },
    [],
  );

  const active = useMemo(() => photos.find((p) => p.id === activeId), [photos, activeId]);
  const activeCandidates = candidates[activeId] ?? {};
  const existingTitles = useMemo(
    () =>
      photos
        .map((p) => p.analysis?.title)
        .filter((t): t is string => Boolean(t && t.trim()))
        .slice(0, 200),
    [photos],
  );

  const update = useCallback((photoId: string, angleId: string, next: Candidate) => {
    setCandidates((prev) => ({
      ...prev,
      [photoId]: { ...(prev[photoId] ?? {}), [angleId]: next },
    }));
  }, []);

  const generate = useCallback(async () => {
    if (!active || busy) return;
    const photo = active;
    cancelRef.current = false;
    setBusy(true);
    setCandidates((prev) => ({
      ...prev,
      [photo.id]: Object.fromEntries(ANGLES.map((a) => [a.id, { angleId: a.id, status: 'loading' }])),
    }));

    const blob = await (async () => {
      const asset =
        (await AssetRepository.get(photo.id, 'ai')) ??
        (await AssetRepository.get(photo.id, 'preview')) ??
        (await AssetRepository.get(photo.id, 'original'));
      return asset?.blob ?? null;
    })();

    if (!blob) {
      setCandidates((prev) => ({
        ...prev,
        [photo.id]: Object.fromEntries(
          ANGLES.map((a) => [
            a.id,
            { angleId: a.id, status: 'error', error: '读不到这张照片的图片数据' },
          ]),
        ),
      }));
      setBusy(false);
      toast.error('读不到图片数据，可能原图已被清理');
      return;
    }

    for (const angle of ANGLES) {
      if (cancelRef.current) break;
      const result = await analyzePhotoLocally(photo.id, blob, blob.type || 'image/jpeg', undefined, {
        titleStyle: angle.titleStyle,
        narrativeStyle: angle.narrativeStyle,
        storyLength: 'medium',
        existingTitles,
      });
      if (result.ok) {
        update(photo.id, angle.id, {
          angleId: angle.id,
          status: 'ok',
          analysis: result.analysis,
        });
      } else {
        update(photo.id, angle.id, {
          angleId: angle.id,
          status: 'error',
          error: result.error.message,
        });
      }
    }

    setBusy(false);
    if (!cancelRef.current) toast.success('四个版本都写好了');
  }, [active, busy, existingTitles, update]);

  const apply = useCallback(
    async (angle: Angle, candidate: Candidate) => {
      if (!active || !candidate.analysis) return;
      try {
        await PhotoRepository.update(active.id, { analysis: candidate.analysis });
        update(active.id, angle.id, { ...candidate, applied: true });
        setPhotos((prev) =>
          prev.map((p) => (p.id === active.id ? { ...p, analysis: candidate.analysis } : p)),
        );
        toast.success('已采用这一版');
      } catch {
        toast.error('保存失败，可能本地存储空间不足');
      }
    },
    [active, update],
  );

  const empty = projects !== null && projects.length === 0;

  return (
    <AppShell>
      <div className="ps-page">
        <PageHero
          size="compact"
          eyebrow="Copy Lab"
          title="文案实验室"
          description="同一张照片，四种写法一起写。文笔好坏放在一起才比得出来——满意的那条直接采用，不满意就换一批。"
          divider={false}
          className="mb-4"
          actions={
            projects && projects.length > 0 ? (
              <Select value={projectId} onValueChange={setProjectId}>
                <SelectTrigger className="h-8 w-[190px] rounded-full text-[12.5px]">
                  <SelectValue placeholder="选择项目" />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}（{p.photoCount}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null
          }
        />

        {/* 0.5.5：第一次进来先告诉用户这个模块是干什么用的（0.9.0：默认收成一行） */}
        <ModuleGuide moduleId="lab" className="mb-4" />

        {empty && (
          <div className="ps-empty ps-content-in">
            <div className="ps-empty-inner">
              <div className="flex min-w-0 gap-3">
                <span className="ps-empty-mark">
                  <FlaskConical className="h-4 w-4" strokeWidth={1.6} />
                </span>
                <div className="min-w-0">
                  <p className="ps-empty-title">还没有照片可以写</p>
                  <p className="ps-empty-desc mt-1">
                    文案跟着照片走：建一个项目、导入照片、等识别完成，回来这里挑一张，四种写法一起出。
                  </p>
                  <div className="ps-empty-sample mt-4 grid gap-1.5">
                    {ANGLES.slice(0, 3).map((angle) => (
                      <p key={angle.id} className="flex items-baseline gap-2 text-[11.5px]">
                        <span className="w-[64px] shrink-0 text-ink-faint">{angle.label}</span>
                        <span className="ps-sample-quote truncate">
                          {ANGLE_SAMPLES[angle.id]?.title}
                        </span>
                      </p>
                    ))}
                  </div>
                </div>
              </div>
              <Button asChild size="sm" className="h-8 shrink-0 rounded-full px-4">
                <Link href={ROUTES.projects}>去建项目</Link>
              </Button>
            </div>
          </div>
        )}

        {!empty && projects && projects.length > 0 && photos.length === 0 && (
          <div className="ps-empty ps-content-in">
            <div className="ps-empty-inner">
              <div className="flex min-w-0 gap-3">
                <span className="ps-empty-mark">
                  <FlaskConical className="h-4 w-4" strokeWidth={1.6} />
                </span>
                <div className="min-w-0">
                  <p className="ps-empty-title">这个项目还没有可写的照片</p>
                  <p className="ps-empty-desc mt-1">
                    已完成的照片才会出现在这里。识别还没跑完，或者都失败了——回项目看一眼是哪一种。
                  </p>
                </div>
              </div>
              <Button asChild size="sm" variant="outline" className="h-8 shrink-0 rounded-full px-4">
                <Link href={ROUTES.project(projectId)}>回项目看看</Link>
              </Button>
            </div>
          </div>
        )}

        {photos.length > 0 && (
          <>
            {/* 照片选择条 */}
            <div className="ps-edge-fade ps-no-scrollbar mb-4 flex gap-2 overflow-x-auto pb-1">
              {photos.map((photo) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => setActiveId(photo.id)}
                  aria-pressed={photo.id === activeId}
                  title={photo.analysis?.title || photo.fileName}
                  className={cn(
                    'relative h-14 w-[74px] shrink-0 overflow-hidden rounded-lg border-2 transition-all duration-200',
                    photo.id === activeId
                      ? 'border-ink shadow-[0_6px_18px_-8px_rgba(0,0,0,0.4)]'
                      : 'border-transparent opacity-70 hover:opacity-100',
                  )}
                >
                  {previews[photo.id] ? (
                    <FadeImg
                      src={previews[photo.id]!}
                      alt={photo.analysis?.title || photo.fileName}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex h-full items-center justify-center bg-surface-2 text-[9px] text-ink-faint">
                      无缩略图
                    </span>
                  )}
                </button>
              ))}
            </div>

            <div className="grid gap-4 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
              {/* 左：当前照片与现有文案 */}
              <div className="lg:sticky lg:top-4 lg:self-start">
                <div className="overflow-hidden rounded-2xl border border-line/60 bg-surface/60">
                  <div className="bg-black/35">
                    <div className="aspect-[4/3]">
                      {active && previews[active.id] ? (
                        <FadeImg
                          src={previews[active.id]!}
                          alt={active.analysis?.title || active.fileName}
                          className="h-full w-full object-contain"
                        />
                      ) : null}
                    </div>
                  </div>
                  <div className="p-3">
                    <p className="text-[10.5px] tracking-[0.04em] text-ink-faint">现有的这一版</p>
                    <p className="mt-1 text-[15px] font-medium text-ink">
                      {active?.analysis?.title || '还没有标题'}
                    </p>
                    <p className="mt-1.5 line-clamp-[9] text-[12px] leading-[1.75] text-ink-mid">
                      {active?.analysis?.story || '这张照片还没有故事。点右边的按钮，让 AI 试四种写法。'}
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                      <Button size="sm" onClick={() => void generate()} disabled={busy}>
                        {busy ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        {busy ? '正在写…' : Object.keys(activeCandidates).length ? '换一批' : '生成四种写法'}
                      </Button>
                      {Object.keys(activeCandidates).length > 0 && !busy && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            cancelRef.current = true;
                            setCandidates((prev) => ({ ...prev, [activeId]: {} }));
                          }}
                        >
                          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                          清空
                        </Button>
                      )}
                    </div>
                    <p className="mt-2 text-[10.5px] leading-relaxed text-ink-faint">
                      每次生成 = 4 次模型调用，大约 6–12 秒。生成的文案不会自动保存，点「采用」才写进照片。
                    </p>
                  </div>
                </div>
              </div>

              {/* 右：四条候选 */}
              <div className="grid gap-2.5">
                {Object.keys(activeCandidates).length === 0 && (
                  <p className="flex items-center gap-2 text-[11px] text-ink-faint">
                    <span className="h-px w-4 bg-line" />
                    以下是四种写法的样张，生成后换成本片的文字
                  </p>
                )}
                {ANGLES.map((angle) => {
                  const candidate = activeCandidates[angle.id];
                  return (
                    <CandidateCard
                      key={angle.id}
                      angle={angle}
                      candidate={candidate}
                      onApply={() => candidate && void apply(angle, candidate)}
                    />
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}

function CandidateCard({
  angle,
  candidate,
  onApply,
}: {
  angle: Angle;
  candidate?: Candidate;
  onApply: () => void;
}) {
  const loading = candidate?.status === 'loading';
  const ok = candidate?.status === 'ok';
  const error = candidate?.status === 'error';
  const title = candidate?.analysis?.title;
  const story = candidate?.analysis?.story;
  const chars = story ? story.replace(/\s/g, '').length : 0;

  return (
    <div
      className={cn(
        'ps-enter rounded-2xl border bg-surface/60 p-3 transition-all duration-300',
        candidate?.applied
          ? 'border-emerald-500/45 bg-emerald-500/[0.05]'
          : 'border-line/60 hover:border-ink/20',
      )}
    >
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-ink-mid">
          {angle.label}
        </span>
        <span className="truncate text-[10.5px] text-ink-faint">{angle.note}</span>
        {candidate?.applied && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[10.5px] text-emerald-600 dark:text-emerald-400">
            <Check className="h-3 w-3" />
            已采用
          </span>
        )}
      </div>

      {loading && (
        <div className="mt-2.5 grid gap-1.5">
          <span className="ps-skeleton block h-4 w-2/5 rounded" />
          <span className="ps-skeleton block h-3 w-full rounded" />
          <span className="ps-skeleton block h-3 w-11/12 rounded" />
          <span className="ps-skeleton block h-3 w-3/4 rounded" />
        </div>
      )}

      {error && (
        <p className="mt-2 rounded-lg bg-amber-500/8 px-2 py-1.5 text-[11.5px] leading-relaxed text-amber-700 dark:text-amber-300">
          {candidate?.error ?? '这一次没写出来'}
        </p>
      )}

      {ok && (
        <>
          <p className="mt-2 text-[15px] font-medium text-ink">{title}</p>
          <p className="mt-1 text-[12px] leading-[1.8] text-ink-mid">{story}</p>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-[10.5px] text-ink-faint tabular-nums">{chars} 字</span>
            <Button size="sm" variant={candidate?.applied ? 'secondary' : 'default'} onClick={onApply}>
              {candidate?.applied ? '已采用' : '采用这一版'}
            </Button>
          </div>
        </>
      )}

      {!candidate && (
        <div className="ps-empty-sample mt-2.5 rounded-lg bg-surface-2/30 px-2.5 py-2">
          <p className="text-[12.5px] text-ink/55">{ANGLE_SAMPLES[angle.id]?.title}</p>
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-[1.7] text-ink-faint">
            {ANGLE_SAMPLES[angle.id]?.story}
          </p>
        </div>
      )}
    </div>
  );
}