import { OpenAIConfigStore } from './config-store.ts';
import { mapImageError } from './image-errors.ts';
import { ImageTaskGate } from './image-task.ts';
import { createOpenAIClient } from './openai-client.ts';
import { assertAppPassword, assertWorkbenchOrigin, readLimitedJson } from './request-security.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

async function fixture(t, envApiKey = 'test-env-secret') {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-config-test-'));
    const filePath = path.join(directory, 'openai-config.json');
    const gate = new ImageTaskGate();
    const options = { filePath, envApiKey: () => envApiKey, gate };
    t.after(async () => {
        await fs.unlink(filePath).catch(() => undefined);
        await fs.rmdir(filePath).catch(() => undefined);
        await fs.rmdir(directory);
    });
    return { directory, filePath, gate, options, store: new OpenAIConfigStore(options) };
}

function hasSafeError(code, status, secrets = []) {
    return (error) => {
        const mapped = mapImageError(error);
        assert.equal(mapped.code, code);
        assert.equal(mapped.status, status);
        for (const secret of secrets) assert.equal(JSON.stringify(mapped).includes(secret), false);
        return true;
    };
}

test('local save/replace is immediately readable; clear falls back to env without disclosing credentials', async (t) => {
    const { store, filePath } = await fixture(t);
    assert.deepEqual(await store.status(), { configured: true, source: 'env' });
    assert.equal((await createOpenAIClient(store)).apiKey, 'test-env-secret');
    assert.deepEqual(await store.save('test-local-first'), { configured: true, source: 'local' });
    assert.deepEqual(await store.status(), { configured: true, source: 'local' });
    assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), { version: 1, apiKey: 'test-local-first' });
    assert.equal((await createOpenAIClient(store)).apiKey, 'test-local-first');
    await store.save('test-local-second');
    assert.equal((await createOpenAIClient(store)).apiKey, 'test-local-second');
    assert.deepEqual(await store.clear(), { configured: true, source: 'env' });
    assert.equal((await createOpenAIClient(store)).apiKey, 'test-env-secret');
    assert.deepEqual(await store.clear(), { configured: true, source: 'env' });
});

test('no local or environment key reports none and remains safe after clear', async (t) => {
    const { store } = await fixture(t, '  ');
    assert.deepEqual(await store.status(), { configured: false, source: 'none' });
    assert.equal(await createOpenAIClient(store), undefined);
    await store.save('test-local-secret');
    assert.deepEqual(await store.clear(), { configured: false, source: 'none' });
});

test('a failed atomic replacement preserves the previous key and removes its temporary file', async (t) => {
    const { store, options, directory, filePath } = await fixture(t);
    await store.save('test-original-secret');
    const failingStore = new OpenAIConfigStore({
        ...options,
        rename: async () => {
            throw new Error(`test-new-secret ${filePath}`);
        }
    });
    await assert.rejects(
        failingStore.save('test-new-secret'),
        hasSafeError('config_write_failed', 500, ['test-new-secret', filePath])
    );
    assert.equal((await createOpenAIClient(store)).apiKey, 'test-original-secret');
    assert.deepEqual(await fs.readdir(directory), ['openai-config.json']);
    // Failure must also release the gate.
    await store.save('test-after-failure');
});

test('damaged, oversized or unreadable local configuration never silently falls back to env', async (t) => {
    const { store, filePath } = await fixture(t);
    for (const content of [
        '{"apiKey":"test-private-broken',
        JSON.stringify({ version: 1, apiKey: 'test-private-broken', baseURL: 'https://unexpected.invalid' }),
        JSON.stringify({ version: 1, apiKey: ' ' }),
        'x'.repeat(8193)
    ]) {
        await fs.writeFile(filePath, content);
        await assert.rejects(
            store.status(),
            hasSafeError('config_read_failed', 500, ['test-private-broken', filePath, content])
        );
    }
    await fs.unlink(filePath);
    await fs.mkdir(filePath);
    await assert.rejects(store.status(), hasSafeError('config_read_failed', 500, [filePath]));
    await fs.rmdir(filePath);
    await store.save('test-recovered');
    assert.deepEqual(await store.status(), { configured: true, source: 'local' });
});

test(
    'configuration mutations share the generation gate, including the full atomic write',
    { timeout: 3000 },
    async (t) => {
        const { store, gate, options } = await fixture(t);
        const releaseGeneration = gate.acquire();
        await assert.rejects(store.save('test-busy'), hasSafeError('busy', 409));
        await assert.rejects(store.clear(), hasSafeError('busy', 409));
        releaseGeneration();
        const started = Promise.withResolvers();
        const finish = Promise.withResolvers();
        const delayedStore = new OpenAIConfigStore({
            ...options,
            rename: async (...args) => {
                started.resolve();
                await finish.promise;
                await fs.rename(...args);
            }
        });
        const saving = delayedStore.save('test-delayed');
        try {
            await started.promise;
            assert.equal(gate.acquire(), undefined);
            await assert.rejects(store.save('test-racing'), hasSafeError('busy', 409));
            await assert.rejects(store.clear(), hasSafeError('busy', 409));
            assert.deepEqual(await store.status(), { configured: true, source: 'env' });
        } finally {
            finish.resolve();
            await saving;
        }
        const releaseAfterSave = gate.acquire();
        assert.equal(typeof releaseAfterSave, 'function');
        releaseAfterSave();
        assert.equal((await createOpenAIClient(store)).apiKey, 'test-delayed');
    }
);

test('clients always use the official API with no retries, for both environment and local keys', async (t) => {
    const { store } = await fixture(t);
    const previousLegacyURL = process.env.OPENAI_API_BASE_URL;
    const previousSDKURL = process.env.OPENAI_BASE_URL;
    process.env.OPENAI_API_BASE_URL = 'http://legacy.invalid/v1';
    process.env.OPENAI_BASE_URL = 'http://sdk-override.invalid/v1';
    try {
        for (const source of ['env', 'local']) {
            if (source === 'local') await store.save('test-local-official-only');
            const client = await createOpenAIClient(store);
            assert.equal(client.baseURL, 'https://api.openai.com/v1');
            assert.equal(client.maxRetries, 0);
        }
    } finally {
        if (previousLegacyURL === undefined) delete process.env.OPENAI_API_BASE_URL;
        else process.env.OPENAI_API_BASE_URL = previousLegacyURL;
        if (previousSDKURL === undefined) delete process.env.OPENAI_BASE_URL;
        else process.env.OPENAI_BASE_URL = previousSDKURL;
    }
});

test('mutations require an exact loopback host/origin pair and reject cross-site and DNS-rebinding hosts', () => {
    const request = (headers) => new Request('http://127.0.0.1:3000/api/config', { method: 'PUT', headers });
    for (const host of ['127.0.0.1:3000', 'localhost:3000', '[::1]:3000']) {
        assert.doesNotThrow(() =>
            assertWorkbenchOrigin(request({ host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }))
        );
    }
    const invalidHeaders = [
        { host: '127.0.0.1:3000' },
        { host: '127.0.0.1:3000', origin: 'null' },
        { host: '127.0.0.1:3000', origin: 'https://attacker.invalid' },
        { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3001' },
        { host: '127.0.0.1:3000', origin: 'https://127.0.0.1:3000' },
        { host: 'attacker.invalid:3000', origin: 'http://attacker.invalid:3000' },
        { host: 'localhost.attacker.invalid:3000', origin: 'http://localhost.attacker.invalid:3000' },
        { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'cross-site' },
        { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-site' }
    ];
    for (const headers of invalidHeaders) {
        assert.throws(() => assertWorkbenchOrigin(request(headers)), hasSafeError('invalid_origin', 403));
    }
});

test('an HTTPS deployment accepts only its configured host and origin through the HTTP upstream', () => {
    const host = '[2001:db8::24]';
    const origin = `https://${host}`;
    const request = (headers = {}) =>
        new Request('http://127.0.0.1:3100/api/config', {
            method: 'PUT',
            headers: { host, origin, 'sec-fetch-site': 'same-origin', ...headers }
        });
    const invalidOrigin = hasSafeError('invalid_origin', 403);
    assert.throws(() => assertWorkbenchOrigin(request()), invalidOrigin);
    assert.doesNotThrow(() => assertWorkbenchOrigin(request(), origin));

    for (const headers of [
        { origin: `http://${host}` },
        { origin: 'null' },
        { origin: 'https://other.invalid' },
        { 'sec-fetch-site': 'cross-site' },
        { host: 'other.invalid', 'x-forwarded-host': host, 'x-forwarded-proto': 'https' },
        { host: '127.0.0.1:3100', origin: 'http://127.0.0.1:3100' }
    ]) {
        assert.throws(() => assertWorkbenchOrigin(request(headers), origin), invalidOrigin);
    }
    for (const invalid of ['', `http://${host}`, `${origin}/`, `${origin}?x=1`, `https://user@${host}`]) {
        assert.throws(() => assertWorkbenchOrigin(request(), invalid), invalidOrigin);
    }
});

test('password failures retain the distinct code and never expose the supplied hash or password', () => {
    const password = 'test-access-password';
    const hash = crypto.createHash('sha256').update(password).digest('hex');
    assert.doesNotThrow(() => assertAppPassword(hash, password));
    assert.doesNotThrow(() => assertAppPassword(undefined, ''));
    for (const value of [undefined, password, 'a'.repeat(64), 'x'.repeat(64)]) {
        assert.throws(
            () => assertAppPassword(value, password),
            hasSafeError('invalid_password', 401, [password, hash])
        );
    }
});

test('JSON parsing limits the actual body even without a trustworthy content-length and hides malformed input', async () => {
    const request = (body, headers = {}) =>
        new Request('http://127.0.0.1:3000/api/config', {
            method: 'PUT',
            body,
            headers: { 'Content-Type': 'application/json', ...headers }
        });
    assert.deepEqual(await readLimitedJson(request('{"apiKey":"test-key"}')), { apiKey: 'test-key' });
    await assert.rejects(
        readLimitedJson(request('{"apiKey":"test-secret-malformed')),
        hasSafeError('invalid_config', 400, ['test-secret-malformed'])
    );
    for (const body of ['null', '[]', '"test-secret"']) {
        await assert.rejects(readLimitedJson(request(body)), hasSafeError('invalid_config', 400, ['test-secret']));
    }
    await assert.rejects(
        readLimitedJson(request('{}', { 'Content-Type': 'text/plain' })),
        hasSafeError('unsupported_media_type', 415)
    );
    await assert.rejects(
        readLimitedJson(request('x'.repeat(8193), { 'Content-Length': '1' })),
        hasSafeError('payload_too_large', 413)
    );
    await assert.rejects(
        readLimitedJson(request('{}', { 'Content-Length': '8193' })),
        hasSafeError('payload_too_large', 413)
    );
});

test('invalid key input never reaches disk or appears in a validation error', async (t) => {
    const { store, directory } = await fixture(t);
    for (const value of [undefined, '', 'test-secret\r\ninjected', 'test secret', 'x'.repeat(4097)]) {
        await assert.rejects(
            store.save(value),
            hasSafeError('invalid_config', 400, ['test-secret', 'injected', 'test secret'])
        );
    }
    assert.deepEqual(await fs.readdir(directory), []);
});
