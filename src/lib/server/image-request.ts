import {
    DEFAULT_GPT_IMAGE_MODEL,
    EXTENDED_QUALITIES,
    IMAGE_OUTPUT_FORMATS,
    MAX_EDIT_IMAGES,
    isGptImageModel,
    supportsExtendedQuality,
    type ImageBackground,
    type ImageModeration,
    type ImageQuality
} from '../models.ts';
import { validateCustomSize } from '../size-utils.ts';
import {
    ALLOWED_IMAGE_MIME_TYPES,
    MAX_IMAGE_FILE_BYTES,
    MAX_IMAGE_PROMPT_LENGTH,
    MAX_IMAGE_INPUT_PIXELS
} from '../upload-limits.ts';
import { ImageRequestError } from './image-errors.ts';
import { inspectImage, withImageProcessing } from './image-processing.ts';
import { IMAGE_TASK_TIMEOUT_MS } from './image-task.ts';
import sharp from 'sharp';

const ALLOWED_FIELDS = new Set([
    'mode',
    'prompt',
    'model',
    'n',
    'size',
    'quality',
    'output_format',
    'output_compression',
    'background',
    'moderation',
    'stream',
    'partial_images',
    'mask'
]);
const invalid = (message: string) => new ImageRequestError(400, 'invalid_request', message);

function textField(form: FormData, name: string, fallback = ''): string {
    const value = form.get(name);
    if (value === null) return fallback;
    if (typeof value !== 'string') throw invalid(`参数 ${name} 必须是文本。`);
    return value;
}

function integerField(form: FormData, name: string, fallback: number, min: number, max: number): number {
    const raw = textField(form, name, String(fallback));
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
        throw invalid(`参数 ${name} 必须是 ${min} 至 ${max} 之间的整数。`);
    }
    return value;
}

function enumField<T extends string>(form: FormData, name: string, allowed: readonly T[], fallback: T): T {
    const value = textField(form, name, fallback);
    if (!allowed.includes(value as T)) throw invalid(`参数 ${name} 不受支持。`);
    return value as T;
}

async function validateImageFile(
    file: File,
    mask: boolean,
    signal?: AbortSignal,
    expiresAt = Date.now() + IMAGE_TASK_TIMEOUT_MS
) {
    signal?.throwIfAborted();
    if (file.size === 0 || file.size > MAX_IMAGE_FILE_BYTES) {
        throw invalid('图片文件不能为空，且单个文件不能超过 32 MiB。');
    }
    if (
        !ALLOWED_IMAGE_MIME_TYPES.includes(file.type as (typeof ALLOWED_IMAGE_MIME_TYPES)[number]) ||
        (mask && file.type !== 'image/png')
    ) {
        throw invalid(mask ? '蒙版必须是 PNG 图片。' : '参考图只支持 PNG、JPEG 和 WebP。');
    }
    const contents = Buffer.from(await file.arrayBuffer());
    const bytes = contents.subarray(0, 12);
    const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
    const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp =
        bytes.length >= 12 &&
        String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
        String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
    const detected = png ? 'image/png' : jpeg ? 'image/jpeg' : webp ? 'image/webp' : undefined;
    if (detected !== file.type) throw invalid('图片内容与文件类型不匹配，请上传有效的 PNG、JPEG 或 WebP 图片。');
    try {
        return await withImageProcessing(async () => {
            const dimensions = await inspectImage(contents, file.type);
            signal?.throwIfAborted();
            // Decode the input but retain only a tiny output; do not allocate/re-encode another full-size image.
            await sharp(contents, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS })
                .timeout({ seconds: Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)) })
                .resize(1, 1, { fit: 'fill' })
                .raw()
                .toBuffer();
            signal?.throwIfAborted();
            return dimensions;
        }, signal);
    } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ImageRequestError) throw error;
        throw invalid(
            mask
                ? '蒙版图片损坏或无法完整解码，请重新上传有效 PNG 图片。'
                : '参考图损坏或无法完整解码，请重新上传有效图片。'
        );
    }
}

/** Validate untrusted multipart values before creating a paid upstream request. */
export async function parseImageRequest(form: FormData, signal?: AbortSignal, expiresAt?: number) {
    signal?.throwIfAborted();
    const seenFields = new Set<string>();
    for (const key of form.keys()) {
        if (!ALLOWED_FIELDS.has(key) && !/^image_\d+$/.test(key)) throw invalid('请求包含不支持的参数。');
        if (seenFields.has(key)) throw invalid('请求包含重复参数。');
        seenFields.add(key);
    }
    if (!form.has('mode')) throw invalid('请选择生成或编辑模式。');
    const mode = enumField(form, 'mode', ['generate', 'edit'] as const, 'generate');
    const prompt = textField(form, 'prompt');
    if (!prompt.trim() || prompt.length > MAX_IMAGE_PROMPT_LENGTH)
        throw invalid('请填写提示词，长度不能超过 32000 个字符。');
    const model = textField(form, 'model', DEFAULT_GPT_IMAGE_MODEL);
    if (!isGptImageModel(model)) throw invalid('所选模型不受支持，请重新选择模型。');
    const n = integerField(form, 'n', 1, 1, 10);
    const size = textField(form, 'size', 'auto');
    if (size !== 'auto') {
        const dimensions = /^(\d+)x(\d+)$/.exec(size);
        if (!dimensions) throw invalid('图片尺寸必须是 auto 或 宽度x高度。');
        const validation = validateCustomSize(Number(dimensions[1]), Number(dimensions[2]));
        if (!validation.valid) throw invalid(validation.reason);
    }
    const quality = enumField<ImageQuality>(form, 'quality', ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], 'auto');
    if (!supportsExtendedQuality(model) && EXTENDED_QUALITIES.includes(quality))
        throw invalid('所选模型不支持 xhigh 或 max 画质。');
    const output_format = enumField(form, 'output_format', IMAGE_OUTPUT_FORMATS, 'png');
    const background = enumField<ImageBackground>(form, 'background', ['auto', 'opaque', 'transparent'], 'auto');
    if (background === 'transparent' && output_format === 'jpeg') throw invalid('透明背景需要 PNG 或 WebP 格式。');
    const moderation = enumField<ImageModeration>(form, 'moderation', ['auto', 'low'], 'auto');
    const output_compression = form.has('output_compression')
        ? integerField(form, 'output_compression', 100, 0, 100)
        : undefined;
    if (output_compression !== undefined && output_format === 'png') throw invalid('PNG 格式不支持压缩质量参数。');
    const stream = enumField(form, 'stream', ['true', 'false'] as const, 'false') === 'true';
    if (stream && n !== 1) throw invalid('流式预览每次只能生成一张图片。');
    if (!stream && form.has('partial_images')) throw invalid('局部预览参数仅适用于流式请求。');
    const partialImages = integerField(form, 'partial_images', 2, 1, 3);
    const imageFiles: File[] = [];
    for (const [key, value] of form.entries()) {
        if (/^image_\d+$/.test(key)) {
            if (!(value instanceof File)) throw invalid('参考图必须是图片文件。');
            imageFiles.push(value);
        }
    }
    const mask = form.get('mask');
    if (mask !== null && !(mask instanceof File)) throw invalid('蒙版必须是图片文件。');
    if (mode === 'generate' && (imageFiles.length || mask)) throw invalid('文生图模式不能包含参考图或蒙版。');
    if (mode === 'edit' && (imageFiles.length < 1 || imageFiles.length > MAX_EDIT_IMAGES)) {
        throw invalid(`编辑模式需要 1 至 ${MAX_EDIT_IMAGES} 张参考图。`);
    }
    // Decode sequentially to avoid multiplying native image memory by the 16-file limit.
    let firstImage: { width: number; height: number } | undefined;
    for (const file of imageFiles) {
        const dimensions = await validateImageFile(file, false, signal, expiresAt);
        firstImage ??= dimensions;
    }
    if (mask) {
        const dimensions = await validateImageFile(mask, true, signal, expiresAt);
        if (dimensions.width !== firstImage?.width || dimensions.height !== firstImage?.height) {
            throw invalid('蒙版尺寸必须与第一张参考图一致。');
        }
    }
    return {
        mode,
        prompt,
        model,
        imageFiles,
        mask,
        stream,
        partialImages,
        imageParams: {
            n,
            size,
            quality,
            output_format,
            background,
            moderation,
            ...(output_compression === undefined ? {} : { output_compression })
        }
    };
}
