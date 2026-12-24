'use client';

import { normalizeComposerValues, restoreDraftFile, storeDraftFile, type DraftContent } from '@/lib/composer-draft';
import {
    DEFAULT_GPT_IMAGE_MODEL,
    MAX_EDIT_IMAGES,
    type GptImageModel,
    type ImageBackground,
    type ImageModeration,
    type ImageOutputFormat,
    type ImageQuality
} from '@/lib/models';
import type { SizePreset } from '@/lib/size-utils';
import { validateImageUploads } from '@/lib/upload-utils';
import * as React from 'react';

type ReferenceImage = { file: File; url: string };
export type MaskPoint = { x: number; y: number; size: number };

export function useEditingComposer() {
    const [references, setReferences] = React.useState<ReferenceImage[]>([]);
    const referencesRef = React.useRef<ReferenceImage[]>([]);
    const [editModel, setEditModel] = React.useState<GptImageModel>(DEFAULT_GPT_IMAGE_MODEL);
    const [editPrompt, setEditPrompt] = React.useState('');
    const [editN, setEditN] = React.useState([1]);
    const [editSize, setEditSize] = React.useState<SizePreset>('auto');
    const [editCustomWidth, setEditCustomWidth] = React.useState(1024);
    const [editCustomHeight, setEditCustomHeight] = React.useState(1024);
    const [editQuality, setEditQuality] = React.useState<ImageQuality>('auto');
    const [editOutputFormat, setEditOutputFormat] = React.useState<ImageOutputFormat>('png');
    const [editCompression, setEditCompression] = React.useState([100]);
    const [editBackground, setEditBackground] = React.useState<ImageBackground>('auto');
    const [editModeration, setEditModeration] = React.useState<ImageModeration>('auto');
    const [editBrushSize, setEditBrushSize] = React.useState([20]);
    const [editShowMaskEditor, setEditShowMaskEditor] = React.useState(false);
    const [editGeneratedMaskFile, setEditGeneratedMaskFile] = React.useState<File | null>(null);
    const [editBaseMaskFile, setEditBaseMaskFile] = React.useState<File | null>(null);
    const [editIsMaskSaved, setEditIsMaskSaved] = React.useState(false);
    const [editOriginalImageSize, setEditOriginalImageSize] = React.useState<{ width: number; height: number } | null>(
        null
    );
    const [editDrawnPoints, setEditDrawnPoints] = React.useState<MaskPoint[]>([]);
    const [editMaskPreviewUrl, setEditMaskPreviewUrl] = React.useState<string | null>(null);
    const [enableStreaming, setEnableStreaming] = React.useState(false);
    const [partialImages, setPartialImages] = React.useState<1 | 2 | 3>(2);
    const imageFiles = React.useMemo(() => references.map(({ file }) => file), [references]);
    const sourceImagePreviewUrls = React.useMemo(() => references.map(({ url }) => url), [references]);

    const replaceReferences = React.useCallback((next: ReferenceImage[], preserveMask = false) => {
        if (!preserveMask && referencesRef.current[0]?.file !== next[0]?.file) {
            setEditBaseMaskFile(null);
            setEditGeneratedMaskFile(null);
            setEditIsMaskSaved(false);
            setEditDrawnPoints([]);
            setEditMaskPreviewUrl(null);
            setEditOriginalImageSize(null);
            setEditShowMaskEditor(false);
        }
        const retained = new Set(next.map(({ url }) => url));
        referencesRef.current.forEach(({ url }) => {
            if (!retained.has(url)) URL.revokeObjectURL(url);
        });
        referencesRef.current = next;
        setReferences(next);
    }, []);

    const addImages = React.useCallback(
        (files: File[]) => {
            const existing = referencesRef.current;
            const error = validateImageUploads([...existing.map(({ file }) => file), ...files], editGeneratedMaskFile);
            if (error) throw new Error(error);
            replaceReferences([...existing, ...files.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
        },
        [editGeneratedMaskFile, replaceReferences]
    );

    const removeImage = React.useCallback(
        (index: number) => {
            replaceReferences(referencesRef.current.filter((_, candidate) => candidate !== index));
        },
        [replaceReferences]
    );

    const loadImage = React.useCallback(
        (file: File) => {
            const error = validateImageUploads([file]);
            if (error) throw new Error(error);
            replaceReferences([{ file, url: URL.createObjectURL(file) }]);
        },
        [replaceReferences]
    );

    const draft = React.useMemo<DraftContent>(
        () => ({
            values: {
                model: editModel,
                prompt: editPrompt,
                n: editN[0],
                size: editSize,
                customWidth: editCustomWidth,
                customHeight: editCustomHeight,
                quality: editQuality,
                outputFormat: editOutputFormat,
                compression: editCompression[0],
                background: editBackground,
                moderation: editModeration,
                enableStreaming,
                partialImages
            },
            references: imageFiles.map(storeDraftFile),
            baseMask: editBaseMaskFile ? storeDraftFile(editBaseMaskFile) : null,
            mask: editGeneratedMaskFile ? storeDraftFile(editGeneratedMaskFile) : null,
            maskSaved: editIsMaskSaved,
            points: editDrawnPoints,
            brushSize: editBrushSize[0]
        }),
        [
            editModel,
            editPrompt,
            editN,
            editSize,
            editCustomWidth,
            editCustomHeight,
            editQuality,
            editOutputFormat,
            editCompression,
            editBackground,
            editModeration,
            enableStreaming,
            partialImages,
            imageFiles,
            editBaseMaskFile,
            editGeneratedMaskFile,
            editIsMaskSaved,
            editDrawnPoints,
            editBrushSize
        ]
    );
    const restoreDraft = React.useCallback(
        (value: DraftContent) => {
            const data = normalizeComposerValues(value.values);
            const files = (value.references ?? []).map(restoreDraftFile);
            const mask = value.mask ? restoreDraftFile(value.mask) : null;
            const base = value.baseMask ? restoreDraftFile(value.baseMask) : null;
            const invalid = validateImageUploads(files, mask) ?? (base ? validateImageUploads(files, base) : null);
            if (invalid) throw new Error(invalid);
            const points = value.points ?? [];
            if (
                !Array.isArray(points) ||
                points.some(
                    (point) =>
                        !Number.isFinite(point.x) ||
                        !Number.isFinite(point.y) ||
                        !Number.isFinite(point.size) ||
                        point.size <= 0
                )
            )
                throw new Error('草稿蒙版笔画无法读取。');
            replaceReferences(
                files.map((file) => ({ file, url: URL.createObjectURL(file) })),
                true
            );
            setEditModel(data.model);
            setEditPrompt(data.prompt);
            setEditN([data.n]);
            setEditSize(data.size);
            setEditCustomWidth(data.customWidth);
            setEditCustomHeight(data.customHeight);
            setEditQuality(data.quality);
            setEditOutputFormat(data.outputFormat);
            setEditCompression([data.compression]);
            setEditBackground(data.background);
            setEditModeration(data.moderation);
            setEnableStreaming(data.enableStreaming);
            setPartialImages(data.partialImages);
            setEditBaseMaskFile(base);
            setEditGeneratedMaskFile(mask);
            setEditIsMaskSaved(!!mask && value.maskSaved === true);
            setEditMaskPreviewUrl(mask ? URL.createObjectURL(mask) : null);
            setEditDrawnPoints(points);
            setEditBrushSize([
                typeof value.brushSize === 'number' && value.brushSize >= 1 && value.brushSize <= 100
                    ? value.brushSize
                    : 20
            ]);
            setEditShowMaskEditor(false);
            setEditOriginalImageSize(null);
        },
        [replaceReferences]
    );

    React.useEffect(
        () => () => {
            referencesRef.current.forEach(({ url }) => URL.revokeObjectURL(url));
            referencesRef.current = [];
        },
        []
    );

    React.useEffect(
        () => () => {
            if (editMaskPreviewUrl?.startsWith('blob:')) URL.revokeObjectURL(editMaskPreviewUrl);
        },
        [editMaskPreviewUrl]
    );

    const makePrimary = React.useCallback(
        (index: number) => {
            const current = referencesRef.current;
            if (!index || !current[index]) return;
            replaceReferences([current[index], ...current.filter((_, i) => i !== index)]);
        },
        [replaceReferences]
    );

    return {
        draft,
        restoreDraft,
        loadImage,
        imageFiles,
        sourceImagePreviewUrls,
        showMaskEditor: editShowMaskEditor,
        formProps: {
            imageFiles,
            sourceImagePreviewUrls,
            addImages,
            removeImage,
            makePrimary,
            maxImages: MAX_EDIT_IMAGES,
            editModel,
            setEditModel,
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
            editGeneratedMaskFile,
            setEditGeneratedMaskFile,
            editBaseMaskFile,
            setEditBaseMaskFile,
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
        }
    };
}

export type EditingComposerProps = ReturnType<typeof useEditingComposer>['formProps'];
