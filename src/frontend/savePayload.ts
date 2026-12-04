import { HAZARD_DETAILED_LABELS } from '../core';
import type { HazardClass } from '../core';
import type { PermitFormValues } from './PermitScopeEditor';
import { buildUtcWindow, formatUtcWindow } from './timeUtils';

export interface SuggestedDraftScope {
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  team: string;
}

export interface PermitScopePayload {
  zoneId: string;
  hazards: HazardClass[];
  startTime: string;
  endTime: string;
  team: string;
}

/**
 * Builds the permit scope sent to savePermitParameters.
 * `overrides` carries values read from the editor at click time (e.g. a Crew value
 * still being typed), so the save never depends on a prior blur re-render.
 */
export function buildPermitScopePayload(
  form: PermitFormValues,
  draft: SuggestedDraftScope,
  useSuggestedDraft: boolean,
  overrides: Partial<PermitFormValues> = {},
): PermitScopePayload {
  if (useSuggestedDraft) {
    return {
      zoneId: draft.zoneId,
      hazards: draft.hazards,
      startTime: draft.startTime,
      endTime: draft.endTime,
      team: draft.team,
    };
  }
  const merged: PermitFormValues = { ...form, ...overrides };
  const windowObj = buildUtcWindow(
    merged.workDate,
    merged.startHHMM,
    merged.endHHMM,
    merged.allowSameTimeAsFullDay,
  );
  return {
    zoneId: merged.zoneId,
    hazards: merged.hazards,
    startTime: windowObj.startTime,
    endTime: windowObj.endTime,
    team: merged.team,
  };
}

/** Human-readable "Suggested:" line: zone name + level and hazard labels, never raw ids. */
export function formatSuggestedScope(
  draft: SuggestedDraftScope,
  zones: Array<{ id: string; name: string; level?: string }>,
): string {
  const zone = zones.find((candidate) => candidate.id === draft.zoneId);
  const zoneText = zone ? `${zone.name}${zone.level ? ` [${zone.level}]` : ''}` : draft.zoneId;
  const hazardText = draft.hazards.map((hazard) => HAZARD_DETAILED_LABELS[hazard] ?? hazard).join(', ');
  return `${zoneText} · ${hazardText} · ${formatUtcWindow(draft.startTime, draft.endTime)}`;
}
