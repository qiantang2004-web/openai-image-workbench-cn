import { readImageBlob } from '../src/lib/image-response.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const messages = { unavailable: 'unavailable', tooLarge: 'too large' };

test('reading an original preserves exact bytes and MIME at the limit', async () => {
    const bytes = Uint8Array.of(255, 0, 5, 24);
    const response = new Response(bytes, { headers: { 'Content-Type': 'image/webp', 'Content-Length': '4' } });
    const result = await readImageBlob(response, 4, messages);
    assert.equal(result.type, 'image/webp');
    assert.deepEqual(new Uint8Array(await result.arrayBuffer()), bytes);
});

test('unknown or understated lengths still cancel an oversized original mid-stream', async () => {
    for (const length of [undefined, '1', 'bad']) {
        let cancelled = false;
        let reads = 0;
        const source = new ReadableStream({
            pull(controller) {
                reads++;
                controller.enqueue(Uint8Array.of(1, 2, 3));
            },
            cancel() {
                cancelled = true;
            }
        });
        const response = new Response(source, { headers: length ? { 'Content-Length': length } : {} });
        await assert.rejects(readImageBlob(response, 5, messages), /too large/);
        assert.equal(cancelled, true);
        assert.ok(reads <= 4);
    }
});

test('error responses and declared oversize are rejected without reading the body', async () => {
    for (const status of [200, 404]) {
        let cancelled = false;
        const source = new ReadableStream(
            {
                pull() {
                    assert.fail('unexpected read');
                },
                cancel() {
                    cancelled = true;
                }
            },
            { highWaterMark: 0 }
        );
        const response = new Response(source, { status, headers: { 'Content-Length': '6' } });
        await assert.rejects(readImageBlob(response, 5, messages), status === 200 ? /too large/ : /unavailable/);
        assert.equal(cancelled, true);
    }
    await assert.rejects(readImageBlob(new Response(null), 5, messages), /unavailable/);
});

test('an interrupted response never returns an incomplete Blob', async () => {
    const response = new Response(
        new ReadableStream({
            start(controller) {
                controller.enqueue(Uint8Array.of(1));
            },
            pull(controller) {
                controller.error(new DOMException('cancelled', 'AbortError'));
            }
        })
    );
    await assert.rejects(readImageBlob(response, 5, messages), { name: 'AbortError' });
});
