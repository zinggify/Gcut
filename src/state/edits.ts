import type { ShotInState } from '../types';
import type { State } from './useVideoToolState';
import { frameAt, stepFrame } from '../lib/frames';

export interface Snapshot {
  shots: ShotInState[];
  selectedIds: Set<string>;
  activeShotId: string | null;
}

export interface HistoryEntry extends Snapshot {
  // Only ids created, removed or combined by this edit may change their checkmarks.
  affected: string[];
}

export type EditAction =
  | { type: 'undo' | 'redo' }
  | { type: 'splitShot'; time: number }
  | { type: 'mergeShotRange'; sourceId: string; targetId: string }
  | { type: 'editShot'; id: string; start: number; end: number }
  | { type: 'resetShotEdit'; id: string };

function snapshot({ shots, selectedIds, activeShotId }: State, affected: string[]): HistoryEntry {
  return { shots, selectedIds, activeShotId, affected };
}

// All snapshots share unchanged shots, thumbnails and immutable selection sets.
function commit(state: State, change: Partial<Snapshot>, notice?: string, affected: string[] = []): State {
  return {
    ...state, ...change,
    past: [...state.past.slice(-99), snapshot(state, affected)], future: [],
    toast: notice ? { kind: 'info', text: notice } : null,
  };
}

function renumber(shots: ShotInState[]) {
  return shots.map((s, i) => s.index === i + 1 ? s : { ...s, index: i + 1 });
}

function range(shot: ShotInState, startSeconds: number, endSeconds: number) {
  return { ...shot, startSeconds, endSeconds, durationSeconds: endSeconds - startSeconds };
}

export function edit(state: State, action: EditAction): State {
  const { shots, activeShotId, past, future } = state;
  switch (action.type) {
    case 'undo':
    case 'redo': {
      const undo = action.type === 'undo';
      const target = (undo ? past : future).at(-1);
      if (!target) return state;
      const { affected, shots: restored, activeShotId: focus } = target;
      const selectedIds = new Set(state.selectedIds);
      for (const id of affected) {
        if (target.selectedIds.has(id)) selectedIds.add(id);
        else selectedIds.delete(id);
      }
      const opposite = snapshot(state, affected);
      return {
        ...state, shots: restored, activeShotId: focus, selectedIds,
        past: undo ? past.slice(0, -1) : [...past, opposite],
        future: undo ? [...future, opposite] : future.slice(0, -1),
        toast: null,
      };
    }
    case 'splitShot': {
      const i = shots.findIndex(s => s.id === activeShotId);
      const shot = shots[i];
      if (!shot || !Number.isFinite(action.time)) return state;
      const cut = frameAt(state.clock, action.time);
      if (cut <= shot.startSeconds + 0.00001 || cut >= shot.endSeconds - 0.00001) {
        return { ...state, toast: { kind: 'info', text: '请把播放头移到镜头内部再切分' } };
      }
      const left = {
        ...range(shot, shot.startSeconds, cut),
        originalStartSeconds: Math.min(shot.originalStartSeconds, shot.startSeconds),
        originalEndSeconds: cut, refreshThumb: true,
      };
      const right = {
        ...range(shot, cut, shot.endSeconds), id: 'cut-' + state.nextCutId,
        originalStartSeconds: cut, originalEndSeconds: Math.max(shot.originalEndSeconds, shot.endSeconds),
        refreshThumb: true,
      };
      const selectedIds = new Set(state.selectedIds);
      if (selectedIds.has(shot.id)) selectedIds.add(right.id);
      return commit({ ...state, nextCutId: state.nextCutId + 1 }, {
        shots: renumber([...shots.slice(0, i), left, right, ...shots.slice(i + 1)]),
        selectedIds, activeShotId: right.id,
      }, '已切分为两段', [shot.id, right.id]);
    }
    case 'mergeShotRange': {
      const a = shots.findIndex(s => s.id === action.sourceId);
      const b = shots.findIndex(s => s.id === action.targetId);
      if (a < 0 || b < 0 || a === b) return state;
      const from = Math.min(a, b), to = Math.max(a, b);
      const group = shots.slice(from, to + 1);
      const start = Math.min(...group.map(s => s.startSeconds));
      const end = Math.max(...group.map(s => s.endSeconds));
      const merged = {
        ...range(shots[from], start, end),
        originalStartSeconds: start, originalEndSeconds: end, refreshThumb: true,
      };
      const selectedIds = new Set(state.selectedIds);
      for (const s of group) selectedIds.delete(s.id);
      if (group.some(s => state.selectedIds.has(s.id))) selectedIds.add(merged.id);
      return commit(state, {
        shots: renumber([...shots.slice(0, from), merged, ...shots.slice(to + 1)]),
        activeShotId: merged.id, selectedIds,
      }, '已合并 ' + group.length + ' 段', group.map(s => s.id));
    }
    case 'editShot':
    case 'resetShotEdit': {
      const shot = shots.find(s => s.id === action.id);
      if (!shot) return state;
      const start = action.type === 'editShot' ? action.start : shot.originalStartSeconds;
      const end = action.type === 'editShot' ? action.end : shot.originalEndSeconds;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 ||
          end > state.videoDurationSec + 0.001 || start >= end ||
          (start === shot.startSeconds && end === shot.endSeconds)) return state;
      if (action.type === 'editShot' && stepFrame(state.clock, start, 1, state.videoDurationSec) > end + 0.00001) {
        return state;
      }
      return commit(state, { shots: shots.map(s => s === shot ? range(s, start, end) : s) });
    }
  }
}
