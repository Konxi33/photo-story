// src/components/workbench/PhotoEditorSheet.tsx
'use client';

import { useEffect, useRef, useState } from 'react';
import { Images, Sparkles, Wand2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { analyzePhotoLocally, analyzePhotoWithDescription } from '@/lib/ai';
import { loadAnalyzeStyle } from '@/lib/ai/analyze-style';
import { deriveSceneTitle } from '@/lib/ai/polish';
import { formatAperture, formatShutter, type ExifInfo } from '@/lib/image/exif';
import { AssetRepository, PhotoRepository } from '@/lib/db';
import {
  createEditorDraftSaver,
  draftFromAnalysis,
  draftToAnalysis,
  type EditorDraft,
  type EditorDraftSaver,
  type EditorSaveState,
} from '@/lib/workbench/editor-draft';
import {
  DEFAULT_STORY_LENGTH,
  DEFAULT_TITLE_RANGE,
  clampTitleRange,
  getStoryLength,
} from '@/config/styles';
import { cn } from '@/lib/utils';
import type { Photo, PhotoAnalysis } from '@/types/domain';

interface PhotoEditorSheetProps {
  photo: Photo | null;
  /** 父组件已生成的缩略图 objectURL */
  previewUrl?: string;
  onClose: () => void;
  onSaved: (photo: Photo) => void;
}

/** 0.8.6：字数上限不再写死。标题区间与故事长度都读「设置 → 写作」里存的那一份（app:settings），
    之前这里写死 200 字上限与「标题压在 10 字以内」，用户选 200–300 字时输入框仍然按 200 报红。 */

/** 0.8.9：无论是点「保存」还是自动保存，落库的补丁口径保持一致 */
function buildAnalysisPatch(photo: Photo, analysis: PhotoAnalysis): Partial<Photo> {
  const stamp = Date.now();
  const patch: Partial<Photo> = { analysis, isEdited: true };
  if (photo.status !== 'success') {
    patch.status = 'success';
    patch.meta = {
      model: photo.meta?.model ?? '',
      promptVersion: photo.meta?.promptVersion ?? '',
      temperature: photo.meta?.temperature ?? 0.7,
      source: 'manual-edit',
      createdAt: photo.meta?.createdAt ?? stamp,
      updatedAt: stamp,
    };
  } else if (photo.meta) {
    patch.meta = { ...photo.meta, source: 'manual-edit', updatedAt: stamp };
  }
  return patch;
}

/** 底部那行小字：只占固定的一行，不推挤按钮 */
function formatSaveLabel(state: EditorSaveState): string {
  if (state.retrying) return `保存失败，正在重试（${state.attempt ?? 1}）…`;
  if (state.phase === 'pending' || state.phase === 'saving') return '正在保存…';
  if (state.phase === 'error') return '自动保存失败，改动还在';
  if (state.phase === 'saved' && state.savedAt !== null) {
    const time = new Date(state.savedAt);
    const hh = String(time.getHours()).padStart(2, '0');
    const mm = String(time.getMinutes()).padStart(2, '0');
    return `已自动保存 · ${hh}:${mm}`;
  }
  return '';
}

export function PhotoEditorSheet({ photo, previewUrl, onClose, onSaved }: PhotoEditorSheetProps) {
  if (!photo) return null;

  return (
    <Sheet open onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
      >
        <PhotoEditorForm
          key={photo.id}
          photo={photo}
          previewUrl={previewUrl}
          onClose={onClose}
          onSaved={onSaved}
        />
      </SheetContent>
    </Sheet>
  );
}

function PhotoEditorForm({
  photo,
  previewUrl,
  onClose,
  onSaved,
}: {
  photo: Photo;
  previewUrl?: string;
  onClose: () => void;
  onSaved: (photo: Photo) => void;
}) {
  // 十项文字收成一个草稿对象：自动保存只盯这一个值，字段多了也不容易漏
  const [draft, setDraft] = useState<EditorDraft>(() => draftFromAnalysis(photo.analysis));
  const [titleNote, setTitleNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [description, setDescription] = useState('');
  const [describing, setDescribing] = useState(false);
  const [saveState, setSaveState] = useState<EditorSaveState>({
    phase: 'idle',
    savedAt: null,
  });

  const { title, story, composition, lighting, color, lens, post, tagsText, mood, alt } = draft;

  // 0.8.9：手改时从这一份里带回拍摄参数 / 评分 / 建议；重新生成后换成新的分析
  const baseAnalysisRef = useRef(photo.analysis);
  // 保存器闭包里取最新 photo（同一张照片时父组件可能换对象），id 在挂载时固定
  const photoRef = useRef(photo);
  photoRef.current = photo;
  const saverRef = useRef<EditorDraftSaver<Photo> | null>(null);

  useEffect(() => {
    baseAnalysisRef.current = photo.analysis;
  }, [photo.analysis]);

  // 保存器放在 effect 里创建：StrictMode 卸载再挂载时能拿到全新实例。
  // 真正卸载（Esc / 点遮罩 / 路由离开）时 cleanup 会 flush，未落盘的改动不丢。
  useEffect(() => {
    const current = photoRef.current;
    const photoId = current.id;
    const initial = draftToAnalysis(draftFromAnalysis(current.analysis), current.analysis);
    const saver = createEditorDraftSaver<Photo>({
      initial,
      delayMs: 750,
      save: (analysis) =>
        PhotoRepository.update(photoId, buildAnalysisPatch(photoRef.current, analysis)),
      onStateChange: setSaveState,
    });
    saverRef.current = saver;
    return () => {
      saver.dispose();
    };
  }, []);

  // 十项文字任何一项变化都排一次自动保存；与上次落盘一致时保存器自己会忽略，
  // 所以从库里读回来的值不会再触发一轮保存。
  useEffect(() => {
    saverRef.current?.schedule(draftToAnalysis(draft, baseAnalysisRef.current));
  }, [draft]);

  // 0.8.6：字数区间来自设置（标题区间 / 故事长度），默认值兜底
  const [titleRange, setTitleRangeState] = useState(DEFAULT_TITLE_RANGE);
  const [storyRange, setStoryRangeState] = useState(getStoryLength(DEFAULT_STORY_LENGTH));

  useEffect(() => {
    let alive = true;
    void loadAnalyzeStyle().then((style) => {
      if (!alive || !style) return;
      setTitleRangeState(clampTitleRange(style.titleRange));
      setStoryRangeState(getStoryLength(style.storyLength));
    });
    return () => {
      alive = false;
    };
  }, []);

  const storyOverLimit = story.length > storyRange.max;

  const patchDraft = (patch: Partial<EditorDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  const handleSave = async (): Promise<void> => {
    const saver = saverRef.current;
    if (!saver) return;

    const analysis = draftToAnalysis(draft, baseAnalysisRef.current);
    setSaving(true);
    try {
      // force：保留原来「点保存就一定落库」的语义，即使内容没改
      const updated = await saver.persist(analysis, { force: true });
      if (!updated) throw new Error('没有读到更新后的照片');
      onSaved(updated);
      toast.success('已保存');
      onClose();
    } catch (error) {
      toast.error('保存失败', { description: (error as Error).message });
    } finally {
      setSaving(false);
    }
  };

  /** 关闭面板（取消 / 遮罩走 cleanup，这里也显式 flush 一次），未落盘的改动先写掉 */
  const handleClose = (): void => {
    saverRef.current?.flush();
    onClose();
  };

  /** 重新生成 / 用描述生成的结果：写 state 的同时立刻落库，关掉面板也不会丢 */
  const applyGeneratedAnalysis = async (next: PhotoAnalysis): Promise<boolean> => {
    const nextDraft = draftFromAnalysis(next);
    const nextAnalysis = draftToAnalysis(nextDraft, next);
    baseAnalysisRef.current = nextAnalysis;
    setDraft(nextDraft);

    const saver = saverRef.current;
    if (!saver) return true;
    try {
      await saver.persist(nextAnalysis);
      return true;
    } catch (error) {
      toast.error('已生成，但写入失败', {
        description: (error as Error).message,
      });
      return false;
    }
  };

  const handleRegenerate = async (): Promise<void> => {
    setRegenerating(true);
    try {
      const asset = await AssetRepository.get(photo.id, 'ai');
      if (!asset) throw new Error('找不到这张照片的识别用图');

      // 0.8.5：单张入口也要带写法设置 —— 不带就回落默认口径，用户设的字数/故事长度白设
      const style = await loadAnalyzeStyle();
      const result = await analyzePhotoLocally(photo.id, asset.blob, asset.mime, undefined, style);
      if (!result.ok) {
        toast.error('重新生成失败', { description: result.error.message });
        return;
      }

      const saved = await applyGeneratedAnalysis(result.analysis);
      if (saved)
        toast.success('已生成新内容', {
          description: '已自动保存，关掉也不会丢',
        });
    } catch (error) {
      toast.error('重新生成失败', { description: (error as Error).message });
    } finally {
      setRegenerating(false);
    }
  };

  /** 纯文本模型可用：用一句话描述画面，让 AI 写成故事 */
  const handleDescribe = async (): Promise<void> => {
    const desc = description.trim();
    if (desc.length < 10) {
      toast.error('描述太短', {
        description: '至少写 10 个字，说明画面里有什么',
      });
      return;
    }
    setDescribing(true);
    try {
      // 0.8.5：同上，按描述生成也走用户的写法设置
      const style = await loadAnalyzeStyle();
      const result = await analyzePhotoWithDescription(photo.id, desc, undefined, style);
      if (!result.ok) {
        toast.error('生成失败', { description: result.error.message });
        return;
      }
      const saved = await applyGeneratedAnalysis(result.analysis);
      if (saved)
        toast.success('已生成新内容', {
          description: '已自动保存，关掉也不会丢',
        });
    } catch (error) {
      toast.error('生成失败', { description: (error as Error).message });
    } finally {
      setDescribing(false);
    }
  };

  const busy = saving || regenerating || describing;
  const saveLabel = formatSaveLabel(saveState);

  return (
    <>
      {/* 固定头 */}
      <SheetHeader className="shrink-0 space-y-1 border-b border-line/60 px-4 py-3">
        <div className="flex items-center gap-2">
          <SheetTitle className="text-[15px]">编辑照片</SheetTitle>
          <span className="rounded-full border border-line/60 bg-surface-2/70 px-2 py-[1px] text-[10px] text-ink-mid">
            {photo.status === 'success'
              ? '已生成'
              : photo.status === 'idle'
                ? '待处理'
                : photo.status === 'failed'
                  ? '失败'
                  : '处理中'}
          </span>
        </div>
        <SheetDescription className="truncate text-[11.5px] text-ink-faint">
          {photo.fileName}
        </SheetDescription>
      </SheetHeader>

      {/* 主体：宽屏左右分栏（照片常驻左侧、字段独立滚动），窄屏上下堆叠 */}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)]">
        {/* 左栏：照片 + 真实拍摄参数 */}
        <div className="flex min-h-0 flex-col gap-3 border-b border-line/50 bg-surface-2/25 p-4 md:overflow-y-auto md:border-r md:border-b-0">
          <div className="overflow-hidden rounded-xl border border-line/60 bg-surface-2">
            {previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={photo.analysis?.alt ?? photo.fileName}
                className="max-h-[36vh] w-full object-contain md:max-h-[46vh]"
              />
            ) : (
              <div className="flex h-40 items-center justify-center">
                <Images className="h-8 w-8 text-ink-faint" strokeWidth={1.4} />
              </div>
            )}
          </div>

          {/* 0.4.2：真实拍摄参数（只读，来自 EXIF；读不到就整块不显示） */}
          {photo.exif && <ExifBlock exif={photo.exif} />}

          <div className="mt-auto hidden gap-1 rounded-xl border border-line/50 bg-surface/50 px-3 py-2 text-[11px] leading-relaxed text-ink-faint md:grid">
            <span>
              标题 {titleRange.min}–{titleRange.max} 字、故事 {storyRange.min}–{storyRange.max}{' '}
              字，最接近获奖图注的读感。
            </span>
            <span>改动会自动保存；点「重新生成」会用 AI 覆盖当前文字。</span>
          </div>
        </div>

        {/* 右栏：可编辑字段（独立滚动，照片不跟着走） */}
        <div className="grid content-start gap-3.5 p-4 md:min-h-0 md:overflow-y-auto md:overscroll-contain">
          <div className="grid gap-2">
            <div className="flex items-baseline justify-between">
              <Label htmlFor="edit-title" className="ps-eyebrow">
                标题
              </Label>
              <span className="text-[11px] tabular-nums text-ink-faint">
                {title.length}/{titleRange.max}
              </span>
            </div>
            <Input
              id="edit-title"
              value={title}
              maxLength={titleRange.max}
              onChange={(e) => patchDraft({ title: e.target.value })}
              placeholder="例如：雨停之前"
            />
            {/* 0.7.6：标题更像「图注」而不是「道具名」。这里给一个不花钱的出口：
                从这篇故事里重新找一句有局面的短句，直接换上去，不走 API */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] leading-relaxed text-ink-faint">
                写这一帧在干什么、像什么，别写成里面有什么。
              </span>
              <button
                type="button"
                className="ps-chip shrink-0 px-2 py-1 text-[11px]"
                onClick={() => {
                  const next = deriveSceneTitle(story);
                  if (!next) {
                    setTitleNote('这段故事里没找到像标题的短句，可以再改改故事，或者手写一个。');
                    return;
                  }
                  patchDraft({ title: next });
                  setTitleNote(`已从故事里取「${next}」，没花钱，也没再调模型。`);
                }}
              >
                从故事里取一个
              </button>
            </div>
            {titleNote && (
              <p className="text-[11px] leading-relaxed text-ink-faint" aria-live="polite">
                {titleNote}
              </p>
            )}
          </div>

          <div className="grid gap-2">
            <div className="flex items-baseline justify-between">
              <Label htmlFor="edit-story" className="ps-eyebrow">
                故事
              </Label>
              <span
                className={cn(
                  'text-[11px] tabular-nums',
                  storyOverLimit ? 'text-destructive' : 'text-ink-faint',
                )}
              >
                {story.length}/{storyRange.max}
              </span>
            </div>
            <Textarea
              id="edit-story"
              rows={6}
              value={story}
              onChange={(e) => patchDraft({ story: e.target.value })}
              placeholder={`围绕照片写一段 ${storyRange.min}–${storyRange.max} 字的故事或画面叙事`}
              className="resize-y"
            />
          </div>

          <fieldset className="grid gap-3 rounded-xl border border-line/60 bg-surface-2/40 p-3 sm:grid-cols-2">
            <legend className="px-1 text-[11px] text-ink-faint">拍摄手法</legend>
            <TechField
              id="tech-composition"
              label="构图"
              value={composition}
              onChange={(value) => patchDraft({ composition: value })}
            />
            <TechField
              id="tech-lighting"
              label="光线"
              value={lighting}
              onChange={(value) => patchDraft({ lighting: value })}
            />
            <TechField
              id="tech-color"
              label="色彩"
              value={color}
              onChange={(value) => patchDraft({ color: value })}
            />
            <TechField
              id="tech-lens"
              label="镜头"
              value={lens}
              onChange={(value) => patchDraft({ lens: value })}
            />
            <TechField
              id="tech-post"
              label="后期"
              value={post}
              onChange={(value) => patchDraft({ post: value })}
            />
          </fieldset>

          <div className="grid gap-2">
            <Label htmlFor="edit-tags" className="ps-eyebrow">
              标签（逗号分隔）
            </Label>
            <Input
              id="edit-tags"
              value={tagsText}
              onChange={(e) => patchDraft({ tagsText: e.target.value })}
              placeholder="晨雾, 归途, 安静"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="edit-mood" className="ps-eyebrow">
              氛围
            </Label>
            <Input
              id="edit-mood"
              value={mood}
              onChange={(e) => patchDraft({ mood: e.target.value })}
              placeholder="清冷 · 朦胧 · 克制"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="edit-alt" className="ps-eyebrow">
              无障碍描述
            </Label>
            <Input
              id="edit-alt"
              value={alt}
              onChange={(e) => patchDraft({ alt: e.target.value })}
              placeholder="一句话客观描述照片内容"
            />
          </div>

          {/* 纯文本模型兜底 */}
          <div className="grid gap-2 rounded-xl border border-line/60 bg-surface-2/40 p-3">
            <div className="flex items-center gap-1.5 text-[11.5px] text-ink-mid">
              <Sparkles className="h-3.5 w-3.5 text-ink-faint" />
              模型看不了图？用文字描述生成
            </div>
            <Textarea
              id="edit-description"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例：清晨的村道，薄雾，一个人骑车经过，逆光，画面偏青灰"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-ink-faint">描述越具体，故事越准</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-full"
                onClick={() => void handleDescribe()}
                disabled={busy}
              >
                <Wand2 className="mr-1 h-3.5 w-3.5" />
                {describing ? '生成中…' : '用描述生成'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* 固定底栏：中间那行自动保存状态固定占位，文字变长变短不推挤两侧按钮 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line/60 bg-surface/80 px-4 py-3 backdrop-blur">
        <Button
          variant="ghost"
          size="sm"
          className="h-8 rounded-full"
          onClick={() => void handleRegenerate()}
          disabled={busy}
        >
          {regenerating ? '重新生成中…' : '重新生成'}
        </Button>
        <span
          className="min-w-0 flex-1 truncate text-center text-[11px] tabular-nums text-ink-faint"
          aria-live="polite"
        >
          {saveLabel}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 rounded-full"
            onClick={handleClose}
            disabled={saving}
          >
            取消
          </Button>
          <Button
            size="sm"
            className="h-8 rounded-full px-4"
            onClick={() => void handleSave()}
            disabled={busy}
          >
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </>
  );
}

function TechField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-[11px] text-ink-faint">
        {label}
      </Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-8" />
    </div>
  );
}

/** 0.4.2：照片自带的真实参数，只读展示——和 AI 写的「拍摄手法」区分开 */
function ExifBlock({ exif }: { exif: ExifInfo }) {
  const rows: { label: string; value: string }[] = [];
  const camera = [exif.make, exif.model].filter(Boolean).join(' ').trim();
  if (camera) rows.push({ label: '机身', value: camera });
  if (exif.lens) rows.push({ label: '镜头', value: exif.lens });

  const exposure = [
    formatAperture(exif.aperture),
    formatShutter(exif.shutter),
    exif.iso ? `ISO${exif.iso}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  if (exposure) rows.push({ label: '曝光', value: exposure });

  const focal = [
    exif.focal35 ? `${exif.focal35}mm` : exif.focal ? `${Math.round(exif.focal)}mm` : null,
  ]
    .filter(Boolean)
    .join('');
  if (focal)
    rows.push({
      label: '焦距',
      value: exif.focal35 ? `${focal}（等效）` : focal,
    });

  if (rows.length === 0) return null;

  return (
    <div className="rounded-xl border border-line/60 bg-surface-2/60 px-3 py-2.5">
      <div className="ps-eyebrow mb-1.5 flex items-center gap-1.5">
        <Images className="h-3 w-3" />
        照片参数
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-ink-faint">{row.label}</dt>
            <dd className="tabular-nums text-ink-mid">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
