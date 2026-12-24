'use client';

import { Button } from '@/components/ui/button';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};
export function ThemeToggle() {
    const { resolvedTheme, setTheme } = useTheme();
    const mounted = useSyncExternalStore(
        subscribe,
        () => true,
        () => false
    );
    const dark = mounted && resolvedTheme === 'dark';
    const label = dark ? '切换至浅色主题' : '切换至深色主题';
    return (
        <Button
            variant='ghost'
            size='icon'
            disabled={!mounted}
            aria-label={label}
            title={label}
            onClick={() => setTheme(dark ? 'light' : 'dark')}>
            {dark ? <Sun className='size-[18px]' /> : <Moon className='size-[18px]' />}
        </Button>
    );
}
