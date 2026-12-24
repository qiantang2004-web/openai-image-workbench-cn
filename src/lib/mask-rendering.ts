import type { MaskPoint } from './mask-history';

export function drawMaskPoints(context: CanvasRenderingContext2D, points: MaskPoint[]) {
    for (const { x, y, size } of points) {
        context.beginPath();
        context.arc(x, y, size, 0, Math.PI * 2);
        context.fill();
    }
}

/** Composite once at 50% opacity, even where multiple brush dabs overlap. */
export function renderMaskPreview(
    display: HTMLCanvasElement,
    buffer: HTMLCanvasElement,
    points: MaskPoint[],
    base?: HTMLImageElement | null
) {
    const source = buffer.getContext('2d');
    const target = display.getContext('2d');
    if (!source || !target) return;
    const { width, height } = buffer;
    let left = 0,
        top = 0,
        right = width,
        bottom = height;
    // This high-contrast overlay never enters the saved PNG.
    source.fillStyle = '#e13a79';
    if (base !== undefined) {
        source.clearRect(0, 0, width, height);
        if (base) {
            source.fillRect(0, 0, width, height);
            source.globalCompositeOperation = 'destination-out';
            source.drawImage(base, 0, 0);
            source.globalCompositeOperation = 'source-over';
        }
    } else {
        // During a stroke only the brush footprint and its antialiased edge can change.
        left = width;
        top = height;
        right = bottom = 0;
        for (const { x, y, size } of points) {
            left = Math.min(left, Math.floor(x - size) - 1);
            top = Math.min(top, Math.floor(y - size) - 1);
            right = Math.max(right, Math.ceil(x + size) + 1);
            bottom = Math.max(bottom, Math.ceil(y + size) + 1);
        }
        left = Math.max(0, left);
        top = Math.max(0, top);
        right = Math.min(width, right);
        bottom = Math.min(height, bottom);
        if (right <= left || bottom <= top) return;
    }
    drawMaskPoints(source, points);
    const region = [left, top, right - left, bottom - top] as const;
    target.clearRect(...region);
    target.save();
    target.globalAlpha = 0.5;
    target.drawImage(buffer, ...region, ...region);
    target.restore();
}
