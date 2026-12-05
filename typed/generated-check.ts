// Type-level checks of the generated contract types: an ID is a branded string, so a plain
// string does not type check where an ID is expected. `npm run typecheck` runs this file.
import type { OverrideRecord, ScreenId, TrackerPatch, Evidence } from './generated/turboux-core';

export function screenOf(record: OverrideRecord): ScreenId | null {
  return record.screen;
}

// @ts-expect-error a plain string is not a ScreenId
export const notAnId: ScreenId = 'home';

export const patch: TrackerPatch = { evidence: 'E2' satisfies Evidence, notes: null };

// @ts-expect-error E9 is not an evidence level
export const badEvidence: Evidence = 'E9';
