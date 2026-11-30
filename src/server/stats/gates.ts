export type TileState = 'hidden' | 'baseline' | 'live';
export type TileId = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'S9';

/** Minimum live sample per tile (01_PLAN §2.4). Changing a gate => update METHODOLOGY.md. */
export const MIN_SAMPLE: Record<TileId, number> = {
  S1: 30,
  S2: 30,
  S3: 5,
  S4: 3,
  S5: 50,
  S6: 30,
  S7: 10,
  S8: 100,
  S9: 10,
};

/** Hysteresis: a tile that is live stays live until its sample falls below this share of its minimum. */
export const HYSTERESIS = 0.7;

/**
 * Per-tile state machine: live (gate passed) > baseline (benchmark corpus has the tile) > hidden.
 * Baseline and live are NEVER blended: the state decides which single source supplies the number.
 */
export function tileState(
  id: TileId,
  liveN: number,
  hasBaseline: boolean,
  previous?: TileState,
): TileState {
  const min = MIN_SAMPLE[id];
  if (liveN >= min) return 'live';
  if (previous === 'live' && liveN >= min * HYSTERESIS) return 'live';
  return hasBaseline ? 'baseline' : 'hidden';
}
