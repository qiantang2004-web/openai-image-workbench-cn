import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';

const { ImageDB } = await import('../src/lib/db.ts');
const { encodeBase64, decodeBase64 } = await import('../src/lib/image-base64.ts');
const { exportHistoryBatch, readHistoryBackup, importHistoryBackup, readBrowserStorageStatus, MAX_BACKUP_JSON_BYTES } =
    await import('../src/lib/history-backup.ts');
const png = await sharp({ create: { width: 2, height: 3, channels: 4, background: '#125580' } })
    .png()
    .toBuffer();
// Node has no ImageBitmap. Decode actual image bytes with sharp rather than
// accepting a fake magic-header fixture as a valid image.
globalThis.createImageBitmap = async (blob) => {
    const { info } = await sharp(Buffer.from(await blob.arrayBuffer()))
        .raw()
        .toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, close() {} };
};

function row(id = 'work-a', filename = 'a.png', timestamp = 100, extra = {}) {
    return {
        id,
        timestamp,
        images: [{ filename, storageMode: 'indexeddb', persisted: true }],
        storageModeUsed: 'indexeddb',
        durationMs: 123.4,
        quality: 'high',
        background: 'opaque',
        moderation: 'auto',
        prompt: 'a test image',
        mode: 'generate',
        costDetails: {
            estimated_cost_usd: 0.1234,
            text_input_tokens: 1,
            image_input_tokens: 2,
            image_output_tokens: 3
        },
        output_format: 'png',
        model: 'gpt-image-2',
        favorite: 1,
        parameters: {
            size: '1024x1536',
            n: 1,
            stream: true,
            partial_images: 2,
            output_compression: 80,
            references: [{ name: 'reference.png', size: 123, type: 'image/png', lastModified: 23 }]
        },
        ...extra
    };
}
function documentFor(rows = [row()], buffers = new Map([['a.png', png]])) {
    return {
        format: 'openimage-library',
        version: 1,
        createdAt: 200,
        history: rows,
        images: [...buffers].map(([filename, bytes]) => ({
            filename,
            mime: filename.endsWith('png') ? 'image/png' : filename.endsWith('webp') ? 'image/webp' : 'image/jpeg',
            size: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            base64: bytes.toString('base64')
        }))
    };
}
function jsonBlob(document) {
    return new Blob([JSON.stringify(document)], { type: 'application/json' });
}
async function withStore(action) {
    const store = new ImageDB();
    await store.delete();
    await store.open();
    try {
        return await action(store);
    } finally {
        await store.delete();
    }
}
async function seed(store, rows = [row()]) {
    await store.history.bulkPut(rows);
    await store.images.bulkPut(
        rows.flatMap((record) =>
            record.images.map((image) => ({ filename: image.filename, blob: new Blob([png], { type: 'image/png' }) }))
        )
    );
}

test('a temporary original cannot silently replace a different persisted image in the same backup', async () => {
    await withStore(async (store) => {
        await seed(store, [row('saved'), row('temporary')]);
        const other = await sharp(png).negate().png().toBuffer();
        const url = URL.createObjectURL(new Blob([other], { type: 'image/png' }));
        try {
            const getTemporaryUrl = (filename, id) => (id === 'temporary' && filename === 'a.png' ? url : undefined);
            await assert.rejects(exportHistoryBatch({ getTemporaryUrl }, store), /同名图片.*内容冲突/);
        } finally {
            URL.revokeObjectURL(url);
        }
    });
});

test('backup round trip preserves work metadata and favorites but excludes unrelated secret/draft fields', async () => {
    await withStore(async (store) => {
        await seed(store, [
            row('work-a', 'a.png', 100, {
                apiKey: 'test-only-excluded-secret',
                password: 'test-only-password',
                draft: { prompt: 'not a work' }
            })
        ]);
        const exported = await exportHistoryBatch({}, store);
        const raw = await exported.blob.text();
        assert.ok(!raw.includes('test-only'));
        assert.ok(!raw.includes('draft'));
        const prepared = await readHistoryBackup(exported.blob);
        assert.deepEqual(Object.keys(prepared), ['summary']);
        assert.equal(prepared.summary.records, 1);
        assert.equal(prepared.summary.images, 1);
        await store.history.clear();
        await store.images.clear();
        assert.equal(await store.history.count(), 0, 'preview does not write');
        assert.deepEqual(await importHistoryBackup(prepared, store), { imported: 1, skipped: 0 });
        assert.deepEqual(await store.history.get('work-a'), row());
        assert.deepEqual(Buffer.from(await (await store.images.get('a.png')).blob.arrayBuffer()), png);
        assert.deepEqual(await importHistoryBackup(prepared, store), { imported: 0, skipped: 1 });
    });
});

test('timestamp/id cursor paginates equal-time rows without offsets and respects the snapshot cutoff', async () => {
    await withStore(async (store) => {
        await seed(store, [row('a', 'a.png', 100), row('b', 'b.png', 100), row('c', 'c.png', 90)]);
        const first = await exportHistoryBatch({ before: 100, limit: 1 }, store);
        assert.deepEqual(first.nextCursor, { timestamp: 100, id: 'b' });
        await seed(store, [row('new', 'new.png', 101)]);
        const second = await exportHistoryBatch({ before: 100, cursor: first.nextCursor, limit: 1 }, store);
        assert.deepEqual(second.nextCursor, { timestamp: 100, id: 'a' });
        const third = await exportHistoryBatch({ before: 100, cursor: second.nextCursor, limit: 1 }, store);
        assert.equal(third.nextCursor, null);
        assert.deepEqual(
            [first, second, third].map((item) => item.records),
            [1, 1, 1]
        );
    });
});

test('filesystem originals use their explicit image endpoint; missing originals fail the whole batch', async (t) => {
    await withStore(async (store) => {
        await store.history.put(
            row('fs', 'a.png', 100, { images: [{ filename: 'a.png', storageMode: 'fs' }], storageModeUsed: 'fs' })
        );
        const calls = [];
        t.mock.method(globalThis, 'fetch', async (url) => {
            calls.push(url);
            return new Response(png, { headers: { 'content-type': 'image/png' } });
        });
        const exported = await exportHistoryBatch({}, store);
        assert.deepEqual(calls, ['/api/image/a.png']);
        assert.equal((await readHistoryBackup(exported.blob)).summary.images, 1);
        globalThis.fetch.mock.mockImplementation(async () => new Response('missing', { status: 404 }));
        await assert.rejects(exportHistoryBatch({}, store), /无法读取原图/);
        await store.history.put(row());
        await store.history.delete('fs');
        await assert.rejects(exportHistoryBatch({}, store), /已丢失/);
    });
});

test('temporary original can be recovered for an indexed history row whose blob save failed', async (t) => {
    await withStore(async (store) => {
        await store.history.put(
            row('work-a', 'a.png', 100, { images: [{ filename: 'a.png', storageMode: 'indexeddb', persisted: false }] })
        );
        t.mock.method(globalThis, 'fetch', async (url) => {
            assert.equal(url, 'blob:test-fixture');
            return new Response(png, { headers: { 'content-type': 'image/png' } });
        });
        const exported = await exportHistoryBatch({ getTemporaryUrl: () => 'blob:test-fixture' }, store);
        const prepared = await readHistoryBackup(exported.blob);
        assert.deepEqual(await importHistoryBackup(prepared, store), { imported: 1, skipped: 0 });
        assert.equal((await store.history.get('work-a')).images[0].persisted, true);
        assert.ok(await store.images.get('a.png'));
    });
});

test('an oversized HTTP original is cancelled before reading its body', async (t) => {
    await withStore(async (store) => {
        await store.history.put(
            row('fs', 'a.png', 100, { storageModeUsed: 'fs', images: [{ filename: 'a.png', storageMode: 'fs' }] })
        );
        let cancelled = false;
        t.mock.method(
            globalThis,
            'fetch',
            async () =>
                new Response(
                    new ReadableStream({
                        cancel() {
                            cancelled = true;
                        }
                    }),
                    { headers: { 'content-type': 'image/png', 'content-length': String(32 * 1024 * 1024 + 1) } }
                )
        );
        await assert.rejects(exportHistoryBatch({}, store), /超过 32 MiB/);
        assert.equal(cancelled, true);
    });
});

test('malformed schema, filename, MIME, byte count, checksum and duplicate/unlinked entries are rejected', async () => {
    const mutations = [
        (doc) => {
            doc.version = 99;
        },
        (doc) => {
            doc.apiKey = 'never-accepted';
        },
        (doc) => {
            doc.history[0].timestamp = -1;
        },
        (doc) => {
            doc.history[0].parameters.stream = 'true';
        },
        (doc) => {
            doc.history[0].images[0].filename = '../a.png';
        },
        (doc) => {
            doc.images[0].mime = 'image/jpeg';
        },
        (doc) => {
            doc.images[0].size++;
        },
        (doc) => {
            doc.images[0].sha256 = '0'.repeat(64);
        },
        (doc) => {
            doc.images[0].base64 = '!!!!';
        },
        (doc) => {
            doc.history.push(structuredClone(doc.history[0]));
        },
        (doc) => {
            doc.images.push(structuredClone(doc.images[0]));
        },
        (doc) => {
            doc.history[0].images[0].filename = 'missing.png';
        },
        (doc) => {
            doc.history[0].images.push(structuredClone(doc.history[0].images[0]));
        }
    ];
    for (const mutate of mutations) {
        const document = documentFor();
        mutate(document);
        await assert.rejects(readHistoryBackup(jsonBlob(document)));
    }
    await assert.rejects(readHistoryBackup(new Blob(['{broken'])));
    await assert.rejects(
        readHistoryBackup({
            size: MAX_BACKUP_JSON_BYTES + 1,
            text() {
                throw new Error('must not read');
            }
        }),
        /48 MiB/
    );
    await assert.rejects(importHistoryBackup({ summary: {} }), /先选择并校验/);
});

test('base64 preserves every byte around chunk boundaries and rejects noncanonical pad bits in a backup', async () => {
    for (const size of [0, 1, 2, 3, 24575, 24576, 24577, 98306]) {
        const bytes = Uint8Array.from({ length: size }, (_, i) => i % 251);
        const encoded = Buffer.from(bytes).toString('base64');
        assert.equal(encodeBase64(bytes), encoded);
        assert.deepEqual(decodeBase64(encoded), bytes);
    }
    for (const [data, alias] of [
        ['a', 'YR=='],
        ['ab', 'YWJ=']
    ]) {
        const doc = documentFor([row()], new Map([['a.png', Buffer.from(data)]]));
        doc.images[0].base64 = alias;
        assert.equal(Buffer.from(alias, 'base64').toString(), data);
        await assert.rejects(readHistoryBackup(jsonBlob(doc)), /编码不规范/);
    }
});

test('a shared disk original is requested once per backup and restored once for two works', async (t) => {
    await withStore(async (store) => {
        const disk = { images: [{ filename: 'a.png', storageMode: 'fs' }], storageModeUsed: 'fs' };
        await store.history.bulkPut([row('one', 'a.png', 41, disk), row('two', 'a.png', 42, disk)]);
        const fetchMock = t.mock.method(
            globalThis,
            'fetch',
            async () => new Response(png, { headers: { 'content-type': 'image/png' } })
        );
        const archive = await exportHistoryBatch({}, store);
        assert.equal(fetchMock.mock.callCount(), 1);
        assert.equal(archive.images, 1);
        assert.equal(archive.records, 2);
        const prepared = await readHistoryBackup(archive.blob);
        assert.deepEqual(await importHistoryBackup(prepared, store), { imported: 2, skipped: 0 });
        assert.equal(await store.images.count(), 1);
    });
});

test('valid PNG, JPEG and WebP originals are fully decoded; corrupt and huge-dimension images are rejected', async () => {
    const jpeg = await sharp(png).jpeg().toBuffer();
    const webp = await sharp(png).webp().toBuffer();
    const lossless = await sharp(png).webp({ lossless: true }).toBuffer();
    for (const [filename, bytes] of [
        ['a.png', png],
        ['b.jpeg', jpeg],
        ['c.webp', webp],
        ['d.webp', lossless]
    ]) {
        const prepared = await readHistoryBackup(
            jsonBlob(documentFor([row('work', filename)], new Map([[filename, bytes]])))
        );
        assert.equal(prepared.summary.images, 1);
    }
    const huge = Buffer.from(png);
    huge.writeUInt32BE(100_000, 16);
    await assert.rejects(readHistoryBackup(jsonBlob(documentFor([row()], new Map([['a.png', huge]])))), /尺寸/);
    const truncated = png.subarray(0, 33);
    await assert.rejects(
        readHistoryBackup(jsonBlob(documentFor([row()], new Map([['a.png', truncated]])))),
        /无法完整解码/
    );
});

test('same filename with different existing bytes is never overwritten', async () => {
    await withStore(async (store) => {
        const existing = new Blob(['different bytes'], { type: 'image/png' });
        await store.images.put({ filename: 'a.png', blob: existing });
        const prepared = await readHistoryBackup(jsonBlob(documentFor()));
        await assert.rejects(importHistoryBackup(prepared, store), /内容不同/);
        assert.equal(await store.history.count(), 0);
        assert.equal(await (await store.images.get('a.png')).blob.text(), 'different bytes');
    });
});

test('export compares repeated filenames across filesystem and browser storage instead of silently deduplicating', async (t) => {
    await withStore(async (store) => {
        await seed(store, [row('browser', 'a.png', 100)]);
        await store.history.put(
            row('filesystem', 'a.png', 200, {
                storageModeUsed: 'fs',
                images: [{ filename: 'a.png', storageMode: 'fs' }]
            })
        );
        let serverBytes = png;
        t.mock.method(
            globalThis,
            'fetch',
            async () => new Response(serverBytes, { headers: { 'content-type': 'image/png' } })
        );
        const same = await exportHistoryBatch({}, store);
        assert.equal(same.records, 2);
        assert.equal(same.images, 1);
        serverBytes = await sharp(png).negate().png().toBuffer();
        await assert.rejects(exportHistoryBatch({}, store), /同名图片.*内容冲突/);
        await store.history.update('browser', { timestamp: 300 });
        await assert.rejects(exportHistoryBatch({}, store), /同名图片.*内容冲突/);
    });
});

test('a conflict in a later history row rolls back earlier history and image writes', async () => {
    await withStore(async (store) => {
        const first = row('first', 'a.png');
        const second = row('second', 'b.png');
        await store.history.put({ ...second, prompt: 'existing user edit' });
        await store.thumbnails.put({ filename: 'a.png', blob: new Blob(['original cache']) });
        const prepared = await readHistoryBackup(
            jsonBlob(
                documentFor(
                    [first, second],
                    new Map([
                        ['a.png', png],
                        ['b.png', png]
                    ])
                )
            )
        );
        await assert.rejects(importHistoryBackup(prepared, store), /内容不同/);
        assert.equal(await store.images.count(), 0);
        assert.equal(await store.history.count(), 1);
        assert.equal((await store.history.get('second')).prompt, 'existing user edit');
        assert.equal(await (await store.thumbnails.get('a.png')).blob.text(), 'original cache');
    });
});

test('quota failure aborts the complete import transaction', async () => {
    await withStore(async (store) => {
        const prepared = await readHistoryBackup(
            jsonBlob(
                documentFor(
                    [row('first', 'a.png'), row('second', 'b.png')],
                    new Map([
                        ['a.png', png],
                        ['b.png', png]
                    ])
                )
            )
        );
        const fail = (_key, image) => {
            if (image.filename === 'b.png') throw new DOMException('full', 'QuotaExceededError');
        };
        store.images.hook('creating', fail);
        try {
            await assert.rejects(importHistoryBackup(prepared, store), /full/);
        } finally {
            store.images.hook('creating').unsubscribe(fail);
        }
        assert.equal(await store.history.count(), 0);
        assert.equal(await store.images.count(), 0);
    });
});

test('parallel tabs import once and an existing history row can recover a missing original', async () => {
    await withStore(async (first) => {
        const second = new ImageDB();
        await second.open();
        try {
            const prepared = await readHistoryBackup(jsonBlob(documentFor()));
            const results = await Promise.all([
                importHistoryBackup(prepared, first),
                importHistoryBackup(prepared, second)
            ]);
            assert.equal(
                results.reduce((sum, result) => sum + result.imported, 0),
                1
            );
            assert.equal(await first.history.count(), 1);
            await first.images.clear();
            await first.thumbnails.put({ filename: 'a.png', blob: new Blob(['stale cache']) });
            assert.deepEqual(await importHistoryBackup(prepared, first), { imported: 1, skipped: 0 });
            assert.ok(await first.images.get('a.png'));
            assert.equal(await first.thumbnails.get('a.png'), undefined);
        } finally {
            second.close();
        }
    });
});

test('storage status distinguishes unsupported APIs, rejected queries and an actual zero estimate', async () => {
    assert.deepEqual(await readBrowserStorageStatus({}), { estimateSupported: false, persistSupported: false });
    assert.deepEqual(
        await readBrowserStorageStatus({
            estimate: async () => ({ usage: 0, quota: 123 }),
            persist: async () => true,
            persisted: async () => false
        }),
        { estimateSupported: true, persistSupported: true, usage: 0, quota: 123, persisted: false }
    );
    const rejected = await readBrowserStorageStatus({
        estimate: async () => {
            throw new Error('denied');
        },
        persist: async () => false,
        persisted: async () => true
    });
    assert.equal(rejected.persisted, true);
    assert.equal(rejected.usage, undefined);
    assert.ok(rejected.error);
});
