import {
    historyComposerValues,
    normalizeComposerValues,
    DEFAULT_COMPOSER_VALUES,
    restoreDraftFile,
    storeDraftFile
} from '../src/lib/composer-draft.ts';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';

const { ImageDB } = await import('../src/lib/db.ts');
const { readHistoryPage, readHistorySummary, readRecentHistory } = await import('../src/lib/history-query.ts');
const { deleteBrowserHistoryImages } = await import('../src/lib/history-store.ts');
const { default: Dexie } = await import('dexie');

const entry = (index) => ({
    id: `id-${index}`,
    timestamp: index,
    prompt: `作品 ${index}`,
    images: [{ filename: `img-${index}.png`, storageMode: 'indexeddb' }],
    storageModeUsed: 'indexeddb',
    mode: 'generate',
    durationMs: 1,
    quality: 'auto',
    background: 'auto',
    moderation: 'auto',
    costDetails: null,
    favorite: index % 2
});
async function database(t) {
    const store = new ImageDB();
    await store.delete();
    await store.open();
    t.after(() => store.delete());
    return store;
}
test('the current schema preserves v2 originals, history and migration markers', async (t) => {
    const old = new Dexie('ImageDB');
    await old.delete();
    old.version(2).stores({ images: '&filename', history: '&id,timestamp', metadata: '&key' });
    await old.open();
    await old.table('images').put({ filename: 'kept.png', blob: new Blob(['original bytes']) });
    await old.table('history').put(entry(1));
    await old.table('metadata').put({ key: 'migrated', value: true });
    old.close();
    const store = new ImageDB();
    t.after(() => store.delete());
    await store.open();
    assert.equal(await (await store.images.get('kept.png')).blob.text(), 'original bytes');
    assert.deepEqual(await store.history.get('id-1'), entry(1));
    assert.equal((await store.metadata.get('migrated')).value, true);
    assert.equal(await store.drafts.count(), 0);
    assert.equal(await store.thumbnails.count(), 0);
});
test('the v4 index upgrade preserves v3 works, images, thumbnails, drafts and migration state', async (t) => {
    const old = new Dexie('ImageDB');
    await old.delete();
    old.version(3).stores({
        images: '&filename',
        history: '&id,timestamp,favorite',
        metadata: '&key',
        drafts: '&key,mode,updatedAt',
        thumbnails: '&filename'
    });
    await old.open();
    const draft = { key: 'draft:generate', mode: 'generate', updatedAt: 23, values: DEFAULT_COMPOSER_VALUES };
    const saved = entry(5);
    await old.table('images').put({ filename: 'img-5.png', blob: new Blob(['unmodified']) });
    await old.table('thumbnails').put({ filename: 'img-5.png', blob: new Blob(['cache']) });
    await old.table('history').bulkPut([saved, entry(8)]);
    await old.table('drafts').put(draft);
    await old.table('metadata').put({ key: 'legacy-history-v2', value: true });
    old.close();
    const store = new ImageDB();
    t.after(() => store.delete());
    await store.open();
    assert.equal(store.verno, 4);
    assert.deepEqual(await store.drafts.get(draft.key), draft);
    assert.deepEqual(await store.history.get(saved.id), saved);
    assert.equal((await store.metadata.get('legacy-history-v2')).value, true);
    assert.equal(await (await store.images.get('img-5.png')).blob.text(), 'unmodified');
    assert.equal(await (await store.thumbnails.get('img-5.png')).blob.text(), 'cache');
    assert.deepEqual((await readHistoryPage({ query: '', favoritesOnly: true, page: 0 }, [], store)).items, [saved]);
});

test('batched search handles equal times, sparse favorites, pending writes and a page past the end', async (t) => {
    const store = await database(t);
    const rows = Array.from({ length: 620 }, (_, i) => ({
        ...entry(i),
        timestamp: i < 20 ? 0 : 42,
        id: 'work-' + String(i).padStart(4, '0'),
        model: i % 3 === 0 ? 'Needle' : 'other'
    }));
    await store.history.bulkPut(rows);
    const inserted = { ...rows[33], id: 'work-0500a' };
    const changes = [
        { kind: 'delete', entry: rows[3], filenames: ['img-3.png'] },
        { kind: 'put', entry: inserted },
        { kind: 'put', entry: { ...rows[615], favorite: 0 } }
    ];
    for (const favoritesOnly of [false, true]) {
        const expected = [inserted, ...rows.filter((row) => row.id !== rows[3].id)]
            .filter(
                (row) => row.model === 'Needle' && (!favoritesOnly || (row.favorite === 1 && row.id !== rows[615].id))
            )
            .sort((a, b) => b.timestamp - a.timestamp || (a.id > b.id ? -1 : 1));
        for (const requested of [0, 1, 999]) {
            const page = await readHistoryPage(
                { query: ' NEEDLE ', favoritesOnly, page: requested, pageSize: 11 },
                changes,
                store
            );
            const index = Math.min(requested, Math.ceil(expected.length / 11) - 1);
            assert.equal(page.page, index);
            assert.equal(page.count, expected.length);
            assert.deepEqual(
                page.items.map((item) => item.id),
                expected.slice(index * 11, index * 11 + 11).map((row) => row.id)
            );
        }
    }
    assert.equal((await readHistorySummary(changes, store)).count, 620);
});

test('a delayed disk deletion does not hide a browser image restored under the same name', async (t) => {
    const store = await database(t);
    const browser = entry(1);
    const disk = { ...browser, images: [{ filename: 'img-1.png', storageMode: 'fs' }] };
    await store.history.put(browser);
    const changes = [{ kind: 'delete', entry: disk, filenames: ['img-1.png'] }];
    assert.deepEqual((await readHistoryPage({ query: '', favoritesOnly: false, page: 0 }, changes, store)).items, [
        browser
    ]);
    assert.equal((await readHistorySummary(changes, store)).images, 1);
});
test('history pages read only matching records and clamp after deletion while preserving totals', async (t) => {
    const store = await database(t);
    await store.history.bulkPut(Array.from({ length: 55 }, (_, i) => entry(i)));
    const page = await readHistoryPage({ query: '', favoritesOnly: false, page: 1 }, [], store);
    assert.equal(page.count, 55);
    assert.equal(page.items.length, 20);
    assert.equal(page.items[0].timestamp, 34);
    assert.equal(page.items.at(-1).timestamp, 15);
    const favorite = await readHistoryPage({ query: '作品 1', favoritesOnly: true, page: 0 }, [], store);
    assert.deepEqual(
        favorite.items.map((item) => item.timestamp),
        [19, 17, 15, 13, 11, 1]
    );
    assert.deepEqual(await readHistorySummary([], store), { count: 55, images: 55, cost: 0, unknown: 55 });
    await store.history.where('timestamp').above(3).delete();
    const shrunk = await readHistoryPage({ query: '', favoritesOnly: false, page: 2 }, [], store);
    assert.equal(shrunk.page, 0);
    assert.equal(shrunk.items.length, 4);
});
test('failed puts and partial deletes overlay database pages without duplicate or resurrected rows', async (t) => {
    const store = await database(t);
    const older = entry(1);
    older.images.push({ filename: 'keep.png', storageMode: 'fs' });
    await store.history.bulkPut([older, entry(2)]);
    const changes = [
        { kind: 'delete', entry: older, filenames: ['img-1.png'] },
        { kind: 'put', entry: entry(3) }
    ];
    const result = await readHistoryPage({ query: '', favoritesOnly: false, page: 0, pageSize: 2 }, changes, store);
    assert.equal(result.count, 3);
    assert.deepEqual(
        result.items.map((item) => item.id),
        ['id-3', 'id-2']
    );
    const last = await readHistoryPage({ query: '', favoritesOnly: false, page: 1, pageSize: 2 }, changes, store);
    assert.deepEqual(last.items[0].images, [{ filename: 'keep.png', storageMode: 'fs' }]);
    assert.equal((await readHistorySummary(changes, store)).images, 3);
});
test('draft files round trip with identity and two sessions never overwrite each other', async (t) => {
    const store = await database(t);
    const file = new File(['pixels'], 'source.png', { type: 'image/png', lastModified: 123 });
    await store.drafts.bulkPut([
        {
            key: 'tab-a:edit',
            mode: 'edit',
            updatedAt: 1,
            values: DEFAULT_COMPOSER_VALUES,
            references: [storeDraftFile(file)]
        },
        { key: 'tab-b:edit', mode: 'edit', updatedAt: 2, values: { ...DEFAULT_COMPOSER_VALUES, prompt: 'other' } }
    ]);
    const restored = restoreDraftFile((await store.drafts.get('tab-a:edit')).references[0]);
    assert.equal(restored.name, 'source.png');
    assert.equal(restored.lastModified, 123);
    assert.equal(await restored.text(), 'pixels');
    assert.equal((await store.drafts.get('tab-b:edit')).values.prompt, 'other');
});

test('recent history fills eight slots without duplicating a pending write or a deleted work', async (t) => {
    const store = await database(t);
    await store.history.bulkPut(Array.from({ length: 12 }, (_, i) => entry(i)));
    assert.deepEqual(
        (await readRecentHistory([], store)).map((row) => row.timestamp),
        [11, 10, 9, 8, 7, 6, 5, 4]
    );
    const changes = [
        { kind: 'put', entry: entry(12) },
        { kind: 'put', entry: { ...entry(9), timestamp: 2 } },
        { kind: 'delete', entry: entry(11), filenames: ['img-11.png'] },
        { kind: 'delete', entry: entry(10), filenames: ['img-10.png'] }
    ];
    assert.deepEqual(
        (await readRecentHistory(changes, store)).map((row) => row.timestamp),
        [12, 8, 7, 6, 5, 4, 3, 2]
    );
});
test('pending deletions use the latest row and never resurrect another tab deletion', async (t) => {
    const store = await database(t);
    const old = entry(1);
    old.images.push({ filename: 'already-deleted.png', storageMode: 'fs' });
    await store.history.put({ ...old, images: [old.images[0]] });
    const changes = [{ kind: 'delete', entry: old, filenames: ['img-1.png'] }];
    const filter = { query: '', favoritesOnly: false, page: 0 };
    assert.deepEqual((await readHistoryPage(filter, changes, store)).items, []);
    assert.equal((await readHistorySummary(changes, store)).images, 0);
    await store.history.delete(old.id);
    assert.equal((await readHistoryPage(filter, changes, store)).count, 0);
    assert.equal((await readHistorySummary(changes, store)).count, 0);
});
test('reusing old or incompatible parameters applies supported model/format and exact custom dimensions', () => {
    const values = historyComposerValues({
        ...entry(1),
        model: 'retired-model',
        quality: 'max',
        output_format: 'webp',
        parameters: { size: '1600x1024', n: 2, stream: true, partial_images: 3, references: [] }
    });
    assert.equal(values.model, DEFAULT_COMPOSER_VALUES.model);
    assert.equal(values.size, 'custom');
    assert.equal(values.customWidth, 1600);
    assert.equal(values.customHeight, 1024);
    assert.equal(values.enableStreaming, false);
    const compatible = normalizeComposerValues({
        ...DEFAULT_COMPOSER_VALUES,
        model: 'gpt-image-2',
        quality: 'max',
        outputFormat: 'jpeg',
        background: 'transparent'
    });
    assert.equal(compatible.quality, 'high');
    assert.equal(compatible.background, 'auto');
});
test('browser deletion removes its derived thumbnail in the same transaction', async (t) => {
    const store = await database(t);
    const row = entry(1);
    await store.history.put(row);
    await store.images.put({ filename: 'img-1.png', blob: new Blob(['original']) });
    await store.thumbnails.put({ filename: 'img-1.png', blob: new Blob(['thumb']) });
    await deleteBrowserHistoryImages(row, store);
    assert.equal(await store.images.count(), 0);
    assert.equal(await store.thumbnails.count(), 0);
    assert.equal(await store.history.count(), 0);
});
