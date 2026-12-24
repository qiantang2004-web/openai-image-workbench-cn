'use client';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from '@/components/ui/dialog';
import type { EditingComposerProps } from '@/hooks/use-editing-composer';
import { MAX_IMAGE_INPUT_DIMENSION, MAX_IMAGE_INPUT_PIXELS, MAX_IMAGE_PAYLOAD_BYTES } from '@/lib/upload-limits';
import { ImagePlus, Pin, X, ZoomIn } from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';

type ReferenceProps = Pick<
    EditingComposerProps,
    | 'imageFiles'
    | 'sourceImagePreviewUrls'
    | 'editOriginalImageSize'
    | 'maxImages'
    | 'addImages'
    | 'removeImage'
    | 'makePrimary'
> & {
    disabled: boolean;
    hasMask: boolean;
    acceptPaste: boolean;
    onError: (error: string | null) => void;
    onInvalid: (url: string, error: string) => void;
};

type Change = { action: 'remove' | 'promote'; index: number };

export function ReferenceImages({
    imageFiles,
    sourceImagePreviewUrls,
    editOriginalImageSize,
    maxImages,
    addImages,
    removeImage,
    makePrimary,
    disabled,
    hasMask,
    acceptPaste,
    onError,
    onInvalid
}: ReferenceProps) {
    const [dragging, setDragging] = React.useState(false);
    const [pending, setPending] = React.useState<Change | null>(null);
    const [preview, setPreview] = React.useState<number | null>(null);
    const [previewFailed, setPreviewFailed] = React.useState(false);
    const list = React.useRef<HTMLUListElement>(null);
    const input = React.useRef<HTMLInputElement>(null);
    const full = imageFiles.length >= maxImages;
    const add = (files: File[]) => {
        if (disabled || !files.length) return;
        try {
            addImages(files);
            onError(null);
            requestAnimationFrame(() => {
                const el = list.current;
                if (el) el.scrollTop = el.scrollHeight;
            });
        } catch (error) {
            onError(error instanceof Error ? error.message : '无法添加参考图。');
        }
    };
    const paste = React.useEffectEvent((event: ClipboardEvent) => {
        if (!event.clipboardData || (event.target instanceof Element && event.target.closest('[role="dialog"]')))
            return;
        const files = Array.from(event.clipboardData.items)
            .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
            .map((item) => item.getAsFile())
            .filter((file): file is File => !!file);
        if (!files.length) return;
        event.preventDefault();
        add(files);
    });
    React.useEffect(() => {
        if (!acceptPaste || disabled) return;
        const handlePaste = (event: ClipboardEvent) => paste(event);
        window.addEventListener('paste', handlePaste);
        return () => window.removeEventListener('paste', handlePaste);
    }, [acceptPaste, disabled]);

    const apply = ({ action, index }: Change) => {
        if (disabled) return;
        if (action === 'promote') makePrimary(index);
        else removeImage(index);
        setPending(null);
        onError(null);
        requestAnimationFrame(() => {
            const target = list.current;
            if (action === 'promote' && target) target.scrollTop = 0;
            const row = target?.children.item(action === 'promote' ? 0 : Math.min(index, target.children.length - 1));
            (row?.querySelector<HTMLButtonElement>('button') ?? input.current)?.focus({ preventScroll: true });
        });
    };
    const request = (change: Change) => {
        if (hasMask && (change.index === 0 || change.action === 'promote')) setPending(change);
        else apply(change);
    };

    return (
        <div
            className='studio-field studio-references'
            onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = disabled || full ? 'none' : 'copy';
                if (!dragging && !disabled && !full) setDragging(true);
            }}
            onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
                    setDragging(false);
            }}
            onDrop={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return;
                event.preventDefault();
                setDragging(false);
                add(Array.from(event.dataTransfer.files));
            }}>
            <div className='studio-label-line'>
                <span>参考图片</span>
                <small role='status'>
                    {full ? '已达上限 · ' : ''}
                    {imageFiles.length} / {maxImages} 张
                </small>
            </div>
            <input
                ref={input}
                id='image-files-input'
                type='file'
                accept='image/png,image/jpeg,image/webp'
                multiple
                aria-label='选择参考图片'
                aria-describedby='image-upload-limits'
                disabled={disabled || full}
                className='sr-only'
                onChange={(event) => {
                    const files = Array.from(event.target.files ?? []);
                    event.target.value = '';
                    add(files);
                }}
            />
            <label
                htmlFor='image-files-input'
                data-filled={imageFiles.length > 0}
                data-dragging={dragging}
                className='studio-dropzone'>
                <ImagePlus size={18} />
                <span>{full ? '移除图片后可继续添加' : dragging ? '松开以添加参考图' : '选择图片'}</span>
                {!full && !dragging && <small>或拖入、粘贴图片</small>}
            </label>
            {!!imageFiles.length && (
                <ul ref={list} className='studio-ref-list' aria-label='已添加的参考图'>
                    {sourceImagePreviewUrls.map((url, index) => {
                        const file = imageFiles[index];
                        return (
                            <li key={url}>
                                <button
                                    type='button'
                                    className='studio-ref-open'
                                    aria-label={`放大查看第 ${index + 1} 张参考图`}
                                    title={`查看参考图 · ${file.name}`}
                                    onClick={() => {
                                        setPreviewFailed(false);
                                        setPreview(index);
                                    }}>
                                    <Image
                                        src={url}
                                        alt={`第 ${index + 1} 张参考图片预览`}
                                        width={48}
                                        height={48}
                                        unoptimized
                                        onLoad={(event) => {
                                            if (!index) return;
                                            const { naturalWidth: w, naturalHeight: h } = event.currentTarget;
                                            if (
                                                w > MAX_IMAGE_INPUT_DIMENSION ||
                                                h > MAX_IMAGE_INPUT_DIMENSION ||
                                                w * h > MAX_IMAGE_INPUT_PIXELS
                                            )
                                                onInvalid(
                                                    url,
                                                    `参考图「${file.name}」超出尺寸限制，请缩小后重新添加。`
                                                );
                                        }}
                                        onError={() => {
                                            if (index) onInvalid(url, `无法读取参考图「${file.name}」，请移除后重试。`);
                                        }}
                                    />
                                    <ZoomIn size={16} aria-hidden />
                                </button>
                                <div className='min-w-0 flex-1'>
                                    <p className='truncate' title={file.name}>
                                        {file.name}
                                    </p>
                                    <small>
                                        {index === 0 ? (
                                            <>
                                                <Pin size={12} />
                                                主图
                                                {editOriginalImageSize
                                                    ? ` · ${editOriginalImageSize.width} × ${editOriginalImageSize.height}`
                                                    : ''}
                                            </>
                                        ) : (
                                            `参考图 ${index + 1}`
                                        )}
                                    </small>
                                </div>
                                {index > 0 && (
                                    <Button
                                        type='button'
                                        size='sm'
                                        variant='ghost'
                                        disabled={disabled}
                                        aria-label={`将第 ${index + 1} 张图片设为主图`}
                                        title='移到第一张，作为蒙版底图'
                                        onClick={() => request({ action: 'promote', index })}>
                                        设为主图
                                    </Button>
                                )}
                                <Button
                                    type='button'
                                    variant='danger'
                                    size='icon'
                                    disabled={disabled}
                                    aria-label={`移除第 ${index + 1} 张图片`}
                                    onClick={() => request({ action: 'remove', index })}>
                                    <X />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            )}
            <p id='image-upload-limits' className='text-muted-foreground text-xs leading-5'>
                PNG、JPEG、WebP · 单图 ≤ {(MAX_IMAGE_INPUT_PIXELS / 1_000_000).toFixed(1)} MP
                <br />
                最长边 {MAX_IMAGE_INPUT_DIMENSION} px，含蒙版合计 ≤ {MAX_IMAGE_PAYLOAD_BYTES / 1024 / 1024} MiB
            </p>
            <Dialog
                open={preview !== null}
                onOpenChange={(open) => {
                    if (!open) setPreview(null);
                }}>
                <DialogContent className='sm:max-w-3xl'>
                    <DialogHeader>
                        <DialogTitle>{preview === 0 ? '主图预览' : `参考图 ${(preview ?? 0) + 1}`}</DialogTitle>
                        <DialogDescription className='break-all'>
                            {preview === null ? '' : imageFiles[preview]?.name}
                        </DialogDescription>
                    </DialogHeader>
                    {preview !== null && sourceImagePreviewUrls[preview] && (
                        <div className='studio-ref-preview'>
                            {previewFailed ? (
                                <p role='alert'>无法预览这张参考图，请检查文件。</p>
                            ) : (
                                <Image
                                    src={sourceImagePreviewUrls[preview]}
                                    alt={`参考图 ${preview + 1} 大图`}
                                    fill
                                    loading='eager'
                                    unoptimized
                                    className='object-contain'
                                    onError={() => setPreviewFailed(true)}
                                />
                            )}
                        </div>
                    )}
                </DialogContent>
            </Dialog>
            <Dialog
                open={!!pending}
                onOpenChange={(open) => {
                    if (!open) setPending(null);
                }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{pending?.action === 'promote' ? '更换主图？' : '移除主图？'}</DialogTitle>
                        <DialogDescription>
                            蒙版绑定第一张参考图。此操作会同时清除当前蒙版、笔画和撤销记录，已生成的作品不受影响。
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant='outline' onClick={() => setPending(null)}>
                            取消
                        </Button>
                        <Button variant='destructive' disabled={disabled} onClick={() => pending && apply(pending)}>
                            确认并清除蒙版
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
