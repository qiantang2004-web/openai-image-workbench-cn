'use client';

import type { ApiConfigStatus } from '@/lib/api-config';
import { hashClientPassword } from '@/lib/client-password';
import * as React from 'react';

export function useWorkbenchConfig() {
    const [config, setConfig] = React.useState<Omit<ApiConfigStatus, 'configured'> & { configured: boolean | null }>({
        configured: null,
        source: 'none',
        storageMode: 'fs'
    });
    const [configError, setConfigError] = React.useState<string | null>(null);
    const [passwordRequired, setPasswordRequired] = React.useState<boolean | null>(null);
    const [passwordHash, setPasswordHash] = React.useState<string | null>(null);
    const [passwordOpen, setPasswordOpen] = React.useState(false);
    const [passwordError, setPasswordError] = React.useState(false);
    const [skipDelete, setSkipDelete] = React.useState(false);
    const [preferencesReady, setPreferencesReady] = React.useState(false);
    const configVersion = React.useRef(0);
    const refresh = React.useCallback(async () => {
        const version = ++configVersion.current;
        try {
            const response = await fetch('/api/config', { cache: 'no-store' });
            const data = await response.json();
            if (version !== configVersion.current) return;
            if (!response.ok) throw new Error(data.error || 'API 配置读取失败，请稍后重试。');
            setConfig(data);
            setConfigError(null);
        } catch (cause) {
            if (version === configVersion.current)
                setConfigError(cause instanceof Error ? cause.message : 'API 配置读取失败。');
        }
    }, []);
    React.useEffect(() => {
        const controller = new AbortController();
        const version = configVersion;
        queueMicrotask(() => {
            if (!controller.signal.aborted) void refresh();
        });
        void fetch('/api/auth-status', { signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) return;
                const data = await response.json();
                if (!controller.signal.aborted) setPasswordRequired(data.passwordRequired);
            })
            .catch(() => {
                /* Mutation authentication remains authoritative if the status request fails. */
            });
        queueMicrotask(() => {
            if (controller.signal.aborted) return;
            try {
                setPasswordHash(localStorage.getItem('clientPasswordHash'));
                setSkipDelete(localStorage.getItem('imageGenSkipDeleteConfirm') === 'true');
            } catch {
                /* Preferences are optional; credentials remain usable in memory. */
            }
            setPreferencesReady(true);
        });
        return () => {
            controller.abort();
            version.current++;
        };
    }, [refresh]);
    React.useEffect(() => {
        if (!preferencesReady) return;
        try {
            localStorage.setItem('imageGenSkipDeleteConfirm', String(skipDelete));
        } catch {
            /* Optional preference. */
        }
    }, [preferencesReady, skipDelete]);
    const acceptPasswordHash = (hash: string) => {
        setPasswordHash(hash);
        try {
            localStorage.setItem('clientPasswordHash', hash);
        } catch {
            /* Use the in-memory credential. */
        }
    };
    const savePassword = async (password: string) => {
        acceptPasswordHash(await hashClientPassword(password));
        setPasswordOpen(false);
        setPasswordError(false);
    };
    return {
        config,
        configError,
        refresh,
        passwordRequired,
        passwordHash,
        passwordOpen,
        setPasswordOpen,
        passwordError,
        savePassword,
        acceptPasswordHash,
        skipDelete,
        setSkipDelete,
        invalidPassword: () => {
            setPasswordRequired(true);
            setPasswordError(true);
            setPasswordOpen(true);
        },
        applyConfig: (next: ApiConfigStatus) => {
            configVersion.current++;
            setConfig(next);
            setConfigError(null);
        }
    };
}
