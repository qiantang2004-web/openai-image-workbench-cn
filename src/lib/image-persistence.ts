import type { ApiImage, ResultImage, HistoryImage } from './history-types';
import { decodeBase64, isImageBase64 } from './image-base64.ts';

export async function prepareImages(
    images: ApiImage[],
    addBlob: (filename: string, blob: Blob) => Promise<unknown>,
    urls: Map<string, string>,
    reserved?: ReadonlyMap<string, unknown>
) {
    const display: ResultImage[] = [];
    const history: HistoryImage[] = [];
    const failed: string[] = [];
    const seen = new Set<string>();
    for (const image of images) {
        if (!image?.filename || seen.has(image.filename)) continue;
        if (image.storageMode === 'fs') {
            if (!image.path) continue;
            seen.add(image.filename);
            display.push({ filename: image.filename, path: image.path, storageMode: 'fs' });
            history.push({ filename: image.filename, storageMode: 'fs', persisted: true });
            continue;
        }
        if (image.storageMode !== 'indexeddb' || !isImageBase64(image.b64_json)) continue;
        seen.add(image.filename);
        const bytes = decodeBase64(image.b64_json);
        const blob = new Blob([bytes], { type: `image/${image.output_format}` });
        const freshName = () => `${crypto.randomUUID()}.${image.output_format}`;
        let filename = reserved?.has(image.filename) ? freshName() : image.filename;
        let persisted = false;
        // Insert only. On a key collision, give the new result its own name without touching the old original.
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                await addBlob(filename, blob);
                persisted = true;
                break;
            } catch (error) {
                if (!(error instanceof Error) || error.name !== 'ConstraintError') break;
                filename = freshName();
            }
        }
        if (!persisted) {
            failed.push(filename);
            // A failed write has no other copy. Keep it downloadable across view changes.
            urls.set(filename, URL.createObjectURL(blob));
        }
        display.push({ filename, path: urls.get(filename), storageMode: 'indexeddb' });
        history.push({
            filename,
            storageMode: 'indexeddb',
            persisted,
            ...(image.warning ? { warning: image.warning } : {})
        });
    }
    if (!display.length) throw new Error('未收到可用原图，请核对用量后再决定是否重试。');
    return { display, history, failed };
}
