'use client';

import type { ApiUsage } from '@/lib/cost-utils';
import type { ApiImage } from '@/lib/history-types';
import { confirmCompletedImages, createImageEventDecoder } from '@/lib/image-events';
import { toImageFormData, type ImageRequestSnapshot } from '@/lib/image-request';
import * as React from 'react';

type TaskCallbacks = {
    onStart: () => void;
    onResult: (
        images: ApiImage[],
        usage: ApiUsage | undefined,
        durationMs: number,
        request: ImageRequestSnapshot
    ) => Promise<{ count: number; shown: boolean }>;
    onError: (message: string) => void;
    onInvalidPassword: () => void;
    onNotice?: (message: string) => void;
};

type ActiveTask = { controller: AbortController; cancelledByUser: boolean; unmounted: boolean };

export function useImageTask({ onStart, onResult, onError, onInvalidPassword, onNotice }: TaskCallbacks) {
    const [isLoading, setIsLoading] = React.useState(false);
    const [isCancelling, setIsCancelling] = React.useState(false);
    const [taskMode, setTaskMode] = React.useState<ImageRequestSnapshot['mode'] | null>(null);
    const [startedAt, setStartedAt] = React.useState<number | null>(null);
    const [previews, setPreviews] = React.useState(new Map<number, string>());
    const active = React.useRef<ActiveTask | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (active.current) {
                active.current.unmounted = true;
                active.current.controller.abort();
            }
        };
    }, []);

    const cancel = () => {
        const task = active.current;
        if (!task || task.cancelledByUser || !mounted.current) return;
        task.cancelledByUser = true;
        setIsCancelling(true);
        task.controller.abort();
    };

    const run = async (request: ImageRequestSnapshot, passwordHash: string | null) => {
        if (active.current || !mounted.current) return;
        const controller = new AbortController();
        const task: ActiveTask = { controller, cancelledByUser: false, unmounted: false };
        active.current = task;
        const start = Date.now();
        const completed = new Map<string, ApiImage>();
        let usage: ApiUsage | undefined;
        let recorded = false;
        let recordedCount = 0;
        let recordingFailed = false;
        let recording: Promise<void> | undefined;
        const canReport = () => mounted.current && !task.unmounted;
        // A failed persistence callback may already have written data. Never invoke it twice for one task.
        const recordImages = (images: ApiImage[], imageUsage: ApiUsage | undefined, interrupted = false) => {
            recording ??= Promise.resolve()
                .then(() => onResult(images, imageUsage, Date.now() - start, request))
                .then(({ count, shown }) => {
                    recorded = true;
                    recordedCount = count;
                    if (!canReport() || task.cancelledByUser) return;
                    if (!shown) {
                        const warning = images.find((image) => image?.warning)?.warning?.message;
                        onNotice?.(`新作品已加入最近创作，当前查看的作品保持不变。${warning ?? ''}`);
                    }
                    if (!interrupted && count < images.length)
                        onError(`部分图片数据异常，已保留 ${count} 张可用原图。未自动重试，请核对用量。`);
                })
                .catch((cause) => {
                    recordingFailed = true;
                    throw cause;
                });
            return recording;
        };
        setIsLoading(true);
        setIsCancelling(false);
        setTaskMode(request.mode);
        setStartedAt(start);
        setPreviews(new Map());
        try {
            onStart();
            const response = await fetch('/api/images', {
                method: 'POST',
                signal: controller.signal,
                headers: passwordHash ? { 'X-Workbench-Password': passwordHash } : {},
                body: toImageFormData(request)
            });
            if (!response.ok) {
                const data = await response.json();
                if (data.code === 'invalid_password' && canReport() && !task.cancelledByUser) onInvalidPassword();
                throw new Error(data.error || `请求失败（HTTP ${response.status}）。`);
            }
            if (response.headers.get('content-type')?.includes('text/event-stream')) {
                if (!response.body) throw new Error('服务器未返回图片数据流。');
                const reader = response.body.getReader();
                const decode = createImageEventDecoder();
                let invalidCompletion = false;
                let cancellation: Promise<void> | undefined;
                const cancelReader = () => (cancellation ??= reader.cancel().catch(() => undefined));
                const onAbort = () => {
                    void cancelReader();
                };
                controller.signal.addEventListener('abort', onAbort, { once: true });
                try {
                    if (controller.signal.aborted) onAbort();
                    while (true) {
                        controller.signal.throwIfAborted();
                        const { done, value } = await reader.read();
                        if (done) break;
                        for (const event of decode(value)) {
                            if (event.type === 'partial_image') {
                                const path = `data:image/${request.output_format};base64,${event.b64_json}`;
                                if (canReport() && !task.cancelledByUser)
                                    setPreviews((previous) => new Map(previous).set(event.index ?? 0, path));
                            } else if (event.type === 'completed') {
                                if (
                                    !event.filename ||
                                    completed.has(event.filename) ||
                                    !(event.storageMode === 'fs' ? event.path : event.b64_json)
                                ) {
                                    // Keep reading: a later completion can still contain a paid original.
                                    invalidCompletion = true;
                                    continue;
                                }
                                completed.set(event.filename, event);
                            } else if (event.type === 'error') {
                                usage = event.usage ?? usage;
                                throw new Error(event.error || '图片任务失败，请检查用量后再手动重试。');
                            } else if (event.type === 'done' && !recorded) {
                                usage = event.usage;
                                if (invalidCompletion) throw new Error('完成图片数据缺失或重复，未自动重试。');
                                const images = confirmCompletedImages(completed, event.images);
                                await recordImages(images, usage);
                            }
                        }
                    }
                    controller.signal.throwIfAborted();
                    if (!recorded)
                        throw new Error('连接已结束，但任务未完整确认。请检查已完成图片和官方用量后再决定是否重试。');
                } catch (cause) {
                    await cancelReader();
                    throw cause;
                } finally {
                    controller.signal.removeEventListener('abort', onAbort);
                    await cancellation;
                    reader.releaseLock();
                }
            } else {
                const data = await response.json();
                if (!Array.isArray(data.images) || !data.images.length)
                    throw new Error('接口未返回有效图片，请检查官方用量后再决定是否重试。');
                await recordImages(data.images, data.usage);
                if (
                    canReport() &&
                    !task.cancelledByUser &&
                    recordedCount === data.images.length &&
                    data.warning?.code === 'partial_response'
                )
                    onError(data.warning.message);
            }
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : '请求发生异常，请稍后手动重试。';
            if (completed.size && !recorded) {
                try {
                    // An unmount aborts the network but must not discard pixels already received.
                    await recordImages([...completed.values()], usage, true);
                    if (canReport() && !task.cancelledByUser)
                        onError(`已保留完成的 ${recordedCount} 张图片，可先下载。${message}`);
                } catch (persistenceCause) {
                    const persistenceMessage =
                        persistenceCause instanceof Error ? persistenceCause.message : '无法保存图片，请先下载原图。';
                    if (canReport()) onError(`完成图片无法处理。${persistenceMessage}`);
                }
            } else if (canReport() && (!task.cancelledByUser || recordingFailed)) onError(message);
        } finally {
            if (task.cancelledByUser && canReport() && !recordingFailed)
                onNotice?.(
                    recordedCount
                        ? `已停止本次请求，已保留完成的 ${recordedCount} 张图片，可先下载。`
                        : '已停止本次请求，未收到完整图片。'
                );
            if (active.current === task) active.current = null;
            if (mounted.current) {
                setIsLoading(false);
                setIsCancelling(false);
                setTaskMode(null);
                setStartedAt(null);
                setPreviews(new Map());
            }
        }
    };
    return { run, cancel, isLoading, isCancelling, taskMode, startedAt, previews };
}
