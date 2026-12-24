'use client';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import * as React from 'react';

interface PasswordDialogProps {
    isOpen: boolean;
    onOpenChange: (isOpen: boolean) => void;
    onSave: (password: string) => void;
    title?: string;
    description?: string;
}

export function PasswordDialog({
    isOpen,
    onOpenChange,
    onSave,
    title = '设置访问密码',
    description = '输入此工作台的访问密码，用于生成和删除图片。'
}: PasswordDialogProps) {
    const [currentPassword, setCurrentPassword] = React.useState('');
    const inputRef = React.useRef<HTMLInputElement>(null);

    const handleSave = () => {
        if (!currentPassword.trim()) return;
        inputRef.current?.blur();
        onSave(currentPassword);
        setCurrentPassword('');
        onOpenChange(false);
    };

    const handleDialogClose = (open: boolean) => {
        if (!open) {
            setCurrentPassword('');
        }
        onOpenChange(open);
    };

    return (
        <Dialog open={isOpen} onOpenChange={handleDialogClose}>
            <DialogContent className='border-border bg-card text-foreground rounded-2xl sm:max-w-[425px]'>
                <DialogHeader>
                    <DialogTitle className='text-foreground'>{title}</DialogTitle>
                    {description && (
                        <DialogDescription className='text-muted-foreground text-[13px] leading-6'>
                            {description}
                        </DialogDescription>
                    )}
                </DialogHeader>
                <div className='grid gap-2'>
                    <label htmlFor='password-input' className='text-sm font-medium'>
                        访问密码
                    </label>
                    <Input
                        ref={inputRef}
                        id='password-input'
                        type='password'
                        autoComplete='current-password'
                        aria-label='访问密码'
                        placeholder='输入访问密码'
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        className='studio-input placeholder:text-muted-foreground col-span-1 h-10'
                        onKeyDown={(e) => {
                            if (
                                e.key === 'Enter' &&
                                !e.repeat &&
                                !e.nativeEvent.isComposing &&
                                currentPassword.trim()
                            ) {
                                e.preventDefault();
                                handleSave();
                            }
                        }}
                    />
                </div>
                <DialogFooter>
                    <Button type='button' variant='outline' onClick={() => handleDialogClose(false)}>
                        取消
                    </Button>
                    <Button
                        type='button'
                        onClick={handleSave}
                        disabled={!currentPassword.trim()}
                        className='studio-primary px-6'>
                        保存
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
