import { MAX_IMAGE_INPUT_DIMENSION, MAX_IMAGE_INPUT_PIXELS } from '../upload-limits.ts';
import { ImageRequestError } from './image-errors.ts';
import sharp from 'sharp';

type ProcessingQueue = { tail: Promise<void>; pending: number };
const processState = globalThis as typeof globalThis & { __openimageProcessing?: ProcessingQueue };
const queue = (processState.__openimageProcessing ??= { tail: Promise.resolve(), pending: 0 });
// The service has an 896 MiB memory budget; avoid one native worker/cache per visible thumbnail.
sharp.concurrency(1);
sharp.cache({ memory: 16, files: 0, items: 20 });

export function withImageProcessing<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (queue.pending >= 32) {
        return Promise.reject(new ImageRequestError(429, 'image_processing_busy', '图片处理队列已满，请稍后重试。'));
    }
    queue.pending++;
    const result = queue.tail
        .then(async () => {
            signal?.throwIfAborted();
            return operation();
        })
        .finally(() => {
            queue.pending--;
        });
    queue.tail = result.then(
        () => undefined,
        () => undefined
    );
    return result;
}

/** Header inspection never decompresses pixel data. Enforce dimensions before creating a decode pipeline. */
export async function inspectImage(input: Buffer | string, expectedMime?: string) {
    const metadata = await sharp(input, { limitInputPixels: false }).metadata();
    const mime = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }[metadata.format as string];
    if (!mime || (expectedMime && mime !== expectedMime)) {
        throw new ImageRequestError(400, 'invalid_image', '图片内容与文件类型不匹配。');
    }
    const { width, height } = metadata.autoOrient;
    if (
        !width ||
        !height ||
        width > MAX_IMAGE_INPUT_DIMENSION ||
        height > MAX_IMAGE_INPUT_DIMENSION ||
        width * height > MAX_IMAGE_INPUT_PIXELS
    ) {
        throw new ImageRequestError(
            413,
            'image_dimensions_exceeded',
            `图片最长边不能超过 ${MAX_IMAGE_INPUT_DIMENSION} 像素，总像素不能超过 ${MAX_IMAGE_INPUT_PIXELS.toLocaleString('zh-CN')}，请缩小后重试。`
        );
    }
    return { width, height };
}
