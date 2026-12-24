import type { ApiUsage } from './cost-utils';
import type { ApiImage } from './history-types';

type ImageEvent =
    | { type: 'partial_image'; index?: number; b64_json: string }
    | ({ type: 'completed' } & ApiImage)
    | { type: 'done'; images: ApiImage[]; usage?: ApiUsage }
    | { type: 'error'; error?: string; usage?: ApiUsage };

/** Consume each incoming byte once. A single base64 line can span thousands of network chunks. */
export function createImageEventDecoder() {
    const decoder = new TextDecoder();
    const lineParts: string[] = [];
    const data: string[] = [];
    return function* decode(chunk: Uint8Array): Generator<ImageEvent> {
        const text = decoder.decode(chunk, { stream: true });
        let start = 0;
        for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
            lineParts.push(text.slice(start, end));
            start = end + 1;
            let line = lineParts.join('');
            lineParts.length = 0;
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (line.startsWith('data:')) {
                data.push(line.slice(line[5] === ' ' ? 6 : 5));
            } else if (!line && data.length) {
                let event: ImageEvent;
                try {
                    event = JSON.parse(data.join('\n'));
                } catch {
                    throw new Error('图片数据流格式异常，未自动重试。');
                }
                data.length = 0;
                yield event;
            }
        }
        if (start < text.length) lineParts.push(text.slice(start));
    };
}

/** A summary confirms the set of images. It must never replace the bytes or path already received. */
export function confirmCompletedImages(completed: Map<string, ApiImage>, metadata: ApiImage[]) {
    const mismatch = () => new Error('图片汇总与已接收的完成图不一致，请检查已保存的图片和用量。');
    if (!Array.isArray(metadata) || !metadata.length || metadata.length !== completed.size) throw mismatch();
    const seen = new Set<string>();
    return metadata.map((item) => {
        const image = completed.get(item?.filename);
        if (!image || seen.has(image.filename) || image.storageMode !== item.storageMode) throw mismatch();
        seen.add(image.filename);
        return item.warning && !image.warning ? { ...image, warning: item.warning } : image;
    });
}
