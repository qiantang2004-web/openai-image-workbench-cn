import { prepareImages } from '../src/lib/image-persistence.ts';
import { createImageRequest, toImageFormData } from '../src/lib/image-request.ts';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';

const { ImageDB } = await import('../src/lib/db.ts');
const { migrateLegacyHistory, normalizeLegacyHistory, removeHistoryImages, successfulDeletes } =
    await import('../src/lib/history-store.ts');

const legacy = {
    timestamp: 10,
    images: [{ filename: '10-0.png' }],
    prompt: 'legacy',
    mode: 'generate',
    costDetails: null
};

test('legacy history is validated and missing storage mode remains filesystem', () => {
    assert.equal(normalizeLegacyHistory([null, {}, { ...legacy, images: [{ filename: '../secret' }] }]).length, 0);
    const [row] = normalizeLegacyHistory([legacy]);
    assert.equal(row.storageModeUsed, 'fs');
    assert.ok(row.id);
    const [damaged] = normalizeLegacyHistory([
        {
            ...legacy,
            quality: {},
            costDetails: { estimated_cost_usd: 1 },
            parameters: { references: null },
            model: 'future-model'
        }
    ]);
    assert.equal(damaged.quality, 'auto');
    assert.equal(damaged.costDetails, null);
    assert.equal(damaged.parameters, undefined);
    assert.equal(damaged.model, 'future-model');
});

test('concurrent tabs migrate once and independent writes survive; partial deletion preserves other images', async () => {
    const first = new ImageDB();
    const second = new ImageDB();
    try {
        await first.delete();
        await first.open();
        await second.open();
        await Promise.all([migrateLegacyHistory([legacy], first), migrateLegacyHistory([legacy], second)]);
        assert.equal(await first.history.count(), 1);
        const [base] = normalizeLegacyHistory([legacy]);
        await Promise.all([
            first.history.put({ ...base, id: 'tab-a', images: [{ filename: 'a.png' }, { filename: 'b.png' }] }),
            second.history.put({ ...base, id: 'tab-b' })
        ]);
        assert.equal(await second.history.count(), 3);
        await removeHistoryImages(
            'tab-a',
            successfulDeletes(
                ['a.png', 'b.png'],
                [
                    { filename: 'a.png', success: true },
                    { filename: 'b.png', success: false },
                    { filename: 'other.png', success: true }
                ]
            ),
            first
        );
        assert.deepEqual((await second.history.get('tab-a')).images, [{ filename: 'b.png' }]);
        assert.ok(await first.history.get('tab-b'));
        await migrateLegacyHistory([legacy], first);
        assert.equal(await first.history.count(), 3);
    } finally {
        second.close();
        await first.delete();
    }
});

test('quota failure retains a real downloadable blob and marks the image as temporary', async () => {
    const urls = new Map();
    try {
        const result = await prepareImages(
            [{ filename: 'quota.png', output_format: 'png', storageMode: 'indexeddb', b64_json: 'aGVsbG8=' }],
            async () => {
                throw new DOMException('full', 'QuotaExceededError');
            },
            urls
        );
        assert.equal(result.display.length, 1);
        assert.equal(await (await fetch(result.display[0].path)).text(), 'hello');
        assert.equal(result.history[0].persisted, false);
        assert.deepEqual(result.failed, ['quota.png']);
    } finally {
        urls.forEach((url) => URL.revokeObjectURL(url));
    }
});

test('mixed batches keep usable browser and disk images in order and skip malformed or repeated data', async () => {
    const urls = new Map();
    const saved = [];
    const image = (filename, b64_json) => ({ filename, b64_json, storageMode: 'indexeddb', output_format: 'png' });
    try {
        const result = await prepareImages(
            [
                image('a.png', 'YQ=='),
                image('bad.png', '123xyz!?'),
                { filename: 'disk.png', storageMode: 'fs', path: '/api/image/disk.png' },
                { filename: 'missing.png', storageMode: 'fs' },
                image('a.png', 'Yw=='),
                image('b.png', 'Yg')
            ],
            async (name, blob) => saved.push([name, await blob.text()]),
            urls
        );
        assert.deepEqual(
            result.history.map((x) => x.filename),
            ['a.png', 'disk.png', 'b.png']
        );
        assert.deepEqual(
            result.display.map((x) => x.filename),
            ['a.png', 'disk.png', 'b.png']
        );
        assert.deepEqual(saved, [
            ['a.png', 'a'],
            ['b.png', 'b']
        ]);
        assert.equal(result.display[0].path, undefined);
        assert.equal(result.display[1].path, '/api/image/disk.png');
        assert.equal(result.display[2].path, undefined);
        assert.deepEqual(result.failed, []);
        await assert.rejects(prepareImages([image('bad.png', '!!!!!')], assert.fail, urls), /未收到可用原图/);
        assert.equal(urls.size, 0);
    } finally {
        urls.forEach((url) => URL.revokeObjectURL(url));
    }
});

test('a new browser result never overwrites a stored or a still temporary original of the same name', async () => {
    const store = new ImageDB();
    const urls = new Map();
    const input = [{ filename: 'same.png', storageMode: 'indexeddb', output_format: 'png', b64_json: btoa('new') }];
    try {
        await store.images.add({ filename: 'same.png', blob: new Blob(['old']) });
        const add = (filename, blob) => store.images.add({ filename, blob });
        const result = await prepareImages(input, add, urls);
        const filename = result.display[0].filename;
        assert.match(filename, /^[\da-f-]{36}\.png$/);
        assert.equal(result.history[0].filename, filename);
        assert.equal(result.history[0].persisted, true);
        assert.equal(await (await store.images.get('same.png')).blob.text(), 'old');
        assert.equal(await (await store.images.get(filename)).blob.text(), 'new');
        const reserved = new Map([['same.png', { id: 'older' }]]);
        const rejected = await prepareImages(
            input,
            async () => {
                throw new DOMException('full', 'QuotaExceededError');
            },
            urls,
            reserved
        );
        const temporary = rejected.failed[0];
        assert.notEqual(temporary, 'same.png');
        assert.equal(await (await fetch(urls.get(temporary))).text(), 'new');
        assert.equal(rejected.history[0].filename, temporary);
        assert.equal(rejected.history[0].persisted, false);
    } finally {
        urls.forEach((url) => URL.revokeObjectURL(url));
        await store.delete();
    }
});

test('request snapshot serializes the actual submitted values and does not follow later source mutation', () => {
    const input = {
        model: 'gpt-image-2.5-flare',
        prompt: 'original',
        n: 1,
        size: 'custom',
        customWidth: 1024,
        customHeight: 1024,
        quality: 'high',
        background: 'opaque',
        moderation: 'auto',
        output_format: 'jpeg',
        output_compression: 80,
        imageFiles: [new File(['source'], 'source.png', { type: 'image/png' })]
    };
    const snapshot = createImageRequest(input, 'edit', true, 2);
    input.prompt = 'changed';
    input.imageFiles.length = 0;
    const form = toImageFormData(snapshot);
    assert.equal(form.get('prompt'), 'original');
    assert.equal(form.get('size'), '1024x1024');
    assert.equal(form.get('output_compression'), '80');
    assert.equal(form.get('image_0').name, 'source.png');
    assert.equal(form.has('passwordHash'), false);
});
