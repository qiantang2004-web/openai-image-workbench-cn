/** Stop a remote original before materializing an oversized Blob, even without a reliable Content-Length. */
export async function readImageBlob(
    response: Response,
    maxBytes: number,
    messages: { unavailable: string; tooLarge: string }
): Promise<Blob> {
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(messages.unavailable);
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
        await response.body.cancel();
        throw new Error(messages.tooLarge);
    }
    let remaining = maxBytes;
    const bounded = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                remaining -= chunk.byteLength;
                if (remaining < 0) throw new Error(messages.tooLarge);
                controller.enqueue(chunk);
            }
        })
    );
    // Let the browser collect the stream without retaining a second array of chunks in JavaScript.
    return new Response(bounded, { headers: { 'Content-Type': response.headers.get('content-type') ?? '' } }).blob();
}
