import { db, type ImageDB } from './db.ts';
import { historyImageStorage, type HistoryMetadata } from './history-types.ts';

export type PendingHistoryChange =
    { kind: 'put'; entry: HistoryMetadata } | { kind: 'delete'; entry: HistoryMetadata; filenames: string[] };
export type HistorySummary = { count: number; images: number; cost: number; unknown: number };
export const EMPTY_HISTORY_SUMMARY: HistorySummary = { count: 0, images: 0, cost: 0, unknown: 0 };
export const HISTORY_PAGE_SIZE = 20;
const HISTORY_BATCH_SIZE = 256;

function orderedHistory(store: ImageDB, favoritesOnly: boolean, before?: HistoryMetadata) {
    if (favoritesOnly)
        return store.history
            .where('[favorite+timestamp+id]')
            .between([1], before ? [1, before.timestamp, before.id] : [2])
            .reverse();
    return before
        ? store.history.where('[timestamp+id]').below([before.timestamp, before.id]).reverse()
        : store.history.orderBy('timestamp').reverse();
}

// Use bounded getAll reads inside the caller's transaction instead of one cursor event per row.
export async function visitHistory(
    store: ImageDB,
    visit: (entry: HistoryMetadata) => void,
    order: 'id' | 'recent' | 'favorites' = 'id'
) {
    let cursor: HistoryMetadata | undefined;
    while (true) {
        const query =
            order !== 'id'
                ? orderedHistory(store, order === 'favorites', cursor)
                : cursor
                  ? store.history.where('id').above(cursor.id)
                  : store.history.toCollection();
        const batch: HistoryMetadata[] = await query.limit(HISTORY_BATCH_SIZE).toArray();
        batch.forEach(visit);
        if (batch.length < HISTORY_BATCH_SIZE) return;
        cursor = batch[batch.length - 1];
    }
}
export type HistoryFilter = { query: string; favoritesOnly: boolean; page: number; pageSize?: number };
const descending = (a: HistoryMetadata, b: HistoryMetadata) =>
    b.timestamp - a.timestamp || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
export function overlayEntries(changes: PendingHistoryChange[], current = new Map<string, HistoryMetadata>()) {
    return changes.flatMap((change) => {
        if (change.kind === 'put') return change.entry.images.length ? [change.entry] : [];
        const existing = current.get(change.entry.id);
        if (!existing) return [];
        const images = existing.images.filter((image) => {
            if (!change.filenames.includes(image.filename)) return true;
            const original = change.entry.images.find((item) => item.filename === image.filename);
            return original && historyImageStorage(original, change.entry) !== historyImageStorage(image, existing);
        });
        return images.length ? [{ ...existing, images }] : [];
    });
}
async function currentOverlay(changes: PendingHistoryChange[], store: ImageDB) {
    const ids = changes.filter((change) => change.kind === 'delete').map((change) => change.entry.id);
    if (!ids.length) return overlayEntries(changes);
    const rows = await store.history.bulkGet(ids);
    return overlayEntries(changes, new Map(rows.flatMap((row) => (row ? [[row.id, row] as const] : []))));
}

export async function readRecentHistory(changes: PendingHistoryChange[] = [], store: ImageDB = db) {
    const limit = 8;
    const recent = store.history.orderBy('timestamp').reverse();
    if (!changes.length) return recent.limit(limit).toArray();
    return store.transaction('r', store.history, async () => {
        const excluded = new Set(changes.map((change) => change.entry.id));
        // At most one persisted row per pending change can disappear from the prefix.
        const rows = await recent.limit(limit + excluded.size).toArray();
        const overlay = await currentOverlay(changes, store);
        return [...rows.filter((row) => !excluded.has(row.id)), ...overlay].sort(descending).slice(0, limit);
    });
}

export async function readHistoryPage(
    filter: HistoryFilter,
    changes: PendingHistoryChange[] = [],
    store: ImageDB = db
) {
    const term = filter.query.trim().toLocaleLowerCase();
    const size = filter.pageSize ?? HISTORY_PAGE_SIZE;
    const requestedPage = Math.max(0, filter.page);
    const clampPage = (count: number) => Math.min(requestedPage, Math.max(0, Math.ceil(count / size) - 1));
    const matches = (entry: HistoryMetadata) =>
        (!filter.favoritesOnly || entry.favorite === 1) &&
        (!term || `${entry.prompt}\n${entry.model ?? ''}`.toLocaleLowerCase().includes(term));
    return store.transaction('r', store.history, async () => {
        if (!term && !changes.length) {
            const ordered = orderedHistory(store, filter.favoritesOnly);
            const count = await ordered.count();
            const page = clampPage(count);
            const items = await ordered
                .offset(page * size)
                .limit(size)
                .toArray();
            return { items, count, page };
        }
        const excluded = new Set(changes.map((change) => change.entry.id));
        const overlay = (await currentOverlay(changes, store)).filter(matches).sort(descending);
        let next = 0;
        let count = 0;
        const items: HistoryMetadata[] = [];
        // Keep the last page reached until we reach the requested page. This also
        // clamps a stale page after a deletion without a second full-text scan.
        const add = (entry: HistoryMetadata) => {
            if (count < (requestedPage + 1) * size) {
                if (count % size === 0) items.length = 0;
                items.push(entry);
            }
            count++;
        };
        await visitHistory(
            store,
            (entry) => {
                if (excluded.has(entry.id) || !matches(entry)) return;
                while (next < overlay.length && descending(overlay[next], entry) < 0) add(overlay[next++]);
                add(entry);
            },
            filter.favoritesOnly ? 'favorites' : 'recent'
        );
        while (next < overlay.length) add(overlay[next++]);
        return { items, count, page: clampPage(count) };
    });
}
export async function readHistorySummary(
    changes: PendingHistoryChange[] = [],
    store: ImageDB = db
): Promise<HistorySummary> {
    const summary = { ...EMPTY_HISTORY_SUMMARY };
    const excluded = new Set(changes.map((change) => change.entry.id));
    const add = (entry: HistoryMetadata) => {
        summary.count++;
        summary.images += entry.images.length;
        summary.cost += entry.costDetails?.estimated_cost_usd ?? 0;
        summary.unknown += entry.costDetails ? 0 : 1;
    };
    await store.transaction('r', store.history, async () => {
        await visitHistory(store, (entry) => {
            if (!excluded.has(entry.id)) add(entry);
        });
        (await currentOverlay(changes, store)).forEach(add);
    });
    return summary;
}
