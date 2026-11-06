import crypto from 'node:crypto';
import { ImageRequestError } from './image-errors.ts';

/** Allow mutations only from the loopback workbench or its configured HTTPS origin. */
export function assertWorkbenchOrigin(request: Request, publicOrigin = process.env.OPENAPI_PUBLIC_ORIGIN): void {
    const reject = () => new ImageRequestError(403, 'invalid_origin', '请求来源不匹配，请从工作台的访问地址重新打开页面。');
    const host = request.headers.get('host');
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if (!host || !origin || origin === 'null' || (fetchSite && fetchSite !== 'same-origin')) throw reject();
    try {
        if (publicOrigin !== undefined) {
            const configured = new URL(publicOrigin);
            // The private upstream URL can use HTTP. Never derive the public origin from forwarded headers.
            if (configured.protocol !== 'https:' || configured.origin !== publicOrigin || origin !== publicOrigin || host.toLowerCase() !== configured.host) {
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
            hostUrl.username || hostUrl.password || hostUrl.pathname !== '/' ||
            originUrl.origin !== hostUrl.origin || origin !== originUrl.origin
        ) throw reject();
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

export async function readLimitedJson(request: Request, maxBytes = 8192): Promise<Record<string, unknown>> {
    const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
        throw new ImageRequestError(415, 'unsupported_media_type', '请求必须使用 JSON 格式。');
    }
    const tooLarge = () => new ImageRequestError(413, 'payload_too_large', '请求内容过长，请缩短输入后重试。');
    const contentLength = request.headers.get('content-length');
    if (contentLength && Number(contentLength) > maxBytes) throw tooLarge();

    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        if (reader) {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => undefined);
                    throw tooLarge();
                }
                chunks.push(value);
            }
        }
        const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON object');
        return parsed as Record<string, unknown>;
    } catch (error) {
        if (error instanceof ImageRequestError) throw error;
        throw new ImageRequestError(400, 'invalid_config', '请求内容不是有效的 JSON 对象。');
    } finally {
        reader?.releaseLock();
    }
}
