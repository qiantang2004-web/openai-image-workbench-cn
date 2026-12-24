'use client';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { db } from '@/lib/db';
import {
    exportHistoryBatch,
    importHistoryBackup,
    readBrowserStorageStatus,
    readHistoryBackup,
    type BackupCursor,
    type BrowserStorageStatus,
    type PreparedBackup
} from '@/lib/history-backup';
import { useLiveQuery } from 'dexie-react-hooks';
import { DatabaseBackup, Download, FileJson, HardDrive, Loader2, RefreshCw, Upload } from 'lucide-react';
import * as React from 'react';

export type LibraryStorageDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onImported: () => void | Promise<void>;
    getTemporaryUrl?: (filename: string, id: string) => string | undefined;
    hasPendingChanges?: boolean;
};

function formatBytes(value: number | undefined): string {
    if (value === undefined) return '未知';
    return value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GiB` : `${(value / 1024 ** 2).toFixed(1)} MiB`;
}

function errorMessage(error: unknown) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'QuotaExceededError')
        return '浏览器存储空间不足，导入已回滚。请先备份并整理已有作品，或换用空间充足的浏览器。';
    return error instanceof Error ? error.message : '操作失败，请稍后重试。';
}

export function LibraryStorageDialog({
    open,
    onOpenChange,
    onImported,
    getTemporaryUrl,
    hasPendingChanges = false
}: LibraryStorageDialogProps) {
    const [storage, setStorage] = React.useState<BrowserStorageStatus>();
    const [storageRevision, setStorageRevision] = React.useState(0);
    const count = useLiveQuery(
        async () => (open ? db.history.count().catch(() => null) : undefined),
        [open, storageRevision]
    );
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string>();
    const [message, setMessage] = React.useState<string>();
    const [limit, setLimit] = React.useState('5');
    const [date, setDate] = React.useState('');
    const [cursor, setCursor] = React.useState<BackupCursor>();
    const [snapshotTime, setSnapshotTime] = React.useState<number>();
    const [finished, setFinished] = React.useState(false);
    const [download, setDownload] = React.useState<{ url: string; filename: string }>();
    const [prepared, setPrepared] = React.useState<PreparedBackup>();
    const [fileName, setFileName] = React.useState('');
    const operation = React.useRef(false);
    const fileInput = React.useRef<HTMLInputElement>(null);
    const feedback = React.useRef<HTMLDivElement>(null);
    const limitValid = Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 20;
    React.useEffect(() => {
        if (error || message) feedback.current?.scrollIntoView({ block: 'nearest' });
    }, [error, message]);

    // Capacity estimates are advisory. A slow estimate must not keep a committed import locked.
    function refreshStorage() {
        setStorage(undefined);
        setStorageRevision((value) => value + 1);
    }

    React.useEffect(() => {
        if (!open) return;
        let cancelled = false;
        readBrowserStorageStatus()
            .then((status) => {
                if (!cancelled) setStorage(status);
            })
            .catch(() => {
                if (!cancelled) setError('无法读取浏览器存储状态，请稍后刷新容量。');
            });
        return () => {
            cancelled = true;
        };
    }, [open, storageRevision]);

    React.useEffect(
        () => () => {
            if (download) URL.revokeObjectURL(download.url);
        },
        [download]
    );

    function resetBatch() {
        setCursor(undefined);
        setSnapshotTime(undefined);
        setFinished(false);
        setDownload(undefined);
        setMessage(undefined);
        setError(undefined);
    }
    function changeOpen(next: boolean) {
        if (operation.current) return;
        if (!next) {
            setStorage(undefined);
            setPrepared(undefined);
            setFileName('');
            resetBatch();
        }
        onOpenChange(next);
    }
    async function run(action: () => Promise<void>) {
        if (operation.current) return;
        operation.current = true;
        setBusy(true);
        setError(undefined);
        setMessage(undefined);
        try {
            await action();
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            operation.current = false;
            setBusy(false);
        }
    }

    async function exportBatch() {
        if (hasPendingChanges) {
            setError('尚有历史更改未保存，请先重试保存后备份。');
            return;
        }
        await run(async () => {
            const before = snapshotTime ?? (date ? new Date(`${date}T23:59:59.999`).getTime() : Date.now());
            const batch = await exportHistoryBatch({ cursor, before, limit: Number(limit), getTemporaryUrl });
            const url = URL.createObjectURL(batch.blob);
            setDownload({ url, filename: batch.filename });
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = batch.filename;
            anchor.click();
            setSnapshotTime(before);
            setCursor(batch.nextCursor ?? undefined);
            setFinished(!batch.nextCursor);
            setMessage(
                `已导出 ${batch.records} 条作品、${batch.images} 张原图（${formatBytes(batch.bytes)}）。${batch.nextCursor ? '可继续导出更早的一批。' : '此时间范围已全部导出。'}`
            );
        });
    }

    async function selectBackup(file: File) {
        setPrepared(undefined);
        setFileName('');
        await run(async () => {
            const backup = await readHistoryBackup(file);
            setPrepared(backup);
            setFileName(file.name);
            setMessage('校验完成。确认下方摘要后再导入，此时尚未写入图库。');
        });
    }

    async function confirmImport() {
        if (!prepared) return;
        await run(async () => {
            const result = await importHistoryBackup(prepared);
            setPrepared(undefined);
            setFileName('');
            resetBatch();
            try {
                await onImported();
            } catch {
                setError('作品已导入，但列表刷新失败。请重新打开图库查看。');
            }
            refreshStorage();
            setMessage(
                `已导入或恢复 ${result.imported} 条作品，跳过 ${result.skipped} 条相同作品。原图保存在当前浏览器。`
            );
        });
    }

    async function requestPersistence() {
        await run(async () => {
            if (!navigator.storage?.persist) throw new Error('此浏览器不支持请求持久存储。');
            const granted = await navigator.storage.persist();
            refreshStorage();
            setMessage(
                granted
                    ? '浏览器已授予持久存储。手动清除站点数据仍会删除作品，请继续保留备份。'
                    : '浏览器未授予持久存储。作品仍可使用，请定期备份。'
            );
        });
    }

    return (
        <Dialog open={open} onOpenChange={changeOpen}>
            <DialogContent
                className='studio-backup sm:max-w-xl'
                closeDisabled={busy}
                onEscapeKeyDown={(event) => {
                    if (busy) event.preventDefault();
                }}
                onInteractOutside={(event) => {
                    if (busy) event.preventDefault();
                }}>
                <DialogHeader>
                    <DialogTitle className='flex items-center gap-2'>
                        <DatabaseBackup className='text-selected-foreground size-5' />
                        作品备份与存储
                    </DialogTitle>
                    <DialogDescription>
                        备份原图、提示词、参数、费用与时间。不包含 API Key、密码或草稿。
                    </DialogDescription>
                </DialogHeader>
                <section className='flex min-w-0 flex-col gap-3' aria-labelledby='library-storage-title'>
                    <h3 id='library-storage-title'>
                        <HardDrive />
                        浏览器存储
                    </h3>
                    <p className='text-muted-foreground text-sm'>
                        {count === null
                            ? '作品索引读取失败。'
                            : count === undefined
                              ? '正在读取作品索引…'
                              : `共 ${count} 条作品记录。`}
                        {storage ? `已用约 ${formatBytes(storage.usage)} / 配额约 ${formatBytes(storage.quota)}。` : ''}
                    </p>
                    {storage?.usage !== undefined && storage.quota !== undefined && storage.quota > 0 && (
                        <meter min={0} max={storage.quota} value={storage.usage} aria-label='本站存储用量' />
                    )}
                    <p className='text-muted-foreground text-sm'>
                        {storage
                            ? storage.persistSupported
                                ? storage.persisted === true
                                    ? '已启用持久存储。'
                                    : storage.persisted === false
                                      ? '尚未获得持久存储。'
                                      : '持久存储状态未知。'
                                : '此浏览器不支持持久存储状态查询。'
                            : '正在查询存储状态…'}{' '}
                        {storage && !storage.estimateSupported
                            ? '容量估算接口不受支持。'
                            : '估算包含本站其他浏览器数据，不包含服务器图库。'}
                    </p>
                    {storage?.error && (
                        <p role='status' className='text-muted-foreground text-sm'>
                            {storage.error}
                        </p>
                    )}
                    <div className='flex flex-wrap gap-2'>
                        <Button
                            variant='outline'
                            size='sm'
                            disabled={busy || !storage?.persistSupported || storage.persisted === true}
                            onClick={() => void requestPersistence()}>
                            申请持久存储
                        </Button>
                        <Button variant='ghost' size='sm' disabled={busy} onClick={refreshStorage}>
                            <RefreshCw data-icon='inline-start' />
                            刷新容量
                        </Button>
                    </div>
                </section>
                <section className='flex min-w-0 flex-col gap-3' aria-labelledby='library-export-title'>
                    <h3 id='library-export-title'>
                        <Download />
                        分批导出
                    </h3>
                    <p className='text-muted-foreground text-sm'>
                        从新到旧，每批最多 20 条、原图合计 32 MiB。单条过大请逐图下载。缺失原图时会停止导出。
                    </p>
                    {hasPendingChanges && (
                        <Alert variant='destructive'>
                            <AlertDescription>尚有历史更改未保存，请先重试保存后备份。</AlertDescription>
                        </Alert>
                    )}
                    <div className='studio-export-fields'>
                        <Label
                            className='flex min-w-0 flex-1 flex-col items-start gap-2'
                            htmlFor='library-backup-limit'>
                            每批作品数
                            <Input
                                id='library-backup-limit'
                                type='number'
                                inputMode='numeric'
                                aria-invalid={!limitValid}
                                aria-describedby={!limitValid ? 'backup-limit-error' : undefined}
                                min={1}
                                max={20}
                                value={limit}
                                disabled={busy}
                                onChange={(event) => {
                                    setLimit(event.target.value);
                                    resetBatch();
                                }}
                            />
                        </Label>
                        <Label className='flex min-w-0 flex-1 flex-col items-start gap-2' htmlFor='library-backup-date'>
                            截至日期（可选）
                            <Input
                                id='library-backup-date'
                                type='date'
                                value={date}
                                disabled={busy}
                                onChange={(event) => {
                                    setDate(event.target.value);
                                    resetBatch();
                                }}
                            />
                        </Label>
                    </div>
                    {!limitValid && (
                        <p id='backup-limit-error' role='alert' className='text-danger-text'>
                            每批作品数需为 1 到 20 的整数。
                        </p>
                    )}
                    {count === 0 && <p className='text-muted-foreground'>作品库为空，可选择下方的备份文件导入。</p>}
                    <div className='flex flex-wrap gap-2'>
                        <Button
                            size='sm'
                            disabled={busy || finished || hasPendingChanges || !limitValid || count === 0}
                            onClick={() => void exportBatch()}>
                            <Download data-icon='inline-start' />
                            {cursor ? '导出更早一批' : '导出作品备份'}
                        </Button>
                        {(cursor || finished) && (
                            <Button size='sm' variant='ghost' disabled={busy} onClick={resetBatch}>
                                从头导出
                            </Button>
                        )}
                        {download && (
                            <Button variant='ghost' size='sm' asChild>
                                <a href={download.url} download={download.filename}>
                                    重新下载本批
                                </a>
                            </Button>
                        )}
                    </div>
                </section>
                <section className='flex min-w-0 flex-col gap-3' aria-labelledby='library-import-title'>
                    <h3 id='library-import-title'>
                        <Upload />
                        导入备份
                    </h3>
                    <p className='text-muted-foreground text-sm'>
                        选择不超过 48 MiB 的 JSON。校验后再确认，原图存入当前浏览器。同名异内容或记录冲突将整批回滚。
                    </p>
                    <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        className='w-full'
                        disabled={busy}
                        onClick={() => fileInput.current?.click()}>
                        <FileJson />
                        {prepared ? '重新选择备份文件' : '选择备份文件'}
                    </Button>
                    <input
                        className='hidden'
                        ref={fileInput}
                        type='file'
                        accept='.json,application/json'
                        aria-label='选择作品备份 JSON'
                        disabled={busy}
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void selectBackup(file);
                        }}
                    />
                </section>
                <div className='studio-backup-feedback' ref={feedback}>
                    {busy && (
                        <p role='status' className='text-muted-foreground flex items-center gap-2'>
                            <Loader2 size={16} className='animate-spin' />
                            正在处理，请稍候…
                        </p>
                    )}
                    {message && (
                        <p role='status' className='text-success'>
                            {message}
                        </p>
                    )}
                    {error && (
                        <Alert variant='destructive'>
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    )}
                    {prepared && (
                        <div className='bg-surface-subtle flex min-w-0 flex-col gap-2 rounded-md p-3'>
                            <p className='text-sm break-all' title={fileName}>
                                {fileName}
                            </p>
                            <p className='text-sm'>
                                {prepared.summary.records} 条作品 · {prepared.summary.images} 张原图 ·{' '}
                                {formatBytes(prepared.summary.bytes)}
                            </p>
                            <p className='text-muted-foreground text-sm'>
                                {new Date(prepared.summary.oldest).toLocaleDateString()} —{' '}
                                {new Date(prepared.summary.newest).toLocaleDateString()}
                            </p>
                            <Button disabled={busy} onClick={() => void confirmImport()}>
                                <Upload data-icon='inline-start' />
                                确认导入 {prepared.summary.records} 条作品
                            </Button>
                        </div>
                    )}
                </div>
                <Button variant='ghost' size='sm' disabled={busy} onClick={() => changeOpen(false)}>
                    关闭
                </Button>
            </DialogContent>
        </Dialog>
    );
}
