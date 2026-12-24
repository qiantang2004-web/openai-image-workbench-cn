import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import OpenAI from 'openai';
import sharp from 'sharp';

// Exercise the real route handlers. Only the paid upstream client is replaced;
// all configuration and image I/O is confined to a unique temporary workbench.
const repository = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const nextServerURL = pathToFileURL(require.resolve('next/server')).href;
const previousDirectory = process.cwd();
const environmentKeys = [
    'APP_PASSWORD',
    'OPENAPI_PUBLIC_ORIGIN',
    'OPENAI_API_KEY',
    'NEXT_PUBLIC_IMAGE_STORAGE_MODE',
    'VERCEL'
];
const previousEnvironment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openimage-route-tests-'));
process.chdir(directory);
const clientURL = pathToFileURL(path.join(repository, 'src/lib/server/openai-client.ts')).href;
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier.startsWith('@/')) {
            return nextResolve(pathToFileURL(path.join(repository, 'src', `${specifier.slice(2)}.ts`)).href, context);
        }
        if (specifier === 'next/server') return nextResolve(nextServerURL, context);
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === clientURL) {
            return {
                format: 'module',
                shortCircuit: true,
                source: 'export async function createOpenAIClient() { return globalThis.__routeTestClient; }'
            };
        }
        return nextLoad(url, context);
    }
});

const imagesRoute = await import('../src/app/api/images/route.ts');
const configRoute = await import('../src/app/api/config/route.ts');
const deletionRoute = await import('../src/app/api/image-delete/route.ts');
const imageRoute = await import('../src/app/api/image/[filename]/route.ts');
const { imageTaskGate, IMAGE_TASK_TIMEOUT_MS } = await import('../src/lib/server/image-task.ts');
const { MAX_IMAGE_UPLOAD_BYTES } = await import('../src/lib/upload-limits.ts');
const png = await sharp({ create: { width: 2, height: 3, channels: 4, background: '#ff000080' } })
    .png()
    .toBuffer();
const usage = { input_tokens_details: { text_tokens: 1, image_tokens: 0 }, output_tokens: 2 };
const baseHeaders = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-origin' };
let calls;

beforeEach(() => {
    for (const key of environmentKeys) delete process.env[key];
    process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = 'indexeddb';
    calls = [];
    globalThis.__routeTestClient = {
        images: Object.fromEntries(
            ['generate', 'edit'].map((operation) => [
                operation,
                async (params) => {
                    calls.push({ operation, params });
                    if (params.stream) {
                        return (async function* () {
                            yield {
                                type: `${operation === 'generate' ? 'image_generation' : 'image_edit'}.partial_image`,
                                partial_image_index: 0,
                                b64_json: png.toString('base64')
                            };
                            yield {
                                type: `${operation === 'generate' ? 'image_generation' : 'image_edit'}.completed`,
                                b64_json: png.toString('base64'),
                                usage
                            };
                        })();
                    }
                    return {
                        data: Array.from({ length: params.n }, () => ({ b64_json: png.toString('base64') })),
                        usage
                    };
                }
            ])
        )
    };
});

after(async () => {
    hooks.deregister();
    delete globalThis.__routeTestClient;
    for (const key of environmentKeys) {
        if (previousEnvironment[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnvironment[key];
    }
    process.chdir(previousDirectory);
    // mkdtemp owns this exact absolute directory; no user/workspace path is removed.
    await fs.rm(directory, { recursive: true, force: true });
});

function form(values = {}, imageCount = 0) {
    const result = new FormData();
    for (const [key, value] of Object.entries({
        mode: imageCount ? 'edit' : 'generate',
        prompt: 'test prompt',
        ...values
    }))
        result.set(key, value);
    for (let i = 0; i < imageCount; i++) result.set(`image_${i}`, new File([png], `${i}.png`, { type: 'image/png' }));
    return result;
}

function request(endpoint, body, headers = {}, method = 'POST') {
    return new Request(`http://127.0.0.1:3000/api/${endpoint}`, {
        method,
        headers: { ...baseHeaders, ...headers },
        body
    });
}

async function expectImageError(body, status = 400, headers = {}) {
    const response = await imagesRoute.POST(request('images', body, headers));
    assert.equal(response.status, status);
    assert.equal(calls.length, 0, 'invalid input must never reach the upstream client');
    return response.json();
}

test('all mutations reject missing password headers before consuming their bodies', async () => {
    process.env.APP_PASSWORD = 'test-password';
    for (const [endpoint, handler, method, body, headers] of [
        ['images', imagesRoute.POST, 'POST', form(), {}],
        ['config', configRoute.PUT, 'PUT', '{"apiKey":"fake"}', { 'Content-Type': 'application/json' }],
        ['config', configRoute.DELETE, 'DELETE', '{}', { 'Content-Type': 'application/json' }],
        ['image-delete', deletionRoute.POST, 'POST', '{"filenames":[]}', { 'Content-Type': 'application/json' }]
    ]) {
        const incoming = request(endpoint, body, headers, method);
        const response = await handler(incoming);
        assert.equal(response.status, 401);
        assert.equal((await response.json()).code, 'invalid_password');
        assert.equal(incoming.bodyUsed, false);
    }
    const hash = crypto.createHash('sha256').update('test-password').digest('hex');
    const response = await imagesRoute.POST(request('images', form(), { 'X-Workbench-Password': hash }));
    assert.equal(response.status, 200);
});

test('origin and the generation gate reject requests before reading multipart data', async () => {
    let incoming = request('images', form(), { origin: 'https://other.invalid' });
    assert.equal((await imagesRoute.POST(incoming)).status, 403);
    assert.equal(incoming.bodyUsed, false);
    const release = imageTaskGate.acquire();
    try {
        incoming = request('images', form());
        assert.equal((await imagesRoute.POST(incoming)).status, 409);
        assert.equal(incoming.bodyUsed, false);
    } finally {
        release();
    }
});

test('multipart rejects unsupported content types and malformed boundaries safely', async () => {
    assert.equal(
        (await expectImageError('{}', 415, { 'Content-Type': 'application/json' })).code,
        'unsupported_media_type'
    );
    assert.equal(
        (await expectImageError('broken', 400, { 'Content-Type': 'multipart/form-data; boundary=test' })).code,
        'invalid_request'
    );
    await expectImageError('broken', 400, { 'Content-Type': 'multipart/form-data' });
});

test('the actual streamed body limit is enforced even with a false content-length', async () => {
    let cancelled = false;
    let remaining = MAX_IMAGE_UPLOAD_BYTES + 1;
    const stream = new ReadableStream({
        pull(controller) {
            const length = Math.min(1024 * 1024, remaining);
            controller.enqueue(new Uint8Array(length));
            remaining -= length;
            if (remaining === 0) controller.close();
        },
        cancel() {
            cancelled = true;
        }
    });
    const incoming = new Request('http://127.0.0.1:3000/api/images', {
        method: 'POST',
        headers: { ...baseHeaders, 'Content-Type': 'multipart/form-data; boundary=test', 'Content-Length': '1' },
        body: stream,
        duplex: 'half'
    });
    const response = await imagesRoute.POST(incoming);
    assert.equal(response.status, 413);
    assert.equal((await response.json()).code, 'payload_too_large');
    assert.equal(calls.length, 0);
    assert.ok(cancelled || remaining === 0);
    const release = imageTaskGate.acquire();
    assert.equal(typeof release, 'function');
    release();
});

test('invalid scalar, duplicate, size and model-specific parameters never reach OpenAI', async () => {
    for (const values of [
        { mode: 'unknown' },
        { model: 'unknown' },
        { prompt: ' ' },
        { prompt: 'x'.repeat(32001) },
        { size: 'garbage' },
        { size: '512x512' },
        { n: '1.5' },
        { n: '11' },
        { n: '2oops' },
        { quality: 'bogus' },
        { background: 'bogus' },
        { moderation: 'bogus' },
        { output_format: 'svg' },
        { model: 'gpt-image-2', quality: 'max' },
        { background: 'transparent', output_format: 'jpeg' },
        { output_compression: '90' },
        { output_format: 'webp', output_compression: '101' },
        { stream: 'yes' },
        { stream: 'true', n: '2' },
        { partial_images: '2' },
        { stream: 'true', partial_images: '4' },
        { unknown: 'value' }
    ])
        await expectImageError(form(values));
    const duplicate = form();
    duplicate.append('prompt', 'second');
    await expectImageError(duplicate);
    const missingMode = form();
    missingMode.delete('mode');
    await expectImageError(missingMode);
});

test('edit requests enforce counts, real image signatures, and PNG masks', async () => {
    await expectImageError(form({ mode: 'edit' }));
    await expectImageError(form({}, 17));
    await expectImageError(form({ mode: 'generate' }, 1));
    for (const file of [
        new File([], 'empty.png', { type: 'image/png' }),
        new File(['text'], 'fake.png', { type: 'image/png' }),
        new File([png], 'wrong.jpg', { type: 'image/jpeg' }),
        new File([png], 'text.txt', { type: 'text/plain' })
    ]) {
        const input = form({}, 1);
        input.set('image_0', file);
        await expectImageError(input);
    }
    const badMask = form({}, 1);
    badMask.set('mask', new File([Uint8Array.from([255, 216, 255])], 'mask.jpg', { type: 'image/jpeg' }));
    await expectImageError(badMask);
    const valid = form({ quality: 'max', size: '1024x1024' }, 16);
    valid.set('mask', new File([png], 'mask.png', { type: 'image/png' }));
    assert.equal((await imagesRoute.POST(request('images', valid))).status, 200);
    assert.equal(calls[0].params.image.length, 16);
});

test('JSON responses declare authoritative storage and filesystem results do not transmit base64', async () => {
    for (const storageMode of ['fs', 'indexeddb']) {
        process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = storageMode;
        const response = await imagesRoute.POST(request('images', form({ n: '2' })));
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.equal(result.storageMode, storageMode);
        assert.equal(result.images.length, 2);
        assert.notEqual(result.images[0].filename, result.images[1].filename);
        for (const image of result.images) {
            assert.equal(image.storageMode, storageMode);
            assert.match(image.filename, /^[a-f0-9-]{36}\.png$/);
            if (storageMode === 'fs') {
                assert.equal(image.b64_json, undefined);
                assert.deepEqual(await fs.readFile(path.join(directory, 'generated-images', image.filename)), png);
                const served = await imageRoute.GET(new Request(`http://127.0.0.1:3000${image.path}`), {
                    params: Promise.resolve({ filename: image.filename })
                });
                assert.equal(served.status, 200);
                assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
            } else {
                assert.equal(image.path, undefined);
                assert.equal(image.b64_json, png.toString('base64'));
            }
        }
    }
});

test('incomplete non-streaming batches preserve successful originals and usage without retrying', async () => {
    let requests = 0;
    globalThis.__routeTestClient.images.generate = async () => {
        requests++;
        return { data: [{ b64_json: png.toString('base64') }, {}, { b64_json: png.toString('base64') }], usage };
    };
    for (const mode of ['fs', 'indexeddb']) {
        process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = mode;
        const response = await imagesRoute.POST(request('images', form({ n: '4' })));
        assert.equal(response.status, 200);
        const data = await response.json();
        assert.equal(data.images.length, 2);
        assert.deepEqual(data.usage, usage);
        assert.equal(data.warning.code, 'partial_response');
        assert.match(data.warning.message, /4 张.*2 张.*未自动重试/);
        for (const image of data.images) {
            assert.equal(image.storageMode, mode);
            if (mode === 'fs') {
                assert.equal(image.b64_json, undefined);
                assert.deepEqual(await fs.readFile(path.join(directory, 'generated-images', image.filename)), png);
            } else assert.equal(image.b64_json, png.toString('base64'));
        }
    }
    assert.equal(requests, 2);
});

test('invalid Base64 between two results never reaches disk or hides the later original', async () => {
    const before = await fs.readdir(path.join(directory, 'generated-images')).catch(() => []);
    const encoded = png.toString('base64');
    let requests = 0;
    globalThis.__routeTestClient.images.generate = async () => {
        requests++;
        return { data: [encoded, 'not!valid', 'Zg=', 'a', 'ab==', encoded].map((b64_json) => ({ b64_json })), usage };
    };
    for (const mode of ['fs', 'indexeddb']) {
        process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = mode;
        const response = await imagesRoute.POST(request('images', form({ n: '6' })));
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.equal(result.warning.code, 'partial_response');
        assert.deepEqual(result.usage, usage);
        assert.equal(result.images.length, 2);
        for (const item of result.images) {
            if (mode === 'fs')
                assert.deepEqual(await fs.readFile(path.join(directory, 'generated-images', item.filename)), png);
            else assert.equal(item.b64_json, encoded);
        }
    }
    assert.equal(requests, 2);
    const after = await fs.readdir(path.join(directory, 'generated-images'));
    assert.equal(after.length, before.length + 2);
});

test('malformed stream frames leave valid completions, usage and a terminal warning', async () => {
    globalThis.__routeTestClient.images.generate = async function* () {
        yield { type: 'image_generation.partial_image', b64_json: 'bad!*' };
        yield { type: 'image_generation.completed', b64_json: '////!' };
        yield { type: 'image_generation.completed', b64_json: png.toString('base64'), usage };
    };
    const response = await imagesRoute.POST(request('images', form({ stream: 'true' })));
    const events = (await response.text())
        .trim()
        .split('\n\n')
        .map((line) => JSON.parse(line.slice(6)));
    assert.deepEqual(
        events.map((event) => event.type),
        ['completed', 'error']
    );
    assert.equal(events[0].b64_json, png.toString('base64'));
    assert.equal(events[1].code, 'partial_response');
    assert.equal(events[1].images[0].filename, events[0].filename);
    assert.equal(events[1].images[0].b64_json, undefined);
    assert.deepEqual(events[1].usage, usage);
});

test('a batch without any complete image still returns an explicit upstream error', async () => {
    globalThis.__routeTestClient.images.generate = async () => ({ data: [{}, { b64_json: '' }], usage });
    const response = await imagesRoute.POST(request('images', form({ n: '2' })));
    assert.equal(response.status, 502);
    assert.equal((await response.json()).code, 'empty_response');
    globalThis.__routeTestClient.images.generate = async () => ({
        data: [{ b64_json: 'YQ=*' }, { b64_json: 'a' }],
        usage
    });
    const malformed = await imagesRoute.POST(request('images', form({ n: '2' })));
    assert.equal(malformed.status, 502);
    assert.equal((await malformed.json()).code, 'empty_response');
});

test('partial disk failure preserves all generated images and usage and removes the incomplete file', async (t) => {
    process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = 'fs';
    const open = fs.open.bind(fs);
    let opens = 0;
    let failedPath;
    t.mock.method(fs, 'open', async (...args) => {
        const handle = await open(...args);
        if (++opens === 2) {
            failedPath = args[0];
            const write = handle.writeFile.bind(handle);
            t.mock.method(handle, 'writeFile', async (bytes) => {
                await write(bytes.subarray(0, 8));
                throw Object.assign(new Error('private disk error'), { code: 'ENOSPC' });
            });
        }
        return handle;
    });
    const response = await imagesRoute.POST(request('images', form({ n: '3' })));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.usage, usage);
    assert.equal(result.storageMode, 'fs');
    assert.deepEqual(
        result.images.map((image) => image.storageMode),
        ['fs', 'indexeddb', 'fs']
    );
    const fallback = result.images[1];
    assert.equal(fallback.warning.code, 'filesystem_save_failed');
    assert.equal(fallback.b64_json, png.toString('base64'));
    assert.equal(fallback.path, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private disk error/);
    await assert.rejects(fs.access(failedPath), { code: 'ENOENT' });
    for (const image of [result.images[0], result.images[2]]) {
        assert.deepEqual(await fs.readFile(path.join(directory, 'generated-images', image.filename)), png);
        assert.equal(image.b64_json, undefined);
    }
});

test('directory failure falls back in SSE completed and keeps warning metadata without repeated pixels', async (t) => {
    process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = 'fs';
    t.mock.method(fs, 'mkdir', async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
    });
    const response = await imagesRoute.POST(request('images', form({ stream: 'true' })));
    const events = (await response.text())
        .trim()
        .split('\n\n')
        .map((line) => JSON.parse(line.slice(6)));
    const completed = events.find((event) => event.type === 'completed');
    const done = events.find((event) => event.type === 'done');
    assert.equal(completed.storageMode, 'indexeddb');
    assert.equal(completed.b64_json, png.toString('base64'));
    assert.equal(completed.warning.code, 'filesystem_save_failed');
    assert.equal(done.storageMode, 'fs');
    assert.equal(done.images[0].storageMode, 'indexeddb');
    assert.deepEqual(done.images[0].warning, completed.warning);
    assert.equal(done.images[0].b64_json, undefined);
    assert.deepEqual(done.usage, usage);
});

test('full decoding rejects header-only and truncated images and validates mask dimensions before OpenAI', async () => {
    for (const contents of [png.subarray(0, 8), png.subarray(0, 60)]) {
        const input = form({}, 1);
        input.set('image_0', new File([contents], 'truncated.png', { type: 'image/png' }));
        await expectImageError(input);
    }
    // The tiny validation output must still reject damage late in the compressed pixel stream.
    const pixels = crypto.randomBytes(256 * 256 * 3);
    for (const format of ['png', 'jpeg', 'webp']) {
        const full = await sharp(pixels, { raw: { width: 256, height: 256, channels: 3 } })
            .toFormat(format)
            .toBuffer();
        const input = form({}, 1);
        input.set(
            'image_0',
            new File([full.subarray(0, Math.floor(full.length * 0.7))], `truncated.${format}`, {
                type: `image/${format}`
            })
        );
        await expectImageError(input);
    }
    const mask = await sharp({ create: { width: 3, height: 3, channels: 4, background: '#00000000' } })
        .png()
        .toBuffer();
    const input = form({}, 1);
    input.set('mask', new File([mask], 'mask.png', { type: 'image/png' }));
    assert.match((await expectImageError(input)).error, /尺寸/);
});

test('valid JPEG, WebP, PNG and oriented image dimensions pass without rewriting uploads', async () => {
    for (const [format, mime, options] of [
        ['jpeg', 'image/jpeg', { progressive: true }],
        ['webp', 'image/webp', { lossless: true }],
        ['png', 'image/png', { palette: true }]
    ]) {
        const contents = await sharp(png).toFormat(format, options).toBuffer();
        const input = form({}, 1);
        input.set('image_0', new File([contents], `reference.${format}`, { type: mime }));
        assert.equal((await imagesRoute.POST(request('images', input))).status, 200);
        assert.deepEqual(Buffer.from(await calls.at(-1).params.image[0].arrayBuffer()), contents);
    }
    const oriented = await sharp(png).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const mask = await sharp({ create: { width: 3, height: 2, channels: 4, background: '#00000000' } })
        .png()
        .toBuffer();
    const input = form({}, 1);
    input.set('image_0', new File([oriented], 'rotated.jpg', { type: 'image/jpeg' }));
    input.set('mask', new File([mask], 'mask.png', { type: 'image/png' }));
    assert.equal((await imagesRoute.POST(request('images', input))).status, 200);
});

test('the task deadline includes stalled uploads and holds the gate until body cancellation settles', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const started = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const cancellationFinished = Promise.withResolvers();
    const body = new ReadableStream({
        pull() {
            started.resolve();
        },
        cancel() {
            cancelled.resolve();
            return cancellationFinished.promise;
        }
    });
    const pending = imagesRoute.POST(
        new Request('http://127.0.0.1:3000/api/images', {
            method: 'POST',
            headers: { ...baseHeaders, 'Content-Type': 'multipart/form-data; boundary=test' },
            body,
            duplex: 'half'
        })
    );
    await started.promise;
    t.mock.timers.tick(IMAGE_TASK_TIMEOUT_MS);
    await cancelled.promise;
    assert.equal(imageTaskGate.acquire(), undefined);
    assert.equal(calls.length, 0);
    cancellationFinished.resolve();
    const response = await pending;
    assert.equal(response.status, 504);
    assert.equal((await response.json()).code, 'timeout');
    imageTaskGate.acquire()();
});

test('a stalled stream times out after completed, preserving its metadata and usage until upstream settles', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const waiting = Promise.withResolvers();
    const upstreamFinished = Promise.withResolvers();
    let aborted = false;
    globalThis.__routeTestClient.images.generate = async (_params, options) => {
        options.signal.addEventListener(
            'abort',
            () => {
                aborted = true;
            },
            { once: true }
        );
        return (async function* () {
            yield { type: 'image_generation.completed', b64_json: png.toString('base64'), usage };
            waiting.resolve();
            await upstreamFinished.promise;
        })();
    };
    const response = await imagesRoute.POST(request('images', form({ stream: 'true' })));
    const reader = response.body.getReader();
    const completed = JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    await waiting.promise;
    t.mock.timers.tick(IMAGE_TASK_TIMEOUT_MS);
    const error = JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'timeout');
    assert.equal(error.images[0].filename, completed.filename);
    assert.equal(error.images[0].b64_json, undefined);
    assert.deepEqual(error.usage, usage);
    assert.equal(aborted, true);
    assert.equal(imageTaskGate.acquire(), undefined);
    upstreamFinished.resolve();
    await new Promise(setImmediate);
    assert.equal((await reader.read()).done, true);
    imageTaskGate.acquire()();
});

test(
    'a real HTTP client disconnect aborts the SDK upstream connection and releases the route lease',
    { timeout: 5000 },
    async () => {
        const upstreamClosed = Promise.withResolvers();
        const downstreamClosed = Promise.withResolvers();
        const served = Promise.withResolvers();
        const upstream = http.createServer((incoming, outgoing) => {
            incoming.resume();
            incoming.on('end', () => {
                outgoing.writeHead(200, { 'Content-Type': 'text/event-stream' });
                outgoing.write(
                    `data: ${JSON.stringify({ type: 'image_generation.partial_image', partial_image_index: 0, b64_json: png.toString('base64') })}\n\n`
                );
                outgoing.on('close', upstreamClosed.resolve);
            });
        });
        const downstream = http.createServer(async (incoming, outgoing) => {
            const abort = new AbortController();
            outgoing.on('close', () => {
                if (!outgoing.writableEnded) abort.abort();
                downstreamClosed.resolve();
            });
            try {
                // Adapter only: the actual route, task gate, SDK and TCP connections are exercised below.
                const routeRequest = new Request('http://127.0.0.1:3000/api/images', {
                    method: 'POST',
                    headers: { ...incoming.headers, ...baseHeaders },
                    body: Readable.toWeb(incoming),
                    duplex: 'half',
                    signal: abort.signal
                });
                const response = await imagesRoute.POST(routeRequest);
                outgoing.writeHead(response.status, Object.fromEntries(response.headers));
                await pipeline(Readable.fromWeb(response.body), outgoing);
            } catch (error) {
                if (!abort.signal.aborted) served.reject(error);
            } finally {
                served.resolve();
            }
        });
        try {
            await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
            await new Promise((resolve) => downstream.listen(0, '127.0.0.1', resolve));
            globalThis.__routeTestClient = new OpenAI({
                apiKey: 'test-only-not-real',
                maxRetries: 0,
                baseURL: `http://127.0.0.1:${upstream.address().port}/v1`
            });
            const abort = new AbortController();
            const response = await fetch(`http://127.0.0.1:${downstream.address().port}`, {
                method: 'POST',
                body: form({ stream: 'true' }),
                signal: abort.signal
            });
            const reader = response.body.getReader();
            assert.match(new TextDecoder().decode((await reader.read()).value), /partial_image/);
            assert.equal(imageTaskGate.acquire(), undefined);
            abort.abort();
            await Promise.all([downstreamClosed.promise, upstreamClosed.promise, served.promise]);
            // The TCP close and the async iterator's finally can run in adjacent microtasks.
            await new Promise(setImmediate);
            imageTaskGate.acquire()();
        } finally {
            for (const server of [downstream, upstream]) {
                server.closeAllConnections();
                await new Promise((resolve) => server.close(resolve));
            }
        }
    }
);

test('SSE sends completed pixels once and done contains metadata and usage only', async () => {
    for (const storageMode of ['fs', 'indexeddb']) {
        process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE = storageMode;
        const response = await imagesRoute.POST(request('images', form({ stream: 'true' })));
        const events = (await response.text())
            .trim()
            .split('\n\n')
            .map((line) => JSON.parse(line.slice(6)));
        assert.deepEqual(
            events.map((event) => event.type),
            ['partial_image', 'completed', 'done']
        );
        assert.equal(events[1].storageMode, storageMode);
        assert.equal(events[1].b64_json, storageMode === 'indexeddb' ? png.toString('base64') : undefined);
        assert.equal(events[2].storageMode, storageMode);
        assert.equal(events[2].images[0].b64_json, undefined);
        assert.equal(events[2].images[0].filename, events[1].filename);
        assert.deepEqual(events[2].usage, usage);
    }
});

test('config status and mutations return server storage mode without disclosing keys', async () => {
    delete process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE;
    process.env.VERCEL = '1';
    assert.deepEqual(await (await configRoute.GET()).json(), {
        configured: false,
        source: 'none',
        storageMode: 'indexeddb'
    });
    const response = await configRoute.PUT(
        request(
            'config',
            JSON.stringify({ apiKey: 'test-only-not-real' }),
            { 'Content-Type': 'application/json' },
            'PUT'
        )
    );
    assert.deepEqual(await response.json(), { configured: true, source: 'local', storageMode: 'indexeddb' });
    const cleared = await configRoute.DELETE(request('config', '{}', { 'Content-Type': 'application/json' }, 'DELETE'));
    assert.deepEqual(await cleared.json(), { configured: false, source: 'none', storageMode: 'indexeddb' });
});

test('deletion is idempotent and retains explicit per-file failures in a 207 result', async () => {
    await fs.mkdir(path.join(directory, 'generated-images'), { recursive: true });
    await fs.writeFile(path.join(directory, 'generated-images', 'legacy-0.png'), png);
    await fs.mkdir(path.join(directory, 'generated-images', 'blocked.png'));
    const thumbnailDir = path.join(directory, 'generated-images', '.thumbnails');
    await fs.mkdir(thumbnailDir, { recursive: true });
    for (const filename of ['legacy-0.png', 'missing.png', 'blocked.png']) {
        const key = crypto.createHash('sha256').update(filename).digest('hex');
        await fs.writeFile(path.join(thumbnailDir, `${key}.webp`), 'cached thumbnail');
        await fs.writeFile(path.join(thumbnailDir, `${key}.json`), '{}');
    }
    const response = await deletionRoute.POST(
        request(
            'image-delete',
            JSON.stringify({ filenames: ['legacy-0.png', 'missing.png', 'blocked.png', '../secret.png'] }),
            { 'Content-Type': 'application/json' }
        )
    );
    assert.equal(response.status, 207);
    assert.deepEqual(
        (await response.json()).results.map(({ filename, success }) => ({ filename, success })),
        [
            { filename: 'legacy-0.png', success: true },
            { filename: 'missing.png', success: true },
            { filename: 'blocked.png', success: false },
            { filename: '../secret.png', success: false }
        ]
    );
    for (const filename of ['legacy-0.png', 'missing.png']) {
        const key = crypto.createHash('sha256').update(filename).digest('hex');
        for (const extension of ['webp', 'json'])
            await assert.rejects(fs.access(path.join(thumbnailDir, `${key}.${extension}`)), { code: 'ENOENT' });
    }
    await fs.access(path.join(thumbnailDir, `${crypto.createHash('sha256').update('blocked.png').digest('hex')}.webp`));
    const retry = await deletionRoute.POST(
        request('image-delete', JSON.stringify({ filenames: ['legacy-0.png', 'missing.png'] }), {
            'Content-Type': 'application/json'
        })
    );
    assert.equal(retry.status, 200);
});

test('originals stream in bounded chunks and close the file on EOF, reader cancellation or request abort', async (t) => {
    const folder = path.join(directory, 'generated-images');
    await fs.mkdir(folder, { recursive: true });
    const filename = 'bounded.png';
    const filepath = path.join(folder, filename);
    const original = crypto.randomBytes(1024 * 1024 + 1);
    await fs.writeFile(filepath, original);
    const open = fs.open.bind(fs);
    const handles = [];
    t.mock.method(fs, 'open', async (...args) => {
        const file = await open(...args);
        if (args[0] === filepath) handles.push(file);
        return file;
    });
    const serve = (name, signal) =>
        imageRoute.GET(new Request('http://127.0.0.1:3000/api/image/' + name, { signal }), {
            params: Promise.resolve({ filename: name })
        });
    const response = await serve(filename);
    assert.equal(response.headers.get('content-length'), String(original.length));
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('cache-control'), 'private, no-cache');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const chunks = [];
    for await (const chunk of response.body) {
        assert.ok(chunk.byteLength <= 64 * 1024);
        chunks.push(chunk);
    }
    assert.deepEqual(Buffer.concat(chunks), original);
    const reader = (await serve(filename)).body.getReader();
    await reader.read();
    await reader.cancel();
    const controller = new AbortController();
    const interrupted = await serve(filename, controller.signal);
    controller.abort();
    await assert.rejects(interrupted.arrayBuffer(), { name: 'AbortError' });
    assert.equal(handles.length, 3);
    for (let n = 0; n < 50 && handles.some((handle) => handle.fd !== -1); n++)
        await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(handles.every((handle) => handle.fd === -1));
    assert.equal((await serve('absent.png')).status, 404);
    await fs.mkdir(path.join(folder, 'directory.png'));
    assert.equal((await serve('directory.png')).status, 404);
});

test('image serving rejects nested paths and Windows alternate streams', async () => {
    for (const filename of ['nested/file.png', 'nested\\file.png', 'image.png:secret', '../secret.png']) {
        const response = await imageRoute.GET(new Request('http://127.0.0.1:3000/api/image/test'), {
            params: Promise.resolve({ filename })
        });
        assert.equal(response.status, 400);
    }
});
