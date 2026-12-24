import { MAX_IMAGE_UPLOAD_BYTES } from '../upload-limits.ts';
import { ImageRequestError } from './image-errors.ts';
import crypto from 'node:crypto';

/** Allow mutations only from the loopback workbench or its configured HTTPS origin. */
export function assertWorkbenchOrigin(request: Request, publicOrigin = process.env.OPENAPI_PUBLIC_ORIGIN): void {
    const reject = () =>
        new ImageRequestError(403, 'invalid_origin', '请求来源不匹配，请从工作台的访问地址重新打开页面。');
    const host = request.headers.get('host');
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if (!host || !origin || origin === 'null' || (fetchSite && fetchSite !== 'same-origin')) throw reject();
    try {
        if (publicOrigin !== undefined) {
            const configured = new URL(publicOrigin);
            // The private upstream URL can use HTTP. Never derive the public origin from forwarded headers.
            if (
                configured.protocol !== 'https:' ||
                configured.origin !== publicOrigin ||
                origin !== publicOrigin ||
                host.toLowerCase() !== configured.host
            ) {
                throw reject();
            }
            return;
        }
        const target = new URL(request.url);
        const hostUrl = new URL(`${target.protocol}//${host}`);
        const originUrl = new URL(origin);
        if (
            !['http:', 'https:'].includes(target.protocol) ||
            !['127.0.0.1', 'localhost', '[::1]'].includes(hostUrl.hostname) ||
            hostUrl.host.toLowerCase() !== host.toLowerCase() ||
            hostUrl.username ||
            hostUrl.password ||
            hostUrl.pathname !== '/' ||
            originUrl.origin !== hostUrl.origin ||
            origin !== originUrl.origin
        )
            throw reject();
    } catch {
        throw reject();
    }
}

export function assertAppPassword(passwordHash: unknown, password = process.env.APP_PASSWORD): void {
    if (!password) return;
    const expected = crypto.createHash('sha256').update(password).digest();
    if (typeof passwordHash !== 'string' || !/^[a-f0-9]{64}$/.test(passwordHash)) {
        throw new ImageRequestError(401, 'invalid_password', '访问密码缺失或不正确，请重新输入。');
    }
    if (!crypto.timingSafeEqual(Buffer.from(passwordHash, 'hex'), expected)) {
        throw new ImageRequestError(401, 'invalid_password', '访问密码缺失或不正确，请重新输入。');
    }
}

/** Authentication must run before reading or parsing a potentially large request body. */
export function assertWorkbenchMutation(request: Request): void {
    assertWorkbenchOrigin(request);
    assertAppPassword(request.headers.get('x-workbench-password'));
}

async function readLimitedBody(request: Request, maxBytes: number, signal = request.signal): Promise<Buffer> {
    const tooLarge = () =>
        new ImageRequestError(
            413,
            'payload_too_large',
            `请求总大小不能超过 ${maxBytes / 1024 / 1024} MiB，请减少上传内容。`
        );
    const contentLength = request.headers.get('content-length');
    if (contentLength !== null) {
        if (!/^\d+$/.test(contentLength)) {
            throw new ImageRequestError(400, 'invalid_request', '请求长度无效。');
        }
        if (Number(contentLength) > maxBytes) throw tooLarge();
    }

    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let cancellation: Promise<void> | undefined;
    const onAbort = () => {
        cancellation ??= reader?.cancel(signal.reason).catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
        if (signal.aborted) onAbort();
        signal.throwIfAborted();
        if (reader) {
            while (true) {
                const { done, value } = await reader.read();
                signal.throwIfAborted();
                if (done) break;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => undefined);
                    throw tooLarge();
                }
                chunks.push(value);
            }
        }
        return Buffer.concat(chunks, total);
    } finally {
        signal.removeEventListener('abort', onAbort);
        await cancellation;
        reader?.releaseLock();
    }
}

export async function readLimitedJson(request: Request, maxBytes = 8192): Promise<Record<string, unknown>> {
    const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
        throw new ImageRequestError(415, 'unsupported_media_type', '请求必须使用 JSON 格式。');
    }
    try {
        const body = await readLimitedBody(request, maxBytes);
        const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON object');
        return parsed as Record<string, unknown>;
    } catch (error) {
        if (request.signal.aborted) throw request.signal.reason;
        if (error instanceof ImageRequestError) throw error;
        throw new ImageRequestError(400, 'invalid_config', '请求内容不是有效的 JSON 对象。');
    }
}

export async function readLimitedImageForm(request: Request, signal = request.signal): Promise<FormData> {
    const contentType = request.headers.get('content-type');
    if (contentType?.split(';')[0].trim().toLowerCase() !== 'multipart/form-data') {
        throw new ImageRequestError(415, 'unsupported_media_type', '图片请求必须使用 multipart/form-data 格式。');
    }
    try {
        const body = await readLimitedBody(request, MAX_IMAGE_UPLOAD_BYTES, signal);
        // Parse only after the actual streamed byte count has been checked.
        // Buffer.concat owns an ArrayBuffer. A view avoids copying the entire bounded body a second time here.
        const bodyView = new Uint8Array(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength);
        const form = await new Response(bodyView, { headers: { 'Content-Type': contentType } }).formData();
        signal.throwIfAborted();
        return form;
    } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof ImageRequestError) throw error;
        throw new ImageRequestError(400, 'invalid_request', '图片上传表单无效或未完整传输，请重新选择图片后重试。');
    }
}
