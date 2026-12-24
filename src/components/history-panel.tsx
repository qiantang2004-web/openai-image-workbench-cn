'use client';

import { HistoryThumbnail } from '@/components/history-thumbnail';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { getModelRates } from '@/lib/cost-utils';
import { HISTORY_PAGE_SIZE, type HistorySummary } from '@/lib/history-query';
import { historyImageStorage, type HistoryMetadata } from '@/lib/history-types';
import {
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Copy,
    Database,
    FileText,
    Images,
    Loader2,
    RotateCcw,
    Search,
    SearchX,
    Star,
    Trash2,
    X
} from 'lucide-react';
import * as React from 'react';

type HistoryPanelProps = {
    history: HistoryMetadata[];
    loading: boolean;
    loadingSummary: boolean;
    summary: HistorySummary;
    filteredCount: number;
    page: number;
    onPageChange: (page: number) => void;
    query: string;
    onQueryChange: (query: string) => void;
    favoritesOnly: boolean;
    onFavoritesChange: (value: boolean) => void;
    onToggleFavorite: (entry: HistoryMetadata) => void;
    onReuse: (entry: HistoryMetadata) => void;
    onManageStorage: () => void;
    onSelectImage: (item: HistoryMetadata) => void;
    onClearHistory: () => void;
    getImageSrc: (filename: string, id: string) => string | undefined;
    onDeleteItemRequest: (item: HistoryMetadata) => void;
    itemPendingDeleteConfirmation: HistoryMetadata | null;
    onConfirmDeletion: () => void;
    onCancelDeletion: () => void;
    deletePreferenceDialogValue: boolean;
    onDeletePreferenceDialogChange: (value: boolean) => void;
    busy?: boolean;
    skipDelete: boolean;
    onRestoreConfirmation: () => void;
};
const QUALITY = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' };
const BACKGROUND = { auto: '自动', opaque: '不透明', transparent: '透明' };
const usd = (value: number) => (value > 0 && value < 0.0001 ? '< $0.0001' : `$${value.toFixed(4)}`);

export function HistoryPanel({
    history,
    loading,
    loadingSummary,
    summary: total,
    filteredCount,
    page,
    onPageChange,
    query,
    onQueryChange,
    favoritesOnly,
    onFavoritesChange,
    onToggleFavorite,
    onReuse,
    onManageStorage,
    onSelectImage,
    onClearHistory,
    getImageSrc,
    onDeleteItemRequest,
    itemPendingDeleteConfirmation,
    onConfirmDeletion,
    onCancelDeletion,
    deletePreferenceDialogValue,
    onDeletePreferenceDialogChange,
    skipDelete,
    onRestoreConfirmation,
    busy = false
}: HistoryPanelProps) {
    const search = React.useRef<HTMLInputElement>(null);
    const resetFilters = () => {
        onQueryChange('');
        onFavoritesChange(false);
        search.current?.focus();
    };
    const [detailId, setDetailId] = React.useState<string | null>(null);
    const [totalOpen, setTotalOpen] = React.useState(false);
    const [copied, setCopied] = React.useState(false);
    const [copyError, setCopyError] = React.useState(false);
    const detail = history.find((entry) => entry.id === detailId);
    const lastPage = Math.max(0, Math.ceil(filteredCount / HISTORY_PAGE_SIZE) - 1);
    const currentPage = Math.min(page, lastPage);
    const firstImage = React.useRef<HTMLButtonElement>(null);
    const requestedPage = React.useRef<number | null>(null);
    const changePage = (next: number) => {
        requestedPage.current = next;
        onPageChange(next);
    };
    React.useLayoutEffect(() => {
        if (loading || requestedPage.current === null) return;
        const requested = requestedPage.current;
        requestedPage.current = null;
        // The old pager is unmounted while loading. Respect focus moved to another control meanwhile.
        if (requested !== currentPage || document.activeElement !== document.body) return;
        firstImage.current?.focus({ preventScroll: true });
        firstImage.current?.scrollIntoView({ block: 'nearest' });
    }, [loading, currentPage]);
    const showDetail = (entry: HistoryMetadata) => {
        setDetailId(entry.id);
        setCopied(false);
        setCopyError(false);
    };
    React.useEffect(() => {
        if (!copied) return;
        const timer = window.setTimeout(() => setCopied(false), 2000);
        return () => window.clearTimeout(timer);
    }, [copied]);
    const copyPrompt = async () => {
        if (!detail) return;
        try {
            await navigator.clipboard.writeText(detail.prompt);
            setCopied(true);
            setCopyError(false);
        } catch {
            setCopyError(true);
        }
    };
    const rates = detail?.model ? getModelRates(detail.model) : undefined;
    return (
        <div className='studio-history'>
            <header className='studio-history-heading'>
                <h2>创作记录</h2>
                <div className='studio-library-actions'>
                    <Button type='button' variant='outline' size='sm' onClick={onManageStorage}>
                        <Database />
                        备份与存储
                    </Button>
                    <Button
                        type='button'
                        variant='danger'
                        size='sm'
                        onClick={onClearHistory}
                        title={total.count ? '清空整个作品库，不限于筛选结果' : '当前没有可清空的记录'}
                        disabled={!total.count || busy}>
                        <Trash2 />
                        清空记录
                    </Button>
                </div>
            </header>
            <div className='studio-history-search'>
                <div className='studio-search-field'>
                    <Search size={17} />
                    <Input
                        ref={search}
                        aria-label='搜索创作记录'
                        placeholder='搜索提示词或模型'
                        value={query}
                        onChange={(event) => onQueryChange(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
                                event.preventDefault();
                                onQueryChange('');
                            }
                        }}
                    />
                    {query && (
                        <Button
                            type='button'
                            variant='ghost'
                            size='icon'
                            aria-label='清除搜索'
                            onClick={() => {
                                onQueryChange('');
                                search.current?.focus();
                            }}>
                            <X />
                        </Button>
                    )}
                </div>
                <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    aria-pressed={favoritesOnly}
                    onClick={() => onFavoritesChange(!favoritesOnly)}>
                    <Star fill={favoritesOnly ? 'currentColor' : 'none'} />
                    只看收藏
                </Button>
            </div>
            <div className='studio-history-summary'>
                <span aria-live='polite'>
                    {loadingSummary
                        ? '正在统计…'
                        : query || favoritesOnly
                          ? loading
                              ? '正在筛选…'
                              : `找到 ${filteredCount} / ${total.count} 次创作`
                          : `${total.count} 次创作 · ${total.images} 张图片`}
                </span>
                {total.count > 0 && (
                    <Button
                        type='button'
                        variant='ghost'
                        size='sm'
                        onClick={() => setTotalOpen(true)}
                        aria-label='查看累计费用估算'>
                        {total.unknown === total.count
                            ? '费用未提供'
                            : `${total.unknown ? '已知费用估算' : '累计估算'} ${usd(total.cost)}`}
                        <ChevronRight className='size-3.5' />
                    </Button>
                )}
            </div>
            {skipDelete && (
                <div className='studio-delete-preference' role='status'>
                    <span>单条删除已关闭确认</span>
                    <Button type='button' variant='ghost' size='sm' onClick={onRestoreConfirmation}>
                        恢复删除确认
                    </Button>
                </div>
            )}
            {loading ? (
                <div className='studio-history-empty' role='status'>
                    <Loader2 className='animate-spin' />
                    正在读取创作记录…
                </div>
            ) : !history.length ? (
                <div className='studio-history-empty'>
                    {query || favoritesOnly ? <SearchX /> : <Images />}
                    <h3>{query || favoritesOnly ? '没有找到符合条件的记录。' : '第一张作品，从这里开始。'}</h3>
                    {query || favoritesOnly ? (
                        <Button variant='outline' size='sm' onClick={resetFilters}>
                            清除筛选
                        </Button>
                    ) : (
                        <p>生成后可在这里回看图片、复用参数和备份作品。</p>
                    )}
                </div>
            ) : (
                <div className='studio-history-grid'>
                    {history.map((entry, index) => {
                        const first = entry.images[0];
                        return (
                            <article key={entry.id} className='studio-history-item'>
                                <button
                                    ref={index === 0 ? firstImage : undefined}
                                    type='button'
                                    data-slot='image-button'
                                    className='studio-history-image'
                                    title='在画布查看图片，可下载或继续编辑'
                                    onClick={() => onSelectImage(entry)}
                                    aria-label={`查看 ${new Date(entry.timestamp).toLocaleString()} 生成的图片`}>
                                    <HistoryThumbnail
                                        filename={first.filename}
                                        mode={historyImageStorage(first, entry)}
                                        temporaryUrl={getImageSrc(first.filename, entry.id)}
                                        alt={entry.prompt || '创作图片'}
                                    />
                                    {entry.images.length > 1 && (
                                        <span className='studio-image-number'>{entry.images.length} 张</span>
                                    )}
                                </button>
                                <div className='studio-history-item-copy'>
                                    <p className='studio-history-prompt'>{entry.prompt || '未记录提示词'}</p>
                                    <div className='studio-history-meta'>
                                        <span>
                                            {entry.mode === 'edit' ? '编辑' : '生成'} ·{' '}
                                            {new Date(entry.timestamp).toLocaleDateString()}
                                        </span>
                                        {entry.output_format && <span>{entry.output_format.toUpperCase()}</span>}
                                    </div>
                                    {entry.images.some((image) => image.persisted === false) && (
                                        <p className='text-warning mt-2 text-xs'>含未持久保存的原图</p>
                                    )}
                                    <div className='studio-history-actions'>
                                        <Button
                                            type='button'
                                            variant='ghost'
                                            size='sm'
                                            aria-label='查看提示词'
                                            title='查看提示词与创作详情'
                                            onClick={() => showDetail(entry)}>
                                            <FileText />
                                            详情
                                        </Button>
                                        <Button
                                            type='button'
                                            variant='ghost'
                                            size='sm'
                                            aria-label='快速复用参数'
                                            title='将参数填回草稿，确认后手动生成'
                                            onClick={() => onReuse(entry)}>
                                            <RotateCcw />
                                            复用
                                        </Button>
                                        <Button
                                            type='button'
                                            variant='ghost'
                                            size='icon'
                                            aria-label={entry.favorite === 1 ? '取消收藏' : '收藏这条记录'}
                                            aria-pressed={entry.favorite === 1}
                                            disabled={busy}
                                            onClick={() => onToggleFavorite(entry)}>
                                            <Star fill={entry.favorite === 1 ? 'currentColor' : 'none'} />
                                        </Button>
                                        <Button
                                            type='button'
                                            variant='danger'
                                            size='icon'
                                            aria-label='删除这条历史记录'
                                            title={
                                                skipDelete ? '立即删除这条记录及无其他引用的原图' : '删除这条历史记录'
                                            }
                                            disabled={busy}
                                            onClick={(event) => {
                                                if (event.detail <= 1) onDeleteItemRequest(entry);
                                            }}>
                                            <Trash2 />
                                        </Button>
                                    </div>
                                </div>
                            </article>
                        );
                    })}
                </div>
            )}
            {!loading && lastPage > 0 && (
                <nav className='studio-history-pagination' aria-label='历史分页'>
                    <Button
                        variant='outline'
                        size='sm'
                        disabled={currentPage === 0}
                        onClick={() => changePage(currentPage - 1)}>
                        <ChevronLeft />
                        上一页
                    </Button>
                    <span aria-live='polite'>
                        {currentPage + 1} / {lastPage + 1}
                    </span>
                    <Button
                        variant='outline'
                        size='sm'
                        disabled={currentPage === lastPage}
                        onClick={() => changePage(currentPage + 1)}>
                        下一页
                        <ChevronRight />
                    </Button>
                </nav>
            )}
            <Dialog
                open={!!detail}
                onOpenChange={(open) => {
                    if (!open) setDetailId(null);
                }}>
                <DialogContent className='studio-detail-dialog sm:max-w-[560px]'>
                    <DialogHeader>
                        <DialogTitle>创作详情</DialogTitle>
                        <DialogDescription>
                            {detail && (
                                <>
                                    {detail.mode === 'edit' ? '参考图编辑' : '文生图'} ·{' '}
                                    {new Date(detail.timestamp).toLocaleString()}
                                </>
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    {detail && (
                        <>
                            <p className='studio-prompt-detail' tabIndex={0}>
                                {detail.prompt || '未记录提示词'}
                            </p>
                            <div className='studio-detail-actions'>
                                <Button
                                    type='button'
                                    variant='outline'
                                    size='sm'
                                    onClick={() => void copyPrompt()}
                                    disabled={!detail.prompt}>
                                    {copied ? <Check className='text-success' /> : <Copy />}
                                    <span aria-live='polite'>{copied ? '已复制' : '复制提示词'}</span>
                                </Button>
                                <Button
                                    type='button'
                                    size='sm'
                                    onClick={() => {
                                        onReuse(detail);
                                        setDetailId(null);
                                    }}>
                                    <RotateCcw />
                                    复用参数
                                </Button>
                            </div>
                            {copyError && (
                                <p role='alert' className='text-danger-text text-sm'>
                                    无法访问剪贴板，请手动选中提示词复制。
                                </p>
                            )}
                            <dl className='studio-detail-grid'>
                                <dt>模型</dt>
                                <dd>{detail.model ?? '未记录'}</dd>
                                <dt>耗时</dt>
                                <dd>{(detail.durationMs / 1000).toFixed(1)} 秒</dd>
                                <dt>画质</dt>
                                <dd>{QUALITY[detail.quality]}</dd>
                                <dt>背景</dt>
                                <dd>{BACKGROUND[detail.background]}</dd>
                                <dt>输出格式</dt>
                                <dd>{detail.output_format?.toUpperCase() ?? '未记录'}</dd>
                                <dt>内容审核</dt>
                                <dd>{detail.moderation === 'low' ? '低' : '自动'}</dd>
                                {detail.parameters && (
                                    <>
                                        <dt>尺寸 / 张数</dt>
                                        <dd>
                                            {detail.parameters.size === 'auto'
                                                ? '自动'
                                                : detail.parameters.size.replace('x', ' × ')}{' '}
                                            / {detail.images.length} 张
                                            {detail.images.length !== detail.parameters.n &&
                                                `（请求 ${detail.parameters.n} 张）`}
                                        </dd>
                                        <dt>压缩质量</dt>
                                        <dd>
                                            {detail.parameters.output_compression === undefined
                                                ? '不适用'
                                                : `${detail.parameters.output_compression}%`}
                                        </dd>
                                        <dt>流式预览</dt>
                                        <dd>
                                            {detail.parameters.stream ? '开启' : '关闭'}
                                            {detail.parameters.stream &&
                                                detail.parameters.partial_images !== undefined &&
                                                ` · 请求 ${detail.parameters.partial_images} 张`}
                                        </dd>
                                        {detail.parameters.references.length > 0 && (
                                            <>
                                                <dt>参考图</dt>
                                                <dd>
                                                    {detail.parameters.references.map((file) => file.name).join('、')}
                                                </dd>
                                            </>
                                        )}
                                        {detail.parameters.mask && (
                                            <>
                                                <dt>蒙版</dt>
                                                <dd>{detail.parameters.mask.name}</dd>
                                            </>
                                        )}
                                    </>
                                )}
                                <dt>存储位置</dt>
                                <dd>
                                    {[
                                        ...new Set(
                                            detail.images.map((image) =>
                                                historyImageStorage(image, detail) === 'fs'
                                                    ? '工作台磁盘'
                                                    : '当前浏览器'
                                            )
                                        )
                                    ].join('、')}
                                </dd>
                            </dl>
                            <details className='studio-cost-detail'>
                                <summary className='studio-disclosure'>
                                    费用估算{' '}
                                    <span className='ml-2 tabular-nums'>
                                        {detail.costDetails ? usd(detail.costDetails.estimated_cost_usd) : '未提供'}
                                    </span>
                                    <ChevronDown size={16} />
                                </summary>
                                {detail.costDetails ? (
                                    <>
                                        <dl className='studio-detail-grid'>
                                            <dt>文本输入</dt>
                                            <dd>{detail.costDetails.text_input_tokens.toLocaleString()} tokens</dd>
                                            <dt>图像输入</dt>
                                            <dd>{detail.costDetails.image_input_tokens.toLocaleString()} tokens</dd>
                                            <dt>图像输出</dt>
                                            <dd>{detail.costDetails.image_output_tokens.toLocaleString()} tokens</dd>
                                        </dl>
                                        {rates && (
                                            <p className='text-muted-foreground mt-3 text-xs leading-5'>
                                                参考单价 / 百万 tokens：文本输入 ${rates.textInputPerMillion}，图像输入
                                                ${rates.imageInputPerMillion}，图像输出 ${rates.imageOutputPerMillion}。
                                            </p>
                                        )}
                                    </>
                                ) : (
                                    <p className='text-muted-foreground text-sm'>接口未提供完整用量，无法估算。</p>
                                )}
                                <p className='text-muted-foreground mt-3 text-xs'>以官方账单为准，不代表账户余额。</p>
                            </details>
                        </>
                    )}
                </DialogContent>
            </Dialog>
            <Dialog open={totalOpen} onOpenChange={setTotalOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>累计费用估算</DialogTitle>
                        <DialogDescription>仅统计当前保留的记录，已删除记录的费用不包含在内。</DialogDescription>
                    </DialogHeader>
                    <p className='studio-total-cost'>{total.unknown === total.count ? '无法估算' : usd(total.cost)}</p>
                    <p className='text-muted-foreground text-sm'>
                        {total.images} 张图片 · {total.unknown} 条记录缺少用量。以官方账单为准。
                    </p>
                </DialogContent>
            </Dialog>
            <Dialog
                open={!!itemPendingDeleteConfirmation}
                onOpenChange={(open) => {
                    if (!open && !busy) onCancelDeletion();
                }}>
                <DialogContent closeDisabled={busy}>
                    <DialogHeader>
                        <DialogTitle>确认删除</DialogTitle>
                        <DialogDescription>
                            删除这条记录及其 {itemPendingDeleteConfirmation?.images.length ?? 0}{' '}
                            张原图？当前作品库中其他记录仍在使用的原图会保留。删除后无法恢复。
                        </DialogDescription>
                    </DialogHeader>
                    {itemPendingDeleteConfirmation && (
                        <p className='studio-delete-target'>{itemPendingDeleteConfirmation.prompt || '未命名作品'}</p>
                    )}
                    <label className='text-muted-foreground flex cursor-pointer items-center gap-2 text-[13px]'>
                        <Checkbox
                            checked={deletePreferenceDialogValue}
                            onCheckedChange={(value) => onDeletePreferenceDialogChange(!!value)}
                        />
                        删除单条记录时不再询问
                    </label>
                    <DialogFooter>
                        <Button variant='outline' onClick={onCancelDeletion} disabled={busy}>
                            取消
                        </Button>
                        <Button variant='destructive' onClick={onConfirmDeletion} disabled={busy} aria-busy={busy}>
                            {busy ? <Loader2 className='animate-spin' /> : <Trash2 />}删除
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
