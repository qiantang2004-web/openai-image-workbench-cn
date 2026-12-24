import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = fileURLToPath(new URL('../', import.meta.url));
// Exercise the actual task hook and stream parser. This small hook host drives only
// mount/cleanup and observes state writes; it does not replace the task implementation.
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === 'react') return { url: 'task-test:react', shortCircuit: true };
        if (specifier.startsWith('@/')) {
            return nextResolve(pathToFileURL(path.join(repository, 'src', `${specifier.slice(2)}.ts`)).href, context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === 'task-test:react')
            return {
                format: 'module',
                shortCircuit: true,
                source: ['useState', 'useRef', 'useEffect']
                    .map(
                        (name) =>
                            `export function ${name}(...args) { return globalThis.__imageTaskHookHost.${name}(...args); }`
                    )
                    .join('\n')
            };
        return nextLoad(url, context);
    }
});
const { useImageTask } = await import('../src/hooks/use-image-task.ts');
const { createImageRequest } = await import('../src/lib/image-request.ts');
const { ImageDB } = await import('../src/lib/db.ts');
after(() => {
    hooks.deregister();
    delete globalThis.__imageTaskHookHost;
});

const completed = {
    type: 'completed',
    filename: 'finished.png',
    output_format: 'png',
    storageMode: 'indexeddb',
    b64_json: Buffer.from('original image bytes').toString('base64')
};
const usage = { input_tokens_details: { text_tokens: 3, image_tokens: 2 }, output_tokens: 4 };
const request = createImageRequest(
    {
        prompt: 'snapshot',
        model: 'gpt-image-2',
        n: 1,
        size: 'auto',
        quality: 'auto',
        background: 'auto',
        moderation: 'auto',
        output_format: 'png',
        customWidth: 1024,
        customHeight: 1024
    },
    'generate',
    true,
    2
);
const tick = () => new Promise(setImmediate);

function TaskHookHost(t, onResult, options = {}) {
    let mounted = true;
    let lateStateWrites = 0;
    const cleanups = [];
    const errors = [];
    const notices = [];
    const calls = [];
    const state = [];
    let hookIndex = 0;
    let fetchCalls = 0;
    let abortCalls = 0;
    let cancelCalls = 0;
    let controller;
    let closed = false;
    let signal;
    const host = {
        useState(value) {
            const index = hookIndex++;
            if (!(index in state)) state[index] = value;
            return [
                state[index],
                (next) => {
                    if (!mounted) lateStateWrites++;
                    state[index] = typeof next === 'function' ? next(state[index]) : next;
                }
            ];
        },
        useRef(value) {
            const index = hookIndex++;
            state[index] ??= { current: value };
            return state[index];
        },
        useEffect(setup) {
            const index = hookIndex++;
            if (!(index in state)) {
                state[index] = true;
                const cleanup = setup();
                if (cleanup) cleanups.push(cleanup);
            }
        }
    };
    t.mock.method(globalThis, 'fetch', async (_url, fetchOptions) => {
        fetchCalls++;
        closed = false;
        signal = fetchOptions.signal;
        const body = new ReadableStream({
            start(value) {
                controller = value;
            },
            cancel() {
                closed = true;
                cancelCalls++;
                return options.onStreamCancel?.();
            }
        });
        signal.addEventListener(
            'abort',
            () => {
                abortCalls++;
                if (!closed && options.abortStreamOnSignal !== false) {
                    closed = true;
                    controller.error(new DOMException('Request aborted', 'AbortError'));
                }
            },
            { once: true }
        );
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const callbacks = {
        onStart() {},
        async onResult(...args) {
            calls.push(args);
            return (await onResult?.(...args)) ?? { count: args[0].length, shown: true };
        },
        onError: (error) => errors.push(error),
        onNotice: (notice) => notices.push(notice),
        onInvalidPassword() {
            throw new Error('unexpected password callback');
        }
    };
    function TaskSnapshot() {
        hookIndex = 0;
        globalThis.__imageTaskHookHost = host;
        return useImageTask(callbacks);
    }
    const api = TaskSnapshot();
    const running = api.run(options.request ?? request, null);
    return {
        running,
        calls,
        errors,
        notices,
        current: TaskSnapshot,
        cancel: api.cancel,
        fetchCalls: () => fetchCalls,
        abortCalls: () => abortCalls,
        cancelCalls: () => cancelCalls,
        send(event) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        },
        sendBytes(bytes) {
            controller.enqueue(bytes);
        },
        close() {
            if (!closed) {
                closed = true;
                controller.close();
            }
        },
        unmount() {
            mounted = false;
            cleanups.forEach((cleanup) => cleanup());
        },
        lateStateWrites: () => lateStateWrites,
        signal: () => signal
    };
}

test('unmount after completed persists its original bytes and history without updating an unmounted view', async (t) => {
    const store = new ImageDB();
    await store.delete();
    await store.open();
    try {
        const task = TaskHookHost(t, async (images, _usage, _duration, snapshot) => {
            await store.transaction('rw', store.images, store.history, async () => {
                for (const image of images)
                    await store.images.put({
                        filename: image.filename,
                        blob: new Blob([Buffer.from(image.b64_json, 'base64')])
                    });
                await store.history.put({
                    id: 'saved-on-unmount',
                    timestamp: Date.now(),
                    images: images.map((image) => ({ filename: image.filename })),
                    prompt: snapshot.prompt
                });
            });
        });
        task.send(completed);
        await tick();
        task.unmount();
        await task.running;
        assert.equal(task.signal().aborted, true);
        assert.equal(task.calls.length, 1);
        assert.equal(await (await store.images.get(completed.filename)).blob.text(), 'original image bytes');
        assert.equal((await store.history.get('saved-on-unmount')).prompt, 'snapshot');
        assert.deepEqual(task.errors, []);
        assert.equal(task.lateStateWrites(), 0);
    } finally {
        await store.delete();
    }
});

test('unmount while done persistence is pending waits for that attempt without recording a second history entry', async (t) => {
    const started = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const task = TaskHookHost(t, async () => {
        started.resolve();
        await finished.promise;
    });
    task.send(completed);
    task.send({
        type: 'done',
        images: [{ filename: completed.filename, output_format: 'png', storageMode: 'indexeddb' }],
        usage
    });
    await started.promise;
    task.unmount();
    finished.resolve();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.deepEqual(task.calls[0][1], usage);
    assert.deepEqual(task.errors, []);
    assert.equal(task.lateStateWrites(), 0);
});

test('unmount before any completed frame does not create empty history or show cancellation errors', async (t) => {
    const task = TaskHookHost(t);
    await tick();
    task.unmount();
    await task.running;
    assert.equal(task.calls.length, 0);
    assert.deepEqual(task.errors, []);
    assert.equal(task.lateStateWrites(), 0);
});

test('a persistence callback that writes then rejects is never automatically invoked twice', async (t) => {
    const task = TaskHookHost(t, async () => {
        throw new Error('history write failed after image save');
    });
    task.send(completed);
    task.send({ type: 'done', images: [{ filename: completed.filename, storageMode: 'indexeddb' }], usage });
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.errors.length, 1);
    assert.match(task.errors[0], /history write failed/);
});

test('normal completion records pixels, warning and usage once even if done is repeated', async (t) => {
    const task = TaskHookHost(t);
    const warning = { code: 'filesystem_save_failed', message: 'browser fallback' };
    const done = { type: 'done', images: [{ filename: completed.filename, storageMode: 'indexeddb', warning }], usage };
    task.send({ ...completed, warning });
    task.send(done);
    task.send(done);
    task.close();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.deepEqual(task.calls[0][0][0].warning, warning);
    assert.deepEqual(task.calls[0][1], usage);
    assert.deepEqual(task.errors, []);
});

test('a stream split inside CRLF, data fields and Chinese characters keeps the exact completion and usage', async (t) => {
    const task = TaskHookHost(t);
    const warning = { code: 'filesystem_save_failed', message: '原图已转存到浏览器' };
    const payload = JSON.stringify({ ...completed, warning });
    const done = JSON.stringify({
        type: 'done',
        images: [{ filename: completed.filename, storageMode: 'indexeddb' }],
        usage
    });
    const bytes = new TextEncoder().encode(`: ping\r\n\r\ndata:${payload}\r\n\r\ndata: ${done}\r\n\r\n`);
    for (const byte of bytes) task.sendBytes(Uint8Array.of(byte));
    task.close();
    await task.running;
    assert.deepEqual(task.errors, []);
    assert.equal(task.calls.length, 1);
    assert.deepEqual(task.calls[0][0][0].warning, warning);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.deepEqual(task.calls[0][1], usage);
});

test('missing and repeated completions do not discard later originals or report the error twice', async (t) => {
    const task = TaskHookHost(t);
    const last = { ...completed, filename: 'last.png' };
    task.send(completed);
    task.send({ ...completed, filename: 'bad.png', b64_json: '' });
    task.send({ ...completed, b64_json: 'ZHVwbGljYXRl' });
    task.send(last);
    task.send({ type: 'done', images: [completed, last], usage });
    task.close();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.deepEqual(task.calls[0][0], [completed, last]);
    assert.deepEqual(task.calls[0][1], usage);
    assert.equal(task.fetchCalls(), 1);
    assert.equal(task.errors.length, 1);
    assert.match(task.errors[0], /已保留完成的 2 张图片.*缺失或重复/);
});

test('a background result still reports a filesystem fallback when an older work is selected', async (t) => {
    const task = TaskHookHost(t, async () => ({ count: 1, shown: false }));
    const warning = { code: 'filesystem_save_failed', message: '原图已转存到浏览器。' };
    task.send({ ...completed, warning });
    task.send({ type: 'done', images: [{ filename: completed.filename, storageMode: 'indexeddb' }], usage });
    task.close();
    await task.running;
    assert.deepEqual(task.errors, []);
    assert.match(task.notices[0], /已加入最近创作.*原图已转存到浏览器/);
});

test('mismatched done metadata never replaces a completed image with an unavailable one', async (t) => {
    const task = TaskHookHost(t);
    task.send(completed);
    task.send({ type: 'done', images: [{ filename: 'unknown.png', storageMode: 'indexeddb' }], usage });
    task.close();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0][0].filename, completed.filename);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.deepEqual(task.calls[0][1], usage);
    assert.match(task.errors[0], /已保留完成的 1 张图片/);
});

test('invalid stream JSON after a completion preserves it and does not disclose response contents', async (t) => {
    const task = TaskHookHost(t);
    task.send(completed);
    task.sendBytes(new TextEncoder().encode('data: raw-private-broken-chunk\n\n'));
    task.close();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.match(task.errors[0], /已保留完成的 1 张图片/);
    assert.doesNotMatch(task.errors[0], /raw-private/);
});

test('a terminal timeout preserves completed pixels and the error event usage', async (t) => {
    const task = TaskHookHost(t);
    task.send(completed);
    task.send({ type: 'error', code: 'timeout', error: 'server deadline', usage });
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.deepEqual(task.calls[0][1], usage);
    assert.equal(task.errors.length, 1);
    assert.match(task.errors[0], /已保留完成的 1 张图片/);
    assert.match(task.errors[0], /server deadline/);
});

test('user cancellation without completed images waits for stream cancellation and never creates empty history', async (t) => {
    const cancelled = Promise.withResolvers();
    const task = TaskHookHost(t, undefined, {
        abortStreamOnSignal: false,
        onStreamCancel: () => cancelled.promise
    });
    task.send({ type: 'partial_image', b64_json: 'preview', index: 0 });
    await tick();
    assert.equal(task.current().previews.size, 1);
    task.cancel();
    task.cancel();
    await tick();
    assert.equal(task.signal().aborted, true);
    assert.equal(task.abortCalls(), 1);
    assert.equal(task.cancelCalls(), 1);
    assert.equal(task.current().isLoading, true);
    assert.equal(task.current().isCancelling, true);
    assert.equal(task.current().taskMode, 'generate');
    assert.deepEqual(task.calls, []);
    assert.deepEqual(task.notices, []);
    cancelled.resolve();
    await task.running;
    assert.equal(task.current().isLoading, false);
    assert.equal(task.current().isCancelling, false);
    assert.equal(task.current().taskMode, null);
    assert.equal(task.current().startedAt, null);
    assert.equal(task.current().previews.size, 0);
    assert.deepEqual(task.calls, []);
    assert.deepEqual(task.errors, []);
    assert.deepEqual(task.notices, ['已停止本次请求，未收到完整图片。']);
    task.cancel();
    assert.equal(task.notices.length, 1);
    assert.equal(task.abortCalls(), 1);
});

test('user cancellation preserves completed images once and stays busy until persistence settles', async (t) => {
    const saving = Promise.withResolvers();
    const saved = Promise.withResolvers();
    const task = TaskHookHost(t, async () => {
        saving.resolve();
        await saved.promise;
    });
    task.send(completed);
    task.send(completed);
    await tick();
    task.cancel();
    await saving.promise;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0].length, 1);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.equal(task.calls[0][3], request);
    assert.equal(task.current().isLoading, true);
    assert.equal(task.current().isCancelling, true);
    await task.current().run({ ...request, mode: 'edit' }, null);
    assert.equal(task.fetchCalls(), 1);
    assert.equal(task.current().taskMode, 'generate');
    assert.deepEqual(task.notices, []);
    saved.resolve();
    await task.running;
    assert.equal(task.current().isLoading, false);
    assert.equal(task.current().taskMode, null);
    assert.equal(task.calls.length, 1);
    assert.deepEqual(task.errors, []);
    assert.deepEqual(task.notices, ['已停止本次请求，已保留完成的 1 张图片，可先下载。']);
});

test('cancelling while done is saving reuses that attempt and reports preservation only after it settles', async (t) => {
    const saving = Promise.withResolvers();
    const saved = Promise.withResolvers();
    const task = TaskHookHost(t, async () => {
        saving.resolve();
        await saved.promise;
    });
    const warning = { code: 'filesystem_save_failed', message: 'browser fallback' };
    task.send(completed);
    task.send({ type: 'done', images: [{ filename: completed.filename, storageMode: 'indexeddb', warning }], usage });
    await saving.promise;
    task.cancel();
    task.cancel();
    await tick();
    assert.equal(task.abortCalls(), 1);
    assert.equal(task.current().isLoading, true);
    assert.equal(task.current().isCancelling, true);
    assert.deepEqual(task.notices, []);
    saved.resolve();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.equal(task.calls[0][0][0].b64_json, completed.b64_json);
    assert.deepEqual(task.calls[0][0][0].warning, warning);
    assert.deepEqual(task.calls[0][1], usage);
    assert.deepEqual(task.errors, []);
    assert.equal(task.notices.length, 1);
    assert.equal(task.current().isLoading, false);
});

for (const persistenceStartedBy of ['done', 'cancel']) {
    test(`cancellation exposes persistence errors after ${persistenceStartedBy} and never claims successful preservation`, async (t) => {
        const saving = Promise.withResolvers();
        const saved = Promise.withResolvers();
        const task = TaskHookHost(t, async () => {
            saving.resolve();
            await saved.promise;
        });
        task.send(completed);
        if (persistenceStartedBy === 'done') {
            task.send({ type: 'done', images: [{ filename: completed.filename, storageMode: 'indexeddb' }], usage });
            await saving.promise;
        } else await tick();
        task.cancel();
        await saving.promise;
        saved.reject(new Error('history write failed after image save'));
        await task.running;
        assert.equal(task.calls.length, 1);
        assert.equal(task.errors.length, 1);
        assert.match(task.errors[0], /history write failed after image save/);
        assert.doesNotMatch(task.errors[0], /Request aborted|AbortError/);
        assert.deepEqual(task.notices, []);
        assert.equal(task.current().isLoading, false);
        assert.equal(task.current().isCancelling, false);
    });
}

test('taskMode follows the actual edit snapshot through cancellation and resets before the next task', async (t) => {
    const editRequest = { ...request, mode: 'edit' };
    const task = TaskHookHost(t, undefined, { request: editRequest });
    assert.equal(task.current().taskMode, 'edit');
    await task.current().run(request, null);
    assert.equal(task.fetchCalls(), 1);
    assert.equal(task.current().taskMode, 'edit');
    await tick();
    task.cancel();
    assert.equal(task.current().taskMode, 'edit');
    await task.running;
    assert.equal(task.current().taskMode, null);
    const next = task.current().run(request, null);
    assert.equal(task.current().taskMode, 'generate');
    assert.equal(task.current().isCancelling, false);
    task.close();
    await next;
    assert.equal(task.current().taskMode, null);
});

test('unmount during a user cancellation still saves pixels but suppresses notices and late state writes', async (t) => {
    const saving = Promise.withResolvers();
    const saved = Promise.withResolvers();
    const task = TaskHookHost(t, async () => {
        saving.resolve();
        await saved.promise;
    });
    task.send(completed);
    await tick();
    task.cancel();
    await saving.promise;
    task.unmount();
    saved.resolve();
    await task.running;
    assert.equal(task.calls.length, 1);
    assert.deepEqual(task.errors, []);
    assert.deepEqual(task.notices, []);
    assert.equal(task.lateStateWrites(), 0);
});
