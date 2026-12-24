import type { CostDetails } from './cost-utils';
import type { ImageBackground, ImageModeration, ImageOutputFormat, ImageQuality } from './models';

export type ImageStorageMode = 'fs' | 'indexeddb';
export type FileIdentity = { name: string; size: number; type: string; lastModified: number };
export type ImageStorageWarning = { code: 'filesystem_save_failed'; message: string };
export type HistoryImage = {
    filename: string;
    persisted?: boolean;
    storageMode?: ImageStorageMode;
    warning?: ImageStorageWarning;
};
export type HistoryMetadata = {
    id: string;
    favorite?: 0 | 1;
    timestamp: number;
    images: HistoryImage[];
    storageModeUsed: ImageStorageMode;
    durationMs: number;
    quality: ImageQuality;
    background: ImageBackground;
    moderation: ImageModeration;
    prompt: string;
    mode: 'generate' | 'edit';
    costDetails: CostDetails | null;
    output_format?: ImageOutputFormat;
    model?: string;
    parameters?: {
        size: string;
        n: number;
        output_compression?: number;
        stream: boolean;
        partial_images?: number;
        references: FileIdentity[];
        mask?: FileIdentity;
    };
};

export type ApiImage = {
    filename: string;
    output_format: string;
    storageMode: ImageStorageMode;
    path?: string;
    b64_json?: string;
    warning?: ImageStorageWarning;
};
export type DisplayImage = { filename: string; path: string; storageMode: ImageStorageMode };
/** A persisted browser original only needs an object URL while it is selected. */
export type ResultImage = DisplayImage | { filename: string; storageMode: 'indexeddb'; path?: undefined };

export function historyImageStorage(image: HistoryImage, entry: HistoryMetadata): ImageStorageMode {
    return image.storageMode ?? entry.storageModeUsed;
}
