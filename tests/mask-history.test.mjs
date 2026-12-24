import {
    clearMask,
    commitMaskStroke,
    createMaskHistory,
    markMaskSaved,
    maskPoints,
    redoMask,
    replaceMask,
    undoMask
} from '../src/lib/mask-history.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const point = (x) => ({ x, y: x, size: 5 });
const mask = (name) => new File(['png'], name, { type: 'image/png' });

test('undo and redo treat each complete stroke as one step and do not mutate input', () => {
    const first = [point(1), point(2)];
    const initial = createMaskHistory();
    const one = commitMaskStroke(initial, first);
    first[0].x = 999;
    const two = commitMaskStroke(one, [point(3)]);
    assert.deepEqual(maskPoints(two.present), [point(1), point(2), point(3)]);
    assert.deepEqual(maskPoints(undoMask(two).present), [point(1), point(2)]);
    assert.deepEqual(redoMask(undoMask(two)), two);
    assert.equal(initial.past.length, 0);
    assert.equal(initial.present.strokes.length, 0);
    assert.equal(commitMaskStroke(two, []), two);
});

test('uploaded bases and clearing participate in undo history without cloning files', () => {
    const base = mask('base.png');
    const drawn = commitMaskStroke(replaceMask(createMaskHistory(), base), [point(1)]);
    const cleared = clearMask(drawn);
    assert.equal(cleared.present.base, null);
    assert.deepEqual(maskPoints(cleared.present), []);
    assert.equal(undoMask(cleared).present.base, base);
    assert.deepEqual(maskPoints(undoMask(cleared).present), [point(1)]);
    const previous = undoMask(undoMask(drawn));
    assert.equal(previous.present.base, null);
    assert.equal(redoMask(previous).present.base, base);
    assert.equal(clearMask(createMaskHistory()).past.length, 0);
});

test('saving does not create an undo step; new edits after undo discard redo', () => {
    const first = commitMaskStroke(createMaskHistory(), [point(1)]);
    const file = mask('saved.png');
    const saved = markMaskSaved(first, file);
    assert.equal(saved.past.length, 1);
    assert.equal(saved.present.savedFile, file);
    const edited = commitMaskStroke(saved, [point(2)]);
    assert.equal(edited.present.savedFile, null);
    assert.equal(undoMask(edited).present.savedFile, file);
    const branch = commitMaskStroke(undoMask(edited), [point(3)]);
    assert.equal(branch.future.length, 0);
    assert.equal(redoMask(branch), branch);
    assert.deepEqual(maskPoints(branch.present), [point(1), point(3)]);
});

test('restored draft points use the original base, and history is bounded to 50 steps', () => {
    const base = mask('base.png');
    const saved = mask('merged.png');
    let history = createMaskHistory(base, [point(1)], saved);
    assert.equal(history.present.base, base);
    assert.equal(history.present.savedFile, saved);
    assert.deepEqual(maskPoints(undoMask(history).present), []);
    assert.equal(undoMask(history).present.base, base);
    for (let index = 0; index < 60; index++) history = commitMaskStroke(history, [point(index + 2)]);
    assert.equal(history.past.length, 50);
    for (let index = 0; index < 50; index++) history = undoMask(history);
    assert.equal(history.past.length, 0);
    assert.equal(history.future.length, 50);
    assert.equal(undoMask(history), history);
});
