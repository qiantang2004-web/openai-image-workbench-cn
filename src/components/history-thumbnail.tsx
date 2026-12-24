'use client';

import { browserThumbnail } from '@/lib/browser-thumbnail';
import type { ImageStorageMode } from '@/lib/history-types';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileImage } from 'lucide-react';
import Image from 'next/image';
import { memo, useEffect, useState } from 'react';

export const HistoryThumbnail = memo(function HistoryThumbnail({
    filename,
    mode,
    temporaryUrl,
    grid = false,
    alt
}: {
    filename?: string;
    mode: ImageStorageMode;
    temporaryUrl?: string;
    grid?: boolean;
    alt: string;
}) {
    // Only mounted (paginated) thumbnails query their own blob, never the entire image table.
    const record = useLiveQuery(async () => {
        if (!filename || mode !== 'indexeddb') return null;
        return (await browserThumbnail(filename, temporaryUrl).catch(() => undefined)) ?? null;
    }, [filename, mode, temporaryUrl]);
    const [blobUrl, setBlobUrl] = useState<string>();
    const [failedSrc, setFailedSrc] = useState<string>();
    useEffect(() => {
        let cancelled = false;
        const url = record ? URL.createObjectURL(record) : undefined;
        queueMicrotask(() => {
            if (!cancelled) setBlobUrl(url);
        });
        return () => {
            cancelled = true;
            if (url) URL.revokeObjectURL(url);
        };
    }, [record]);
    const src = filename && mode === 'fs' ? `/api/thumbnail/${encodeURIComponent(filename)}` : blobUrl;
    const failed = (src && src === failedSrc) || (mode === 'indexeddb' && record === null);
    return src && src !== failedSrc ? (
        <Image
            src={src}
            alt={alt}
            width={150}
            height={150}
            className={grid ? 'absolute inset-0 size-full object-contain' : 'size-full object-cover'}
            unoptimized
            onError={() => setFailedSrc(src)}
        />
    ) : grid ? (
        <span className='text-muted-foreground absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-xs'>
            <FileImage aria-hidden size={20} strokeWidth={1.5} />
            {failed ? '预览不可用，点击查看原图' : '正在加载预览…'}
        </span>
    ) : (
        <div className='bg-muted text-muted-foreground flex size-full items-center justify-center'>
            <FileImage className='size-8' strokeWidth={1.5} />
        </div>
    );
});
