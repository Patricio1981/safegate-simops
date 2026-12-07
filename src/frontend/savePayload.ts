import { HAZARD_DETAILED_LABELS } from '../core';
import type { HazardClass } from '../core';
import type { PermitFormValues } from './PermitScopeEditor';
import type { IssuePermitState } from '../services';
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

/**
 * Scope the panel is showing, sent with every save so the server can ignore checklist and
 * sign-off values from a panel that is already out of date (double click, E2E 7 Dec, E1).
 */
export function buildBaseScope(
  permit: { zoneId: string; hazards: HazardClass[]; startTime: string; endTime: string } | null | undefined,
): { zoneId: string; hazards: HazardClass[]; startTime: string; endTime: string } | undefined {
  if (!permit) return undefined;
  return {
    zoneId: permit.zoneId,
    hazards: [...permit.hazards],
    startTime: permit.startTime,
    endTime: permit.endTime,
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

export interface SaveFeedback {
  appearance: 'success' | 'warning' | 'error';
  title: string;
  body: string;
}

/** Result message shown after a save; also rebuilt from reloaded state after the Jira panel refresh. */
export function buildSaveFeedback(next: IssuePermitState): SaveFeedback {
  const simopsStatus = next.evaluation?.simopsStatus;
  const hasPairwiseProhibited = (next.evaluation?.conflicts ?? []).some(
    (c) =>
      c.severity === 'PROHIBITED' && c.source !== 'INTRINSIC_ZONE' && c.source !== 'INTRA_PERMIT',
  );
  const baseBody =
    simopsStatus === 'INVALID'
      ? next.evaluation?.blockReasons.join(' ') ||
        'Resolve the permit validation errors before issuing.'
      : simopsStatus === 'PROHIBITED'
        ? hasPairwiseProhibited
          ? 'Active SIMOPS collision detected. Review conflicting permits or apply a safe window below.'
          : 'Intrinsic zone or intra-permit prohibition detected. Change the facility zone or hazard scope to resolve.'
        : simopsStatus === 'RESTRICTED'
          ? 'Restricted SIMOPS gate detected. Complete mitigation controls, supervisor sign-off, and checklist before issuing.'
          : 'No SIMOPS pair conflicts detected. Complete mandatory pre-work checklist to approve and issue permit.';
  const resetNotice = next.checklistResetNotice ?? next.recentSave?.checklistResetNotice;
  return {
    appearance:
      simopsStatus === 'PROHIBITED' || simopsStatus === 'INVALID'
        ? 'error'
        : simopsStatus === 'RESTRICTED'
          ? 'warning'
          : 'success',
    title: `Permit parameters saved — SIMOPS verdict: ${next.evaluation?.decision ?? 'EVALUATED'}`,
    body: resetNotice ? `${resetNotice} ${baseBody}` : baseBody,
  };
}
