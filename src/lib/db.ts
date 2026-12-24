import type { ComposerDraft } from './composer-draft';
import type { HistoryMetadata } from './history-types';
import Dexie, { type EntityTable } from 'dexie';

export interface ImageRecord {
    filename: string;
    blob: Blob;
}

export class ImageDB extends Dexie {
    images!: EntityTable<ImageRecord, 'filename'>;
    history!: EntityTable<HistoryMetadata, 'id'>;
    metadata!: EntityTable<{ key: string; value: boolean }, 'key'>;
    drafts!: EntityTable<ComposerDraft, 'key'>;
    thumbnails!: EntityTable<{ filename: string; blob: Blob }, 'filename'>;

    constructor() {
        super('ImageDB');

        this.version(1).stores({
            images: '&filename'
        });
        this.version(2).stores({ images: '&filename', history: '&id,timestamp', metadata: '&key' });
        this.version(3).stores({
            images: '&filename',
            history: '&id,timestamp,favorite',
            metadata: '&key',
            drafts: '&key,mode,updatedAt',
            thumbnails: '&filename'
        });
        // Include the primary key so that a page boundary can split equal timestamps.
        this.version(4).stores({
            history: '&id,timestamp,favorite,[timestamp+id],[favorite+timestamp+id]',
            drafts: '&key,mode,updatedAt,[mode+updatedAt]'
        });

        this.images = this.table('images');
        this.history = this.table('history');
        this.metadata = this.table('metadata');
        this.drafts = this.table('drafts');
        this.thumbnails = this.table('thumbnails');
    }
}

export const db = new ImageDB();
