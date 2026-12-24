/** Node's Buffer decoder silently discards invalid characters. Check before saving or displaying a result. */
export function isImageBase64(value: unknown): value is string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
    const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
    if (padding && value.length % 4 !== 0) return false;
    const digits = value.length - padding;
    const remainder = digits % 4;
    if (!remainder) return true;
    if (remainder === 1) return false;
    // Both padded and unpadded Base64 must have zero unused bits in the final digit.
    const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(value[digits - 1]);
    return (last & (remainder === 2 ? 15 : 3)) === 0;
}

export function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(data);

    // Avoid an intermediate array of one string per byte on older browsers.
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();

    // Only the last chunk may need padding.
    const chunkSize = 3 * 8192;
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += chunkSize)
        chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
    return chunks.join('');
}
