'use client';

import {
    ComposerFooter,
    ComposerModel,
    ComposerPrompt,
    ComposerRequestOptions,
    type ComposerStatusProps
} from '@/components/composer-controls';
import { ImageOptions } from '@/components/image-options';
import { CardContent } from '@/components/ui/card';
import {
    type GptImageModel,
    type ImageBackground,
    type ImageModeration,
    type ImageOutputFormat,
    type ImageQuality
} from '@/lib/models';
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

type GenerationFormProps = ComposerStatusProps & {
    onSubmit: (data: GenerationFormData) => void;
    isLoading: boolean;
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
    busyLabel,
    onCancel,
    isCancelling,
    configurationStatus,
    onOpenSettings,
    onSubmit,
    isLoading,
    draftStatus,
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
        <form onSubmit={handleSubmit} className='studio-form' aria-label='文生图创作'>
            <CardContent className='studio-form-scroll'>
                <ComposerPrompt
                    draftStatus={draftStatus}
                    id='prompt'
                    mode='generate'
                    value={prompt}
                    onChange={setPrompt}
                    disabled={isLoading}
                />
                <ComposerModel id='model-select' value={model} onChange={setModel} disabled={isLoading} />
                <ImageOptions
                    idPrefix='gen'
                    n={n}
                    setN={setN}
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
                        <ComposerRequestOptions
                            idPrefix='gen'
                            n={n}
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
            <ComposerFooter
                busyLabel={busyLabel}
                onCancel={onCancel}
                isCancelling={isCancelling}
                configurationStatus={configurationStatus}
                onOpenSettings={onOpenSettings}
                outputFormat={outputFormat}
                background={background}
                count={n[0]}
                mode='generate'
                isLoading={isLoading}
                disabledReason={!prompt.trim() ? '请填写画面描述' : customSizeInvalid ? '请修正自定义尺寸' : undefined}
            />
        </form>
    );
}
