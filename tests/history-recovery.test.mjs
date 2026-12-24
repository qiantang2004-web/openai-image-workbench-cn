import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';

// Dexie must load after fake IndexedDB has installed the browser globals.
const { ImageDB } = await import('../src/lib/db.ts');
const { historyImageStorage } = await import('../src/lib/history-types.ts');
const {
    clearHistoryRecords,
    deleteBrowserHistoryImages,
    migrateLegacyHistory,
    normalizeLegacyHistory,
    prepareHistoryDeletion,
    removeHistoryImages,
    retryHistoryImage,
    successfulDeletes
} = await import('../src/lib/history-store.ts');

function legacy(id, filenames = [`${id}.png`]) {
    return {
        id,
        timestamp: 100,
        images: filenames.map((filename) => ({ filename })),
        storageModeUsed: 'fs',
        prompt: `prompt ${id}`,
        mode: 'generate',
        costDetails: null
    };
}

function history(id, images, storageModeUsed = 'fs') {
    return { ...normalizeLegacyHistory([legacy(id)])[0], images, storageModeUsed };
}

async function withStore(run) {
    const store = new ImageDB();
    try {
        await store.delete();
        await store.open();
        await run(store);
    } finally {
        await store.delete();
    }
}

async function seedBlobs(store, filenames) {
    await store.images.bulkPut(filenames.map((filename) => ({ filename, blob: new Blob([`pixels:${filename}`]) })));
}

test('partial legacy migration imports valid entries and a repaired retry imports only the rejected source', async () => {
    await withStore(async (store) => {
        const valid = legacy('valid');
        const damaged = { ...legacy('repaired'), quality: 'future-invalid-quality' };
        const raw = [valid, damaged];
        const before = structuredClone(raw);
        assert.deepEqual(await migrateLegacyHistory(raw, store), { status: 'partial', imported: 1, rejected: 1 });
        assert.deepEqual(raw, before, 'a partial result must leave the original source available for recovery');
        assert.deepEqual(
            (await store.history.toArray()).map((entry) => entry.id),
            ['valid']
        );
        const repaired = { ...damaged, quality: 'high' };
        assert.deepEqual(await migrateLegacyHistory([valid, repaired], store), {
            status: 'complete',
            imported: 1,
            rejected: 0
        });
        assert.equal(await store.history.count(), 2);
        assert.equal((await store.history.get('repaired')).quality, 'high');
        assert.deepEqual(await migrateLegacyHistory([valid, repaired], store), {
            status: 'complete',
            imported: 0,
            rejected: 0
        });
    });
});

test('the per-source migration ledger prevents deleted migrated history from returning during repair', async () => {
    await withStore(async (store) => {
        const removed = legacy('removed');
        const damaged = { ...legacy('fixed'), timestamp: -1 };
        await migrateLegacyHistory([removed, damaged], store);
        await store.history.delete('removed');
        const fixed = { ...damaged, timestamp: 101 };
        assert.deepEqual(await migrateLegacyHistory([removed, fixed], store), {
            status: 'complete',
            imported: 1,
            rejected: 0
        });
        assert.equal(await store.history.get('removed'), undefined);
        assert.ok(await store.history.get('fixed'));
        await store.history.delete('fixed');
        assert.deepEqual(await migrateLegacyHistory([removed, fixed], store, true), {
            status: 'complete',
            imported: 0,
            rejected: 0
        });
        assert.equal(await store.history.count(), 0);
    });
});

test('one bad image rejects the complete legacy record instead of importing a shortened image list', async () => {
    await withStore(async (store) => {
        const source = legacy('multi', ['valid.png', '../invalid.png', 'another.png']);
        const snapshot = JSON.stringify([source]);
        assert.deepEqual(await migrateLegacyHistory(JSON.parse(snapshot), store), {
            status: 'partial',
            imported: 0,
            rejected: 1
        });
        assert.equal(await store.history.count(), 0);
        assert.equal(
            (await store.metadata.toArray()).some((entry) => entry.key.startsWith('legacy-entry-')),
            false
        );
        const repaired = legacy('multi', ['valid.png', 'repaired.png', 'another.png']);
        assert.deepEqual(await migrateLegacyHistory([repaired], store), {
            status: 'complete',
            imported: 1,
            rejected: 0
        });
        assert.deepEqual((await store.history.get('multi')).images, repaired.images);
        assert.equal(JSON.parse(snapshot)[0].images[1].filename, '../invalid.png');
    });
});

test('an old boolean marker requires explicit recovery and recovery restores missing images without reviving ledger deletions', async () => {
    await withStore(async (store) => {
        const source = legacy('old', ['first.png', 'missing.png']);
        const existing = normalizeLegacyHistory([source])[0];
        await store.history.put({ ...existing, images: [existing.images[0]], prompt: 'newer local prompt' });
        await store.metadata.put({ key: 'legacy-history-migrated', value: true });
        assert.deepEqual(await migrateLegacyHistory([source], store), {
            status: 'needs-recovery',
            imported: 0,
            rejected: 0
        });
        assert.equal((await store.history.get('old')).images.length, 1);
        assert.equal(await store.metadata.get('legacy-history-v2'), undefined);
        assert.deepEqual(await migrateLegacyHistory([source], store, true), {
            status: 'complete',
            imported: 1,
            rejected: 0
        });
        const restored = await store.history.get('old');
        assert.deepEqual(
            restored.images.map((image) => image.filename),
            ['first.png', 'missing.png']
        );
        assert.equal(restored.prompt, 'newer local prompt');
        await store.history.delete('old');
        assert.deepEqual(await migrateLegacyHistory([source], store), {
            status: 'complete',
            imported: 0,
            rejected: 0
        });
        assert.equal(await store.history.get('old'), undefined);
    });
});

test('history write failure rolls browser blob deletion back in the same transaction', async () => {
    await withStore(async (store) => {
        const entry = history('rollback', [
            { filename: 'browser.png', storageMode: 'indexeddb' },
            { filename: 'disk.png', storageMode: 'fs' }
        ]);
        await store.history.put(entry);
        await seedBlobs(store, ['browser.png']);
        const failWrite = () => {
            throw new DOMException('injected history write failure', 'QuotaExceededError');
        };
        store.history.hook('updating', failWrite);
        try {
            await assert.rejects(deleteBrowserHistoryImages(entry, store), /injected history write failure/);
            assert.deepEqual(await store.history.get(entry.id), entry);
            assert.equal(await (await store.images.get('browser.png')).blob.text(), 'pixels:browser.png');
        } finally {
            store.history.hook('updating').unsubscribe(failWrite);
        }
        assert.deepEqual(await deleteBrowserHistoryImages(entry, store), ['browser.png']);
        assert.equal(await store.images.get('browser.png'), undefined);
        assert.deepEqual((await store.history.get(entry.id)).images, [{ filename: 'disk.png', storageMode: 'fs' }]);
    });
});

test('mixed history deletion respects each image mode, legacy parent fallback, and fresh transactional state', async () => {
    await withStore(async (store) => {
        const stale = history('mixed', [{ filename: 'parent-browser.png' }], 'indexeddb');
        const current = {
            ...stale,
            images: [
                { filename: 'parent-browser.png' },
                { filename: 'explicit-disk.png', storageMode: 'fs' },
                { filename: 'new-browser.png', storageMode: 'indexeddb' }
            ]
        };
        await store.history.put(current);
        // A same-named stale blob for a disk image must not be mistaken for the authoritative disk result.
        await seedBlobs(store, ['parent-browser.png', 'explicit-disk.png', 'new-browser.png', 'unrelated.png']);
        assert.deepEqual(await deleteBrowserHistoryImages(stale, store), ['parent-browser.png', 'new-browser.png']);
        assert.deepEqual((await store.history.get('mixed')).images, [
            { filename: 'explicit-disk.png', storageMode: 'fs' }
        ]);
        assert.deepEqual((await store.images.toArray()).map((image) => image.filename).sort(), [
            'explicit-disk.png',
            'unrelated.png'
        ]);
        const browserOnly = history('browser-only', [{ filename: 'last.png' }], 'indexeddb');
        await store.history.put(browserOnly);
        await seedBlobs(store, ['last.png']);
        assert.deepEqual(await deleteBrowserHistoryImages(browserOnly, store), ['last.png']);
        assert.equal(await store.history.get('browser-only'), undefined);
        assert.equal(await store.images.get('last.png'), undefined);
    });
});

test('clear returns all removed filenames but deletes only browser blobs and only the selected history', async () => {
    await withStore(async (store) => {
        const first = history('first', [
            { filename: 'parent-disk.png' },
            { filename: 'fallback.png', storageMode: 'indexeddb' }
        ]);
        const second = history(
            'second',
            [{ filename: 'parent-browser.png' }, { filename: 'override-disk.png', storageMode: 'fs' }],
            'indexeddb'
        );
        const other = history('other', [{ filename: 'other.png' }], 'indexeddb');
        await store.history.bulkPut([first, second, other]);
        await seedBlobs(store, [
            'parent-disk.png',
            'fallback.png',
            'parent-browser.png',
            'override-disk.png',
            'other.png'
        ]);
        assert.deepEqual(await clearHistoryRecords([first, second], store), {
            removedFiles: ['parent-disk.png', 'fallback.png', 'parent-browser.png', 'override-disk.png'],
            browserFiles: ['fallback.png', 'parent-browser.png']
        });
        assert.deepEqual(
            (await store.history.toArray()).map((entry) => entry.id),
            ['other']
        );
        assert.deepEqual((await store.images.toArray()).map((image) => image.filename).sort(), [
            'other.png',
            'override-disk.png',
            'parent-disk.png'
        ]);
    });
});

test('clear history deletion failure rolls back every browser blob and selected history row', async () => {
    await withStore(async (store) => {
        const first = history('first', [{ filename: 'first.png' }], 'indexeddb');
        const second = history('second', [{ filename: 'second.png' }], 'indexeddb');
        await store.history.bulkPut([first, second]);
        await seedBlobs(store, ['first.png', 'second.png']);
        const failDelete = (key) => {
            if (key === 'second') throw new Error('injected history deletion failure');
        };
        store.history.hook('deleting', failDelete);
        try {
            await assert.rejects(clearHistoryRecords([first, second], store), /injected history deletion failure/);
            assert.equal(await store.history.count(), 2);
            assert.equal(await store.images.count(), 2);
        } finally {
            store.history.hook('deleting').unsubscribe(failDelete);
        }
    });
});

test('retry follows its work ID and never recreates deleted originals or overwrites conflicting imports', async () => {
    await withStore(async (store) => {
        const filename = 'retry.png';
        const entry = history('retry', [{ filename, persisted: false }], 'indexeddb');
        const other = history('disk', [{ filename, persisted: false }]);
        const blob = new Blob(['ours'], { type: 'image/png' });
        const retry = () => retryHistoryImage(entry.id, filename, blob, store);
        await store.history.put(other);
        assert.equal(await retry(), 'missing');
        assert.equal(await retryHistoryImage(other.id, filename, blob, store), 'missing');
        assert.equal(await store.images.count(), 0);

        await store.history.put(entry);
        await store.images.put({ filename, blob: new Blob(['next'], { type: blob.type }) });
        assert.equal(await retry(), 'conflict');
        assert.equal(await (await store.images.get(filename)).blob.text(), 'next');
        assert.deepEqual(await store.history.get(entry.id), entry);

        await store.images.put({ filename, blob });
        await store.history.update(entry.id, { favorite: 1 });
        assert.equal(await retry(), 'saved');
        assert.equal((await store.history.get(entry.id)).images[0].persisted, true);
        assert.equal((await store.history.get(entry.id)).favorite, 1);
        assert.deepEqual(await store.history.get(other.id), other);
    });
});

test('retry rolls back the original and thumbnail invalidation when the history update fails', async () => {
    await withStore(async (store) => {
        const filename = 'retry.png';
        const entry = history('retry', [{ filename, persisted: false }], 'indexeddb');
        await store.history.put(entry);
        await store.thumbnails.put({ filename, blob: new Blob(['old']) });
        const fail = () => {
            throw new Error('history quota');
        };
        store.history.hook('updating', fail);
        const retry = () => retryHistoryImage(entry.id, filename, new Blob(['original']), store);
        await assert.rejects(retry(), /history quota/);
        assert.equal(await store.images.count(), 0);
        assert.equal(await store.thumbnails.count(), 1);
        assert.deepEqual(await store.history.get(entry.id), entry);
        store.history.hook('updating').unsubscribe(fail);
        assert.equal(await retry(), 'saved');
        assert.equal(await store.thumbnails.count(), 0);
        assert.equal(await (await store.images.get(filename)).blob.text(), 'original');
    });
});

test('removing one imported work retains the shared original and thumbnail until the last browser reference', async () => {
    await withStore(async (store) => {
        const first = history('first', [{ filename: 'shared.png' }], 'indexeddb');
        const other = history('other', [{ filename: 'shared.png', storageMode: 'indexeddb' }]);
        const disk = history('disk', [{ filename: 'shared.png' }]);
        await store.history.bulkPut([first, other, disk]);
        await seedBlobs(store, ['shared.png']);
        await store.thumbnails.put({ filename: 'shared.png', blob: new Blob(['thumb']) });

        assert.deepEqual(await deleteBrowserHistoryImages(first, store), ['shared.png']);
        assert.equal(await store.history.get(first.id), undefined);
        assert.deepEqual(await store.history.get(other.id), other);
        assert.equal(await (await store.images.get('shared.png'))?.blob.text(), 'pixels:shared.png');
        assert.equal(await (await store.thumbnails.get('shared.png'))?.blob.text(), 'thumb');

        await deleteBrowserHistoryImages(other, store);
        assert.equal(await store.images.count(), 0);
        assert.equal(await store.thumbnails.count(), 0);
        assert.deepEqual(await store.history.get(disk.id), disk);
    });
});

test('clear protects references written by another tab after the snapshot, including a removed row id', async () => {
    await withStore(async (store) => {
        const first = history('first', [{ filename: 'shared.png' }, { filename: 'mine.png' }], 'indexeddb');
        const stale = history('removed', [{ filename: 'another.png' }], 'indexeddb');
        const other = history('other', [{ filename: 'shared.png' }, { filename: 'another.png' }], 'indexeddb');
        await store.history.bulkPut([first, other]);
        await seedBlobs(store, ['shared.png', 'mine.png', 'another.png']);
        const result = await clearHistoryRecords([first, stale], store);
        assert.deepEqual(result.browserFiles, ['mine.png']);
        assert.deepEqual(await store.images.toCollection().primaryKeys(), ['another.png', 'shared.png']);
        assert.deepEqual(await store.history.toArray(), [other]);
    });
});

test('only exclusive disk images are sent for deletion, even when another reference is still pending', async () => {
    await withStore(async (store) => {
        const selected = history('selected', [
            { filename: 'shared.png' },
            { filename: 'pending.png' },
            { filename: 'disk.png' },
            { filename: 'local.png', storageMode: 'indexeddb' }
        ]);
        const other = history('other', [
            { filename: 'shared.png' },
            { filename: 'disk.png', storageMode: 'indexeddb' }
        ]);
        await store.history.bulkPut([selected, other]);
        await seedBlobs(store, ['local.png', 'disk.png']);
        const result = await prepareHistoryDeletion(
            selected,
            [{ kind: 'put', entry: history('not-saved', [{ filename: 'pending.png' }]) }],
            store
        );
        assert.deepEqual(result, {
            detached: ['local.png', 'shared.png', 'pending.png'],
            browserFiles: ['local.png'],
            diskFiles: ['disk.png']
        });
        assert.deepEqual((await store.history.get('selected')).images, [{ filename: 'disk.png' }]);
        assert.deepEqual(await store.history.get('other'), other);
        assert.deepEqual(await store.images.toCollection().primaryKeys(), ['disk.png']);
        assert.deepEqual(
            successfulDeletes(
                ['disk.png', 'failed.png'],
                [
                    { filename: 'disk.png', success: true },
                    { filename: 'disk.png', success: true }
                ]
            ),
            ['disk.png']
        );
    });
});

test('a stale confirmation or delayed disk response cannot erase an imported browser original', async () => {
    await withStore(async (store) => {
        const stale = history('changed', [{ filename: 'image.png' }]);
        const current = { ...stale, storageModeUsed: 'indexeddb' };
        await store.history.put(current);
        await seedBlobs(store, ['image.png']);
        await assert.rejects(prepareHistoryDeletion(stale, [], store), /其他页面更改/);
        await removeHistoryImages(stale.id, ['image.png'], store, 'fs');
        assert.deepEqual(await store.history.get(stale.id), current);
        assert.equal(await (await store.images.get('image.png')).blob.text(), 'pixels:image.png');
        await store.history.delete(stale.id);
        await assert.rejects(prepareHistoryDeletion(stale, [], store), /其他页面更改/);
        const plan = await prepareHistoryDeletion(stale, [{ kind: 'put', entry: stale }], store);
        assert.deepEqual(plan.diskFiles, ['image.png']);
    });
});

test('a changed legacy source with an existing id must not be marked complete while its additional image is omitted', async () => {
    await withStore(async (store) => {
        const original = legacy('same-id', ['original.png']);
        await migrateLegacyHistory([original], store);
        const changed = legacy('same-id', ['original.png', 'additional.png']);
        const result = await migrateLegacyHistory([changed], store);
        const filenames = (await store.history.get('same-id')).images.map((image) => image.filename);
        assert.deepEqual(result, { status: 'partial', imported: 0, rejected: 1 });
        assert.deepEqual(filenames, ['original.png']);
        assert.deepEqual(await migrateLegacyHistory([changed], store, true), {
            status: 'complete',
            imported: 1,
            rejected: 0
        });
        assert.deepEqual(
            (await store.history.get('same-id')).images.map((image) => image.filename),
            ['original.png', 'additional.png']
        );
    });
});

test('recovery preserves each added image storage mode when the existing parent uses a different mode', async () => {
    await withStore(async (store) => {
        for (const [existingMode, restoredMode] of [
            ['fs', 'indexeddb'],
            ['indexeddb', 'fs']
        ]) {
            const id = `recover-${existingMode}`;
            const originalName = `${id}-original.png`;
            const restoredName = `${id}-restored.png`;
            const existing = history(id, [{ filename: originalName }], existingMode);
            await store.history.put(existing);
            const source = { ...legacy(id, [restoredName]), storageModeUsed: restoredMode };
            assert.deepEqual(await migrateLegacyHistory([source], store, true), {
                status: 'complete',
                imported: 1,
                rejected: 0
            });
            const entry = await store.history.get(id);
            assert.equal(entry.storageModeUsed, existingMode);
            assert.deepEqual(
                entry.images.map((image) => [image.filename, historyImageStorage(image, entry)]),
                [
                    [originalName, existingMode],
                    [restoredName, restoredMode]
                ]
            );
            await seedBlobs(store, [originalName, restoredName]);
            const expectedBrowser = existingMode === 'indexeddb' ? originalName : restoredName;
            const expectedDisk = existingMode === 'fs' ? originalName : restoredName;
            assert.deepEqual(await deleteBrowserHistoryImages(entry, store), [expectedBrowser]);
            assert.deepEqual(
                (await store.history.get(id)).images.map((image) => image.filename),
                [expectedDisk]
            );
            assert.ok(await store.images.get(expectedDisk));
            assert.equal(await store.images.get(expectedBrowser), undefined);
        }
    });
});
