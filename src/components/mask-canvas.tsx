'use client';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ZoomControls } from '@/components/zoom-controls';
import { useCanvasZoom } from '@/hooks/use-canvas-zoom';
import { cn } from '@/lib/utils';
import { Hand, Paintbrush, Redo2, Undo2 } from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';

type MaskCanvasProps = {
    imageUrl: string;
    brushRadius: number;
    width: number;
    height: number;
    canvasRef: React.RefObject<HTMLCanvasElement | null>;
    disabled: boolean;
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
    onDrawStart: React.PointerEventHandler<HTMLCanvasElement>;
    onDrawMove: React.PointerEventHandler<HTMLCanvasElement>;
    onDrawEnd: () => void;
};

export function MaskCanvas({
    imageUrl,
    brushRadius,
    width,
    height,
    canvasRef,
    disabled,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onDrawStart,
    onDrawMove,
    onDrawEnd
}: MaskCanvasProps) {
    const { viewportRef, viewport, controls, scaledWidth, scaledHeight, offsetX, offsetY, handleZoomKey } =
        useCanvasZoom(width, height);
    const brushPreview = React.useRef<HTMLSpanElement>(null);
    const [tool, setTool] = React.useState('draw');
    const [spacePan, setSpacePan] = React.useState(false);
    const panRef = React.useRef<{ x: number; y: number; left: number; top: number } | null>(null);
    const panning = tool === 'pan' || spacePan;
    React.useEffect(() => {
        const reset = () => setSpacePan(false);
        window.addEventListener('blur', reset);
        return () => window.removeEventListener('blur', reset);
    }, []);

    const endPointer = () => {
        if (panRef.current) panRef.current = null;
        else onDrawEnd();
    };
    const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (
            disabled ||
            (event.target instanceof Element &&
                event.target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]'))
        )
            return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            if (event.shiftKey ? canRedo : canUndo) (event.shiftKey ? onRedo : onUndo)();
        } else if (event.code === 'Space' && event.target === viewportRef.current) {
            event.preventDefault();
            setSpacePan(true);
        }
    };

    return (
        <div
            className='studio-mask-work'
            onKeyDown={keyDown}
            onKeyUp={(event) => {
                if (event.code === 'Space' && (spacePan || event.target === viewportRef.current)) {
                    event.preventDefault();
                    setSpacePan(false);
                }
            }}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setSpacePan(false);
            }}>
            <div className='studio-mask-tools' role='group' aria-label='蒙版画布工具'>
                <Button
                    type='button'
                    size='icon'
                    variant='outline'
                    aria-label='撤销蒙版操作'
                    title='撤销（Ctrl/Cmd+Z）'
                    disabled={disabled || !canUndo}
                    onClick={onUndo}>
                    <Undo2 />
                </Button>
                <Button
                    type='button'
                    size='icon'
                    variant='outline'
                    aria-label='重做蒙版操作'
                    title='重做（Ctrl/Cmd+Shift+Z）'
                    disabled={disabled || !canRedo}
                    onClick={onRedo}>
                    <Redo2 />
                </Button>
                <ToggleGroup
                    type='single'
                    value={tool}
                    onValueChange={(value) => value && setTool(value)}
                    disabled={disabled}
                    aria-label='蒙版工具'
                    variant='outline'>
                    <ToggleGroupItem value='draw' aria-label='画笔' title='涂抹希望修改的区域'>
                        <Paintbrush data-icon='inline-start' />
                        画笔
                    </ToggleGroupItem>
                    <ToggleGroupItem value='pan' aria-label='拖动蒙版画布' title='放大后拖动画布，按住空格临时切换'>
                        <Hand data-icon='inline-start' />
                        手形
                    </ToggleGroupItem>
                </ToggleGroup>
                <ZoomControls mask {...controls} />
            </div>
            <div
                ref={viewportRef}
                tabIndex={0}
                role='region'
                aria-label='可缩放蒙版画布'
                aria-describedby='mask-shortcuts'
                onKeyDown={handleZoomKey}
                className='studio-viewport studio-mask-viewport'>
                <div
                    className='relative'
                    style={{
                        width: Math.max(viewport.width, scaledWidth),
                        height: Math.max(viewport.height, scaledHeight)
                    }}>
                    <div
                        className='studio-transparency absolute overflow-hidden'
                        style={{ left: offsetX, top: offsetY, width: scaledWidth, height: scaledHeight }}>
                        <Image
                            src={imageUrl}
                            alt='用于绘制蒙版的原图'
                            width={width}
                            height={height}
                            className='pointer-events-none block size-full select-none'
                            unoptimized
                            draggable={false}
                        />
                        {!panning && !disabled && (
                            <span
                                ref={brushPreview}
                                className='studio-brush-preview'
                                aria-hidden='true'
                                style={{
                                    width: brushRadius * 2 * controls.scale,
                                    height: brushRadius * 2 * controls.scale
                                }}
                            />
                        )}
                        <canvas
                            ref={canvasRef}
                            width={width}
                            height={height}
                            aria-label='涂抹需要编辑的区域，也可使用下方按钮上传蒙版'
                            className={cn(
                                'absolute inset-0 size-full touch-none',
                                panning ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'
                            )}
                            onPointerDown={(event) => {
                                if (disabled || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
                                viewportRef.current?.focus({ preventScroll: true });
                                if (panning || event.button === 1) {
                                    event.preventDefault();
                                    const element = viewportRef.current!;
                                    panRef.current = {
                                        x: event.clientX,
                                        y: event.clientY,
                                        left: element.scrollLeft,
                                        top: element.scrollTop
                                    };
                                    event.currentTarget.setPointerCapture(event.pointerId);
                                } else onDrawStart(event);
                            }}
                            onPointerLeave={() => {
                                if (brushPreview.current) brushPreview.current.style.visibility = 'hidden';
                            }}
                            onPointerMove={(event) => {
                                const cursor = brushPreview.current;
                                if (cursor && event.pointerType !== 'touch' && !panRef.current) {
                                    cursor.style.visibility = 'visible';
                                    cursor.style.transform = `translate(${event.nativeEvent.offsetX}px,${event.nativeEvent.offsetY}px) translate(-50%, -50%)`;
                                }
                                if (panRef.current && viewportRef.current) {
                                    event.preventDefault();
                                    viewportRef.current.scrollLeft =
                                        panRef.current.left - (event.clientX - panRef.current.x);
                                    viewportRef.current.scrollTop =
                                        panRef.current.top - (event.clientY - panRef.current.y);
                                } else onDrawMove(event);
                            }}
                            onPointerUp={endPointer}
                            onPointerCancel={endPointer}
                            onLostPointerCapture={endPointer}
                        />
                    </div>
                </div>
            </div>
            <p id='mask-shortcuts' className='sr-only'>
                在画布内按 Ctrl/Cmd+Z 撤销，Ctrl/Cmd+Shift+Z 重做。按住空格拖动，滚轮或加减号缩放，0 适应画布，1
                原始比例。
            </p>
        </div>
    );
}
