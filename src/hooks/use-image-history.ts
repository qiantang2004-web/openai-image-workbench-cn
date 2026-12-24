'use client';

import { calculateApiCost, type ApiUsage } from '@/lib/cost-utils';
import { db } from '@/lib/db';
import {
    readHistoryPage,
    readHistorySummary,
    readRecentHistory,
    overlayEntries,
    EMPTY_HISTORY_SUMMARY,
    type PendingHistoryChange
} from '@/lib/history-query';
import {
    clearHistoryRecords,
    migrateLegacyHistory,
    prepareHistoryDeletion,
    removeHistoryImages,
    retryHistoryImage,
    successfulDeletes,
    type MigrationResult
} from '@/lib/history-store';
import { historyImageStorage, type ApiImage, type ResultImage, type HistoryMetadata } from '@/lib/history-types';
import { prepareImages } from '@/lib/image-persistence';
import { fileIdentity, type ImageRequestSnapshot } from '@/lib/image-request';
import { useLiveQuery } from 'dexie-react-hooks';
import * as React from 'react';

type PendingChange = PendingHistoryChange;
type SelectedWork = { id: string; images: ResultImage[] };
type TemporaryImage = { id: string; filename: string; url: string };

export function useImageHistory(showHistory: boolean, onInvalidPassword: () => void) {
    const [filter, setFilter] = React.useState({ query: '', favoritesOnly: false, page: 0 });
    const deferredQuery = React.useDeferredValue(filter.query);
    const pendingRef = React.useRef(new Map<string, PendingChange>());
    const [pending, setPending] = React.useState<PendingChange[]>([]);
    const temporary = React.useRef(new Map<string, TemporaryImage>());
    const [temporaryImages, setTemporaryImages] = React.useState<TemporaryImage[]>([]);
    const temporaryCount = temporaryImages.length;
    const getTemporaryUrl = React.useCallback((filename: string, id: string) => {
        const item = temporary.current.get(filename);
        return item?.id === id ? item.url : undefined;
    }, []);
    const [result, setResult] = React.useState<SelectedWork | null>(null);
    const resultRef = React.useRef<SelectedWork | null>(null);
    const [viewMode, setViewMode] = React.useState<'grid' | number>('grid');
    const selection = React.useRef(0);
    const showTaskResult = React.useRef(true);
    const alive = React.useRef(true);
    const [error, setError] = React.useState<string | null>(null);
    const [storageWarning, setStorageWarning] = React.useState<string>();
    const [migration, setMigration] = React.useState<MigrationResult | null>(null);
    const [migrationError, setMigrationError] = React.useState(false);
    const [retrying, setRetrying] = React.useState(false);
    const [deleting, setDeleting] = React.useState(false);
    const mutationActive = React.useRef(false);
    const persisted = useLiveQuery(async () => {
        if (!showHistory) return null;
        const request = { ...filter, query: deferredQuery };
        try {
            return { ...(await readHistoryPage(request, pending)), request, failed: false };
        } catch {
            const items = overlayEntries(pending);
            return { items, count: items.length, page: 0, request, failed: true };
        }
    }, [showHistory, filter.page, filter.favoritesOnly, deferredQuery, pending]);
    const recent = useLiveQuery(
        () =>
            readRecentHistory(pending)
                .then((items) => ({ items, failed: false }))
                .catch(() => ({ items: overlayEntries(pending).slice(-8).reverse(), failed: true })),
        [pending],
        { items: [], failed: false }
    );
    const summary = useLiveQuery(
        () => (showHistory ? readHistorySummary(pending).catch(() => null) : undefined),
        [showHistory, pending]
    );
    const loadingHistory =
        !persisted ||
        persisted.request.query !== filter.query ||
        persisted.request.favoritesOnly !== filter.favoritesOnly ||
        persisted.request.page !== filter.page;
    const allEntries = React.useCallback(async () => {
        const rows = new Map((await db.history.toArray()).map((entry) => [entry.id, entry]));
        const overlay = overlayEntries([...pendingRef.current.values()], rows);
        for (const change of pendingRef.current.values()) rows.delete(change.entry.id);
        for (const entry of overlay) rows.set(entry.id, entry);
        return [...rows.values()];
    }, []);

    const publishPending = React.useCallback(() => {
        if (alive.current) setPending([...pendingRef.current.values()]);
    }, []);
    const replaceResult = React.useCallback((work: SelectedWork | null) => {
        resultRef.current = work?.images.length ? work : null;
        setResult(resultRef.current);
        setViewMode(work?.images.length === 1 ? 0 : 'grid');
    }, []);
    const removeFromResult = React.useCallback(
        (ids: string[], filenames: string[]) => {
            selection.current++;
            for (const filename of filenames) {
                const item = temporary.current.get(filename);
                if (item && ids.includes(item.id)) {
                    URL.revokeObjectURL(item.url);
                    temporary.current.delete(filename);
                }
            }
            setTemporaryImages([...temporary.current.values()]);
            const current = resultRef.current;
            if (!current || !ids.includes(current.id)) return;
            const deleted = new Set(filenames);
            const images = current.images.filter((image) => !deleted.has(image.filename));
            if (!images.length) setStorageWarning(undefined);
            replaceResult({ id: current.id, images });
        },
        [replaceResult]
    );
    const applyPending = React.useCallback(
        async (change: PendingChange) => {
            if (pendingRef.current.get(change.entry.id) !== change) return;
            try {
                if (change.kind === 'put') await db.history.put(change.entry);
                else await removeHistoryImages(change.entry.id, change.filenames, db, 'fs');
                if (pendingRef.current.get(change.entry.id) === change) pendingRef.current.delete(change.entry.id);
            } catch {
                // Kept in the persistent unsaved-state banner and retried explicitly.
            }
            publishPending();
        },
        [publishPending]
    );
    const queueEntry = React.useCallback(
        async (entry: HistoryMetadata) => {
            const change: PendingChange = { kind: 'put', entry };
            pendingRef.current.set(entry.id, change);
            publishPending();
            await applyPending(change);
        },
        [applyPending, publishPending]
    );
    const syncDeleted = React.useCallback(
        async (entry: HistoryMetadata, filenames: string[], alreadySynced = false) => {
            const previous = pendingRef.current.get(entry.id);
            const effective = previous?.entry ?? entry;
            const remaining = effective.images.filter((image) => !filenames.includes(image.filename));
            if (previous?.kind === 'put' && remaining.length) {
                await queueEntry({ ...effective, images: remaining });
                return;
            }
            if (alreadySynced) {
                if (previous?.kind === 'put') pendingRef.current.delete(entry.id);
                else if (previous?.kind === 'delete')
                    pendingRef.current.set(entry.id, { ...previous, entry: { ...effective, images: remaining } });
                publishPending();
                return;
            }
            const change: PendingChange = {
                kind: 'delete',
                entry: effective,
                filenames: [...new Set([...(previous?.kind === 'delete' ? previous.filenames : []), ...filenames])]
            };
            pendingRef.current.set(entry.id, change);
            publishPending();
            await applyPending(change);
        },
        [applyPending, publishPending, queueEntry]
    );

    const migrate = React.useCallback(async (recover = false) => {
        try {
            const raw = localStorage.getItem('openaiImageHistory');
            const outcome = await migrateLegacyHistory(raw ? JSON.parse(raw) : [], db, recover);
            if (outcome.status === 'complete' && localStorage.getItem('openaiImageHistory') === raw)
                localStorage.removeItem('openaiImageHistory');
            if (alive.current) {
                setMigration(outcome);
                setMigrationError(false);
            }
        } catch {
            if (alive.current) setMigrationError(true);
        }
    }, []);
    React.useEffect(() => {
        alive.current = true;
        queueMicrotask(() => {
            if (alive.current) void migrate();
        });
        const originals = temporary.current;
        const version = selection;
        return () => {
            alive.current = false;
            version.current++;
            originals.forEach(({ url }) => URL.revokeObjectURL(url));
            originals.clear();
        };
    }, [migrate]);
    React.useEffect(() => {
        if (!temporaryCount && !pending.length) return;
        const warn = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [temporaryCount, pending.length]);

    const recordResult = React.useCallback(
        async (images: ApiImage[], usage: ApiUsage | undefined, durationMs: number, request: ImageRequestSnapshot) => {
            // Failed writes stay private until this batch is registered for manual recovery.
            const preparedUrls = new Map<string, string>();
            try {
                const processed = await prepareImages(
                    images,
                    (filename, blob) => db.images.add({ filename, blob }),
                    preparedUrls,
                    temporary.current
                );
                const entry: HistoryMetadata = {
                    id: crypto.randomUUID(),
                    timestamp: Date.now(),
                    images: processed.history,
                    storageModeUsed: processed.display[0].storageMode,
                    durationMs,
                    quality: request.quality,
                    background: request.background,
                    moderation: request.moderation,
                    output_format: request.output_format,
                    prompt: request.prompt,
                    mode: request.mode,
                    costDetails: calculateApiCost(usage, request.model),
                    model: request.model,
                    parameters: {
                        size: request.size,
                        n: request.n,
                        output_compression: request.output_compression,
                        stream: request.stream,
                        ...(request.stream ? { partial_images: request.partial_images } : {}),
                        references: request.imageFiles.map(fileIdentity),
                        ...(request.maskFile ? { mask: fileIdentity(request.maskFile) } : {})
                    }
                };
                const shown = alive.current && showTaskResult.current;
                if (alive.current) {
                    for (const filename of processed.failed) {
                        temporary.current.set(filename, { filename, id: entry.id, url: preparedUrls.get(filename)! });
                        preparedUrls.delete(filename);
                    }
                    setTemporaryImages([...temporary.current.values()]);
                }
                if (shown) {
                    selection.current++;
                    replaceResult({ id: entry.id, images: processed.display });
                    setStorageWarning(processed.history.find((image) => image.warning)?.warning?.message);
                }
                await queueEntry(entry);
                return { count: processed.display.length, shown };
            } finally {
                preparedUrls.forEach((url) => URL.revokeObjectURL(url));
            }
        },
        [queueEntry, replaceResult]
    );

    const selectHistory = React.useCallback(
        async (entry: HistoryMetadata) => {
            // A late result still belongs in history, but must not replace the user's newer selection.
            showTaskResult.current = false;
            const version = ++selection.current;
            // Check availability by key only. The viewer reads the selected Blob on demand.
            const browserFiles = entry.images
                .filter((image) => historyImageStorage(image, entry) === 'indexeddb')
                .map((image) => image.filename);
            const saved = new Set(
                browserFiles.length
                    ? await db.images
                          .where('filename')
                          .anyOf(browserFiles)
                          .primaryKeys()
                          .catch(() => [])
                    : []
            );
            if (version !== selection.current || !alive.current) return;
            const available: ResultImage[] = [];
            for (const image of entry.images) {
                const { filename } = image;
                const storageMode = historyImageStorage(image, entry);
                if (storageMode === 'fs') {
                    available.push({ filename, path: `/api/image/${filename}`, storageMode });
                } else {
                    const path = getTemporaryUrl(filename, entry.id);
                    if (path || saved.has(filename)) available.push({ filename, path, storageMode });
                }
            }
            replaceResult({ id: entry.id, images: available });
            setStorageWarning(entry.images.find((image) => image.warning)?.warning?.message);
            setError(
                available.length < entry.images.length
                    ? '部分原图不可用。历史参数仍然保留，请检查图片是否已删除。'
                    : null
            );
        },
        [getTemporaryUrl, replaceResult]
    );

    const deleteItem = React.useCallback(
        async (entry: HistoryMetadata, passwordHash: string | null) => {
            if (mutationActive.current) return false;
            mutationActive.current = true;
            setDeleting(true);
            setError(null);
            try {
                const { detached, diskFiles } = await prepareHistoryDeletion(entry, [...pendingRef.current.values()]);
                if (detached.length) {
                    removeFromResult([entry.id], detached);
                    await syncDeleted(entry, detached, true);
                }
                if (diskFiles.length) {
                    const response = await fetch('/api/image-delete', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(passwordHash ? { 'X-Workbench-Password': passwordHash } : {})
                        },
                        body: JSON.stringify({ filenames: diskFiles })
                    });
                    const data = await response.json();
                    if (!response.ok) {
                        if (data.code === 'invalid_password') onInvalidPassword();
                        throw new Error(data.error || '删除原图失败，请稍后重试。');
                    }
                    const diskDeleted = successfulDeletes(diskFiles, data.results);
                    if (diskDeleted.length) {
                        removeFromResult([entry.id], diskDeleted);
                        await syncDeleted(entry, diskDeleted);
                    }
                    const failed = diskFiles.length - diskDeleted.length;
                    if (failed) setError(`${failed} 张图片删除失败，相关历史已保留，可重试。`);
                    return failed === 0;
                }
                return true;
            } catch (cause) {
                setError(cause instanceof Error ? cause.message : '删除失败，未完成的记录已保留。');
                return false;
            } finally {
                mutationActive.current = false;
                setDeleting(false);
            }
        },
        [removeFromResult, syncDeleted, onInvalidPassword]
    );

    const clearHistory = React.useCallback(async () => {
        if (mutationActive.current) return false;
        mutationActive.current = true;
        setDeleting(true);
        try {
            const entries = await allEntries();
            const { removedFiles } = await clearHistoryRecords(entries);
            entries.forEach((entry) => pendingRef.current.delete(entry.id));
            publishPending();
            // Only deleted files are removed; newer results and unrelated selections survive.
            removeFromResult(
                entries.map((entry) => entry.id),
                removedFiles
            );
            setError(null);
            return true;
        } catch {
            setError('清空历史失败，原图和记录已保留。');
            return false;
        } finally {
            mutationActive.current = false;
            setDeleting(false);
        }
    }, [publishPending, removeFromResult, allEntries]);

    const retryPersistence = React.useCallback(async () => {
        if (mutationActive.current) return;
        mutationActive.current = true;
        setRetrying(true);
        try {
            setError(null);
            for (const change of [...pendingRef.current.values()]) await applyPending(change);
            for (const item of [...temporary.current.values()]) {
                const { id, filename, url } = item;
                if (pendingRef.current.get(id)?.kind === 'put') continue;
                try {
                    const blob = await (await fetch(url)).blob();
                    const status = await retryHistoryImage(id, filename, blob);
                    if (status !== 'saved') {
                        setError(
                            status === 'missing'
                                ? '原记录已删除或更改，未重新写入。请单独下载未保存的图片。'
                                : '已存在同名但内容不同的图片，未覆盖原图。请单独下载未保存的图片。'
                        );
                        continue;
                    }
                    temporary.current.delete(filename);
                    const work = resultRef.current;
                    if (work?.id === id) {
                        const images = work.images.map((image): ResultImage =>
                            image.path === url ? { filename, storageMode: 'indexeddb' } : image
                        );
                        resultRef.current = { id, images };
                        setResult(resultRef.current);
                    }
                    URL.revokeObjectURL(url);
                } catch {
                    /* Keep the original URL and persistent warning. */
                }
            }
            setTemporaryImages([...temporary.current.values()]);
            publishPending();
        } finally {
            mutationActive.current = false;
            setRetrying(false);
        }
    }, [applyPending, publishPending]);

    const beginTask = React.useCallback(() => {
        selection.current++;
        showTaskResult.current = true;
        replaceResult(null);
        setStorageWarning(undefined);
        setError(null);
    }, [replaceResult]);
    const toggleFavorite = async (entry: HistoryMetadata) => {
        try {
            const change = pendingRef.current.get(entry.id);
            if (change?.kind === 'put')
                await queueEntry({ ...change.entry, favorite: change.entry.favorite === 1 ? 0 : 1 });
            else
                await db.transaction('rw', db.history, async () => {
                    const current = await db.history.get(entry.id);
                    if (current) await db.history.update(entry.id, { favorite: current.favorite === 1 ? 0 : 1 });
                });
        } catch {
            setError('收藏未能保存，请重试。');
        }
    };
    return {
        history: persisted?.items ?? [],
        loadingHistory,
        recentHistory: recent.items,
        summary: summary ?? EMPTY_HISTORY_SUMMARY,
        loadingSummary: summary === undefined,
        filteredCount: persisted?.count ?? 0,
        page: persisted?.page ?? 0,
        query: filter.query,
        favoritesOnly: filter.favoritesOnly,
        setQuery: (query: string) => setFilter((value) => ({ ...value, query, page: 0 })),
        setFavoritesOnly: (favoritesOnly: boolean) => setFilter((value) => ({ ...value, favoritesOnly, page: 0 })),
        setPage: (page: number) => setFilter((value) => ({ ...value, page })),
        toggleFavorite,
        result: result?.images ?? null,
        resultId: result?.id,
        viewMode,
        setViewMode,
        error,
        setError,
        recordResult,
        selectHistory,
        deleteItem,
        clearHistory,
        beginTask,
        getTemporaryUrl,
        temporaryCount,
        temporaryImages,
        pendingCount: pending.length,
        retryPersistence,
        retrying,
        deleting,
        storageWarning,
        databaseFailed: recent.failed || persisted?.failed || summary === null,
        migration,
        migrationError,
        recoverLegacy: () => migrate(true)
    };
}
