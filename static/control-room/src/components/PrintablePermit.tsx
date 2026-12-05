import React from 'react';
import { checkReading, resolveProfile, type ResolvedProfile } from '../../../../src/core/parameterProfile';
import type { FacilityConfig, PermitEvaluationResult, PermitRecord } from '../types';
import { formatUtcWindow, HAZARD_LABELS, isPermitLiveExpired } from '../utils';

interface PrintablePermitProps {
  projectKey: string;
  permit: PermitRecord;
  evaluation: PermitEvaluationResult | undefined;
  facility: FacilityConfig;
  profile?: ResolvedProfile;
  printedAt: Date;
}

/**
 * Field copy of a permit for display at the work site (UK HSE HSG250 para 18: permits displayed
 * "at the work site, or in a recognised location near to the work site"). Rendered only for
 * printing; anything other than a live ISSUED permit carries a "do not start work" banner.
 */
export const PrintablePermit: React.FC<PrintablePermitProps> = ({
  projectKey,
  permit,
  evaluation,
  facility,
  profile,
  printedAt,
}) => {
  const zone = facility.zones.find((z) => z.id === permit.zoneId);
  const expired = isPermitLiveExpired(permit);
  const isLive = permit.status === 'ISSUED' && !expired;
  const completed = new Set(permit.completedChecklistIds);
  const effectiveProfile = profile ?? resolveProfile();
  const readings = [...(permit.gasReadings ?? [])].reverse();
  const notLiveReason =
    permit.status === 'CANCELLED'
      ? permit.closeReason === 'COMPLETED'
        ? 'PERMIT CLOSED — WORK COMPLETED'
        : 'PERMIT CANCELLED / REVOKED'
      : expired
        ? 'PERMIT WINDOW EXPIRED'
        : 'PERMIT NOT ISSUED';

  return (
    <article className="sg-print-permit" aria-label={`Field copy of ${permit.issueKey}`}>
      {!isLive && <div className="sg-print-void">{notLiveReason} — DO NOT START WORK</div>}
      <header className="sg-print-header">
        <div>
          <div className="sg-print-kicker">SafeGate SIMOPS · Permit-to-Work field copy</div>
          <h1>
            {permit.issueKey} — {permit.title}
          </h1>
        </div>
        <div className="sg-print-status">{isLive ? 'ISSUED' : permit.status}</div>
      </header>

      <table className="sg-print-table">
        <tbody>
          <tr>
            <th>Project</th>
            <td>{projectKey}</td>
            <th>Facility</th>
            <td>{facility.name}</td>
          </tr>
          <tr>
            <th>Zone</th>
            <td>{zone ? `${zone.name} (${zone.id})` : permit.zoneId}</td>
            <th>Hazards</th>
            <td>{permit.hazards.map((h) => HAZARD_LABELS[h] ?? h).join(', ')}</td>
          </tr>
          <tr>
            <th>Valid window</th>
            <td colSpan={3}>{formatUtcWindow(permit.startTime, permit.endTime)}</td>
          </tr>
          <tr>
            <th>Requested by</th>
            <td>{permit.requestedByDisplayName ?? '—'}</td>
            <th>Issued by</th>
            <td>{permit.issuedBy ?? '—'}</td>
          </tr>
          <tr>
            <th>Crew</th>
            <td>{permit.team?.trim() || 'Not specified'}</td>
            <th>Shift supervisor</th>
            <td>{permit.supervisorName ?? '—'}</td>
          </tr>
          <tr>
            <th>Isolation / LOTO ref.</th>
            <td colSpan={3}>{permit.isolationReference ?? '—'}</td>
          </tr>
          {permit.mitigationNotes && (
            <tr>
              <th>Mitigation controls</th>
              <td colSpan={3}>{permit.mitigationNotes}</td>
            </tr>
          )}
          <tr>
            <th>SIMOPS verdict</th>
            <td colSpan={3}>
              {evaluation ? `${evaluation.simopsStatus} (${evaluation.decision})` : '—'}
              {evaluation && evaluation.conflicts.length > 0
                ? ` · ${evaluation.conflicts
                    .map((c) => `${c.conflictingIssueKey} ${c.severity}`)
                    .join('; ')}`
                : ''}
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Pre-work checklist</h2>
      <ul className="sg-print-checklist">
        {(evaluation?.requiredChecklist ?? []).map((item) => (
          <li key={item.id}>
            <span className="sg-print-box">{completed.has(item.id) ? '✔' : ' '}</span> {item.label}
          </li>
        ))}
      </ul>

      {readings.length > 0 && (
        <>
          <h2>Atmospheric tests (latest first)</h2>
          <table className="sg-print-table sg-print-gas">
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>O2 %</th>
                <th>LEL %</th>
                <th>H2S ppm</th>
                <th>CO ppm</th>
                <th>Tester</th>
                <th>Detector</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {readings.map((r) => (
                <tr key={r.id}>
                  <td>{r.takenAt.slice(0, 16).replace('T', ' ')}</td>
                  <td>{r.o2Pct}</td>
                  <td>{r.lelPct}</td>
                  <td>{r.h2sPpm}</td>
                  <td>{r.coPpm}</td>
                  <td>{r.testerName}</td>
                  <td>{r.detectorId}</td>
                  <td>
                    {checkReading(r, permit.hazards, effectiveProfile).every((c) => c.pass)
                      ? 'Within limits'
                      : 'OUTSIDE LIMITS'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h2>Periodic re-tests and sign-off on site</h2>
      <table className="sg-print-table sg-print-blank">
        <thead>
          <tr>
            <th>Time</th>
            <th>O2 %</th>
            <th>LEL %</th>
            <th>H2S ppm</th>
            <th>CO ppm</th>
            <th>Tester initials</th>
          </tr>
        </thead>
        <tbody>
          {[0, 1, 2, 3].map((i) => (
            <tr key={i}>
              <td />
              <td />
              <td />
              <td />
              <td />
              <td />
            </tr>
          ))}
        </tbody>
      </table>

      <footer className="sg-print-footer">
        Printed {printedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC. The live permit
        status is in Jira and the SafeGate Control Room: this paper copy is void after the window
        ends or if the permit is revoked, closed or the site Emergency Stop is triggered. SafeGate
        SIMOPS is decision support and does not replace on-site gas testing or physical isolation.
      </footer>
    </article>
  );
};
