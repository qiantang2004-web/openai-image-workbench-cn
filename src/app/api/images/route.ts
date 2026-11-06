import {
    DEFAULT_GPT_IMAGE_MODEL,
    IMAGE_OUTPUT_FORMATS,
    isGptImageModel,
    type ImageBackground,
    type ImageModeration,
    type ImageOutputFormat,
    type ImageQuality
} from '@/lib/models';
import { ImageRequestError, mapImageError } from '@/lib/server/image-errors';
import { createManagedImageStream, imageTaskGate } from '@/lib/server/image-task';
import { createOpenAIClient } from '@/lib/server/openai-client';
import { assertAppPassword, assertWorkbenchOrigin } from '@/lib/server/request-security';
import fs from 'fs/promises';
import { NextRequest, NextResponse } from 'next/server';
import type OpenAI from 'openai';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type SavedImage = { filename: string; b64_json: string; path?: string; output_format: string };
type ImageStreamEvent = OpenAI.Images.ImageGenStreamEvent | OpenAI.Images.ImageEditStreamEvent;
type EditParams = OpenAI.Images.ImageEditParamsNonStreaming & { moderation?: ImageModeration };
const outputDir = path.resolve(process.cwd(), 'generated-images');

function validateOutputFormat(format: unknown): ImageOutputFormat {
    const normalized = String(format || 'png').toLowerCase();
    const mapped = normalized === 'jpg' ? 'jpeg' : normalized;
    return IMAGE_OUTPUT_FORMATS.includes(mapped as ImageOutputFormat) ? (mapped as ImageOutputFormat) : 'png';
}

function readImageParams(formData: FormData) {
    const n = parseInt((formData.get('n') as string) || '1', 10);
    const output_format = validateOutputFormat(formData.get('output_format'));
    const compression = parseInt(formData.get('output_compression') as string, 10);
    return {
        n: Math.max(1, Math.min(n || 1, 10)),
        size: (formData.get('size') as string) || 'auto',
        quality: (formData.get('quality') as ImageQuality | null) || 'auto',
        output_format,
        background: (formData.get('background') as ImageBackground | null) || 'auto',
        moderation: (formData.get('moderation') as ImageModeration | null) || 'auto',
        ...((output_format === 'jpeg' || output_format === 'webp') && compression >= 0 && compression <= 100
            ? { output_compression: compression }
            : {})
    };
}

export async function POST(request: NextRequest) {
    let release: (() => void) | undefined;
    let streamOwnsLease = false;
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    const finish = () => {
        request.signal.removeEventListener('abort', abort);
        release?.();
    };

    try {
        assertWorkbenchOrigin(request);
        const formData = await request.formData();
        assertAppPassword(formData.get('passwordHash'));

        const mode = formData.get('mode');
        const prompt = formData.get('prompt');
        const model = formData.get('model') || DEFAULT_GPT_IMAGE_MODEL;
        if ((mode !== 'generate' && mode !== 'edit') || typeof prompt !== 'string' || !prompt.trim()) {
            throw new ImageRequestError(400, 'invalid_request', '请填写提示词并选择生成或编辑模式。');
        }
        if (!isGptImageModel(model)) {
            throw new ImageRequestError(400, 'invalid_request', '所选模型不受支持，请重新选择模型。');
        }

        const imageFiles = [...formData.entries()]
            .filter(([key, value]) => key.startsWith('image_') && value instanceof File)
            .map(([, value]) => value as File);
        if (mode === 'edit' && imageFiles.length === 0) {
            throw new ImageRequestError(400, 'invalid_request', '编辑模式需要至少上传一张图片。');
        }
        const mask = formData.get('mask');
        if (mask !== null && !(mask instanceof File)) {
            throw new ImageRequestError(400, 'invalid_request', '蒙版必须是图片文件。');
        }

        release = imageTaskGate.acquire();
        if (!release) {
            throw new ImageRequestError(409, 'busy', '已有生图或编辑任务正在处理，请等待完成后再试。');
        }
        const openai = await createOpenAIClient();
        if (!openai) {
            throw new ImageRequestError(503, 'not_configured', '尚未配置 OpenAI API Key，请打开 API 设置保存密钥后再试。');
        }
        request.signal.addEventListener('abort', abort, { once: true });
        if (request.signal.aborted) abort();
        abortController.signal.throwIfAborted();

        const explicitMode = process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE;
        const useFilesystem = explicitMode === 'fs' || (explicitMode !== 'indexeddb' && process.env.VERCEL !== '1');
        if (useFilesystem) await fs.mkdir(outputDir, { recursive: true });

        const imageParams = readImageParams(formData);
        const timestamp = Date.now();
        const saveImage = async (base64: string | undefined, index: number): Promise<SavedImage> => {
            if (!base64) throw new ImageRequestError(502, 'empty_response', '上游没有返回完整图片，未自动重试。');
            const filename = `${timestamp}-${index}.${imageParams.output_format}`;
            if (useFilesystem) await fs.writeFile(path.join(outputDir, filename), Buffer.from(base64, 'base64'));
            return {
                filename,
                b64_json: base64,
                output_format: imageParams.output_format,
                ...(useFilesystem ? { path: `/api/image/${filename}` } : {})
            };
        };
        const baseParams: OpenAI.Images.ImageGenerateParamsNonStreaming = { model, prompt, ...imageParams };
        const editParams: EditParams = { model, prompt, ...imageParams, image: imageFiles, ...(mask ? { mask } : {}) };
        const options = { signal: abortController.signal };

        if (formData.get('stream') === 'true') {
            const partialImages = Math.max(1, Math.min(parseInt((formData.get('partial_images') as string) || '2', 10) || 2, 3));
            const source: AsyncIterable<ImageStreamEvent> = mode === 'generate'
                ? await openai.images.generate({ ...baseParams, stream: true, partial_images: partialImages }, options)
                : await openai.images.edit({ ...editParams, stream: true, partial_images: partialImages }, options);
            const images: SavedImage[] = [];
            let usage: OpenAI.Images.ImagesResponse['usage'];
            const readable = createManagedImageStream({
                source,
                signal: request.signal,
                abort,
                release: finish,
                async onEvent(event, emit) {
                    if (event.type === 'image_generation.partial_image' || event.type === 'image_edit.partial_image') {
                        emit({ type: 'partial_image', index: images.length, partial_image_index: event.partial_image_index, b64_json: event.b64_json });
                    } else {
                        const index = images.length;
                        const image = await saveImage(event.b64_json, index);
                        images.push(image);
                        usage = event.usage;
                        emit({ type: 'completed', index, ...image });
                    }
                },
                onComplete(emit) {
                    if (!images.length) throw new ImageRequestError(502, 'empty_response', '上游没有返回完整图片，未自动重试。');
                    emit({ type: 'done', images, usage });
                },
                onError(error, emit) {
                    const mapped = mapImageError(error);
                    emit({ type: 'error', error: mapped.error, code: mapped.code });
                }
            });
            const response = new Response(readable, {
                headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' }
            });
            streamOwnsLease = true;
            return response;
        }

        const result = mode === 'generate'
            ? await openai.images.generate(baseParams, options)
            : await openai.images.edit(editParams, options);
        if (!Array.isArray(result.data) || !result.data.length) {
            throw new ImageRequestError(502, 'empty_response', '上游没有返回完整图片，未自动重试。');
        }
        const images: SavedImage[] = [];
        for (const [index, image] of result.data.entries()) {
            images.push(await saveImage(image.b64_json, index));
        }
        return NextResponse.json({ images, usage: result.usage }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        const mapped = mapImageError(error);
        return NextResponse.json({ error: mapped.error, code: mapped.code }, { status: mapped.status, headers: { 'Cache-Control': 'no-store' } });
    } finally {
        if (!streamOwnsLease) finish();
    }
}
