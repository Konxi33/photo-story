// src/components/workbench/PhotoGrid.tsx
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImageOff, Images } from 'lucide-react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { cn } from '@/lib/utils';
import type { ScreenRect } from '@/lib/motion';
import type { Photo } from '@/types/domain';

import type { PhotoFilter } from './BatchToolbar';
import { PhotoCard } from './PhotoCard';
import { PhotoStoryPreview } from './PhotoStoryPreview';

export type PhotoView = 'grid' | 'wall';

interface PhotoGridProps {
  photos: Photo[];
  filter: PhotoFilter;
  previews: Record<string, string>;
  coverPhotoId?: string;
  view?: PhotoView;
  columns?: number;
  /** 0.9.0：键盘光标（J/K 移动），滚动到可见并描一圈 */
  activePhotoId?: string | null;
  /** 0.9.0：photoId → 章节名，用于卡片上的章节标记 */
  chapterNameOf?: ReadonlyMap<string, string>;
  /** 0.9.0：photoId → 标题问题（「重复」等），有值才显示警告三角 */
  warningOf?: ReadonlyMap<string, string>;
  /** 0.9.0：允许拖拽排序（只在「手动顺序 + 无筛选」时为 true） */
  sortableEnabled?: boolean;
  /** 0.9.0：筛完是空的时候，除了默认提示还多一行「清空筛选」 */
  onResetFilter?: () => void;
  onToggleSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string) => void;
  onRegenerate?: (id: string) => void;
  onSetCover?: (id: string) => void;
  onScore?: (id: string) => Promise<boolean>;
  onReorder?: (orderedIds: string[]) => void;
  /**
   * 0.8.8：照片列表还在读。这时不能画「还没有照片」的空态 ——
   * 列表一到它就被照片墙顶掉，用户看到的是「空态闪一下 → 照片出现」。
   */
  photosPending?: boolean;
}

const FILTER_PREDICATES: Record<PhotoFilter, (p: Photo) => boolean> = {
  all: () => true,
  success: (p) => p.status === 'success',
  pending: (p) => p.status === 'idle',
  failed: (p) => p.status === 'failed',
  selected: (p) => p.selected,
};

export function PhotoGrid({
  photos,
  filter,
  previews,
  coverPhotoId,
  view = 'grid',
  columns = 3,
  activePhotoId = null,
  chapterNameOf,
  warningOf,
  sortableEnabled = true,
  onResetFilter,
  onToggleSelect,
  onEdit,
  onRetry,
  onDelete,
  onRegenerate,
  onSetCover,
  onScore,
  onReorder,
  photosPending = false,
}: PhotoGridProps) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  // 打开预览时缩略图的位置，用来做「从缩略图长出来」的放大动画
  const [origin, setOrigin] = useState<ScreenRect | null>(null);

  // 拖拽排序只在「网格 + 全部 + 手动顺序」下启用，避免过滤/排序视图里把顺序拖乱
  const sortable = view === 'grid' && filter === 'all' && sortableEnabled && Boolean(onReorder);

  const visible = useMemo(() => photos.filter(FILTER_PREDICATES[filter]), [photos, filter]);
  const visibleIds = useMemo(() => visible.map((photo) => photo.id), [visible]);

  /**
   * 0.9.0 性能：卡片是 React.memo 的，但只要传进去的回调每次渲染都是新函数，
   * memo 就形同虚设 —— 改一张照片的状态会让几百张卡片全部重渲染。
   * 这里把回调钉死成稳定的引用，真正的实现放进 ref 里每帧更新，
   * 于是卡片只在「自己那张确实变了」时才重新渲染。
   */
  const handlersRef = useRef({
    visible,
    onToggleSelect,
    onEdit,
    onRetry,
    onDelete,
    onRegenerate,
    onSetCover,
  });
  handlersRef.current = {
    visible,
    onToggleSelect,
    onEdit,
    onRetry,
    onDelete,
    onRegenerate,
    onSetCover,
  };

  const handleToggleSelect = useCallback((id: string) => {
    handlersRef.current.onToggleSelect(id);
  }, []);
  const handleEdit = useCallback((id: string) => {
    handlersRef.current.onEdit(id);
  }, []);
  const handleRetry = useCallback((id: string) => {
    handlersRef.current.onRetry(id);
  }, []);
  const handleDelete = useCallback((id: string) => {
    handlersRef.current.onDelete(id);
  }, []);
  const handleRegenerate = useCallback((id: string) => {
    handlersRef.current.onRegenerate?.(id);
  }, []);
  const handleSetCover = useCallback((id: string) => {
    handlersRef.current.onSetCover?.(id);
  }, []);

  const openPreview = useCallback((photoId: string, rect?: ScreenRect): void => {
    const idx = handlersRef.current.visible.findIndex((p) => p.id === photoId);
    if (idx >= 0) {
      setOrigin(rect ?? null);
      setLightboxIndex(idx);
    }
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  // 0.9.0：J/K 把光标挪到屏幕外的照片时，把它滚进视野。
  // 用 querySelector 而不是给每张卡片传 ref —— 卡片是 memo 的，
  // 传 ref 会让所有卡片每次都重渲染。
  useEffect(() => {
    if (!activePhotoId) return;
    const el = document.querySelector<HTMLElement>(
      `[data-photo-id="${activePhotoId}"]`,
    );
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activePhotoId]);

  if (photos.length === 0) {
    // 0.8.8：还在读的时候不画空态（否则空态闪一下就被照片墙顶掉）
    if (photosPending) {
      return (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="ps-skeleton aspect-4/3 rounded-[10px]" />
          ))}
        </div>
      );
    }
    return (
      <div className="ps-enter flex flex-col items-center justify-center rounded-[14px] border border-dashed border-line/80 bg-surface-2/40 px-6 py-20 text-center">
        <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-ink-faint">
          <Images className="h-5 w-5" strokeWidth={1.4} />
        </span>
        <p className="text-[15px] font-medium text-ink">还没有照片</p>
        <p className="mt-1.5 text-[12.5px] text-ink-faint">用上面的窄条添加，或者直接把照片拖进来。</p>
      </div>
    );
  }

  if (visible.length === 0) {
    return (
      <div className="ps-enter flex flex-col items-center justify-center rounded-[14px] border border-dashed border-line/80 bg-surface-2/40 px-6 py-20 text-center">
        <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-ink-faint">
          <ImageOff className="h-5 w-5" strokeWidth={1.4} />
        </span>
        <p className="text-[15px] font-medium text-ink">这个筛选下没有照片</p>
        <p className="mt-1.5 text-[12.5px] text-ink-faint">换一个筛选条件试试。</p>
        {onResetFilter && (
          <button
            type="button"
            onClick={onResetFilter}
            className="ps-pressable mt-4 rounded-full border border-line/70 bg-surface px-3.5 py-1.5 text-[12.5px] text-ink-mid transition-colors hover:border-ink/20 hover:text-ink"
          >
            清空筛选条件
          </button>
        )}
      </div>
    );
  }

  const renderCard = (photo: Photo, index: number) => (
    <PhotoCard
      photo={photo}
      index={index + 1}
      previewUrl={previews[photo.id]}
      variant={view === 'wall' ? 'wall' : 'card'}
      isCover={coverPhotoId === photo.id}
      isActive={activePhotoId === photo.id}
      chapterName={chapterNameOf?.get(photo.id) ?? null}
      warning={warningOf?.get(photo.id) ?? null}
      onToggleSelect={handleToggleSelect}
      onEdit={handleEdit}
      onRetry={handleRetry}
      onDelete={handleDelete}
      onRegenerate={handleRegenerate}
      onSetCover={handleSetCover}
      onPreview={openPreview}
    />
  );

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event;
    if (!over || active.id === over.id || !onReorder) return;
    const oldIndex = visible.findIndex((p) => p.id === active.id);
    const newIndex = visible.findIndex((p) => p.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    onReorder(arrayMove(visible, oldIndex, newIndex).map((p) => p.id));
  };

  const lightbox = lightboxIndex !== null && (
    <PhotoStoryPreview
      photos={visible}
      index={Math.min(lightboxIndex, visible.length - 1)}
      previews={previews}
      isCover={coverPhotoId === visible[lightboxIndex]?.id}
      origin={origin}
      onClose={() => setLightboxIndex(null)}
      onNavigate={setLightboxIndex}
      onEdit={onEdit}
      onSetCover={onSetCover}
      onScore={onScore}
    />
  );

  // 照片墙：瀑布流，图片保持原始比例
  if (view === 'wall') {
    return (
      <>
        <div
          className={cn(
            'gap-4 [column-fill:balance]',
            columns >= 4 ? 'columns-2 xl:columns-4 md:columns-3' : 'columns-2 md:columns-3',
          )}
        >
          {visible.map((photo, index) => (
            <div key={photo.id} className="mb-4">
              {renderCard(photo, index)}
            </div>
          ))}
        </div>
        {lightbox}
      </>
    );
  }

  const gridStyle = { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` };

  const cards = visible.map((photo, index) => {
    const card = renderCard(photo, index);
    if (!sortable) return <div key={photo.id}>{card}</div>;
    return (
      <SortableCard key={photo.id} id={photo.id}>
        {card}
      </SortableCard>
    );
  });

  return (
    <>
      {sortable ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={visibleIds} strategy={rectSortingStrategy}>
            <div className="grid gap-4" style={gridStyle}>
              {cards}
            </div>
          </SortableContext>
        </DndContext>
      ) : (
        <div className="grid gap-4" style={gridStyle}>
          {cards}
        </div>
      )}
      {lightbox}
    </>
  );
}

/* ------------------------------ 可拖拽外壳 ------------------------------- */

function SortableCard({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
  });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn('cursor-grab active:cursor-grabbing', isDragging && 'z-10 opacity-90')}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
}
