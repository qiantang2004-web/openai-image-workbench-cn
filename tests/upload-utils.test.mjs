import { MAX_IMAGE_PAYLOAD_BYTES, MAX_IMAGE_UPLOAD_BYTES } from '../src/lib/upload-limits.ts';
import { validateImageUploads } from '../src/lib/upload-utils.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const image = (size, type = 'image/png') => ({ name: 'reference.png', type, size });

test('accepts supported reference formats and a PNG mask within the shared request budget', () => {
    assert.equal(validateImageUploads([image(10), image(20, 'image/jpeg'), image(30, 'image/webp')], image(40)), null);
    assert.ok(MAX_IMAGE_PAYLOAD_BYTES < MAX_IMAGE_UPLOAD_BYTES);
});

test('enforces the combined image and mask byte limit, including boundary values', () => {
    assert.equal(validateImageUploads([image(MAX_IMAGE_PAYLOAD_BYTES - 1)], image(1)), null);
    assert.match(validateImageUploads([image(MAX_IMAGE_PAYLOAD_BYTES)], image(1)), /总大小/);
    assert.match(
        validateImageUploads([image(MAX_IMAGE_PAYLOAD_BYTES / 2), image(MAX_IMAGE_PAYLOAD_BYTES / 2 + 1)]),
        /总大小/
    );
});

test('rejects unsupported, empty or invalid mask uploads before submission', () => {
    assert.match(validateImageUploads([image(1, 'image/gif')]), /格式不支持/);
    assert.match(validateImageUploads([image(0)]), /为空/);
    assert.match(validateImageUploads([image(1)], image(1, 'image/jpeg')), /PNG/);
    assert.match(validateImageUploads([image(1)], image(0)), /非空/);
});

test('limits image count without rejecting duplicate filenames or valid distinct files', () => {
    assert.equal(validateImageUploads(Array.from({ length: 16 }, () => image(1))), null);
    assert.match(validateImageUploads(Array.from({ length: 17 }, () => image(1))), /16/);
    assert.match(validateImageUploads([image(1), image(1)], null, 1), /1/);
});
