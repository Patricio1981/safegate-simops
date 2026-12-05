import { buildCsv, csvFileStamp } from '../../../src/core/csv';
import { latestGasReading } from '../../../src/core/parameterProfile';
import { HAZARD_LABELS } from '../../../src/core/display';
import type { ControlRoomState, PublicConfigAuditEntry } from './types';
import { summarizeAuditEntry } from './auditSummary';

/** Permit register: one row per permit the caller can see in the Control Room. */
export function buildPermitRegisterCsv(state: ControlRoomState, now: Date): string {
  const zoneName = new Map(state.facility.zones.map((z) => [z.id, z.name]));
  const headers = [
    'Issue key',
    'Title',
    'Zone ID',
    'Zone',
    'Hazards',
    'Window start (UTC)',
    'Window end (UTC)',
    'Permit status',
    'Close reason',
    'Closed at (UTC)',
    'Closed by',
    'SIMOPS status',
    'Decision',
    'Checklist verified',
    'Checklist required',
    'Requested by',
    'Issued by',
    'Shift supervisor',
    'Isolation / LOTO reference',
    'Latest gas test (UTC)',
    'O2 %',
    'LEL %',
    'H2S ppm',
    'CO ppm',
    'Gas tester',
    'Detector',
    'Revoked at (UTC)',
  ];
  const rows = state.permits.map((p) => {
    const ev = state.evaluations[p.issueKey];
    const reading = latestGasReading(p);
    return [
      p.issueKey,
      p.title,
      p.zoneId,
      zoneName.get(p.zoneId) ?? '',
      p.hazards.map((h) => HAZARD_LABELS[h] ?? h),
      p.startTime,
      p.endTime,
      p.status,
      p.closeReason ?? '',
      p.closedAt ?? '',
      p.closedByDisplayName ?? '',
      ev?.simopsStatus ?? '',
      ev?.decision ?? '',
      p.completedChecklistIds.length,
      ev?.requiredChecklist.length ?? '',
      p.requestedByDisplayName ?? '',
      p.issuedBy ?? '',
      p.supervisorName ?? '',
      p.isolationReference ?? '',
      reading?.takenAt ?? '',
      reading?.o2Pct ?? '',
      reading?.lelPct ?? '',
      reading?.h2sPpm ?? '',
      reading?.coPpm ?? '',
      reading?.testerName ?? '',
      reading?.detectorId ?? '',
      p.revokedAt ?? '',
    ];
  });
  rows.push([]);
  rows.push([
    `Exported ${now.toISOString()} from SafeGate SIMOPS, project ${state.projectKey}. Permits hidden from you by Jira issue security are not included.`,
  ]);
  return buildCsv(headers, rows);
}

export function buildAuditCsv(
  projectKey: string,
  entries: PublicConfigAuditEntry[],
  retentionLimit: number,
  now: Date,
): string {
  const headers = ['Timestamp (UTC)', 'Actor', 'Event', 'Change summary', 'Justification / notes'];
  const rows: unknown[][] = entries.map((e) => [
    e.timestamp,
    e.actorDisplayName,
    e.eventType ?? 'CONFIG_CHANGE',
    summarizeAuditEntry(e),
    e.overrideReason ?? e.emergencyStopReason ?? '',
  ]);
  rows.push([]);
  rows.push([
    `Exported ${now.toISOString()} from SafeGate SIMOPS, project ${projectKey}. SafeGate keeps the most recent ${retentionLimit} configuration events per project; older events are not retained. Permit issue, block, revoke and close events are recorded as Jira comments on each issue.`,
  ]);
  return buildCsv(headers, rows);
}

export function csvFileName(kind: 'permit-register' | 'audit-log', projectKey: string, now: Date) {
  return `safegate-${projectKey.toLowerCase()}-${kind}-${csvFileStamp(now)}.csv`;
}

/**
 * Starts a download from a click handler. Forge Custom UI iframes carry `allow-downloads`
 * (checked live 5 Dec 2026), so an anchor with `download` on a Blob URL works.
 */
export function downloadCsv(fileName: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
