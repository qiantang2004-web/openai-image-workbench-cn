'use client';

import { ZoomControls } from '@/components/zoom-controls';
import { useCanvasZoom } from '@/hooks/use-canvas-zoom';
import { ImageIcon, Loader2 } from 'lucide-react';
import Image from 'next/image';
import * as React from 'react';

type ImageViewportProps = {
    src: string;
    comparisonSrc?: string;
    comparing: boolean;
    onError: () => void;
    onComparisonError: () => void;
    comparisonControl?: React.ReactNode;
};

type Contact = { x: number; y: number };
const gap = (a: Contact, b: Contact) => Math.hypot(a.x - b.x, a.y - b.y);

/** View transforms only; the source URL and downloaded image remain untouched. */
export function ImageViewport({
    src,
    comparisonSrc,
    comparing,
    onError,
    onComparisonError,
    comparisonControl
}: ImageViewportProps) {
    const instructionsId = React.useId();
    const [naturalSize, setNaturalSize] = React.useState({ width: 0, height: 0 });
    const {
        viewportRef,
        viewport,
        measured,
        controls,
        handleZoomKey,
        scaledWidth: width,
        scaledHeight: height,
        offsetX,
        offsetY
    } = useCanvasZoom(naturalSize.width, naturalSize.height);
    const { ready, zoom, scale, changeZoom } = controls;
    const contacts = React.useRef(new Map<number, Contact>());
    const gesture = React.useRef<{ x: number; y: number; distance: number; scale: number } | null>(null);

    // Rebase the drag each time a finger is added or lifted. The remaining finger
    // can pan from its current position without jumping back to the pinch origin.
    const startGesture = (el: HTMLDivElement) => {
        const [a, b] = contacts.current.values();
        if (!a) {
            gesture.current = null;
            return;
        }
        const rect = el.getBoundingClientRect();
        const x = b ? (a.x + b.x) / 2 - rect.left : a.x;
        const y = b ? (a.y + b.y) / 2 - rect.top : a.y;
        gesture.current = {
            x: b ? (x + el.scrollLeft - offsetX) / scale : x + el.scrollLeft,
            y: b ? (y + el.scrollTop - offsetY) / scale : y + el.scrollTop,
            distance: b ? Math.max(1, gap(a, b)) : 0,
            scale
        };
    };
    const endPan = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!contacts.current.delete(event.pointerId)) return;
        startGesture(event.currentTarget);
        if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
    };

    return (
        <div className='studio-image-viewer'>
            <div className='studio-view-tools'>
                <div className='studio-view-title'>
                    <ImageIcon size={18} />
                    <h2>{comparing ? '编辑前原图' : '图片预览'}</h2>
                    {ready && !comparing && (
                        <span>
                            {naturalSize.width} × {naturalSize.height} px
                        </span>
                    )}
                </div>
                {comparisonControl}
                <ZoomControls {...controls} />
            </div>
            <div
                ref={viewportRef}
                role='region'
                aria-label='可缩放图片画布'
                aria-describedby={instructionsId}
                tabIndex={0}
                className='studio-viewport'
                data-pannable={width > viewport.width || height > viewport.height}
                onDoubleClick={() => changeZoom(zoom === 'fit' ? 1 : 'fit')}
                onKeyDown={(event) => {
                    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
                    const distance = event.shiftKey ? 160 : 40;
                    const arrows: Record<string, [number, number]> = {
                        ArrowLeft: [-distance, 0],
                        ArrowRight: [distance, 0],
                        ArrowUp: [0, -distance],
                        ArrowDown: [0, distance]
                    };
                    if (arrows[event.key]) {
                        event.preventDefault();
                        event.currentTarget.scrollBy(...arrows[event.key]);
                    } else handleZoomKey(event);
                }}
                onPointerDown={(event) => {
                    if (!ready || (event.button !== 0 && event.button !== 1)) return;
                    if (contacts.current.size >= 2 || (contacts.current.size && event.pointerType !== 'touch')) return;
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture(event.pointerId);
                    contacts.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                    startGesture(event.currentTarget);
                }}
                onPointerMove={(event) => {
                    const contact = contacts.current.get(event.pointerId);
                    const origin = gesture.current;
                    if (!contact || !origin) return;
                    contact.x = event.clientX;
                    contact.y = event.clientY;
                    if (!origin.distance) {
                        event.currentTarget.scrollLeft = origin.x - contact.x;
                        event.currentTarget.scrollTop = origin.y - contact.y;
                        return;
                    }
                    const [a, b] = contacts.current.values();
                    const rect = event.currentTarget.getBoundingClientRect();
                    changeZoom((origin.scale * gap(a, b)) / origin.distance, {
                        x: (a.x + b.x) / 2 - rect.left,
                        y: (a.y + b.y) / 2 - rect.top,
                        origin
                    });
                }}
                onPointerUp={endPan}
                onPointerCancel={endPan}
                onLostPointerCapture={endPan}
                onDragStart={(event) => event.preventDefault()}>
                {!ready && (
                    <div className='studio-original-loading' role='status'>
                        <Loader2 className='size-4 animate-spin' />
                        正在读取原图…
                    </div>
                )}
                <div
                    className='relative'
                    style={{ width: Math.max(viewport.width, width), height: Math.max(viewport.height, height) }}>
                    <div className='absolute' style={{ left: offsetX, top: offsetY, width, height }}>
                        {measured && (
                            <Image
                                src={src}
                                alt={comparing ? '' : '生成的图片'}
                                aria-hidden={comparing || undefined}
                                fill
                                sizes='(max-width: 767px) 95vw, 70vw'
                                className='studio-original object-contain'
                                style={{ opacity: comparing || !ready ? 0 : 1 }}
                                loading='eager'
                                draggable={false}
                                unoptimized
                                onLoad={(event) =>
                                    setNaturalSize({
                                        width: event.currentTarget.naturalWidth,
                                        height: event.currentTarget.naturalHeight
                                    })
                                }
                                onError={onError}
                            />
                        )}
                        {measured && comparisonSrc && (
                            <Image
                                src={comparisonSrc}
                                alt={comparing ? '编辑前原图' : ''}
                                aria-hidden={!comparing || undefined}
                                fill
                                sizes='(max-width: 767px) 95vw, 70vw'
                                className={comparing ? 'object-contain' : 'invisible object-contain'}
                                loading='eager'
                                draggable={false}
                                unoptimized
                                onError={onComparisonError}
                            />
                        )}
                    </div>
                </div>
            </div>
            <p id={instructionsId} className='sr-only'>
                拖动或方向键平移，双指、滚轮或加减号缩放，0 适应画布，1 查看原始比例。双击切换适应画布与原始比例。
            </p>
        </div>
    );
}
