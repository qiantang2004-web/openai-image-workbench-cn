'use client';

import type { HistoryMetadata } from '@/app/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    DialogFooter,
    DialogClose
} from '@/components/ui/dialog';
import { getModelRates, tokensToUsd, type ModelRates } from '@/lib/cost-utils';
import { GPT_IMAGE_MODELS, type GptImageModel } from '@/lib/models';
import { cn } from '@/lib/utils';
import {
    Copy,
    Check,
    Layers,
    DollarSign,
    Pencil,
    Sparkles as SparklesIcon,
    HardDrive,
    Database,
    FileImage,
    Trash2,
    Inbox
} from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';

type HistoryPanelProps = {
    history: HistoryMetadata[];
    onSelectImage: (item: HistoryMetadata) => void;
    onClearHistory: () => void;
    getImageSrc: (filename: string) => string | undefined;
    onDeleteItemRequest: (item: HistoryMetadata) => void;
    itemPendingDeleteConfirmation: HistoryMetadata | null;
    onConfirmDeletion: () => void;
    onCancelDeletion: () => void;
    deletePreferenceDialogValue: boolean;
    onDeletePreferenceDialogChange: (isChecked: boolean) => void;
};

const formatDuration = (ms: number): string => {
    if (ms < 1000) {
        return `${ms} 毫秒`;
    }
    return `${(ms / 1000).toFixed(1)} 秒`;
};

const formatUsd = (tokens: number, perMillion: number): string => tokensToUsd(tokens, perMillion).toFixed(4);

const QUALITY_LABELS: Record<HistoryMetadata['quality'], string> = {
    auto: '自动',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '超高',
    max: '最高'
};
const BACKGROUND_LABELS: Record<HistoryMetadata['background'], string> = {
    auto: '自动',
    opaque: '不透明',
    transparent: '透明'
};
const MODERATION_LABELS: Record<HistoryMetadata['moderation'], string> = { auto: '自动', low: '低' };

// Selectable models grouped by identical pricing, for the total-cost summary.
const RATE_GROUPS = GPT_IMAGE_MODELS.reduce<{ rates: ModelRates; models: GptImageModel[] }[]>((groups, model) => {
    const rates = getModelRates(model);
    const group = groups.find(
        (g) =>
            g.rates.textInputPerMillion === rates.textInputPerMillion &&
            g.rates.imageInputPerMillion === rates.imageInputPerMillion &&
            g.rates.imageOutputPerMillion === rates.imageOutputPerMillion
    );
    if (group) {
        group.models.push(model);
    } else {
        groups.push({ rates, models: [model] });
    }
    return groups;
}, []);

function HistoryPanelImpl({
    history,
    onSelectImage,
    onClearHistory,
    getImageSrc,
    onDeleteItemRequest,
    itemPendingDeleteConfirmation,
    onConfirmDeletion,
    onCancelDeletion,
    deletePreferenceDialogValue,
    onDeletePreferenceDialogChange
}: HistoryPanelProps) {
    const [openPromptDialogTimestamp, setOpenPromptDialogTimestamp] = React.useState<number | null>(null);
    const [openCostDialogTimestamp, setOpenCostDialogTimestamp] = React.useState<number | null>(null);
    const [isTotalCostDialogOpen, setIsTotalCostDialogOpen] = React.useState(false);
    const [copiedTimestamp, setCopiedTimestamp] = React.useState<number | null>(null);

    const { totalCost, totalImages, knownCostImages, unknownCostEntries } = React.useMemo(() => {
        let cost = 0;
        let images = 0;
        let knownImages = 0;
        let unknownEntries = 0;
        history.forEach((item) => {
            if (item.costDetails) {
                cost += item.costDetails.estimated_cost_usd;
                knownImages += item.images?.length ?? 0;
            } else {
                unknownEntries += 1;
            }
            images += item.images?.length ?? 0;
        });

        return {
            totalCost: Math.round(cost * 10000) / 10000,
            totalImages: images,
            knownCostImages: knownImages,
            unknownCostEntries: unknownEntries
        };
    }, [history]);

    const averageCost = knownCostImages > 0 ? totalCost / knownCostImages : null;

    const handleCopy = async (text: string | null | undefined, timestamp: number) => {
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            setCopiedTimestamp(timestamp);
            setTimeout(() => setCopiedTimestamp(null), 1500);
        } catch (err) {
            console.error('Failed to copy text: ', err);
        }
    };

    return (
        <Card className='studio-panel border-border bg-card flex w-full flex-col gap-0 overflow-hidden rounded-2xl border py-0 shadow-none'>
            <CardHeader className='border-border flex min-h-[60px] flex-row flex-wrap items-center justify-between gap-3 border-b px-5 py-3 [.border-b]:pb-3'>
                <div className='flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5'>
                    <CardTitle className='text-foreground text-base font-semibold'>创作记录</CardTitle>
                    <CardDescription className='border-border basis-full text-[11px] sm:basis-auto sm:border-l sm:pl-3 sm:text-xs'>
                        历史仅保存在当前浏览器
                    </CardDescription>
                    {history.length > 0 && (
                        <Dialog open={isTotalCostDialogOpen} onOpenChange={setIsTotalCostDialogOpen}>
                            <DialogTrigger asChild>
                                <button
                                    className='border-primary/15 bg-primary/10 text-primary hover:bg-primary/15 flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors'
                                    aria-label='查看累计费用估算'>
                                    {knownCostImages > 0
                                        ? `${unknownCostEntries > 0 ? '已知费用估算' : '累计估算'}：$${totalCost.toFixed(4)}`
                                        : '费用未提供'}
                                </button>
                            </DialogTrigger>
                            <DialogContent className='border-border bg-card text-foreground max-h-[85vh] overflow-y-auto rounded-2xl sm:max-w-[450px]'>
                                <DialogHeader>
                                    <DialogTitle className='text-foreground'>累计费用估算</DialogTitle>
                                    {/* Add sr-only description for accessibility */}
                                    <DialogDescription className='text-muted-foreground text-xs'>
                                        仅统计当前浏览器的历史记录，以 OpenAI 官方账单为准，不代表账户余额。
                                    </DialogDescription>
                                </DialogHeader>
                                <div className='text-muted-foreground flex flex-col gap-2 pt-1 text-xs'>
                                    {RATE_GROUPS.map(({ rates, models }) => (
                                        <div key={models.join(',')} className='flex flex-col gap-1'>
                                            <p className='font-medium'>{models.join(', ')}:</p>
                                            <ul className='list-disc pl-4'>
                                                <li>文本输入： ${rates.textInputPerMillion} / 百万 token</li>
                                                <li>图像输入： ${rates.imageInputPerMillion} / 百万 token</li>
                                                <li>图像输出： ${rates.imageOutputPerMillion} / 百万 token</li>
                                            </ul>
                                        </div>
                                    ))}
                                </div>
                                <div className='text-muted-foreground flex flex-col gap-3 py-4 text-sm'>
                                    <div className='flex justify-between'>
                                        <span>历史图片总数：</span> <span>{totalImages.toLocaleString()}</span>
                                    </div>
                                    <div className='flex justify-between'>
                                        <span>平均每张估算（已知费用）：</span>
                                        <span>{averageCost === null ? '无法估算' : `$${averageCost.toFixed(4)}`}</span>
                                    </div>
                                    <hr className='border-border my-2' />
                                    <div className='text-foreground flex justify-between font-medium'>
                                        <span>{unknownCostEntries > 0 ? '已知费用估算合计：' : '估算总费用：'}</span>
                                        <span>{knownCostImages > 0 ? `$${totalCost.toFixed(4)}` : '无法估算'}</span>
                                    </div>
                                    {unknownCostEntries > 0 && (
                                        <p className='text-muted-foreground text-xs'>
                                            {unknownCostEntries} 条记录未返回完整用量，未计入费用合计和均价。
                                        </p>
                                    )}
                                </div>
                                <DialogFooter>
                                    <DialogClose asChild>
                                        <Button type='button' variant='secondary' size='sm' className='rounded-lg'>
                                            关闭
                                        </Button>
                                    </DialogClose>
                                </DialogFooter>
                            </DialogContent>
                        </Dialog>
                    )}
                </div>
                <Button
                    variant='outline'
                    size='sm'
                    onClick={onClearHistory}
                    disabled={history.length === 0}
                    className='shrink-0'>
                    <Trash2 data-icon='inline-start' />
                    清空记录
                </Button>
            </CardHeader>
            <CardContent className={cn('overflow-y-auto', history.length === 0 ? 'p-0' : 'p-5')}>
                {history.length === 0 ? (
                    <div className='text-muted-foreground flex min-h-[135px] flex-col items-center justify-center gap-3 px-5 py-6'>
                        <Inbox className='text-muted-foreground/75 size-10' strokeWidth={1.3} />
                        <p className='text-center text-sm'>还没有作品，开始你的第一次创作吧。</p>
                    </div>
                ) : (
                    <div className='grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5'>
                        {[...history].map((item) => {
                            const firstImage = item.images?.[0];
                            const imageCount = item.images?.length ?? 0;
                            const isMultiImage = imageCount > 1;
                            const itemKey = item.timestamp;
                            const originalStorageMode = item.storageModeUsed || 'fs';
                            const outputFormat = item.output_format || 'png';
                            const model = item.model ?? 'gpt-image-1';

                            let thumbnailUrl: string | undefined;
                            if (firstImage) {
                                if (originalStorageMode === 'indexeddb') {
                                    thumbnailUrl = getImageSrc(firstImage.filename);
                                } else {
                                    thumbnailUrl = `/api/image/${firstImage.filename}`;
                                }
                            }

                            return (
                                <div
                                    key={itemKey}
                                    className='border-border bg-background/25 flex min-w-0 flex-col overflow-hidden rounded-xl border'>
                                    <div className='group relative'>
                                        <button
                                            onClick={() => onSelectImage(item)}
                                            className='bg-muted/30 focus-visible:outline-primary relative block aspect-square w-full overflow-hidden transition-all duration-150 hover:brightness-110 focus-visible:outline-2 focus-visible:-outline-offset-2'
                                            aria-label={`查看 ${new Date(item.timestamp).toLocaleString()} 生成的图片`}>
                                            {thumbnailUrl ? (
                                                <Image
                                                    src={thumbnailUrl}
                                                    alt={`${new Date(item.timestamp).toLocaleString()} 生成的图片预览`}
                                                    width={150}
                                                    height={150}
                                                    className='size-full object-cover'
                                                    unoptimized
                                                />
                                            ) : (
                                                <div className='bg-muted text-muted-foreground flex size-full items-center justify-center'>
                                                    <FileImage className='size-8' strokeWidth={1.5} />
                                                </div>
                                            )}
                                            <div className='pointer-events-none absolute top-2 left-2 flex items-center gap-1 rounded-md border border-border bg-overlay/90 px-1.5 py-1 text-[10px] text-overlay-foreground'>
                                                {item.mode === 'edit' ? (
                                                    <Pencil size={12} />
                                                ) : (
                                                    <SparklesIcon size={12} />
                                                )}
                                                {item.mode === 'edit' ? '编辑' : '生成'}
                                            </div>
                                            <div className='pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-center gap-1'>
                                                <div className='flex items-center gap-1 rounded-md border border-border bg-overlay/90 px-1.5 py-1 text-[10px] text-overlay-foreground/90'>
                                                    {originalStorageMode === 'fs' ? (
                                                        <HardDrive size={12} className='text-muted-foreground' />
                                                    ) : (
                                                        <Database size={12} className='text-primary' />
                                                    )}
                                                    <span>{originalStorageMode === 'fs' ? '磁盘' : '浏览器'}</span>
                                                </div>
                                                {item.output_format && (
                                                    <div className='flex items-center gap-1 rounded-md border border-border bg-overlay/90 px-1.5 py-1 text-[10px] text-overlay-foreground/90'>
                                                        <FileImage size={12} className='text-muted-foreground' />
                                                        <span>{outputFormat.toUpperCase()}</span>
                                                    </div>
                                                )}
                                                {isMultiImage && (
                                                    <div className='flex items-center gap-1 rounded-md border border-border bg-overlay/90 px-1.5 py-1 text-[10px] text-overlay-foreground/90'>
                                                        <Layers size={12} />
                                                        {imageCount} 张
                                                    </div>
                                                )}
                                            </div>
                                        </button>
                                        {item.costDetails && (
                                            <Dialog
                                                open={openCostDialogTimestamp === itemKey}
                                                onOpenChange={(isOpen) => !isOpen && setOpenCostDialogTimestamp(null)}>
                                                <DialogTrigger asChild>
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setOpenCostDialogTimestamp(itemKey);
                                                        }}
                                                        className='border-primary/20 bg-card/95 text-primary hover:bg-muted absolute top-2 right-2 flex items-center gap-0.5 rounded-md border px-1.5 py-1 text-[10px] transition-colors'
                                                        aria-label='查看费用估算明细'>
                                                        约
                                                        <DollarSign size={12} />
                                                        {item.costDetails.estimated_cost_usd.toFixed(4)}
                                                    </button>
                                                </DialogTrigger>
                                                <DialogContent className='border-border bg-card text-foreground max-h-[85vh] overflow-y-auto rounded-2xl sm:max-w-[450px]'>
                                                    <DialogHeader>
                                                        <DialogTitle className='text-foreground'>
                                                            费用估算明细
                                                        </DialogTitle>
                                                        <DialogDescription className='text-muted-foreground text-xs'>
                                                            本次生成的费用估算，以 OpenAI 官方账单为准。
                                                        </DialogDescription>
                                                    </DialogHeader>
                                                    {(() => {
                                                        const rates = getModelRates(model);
                                                        return (
                                                            <>
                                                                <div className='text-muted-foreground flex flex-col gap-1 pt-1 text-xs'>
                                                                    <p>{model} 估算单价：</p>
                                                                    <ul className='list-disc pl-4'>
                                                                        <li>
                                                                            文本输入： ${rates.textInputPerMillion} /
                                                                            百万 token
                                                                        </li>
                                                                        <li>
                                                                            图像输入： ${rates.imageInputPerMillion} /
                                                                            百万 token
                                                                        </li>
                                                                        <li>
                                                                            图像输出： ${rates.imageOutputPerMillion} /
                                                                            百万 token
                                                                        </li>
                                                                    </ul>
                                                                </div>
                                                                <div className='text-muted-foreground flex flex-col gap-3 py-4 text-sm'>
                                                                    <div className='flex justify-between'>
                                                                        <span>文本输入 token：</span>{' '}
                                                                        <span>
                                                                            {item.costDetails.text_input_tokens.toLocaleString()}{' '}
                                                                            (~$
                                                                            {formatUsd(
                                                                                item.costDetails.text_input_tokens,
                                                                                rates.textInputPerMillion
                                                                            )}
                                                                            )
                                                                        </span>
                                                                    </div>
                                                                    {item.costDetails.image_input_tokens > 0 && (
                                                                        <div className='flex justify-between'>
                                                                            <span>图像输入 token：</span>{' '}
                                                                            <span>
                                                                                {item.costDetails.image_input_tokens.toLocaleString()}{' '}
                                                                                (~$
                                                                                {formatUsd(
                                                                                    item.costDetails.image_input_tokens,
                                                                                    rates.imageInputPerMillion
                                                                                )}
                                                                                )
                                                                            </span>
                                                                        </div>
                                                                    )}
                                                                    <div className='flex justify-between'>
                                                                        <span>图像输出 token：</span>{' '}
                                                                        <span>
                                                                            {item.costDetails.image_output_tokens.toLocaleString()}{' '}
                                                                            (~$
                                                                            {formatUsd(
                                                                                item.costDetails.image_output_tokens,
                                                                                rates.imageOutputPerMillion
                                                                            )}
                                                                            )
                                                                        </span>
                                                                    </div>
                                                                    <hr className='border-border my-2' />
                                                                    <div className='text-foreground flex justify-between font-medium'>
                                                                        <span>估算总费用：</span>
                                                                        <span>
                                                                            $
                                                                            {item.costDetails.estimated_cost_usd.toFixed(
                                                                                4
                                                                            )}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </>
                                                        );
                                                    })()}
                                                    <DialogFooter>
                                                        <DialogClose asChild>
                                                            <Button
                                                                type='button'
                                                                variant='secondary'
                                                                size='sm'
                                                                className='rounded-lg'>
                                                                关闭
                                                            </Button>
                                                        </DialogClose>
                                                    </DialogFooter>
                                                </DialogContent>
                                            </Dialog>
                                        )}
                                        {!item.costDetails && (
                                            <span className='bg-card/90 text-muted-foreground absolute top-2 right-2 rounded-md px-1.5 py-1 text-[10px]'>
                                                费用未提供
                                            </span>
                                        )}
                                    </div>

                                    <div className='border-border text-muted-foreground flex flex-col gap-1.5 border-t p-3 text-[11px]'>
                                        <p title={`生成时间： ${new Date(item.timestamp).toLocaleString()}`}>
                                            <span className='text-foreground/85 font-medium'>耗时：</span>{' '}
                                            {formatDuration(item.durationMs)}
                                        </p>
                                        <p className='truncate' title={model}>
                                            <span className='text-foreground/85 font-medium'>模型：</span> {model}
                                        </p>
                                        <p>
                                            <span className='text-foreground/85 font-medium'>画质：</span>{' '}
                                            {QUALITY_LABELS[item.quality] ?? item.quality}
                                        </p>
                                        <p>
                                            <span className='text-foreground/85 font-medium'>背景：</span>{' '}
                                            {BACKGROUND_LABELS[item.background] ?? item.background}
                                        </p>
                                        <p>
                                            <span className='text-foreground/85 font-medium'>审核：</span>{' '}
                                            {MODERATION_LABELS[item.moderation] ?? item.moderation}
                                        </p>
                                        <div className='mt-2 flex items-center gap-1'>
                                            <Dialog
                                                open={openPromptDialogTimestamp === itemKey}
                                                onOpenChange={(isOpen) =>
                                                    !isOpen && setOpenPromptDialogTimestamp(null)
                                                }>
                                                <DialogTrigger asChild>
                                                    <Button
                                                        variant='outline'
                                                        size='sm'
                                                        className='h-7 flex-grow px-2 text-[11px]'
                                                        onClick={() => setOpenPromptDialogTimestamp(itemKey)}>
                                                        查看提示词
                                                    </Button>
                                                </DialogTrigger>
                                                <DialogContent className='border-border bg-card text-foreground max-h-[85vh] overflow-y-auto rounded-2xl sm:max-w-[625px]'>
                                                    <DialogHeader>
                                                        <DialogTitle className='text-foreground'>提示词</DialogTitle>
                                                        <DialogDescription className='sr-only'>
                                                            生成这组图片时使用的完整提示词。
                                                        </DialogDescription>
                                                    </DialogHeader>
                                                    <div className='border-border bg-muted/50 text-foreground/85 max-h-[400px] overflow-y-auto rounded-xl border p-4 text-sm leading-7'>
                                                        {item.prompt || '未记录提示词。'}
                                                    </div>
                                                    <DialogFooter>
                                                        <Button
                                                            variant='outline'
                                                            size='sm'
                                                            onClick={() => handleCopy(item.prompt, itemKey)}
                                                            className='rounded-lg'>
                                                            {copiedTimestamp === itemKey ? (
                                                                <Check data-icon='inline-start' />
                                                            ) : (
                                                                <Copy data-icon='inline-start' />
                                                            )}
                                                            {copiedTimestamp === itemKey ? '已复制' : '复制'}
                                                        </Button>
                                                        <DialogClose asChild>
                                                            <Button
                                                                type='button'
                                                                variant='secondary'
                                                                size='sm'
                                                                className='rounded-lg'>
                                                                关闭
                                                            </Button>
                                                        </DialogClose>
                                                    </DialogFooter>
                                                </DialogContent>
                                            </Dialog>
                                            <Dialog
                                                open={itemPendingDeleteConfirmation?.timestamp === item.timestamp}
                                                onOpenChange={(isOpen) => {
                                                    if (!isOpen) onCancelDeletion();
                                                }}>
                                                <DialogTrigger asChild>
                                                    <Button
                                                        variant='ghost'
                                                        size='icon'
                                                        className='size-7'
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            onDeleteItemRequest(item);
                                                        }}
                                                        aria-label='删除这条历史记录'>
                                                        <Trash2 />
                                                    </Button>
                                                </DialogTrigger>
                                                <DialogContent className='border-border bg-card text-foreground max-h-[85vh] overflow-y-auto rounded-2xl sm:max-w-md'>
                                                    <DialogHeader>
                                                        <DialogTitle className='text-foreground'>确认删除</DialogTitle>
                                                        <DialogDescription className='text-muted-foreground pt-2'>
                                                            确认删除这条历史记录及其 {item.images.length}{' '}
                                                            张图片？删除后无法恢复。
                                                        </DialogDescription>
                                                    </DialogHeader>
                                                    <div className='flex items-center gap-2 py-2'>
                                                        <Checkbox
                                                            id={`dont-ask-${item.timestamp}`}
                                                            checked={deletePreferenceDialogValue}
                                                            onCheckedChange={(checked) =>
                                                                onDeletePreferenceDialogChange(!!checked)
                                                            }
                                                            className='shrink-0'
                                                        />
                                                        <label
                                                            htmlFor={`dont-ask-${item.timestamp}`}
                                                            className='text-muted-foreground text-sm leading-none font-medium peer-disabled:cursor-not-allowed peer-disabled:opacity-70'>
                                                            以后不再询问
                                                        </label>
                                                    </div>
                                                    <DialogFooter className='gap-2 sm:justify-end'>
                                                        <Button
                                                            type='button'
                                                            variant='outline'
                                                            size='sm'
                                                            onClick={onCancelDeletion}
                                                            className='rounded-lg'>
                                                            取消
                                                        </Button>
                                                        <Button
                                                            type='button'
                                                            variant='destructive'
                                                            size='sm'
                                                            onClick={onConfirmDeletion}
                                                            className='rounded-lg'>
                                                            删除
                                                        </Button>
                                                    </DialogFooter>
                                                </DialogContent>
                                            </Dialog>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

export const HistoryPanel = React.memo(HistoryPanelImpl);
