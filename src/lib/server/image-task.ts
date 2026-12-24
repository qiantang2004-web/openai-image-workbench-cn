import { ImageRequestError } from './image-errors.ts';

export const IMAGE_TASK_TIMEOUT_MS = 10 * 60 * 1000;

/** Covers upload, validation, upstream processing and storage; disposal never releases a running operation. */
export function createImageTaskDeadline(requestSignal: AbortSignal, timeoutMs = IMAGE_TASK_TIMEOUT_MS) {
    const controller = new AbortController();
    const abort = () => controller.abort(requestSignal.reason ?? new DOMException('Request cancelled', 'AbortError'));
    const expiresAt = Date.now() + timeoutMs;
    const timer = setTimeout(() => {
        controller.abort(
            new ImageRequestError(
                504,
                'timeout',
                '任务已达到 10 分钟时限，未自动重试。已完成的图片仍可保存；上游可能已产生用量。'
            )
        );
    }, timeoutMs);
    timer.unref?.();
    requestSignal.addEventListener('abort', abort, { once: true });
    if (requestSignal.aborted) abort();
    return {
        signal: controller.signal,
        expiresAt,
        abort: () => controller.abort(),
        dispose() {
            clearTimeout(timer);
            requestSignal.removeEventListener('abort', abort);
        }
    };
}

/** One lease covers generation/editing, including the entire upstream stream. */
export class ImageTaskGate {
    private owner: symbol | undefined;

    acquire(): (() => void) | undefined {
        if (this.owner) return undefined;
        const owner = Symbol('image-task');
        this.owner = owner;
        return () => {
            if (this.owner === owner) this.owner = undefined;
        };
    }
}

// Preserve the single-process limit through development module reloads.
const processState = globalThis as typeof globalThis & { __openapiImageTaskGate?: ImageTaskGate };
export const imageTaskGate = (processState.__openapiImageTaskGate ??= new ImageTaskGate());

type ManagedStreamOptions<T> = {
    source: AsyncIterable<T>;
    signal: AbortSignal;
    abort: () => void;
    release: () => void;
    onEvent: (event: T, emit: (data: unknown) => void) => Promise<void>;
    onComplete: (emit: (data: unknown) => void) => void;
    onError: (error: unknown, emit: (data: unknown) => void) => void;
};

export function createManagedImageStream<T>(options: ManagedStreamOptions<T>): ReadableStream<Uint8Array> {
    let cancelled = false;
    let handlingEvent = false;
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
        async start(controller) {
            const emit = (data: unknown) => {
                if (!cancelled) controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
            };
            const onAbort = () => {
                if (cancelled) return;
                const reason = options.signal.reason;
                // Finish an already-received image before reporting a deadline. Its pixels must not be lost.
                if (reason instanceof ImageRequestError && reason.code === 'timeout') {
                    if (handlingEvent) return;
                    options.onError(reason, emit);
                }
                cancelled = true;
                options.abort();
                controller.close();
            };
            options.signal.addEventListener('abort', onAbort, { once: true });
            try {
                if (options.signal.aborted) onAbort();
                for await (const event of options.source) {
                    if (cancelled) break;
                    handlingEvent = true;
                    try {
                        await options.onEvent(event, emit);
                    } finally {
                        handlingEvent = false;
                    }
                    if (options.signal.aborted) onAbort();
                }
                if (!cancelled) options.onComplete(emit);
            } catch (error) {
                if (!cancelled) {
                    options.onError(options.signal.aborted ? options.signal.reason : error, emit);
                    cancelled = true;
                    controller.close();
                }
                options.abort();
            } finally {
                options.signal.removeEventListener('abort', onAbort);
                // Wait for upstream iteration and pending file writes to settle.
                options.release();
                if (!cancelled) controller.close();
            }
        },
        cancel() {
            cancelled = true;
            options.abort();
        }
    });
}
