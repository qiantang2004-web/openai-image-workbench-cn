import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const repository = fileURLToPath(new URL('../', import.meta.url));
const previousDirectory = process.cwd();
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openimage-thumbnail-tests-'));
const outputDir = path.join(directory, 'generated-images');
await fs.mkdir(outputDir);
process.chdir(directory);
const require = createRequire(import.meta.url);
const nextServerURL = pathToFileURL(require.resolve('next/server')).href;
const hooks = registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith('@/'))
            return next(pathToFileURL(path.join(repository, 'src', `${specifier.slice(2)}.ts`)).href, context);
        if (specifier === 'next/server') return next(nextServerURL, context);
        return next(specifier, context);
    }
});
const { GET } = await import('../src/app/api/thumbnail/[filename]/route.ts');
const { getImageThumbnail, deleteImageWithThumbnail } = await import('../src/lib/server/image-thumbnails.ts');
const { inspectImage, withImageProcessing } = await import('../src/lib/server/image-processing.ts');
const { parseImageRequest } = await import('../src/lib/server/image-request.ts');
const { MAX_IMAGE_INPUT_DIMENSION, MAX_IMAGE_INPUT_PIXELS } = await import('../src/lib/upload-limits.ts');
after(async () => {
    hooks.deregister();
    process.chdir(previousDirectory);
    await fs.rm(directory, { recursive: true, force: true });
});

async function fixture(filename, width = 640, height = 480) {
    const bytes = await sharp({ create: { width, height, channels: 4, background: '#de522c80' } })
        .png()
        .toBuffer();
    await fs.writeFile(path.join(outputDir, filename), bytes);
    return bytes;
}
const get = (filename) =>
    GET(new Request('http://127.0.0.1/api/thumbnail/test'), { params: Promise.resolve({ filename }) });
const cached = (filename, extension = 'webp') =>
    path.join(outputDir, '.thumbnails', `${createHash('sha256').update(filename).digest('hex')}.${extension}`);

test('thumbnails are bounded WebP, reuse an unchanged cache, and never enlarge small images', async () => {
    await fixture('large.png', 1200, 600);
    const first = await get('large.png');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'image/webp');
    assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
    const pixels = Buffer.from(await first.arrayBuffer());
    const metadata = await sharp(pixels).metadata();
    assert.deepEqual([metadata.width, metadata.height], [320, 160]);
    const saved = await fs.stat(cached('large.png'));
    assert.deepEqual(Buffer.from(await (await get('large.png')).arrayBuffer()), pixels);
    assert.equal((await fs.stat(cached('large.png'))).mtimeMs, saved.mtimeMs);
    await fixture('small.png', 15, 10);
    const small = await sharp(await getImageThumbnail('small.png')).metadata();
    assert.deepEqual([small.width, small.height], [15, 10]);
});

test('a missing or replaced original cannot be hidden by a stale cached thumbnail', async () => {
    await fixture('changed.png', 500, 100);
    await getImageThumbnail('changed.png');
    await fixture('changed.png', 100, 500);
    const replaced = await sharp(await getImageThumbnail('changed.png')).metadata();
    assert.deepEqual([replaced.width, replaced.height], [64, 320]);
    await fs.unlink(path.join(outputDir, 'changed.png'));
    assert.equal((await get('changed.png')).status, 404);
    await fs.writeFile(path.join(outputDir, 'changed.png'), Buffer.from('not an image'));
    const invalid = await get('changed.png');
    assert.equal(invalid.status, 422);
    assert.doesNotMatch(await invalid.text(), /sharp|libvips|openimage-thumbnail-tests|not an image/);
});

test('thumbnail names reject traversal, alternate streams and unsupported files', async () => {
    for (const filename of [
        '../large.png',
        'nested/file.png',
        'nested\\file.png',
        'large.png:secret',
        '.thumbnails',
        'image.svg'
    ]) {
        assert.equal((await get(filename)).status, 400);
    }
    await fs.writeFile(
        path.join(outputDir, 'fake.png'),
        '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
    );
    assert.equal((await get('fake.png')).status, 400);
});

test('a maximum-length source basename still has a short, deletable cache key', async () => {
    const filename = `${'a'.repeat(251)}.png`;
    await fixture(filename, 1, 1);
    assert.equal((await get(filename)).status, 200);
    assert.equal(path.basename(cached(filename)).length, 69);
    await deleteImageWithThumbnail(filename);
    await assert.rejects(fs.access(cached(filename)), { code: 'ENOENT' });
});

function resizedHeader(png, width, height) {
    const result = Buffer.from(png);
    result.writeUInt32BE(width, 16);
    result.writeUInt32BE(height, 20);
    let crc = 0xffffffff;
    for (const byte of result.subarray(12, 29)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 29);
    return result;
}

test('over-limit dimensions are rejected from metadata before decoding the deliberately incomplete pixels', async () => {
    const png = await fixture('header.png', 1, 1);
    for (const [width, height] of [
        [MAX_IMAGE_INPUT_DIMENSION + 1, 1],
        [6000, Math.floor(MAX_IMAGE_INPUT_PIXELS / 6000) + 1]
    ]) {
        const bytes = resizedHeader(png, width, height);
        await assert.rejects(inspectImage(bytes), { code: 'image_dimensions_exceeded', status: 413 });
        const form = new FormData();
        form.set('mode', 'edit');
        form.set('prompt', 'reject before paid request');
        form.set('image_0', new File([bytes], 'huge.png', { type: 'image/png' }));
        await assert.rejects(parseImageRequest(form), { code: 'image_dimensions_exceeded', status: 413 });
        await fs.writeFile(path.join(outputDir, 'huge.png'), bytes);
        assert.equal((await get('huge.png')).status, 413);
    }
});

test('all decode work is serialized and excessive queued work is rejected without starting it', async () => {
    const released = Promise.withResolvers();
    let active = 0;
    let peak = 0;
    const first = withImageProcessing(async () => {
        active++;
        peak = Math.max(peak, active);
        await released.promise;
        active--;
    });
    const waiting = Array.from({ length: 31 }, () =>
        withImageProcessing(async () => {
            active++;
            peak = Math.max(peak, active);
            await new Promise(setImmediate);
            active--;
        })
    );
    await assert.rejects(
        withImageProcessing(async () => {}),
        { code: 'image_processing_busy' }
    );
    released.resolve();
    await Promise.all([first, ...waiting]);
    assert.equal(peak, 1);
});

test('deletion waits for an in-flight cache write and removes only the matching original and caches', async (t) => {
    await fixture('race.png');
    await fixture('unrelated.png');
    await getImageThumbnail('unrelated.png');
    const writing = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const rename = fs.rename.bind(fs);
    t.mock.method(fs, 'rename', async (from, to) => {
        if (to === cached('race.png')) {
            writing.resolve();
            await resume.promise;
        }
        return rename(from, to);
    });
    const thumbnail = getImageThumbnail('race.png');
    await writing.promise;
    const deletion = deleteImageWithThumbnail('race.png');
    resume.resolve();
    await Promise.all([thumbnail, deletion]);
    for (const file of [path.join(outputDir, 'race.png'), cached('race.png'), cached('race.png', 'json')])
        await assert.rejects(fs.access(file), { code: 'ENOENT' });
    await fs.access(cached('unrelated.png'));
    await deleteImageWithThumbnail('race.png');
    await fs.unlink(path.join(outputDir, 'unrelated.png'));
    await deleteImageWithThumbnail('unrelated.png');
    await assert.rejects(fs.access(cached('unrelated.png')), { code: 'ENOENT' });
});
