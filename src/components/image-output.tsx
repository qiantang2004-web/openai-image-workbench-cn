'use client';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
    Loader2,
    Send,
    Grid,
    Download,
    Image as ImageIcon,
    Info,
    FolderOpen,
    CircleDashed,
    CircleCheck
} from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';

function ElapsedTimer({ startTime, className }: { startTime: number; className?: string }) {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 100);
        return () => clearInterval(id);
    }, []);
    return <span className={cn('tabular-nums', className)}>{Math.max(0, (now - startTime) / 1000).toFixed(1)} 秒</span>;
}

type ImageInfo = {
    path: string;
    filename: string;
};

type ImageOutputProps = {
    imageBatch: ImageInfo[] | null;
    viewMode: 'grid' | number;
    onViewChange: (view: 'grid' | number) => void;
    altText?: string;
    isLoading: boolean;
    loadingStartTime: number | null;
    onSendToEdit: (filename: string) => void;
    currentMode: 'generate' | 'edit';
    baseImagePreviewUrl: string | null;
    streamingPreviewImages?: Map<number, string>;
};

const getGridColsClass = (count: number): string => {
    if (count <= 1) return 'grid-cols-1';
    if (count <= 4) return 'grid-cols-2';
    if (count <= 9) return 'grid-cols-3';
    return 'grid-cols-3';
};

export function ImageOutput({
    imageBatch,
    viewMode,
    onViewChange,
    altText = '生成的图片',
    isLoading,
    loadingStartTime,
    onSendToEdit,
    currentMode,
    baseImagePreviewUrl,
    streamingPreviewImages
}: ImageOutputProps) {
    const handleSendClick = () => {
        // Send to edit only works when a single image is selected
        if (typeof viewMode === 'number' && imageBatch && imageBatch[viewMode]) {
            onSendToEdit(imageBatch[viewMode].filename);
        }
    };

    const showCarousel = imageBatch && imageBatch.length > 1;
    const isSingleImageView = typeof viewMode === 'number';
    const selectedImage = isSingleImageView && imageBatch ? imageBatch[viewMode] : null;
    const hasImages = Boolean(imageBatch?.length);
    const latestPreview =
        streamingPreviewImages && streamingPreviewImages.size > 0
            ? Array.from(streamingPreviewImages.values()).at(-1)
            : null;

    return (
        <section
            className='studio-panel border-border bg-card flex h-full min-h-[460px] w-full flex-col overflow-hidden rounded-2xl border'
            aria-label='预览画布'>
            <header className='border-border flex h-[60px] shrink-0 items-center justify-between gap-4 border-b px-5'>
                <h2 className='text-foreground flex items-center gap-2.5 text-[15px] font-semibold'>
                    <ImageIcon className='size-[18px]' strokeWidth={1.65} />
                    预览画布
                </h2>
                <span className='text-muted-foreground flex items-center gap-2 text-xs' role='status'>
                    {isLoading ? (
                        <Loader2 className='size-3.5 animate-spin' />
                    ) : hasImages ? (
                        <CircleCheck className='text-primary size-3.5' />
                    ) : (
                        <CircleDashed className='size-3.5' />
                    )}
                    {isLoading ? '生成中' : hasImages ? '已完成' : '等待生成'}
                </span>
            </header>
            <div
                className='bg-canvas relative flex min-h-[320px] w-full flex-1 items-center justify-center overflow-hidden p-5 sm:p-7'
                style={{
                    backgroundImage: 'radial-gradient(circle, var(--canvas-dot) 1px, transparent 1px)',
                    backgroundSize: '20px 20px'
                }}>
                {isLoading ? (
                    latestPreview ? (
                        <div className='relative flex h-full w-full items-center justify-center'>
                            <Image
                                src={latestPreview}
                                alt='生成过程中的预览图片'
                                fill
                                sizes='(max-width: 1023px) 90vw, 65vw'
                                className='rounded-lg object-contain'
                                loading='eager'
                                unoptimized
                            />
                            <div className='border-border bg-card/95 text-foreground absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border px-4 py-2 whitespace-nowrap'>
                                <Loader2 className='text-primary size-4 animate-spin' />
                                <p className='text-sm'>正在生成预览…</p>
                                {loadingStartTime !== null && (
                                    <ElapsedTimer
                                        startTime={loadingStartTime}
                                        className='text-muted-foreground text-xs'
                                    />
                                )}
                            </div>
                        </div>
                    ) : currentMode === 'edit' && baseImagePreviewUrl ? (
                        <div className='relative flex h-full w-full items-center justify-center'>
                            <Image
                                src={baseImagePreviewUrl}
                                alt='待编辑的原图'
                                fill
                                style={{ objectFit: 'contain' }}
                                className='blur-md filter'
                                unoptimized
                            />
                            <div className='bg-background/65 text-foreground absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-xl'>
                                <Loader2 className='text-primary size-7 animate-spin' />
                                <p>正在编辑图片…</p>
                                {loadingStartTime !== null && (
                                    <ElapsedTimer
                                        startTime={loadingStartTime}
                                        className='text-muted-foreground text-xs'
                                    />
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className='text-foreground flex flex-col items-center justify-center gap-4'>
                            <Loader2 className='text-primary size-8 animate-spin' />
                            <p className='text-sm'>正在让想法成像…</p>
                            {loadingStartTime !== null && (
                                <ElapsedTimer startTime={loadingStartTime} className='text-muted-foreground text-xs' />
                            )}
                        </div>
                    )
                ) : imageBatch && imageBatch.length > 0 ? (
                    viewMode === 'grid' ? (
                        <div
                            className={cn(
                                'grid max-h-full w-full max-w-full gap-3 overflow-y-auto p-1',
                                getGridColsClass(imageBatch.length)
                            )}>
                            {imageBatch.map((img, index) => (
                                <button
                                    type='button'
                                    key={img.filename}
                                    onClick={() => onViewChange(index)}
                                    aria-label={`查看第 ${index + 1} 张图片`}
                                    className='border-border bg-card hover:border-primary/60 focus-visible:outline-primary relative aspect-square overflow-hidden rounded-xl border transition-colors focus-visible:outline-2'>
                                    <Image
                                        src={img.path}
                                        alt={`第 ${index + 1} 张生成图片`}
                                        fill
                                        style={{ objectFit: 'contain' }}
                                        sizes='(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw'
                                        unoptimized
                                    />
                                </button>
                            ))}
                        </div>
                    ) : imageBatch[viewMode] ? (
                        <div className='relative h-full min-h-[280px] w-full'>
                            <Image
                                src={imageBatch[viewMode].path}
                                alt={altText}
                                fill
                                sizes='(max-width: 1023px) 90vw, 65vw'
                                className='rounded-lg object-contain'
                                loading='eager'
                                unoptimized
                            />
                        </div>
                    ) : (
                        <div className='text-muted-foreground text-center text-sm'>
                            <p>图片显示失败，请从历史记录重新选择。</p>
                        </div>
                    )
                ) : (
                    <div className='flex max-w-md flex-col items-center px-2 text-center'>
                        <ImageIcon className='text-muted-foreground/65 mb-6 size-14' strokeWidth={1.25} />
                        <h3 className='text-foreground text-xl font-semibold tracking-tight sm:text-[23px]'>
                            让想法在这里成像
                        </h3>
                        <p className='text-muted-foreground mt-3 text-sm leading-6'>
                            写下画面描述，或上传参考图开始创作。
                        </p>
                        <p className='text-muted-foreground/75 mt-6 text-xs tracking-wide'>
                            支持文生图 · 参考图 · 局部编辑
                        </p>
                    </div>
                )}
            </div>

            <footer className='border-border flex min-h-14 w-full shrink-0 flex-wrap items-center justify-between gap-3 border-t px-5 py-2.5'>
                {!hasImages || isLoading ? (
                    <>
                        <p className='text-muted-foreground flex items-center gap-2 text-[11px] leading-5 sm:text-xs'>
                            <Info className='size-3.5 shrink-0' />
                            生成后可下载原图，或继续编辑
                        </p>
                        <span className='text-muted-foreground flex shrink-0 items-center gap-2 text-[11px] sm:text-xs'>
                            <FolderOpen className='size-3.5' />
                            工作台存储
                        </span>
                    </>
                ) : (
                    <>
                        {showCarousel && (
                            <div className='bg-muted/50 flex max-w-full items-center gap-1.5 overflow-x-auto rounded-lg p-1'>
                                <Button
                                    variant={viewMode === 'grid' ? 'secondary' : 'ghost'}
                                    size='icon'
                                    className='size-8 rounded-md p-1'
                                    onClick={() => onViewChange('grid')}
                                    aria-label='显示网格视图'>
                                    <Grid />
                                </Button>
                                {imageBatch.map((img, index) => (
                                    <Button
                                        key={img.filename}
                                        variant='ghost'
                                        size='icon'
                                        className={cn(
                                            'size-8 overflow-hidden rounded-md p-0.5',
                                            viewMode === index
                                                ? 'ring-primary ring-offset-card ring-1 ring-offset-1'
                                                : 'opacity-60 hover:opacity-100'
                                        )}
                                        onClick={() => onViewChange(index)}
                                        aria-label={`查看第 ${index + 1} 张图片`}>
                                        <Image
                                            src={img.path}
                                            alt={`第 ${index + 1} 张图片缩略图`}
                                            width={28}
                                            height={28}
                                            className='h-full w-full object-cover'
                                            unoptimized
                                        />
                                    </Button>
                                ))}
                            </div>
                        )}

                        {!showCarousel && (
                            <span className='text-muted-foreground min-w-0 truncate text-xs'>
                                {selectedImage?.filename}
                            </span>
                        )}
                        {selectedImage && (
                            <div className='ml-auto flex shrink-0 items-center gap-2'>
                                <Button asChild variant='outline' size='sm' className='shrink-0'>
                                    <a href={selectedImage.path} download={selectedImage.filename}>
                                        <Download data-icon='inline-start' />
                                        下载原图
                                    </a>
                                </Button>
                                <Button size='sm' onClick={handleSendClick} className='shrink-0'>
                                    <Send data-icon='inline-start' />
                                    继续编辑
                                </Button>
                            </div>
                        )}
                        {viewMode === 'grid' && <span className='text-muted-foreground text-xs'>选择图片查看原图</span>}
                    </>
                )}
            </footer>
        </section>
    );
}
