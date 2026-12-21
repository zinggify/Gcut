import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

// Use the existing TypeScript transform without adding a test runner.
const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
after(() => vite.close());
const { edit } = await vite.ssrLoadModule('/src/state/edits.ts');
const { initialState } = await vite.ssrLoadModule('/src/state/useVideoToolState.ts');
const { frameClock, stepFrame, nearestFrame } = await vite.ssrLoadModule('/src/lib/frames.ts');

function example() {
  const shots = Array.from({ length: 6 }, (_, i) => ({
    id: 'shot-' + (i + 1), index: i + 1, startSeconds: i * 2, endSeconds: i * 2 + 2,
    originalStartSeconds: i * 2, originalEndSeconds: i * 2 + 2, durationSeconds: 2, thumbPath: '',
  }));
  return { ...initialState, shots, activeShotId: 'shot-2', selectedIds: new Set(['shot-2', 'shot-4']),
    videoDurationSec: 12, clock: { fps: 24 } };
}

test('split on a frame keeps both halves checked and contiguous, undo/redo restores focus', () => {
  const original = example();
  const split = edit(original, { type: 'splitShot', time: 3.007 });
  assert.equal(split.shots[1].endSeconds, 3);
  assert.equal(split.shots[2].startSeconds, 3);
  assert.equal(split.activeShotId, split.shots[2].id);
  assert.equal(split.selectedIds.size, 3);
  assert.ok(split.selectedIds.has(split.shots[2].id));
  assert.deepEqual(split.shots.map(s => s.index), [1, 2, 3, 4, 5, 6, 7]);
  const back = edit(split, { type: 'undo' });
  assert.deepEqual(back.shots, original.shots);
  assert.deepEqual(back.selectedIds, original.selectedIds);
  assert.equal(back.activeShotId, original.activeShotId);
  assert.deepEqual(edit(back, { type: 'redo' }).shots, split.shots);
});

test('merge includes intermediate shots, undo restores individual trims, new edit branches history', () => {
  const trimmed = edit(example(), { type: 'editShot', id: 'shot-2', start: 2.25, end: 3.75 });
  const merged = edit(trimmed, { type: 'mergeShotRange', sourceId: 'shot-4', targetId: 'shot-2' });
  assert.equal(merged.shots.length, 4);
  assert.equal(merged.shots[1].durationSeconds, 5.75);
  assert.deepEqual([...merged.selectedIds], ['shot-2']);
  const restored = edit(merged, { type: 'undo' });
  assert.deepEqual(restored.shots, trimmed.shots);
  const reset = edit(restored, { type: 'resetShotEdit', id: 'shot-2' });
  assert.equal(reset.future.length, 0);
  assert.equal(reset.shots[1].startSeconds, 2);
  assert.deepEqual(edit(reset, { type: 'undo' }).shots, trimmed.shots);
});

test('invalid or zero-length cuts do not create undo entries', () => {
  const state = example();
  for (const time of [NaN, -1, 2, 4, 12]) {
    assert.equal(edit(state, { type: 'splitShot', time }).past.length, 0);
  }
  assert.equal(edit(state, { type: 'editShot', id: 'shot-2', start: 3, end: 3 }).past.length, 0);
});

test('step through reordered variable timestamps without skipping the last frame', () => {
  const clock = frameClock([0, 0.1, 0.04, 0.16, 0.04], 24);
  assert.equal(stepFrame(clock, 0.04, 1, 0.2), 0.1);
  assert.equal(stepFrame(clock, 0.1, -1, 0.2), 0.04);
  assert.equal(stepFrame(clock, 0.2, -1, 0.2), 0.16);
  assert.equal(nearestFrame(clock, 0.13 - 0.001, 0.2), 0.1);
});

const { reducer } = await vite.ssrLoadModule('/src/state/useVideoToolState.ts');
test('automatic ranges, reset and selected duration follow real frame boundaries', () => {
  const times = Array.from({ length: 360 }, (_, i) => i / 30);
  const state = { ...example(), clock: frameClock(times, 30) };
  const shots = state.shots.map(s => ({ ...s, startSeconds: s.startSeconds + 0.001, endSeconds: s.endSeconds - 0.05 }));
  const detected = reducer(state, { type: 'detectSuccess', shots });
  const totalFrames = detected.shots.reduce((n, s) => n + Math.round(s.durationSeconds * 30), 0);
  assert.ok(Math.abs(detected.shots.reduce((n, s) => n + s.durationSeconds, 0) - totalFrames / 30) < 1e-6);
  for (const shot of detected.shots) {
    assert.ok(times.includes(shot.startSeconds) && times.includes(shot.endSeconds));
    assert.equal(shot.originalStartSeconds, shot.startSeconds);
    assert.equal(shot.originalEndSeconds, shot.endSeconds);
  }
  const noIndex = reducer(example(), { type: 'detectSuccess', shots });
  assert.equal(noIndex.shots[0].endSeconds, shots[0].endSeconds);
});

test('unrelated selections survive split and merge history in both directions', () => {
  const toggle = (state, id) => reducer(state, { type: 'toggleShot', id });
  for (const action of [
    { type: 'splitShot', time: 3 },
    { type: 'mergeShotRange', sourceId: 'shot-2', targetId: 'shot-4' },
  ]) {
    const edited = toggle(edit(example(), action), 'shot-6');
    const undo = edit(edited, { type: 'undo' });
    assert.deepEqual(undo.selectedIds, new Set(['shot-2', 'shot-4', 'shot-6']));
    const redo = edit(toggle(undo, 'shot-1'), { type: 'redo' });
    assert.deepEqual(redo.selectedIds, new Set([...edited.selectedIds, 'shot-1']));
  }
});

test('Shift-click selects an inclusive range either way and leaves the preview alone', () => {
  for (const [anchor, id] of [['shot-3', 'shot-6'], ['shot-6', 'shot-3']]) {
    const next = reducer(example(), { type: 'toggleShot', id, anchor });
    assert.deepEqual(next.selectedIds, new Set(['shot-2', 'shot-3', 'shot-4', 'shot-5', 'shot-6']));
    assert.equal(next.activeShotId, 'shot-2');
  }
});

test('mode handoff keeps playback time including trimmed regions and a pending detection', () => {
  const original = example();
  const trimmed = edit(original, { type: 'editShot', id: 'shot-4', start: 6.5, end: 7.5 });
  const next = reducer(trimmed, { type: 'setDetectMode', mode: 'scene', time: 6.25 });
  assert.equal(next.activeShotId, 'shot-4');
  assert.equal(next.resumeTime, 6.25);
  const before = reducer(initialState, { type: 'setDetectMode', mode: 'scene', time: 7 });
  const detected = reducer(reducer(before, { type: 'detectStart' }), { type: 'detectSuccess', shots: original.shots });
  assert.equal(detected.activeShotId, 'shot-4');
  assert.equal(detected.resumeTime, 7);
});

test('file timestamps tolerate floating point noise without rounding partial milliseconds up', async () => {
  const { timestampMs } = await vite.ssrLoadModule('/src/lib/format.ts');
  assert.equal(timestampMs(3.1999999999999997), 3200);
  assert.equal(timestampMs(3.2008), 3200);
  assert.equal(timestampMs(-0.2), 0);
});
