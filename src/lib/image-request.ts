import type { FileIdentity } from './history-types';
import type { GptImageModel, ImageBackground, ImageModeration, ImageOutputFormat, ImageQuality } from './models';
import { getPresetDimensions, type SizePreset } from './size-utils.ts';

export type ImageFormInput = {
    model: GptImageModel;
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
    imageFiles?: File[];
    maskFile?: File | null;
};

export function createImageRequest(
    input: ImageFormInput,
    mode: 'generate' | 'edit',
    stream: boolean,
    partialImages: number
) {
    // One immutable request snapshot drives the network request and its history.
    const { customWidth, customHeight, imageFiles, maskFile, ...parameters } = input;
    return {
        ...parameters,
        mode,
        size: input.size === 'custom' ? `${customWidth}x${customHeight}` : (getPresetDimensions(input.size) ?? 'auto'),
        stream: stream && input.n === 1,
        partial_images: partialImages,
        imageFiles: mode === 'edit' ? [...(imageFiles ?? [])] : [],
        maskFile: mode === 'edit' ? (maskFile ?? null) : null
    };
}
export type ImageRequestSnapshot = ReturnType<typeof createImageRequest>;

export function toImageFormData(request: ImageRequestSnapshot): FormData {
    const data = new FormData();
    const { imageFiles, maskFile, ...parameters } = request;
    for (const [key, value] of Object.entries(parameters)) {
        if (value === undefined || (key === 'partial_images' && !request.stream)) continue;
        if (key === 'output_compression' && request.output_format === 'png') continue;
        data.append(key, String(value));
    }
    imageFiles.forEach((file, index) => data.append(`image_${index}`, file, file.name));
    if (maskFile) data.append('mask', maskFile, maskFile.name);
    return data;
}

export function fileIdentity(file: File): FileIdentity {
    return { name: file.name, size: file.size, type: file.type, lastModified: file.lastModified };
}
