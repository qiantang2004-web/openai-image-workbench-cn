export type MaskPoint = { x: number; y: number; size: number };
export type MaskSnapshot = { base: File | null; strokes: MaskPoint[][]; savedFile: File | null };
export type MaskHistory = { past: MaskSnapshot[]; present: MaskSnapshot; future: MaskSnapshot[] };

export function createMaskHistory(
    base: File | null = null,
    points: MaskPoint[] = [],
    savedFile: File | null = base
): MaskHistory {
    return {
        past: points.length ? [{ base, strokes: [], savedFile: base }] : [],
        present: { base, strokes: points.length ? [points.map((point) => ({ ...point }))] : [], savedFile },
        future: []
    };
}

function push(history: MaskHistory, present: MaskSnapshot): MaskHistory {
    return { past: [...history.past, history.present].slice(-50), present, future: [] };
}

export function commitMaskStroke(history: MaskHistory, points: MaskPoint[]): MaskHistory {
    if (!points.length) return history;
    return push(history, {
        base: history.present.base,
        strokes: [...history.present.strokes, points.map((point) => ({ ...point }))],
        savedFile: null
    });
}

export function replaceMask(history: MaskHistory, file: File): MaskHistory {
    return push(history, { base: file, strokes: [], savedFile: file });
}

export function clearMask(history: MaskHistory): MaskHistory {
    if (!history.present.base && !history.present.strokes.length) return history;
    return push(history, { base: null, strokes: [], savedFile: null });
}

export function undoMask(history: MaskHistory): MaskHistory {
    if (!history.past.length) return history;
    return {
        past: history.past.slice(0, -1),
        present: history.past.at(-1)!,
        future: [history.present, ...history.future]
    };
}

export function redoMask(history: MaskHistory): MaskHistory {
    if (!history.future.length) return history;
    return {
        past: [...history.past, history.present].slice(-50),
        present: history.future[0],
        future: history.future.slice(1)
    };
}

export function markMaskSaved(history: MaskHistory, file: File): MaskHistory {
    return { ...history, present: { ...history.present, savedFile: file } };
}

export function maskPoints(snapshot: MaskSnapshot): MaskPoint[] {
    return snapshot.strokes.flat();
}
