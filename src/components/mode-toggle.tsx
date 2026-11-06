'use client';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ImagePlus, PencilLine } from 'lucide-react';

type ModeToggleProps = {
    currentMode: 'generate' | 'edit';
    onModeChange: (mode: 'generate' | 'edit') => void;
};

export function ModeToggle({ currentMode, onModeChange }: ModeToggleProps) {
    return (
        <Tabs
            value={currentMode}
            onValueChange={(value) => onModeChange(value as 'generate' | 'edit')}
            className='w-full'>
            <TabsList aria-label='创作模式' className='grid h-11 w-full grid-cols-2 gap-1 rounded-lg bg-surface-subtle p-1'>
                <TabsTrigger
                    value='generate'
                    className='h-9 gap-2 rounded-md border border-transparent text-xs font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:border-selected-border data-[state=active]:bg-selected data-[state=active]:text-selected-foreground data-[state=active]:shadow-none'>
                    <PencilLine className='size-3.5' />
                    文生图
                </TabsTrigger>
                <TabsTrigger
                    value='edit'
                    className='h-9 gap-2 rounded-md border border-transparent text-xs font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:border-selected-border data-[state=active]:bg-selected data-[state=active]:text-selected-foreground data-[state=active]:shadow-none'>
                    <ImagePlus className='size-3.5' />
                    参考图与编辑
                </TabsTrigger>
            </TabsList>
        </Tabs>
    );
}
