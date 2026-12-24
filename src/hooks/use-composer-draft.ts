'use client';
import type { ComposerDraft, DraftContent } from '@/lib/composer-draft';
import { db } from '@/lib/db';
import { openDraftSession, type DraftSession } from '@/lib/draft-session';
import * as React from 'react';

export function useComposerDraft(
    mode: 'generate' | 'edit',
    content: DraftContent,
    restore: (draft: DraftContent) => void
) {
    const [ready, setReady] = React.useState(false);
    const [status, setStatus] = React.useState<'loading' | 'saved' | 'saving' | 'failed'>('loading');
    const [message, setMessage] = React.useState<string | null>(null);
    const [savedContent, setSavedContent] = React.useState<DraftContent | null>(null);
    const key = React.useRef('');
    const restoreKey = React.useRef('');
    const session = React.useRef<DraftSession | null>(null);
    const latest = React.useRef(content);
    const restoreRef = React.useRef(restore);
    const saved = React.useRef<DraftContent | null>(null);
    const queued = React.useRef<Promise<unknown>>(Promise.resolve());
    const queuedContent = React.useRef<DraftContent | null>(null);
    const restoredOwnDraft = React.useRef(false);
    const mounted = React.useRef(true);
    const canSave = React.useRef(false);
    const loadVersion = React.useRef(0);
    React.useEffect(() => {
        latest.current = content;
        restoreRef.current = restore;
    }, [content, restore]);
    const load = React.useCallback(async () => {
        const version = ++loadVersion.current;
        try {
            const draft =
                (await db.drafts.get(restoreKey.current)) ??
                (await db.drafts.where('[mode+updatedAt]').between([mode], [mode, []]).reverse().first());
            if (!mounted.current || version !== loadVersion.current) return;
            if (draft) {
                if (draft.mode !== mode || typeof draft.values?.prompt !== 'string')
                    throw new Error('草稿数据无法读取。');
                restoreRef.current(draft);
                // A duplicated tab still needs its own copy. An ordinary reload
                // must not promote an old draft or rewrite all its attachments.
                restoredOwnDraft.current = draft.key === key.current;
            }
            canSave.current = true;
            setReady(true);
            setStatus('saved');
            setMessage(null);
        } catch {
            if (mounted.current && version === loadVersion.current) {
                setStatus('failed');
                setMessage('草稿未能恢复，原有草稿已保留。可重试或暂不恢复。');
            }
        }
    }, [mode]);
    React.useEffect(() => {
        mounted.current = true;
        let cancelled = false;
        void Promise.resolve()
            .then(() => (cancelled ? null : openDraftSession(mode)))
            .then((next) => {
                if (!next) return;
                if (cancelled) {
                    next.release();
                    return;
                }
                session.current = next;
                key.current = next.key;
                restoreKey.current = next.restoreKey;
                void load();
            })
            .catch(() => {
                if (cancelled) return;
                setStatus('failed');
                setMessage('草稿存储暂时不可用，可暂不恢复以继续创作。');
            });
        const lifecycle = loadVersion;
        return () => {
            cancelled = true;
            mounted.current = false;
            session.current?.release();
            session.current = null;
            lifecycle.current++;
        };
    }, [mode, load]);
    const save = React.useCallback(() => {
        if (
            !canSave.current ||
            !key.current ||
            saved.current === latest.current ||
            queuedContent.current === latest.current
        )
            return queued.current;
        const snapshot = latest.current;
        queuedContent.current = snapshot;
        const record: ComposerDraft = { ...snapshot, key: key.current, mode, updatedAt: Date.now() };
        queued.current = queued.current
            .catch(() => undefined)
            .then(async () => {
                try {
                    await db.drafts.put(record);
                    saved.current = snapshot;
                    if (mounted.current && latest.current === snapshot) {
                        setSavedContent(snapshot);
                        setStatus('saved');
                        setMessage(null);
                    }
                } catch {
                    if (mounted.current && latest.current === snapshot) {
                        setStatus('failed');
                        setMessage('草稿保存失败，请保持页面开启并重试。');
                    }
                } finally {
                    if (queuedContent.current === snapshot) queuedContent.current = null;
                }
            });
        return queued.current;
    }, [mode]);
    React.useEffect(() => {
        if (!ready) return;
        if (restoredOwnDraft.current) {
            restoredOwnDraft.current = false;
            saved.current = content;
            queueMicrotask(() => {
                if (mounted.current && latest.current === content) setSavedContent(content);
            });
            return;
        }
        const timer = setTimeout(() => {
            if (mounted.current && saved.current !== latest.current) setStatus('saving');
            void save();
        }, 400);
        return () => clearTimeout(timer);
    }, [content, ready, save]);
    React.useEffect(() => {
        if (!ready) return;
        const flush = () => {
            void save();
        };
        const visibility = () => {
            if (document.visibilityState === 'hidden') flush();
        };
        const beforeUnload = (event: BeforeUnloadEvent) => {
            if (saved.current !== latest.current) {
                flush();
                event.preventDefault();
                event.returnValue = '';
            }
        };
        window.addEventListener('pagehide', flush);
        window.addEventListener('beforeunload', beforeUnload);
        document.addEventListener('visibilitychange', visibility);
        return () => {
            window.removeEventListener('pagehide', flush);
            window.removeEventListener('beforeunload', beforeUnload);
            document.removeEventListener('visibilitychange', visibility);
        };
    }, [ready, save]);
    const continueWithoutRestore = async () => {
        const version = ++loadVersion.current;
        // Fork rather than overwriting an unreadable draft.
        let next: DraftSession;
        try {
            next = await openDraftSession(mode, true);
        } catch {
            if (mounted.current) setMessage('草稿存储仍不可用，请刷新后重试。');
            return;
        }
        if (!mounted.current || version !== loadVersion.current) {
            next.release();
            return;
        }
        session.current?.release();
        session.current = next;
        key.current = next.key;
        restoreKey.current = next.key;
        canSave.current = true;
        setReady(true);
        setStatus('saving');
        setMessage(null);
    };
    return {
        ready,
        status: ready && status !== 'failed' && savedContent !== content ? 'saving' : status,
        message,
        retry: () => (ready ? save() : key.current ? load() : window.location.reload()),
        continueWithoutRestore
    };
}
