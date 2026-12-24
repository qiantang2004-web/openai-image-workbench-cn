import { db, type ImageDB } from './db.ts';
import { overlayEntries, visitHistory, type PendingHistoryChange } from './history-query.ts';
import { historyImageStorage, type HistoryMetadata, type ImageStorageMode } from './history-types.ts';
import Dexie from 'dexie';

function pick<const T extends string>(value: unknown, values: readonly T[], fallback: T): T {
    return values.includes(value as T) ? (value as T) : fallback;
}

export function normalizeLegacyHistory(raw: unknown): HistoryMetadata[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((value): HistoryMetadata[] => {
        if (!value || typeof value !== 'object') return [];
        const item = value as Record<string, unknown>;
        if (
            typeof item.timestamp !== 'number' ||
            !Number.isSafeInteger(item.timestamp) ||
            item.timestamp < 0 ||
            item.timestamp > 8_640_000_000_000_000 ||
            !Array.isArray(item.images)
        )
            return [];
        const images = item.images.flatMap((image: unknown) => {
            if (
                !image ||
                typeof image !== 'object' ||
                !('filename' in image) ||
                typeof image.filename !== 'string' ||
                !/^[a-zA-Z0-9_-]+\.(png|jpeg|jpg|webp)$/.test(image.filename)
            )
                return [];
            return [{ filename: image.filename }];
        });
        if (!images.length) return [];
        let costDetails: HistoryMetadata['costDetails'] = null;
        if (item.costDetails && typeof item.costDetails === 'object') {
            const cost = item.costDetails as Record<string, unknown>;
            const tokens = [cost.text_input_tokens, cost.image_input_tokens, cost.image_output_tokens];
            if (
                typeof cost.estimated_cost_usd === 'number' &&
                Number.isFinite(cost.estimated_cost_usd) &&
                cost.estimated_cost_usd >= 0 &&
                tokens.every((token) => typeof token === 'number' && Number.isSafeInteger(token) && token >= 0)
            ) {
                costDetails = {
                    estimated_cost_usd: cost.estimated_cost_usd,
                    text_input_tokens: cost.text_input_tokens as number,
                    image_input_tokens: cost.image_input_tokens as number,
                    image_output_tokens: cost.image_output_tokens as number
                };
            }
        }
        return [
            {
                id:
                    typeof item.id === 'string' && item.id
                        ? item.id
                        : `legacy-${item.timestamp}-${images.map((image) => image.filename).join(',')}`,
                timestamp: item.timestamp,
                images,
                storageModeUsed: item.storageModeUsed === 'indexeddb' ? 'indexeddb' : 'fs',
                prompt: typeof item.prompt === 'string' ? item.prompt : '',
                mode: item.mode === 'edit' ? 'edit' : 'generate',
                durationMs:
                    typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
                        ? item.durationMs
                        : 0,
                quality: pick(item.quality, ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], 'auto'),
                background: pick(item.background, ['auto', 'opaque', 'transparent'], 'auto'),
                moderation: pick(item.moderation, ['auto', 'low'], 'auto'),
                output_format: pick(item.output_format, ['png', 'jpeg', 'webp'], 'png'),
                model: typeof item.model === 'string' ? item.model : undefined,
                costDetails
            }
        ];
    });
}

export type MigrationResult = {
    status: 'complete' | 'partial' | 'needs-recovery';
    imported: number;
    rejected: number;
};

function fullyRecognized(source: Record<string, unknown>, row: HistoryMetadata) {
    if (!Array.isArray(source.images) || source.images.length !== row.images.length) return false;
    // Do not silently discard richer or malformed fields when deleting the source snapshot.
    if (source.parameters !== undefined) return false;
    if (source.costDetails != null && row.costDetails === null) return false;
    for (const key of [
        'prompt',
        'mode',
        'durationMs',
        'quality',
        'background',
        'moderation',
        'output_format',
        'model',
        'storageModeUsed'
    ] as const) {
        if (source[key] !== undefined && source[key] !== row[key]) return false;
    }
    return source.images.every(
        (image) =>
            image &&
            typeof image === 'object' &&
            !('storageMode' in image) &&
            !('warning' in image) &&
            !('persisted' in image)
    );
}

export async function migrateLegacyHistory(
    raw: unknown,
    store: ImageDB = db,
    recover = false
): Promise<MigrationResult> {
    const sources = Array.isArray(raw) ? raw : [raw];
    // Hash before opening the IndexedDB transaction: WebCrypto yields outside IDB's lifetime.
    const prepared = await Promise.all(
        sources.map(async (source) => {
            const [row] = normalizeLegacyHistory([source]);
            if (!row || !fullyRecognized(source, row)) return null;
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(source)));
            const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
                ''
            );
            return { row, key: `legacy-entry-${fingerprint}` };
        })
    );
    return store.transaction('rw', store.history, store.metadata, async () => {
        if (
            sources.length &&
            !recover &&
            (await store.metadata.get('legacy-history-migrated')) &&
            !(await store.metadata.get('legacy-history-v2'))
        ) {
            return { status: 'needs-recovery', imported: 0, rejected: 0 };
        }
        let imported = 0;
        let rejected = 0;
        for (const entry of prepared) {
            if (!entry) {
                rejected++;
                continue;
            }
            if (await store.metadata.get(entry.key)) continue;
            const existing = await store.history.get(entry.row.id);
            if (!existing) await store.history.put(entry.row);
            else if (
                !recover &&
                Object.keys(entry.row).some(
                    (key) =>
                        JSON.stringify(existing[key as keyof HistoryMetadata]) !==
                        JSON.stringify(entry.row[key as keyof HistoryMetadata])
                )
            ) {
                rejected++;
                continue;
            } else if (recover) {
                const images = new Map(existing.images.map((image) => [image.filename, image]));
                entry.row.images.forEach((image) => {
                    if (!images.has(image.filename))
                        images.set(image.filename, { ...image, storageMode: historyImageStorage(image, entry.row) });
                });
                await store.history.put({
                    ...entry.row,
                    ...existing,
                    images: [...images.values()],
                    costDetails: existing.costDetails ?? entry.row.costDetails
                });
            }
            await store.metadata.put({ key: entry.key, value: true });
            imported++;
        }
        await store.metadata.put({ key: 'legacy-history-v2', value: true });
        return { status: rejected ? 'partial' : 'complete', imported, rejected };
    });
}

export async function removeHistoryImages(
    id: string,
    deletedNames: string[],
    store: ImageDB = db,
    mode?: ImageStorageMode
) {
    await store.transaction('rw', store.history, async () => {
        const current = await store.history.get(id);
        if (!current) return;
        const deleted = new Set(deletedNames);
        const images = current.images.filter(
            (image) => !deleted.has(image.filename) || (mode && historyImageStorage(image, current) !== mode)
        );
        if (images.length === current.images.length) return;
        if (images.length) await store.history.put({ ...current, images });
        else await store.history.delete(id);
    });
}

function filesIn(entry: HistoryMetadata, mode: ImageStorageMode) {
    return entry.images.filter((image) => historyImageStorage(image, entry) === mode).map((image) => image.filename);
}

// A retry may follow a deletion or a backup import in a different tab.
export async function retryHistoryImage(id: string, filename: string, blob: Blob, store: ImageDB = db) {
    return store.transaction('rw', store.images, store.history, store.thumbnails, async () => {
        const row = await store.history.get(id);
        if (!row || !filesIn(row, 'indexeddb').includes(filename)) return 'missing' as const;
        const existing = await store.images.get(filename);
        if (existing) {
            if (existing.blob.size !== blob.size || existing.blob.type !== blob.type) return 'conflict' as const;
            const [left, right] = await Dexie.waitFor(Promise.all([existing.blob.arrayBuffer(), blob.arrayBuffer()]));
            const bytes = new Uint8Array(right);
            if (!new Uint8Array(left).every((value, index) => value === bytes[index])) return 'conflict' as const;
        } else {
            await store.thumbnails.delete(filename);
            await store.images.add({ filename, blob });
        }
        await store.history.put({
            ...row,
            images: row.images.map((image) =>
                image.filename === filename && historyImageStorage(image, row) === 'indexeddb'
                    ? { ...image, persisted: true }
                    : image
            )
        });
        return 'saved' as const;
    });
}

// Backups can legitimately reference the same original from multiple works.
async function unsharedFiles(
    store: ImageDB,
    filenames: string[],
    mode: ImageStorageMode,
    excludeId?: string,
    pending: PendingHistoryChange[] = []
) {
    const candidates = new Set(filenames);
    if (!candidates.size) return [];
    const protect = (other: HistoryMetadata) => {
        if (other.id === excludeId) return;
        for (const image of other.images)
            if (historyImageStorage(image, other) === mode) candidates.delete(image.filename);
    };
    for (const change of pending) if (change.kind === 'put') protect(change.entry);
    await visitHistory(store, protect);
    return [...candidates];
}

async function deleteBrowserFiles(store: ImageDB, filenames: string[]) {
    if (!filenames.length) return;
    await store.images.bulkDelete(filenames);
    await store.thumbnails.bulkDelete(filenames);
}

export async function deleteBrowserHistoryImages(
    entry: HistoryMetadata,
    store: ImageDB = db,
    pending: PendingHistoryChange[] = []
) {
    return store.transaction('rw', store.images, store.history, store.thumbnails, async () => {
        const current = (await store.history.get(entry.id)) ?? entry;
        const deleted = filesIn(current, 'indexeddb');
        if (!deleted.length) return deleted;
        await removeHistoryImages(entry.id, deleted, store, 'indexeddb');
        await deleteBrowserFiles(store, await unsharedFiles(store, deleted, 'indexeddb', entry.id, pending));
        return deleted;
    });
}

export async function prepareHistoryDeletion(
    entry: HistoryMetadata,
    pending: PendingHistoryChange[],
    store: ImageDB = db
) {
    return store.transaction('rw', store.images, store.history, store.thumbnails, async () => {
        const row = await store.history.get(entry.id);
        const change = pending.find((candidate) => candidate.entry.id === entry.id);
        const current = change ? overlayEntries([change], new Map(row ? [[row.id, row]] : []))[0] : row;
        if (
            !current ||
            current.images.length !== entry.images.length ||
            current.images.some(
                (image, i) =>
                    image.filename !== entry.images[i].filename ||
                    historyImageStorage(image, current) !== historyImageStorage(entry.images[i], entry)
            )
        )
            throw new Error('这条记录已在其他页面更改，请重新查看后再删除。');

        const browserFiles = await deleteBrowserHistoryImages(current, store, pending);
        const disk = filesIn(current, 'fs');
        const diskFiles = await unsharedFiles(store, disk, 'fs', entry.id, pending);
        const shared = disk.filter((filename) => !diskFiles.includes(filename));
        if (shared.length) await removeHistoryImages(entry.id, shared, store, 'fs');
        return { detached: [...browserFiles, ...shared], browserFiles, diskFiles };
    });
}

export async function clearHistoryRecords(entries: HistoryMetadata[], store: ImageDB = db) {
    return store.transaction('rw', store.images, store.history, store.thumbnails, async () => {
        const ids = entries.map((entry) => entry.id);
        const rows = await store.history.bulkGet(ids);
        const current = entries.map((entry, index) => rows[index] ?? entry);
        await store.history.bulkDelete(ids);
        const browserFiles = await unsharedFiles(
            store,
            current.flatMap((entry) => filesIn(entry, 'indexeddb')),
            'indexeddb'
        );
        await deleteBrowserFiles(store, browserFiles);
        return { removedFiles: current.flatMap((entry) => entry.images.map((image) => image.filename)), browserFiles };
    });
}

export function successfulDeletes(requested: string[], results: unknown): string[] {
    if (!Array.isArray(results)) return [];
    const requestedSet = new Set(requested);
    return results.flatMap((result) =>
        result && result.success === true && typeof result.filename === 'string' && requestedSet.delete(result.filename)
            ? [result.filename]
            : []
    );
}
