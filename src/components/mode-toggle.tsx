'use client';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Images, Type } from 'lucide-react';

type ModeToggleProps = {
    currentMode: 'generate' | 'edit';
    onModeChange: (mode: 'generate' | 'edit') => void;
};

export function ModeToggle({ currentMode, onModeChange }: ModeToggleProps) {
    return (
        <Tabs
            value={currentMode}
            onValueChange={(value) => onModeChange(value as 'generate' | 'edit')}
            className='studio-mode'>
            <TabsList aria-label='创作模式' className='grid h-11 w-full grid-cols-2'>
                <TabsTrigger value='generate' id='mode-generate' aria-controls='generate-form'>
                    <Type aria-hidden />
                    文生图
                </TabsTrigger>
                <TabsTrigger value='edit' id='mode-edit' aria-controls='edit-form'>
                    <Images aria-hidden />
                    参考图编辑
                </TabsTrigger>
            </TabsList>
        </Tabs>
    );
}
