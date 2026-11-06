'use client';

import { ComposerFooter, ComposerModel, ComposerPrompt, ComposerRequestOptions } from '@/components/composer-controls';
import { ImageOptions } from '@/components/image-options';
import { ModeToggle } from '@/components/mode-toggle';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { type GptImageModel, type ImageBackground, type ImageModeration, type ImageOutputFormat, type ImageQuality } from '@/lib/models';
import { validateCustomSize, type SizePreset } from '@/lib/size-utils';
import * as React from 'react';

export type GenerationFormData = {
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
    model: GptImageModel;
};

type GenerationFormProps = {
    onSubmit: (data: GenerationFormData) => void;
    isLoading: boolean;
    currentMode: 'generate' | 'edit';
    onModeChange: (mode: 'generate' | 'edit') => void;
    isPasswordRequiredByBackend: boolean | null;
    clientPasswordHash: string | null;
    onOpenPasswordDialog: () => void;
    model: GenerationFormData['model'];
    setModel: React.Dispatch<React.SetStateAction<GenerationFormData['model']>>;
    prompt: string;
    setPrompt: React.Dispatch<React.SetStateAction<string>>;
    n: number[];
    setN: React.Dispatch<React.SetStateAction<number[]>>;
    size: GenerationFormData['size'];
    setSize: React.Dispatch<React.SetStateAction<GenerationFormData['size']>>;
    customWidth: number;
    setCustomWidth: React.Dispatch<React.SetStateAction<number>>;
    customHeight: number;
    setCustomHeight: React.Dispatch<React.SetStateAction<number>>;
    quality: GenerationFormData['quality'];
    setQuality: React.Dispatch<React.SetStateAction<GenerationFormData['quality']>>;
    outputFormat: GenerationFormData['output_format'];
    setOutputFormat: React.Dispatch<React.SetStateAction<GenerationFormData['output_format']>>;
    compression: number[];
    setCompression: React.Dispatch<React.SetStateAction<number[]>>;
    background: GenerationFormData['background'];
    setBackground: React.Dispatch<React.SetStateAction<GenerationFormData['background']>>;
    moderation: GenerationFormData['moderation'];
    setModeration: React.Dispatch<React.SetStateAction<GenerationFormData['moderation']>>;
    enableStreaming: boolean;
    setEnableStreaming: React.Dispatch<React.SetStateAction<boolean>>;
    partialImages: 1 | 2 | 3;
    setPartialImages: React.Dispatch<React.SetStateAction<1 | 2 | 3>>;
};

export function GenerationForm({
    onSubmit,
    isLoading,
    currentMode,
    onModeChange,
    isPasswordRequiredByBackend,
    clientPasswordHash,
    onOpenPasswordDialog,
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
}: GenerationFormProps) {
    const showCompression = outputFormat === 'jpeg' || outputFormat === 'webp';
    const customSizeValidation =
        size === 'custom' ? validateCustomSize(customWidth, customHeight) : { valid: true as const };
    const customSizeInvalid = !customSizeValidation.valid;

    // Disable streaming when n > 1 (OpenAI limitation)
    React.useEffect(() => {
        if (n[0] > 1 && enableStreaming) {
            setEnableStreaming(false);
        }
    }, [n, enableStreaming, setEnableStreaming]);

    const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (customSizeInvalid) {
            return;
        }
        const formData: GenerationFormData = {
            prompt,
            n: n[0],
            size,
            customWidth,
            customHeight,
            quality,
            output_format: outputFormat,
            background,
            moderation,
            model
        };
        if (showCompression) {
            formData.output_compression = compression[0];
        }
        onSubmit(formData);
    };

    return (
        <Card className='studio-panel flex h-full min-h-0 w-full flex-col gap-0 overflow-hidden rounded-2xl py-0'>
            <CardHeader className='shrink-0 grid-rows-1 gap-0 px-4 pt-4 pb-3'>
                <CardTitle className='sr-only'>文生图创作</CardTitle>
                <ModeToggle currentMode={currentMode} onModeChange={onModeChange} />
            </CardHeader>
            <form onSubmit={handleSubmit} className='flex min-h-0 flex-1 flex-col'>
                <CardContent className='flex min-h-0 flex-1 flex-col gap-3 px-4 pb-3 lg:overflow-y-auto'>
                    <ComposerPrompt id='prompt' mode='generate' value={prompt} onChange={setPrompt} disabled={isLoading} />
                    <ComposerModel id='model-select' value={model} onChange={setModel} disabled={isLoading} />
                    <ImageOptions
                        idPrefix='gen'
                        model={model}
                        disabled={isLoading}
                        size={size}
                        setSize={setSize}
                        customWidth={customWidth}
                        setCustomWidth={setCustomWidth}
                        customHeight={customHeight}
                        setCustomHeight={setCustomHeight}
                        sizeValidation={customSizeValidation}
                        quality={quality}
                        setQuality={setQuality}
                        background={background}
                        setBackground={setBackground}
                        outputFormat={outputFormat}
                        setOutputFormat={setOutputFormat}
                        compression={compression}
                        setCompression={setCompression}
                        moderation={moderation}
                        setModeration={setModeration}
                        advancedContent={
                            <ComposerRequestOptions idPrefix='gen' n={n} setN={setN}
                                enableStreaming={enableStreaming} setEnableStreaming={setEnableStreaming}
                                partialImages={partialImages} setPartialImages={setPartialImages}
                                disabled={isLoading} passwordRequired={isPasswordRequiredByBackend}
                                hasPassword={!!clientPasswordHash} onOpenPassword={onOpenPasswordDialog} />
                        }
                    />
                </CardContent>
                <ComposerFooter outputFormat={outputFormat} background={background} count={n[0]}
                    mode='generate' isLoading={isLoading} disabled={isLoading || !prompt.trim() || customSizeInvalid} />
            </form>
        </Card>
    );
}
