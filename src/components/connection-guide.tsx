'use client';

import { useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Aperture, ArrowUpRight, Check, Info, KeyRound, Loader2, RefreshCw, Settings2, ShieldCheck, Trash2 } from 'lucide-react';
import type { ApiConfigStatus } from '@/lib/api-config';
import { ThemeToggle } from '@/components/theme-toggle';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

type ConnectionGuideProps = {
    configured: boolean | null;
    source: ApiConfigStatus['source'];
    checkFailed: boolean;
    configError: string | null;
    onRefresh: () => Promise<void>;
    onConfigChange: (config: ApiConfigStatus) => void;
    isTaskRunning: boolean;
    passwordRequired: boolean;
    clientPasswordHash: string | null;
};

async function hashPassword(password: string): Promise<string> {
    const bytes = new TextEncoder().encode(password);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function ConnectionGuide({
    configured, source, checkFailed, configError, onRefresh, onConfigChange,
    isTaskRunning, passwordRequired, clientPasswordHash
}: ConnectionGuideProps) {
    const [open, setOpen] = useState(false);
    const [apiKey, setApiKey] = useState('');
    const [accessPassword, setAccessPassword] = useState('');
    const [needsPassword, setNeedsPassword] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [pending, setPending] = useState<'save' | 'remove' | 'refresh' | null>(null);
    const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
    const pendingRef = useRef(false);
    const openerRef = useRef<HTMLButtonElement | null>(null);
    const status = checkFailed ? '配置读取失败' : configured === null ? '正在检查配置' : configured ? 'Key 已配置' : '尚未配置 API';
    const sourceLabel = { local: '页面保存', env: '环境配置', none: '尚未配置' }[source];
    const showPassword = passwordRequired || needsPassword;
    const busy = pending !== null;

    function clearDraft() {
        setApiKey('');
        setAccessPassword('');
        setConfirmRemove(false);
        setFeedback(null);
        setNeedsPassword(false);
    }

    function changeOpen(next: boolean) {
        if (!next) clearDraft();
        setOpen(next);
    }

    function openSettings(event: MouseEvent<HTMLButtonElement>) {
        openerRef.current = event.currentTarget;
        clearDraft();
        setOpen(true);
        void onRefresh();
    }

    async function refresh() {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setPending('refresh');
        setFeedback(null);
        try {
            await onRefresh();
        } finally {
            pendingRef.current = false;
            setPending(null);
        }
    }

    async function mutate(action: 'save' | 'remove') {
        if (pendingRef.current || isTaskRunning) return;
        const trimmedKey = apiKey.trim();
        if (action === 'save' && (!trimmedKey || /\s/.test(trimmedKey))) {
            setFeedback({ kind: 'error', text: '请填写完整的 API Key，密钥中不能包含空格或换行。' });
            return;
        }
        if (showPassword && !clientPasswordHash && !accessPassword) {
            setFeedback({ kind: 'error', text: '请填写工作台访问密码。' });
            return;
        }

        pendingRef.current = true;
        setPending(action);
        setFeedback(null);
        try {
            const passwordHash = accessPassword ? await hashPassword(accessPassword) : clientPasswordHash;
            const response = await fetch('/api/config', {
                method: action === 'save' ? 'PUT' : 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...(action === 'save' ? { apiKey: trimmedKey } : {}),
                    ...(passwordHash ? { passwordHash } : {})
                })
            });
            const result: ApiConfigStatus & { error?: string; code?: string } = await response.json();
            if (!response.ok) {
                if (result.code === 'invalid_password') setNeedsPassword(true);
                setFeedback({ kind: 'error', text: result.error || '配置更新失败，请稍后重试。' });
                return;
            }
            setApiKey('');
            setAccessPassword('');
            setConfirmRemove(false);
            setNeedsPassword(false);
            onConfigChange(result);
            setFeedback({
                kind: 'success',
                text: action === 'save'
                    ? '已保存，权限与额度待实际调用确认。'
                    : result.configured
                        ? '页面配置已移除，当前使用环境配置。'
                        : '页面配置已移除，当前尚未配置 API。'
            });
        } catch {
            setFeedback({ kind: 'error', text: '暂时无法更新配置，请检查工作台服务后重试。' });
        } finally {
            pendingRef.current = false;
            setPending(null);
        }
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        void mutate('save');
    }

    return (
        <>
            <header className='flex flex-wrap items-center justify-between gap-x-6 gap-y-4 pb-0.5'>
                <div className='flex items-center gap-3.5'>
                    <Aperture className='size-10 text-primary' strokeWidth={1.5} aria-hidden='true' />
                    <div>
                        <h1 className='text-[23px] leading-tight font-semibold tracking-tight sm:text-[25px]'>生图工作台</h1>
                        <p className='mt-1.5 text-[13px] text-muted-foreground'>从一个想法，开始创作。</p>
                    </div>
                </div>
                <div className='flex flex-wrap items-center gap-3 max-sm:w-full max-sm:justify-between'>
                    <span role='status' className='flex items-center gap-2 text-xs text-muted-foreground sm:mr-2'>
                        <span className={cn('size-1.5 shrink-0 rounded-full', configured && !checkFailed ? 'bg-primary' : 'bg-warning')} />
                        {status}
                    </span>
                    <ThemeToggle />
                    <Button variant='outline' size='sm' className='h-9 rounded-lg' onClick={openSettings}>
                        <Settings2 data-icon='inline-start' />API 设置
                    </Button>
                </div>
            </header>

            {(configured === false || checkFailed) && (
                <Alert className='flex min-h-11 items-center justify-between gap-3 rounded-[10px] px-3.5 py-2' role='status'>
                    <p className='flex min-w-0 items-center gap-2.5 text-xs leading-relaxed text-muted-foreground sm:text-[13px]'>
                        <Info className='size-4 shrink-0' aria-hidden='true' />
                        {checkFailed ? 'API 配置读取失败，请打开设置查看。' : '在 API 设置中填写密钥，即可开始生成。'}
                    </p>
                    <button type='button' className='flex shrink-0 items-center gap-1 rounded-md py-1 text-xs text-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring sm:text-[13px]' onClick={openSettings}>
                        打开设置<ArrowUpRight className='size-3.5' />
                    </button>
                </Alert>
            )}

            <Dialog open={open} onOpenChange={changeOpen}>
                <DialogContent className='max-h-[90dvh] overflow-y-auto rounded-2xl border-border bg-card p-6 sm:max-w-[480px] sm:p-7'
                    onCloseAutoFocus={(event) => { event.preventDefault(); openerRef.current?.focus(); }}>
                    <DialogHeader className='text-left'>
                        <div className='mb-2 flex size-10 items-center justify-center rounded-xl border border-border bg-secondary text-foreground'>
                            <KeyRound className='size-5' strokeWidth={1.6} />
                        </div>
                        <DialogTitle className='text-xl'>API 设置</DialogTitle>
                        <DialogDescription className='pt-1 text-[13px] leading-6'>连接 OpenAI 官方 API，生成与编辑图片。</DialogDescription>
                    </DialogHeader>

                    <div className='flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-xs'>
                        <span className='text-muted-foreground'>配置来源</span>
                        <span className='flex items-center gap-1.5'>
                            {configured && !checkFailed && <Check className='size-3.5' />}
                            {checkFailed ? '读取失败' : sourceLabel}
                        </span>
                    </div>

                    <form onSubmit={submit} autoComplete='off' className='flex flex-col gap-4'>
                        <div className='flex flex-col gap-2'>
                            <Label htmlFor='openai-api-key'>OpenAI API Key</Label>
                            <Input id='openai-api-key' name='openai-api-key' type='password'
                                value={apiKey} onChange={(event) => setApiKey(event.target.value)}
                                placeholder={configured ? '输入新密钥以替换，已保存的密钥不回显' : '粘贴你的 API Key'}
                                autoComplete='off' autoCapitalize='none' spellCheck={false} maxLength={4096}
                                disabled={busy || isTaskRunning} required className='studio-input h-11'
                                aria-describedby='api-key-help' />
                            <p id='api-key-help' className='text-xs leading-5 text-muted-foreground'>
                                保存后立即生效，不会自动发起生图请求。
                            </p>
                        </div>
                        {showPassword && (
                            <div className='flex flex-col gap-2'>
                                <Label htmlFor='config-access-password'>工作台访问密码</Label>
                                <Input id='config-access-password' type='password' value={accessPassword}
                                    onChange={(event) => setAccessPassword(event.target.value)}
                                    placeholder={clientPasswordHash ? '留空使用已有访问密码' : '输入工作台的操作密码'}
                                    autoComplete='off' disabled={busy || isTaskRunning} className='studio-input h-10' />
                            </div>
                        )}
                        <div className='flex flex-col gap-1.5 text-xs text-muted-foreground'>
                            <span>官方接口</span>
                            <code className='break-all text-foreground'>https://api.openai.com/v1</code>
                        </div>

                        <p className='flex items-start gap-2 text-xs leading-5 text-muted-foreground'>
                            <ShieldCheck className='mt-0.5 size-4 shrink-0' />
                            密钥以明文保存在运行工作台的主机上，浏览器仅在填写和提交时暂存。模型权限和额度在实际调用时确认。
                        </p>

                        {isTaskRunning && <Alert className='border-warning/25 bg-warning-muted text-warning'><AlertDescription className='text-warning'>有图片任务正在处理，完成后才能修改配置。</AlertDescription></Alert>}
                        {configError && !feedback && <Alert variant='destructive'><AlertDescription>{configError}</AlertDescription></Alert>}
                        {feedback && (
                            <Alert variant={feedback.kind === 'error' ? 'destructive' : 'default'} role={feedback.kind === 'error' ? 'alert' : 'status'}>
                                {feedback.kind === 'success' && <Check />}
                                <AlertDescription className={feedback.kind === 'success' ? 'text-foreground' : undefined}>{feedback.text}</AlertDescription>
                            </Alert>
                        )}

                        <Button type='submit' disabled={busy || isTaskRunning || !apiKey.trim()} className='studio-primary h-10 w-full rounded-lg'>
                            {pending === 'save' ? <Loader2 data-icon='inline-start' className='animate-spin' /> : <Check data-icon='inline-start' />}
                            {pending === 'save' ? '正在保存…' : '保存并生效'}
                        </Button>
                    </form>

                    <div className='flex flex-col gap-3 border-t border-border pt-3'>
                        {confirmRemove ? (
                            <div className='flex flex-col gap-3'>
                                <p className='text-xs leading-5 text-muted-foreground'>移除后会恢复环境配置；如果环境中也没有 Key，工作台将变为未配置。此操作不会删除图片。</p>
                                <div className='flex justify-end gap-2'>
                                    <Button type='button' variant='outline' size='sm' disabled={busy} onClick={() => setConfirmRemove(false)}>取消移除</Button>
                                    <Button type='button' variant='destructive' size='sm' disabled={busy || isTaskRunning} onClick={() => void mutate('remove')}>
                                        {pending === 'remove' ? <Loader2 data-icon='inline-start' className='animate-spin' /> : <Trash2 data-icon='inline-start' />}
                                        确认移除
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <div className='flex flex-wrap items-center justify-between gap-2'>
                                <Button type='button' variant='ghost' size='sm' disabled={busy || isTaskRunning || (source !== 'local' && !checkFailed)} onClick={() => { setFeedback(null); setConfirmRemove(true); }}>
                                    <Trash2 data-icon='inline-start' />移除页面配置
                                </Button>
                                <Button type='button' variant='ghost' size='sm' disabled={busy} onClick={() => void refresh()}>
                                    {pending === 'refresh' ? <Loader2 data-icon='inline-start' className='animate-spin' /> : <RefreshCw data-icon='inline-start' />}
                                    刷新状态
                                </Button>
                            </div>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
