'use client';

import type { GenerationFormData } from '@/components/generation-form';
import { normalizeComposerValues, type DraftContent } from '@/lib/composer-draft';
import { DEFAULT_GPT_IMAGE_MODEL } from '@/lib/models';
import { useCallback, useMemo, useState } from 'react';

export function useGenerationComposer() {
    const [model, setModel] = useState<GenerationFormData['model']>(DEFAULT_GPT_IMAGE_MODEL);
    const [prompt, setPrompt] = useState('');
    const [n, setN] = useState([1]);
    const [size, setSize] = useState<GenerationFormData['size']>('auto');
    const [customWidth, setCustomWidth] = useState(1024);
    const [customHeight, setCustomHeight] = useState(1024);
    const [quality, setQuality] = useState<GenerationFormData['quality']>('auto');
    const [outputFormat, setOutputFormat] = useState<GenerationFormData['output_format']>('png');
    const [compression, setCompression] = useState([100]);
    const [background, setBackground] = useState<GenerationFormData['background']>('auto');
    const [moderation, setModeration] = useState<GenerationFormData['moderation']>('auto');
    const [enableStreaming, setEnableStreaming] = useState(false);
    const [partialImages, setPartialImages] = useState<1 | 2 | 3>(2);
    const draft = useMemo<DraftContent>(
        () => ({
            values: {
                model,
                prompt,
                n: n[0],
                size,
                customWidth,
                customHeight,
                quality,
                outputFormat,
                compression: compression[0],
                background,
                moderation,
                enableStreaming,
                partialImages
            }
        }),
        [
            model,
            prompt,
            n,
            size,
            customWidth,
            customHeight,
            quality,
            outputFormat,
            compression,
            background,
            moderation,
            enableStreaming,
            partialImages
        ]
    );
    const restoreDraft = useCallback((value: DraftContent) => {
        const data = normalizeComposerValues(value.values);
        setModel(data.model);
        setPrompt(data.prompt);
        setN([data.n]);
        setSize(data.size);
        setCustomWidth(data.customWidth);
        setCustomHeight(data.customHeight);
        setQuality(data.quality);
        setOutputFormat(data.outputFormat);
        setCompression([data.compression]);
        setBackground(data.background);
        setModeration(data.moderation);
        setEnableStreaming(data.enableStreaming);
        setPartialImages(data.partialImages);
    }, []);
    return {
        draft,
        restoreDraft,
        model,
        setModel,
        prompt,
        setPrompt,
        n,
        setN,
        size,
        setSize,
        customWidth,
        setCustomWidth,
        customHeight,
        setCustomHeight,
        quality,
        setQuality,
        outputFormat,
        setOutputFormat,
        compression,
        setCompression,
        background,
        setBackground,
        moderation,
        setModeration,
        enableStreaming,
        setEnableStreaming,
        partialImages,
        setPartialImages
    };
}
