'use client';

import {
    ComposerFooter,
    ComposerModel,
    ComposerPrompt,
    ComposerRequestOptions,
    type ComposerStatusProps
} from '@/components/composer-controls';
import { ImageOptions } from '@/components/image-options';
import { MaskCanvas } from '@/components/mask-canvas';
import { ReferenceImages } from '@/components/reference-images';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import type { EditingComposerProps, MaskPoint } from '@/hooks/use-editing-composer';
import {
    clearMask,
    commitMaskStroke,
    createMaskHistory,
    markMaskSaved,
    maskPoints,
    redoMask,
    replaceMask,
    undoMask,
    type MaskHistory,
    type MaskSnapshot
} from '@/lib/mask-history';
import { drawMaskPoints, renderMaskPreview } from '@/lib/mask-rendering';
import {
    type GptImageModel,
    type ImageBackground,
    type ImageModeration,
    type ImageOutputFormat,
    type ImageQuality
} from '@/lib/models';
import { validateCustomSize, type SizePreset } from '@/lib/size-utils';
import { MAX_IMAGE_INPUT_DIMENSION, MAX_IMAGE_INPUT_PIXELS } from '@/lib/upload-limits';
import { validateImageUploads } from '@/lib/upload-utils';
import {
    ArrowLeft,
    Check,
    ChevronDown,
    Eraser,
    Loader2,
    Paintbrush,
    Save,
    ScanEye,
    UploadCloud,
    X
} from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';
import { createPortal } from 'react-dom';

export type EditingFormData = {
    prompt: string;
    n: number;
    size: SizePreset;
    customWidth: number;
    customHeight: number;
    quality: ImageQuality;
    output_format: ImageOutputFormat;
    output_compression?: number;
    background: ImageBackground;
    moderation: ImageModeration;
    imageFiles: File[];
    maskFile: File | null;
    model: GptImageModel;
};

type EditingFormProps = EditingComposerProps &
    ComposerStatusProps & {
        acceptPaste: boolean;
        draftReady: boolean;
        onSubmit: (data: EditingFormData) => void;
        isLoading: boolean;
        currentMode: 'generate' | 'edit';
        isPasswordRequiredByBackend: boolean | null;
        clientPasswordHash: string | null;
        onOpenPasswordDialog: () => void;
        maskEditorHost: HTMLElement | null;
    };

export function EditingForm({
    onSubmit,
    isLoading,
    currentMode,
    draftStatus,
    isPasswordRequiredByBackend,
    clientPasswordHash,
    onOpenPasswordDialog,
    maskEditorHost,
    busyLabel,
    onCancel,
    isCancelling,
    configurationStatus,
    onOpenSettings,
    acceptPaste,
    draftReady,
    makePrimary,
    editModel,
    setEditModel,
    imageFiles,
    sourceImagePreviewUrls,
    addImages,
    removeImage,
    maxImages,
    editPrompt,
    setEditPrompt,
    editN,
    setEditN,
    editSize,
    setEditSize,
    editCustomWidth,
    setEditCustomWidth,
    editCustomHeight,
    setEditCustomHeight,
    editQuality,
    setEditQuality,
    editOutputFormat,
    setEditOutputFormat,
    editCompression,
    setEditCompression,
    editBackground,
    setEditBackground,
    editModeration,
    setEditModeration,
    editBrushSize,
    setEditBrushSize,
    editShowMaskEditor,
    setEditShowMaskEditor,
    editBaseMaskFile,
    setEditBaseMaskFile,
    editGeneratedMaskFile,
    setEditGeneratedMaskFile,
    editIsMaskSaved,
    setEditIsMaskSaved,
    editOriginalImageSize,
    setEditOriginalImageSize,
    editDrawnPoints,
    setEditDrawnPoints,
    editMaskPreviewUrl,
    setEditMaskPreviewUrl,
    enableStreaming,
    setEnableStreaming,
    partialImages,
    setPartialImages
}: EditingFormProps) {
    const firstImageFile = imageFiles[0];
    const firstImagePreviewUrl = sourceImagePreviewUrls[0] ?? null;
    const [uploadError, setUploadError] = React.useState<string | null>(null);
    const [sourceError, setSourceError] = React.useState<string | null>(null);
    const [isMaskPending, setIsMaskPending] = React.useState(false);
    const maskTriggerRef = React.useRef<HTMLButtonElement>(null);
    const maskFeedbackRef = React.useRef<HTMLDivElement>(null);
    const [referenceErrors, setReferenceErrors] = React.useState<Record<string, string>>({});
    const referenceError = sourceImagePreviewUrls
        .slice(1)
        .map((url) => referenceErrors[url])
        .find(Boolean);
    const feedback = sourceError || referenceError || uploadError;

    React.useEffect(() => {
        if (feedback && editShowMaskEditor && currentMode === 'edit')
            maskFeedbackRef.current?.scrollIntoView({ block: 'nearest' });
    }, [feedback, editShowMaskEditor, currentMode]);

    const returnToPreview = () => {
        setEditShowMaskEditor(false);
        requestAnimationFrame(() => {
            const trigger = maskTriggerRef.current;
            if (trigger?.getClientRects().length) {
                trigger.focus();
            } else {
                // On mobile the composer is hidden while the canvas tab is active.
                maskEditorHost?.parentElement
                    ?.querySelector<HTMLElement>('[aria-label="预览画布"]')
                    ?.focus({ preventScroll: true });
            }
        });
    };

    const showCompression = editOutputFormat === 'jpeg' || editOutputFormat === 'webp';
    const customSizeValidation =
        editSize === 'custom' ? validateCustomSize(editCustomWidth, editCustomHeight) : { valid: true as const };
    const customSizeInvalid = !customSizeValidation.valid;

    // Disable streaming when editN > 1 (OpenAI limitation)
    React.useEffect(() => {
        if (editN[0] > 1 && enableStreaming) {
            setEnableStreaming(false);
        }
    }, [editN, enableStreaming, setEnableStreaming]);

    const canvasRef = React.useRef<HTMLCanvasElement>(null);
    const visualFeedbackCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const baseMaskRef = React.useRef<HTMLImageElement | null>(null);
    const baseCacheRef = React.useRef(new WeakMap<File, HTMLImageElement>());
    const [baseMaskRevision, setBaseMaskRevision] = React.useState(0);
    const [maskHistory, setMaskHistory] = React.useState(() =>
        createMaskHistory(editBaseMaskFile, editDrawnPoints, editGeneratedMaskFile)
    );
    const historyRef = React.useRef(maskHistory);
    const strokeRef = React.useRef<MaskPoint[]>([]);
    const isDrawing = React.useRef(false);
    const strokeTimer = React.useRef<number | undefined>(undefined);
    const lastPos = React.useRef<{ x: number; y: number } | null>(null);
    const maskInputRef = React.useRef<HTMLInputElement>(null);
    const firstImageRef = React.useRef(firstImageFile);
    const dimensionsSourceRef = React.useRef<File | undefined>(undefined);
    const knownDraftRef = React.useRef({
        source: firstImageFile,
        base: editBaseMaskFile,
        points: editDrawnPoints,
        mask: editGeneratedMaskFile
    });
    const maskTaskVersionRef = React.useRef(0);
    const pendingMaskUrlRef = React.useRef<string | null>(null);
    const imageFilesRef = React.useRef(imageFiles);

    React.useEffect(() => {
        imageFilesRef.current = imageFiles;
    }, [imageFiles]);

    const cancelPendingMask = React.useCallback(() => {
        window.clearTimeout(strokeTimer.current);
        maskTaskVersionRef.current += 1;
        if (pendingMaskUrlRef.current) {
            URL.revokeObjectURL(pendingMaskUrlRef.current);
            pendingMaskUrlRef.current = null;
        }
    }, []);
    React.useEffect(() => () => cancelPendingMask(), [cancelPendingMask]);

    const publishMask = React.useCallback(
        (snapshot: MaskSnapshot) => {
            const points = maskPoints(snapshot);
            knownDraftRef.current = {
                source: firstImageRef.current,
                base: snapshot.base,
                points,
                mask: snapshot.savedFile
            };
            setEditBaseMaskFile(snapshot.base);
            setEditDrawnPoints(points);
            setEditGeneratedMaskFile(snapshot.savedFile);
            setEditIsMaskSaved(!!snapshot.savedFile);
            setEditMaskPreviewUrl(snapshot.savedFile ? URL.createObjectURL(snapshot.savedFile) : null);
        },
        [setEditBaseMaskFile, setEditDrawnPoints, setEditGeneratedMaskFile, setEditIsMaskSaved, setEditMaskPreviewUrl]
    );

    const applyHistory = React.useCallback(
        (next: MaskHistory) => {
            cancelPendingMask();
            isDrawing.current = false;
            strokeRef.current = [];
            lastPos.current = null;
            historyRef.current = next;
            setMaskHistory(next);
            baseMaskRef.current = next.present.base ? (baseCacheRef.current.get(next.present.base) ?? null) : null;
            setBaseMaskRevision((revision) => revision + 1);
            setIsMaskPending(false);
            publishMask(next.present);
        },
        [cancelPendingMask, publishMask]
    );

    // External draft restoration is a new editing session. Internal publications keep their undo stack.
    React.useEffect(() => {
        const previous = knownDraftRef.current;
        if (
            previous.source === firstImageFile &&
            previous.base === editBaseMaskFile &&
            previous.points === editDrawnPoints &&
            previous.mask === editGeneratedMaskFile
        )
            return;
        knownDraftRef.current = {
            source: firstImageFile,
            base: editBaseMaskFile,
            points: editDrawnPoints,
            mask: editGeneratedMaskFile
        };
        let cancelled = false;
        cancelPendingMask();
        const base = editBaseMaskFile ?? (!editDrawnPoints.length ? editGeneratedMaskFile : null);
        const next = createMaskHistory(base, editDrawnPoints, editGeneratedMaskFile);
        historyRef.current = next;
        isDrawing.current = false;
        strokeRef.current = [];
        queueMicrotask(() => {
            if (cancelled) return;
            setMaskHistory(next);
            setIsMaskPending(false);
            if (base !== editBaseMaskFile) {
                knownDraftRef.current.base = base;
                setEditBaseMaskFile(base);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [
        firstImageFile,
        editBaseMaskFile,
        editDrawnPoints,
        editGeneratedMaskFile,
        cancelPendingMask,
        setEditBaseMaskFile
    ]);

    React.useEffect(() => {
        let cancelled = false;
        firstImageRef.current = firstImageFile;
        dimensionsSourceRef.current = undefined;
        cancelPendingMask();
        isDrawing.current = false;
        strokeRef.current = [];
        lastPos.current = null;
        queueMicrotask(() => {
            if (cancelled) return;
            setEditOriginalImageSize(null);
            setUploadError(null);
            setSourceError(null);
            if (!firstImageFile || !firstImagePreviewUrl) {
                setEditShowMaskEditor(false);
                return;
            }
            const img = new window.Image();
            img.onload = () => {
                if (cancelled) return;
                const { naturalWidth: width, naturalHeight: height } = img;
                if (
                    width > MAX_IMAGE_INPUT_DIMENSION ||
                    height > MAX_IMAGE_INPUT_DIMENSION ||
                    width * height > MAX_IMAGE_INPUT_PIXELS
                ) {
                    setSourceError(`第一张参考图为 ${width}×${height}，超出尺寸限制。请缩小后重新添加。`);
                    return;
                }
                dimensionsSourceRef.current = firstImageFile;
                setEditOriginalImageSize({ width, height });
            };
            img.onerror = () => {
                if (!cancelled) setSourceError('无法读取第一张参考图，请更换有效的 PNG、JPEG 或 WebP 图片。');
            };
            img.src = firstImagePreviewUrl;
        });
        return () => {
            cancelled = true;
        };
    }, [firstImageFile, firstImagePreviewUrl, cancelPendingMask, setEditOriginalImageSize, setEditShowMaskEditor]);

    React.useEffect(() => {
        let cancelled = false;
        baseMaskRef.current = null;
        const cached = editBaseMaskFile ? baseCacheRef.current.get(editBaseMaskFile) : undefined;
        if (!editBaseMaskFile || cached) {
            baseMaskRef.current = cached ?? null;
            queueMicrotask(() => {
                if (!cancelled) setBaseMaskRevision((revision) => revision + 1);
            });
            return () => {
                cancelled = true;
            };
        }
        if (!editOriginalImageSize || dimensionsSourceRef.current !== firstImageFile) return;
        const url = URL.createObjectURL(editBaseMaskFile);
        const img = new window.Image();
        queueMicrotask(() => {
            if (!cancelled) setIsMaskPending(true);
        });
        img.onload = () => {
            if (cancelled) return;
            URL.revokeObjectURL(url);
            setIsMaskPending(false);
            if (img.width !== editOriginalImageSize.width || img.height !== editOriginalImageSize.height) {
                setUploadError('恢复的蒙版尺寸与参考图不一致，请重新上传蒙版或清空。');
                return;
            }
            baseCacheRef.current.set(editBaseMaskFile, img);
            baseMaskRef.current = img;
            setBaseMaskRevision((revision) => revision + 1);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            if (!cancelled) {
                setIsMaskPending(false);
                setUploadError('无法读取恢复的蒙版，请重新上传或清空。');
            }
        };
        img.src = url;
        return () => {
            cancelled = true;
            URL.revokeObjectURL(url);
        };
    }, [editBaseMaskFile, editOriginalImageSize, firstImageFile]);

    React.useLayoutEffect(() => {
        const displayCanvas = canvasRef.current;
        if (!displayCanvas || !editOriginalImageSize) {
            visualFeedbackCanvasRef.current = null;
            return;
        }
        if (isDrawing.current) return;
        const buffer = (visualFeedbackCanvasRef.current ??= document.createElement('canvas'));
        if (buffer.width !== displayCanvas.width) buffer.width = displayCanvas.width;
        if (buffer.height !== displayCanvas.height) buffer.height = displayCanvas.height;
        renderMaskPreview(displayCanvas, buffer, editDrawnPoints, baseMaskRef.current);
    }, [editDrawnPoints, editOriginalImageSize, editShowMaskEditor, baseMaskRevision, maskEditorHost, currentMode]);

    const getMousePos = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        return {
            x: (e.clientX - rect.left) * scaleX,
            y: (e.clientY - rect.top) * scaleY
        };
    };

    const publishStroke = () => {
        if (!isDrawing.current) return;
        publishMask({
            ...historyRef.current.present,
            strokes: [...historyRef.current.present.strokes, strokeRef.current],
            savedFile: null
        });
    };

    const addPoints = (points: MaskPoint[]) => {
        const first = strokeRef.current.length === 0;
        for (const point of points) strokeRef.current.push(point);
        const display = canvasRef.current;
        const buffer = visualFeedbackCanvasRef.current;
        if (display && buffer) renderMaskPreview(display, buffer, points);
        // Invalidate the previous saved mask immediately, then publish only on
        // pause or release. Pointer moves do not rebuild the whole composer.
        window.clearTimeout(strokeTimer.current);
        if (first) publishStroke();
        else strokeTimer.current = window.setTimeout(publishStroke, 120);
    };

    const startDrawing = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (isLoading || isMaskPending || !e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        const currentPos = getMousePos(e);
        if (!currentPos) return;
        cancelPendingMask();
        isDrawing.current = true;
        strokeRef.current = [];
        e.currentTarget.setPointerCapture(e.pointerId);
        lastPos.current = currentPos;
        addPoints([{ ...currentPos, size: editBrushSize[0] }]);
    };

    const drawLine = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (isLoading || !e.isPrimary || !isDrawing.current) return;
        e.preventDefault();
        const currentPos = getMousePos(e);
        if (!currentPos || !lastPos.current) return;

        const dist = Math.hypot(currentPos.x - lastPos.current.x, currentPos.y - lastPos.current.y);
        const angle = Math.atan2(currentPos.y - lastPos.current.y, currentPos.x - lastPos.current.x);
        const step = Math.max(1, editBrushSize[0] / 4);

        const points: MaskPoint[] = [];
        for (let i = step; i < dist; i += step) {
            const x = lastPos.current.x + Math.cos(angle) * i;
            const y = lastPos.current.y + Math.sin(angle) * i;
            points.push({ x, y, size: editBrushSize[0] });
        }
        points.push({ ...currentPos, size: editBrushSize[0] });
        addPoints(points);

        lastPos.current = currentPos;
    };

    const stopDrawing = React.useCallback(() => {
        if (!isDrawing.current) return;
        const next = commitMaskStroke(historyRef.current, strokeRef.current);
        applyHistory(next);
    }, [applyHistory]);

    React.useEffect(() => {
        if (!editShowMaskEditor || currentMode !== 'edit') {
            queueMicrotask(stopDrawing);
            return;
        }
        window.addEventListener('blur', stopDrawing);
        return () => window.removeEventListener('blur', stopDrawing);
    }, [currentMode, editShowMaskEditor, stopDrawing]);

    const handleClearMask = () => {
        setUploadError(null);
        applyHistory(clearMask(historyRef.current));
    };
    const handleUndo = () => {
        if (!isLoading && !isMaskPending) {
            const current = isDrawing.current
                ? commitMaskStroke(historyRef.current, strokeRef.current)
                : historyRef.current;
            applyHistory(undoMask(current));
        }
    };
    const handleRedo = () => {
        if (!isLoading && !isMaskPending) applyHistory(redoMask(historyRef.current));
    };

    const generateAndSaveMask = () => {
        if (isDrawing.current || isMaskPending || isLoading) return;
        cancelPendingMask();
        setUploadError(null);
        if (!editOriginalImageSize || (!editBaseMaskFile && editDrawnPoints.length === 0)) {
            setIsMaskPending(false);
            setEditGeneratedMaskFile(null);
            setEditIsMaskSaved(false);
            setEditMaskPreviewUrl(null);
            return;
        }
        if (editBaseMaskFile && !baseMaskRef.current) {
            setUploadError('蒙版尚未载入，请重新上传或清空。');
            return;
        }
        const version = maskTaskVersionRef.current;
        const sourceFile = firstImageFile;
        setIsMaskPending(true);

        const offscreenCanvas = document.createElement('canvas');
        offscreenCanvas.width = editOriginalImageSize.width;
        offscreenCanvas.height = editOriginalImageSize.height;
        const offscreenCtx = offscreenCanvas.getContext('2d');

        if (!offscreenCtx) {
            setIsMaskPending(false);
            setUploadError('无法创建蒙版，请刷新后重试，或上传 PNG 蒙版。');
            return;
        }

        if (baseMaskRef.current) {
            offscreenCtx.drawImage(baseMaskRef.current, 0, 0);
        } else {
            offscreenCtx.fillStyle = '#000000';
            offscreenCtx.fillRect(0, 0, offscreenCanvas.width, offscreenCanvas.height);
        }
        offscreenCtx.globalCompositeOperation = 'destination-out';
        drawMaskPoints(offscreenCtx, editDrawnPoints);

        try {
            offscreenCanvas.toBlob((blob) => {
                if (version !== maskTaskVersionRef.current || sourceFile !== firstImageRef.current) return;
                setIsMaskPending(false);
                if (blob) {
                    const maskFile = new File([blob], 'generated-mask.png', { type: 'image/png' });
                    const validationError = validateImageUploads(imageFilesRef.current, maskFile, maxImages);
                    if (validationError) {
                        setUploadError(validationError);
                        return;
                    }
                    applyHistory(markMaskSaved(historyRef.current, maskFile));
                } else {
                    setUploadError('蒙版生成失败，请重新保存或上传 PNG 蒙版。');
                    setEditIsMaskSaved(false);
                    setEditMaskPreviewUrl(null);
                }
            }, 'image/png');
        } catch {
            setIsMaskPending(false);
            setUploadError('蒙版生成失败，请重新保存或上传 PNG 蒙版。');
        }
    };

    const handleMaskFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (isLoading || !file || !editOriginalImageSize) return;
        const validationError = validateImageUploads(imageFiles, file, maxImages);
        if (validationError) {
            setUploadError(validationError);
            return;
        }

        cancelPendingMask();
        const version = maskTaskVersionRef.current;
        const sourceFile = firstImageFile;
        setIsMaskPending(true);
        setUploadError(null);
        const img = new window.Image();
        const objectUrl = URL.createObjectURL(file);
        pendingMaskUrlRef.current = objectUrl;
        const releaseUrl = () => {
            URL.revokeObjectURL(objectUrl);
            if (pendingMaskUrlRef.current === objectUrl) pendingMaskUrlRef.current = null;
        };
        const isCurrent = () => version === maskTaskVersionRef.current && sourceFile === firstImageRef.current;

        img.onload = () => {
            if (!isCurrent()) {
                releaseUrl();
                return;
            }
            setIsMaskPending(false);
            if (img.width !== editOriginalImageSize.width || img.height !== editOriginalImageSize.height) {
                setUploadError(
                    `蒙版尺寸（${img.width}×${img.height}）必须与原图尺寸（${editOriginalImageSize.width}×${editOriginalImageSize.height}）一致。`
                );
                releaseUrl();
                return;
            }
            const currentValidationError = validateImageUploads(imageFilesRef.current, file, maxImages);
            if (currentValidationError) {
                setUploadError(currentValidationError);
                releaseUrl();
                return;
            }

            baseCacheRef.current.set(file, img);
            releaseUrl();
            applyHistory(replaceMask(historyRef.current, file));
        };

        img.onerror = () => {
            if (isCurrent()) {
                setIsMaskPending(false);
                setUploadError('无法读取上传的蒙版图片，请检查文件后重试。');
            }
            releaseUrl();
        };

        img.src = objectUrl;
    };

    const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (
            isLoading ||
            isMaskPending ||
            referenceError ||
            isDrawing.current ||
            (imageFiles.length && !editOriginalImageSize)
        )
            return;
        setUploadError(null);
        if (imageFiles.length === 0) {
            setUploadError('请至少选择一张需要编辑的图片。');
            return;
        }
        if ((editDrawnPoints.length > 0 || editBaseMaskFile) && !editIsMaskSaved) {
            setUploadError('请先保存已绘制的蒙版，再提交编辑。');
            return;
        }
        if (editBaseMaskFile && !baseMaskRef.current) {
            setUploadError('蒙版尚未载入，请重新上传或清空。');
            return;
        }
        const validationError = validateImageUploads(imageFiles, editGeneratedMaskFile, maxImages);
        if (validationError) {
            setUploadError(validationError);
            return;
        }
        if (customSizeInvalid) {
            return;
        }

        const formData: EditingFormData = {
            prompt: editPrompt,
            n: editN[0],
            size: editSize,
            customWidth: editCustomWidth,
            customHeight: editCustomHeight,
            quality: editQuality,
            output_format: editOutputFormat,
            background: editBackground,
            moderation: editModeration,
            imageFiles: imageFiles,
            maskFile: editGeneratedMaskFile,
            model: editModel
        };
        if (showCompression) {
            formData.output_compression = editCompression[0];
        }
        setEditShowMaskEditor(false);
        onSubmit(formData);
    };

    const hasMask = !!(editBaseMaskFile || editGeneratedMaskFile || editDrawnPoints.length);
    const activeStroke =
        editDrawnPoints.length > maskHistory.present.strokes.reduce((count, stroke) => count + stroke.length, 0);

    return (
        <>
            <form onSubmit={handleSubmit} className='studio-form' aria-label='参考图与编辑'>
                <CardContent className='studio-form-scroll'>
                    <ComposerPrompt
                        draftStatus={draftStatus}
                        id='edit-prompt'
                        mode='edit'
                        value={editPrompt}
                        onChange={setEditPrompt}
                        disabled={isLoading}
                    />
                    {draftReady ? (
                        <ReferenceImages
                            imageFiles={imageFiles}
                            sourceImagePreviewUrls={sourceImagePreviewUrls}
                            editOriginalImageSize={editOriginalImageSize}
                            maxImages={maxImages}
                            addImages={addImages}
                            removeImage={removeImage}
                            makePrimary={makePrimary}
                            disabled={isLoading || isMaskPending || activeStroke}
                            hasMask={hasMask}
                            acceptPaste={currentMode === 'edit' && acceptPaste}
                            onError={setUploadError}
                            onInvalid={(url, error) =>
                                setReferenceErrors((previous) => ({ ...previous, [url]: error }))
                            }
                        />
                    ) : (
                        <div className='studio-field'>
                            <span className='studio-field-name'>参考图片</span>
                            <div className='studio-dropzone' aria-disabled='true'>
                                草稿恢复完成后可添加参考图
                            </div>
                        </div>
                    )}
                    <div className='studio-mask-entry'>
                        <Button
                            ref={maskTriggerRef}
                            type='button'
                            variant='outline'
                            size='sm'
                            onClick={() => (editShowMaskEditor ? returnToPreview() : setEditShowMaskEditor(true))}
                            disabled={isLoading || !editOriginalImageSize}
                            title={editOriginalImageSize ? '在第一张参考图上绘制或上传蒙版' : '请先添加有效的参考图'}
                            className='w-full justify-start'>
                            <ScanEye />
                            {editShowMaskEditor
                                ? '关闭蒙版编辑器'
                                : editGeneratedMaskFile
                                  ? '编辑已保存的蒙版'
                                  : '创建蒙版'}
                            {hasMask && (
                                <span
                                    aria-hidden='true'
                                    className={
                                        editIsMaskSaved
                                            ? 'text-success ml-auto text-xs'
                                            : 'text-warning ml-auto text-xs'
                                    }>
                                    {editIsMaskSaved ? '已保存' : '未保存'}
                                </span>
                            )}
                        </Button>
                        {hasMask && !editIsMaskSaved && !editShowMaskEditor && (
                            <p className='text-warning mt-2 text-xs' role='status'>
                                笔画已保留，提交前需在画布保存蒙版。
                            </p>
                        )}
                    </div>
                    <ComposerModel
                        id='edit-model-select'
                        value={editModel}
                        onChange={setEditModel}
                        disabled={isLoading}
                    />
                    <ImageOptions
                        idPrefix='edit'
                        n={editN}
                        setN={setEditN}
                        model={editModel}
                        disabled={isLoading}
                        size={editSize}
                        setSize={setEditSize}
                        customWidth={editCustomWidth}
                        setCustomWidth={setEditCustomWidth}
                        customHeight={editCustomHeight}
                        setCustomHeight={setEditCustomHeight}
                        sizeValidation={customSizeValidation}
                        quality={editQuality}
                        setQuality={setEditQuality}
                        background={editBackground}
                        setBackground={setEditBackground}
                        outputFormat={editOutputFormat}
                        setOutputFormat={setEditOutputFormat}
                        compression={editCompression}
                        setCompression={setEditCompression}
                        moderation={editModeration}
                        setModeration={setEditModeration}
                        advancedContent={
                            <ComposerRequestOptions
                                idPrefix='edit'
                                n={editN}
                                enableStreaming={enableStreaming}
                                setEnableStreaming={setEnableStreaming}
                                partialImages={partialImages}
                                setPartialImages={setPartialImages}
                                disabled={isLoading}
                                passwordRequired={isPasswordRequiredByBackend}
                                hasPassword={!!clientPasswordHash}
                                onOpenPassword={onOpenPasswordDialog}
                            />
                        }
                    />
                </CardContent>
                {feedback && !editShowMaskEditor && (
                    <div className='studio-edit-feedback'>
                        <Alert variant='destructive'>
                            <AlertDescription>
                                {feedback}
                                {uploadError && !sourceError && !referenceError && (
                                    <Button
                                        type='button'
                                        variant='ghost'
                                        size='icon'
                                        aria-label='关闭上传提示'
                                        onClick={() => setUploadError(null)}>
                                        <X />
                                    </Button>
                                )}
                                {uploadError === '请先保存已绘制的蒙版，再提交编辑。' && (
                                    <Button
                                        type='button'
                                        variant='ghost'
                                        size='sm'
                                        onClick={() => setEditShowMaskEditor(true)}>
                                        打开蒙版保存
                                    </Button>
                                )}
                            </AlertDescription>
                        </Alert>
                    </div>
                )}
                <ComposerFooter
                    busyLabel={busyLabel}
                    onCancel={onCancel}
                    isCancelling={isCancelling}
                    configurationStatus={configurationStatus}
                    onOpenSettings={onOpenSettings}
                    outputFormat={editOutputFormat}
                    background={editBackground}
                    count={editN[0]}
                    mode='edit'
                    isLoading={isLoading}
                    disabledReason={
                        referenceError
                            ? '请移除无效的参考图'
                            : isMaskPending
                              ? '正在处理蒙版…'
                              : activeStroke
                                ? '请先完成当前笔画'
                                : !imageFiles.length
                                  ? '请添加至少一张参考图'
                                  : !editOriginalImageSize
                                    ? sourceError
                                        ? '请更换无法读取的参考图'
                                        : '正在读取参考图…'
                                    : !editPrompt.trim()
                                      ? '请填写编辑描述'
                                      : customSizeInvalid
                                        ? '请修正自定义尺寸'
                                        : undefined
                    }
                />
            </form>
            {maskEditorHost &&
                currentMode === 'edit' &&
                editShowMaskEditor &&
                firstImagePreviewUrl &&
                editOriginalImageSize &&
                createPortal(
                    <div className='studio-mask-editor' aria-label='蒙版画布'>
                        <div className='studio-mask-heading'>
                            <div className='studio-mask-state'>
                                <h2>蒙版编辑</h2>
                                {isMaskPending ? (
                                    <span role='status'>正在处理…</span>
                                ) : editIsMaskSaved && editMaskPreviewUrl ? (
                                    <details
                                        className='studio-mask-saved'
                                        onKeyDown={(event) => {
                                            if (event.key === 'Escape') event.currentTarget.open = false;
                                        }}
                                        onBlur={(event) => {
                                            if (!event.currentTarget.contains(event.relatedTarget))
                                                event.currentTarget.open = false;
                                        }}>
                                        <summary className='studio-disclosure' title='查看导出的蒙版'>
                                            <Check size={15} />
                                            蒙版已保存
                                            <ChevronDown size={14} />
                                        </summary>
                                        <div className='studio-mask-sample'>
                                            <div className='studio-transparency'>
                                                <Image
                                                    src={editMaskPreviewUrl}
                                                    alt='已生成的蒙版预览'
                                                    width={editOriginalImageSize.width}
                                                    height={editOriginalImageSize.height}
                                                    loading='eager'
                                                    className='max-h-44 w-auto object-contain'
                                                    unoptimized
                                                />
                                            </div>
                                            <small>透明区域为编辑范围</small>
                                        </div>
                                    </details>
                                ) : hasMask ? (
                                    <span className='text-warning' role='status'>
                                        蒙版未保存
                                    </span>
                                ) : null}
                            </div>
                            <Button type='button' variant='ghost' size='sm' onClick={returnToPreview}>
                                <ArrowLeft />
                                返回预览
                            </Button>
                        </div>
                        <p className='studio-mask-tip'>
                            {editBaseMaskFile ? '已保留上传蒙版的透明区域，可继续涂抹。' : '涂抹需要修改的区域。'}
                            蒙版外的细节也可能变化。
                        </p>
                        <MaskCanvas
                            key={firstImagePreviewUrl}
                            brushRadius={editBrushSize[0]}
                            imageUrl={firstImagePreviewUrl}
                            width={editOriginalImageSize.width}
                            height={editOriginalImageSize.height}
                            canvasRef={canvasRef}
                            disabled={isLoading || isMaskPending}
                            canUndo={maskHistory.past.length > 0 || activeStroke}
                            canRedo={maskHistory.future.length > 0 && !activeStroke}
                            onUndo={handleUndo}
                            onRedo={handleRedo}
                            onDrawStart={startDrawing}
                            onDrawMove={drawLine}
                            onDrawEnd={stopDrawing}
                        />

                        <div className='studio-brush'>
                            <span id='brush-size-label'>
                                <Paintbrush size={16} />
                                画笔半径
                            </span>
                            <Slider
                                id='brush-size-slider'
                                min={5}
                                max={100}
                                step={1}
                                aria-labelledby='brush-size-label'
                                aria-valuetext={`${editBrushSize[0]} 像素`}
                                value={editBrushSize}
                                onValueChange={setEditBrushSize}
                                disabled={isLoading || isMaskPending}
                            />
                            <span>{editBrushSize[0]} px</span>
                        </div>
                        {feedback && (
                            <Alert ref={maskFeedbackRef} variant='destructive' className='studio-mask-feedback'>
                                <AlertDescription>{feedback}</AlertDescription>
                            </Alert>
                        )}
                        <div className='studio-mask-bottom'>
                            <Button
                                type='button'
                                variant='outline'
                                size='sm'
                                onClick={() => maskInputRef.current?.click()}
                                disabled={isLoading || isMaskPending || activeStroke || !editOriginalImageSize}
                                title='上传与主图尺寸相同的 PNG 蒙版'>
                                <UploadCloud />
                                上传蒙版
                            </Button>
                            <input
                                ref={maskInputRef}
                                id='mask-file-input'
                                aria-label='上传 PNG 蒙版'
                                type='file'
                                accept='image/png'
                                onChange={handleMaskFileChange}
                                className='hidden'
                            />
                            <Button
                                type='button'
                                variant='danger'
                                size='sm'
                                onClick={handleClearMask}
                                disabled={isLoading || activeStroke || isMaskPending || (!hasMask && !feedback)}
                                title='清除已上传的蒙版和所有笔画，可撤销'>
                                <Eraser />
                                清空
                            </Button>
                            <small>按住空格拖动 · 滚轮缩放</small>
                            <Button
                                type='button'
                                size='sm'
                                onClick={generateAndSaveMask}
                                disabled={isLoading || isMaskPending || activeStroke || !hasMask}
                                title={hasMask ? '保存蒙版供本次编辑使用' : '请先绘制或上传蒙版'}>
                                {isMaskPending ? <Loader2 className='animate-spin' /> : <Save />}
                                {isMaskPending ? '处理中…' : '保存蒙版'}
                            </Button>
                        </div>
                    </div>,
                    maskEditorHost
                )}
        </>
    );
}
