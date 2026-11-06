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
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
        async start(controller) {
            const emit = (data: unknown) => {
                if (!cancelled) controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
            };
            const onAbort = () => {
                if (cancelled) return;
                cancelled = true;
                options.abort();
                controller.close();
            };
            options.signal.addEventListener('abort', onAbort, { once: true });
            try {
                if (options.signal.aborted) onAbort();
                for await (const event of options.source) {
                    if (cancelled) break;
                    await options.onEvent(event, emit);
                }
                if (!cancelled) options.onComplete(emit);
            } catch (error) {
                options.abort();
                if (!cancelled) options.onError(error, emit);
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
