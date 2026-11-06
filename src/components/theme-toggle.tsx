'use client';

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export function ThemeToggle({ className }: { className?: string }) {
    const { resolvedTheme, setTheme } = useTheme();
    const mounted = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);

    return (
        <ToggleGroup
            type='single'
            value={mounted ? resolvedTheme ?? '' : ''}
            onValueChange={(theme) => {
                if (theme === 'light' || theme === 'dark') setTheme(theme);
            }}
            disabled={!mounted}
            aria-label='界面主题'
            className={cn('w-auto gap-0.5 rounded-lg border border-border bg-surface-subtle p-1', className)}>
            <ToggleGroupItem
                value='light'
                aria-label='浅色主题'
                className='h-8 gap-1.5 rounded-md! px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground data-[state=on]:bg-selected data-[state=on]:text-selected-foreground'>
                <Sun className='size-3.5' />
                浅色
            </ToggleGroupItem>
            <ToggleGroupItem
                value='dark'
                aria-label='深色主题'
                className='h-8 gap-1.5 rounded-md! px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground data-[state=on]:bg-selected data-[state=on]:text-selected-foreground'>
                <Moon className='size-3.5' />
                深色
            </ToggleGroupItem>
        </ToggleGroup>
    );
}
