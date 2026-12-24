import type { HistoryMetadata } from './history-types';
import {
    DEFAULT_GPT_IMAGE_MODEL,
    isGptImageModel,
    supportsExtendedQuality,
    type GptImageModel,
    type ImageBackground,
    type ImageModeration,
    type ImageOutputFormat,
    type ImageQuality
} from './models.ts';
import type { SizePreset } from './size-utils';

export type ComposerValues = {
    model: GptImageModel;
    prompt: string;
    n: number;
    size: SizePreset;
    customWidth: number;
    customHeight: number;
    quality: ImageQuality;
    outputFormat: ImageOutputFormat;
    compression: number;
    background: ImageBackground;
    moderation: ImageModeration;
    enableStreaming: boolean;
    partialImages: 1 | 2 | 3;
};
export type DraftFile = { blob: Blob; name: string; lastModified: number };
export type DraftContent = {
    values: ComposerValues;
    references?: DraftFile[];
    baseMask?: DraftFile | null;
    mask?: DraftFile | null;
    maskSaved?: boolean;
    points?: { x: number; y: number; size: number }[];
    brushSize?: number;
};
export type ComposerDraft = DraftContent & { key: string; mode: 'generate' | 'edit'; updatedAt: number };

export const DEFAULT_COMPOSER_VALUES: ComposerValues = {
    model: DEFAULT_GPT_IMAGE_MODEL,
    prompt: '',
    n: 1,
    size: 'auto',
    customWidth: 1024,
    customHeight: 1024,
    quality: 'auto',
    outputFormat: 'png',
    compression: 100,
    background: 'auto',
    moderation: 'auto',
    enableStreaming: false,
    partialImages: 2
};
const pick = <T extends string>(value: unknown, choices: readonly T[], fallback: T): T =>
    choices.includes(value as T) ? (value as T) : fallback;
const integer = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

export function normalizeComposerValues(input: Partial<ComposerValues>): ComposerValues {
    const model = isGptImageModel(input.model) ? input.model : DEFAULT_GPT_IMAGE_MODEL;
    let quality = pick(input.quality, ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], 'auto');
    if (!supportsExtendedQuality(model) && (quality === 'xhigh' || quality === 'max')) quality = 'high';
    const outputFormat = pick(input.outputFormat, ['png', 'jpeg', 'webp'], 'png');
    const background = pick(input.background, ['auto', 'opaque', 'transparent'], 'auto');
    const n = integer(input.n, 1, 10, 1);
    return {
        model,
        prompt: typeof input.prompt === 'string' ? input.prompt.slice(0, 32000) : '',
        n,
        size: pick(input.size, ['auto', 'custom', 'square', 'landscape', 'portrait'], 'auto'),
        customWidth: integer(input.customWidth, 0, 100000, 1024),
        customHeight: integer(input.customHeight, 0, 100000, 1024),
        quality,
        outputFormat,
        compression: integer(input.compression, 0, 100, 100),
        background: outputFormat === 'jpeg' && background === 'transparent' ? 'auto' : background,
        moderation: pick(input.moderation, ['auto', 'low'], 'auto'),
        enableStreaming: input.enableStreaming === true && n === 1,
        partialImages: integer(input.partialImages, 1, 3, 2) as 1 | 2 | 3
    };
}

export function historyComposerValues(entry: HistoryMetadata): ComposerValues {
    const dimensions = /^(\d+)x(\d+)$/.exec(entry.parameters?.size ?? 'auto');
    const presets: Record<string, SizePreset> = {
        '2048x2048': 'square',
        '3072x2048': 'landscape',
        '2048x3072': 'portrait'
    };
    return normalizeComposerValues({
        model: entry.model as GptImageModel,
        prompt: entry.prompt,
        n: entry.parameters?.n,
        size: dimensions ? (presets[entry.parameters!.size] ?? 'custom') : 'auto',
        customWidth: dimensions ? Number(dimensions[1]) : 1024,
        customHeight: dimensions ? Number(dimensions[2]) : 1024,
        quality: entry.quality,
        outputFormat: entry.output_format,
        compression: entry.parameters?.output_compression,
        background: entry.background,
        moderation: entry.moderation,
        enableStreaming: entry.parameters?.stream,
        partialImages: entry.parameters?.partial_images as 1 | 2 | 3
    });
}
export const storeDraftFile = (file: File): DraftFile => ({
    blob: file,
    name: file.name,
    lastModified: file.lastModified
});
export function restoreDraftFile(file: DraftFile): File {
    if (!(file.blob instanceof Blob) || typeof file.name !== 'string') throw new Error('草稿图片数据无法读取。');
    return new File([file.blob], file.name, { type: file.blob.type, lastModified: file.lastModified });
}
