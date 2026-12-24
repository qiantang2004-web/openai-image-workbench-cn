import type { ApiImage } from '@/lib/history-types';
import { isImageBase64 } from '@/lib/image-base64';
import type { ImageModeration } from '@/lib/models';
import { ImageRequestError, mapImageError } from '@/lib/server/image-errors';
import { parseImageRequest } from '@/lib/server/image-request';
import { saveGeneratedImage } from '@/lib/server/image-result-storage';
import { getImageStorageMode } from '@/lib/server/image-storage';
import { createImageTaskDeadline, createManagedImageStream, imageTaskGate } from '@/lib/server/image-task';
import { createOpenAIClient } from '@/lib/server/openai-client';
import { assertWorkbenchMutation, readLimitedImageForm } from '@/lib/server/request-security';
import { NextRequest, NextResponse } from 'next/server';
import type OpenAI from 'openai';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type SavedImage = ApiImage;
type ImageStreamEvent = OpenAI.Images.ImageGenStreamEvent | OpenAI.Images.ImageEditStreamEvent;
type EditParams = OpenAI.Images.ImageEditParamsNonStreaming & { moderation?: ImageModeration };

export async function POST(request: NextRequest) {
    let release: (() => void) | undefined;
    let streamOwnsLease = false;
    let task: ReturnType<typeof createImageTaskDeadline> | undefined;
    const finish = () => {
        task?.dispose();
        release?.();
    };

    try {
        assertWorkbenchMutation(request);
        // Reject concurrent uploads before allocating their multipart bodies.
        release = imageTaskGate.acquire();
        if (!release) {
            throw new ImageRequestError(409, 'busy', '已有生图或编辑任务正在处理，请等待完成后再试。');
        }
        task = createImageTaskDeadline(request.signal);
        const formData = await readLimitedImageForm(request, task.signal);
        const { mode, prompt, model, imageFiles, mask, stream, partialImages, imageParams } = await parseImageRequest(
            formData,
            task.signal,
            task.expiresAt
        );
        const openai = await createOpenAIClient();
        task.signal.throwIfAborted();
        if (!openai) {
            throw new ImageRequestError(
                503,
                'not_configured',
                '尚未配置 OpenAI API Key，请打开 API 设置保存密钥后再试。'
            );
        }
        const storageMode = getImageStorageMode();
        const saveImage = (base64: string | undefined) =>
            saveGeneratedImage(base64, imageParams.output_format, storageMode);
        const baseParams: OpenAI.Images.ImageGenerateParamsNonStreaming = { model, prompt, ...imageParams };
        const editParams: EditParams = { model, prompt, ...imageParams, image: imageFiles, ...(mask ? { mask } : {}) };
        const options = { signal: task.signal };

        if (stream) {
            const source: AsyncIterable<ImageStreamEvent> =
                mode === 'generate'
                    ? await openai.images.generate(
                          { ...baseParams, stream: true, partial_images: partialImages },
                          options
                      )
                    : await openai.images.edit({ ...editParams, stream: true, partial_images: partialImages }, options);
            const images: SavedImage[] = [];
            let incomplete = false;
            let usage: OpenAI.Images.ImagesResponse['usage'];
            const readable = createManagedImageStream({
                source,
                signal: task.signal,
                abort: task.abort,
                release: finish,
                async onEvent(event, emit) {
                    if (event.type === 'image_generation.partial_image' || event.type === 'image_edit.partial_image') {
                        if (!isImageBase64(event.b64_json)) return;
                        emit({
                            type: 'partial_image',
                            index: images.length,
                            partial_image_index: event.partial_image_index,
                            b64_json: event.b64_json
                        });
                    } else {
                        const index = images.length;
                        usage = event.usage ?? usage;
                        const image = await saveImage(event.b64_json);
                        if (!image) {
                            incomplete = true;
                            return;
                        }
                        images.push({
                            filename: image.filename,
                            output_format: image.output_format,
                            storageMode: image.storageMode,
                            ...(image.path ? { path: image.path } : {}),
                            ...(image.warning ? { warning: image.warning } : {})
                        });
                        emit({ type: 'completed', index, ...image });
                    }
                },
                onComplete(emit) {
                    if (!images.length)
                        throw new ImageRequestError(502, 'empty_response', '上游没有返回完整图片，未自动重试。');
                    if (incomplete)
                        throw new ImageRequestError(
                            502,
                            'partial_response',
                            '部分图片编码异常，未自动重试，请核对用量。'
                        );
                    emit({ type: 'done', images, usage, storageMode });
                },
                onError(error, emit) {
                    const mapped = mapImageError(error);
                    emit({ type: 'error', error: mapped.error, code: mapped.code, images, usage, storageMode });
                }
            });
            const response = new Response(readable, {
                headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' }
            });
            streamOwnsLease = true;
            return response;
        }

        const result =
            mode === 'generate'
                ? await openai.images.generate(baseParams, options)
                : await openai.images.edit(editParams, options);
        const images: SavedImage[] = [];
        const batch = Array.isArray(result.data) ? result.data : [];
        for (const image of batch) {
            // A missing item must not discard earlier paid results or prevent later ones being saved.
            const saved = await saveImage(image?.b64_json);
            if (saved) images.push(saved);
        }
        if (!images.length) throw new ImageRequestError(502, 'empty_response', '上游没有返回完整图片，未自动重试。');
        const incomplete = images.length < imageParams.n || images.length < batch.length;
        const warning = incomplete
            ? {
                  code: 'partial_response',
                  message: `本次请求 ${imageParams.n} 张，收到 ${images.length} 张完整图片。未自动重试，请先下载原图并核对用量。`
              }
            : undefined;
        return NextResponse.json(
            { images, usage: result.usage, storageMode, warning },
            { headers: { 'Cache-Control': 'no-store' } }
        );
    } catch (error) {
        const mapped = mapImageError(task?.signal.aborted ? task.signal.reason : error);
        return NextResponse.json(
            { error: mapped.error, code: mapped.code },
            { status: mapped.status, headers: { 'Cache-Control': 'no-store' } }
        );
    } finally {
        if (!streamOwnsLease) finish();
    }
}
