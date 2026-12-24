'use client';

import { PromptIdeas } from '@/components/composer-controls';
import { HistoryThumbnail } from '@/components/history-thumbnail';
import { ImageViewport } from '@/components/image-viewport';
import { Button } from '@/components/ui/button';
import { db } from '@/lib/db';
import type { DisplayImage, ResultImage } from '@/lib/history-types';
import {
    Check,
    ChevronLeft,
    ChevronRight,
    Columns2,
    Download,
    Grid2X2,
    ImageIcon,
    ImageOff,
    ImagePlus,
    Loader2,
    Mouse,
    RefreshCw,
    Square,
    SquarePen,
    Sparkles
} from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';

function ElapsedTimer({ start }: { start: number }) {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    return <span className='tabular-nums'>{Math.max(0, Math.floor((now - start) / 1000))} 秒</span>;
}

// Persisted browser images get one short-lived URL. Temporary originals belong to the recovery banner.
function useSelectedOriginal(image: ResultImage | undefined, attempt: number): DisplayImage | null | undefined {
    const [read, setRead] = React.useState<{ image: ResultImage; path: string | null }>();
    React.useEffect(() => {
        if (!image || image.path !== undefined) return;
        let active = true;
        let url: string | undefined;
        void db.images
            .get(image.filename)
            .then((record) => {
                if (!active) return;
                if (record?.blob) url = URL.createObjectURL(record.blob);
                setRead({ image, path: url ?? null });
            })
            .catch(() => {
                if (active) setRead({ image, path: null });
            });
        return () => {
            active = false;
            if (url) URL.revokeObjectURL(url);
            setRead(undefined);
        };
    }, [image, attempt]);
    if (!image || image.path !== undefined) return image;
    if (read?.image !== image) return undefined;
    return read.path ? { ...image, path: read.path } : null;
}

type ImageOutputProps = {
    imageBatch: ResultImage[] | null;
    viewMode: 'grid' | number;
    onViewChange: (view: 'grid' | number) => void;
    isLoading: boolean;
    loadingStartTime: number | null;
    onSendToEdit: (image: DisplayImage) => void;
    currentMode: 'generate' | 'edit';
    baseImagePreviewUrl: string | null;
    streamingPreviewImages?: Map<number, string>;
    onPickIdea?: (text: string) => void;
    onChooseFiles?: () => void;
    configured: boolean | null;
    compareImageUrl?: string;
    onCancel?: () => void;
    isCancelling?: boolean;
    taskMode?: 'generate' | 'edit' | null;
};

export const ImageOutput = React.memo(function ImageOutput({
    imageBatch,
    viewMode,
    onViewChange,
    isLoading,
    loadingStartTime,
    onSendToEdit,
    currentMode,
    baseImagePreviewUrl,
    streamingPreviewImages,
    configured,
    onPickIdea,
    onChooseFiles,
    compareImageUrl,
    onCancel,
    isCancelling = false,
    taskMode = null
}: ImageOutputProps) {
    const [failed, setFailed] = React.useState<Record<string, boolean>>({});
    const [reload, setReload] = React.useState<Record<string, number>>({});
    const current = typeof viewMode === 'number' ? imageBatch?.[viewMode] : undefined;
    const [readAttempt, setReadAttempt] = React.useState(0);
    const selected = useSelectedOriginal(current, readAttempt);
    const [heldComparison, setHeldComparison] = React.useState<{ result: string; original: string } | null>(null);
    const releaseComparison = React.useCallback(() => setHeldComparison(null), []);
    React.useEffect(() => {
        window.addEventListener('blur', releaseComparison);
        const hide = () => {
            if (document.hidden) releaseComparison();
        };
        document.addEventListener('visibilitychange', hide);
        return () => {
            window.removeEventListener('blur', releaseComparison);
            document.removeEventListener('visibilitychange', hide);
        };
    }, [releaseComparison]);
    const canCompare =
        !isLoading &&
        currentMode === 'edit' &&
        !!selected &&
        !!compareImageUrl &&
        !failed[selected.path] &&
        !failed[compareImageUrl];
    const comparing =
        canCompare && heldComparison?.result === selected?.path && heldComparison?.original === compareImageUrl;
    const preview = streamingPreviewImages?.size ? Array.from(streamingPreviewImages.values()).at(-1) : null;
    const base = currentMode === 'edit' ? baseImagePreviewUrl : null;
    const readingForEdit = isLoading && !loadingStartTime && !taskMode;
    const visible =
        isLoading && !readingForEdit
            ? preview
            : comparing
              ? compareImageUrl
              : (selected?.path ?? (!imageBatch?.length ? base : null));
    const showGrid = !isLoading && viewMode === 'grid' && !!imageBatch?.length;
    const returnTo = React.useRef<ResultImage | undefined>(undefined);
    const source = (path: string) =>
        reload[path] && !path.startsWith('blob:') && !path.startsWith('data:') ? `${path}?retry=${reload[path]}` : path;
    const fail = (path: string) => setFailed((previous) => (previous[path] ? previous : { ...previous, [path]: true }));
    const retry = (path: string) => {
        setFailed((previous) => ({ ...previous, [path]: false }));
        setReload((previous) => ({ ...previous, [path]: Date.now() }));
    };
    const loadingLabel = isCancelling
        ? '正在停止，请稍候'
        : !loadingStartTime && !taskMode
          ? '正在读取原图'
          : taskMode === 'edit'
            ? preview
                ? '正在编辑预览'
                : '正在编辑'
            : preview
              ? '正在生成预览'
              : '正在生成';
    const comparisonControl =
        selected && compareImageUrl && currentMode === 'edit' ? (
            <Button
                type='button'
                variant='outline'
                size='sm'
                className='studio-compare touch-none select-none'
                title={canCompare ? '按住查看提交时的参考图，松开返回结果' : '参考图或结果不可用'}
                aria-label='按住查看原图'
                aria-pressed={comparing}
                disabled={!canCompare}
                onPointerDown={(event) => {
                    if (event.button !== 0 || !event.isPrimary) return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setHeldComparison({ result: selected.path, original: compareImageUrl });
                }}
                onPointerUp={releaseComparison}
                onPointerCancel={releaseComparison}
                onLostPointerCapture={releaseComparison}
                onBlur={releaseComparison}
                onKeyDown={(event) => {
                    if (event.key === ' ' || event.key === 'Enter') {
                        event.preventDefault();
                        setHeldComparison({ result: selected.path, original: compareImageUrl });
                    }
                }}
                onKeyUp={(event) => {
                    if (event.key === ' ' || event.key === 'Enter') {
                        event.preventDefault();
                        releaseComparison();
                    }
                }}>
                <Columns2 />
                <span>按住查看原图</span>
                <span className='studio-short-compare'>按住对比</span>
            </Button>
        ) : null;
    const showBatch = () => {
        returnTo.current = current;
        onViewChange('grid');
    };
    const unavailable = (path?: string) => (
        <div className='studio-image-error' role='status'>
            <ImageOff size={28} strokeWidth={1.2} />
            <p>原图不可用</p>
            <span>文件可能已删除或无法读取，历史参数仍然保留。</span>
            {!path?.startsWith('blob:') && (
                <Button
                    variant='ghost'
                    size='sm'
                    onClick={() => (path ? retry(path) : setReadAttempt((value) => value + 1))}>
                    <RefreshCw size={14} />
                    重新读取
                </Button>
            )}
        </div>
    );

    return (
        <section
            className='studio-output focus-visible:outline-ring focus-visible:outline-2'
            aria-label='预览画布'
            tabIndex={-1}
            onKeyDown={(event) => {
                if (
                    event.ctrlKey ||
                    event.altKey ||
                    event.metaKey ||
                    isLoading ||
                    typeof viewMode !== 'number' ||
                    !imageBatch ||
                    imageBatch.length < 2
                )
                    return;
                if (event.key === 'Escape') {
                    event.preventDefault();
                    showBatch();
                } else if (event.key === 'PageUp' || event.key === 'PageDown') {
                    event.preventDefault();
                    const next = viewMode + (event.key === 'PageUp' ? -1 : 1);
                    if (next < 0 || next >= imageBatch.length) return;
                    event.currentTarget.focus({ preventScroll: true });
                    onViewChange(next);
                }
            }}>
            <div className='studio-canvas' data-empty={(!visible && !imageBatch?.length && !isLoading) || undefined}>
                {showGrid ? (
                    <div className='studio-image-grid' data-count={imageBatch!.length}>
                        {imageBatch!.map((image, index) => (
                            <button
                                type='button'
                                data-slot='image-button'
                                className='studio-image-tile'
                                key={`${image.storageMode}:${image.filename}`}
                                ref={(tile) => {
                                    if (!tile || image !== returnTo.current) return;
                                    returnTo.current = undefined;
                                    tile.focus();
                                }}
                                onClick={(event) => {
                                    event.currentTarget.closest('section')?.focus({ preventScroll: true });
                                    onViewChange(index);
                                }}
                                aria-label={`查看第 ${index + 1} 张图片`}>
                                <HistoryThumbnail
                                    grid
                                    filename={image.filename}
                                    mode={image.storageMode}
                                    temporaryUrl={image.storageMode === 'indexeddb' ? image.path : undefined}
                                    alt={`生成的第 ${index + 1} 张图片`}
                                />
                                <span className='studio-image-number'>{index + 1}</span>
                            </button>
                        ))}
                    </div>
                ) : !isLoading && current && !selected ? (
                    selected === null ? (
                        unavailable()
                    ) : (
                        <span className='text-muted-foreground text-sm' role='status'>
                            正在读取原图…
                        </span>
                    )
                ) : visible ? (
                    failed[visible] ? (
                        unavailable(visible)
                    ) : selected && (!isLoading || readingForEdit) ? (
                        <ImageViewport
                            key={source(selected.path)}
                            src={source(selected.path)}
                            comparisonSrc={currentMode === 'edit' ? compareImageUrl : undefined}
                            comparing={comparing}
                            comparisonControl={comparisonControl}
                            onError={() => fail(selected.path)}
                            onComparisonError={() => compareImageUrl && fail(compareImageUrl)}
                        />
                    ) : (
                        <div className='studio-image-frame'>
                            <Image
                                key={source(visible)}
                                src={source(visible)}
                                alt={isLoading ? '生成过程中的预览图片' : '编辑参考图'}
                                fill
                                sizes='(max-width: 767px) 95vw, 70vw'
                                className='object-contain'
                                loading='eager'
                                unoptimized
                                onError={() => fail(visible)}
                            />
                        </div>
                    )
                ) : isLoading ? (
                    <div className='studio-generating'>
                        <Loader2 className='animate-spin' aria-hidden />
                        <div className='studio-progress' role='status'>
                            <p>{loadingLabel}</p>
                            {loadingStartTime && <ElapsedTimer start={loadingStartTime} />}
                        </div>
                        <span>
                            {isCancelling
                                ? '已完成的图片会保留'
                                : readingForEdit
                                  ? '读取完成后可继续编辑'
                                  : '完成后会保存到创作记录'}
                        </span>
                    </div>
                ) : (
                    <div className='studio-empty'>
                        <span className='studio-empty-mark' aria-hidden='true'>
                            <ImageIcon size={46} />
                            <Sparkles size={25} />
                        </span>
                        <h2>{currentMode === 'edit' ? '从参考图开始' : '从一个画面开始'}</h2>
                        <p>
                            {currentMode === 'edit'
                                ? '选择要修改的图片，再描述希望保留和改变的部分。'
                                : configured === false
                                  ? '先试写画面描述，配置 API 后即可生成。'
                                  : onPickIdea
                                    ? '写下画面描述，或选一个灵感开始创作。'
                                    : '生成的图片会在这里显示。'}
                        </p>
                        {currentMode === 'edit' ? (
                            <Button
                                type='button'
                                variant='outline'
                                onClick={onChooseFiles}
                                disabled={!onChooseFiles}
                                title={!onChooseFiles ? '请先完成编辑草稿恢复' : undefined}>
                                <ImagePlus />
                                选择参考图
                            </Button>
                        ) : onPickIdea ? (
                            <PromptIdeas mode='generate' compact onPick={onPickIdea} disabled={false} />
                        ) : null}
                    </div>
                )}
            </div>
            {(isLoading || !!imageBatch?.length || base) && (
                <footer className='studio-canvas-footer'>
                    {isLoading ? (
                        <>
                            {preview || readingForEdit ? (
                                <div className='studio-progress' role='status'>
                                    <Loader2 size={16} className='animate-spin' />
                                    {loadingLabel}
                                    {loadingStartTime && <ElapsedTimer start={loadingStartTime} />}
                                </div>
                            ) : (
                                <span className='text-muted-foreground text-xs'>可随时停止本次请求</span>
                            )}
                            {onCancel && (
                                <Button
                                    type='button'
                                    variant='danger'
                                    className='studio-stop'
                                    size='sm'
                                    onClick={onCancel}
                                    disabled={isCancelling}>
                                    <Square className='size-3 fill-current' />
                                    {isCancelling ? '正在停止…' : readingForEdit ? '取消读取' : '停止任务'}
                                </Button>
                            )}
                        </>
                    ) : imageBatch?.length ? (
                        <>
                            {showGrid ? (
                                <>
                                    <span className='flex items-center gap-2'>
                                        <Grid2X2 size={16} />共 {imageBatch.length} 张
                                    </span>
                                    <span>选择一张图片查看原图</span>
                                </>
                            ) : imageBatch.length > 1 && typeof viewMode === 'number' ? (
                                <div className='studio-batch-nav'>
                                    <Button
                                        type='button'
                                        variant='outline'
                                        size='icon'
                                        onClick={showBatch}
                                        aria-label='显示网格视图'
                                        title='返回网格（Esc）'>
                                        <Grid2X2 />
                                    </Button>
                                    <Button
                                        type='button'
                                        variant='ghost'
                                        size='icon'
                                        aria-label='上一张图片'
                                        title={viewMode === 0 ? '已是第一张' : '上一张图片（Page Up）'}
                                        disabled={viewMode === 0}
                                        onClick={() => onViewChange(viewMode - 1)}>
                                        <ChevronLeft />
                                    </Button>
                                    <span aria-live='polite' className='tabular-nums'>
                                        {viewMode + 1} / {imageBatch.length}
                                    </span>
                                    <Button
                                        type='button'
                                        variant='ghost'
                                        size='icon'
                                        aria-label='下一张图片'
                                        title={
                                            viewMode === imageBatch.length - 1
                                                ? '已是最后一张'
                                                : '下一张图片（Page Down）'
                                        }
                                        disabled={viewMode === imageBatch.length - 1}
                                        onClick={() => onViewChange(viewMode + 1)}>
                                        <ChevronRight />
                                    </Button>
                                </div>
                            ) : selected && !failed[selected.path] ? (
                                <span className='studio-pan-hint'>
                                    <Mouse size={15} />
                                    滚轮缩放 · 拖动平移
                                </span>
                            ) : null}
                            {selected && (
                                <div className='studio-image-actions'>
                                    {failed[selected.path] ? (
                                        <Button type='button' variant='outline' size='sm' disabled>
                                            <Download />
                                            下载原图
                                        </Button>
                                    ) : (
                                        <DownloadOriginal key={selected.path} image={selected} />
                                    )}
                                    <Button
                                        type='button'
                                        size='sm'
                                        variant='ink'
                                        disabled={!!failed[selected.path]}
                                        onClick={() => onSendToEdit(selected)}>
                                        <SquarePen />
                                        继续编辑
                                    </Button>
                                </div>
                            )}
                        </>
                    ) : base ? (
                        <span className='flex items-center gap-2'>
                            <ImageIcon size={16} />
                            参考图已就绪，可创建蒙版或直接编辑
                        </span>
                    ) : null}
                </footer>
            )}
        </section>
    );
});

function DownloadOriginal({ image }: { image: DisplayImage }) {
    const [started, setStarted] = React.useState(false);
    React.useEffect(() => {
        if (!started) return;
        const timer = window.setTimeout(() => setStarted(false), 1800);
        return () => window.clearTimeout(timer);
    }, [started]);
    return (
        <Button asChild variant='outline' size='sm'>
            <a
                href={image.path}
                download={image.filename}
                aria-label='下载原图'
                title={image.filename}
                onClick={(event) => {
                    if (event.detail > 1) {
                        event.preventDefault();
                        return;
                    }
                    setStarted(true);
                }}>
                {started ? <Check className='text-success' /> : <Download />}
                <span aria-live='polite'>{started ? '开始下载' : '下载原图'}</span>
            </a>
        </Button>
    );
}
