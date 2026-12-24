import { OpenAIConfigStore } from './config-store.ts';
import { ImageRequestError, mapImageError } from './image-errors.ts';
import {
    createImageTaskDeadline,
    createManagedImageStream,
    IMAGE_TASK_TIMEOUT_MS,
    ImageTaskGate
} from './image-task.ts';
import { createOpenAIClient } from './openai-client.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const deferred = () => Promise.withResolvers();

test('API errors distinguish credentials, permission, quota and rate limits without exposing upstream text', () => {
    const cases = [
        [{ status: 401 }, 401, 'invalid_api_key'],
        [{ status: 403 }, 403, 'permission_denied'],
        [{ status: 429, code: 'insufficient_quota' }, 429, 'insufficient_quota'],
        [{ status: 429, code: 'credit_balance_exhausted' }, 429, 'insufficient_quota'],
        [{ status: 429, error: { type: 'insufficient_quota' } }, 429, 'insufficient_quota'],
        [{ status: 429, code: 'rate_limit_exceeded' }, 429, 'rate_limit'],
        [{ status: 404 }, 404, 'model_unavailable'],
        [{ status: 503 }, 502, 'upstream_error'],
        [{ name: 'APIConnectionTimeoutError' }, 504, 'timeout'],
        [{ name: 'APIUserAbortError' }, 499, 'cancelled'],
        [{ status: 400 }, 400, 'invalid_request'],
        [{}, 500, 'generation_failed']
    ];
    for (const [input, status, code] of cases) {
        const result = mapImageError({ ...input, message: 'private-prompt sk-secret-token customer-data' });
        assert.equal(result.status, status);
        assert.equal(result.code, code);
        assert.doesNotMatch(JSON.stringify(result), /private-prompt|sk-secret-token|customer-data/);
    }
    assert.equal(mapImageError(new ImageRequestError(401, 'invalid_password', '密码错误')).code, 'invalid_password');
});

test('missing key is safe and configured clients disable automatic retries', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-empty-config-test-'));
    let envApiKey;
    const store = new OpenAIConfigStore({
        filePath: path.join(directory, 'openai-config.json'),
        envApiKey: () => envApiKey
    });
    try {
        assert.equal((await store.status()).configured, false);
        assert.equal(await createOpenAIClient(store), undefined);
        envApiKey = '   ';
        assert.equal((await store.status()).configured, false);
        envApiKey = 'unit-test-placeholder';
        assert.equal((await store.status()).configured, true);
        assert.equal((await createOpenAIClient(store)).maxRetries, 0);
    } finally {
        await fs.rmdir(directory);
    }
});

test('one task at a time; an old release cannot unlock a newer task', () => {
    const gate = new ImageTaskGate();
    const first = gate.acquire();
    assert.equal(typeof first, 'function');
    assert.equal(gate.acquire(), undefined);
    first();
    const second = gate.acquire();
    first();
    assert.equal(gate.acquire(), undefined);
    second();
    gate.acquire()();
});

function managedFixture(source, overrides = {}) {
    const gate = new ImageTaskGate();
    const release = gate.acquire();
    const released = deferred();
    const signal = new AbortController();
    let abortCalls = 0;
    const stream = createManagedImageStream({
        source,
        signal: signal.signal,
        abort: () => {
            abortCalls += 1;
        },
        release: () => {
            release();
            released.resolve();
        },
        onEvent: async (event, emit) => emit(event),
        onComplete: (emit) => emit({ type: 'done' }),
        onError: (error, emit) => emit({ type: 'error', ...mapImageError(error) }),
        ...overrides
    });
    return { gate, stream, signal, released: released.promise, abortCalls: () => abortCalls };
}

test('returning the streaming response keeps the lease through final image storage', { timeout: 3000 }, async () => {
    const writeStarted = deferred();
    const writeFinished = deferred();
    const fixture = managedFixture(
        (async function* () {
            yield { type: 'completed' };
        })(),
        {
            onEvent: async (event, emit) => {
                writeStarted.resolve();
                await writeFinished.promise;
                emit(event);
            }
        }
    );
    const response = new Response(fixture.stream);
    await writeStarted.promise;
    assert.equal(fixture.gate.acquire(), undefined);
    writeFinished.resolve();
    assert.match(await response.text(), /completed[\s\S]*done/);
    await fixture.released;
    fixture.gate.acquire()();
});

test('upstream failure emits a safe SSE error and releases the lease', { timeout: 3000 }, async () => {
    const fixture = managedFixture(
        (async function* () {
            yield { type: 'partial_image' };
            throw { status: 403, message: 'private-prompt sk-secret-token' };
        })()
    );
    const body = await new Response(fixture.stream).text();
    assert.match(body, /permission_denied/);
    assert.doesNotMatch(body, /private-prompt|sk-secret-token/);
    await fixture.released;
    fixture.gate.acquire()();
});

for (const cancellation of ['reader', 'request']) {
    test(
        `${cancellation} cancellation aborts upstream but waits for it to settle before releasing`,
        { timeout: 3000 },
        async () => {
            const upstreamFinished = deferred();
            const waiting = deferred();
            const fixture = managedFixture(
                (async function* () {
                    yield { type: 'partial_image' };
                    waiting.resolve();
                    await upstreamFinished.promise;
                })()
            );
            const reader = fixture.stream.getReader();
            await reader.read();
            await waiting.promise;
            let cancellationFinished;
            if (cancellation === 'reader') cancellationFinished = reader.cancel();
            else fixture.signal.abort();
            assert.equal(fixture.abortCalls(), 1);
            assert.equal(fixture.gate.acquire(), undefined);
            upstreamFinished.resolve();
            await cancellationFinished;
            await fixture.released;
            fixture.gate.acquire()();
        }
    );
}

test('deadline during final image storage preserves completed before timeout and waits for upstream return', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const gate = new ImageTaskGate();
    const release = gate.acquire();
    const task = createImageTaskDeadline(new AbortController().signal);
    const started = deferred();
    const written = deferred();
    const returned = deferred();
    const released = deferred();
    const source = {
        [Symbol.asyncIterator]() {
            return {
                next: async () => ({ done: false, value: { type: 'completed' } }),
                return: async () => {
                    await returned.promise;
                    return { done: true };
                }
            };
        }
    };
    const stream = createManagedImageStream({
        source,
        signal: task.signal,
        abort: task.abort,
        release: () => {
            task.dispose();
            release();
            released.resolve();
        },
        onEvent: async (event, emit) => {
            started.resolve();
            await written.promise;
            emit(event);
        },
        onComplete: (emit) => emit({ type: 'done' }),
        onError: (error, emit) => emit({ type: 'error', ...mapImageError(error) })
    });
    await started.promise;
    t.mock.timers.tick(IMAGE_TASK_TIMEOUT_MS);
    assert.equal(task.signal.aborted, true);
    assert.equal(gate.acquire(), undefined);
    written.resolve();
    const body = await new Response(stream).text();
    assert.match(body, /completed[\s\S]*timeout/);
    assert.equal(gate.acquire(), undefined);
    returned.resolve();
    await released.promise;
    gate.acquire()();
});
