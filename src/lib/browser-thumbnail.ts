import { db } from './db';
import { IMAGE_THUMBNAIL_SIZE } from './upload-limits';

const pending = new Map<string, Promise<Blob | undefined>>();
let decoding: Promise<unknown> = Promise.resolve();

/** Decode one source at a time; persisted thumbnails never hold the original Blob in the view. */
export async function browserThumbnail(filename: string, temporaryUrl?: string): Promise<Blob | undefined> {
    // Each live query must observe its own keys, even if another view shares the decode.
    if (!temporaryUrl) {
        const exists = await db.images.where('filename').equals(filename).count();
        if (!exists) return undefined;
        const cached = await db.thumbnails.get(filename);
        if (cached) return cached.blob;
    }
    const key = `${filename}:${temporaryUrl ?? ''}`;
    const existing = pending.get(key);
    if (existing) return existing;
    const task = decoding
        .catch(() => undefined)
        .then(async () => {
            const original = temporaryUrl
                ? await (await fetch(temporaryUrl)).blob()
                : (await db.images.get(filename))?.blob;
            if (!original) return undefined;
            const bitmap = await createImageBitmap(original);
            const canvas = document.createElement('canvas');
            try {
                const scale = Math.min(1, IMAGE_THUMBNAIL_SIZE / Math.max(bitmap.width, bitmap.height));
                canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                const context = canvas.getContext('2d');
                if (!context) return undefined;
                context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            } finally {
                bitmap.close();
            }
            const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.8));
            if (blob && !temporaryUrl) {
                await db
                    .transaction('rw', db.images, db.thumbnails, async () => {
                        // A deletion that won the race must not leave an orphan thumbnail.
                        if (await db.images.where('filename').equals(filename).count())
                            await db.thumbnails.put({ filename, blob });
                    })
                    .catch(() => undefined);
            }
            return blob ?? undefined;
        });
    pending.set(key, task);
    decoding = task;
    void task.finally(() => pending.delete(key)).catch(() => undefined);
    return task;
}
