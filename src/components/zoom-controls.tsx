'use client';

import { Button } from '@/components/ui/button';
import type { useCanvasZoom } from '@/hooks/use-canvas-zoom';
import { Maximize, Minus, Plus } from 'lucide-react';

type Props = ReturnType<typeof useCanvasZoom>['controls'] & { mask?: boolean };

export function ZoomControls({ mask = false, ready, scale, zoom, changeZoom, canReduce, canEnlarge }: Props) {
    return (
        <div className='studio-zoom' role='group' aria-label={mask ? '蒙版缩放工具' : '图片预览工具'}>
            <Button
                type='button'
                variant='ghost'
                size='sm'
                aria-label={mask ? '适配蒙版画布' : '适应图片画布'}
                title='适应画布（0）'
                aria-pressed={zoom === 'fit'}
                disabled={!ready}
                onClick={() => changeZoom('fit')}>
                <Maximize className='size-[15px]' />
                <span>适应</span>
            </Button>
            <Button
                type='button'
                variant='ghost'
                size='sm'
                aria-label={mask ? '原始比例（100%）' : '图片原始比例（100%）'}
                title='原始比例（1）'
                aria-pressed={zoom === 1}
                disabled={!ready}
                onClick={() => changeZoom(1)}>
                100%
            </Button>
            <span className='studio-divider' aria-hidden='true' />
            <Button
                type='button'
                variant='ghost'
                size='icon'
                aria-label={mask ? '缩小蒙版画布' : '缩小图片'}
                title={canReduce ? '缩小（−）' : '已缩至最小'}
                disabled={!ready || !canReduce}
                onClick={() => changeZoom(scale / 1.25)}>
                <Minus />
            </Button>
            <output aria-label={mask ? '缩放比例' : '图片缩放比例'}>
                {ready ? `${Math.round(scale * 100)}%` : '—'}
            </output>
            <Button
                type='button'
                variant='ghost'
                size='icon'
                aria-label={mask ? '放大蒙版画布' : '放大图片'}
                title={canEnlarge ? '放大（+）' : '已放至最大'}
                disabled={!ready || !canEnlarge}
                onClick={() => changeZoom(scale * 1.25)}>
                <Plus />
            </Button>
        </div>
    );
}
