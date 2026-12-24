'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

type Zoom = 'fit' | number;
type Anchor = { x: number; y: number; clientX: number; clientY: number };
const MIN = 0.05;
const MAX = 8;

/** Only the display rectangle changes. Painting and file operations stay in original pixels. */
export function useCanvasZoom(width: number, height: number) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState({ width: 0, height: 0 });
    const [zoom, setZoom] = useState<Zoom>('fit');
    const anchor = useRef<Anchor | null>(null);
    const measured = viewport.width > 0 && viewport.height > 0;
    const ready = measured && width > 0 && height > 0;
    const fit = ready ? Math.min(viewport.width / width, viewport.height / height) : 1;
    const scale = zoom === 'fit' ? fit : zoom;
    const scaledWidth = ready ? width * scale : viewport.width;
    const scaledHeight = ready ? height * scale : viewport.height;
    const offsetX = Math.max(0, (viewport.width - scaledWidth) / 2);
    const offsetY = Math.max(0, (viewport.height - scaledHeight) / 2);

    const changeZoom = (next: Zoom, pointer?: { x: number; y: number; origin?: { x: number; y: number } }) => {
        const el = viewportRef.current;
        const bounded = next === 'fit' ? next : Math.min(MAX, Math.max(MIN, next));
        if (!ready || !el) return;
        const clientX = pointer?.x ?? el.clientWidth / 2;
        const clientY = pointer?.y ?? el.clientHeight / 2;
        if (zoom === bounded) {
            if (pointer?.origin) {
                el.scrollLeft = pointer.origin.x * scale + offsetX - clientX;
                el.scrollTop = pointer.origin.y * scale + offsetY - clientY;
            }
            return;
        }
        anchor.current =
            bounded === 'fit'
                ? null
                : {
                      x: pointer?.origin?.x ?? (el.scrollLeft + clientX - offsetX) / scale,
                      y: pointer?.origin?.y ?? (el.scrollTop + clientY - offsetY) / scale,
                      clientX,
                      clientY
                  };
        setZoom(bounded);
    };

    useLayoutEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const point = anchor.current;
        if (point) {
            el.scrollLeft = point.x * scale + offsetX - point.clientX;
            el.scrollTop = point.y * scale + offsetY - point.clientY;
            anchor.current = null;
        } else if (zoom === 'fit') {
            el.scrollLeft = 0;
            el.scrollTop = 0;
        }
    }, [zoom, scale, offsetX, offsetY]);

    const zoomAt = useEffectEvent((delta: number, x: number, y: number) => {
        const el = viewportRef.current;
        if (!el || !ready) return;
        const bounds = el.getBoundingClientRect();
        const factor = Math.pow(1.25, Math.min(2, Math.max(-2, -delta / 100)));
        changeZoom(scale * factor, {
            x: x - bounds.left - el.clientLeft,
            y: y - bounds.top - el.clientTop
        });
    });
    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const observer = new ResizeObserver(() => {
            const width = el.clientWidth;
            const height = el.clientHeight;
            // Hiding the canvas behind the library must not remount the selected image.
            if (width && height)
                setViewport((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
        });
        observer.observe(el);
        let frame = 0;
        let delta = 0;
        let x = 0;
        let y = 0;
        const wheel = (event: WheelEvent) => {
            if (!event.deltaY || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.buttons)
                return;
            event.preventDefault();
            delta += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1);
            x = event.clientX;
            y = event.clientY;
            if (!frame)
                frame = requestAnimationFrame(() => {
                    frame = 0;
                    zoomAt(delta, x, y);
                    delta = 0;
                });
        };
        // Panning is handled by pointer capture. A native fling on top of it can
        // swallow the next toolbar tap even when touch-action is none.
        const preventFling = (event: TouchEvent) => {
            if (event.cancelable) event.preventDefault();
        };
        el.addEventListener('touchmove', preventFling, { passive: false });
        el.addEventListener('wheel', wheel, { passive: false });
        return () => {
            el.removeEventListener('touchmove', preventFling);
            el.removeEventListener('wheel', wheel);
            observer.disconnect();
            cancelAnimationFrame(frame);
        };
    }, []);

    const handleZoomKey = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!['+', '=', '-', '0', '1'].includes(event.key)) return;
        event.preventDefault();
        if (event.key === '0') changeZoom('fit');
        else if (event.key === '1') changeZoom(1);
        else changeZoom(event.key === '-' ? scale / 1.25 : scale * 1.25);
    };

    return {
        viewportRef,
        viewport,
        measured,
        scaledWidth,
        scaledHeight,
        offsetX,
        offsetY,
        handleZoomKey,
        controls: { ready, scale, zoom, changeZoom, canReduce: scale > MIN, canEnlarge: scale < MAX }
    };
}
