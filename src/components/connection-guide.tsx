'use client';

import { ThemeToggle } from '@/components/theme-toggle';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ApiConfigStatus } from '@/lib/api-config';
import { hashClientPassword } from '@/lib/client-password';
import {
    Aperture,
    ArrowLeft,
    Check,
    History,
    KeyRound,
    Loader2,
    RefreshCw,
    Settings2,
    ShieldCheck,
    Trash2
} from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';

type ConnectionGuideProps = {
    historyOpen: boolean;
    onToggleHistory: () => void;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    configured: boolean | null;
    source: ApiConfigStatus['source'];
    checkFailed: boolean;
    configError: string | null;
    onRefresh: () => Promise<void>;
    onConfigChange: (config: ApiConfigStatus) => void;
    isTaskRunning: boolean;
    passwordRequired: boolean;
    clientPasswordHash: string | null;
    onPasswordAccepted?: (hash: string) => void;
};

export function ConnectionGuide({
    historyOpen,
    onToggleHistory,
    open,
    onOpenChange,
    configured,
    source,
    checkFailed,
    configError,
    onRefresh,
    onConfigChange,
    isTaskRunning,
    passwordRequired,
    clientPasswordHash,
    onPasswordAccepted
}: ConnectionGuideProps) {
    const [apiKey, setApiKey] = useState('');
    const [accessPassword, setAccessPassword] = useState('');
    const [needsPassword, setNeedsPassword] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [pending, setPending] = useState<'save' | 'remove' | 'refresh' | null>(null);
    const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
    const pendingRef = useRef(false);
    const status = checkFailed
        ? '配置读取失败'
        : configured === null
          ? '正在检查配置'
          : configured
            ? 'Key 已配置'
            : '尚未配置 API';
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
        if (!next && pendingRef.current && pending !== 'refresh') return;
        if (!next) clearDraft();
        onOpenChange(next);
    }

    function openSettings() {
        clearDraft();
        onOpenChange(true);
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
            const passwordHash = accessPassword ? await hashClientPassword(accessPassword) : clientPasswordHash;
            const response = await fetch('/api/config', {
                method: action === 'save' ? 'PUT' : 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                    ...(passwordHash ? { 'X-Workbench-Password': passwordHash } : {})
                },
                body: JSON.stringify(action === 'save' ? { apiKey: trimmedKey } : {})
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
            if (passwordHash) onPasswordAccepted?.(passwordHash);
            onConfigChange(result);
            setFeedback({
                kind: 'success',
                text:
                    action === 'save'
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
            <header className='studio-header'>
                <div className='studio-brand'>
                    <span className='studio-mark' aria-hidden='true'>
                        <Aperture size={22} />
                    </span>
                    <h1 className='studio-wordmark'>OpenImage</h1>
                    <span className='studio-brand-name'>生图工作台</span>
                </div>
                <div className='studio-header-actions'>
                    <div className='studio-header-library'>
                        <Button
                            type='button'
                            variant='ghost'
                            size='sm'
                            onClick={onToggleHistory}
                            aria-controls={historyOpen ? 'studio-panel-canvas' : 'studio-panel-history'}>
                            {historyOpen ? <ArrowLeft /> : <History />}
                            {historyOpen ? '返回画布' : '创作记录'}
                        </Button>
                    </div>
                    <ThemeToggle />
                    <Button
                        variant='outline'
                        size='sm'
                        className='studio-settings-button'
                        onClick={openSettings}
                        title={status}
                        aria-describedby='api-status'
                        aria-label='API 设置'>
                        <Settings2 />
                        API 设置
                        <span
                            className='studio-config-dot'
                            aria-hidden='true'
                            data-state={
                                checkFailed
                                    ? 'error'
                                    : configured === null
                                      ? 'checking'
                                      : configured
                                        ? 'ready'
                                        : 'missing'
                            }
                        />
                    </Button>
                    <span id='api-status' role='status' className='sr-only'>
                        {status}
                    </span>
                </div>
            </header>

            <Dialog open={open} onOpenChange={changeOpen}>
                <DialogContent
                    closeDisabled={pending === 'save' || pending === 'remove'}
                    className='border-border bg-card max-h-[90dvh] overflow-y-auto sm:max-w-[480px]'>
                    <DialogHeader>
                        <DialogTitle className='flex items-center gap-2'>
                            <KeyRound className='text-selected-foreground size-5' />
                            API 设置
                        </DialogTitle>
                        <DialogDescription className='pt-1 text-[13px] leading-6'>
                            连接 OpenAI 官方 API，生成与编辑图片。
                        </DialogDescription>
                    </DialogHeader>

                    <div className='bg-surface-subtle flex items-center justify-between gap-3 rounded-md px-3 py-2.5 text-[13px]'>
                        <span className='text-muted-foreground'>配置来源</span>
                        <span className='flex items-center gap-1.5'>
                            {configured && !checkFailed && <Check className='size-3.5' />}
                            {checkFailed ? '读取失败' : sourceLabel}
                        </span>
                    </div>

                    <form onSubmit={submit} autoComplete='off' className='flex flex-col gap-4'>
                        <div className='flex flex-col gap-2'>
                            <Label htmlFor='openai-api-key'>OpenAI API Key</Label>
                            <Input
                                id='openai-api-key'
                                name='openai-api-key'
                                type='password'
                                value={apiKey}
                                onChange={(event) => setApiKey(event.target.value)}
                                placeholder={configured ? '输入新密钥以替换' : '粘贴你的 API Key'}
                                autoComplete='off'
                                autoCapitalize='none'
                                spellCheck={false}
                                maxLength={4096}
                                disabled={busy || isTaskRunning}
                                required
                                className='studio-input h-11'
                                aria-describedby='api-key-help'
                            />
                            <p id='api-key-help' className='text-muted-foreground text-xs leading-5'>
                                {configured && '已保存的密钥不回显。'}保存后立即生效，不会自动发起生图请求。
                            </p>
                        </div>
                        {showPassword && (
                            <div className='flex flex-col gap-2'>
                                <Label htmlFor='config-access-password'>工作台访问密码</Label>
                                <Input
                                    id='config-access-password'
                                    type='password'
                                    value={accessPassword}
                                    onChange={(event) => setAccessPassword(event.target.value)}
                                    placeholder={clientPasswordHash ? '留空使用已有访问密码' : '输入工作台的操作密码'}
                                    autoComplete='off'
                                    disabled={busy || isTaskRunning}
                                    className='studio-input h-10'
                                />
                            </div>
                        )}
                        <div className='text-muted-foreground flex flex-col gap-1.5 text-xs'>
                            <span>官方接口</span>
                            <code className='text-foreground break-all'>https://api.openai.com/v1</code>
                        </div>

                        <p className='text-muted-foreground flex items-start gap-2 text-xs leading-5'>
                            <ShieldCheck className='mt-0.5 size-4 shrink-0' />
                            密钥以明文保存在运行工作台的主机上，浏览器仅在填写和提交时暂存。模型权限和额度在实际调用时确认。
                        </p>

                        {isTaskRunning && (
                            <Alert className='border-warning/25 bg-warning-muted text-warning'>
                                <AlertDescription className='text-warning'>
                                    有图片任务正在处理，完成后才能修改配置。
                                </AlertDescription>
                            </Alert>
                        )}
                        {configError && !feedback && (
                            <Alert variant='destructive'>
                                <AlertDescription>{configError}</AlertDescription>
                            </Alert>
                        )}
                        {feedback && (
                            <Alert
                                variant={feedback.kind === 'error' ? 'destructive' : 'default'}
                                role={feedback.kind === 'error' ? 'alert' : 'status'}>
                                {feedback.kind === 'success' && <Check />}
                                <AlertDescription
                                    className={feedback.kind === 'success' ? 'text-foreground' : undefined}>
                                    {feedback.text}
                                </AlertDescription>
                            </Alert>
                        )}

                        <Button
                            type='submit'
                            disabled={busy || isTaskRunning || !apiKey.trim()}
                            aria-describedby='api-key-help'
                            className='studio-primary h-10 w-full'>
                            {pending === 'save' ? (
                                <Loader2 data-icon='inline-start' className='animate-spin' />
                            ) : (
                                <Check data-icon='inline-start' />
                            )}
                            {pending === 'save' ? '正在保存…' : '保存并生效'}
                        </Button>
                    </form>

                    <div className='border-border flex flex-col gap-3 border-t pt-3'>
                        {confirmRemove ? (
                            <div className='flex flex-col gap-3'>
                                <p className='text-muted-foreground text-xs leading-5'>
                                    移除后会恢复环境配置；如果环境中也没有 Key，工作台将变为未配置。此操作不会删除图片。
                                </p>
                                <div className='flex justify-end gap-2'>
                                    <Button
                                        type='button'
                                        variant='outline'
                                        size='sm'
                                        disabled={busy}
                                        onClick={() => setConfirmRemove(false)}>
                                        取消移除
                                    </Button>
                                    <Button
                                        type='button'
                                        variant='destructive'
                                        size='sm'
                                        disabled={busy || isTaskRunning}
                                        onClick={() => void mutate('remove')}>
                                        {pending === 'remove' ? (
                                            <Loader2 data-icon='inline-start' className='animate-spin' />
                                        ) : (
                                            <Trash2 data-icon='inline-start' />
                                        )}
                                        确认移除
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <div className='flex flex-wrap items-center justify-between gap-2'>
                                <Button
                                    type='button'
                                    variant='danger'
                                    size='sm'
                                    title={
                                        source !== 'local' && !checkFailed
                                            ? '当前没有通过页面保存的密钥可移除'
                                            : undefined
                                    }
                                    disabled={busy || isTaskRunning || (source !== 'local' && !checkFailed)}
                                    onClick={() => {
                                        setFeedback(null);
                                        setConfirmRemove(true);
                                    }}>
                                    <Trash2 data-icon='inline-start' />
                                    移除页面配置
                                </Button>
                                <Button
                                    type='button'
                                    variant='ghost'
                                    size='sm'
                                    disabled={busy}
                                    onClick={() => void refresh()}>
                                    {pending === 'refresh' ? (
                                        <Loader2 data-icon='inline-start' className='animate-spin' />
                                    ) : (
                                        <RefreshCw data-icon='inline-start' />
                                    )}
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
