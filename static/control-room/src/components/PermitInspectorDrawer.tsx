import React, { useEffect } from 'react';
import type {
  FacilityConfig,
  PermitEvaluationResult,
  PermitRecord,
} from '../types';
import type { ResolvedProfile } from '../../../../src/core/parameterProfile';
import { buildInspectorEvidence } from '../inspectorEvidence';
import { formatSeparationBuffer } from '../bufferLabel';
import {
  formatLocalWindowPreview,
  formatRelationBadge,
  formatUtcWindow,
  getPermitVisualVariant,
  HAZARD_LABELS,
  isPermitLiveExpired,
  isSyntheticDemoKey,
  openJiraIssue,
} from '../utils';
import { IssueKeyLink } from './IssueKeyLink';
import { permitJiraActionLabel } from '../permitVisuals';

interface PermitInspectorDrawerProps {
  permit: PermitRecord | null;
  evaluation: PermitEvaluationResult | undefined;
  facility: FacilityConfig;
  /** Project parameter profile, to judge the latest atmospheric test (F-11). */
  profile?: ResolvedProfile;
  /** F-03: when the last Emergency Stop was triggered, to void pre-stop gas tests in the drawer. */
  lastEmergencyStopAt?: string | null;
  onClose: () => void;
  onSelectPermit: (issueKey: string) => void;
  onPrint: (issueKey: string) => void;
}

export const PermitInspectorDrawer: React.FC<PermitInspectorDrawerProps> = ({
  permit,
  evaluation,
  facility,
  profile,
  lastEmergencyStopAt,
  onClose,
  onSelectPermit,
  onPrint,
}) => {
  useEffect(() => {
    if (!permit) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [permit, onClose]);

  if (!permit) {
    return null;
  }

  const zone = facility.zones.find((z) => z.id === permit.zoneId);
  const liveExpired = isPermitLiveExpired(permit);
  const { variant, badge } = getPermitVisualVariant(permit, evaluation);
  const requiredChecklist = evaluation?.requiredChecklist ?? [];
  const evidence = profile
    ? buildInspectorEvidence(permit, evaluation, profile, Date.now(), lastEmergencyStopAt ?? null)
    : null;
  // A gas-record item ticked without a recorded test is shown as not verified (F-11).
  const completedSet = new Set(evidence ? evidence.verifiedChecklistIds : permit.completedChecklistIds);
  const unbackedSet = new Set(evidence?.unbackedChecklistIds ?? []);
  const completedCount = requiredChecklist.filter((c) => completedSet.has(c.id)).length;
  const conflicts = evaluation?.conflicts ?? [];
  const openLabel = permitJiraActionLabel(permit, liveExpired);
  const blockingGates = [
    ...(evaluation?.blockReasons ?? []),
    ...(permit.status === 'PENDING' || permit.status === 'ISSUED'
      ? (evidence?.extraBlockingGates ?? [])
      : []),
  ];

  return (
    <aside
      className="sg-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Permit Inspector for ${permit.issueKey}`}
      onClick={onClose}
    >
      <div className="sg-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="sg-drawer-header">
          <div className="sg-drawer-title-group">
            <div className="sg-drawer-badges">
              <IssueKeyLink
                issueKey={permit.issueKey}
                className="sg-issue-link sg-issue-link-lg"
              />
              <span className={`sg-pill sg-pill-${variant}`}>{badge}</span>
              <span className="sg-pill sg-pill-neutral">
                PTW: {liveExpired ? 'EXPIRED (OVERDUE)' : permit.status}
              </span>
            </div>
            <h2 className="sg-drawer-title">{permit.title}</h2>
          </div>

          <button
            type="button"
            className="sg-icon-btn"
            onClick={onClose}
            aria-label="Close permit inspector"
          >
            ✕
          </button>
        </div>

        <div className="sg-drawer-body">
          {/* Metadata Grid */}
          <dl className="sg-meta-grid">
            <div className="sg-meta-item">
              <dt>Facility Zone</dt>
              <dd>
                <strong>{zone ? zone.name : permit.zoneId}</strong>
                {zone && <span className="sg-meta-sub"> ({zone.id} · {zone.level})</span>}
              </dd>
            </div>

            <div className="sg-meta-item">
              <dt>Shift Window (UTC)</dt>
              <dd>
                <strong>{formatUtcWindow(permit.startTime, permit.endTime)}</strong>
                {evaluation && (
                  <span className="sg-meta-sub">
                    {' '}
                    · {formatSeparationBuffer(evaluation.bufferMinutesApplied)}
                  </span>
                )}
                {formatLocalWindowPreview(permit.startTime, permit.endTime) && (
                  <div className="sg-meta-sub">
                    Local: {formatLocalWindowPreview(permit.startTime, permit.endTime)}
                  </div>
                )}
              </dd>
            </div>

            <div className="sg-meta-item">
              <dt>Crew / Team</dt>
              <dd>{permit.team?.trim() || 'Not specified'}</dd>
            </div>

            <div className="sg-meta-item">
              <dt>Jira Assignee</dt>
              <dd>{permit.assignee || 'Unassigned'}</dd>
            </div>

            {evidence && (
              <>
                <div className="sg-meta-item">
                  <dt>Requested by</dt>
                  <dd>{evidence.requester}</dd>
                </div>
                <div className="sg-meta-item">
                  <dt>Issuing Authority</dt>
                  <dd>{evidence.issuer}</dd>
                </div>
              </>
            )}
          </dl>

          {liveExpired && (
            <div className="sg-callout sg-callout-warn" role="alert">
              <strong>Permit EXPIRED (OVERDUE):</strong> the issued work window ended at{' '}
              {formatUtcWindow(permit.startTime, permit.endTime)}. Halt work immediately and renew
              or hand back the permit; it can no longer authorize execution.
            </div>
          )}

          {/* Hazards */}
          <div className="sg-drawer-section">
            <h3 className="sg-drawer-section-title">Declared Hazard Classes</h3>
            <div className="sg-hazard-list">
              {permit.hazards.length === 0 ? (
                <span className="sg-muted">No hazards configured (fail-closed).</span>
              ) : (
                permit.hazards.map((h) => (
                  <span key={h} className="sg-hazard-chip">
                    {HAZARD_LABELS[h] ?? h}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* SIMOPS Conflicts */}
          <div className="sg-drawer-section">
            <h3 className="sg-drawer-section-title">
              Deterministic SIMOPS Collisions ({conflicts.length})
            </h3>
            {conflicts.length === 0 ? (
              <div className="sg-callout sg-callout-ok">
                No spatial or temporal SIMOPS conflicts detected under the active{' '}
                {evaluation?.bufferMinutesApplied ?? facility.defaultBufferMinutes}-minute buffer
                policy.
              </div>
            ) : (
              <ul className="sg-conflict-cards">
                {conflicts.map((conflict, idx) => {
                  const rel = formatRelationBadge(conflict.relation);
                  const isSelfOrIntrinsic =
                    conflict.source === 'INTRINSIC_ZONE' ||
                    conflict.source === 'INTRA_PERMIT' ||
                    conflict.conflictingIssueKey === permit.issueKey;
                  const conflictZoneName =
                    facility.zones.find((z) => z.id === conflict.conflictingZoneId)?.name ??
                    conflict.conflictingZoneId;
                  return (
                    <li
                      key={`${conflict.conflictingIssueKey}-${idx}`}
                      className={`sg-conflict-card sg-conflict-${conflict.severity.toLowerCase()}`}
                    >
                      <div className="sg-conflict-card-top">
                        <span
                          className={`sg-pill ${
                            conflict.severity === 'PROHIBITED'
                              ? 'sg-pill-danger'
                              : 'sg-pill-warning'
                          }`}
                        >
                          {conflict.severity}
                        </span>
                        <span className={`sg-pill sg-pill-rel-${rel.tone}`}>{rel.label}</span>
                        {isSelfOrIntrinsic ? (
                          <span className="sg-pill sg-pill-neutral">
                            {conflict.source === 'INTRINSIC_ZONE'
                              ? 'Zone Safety Rule'
                              : 'Intra-Permit Rule'}
                          </span>
                        ) : (
                          <>
                            <IssueKeyLink issueKey={conflict.conflictingIssueKey} />
                            <button
                              type="button"
                              className="sg-link-subtle"
                              onClick={() => onSelectPermit(conflict.conflictingIssueKey)}
                            >
                              Inspect
                            </button>
                          </>
                        )}
                      </div>
                      <div className="sg-conflict-hazards">
                        <strong>{HAZARD_LABELS[conflict.candidateHazard]}</strong> ×{' '}
                        <strong>{HAZARD_LABELS[conflict.existingHazard]}</strong> ·{' '}
                        {conflictZoneName}
                      </div>
                      <p className="sg-conflict-reason">{conflict.reason}</p>
                      <div className="sg-conflict-window">
                        Overlap window: {formatUtcWindow(conflict.overlapStart, conflict.overlapEnd)}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Pre-work Checklist Progress */}
          <div className="sg-drawer-section">
            <div className="sg-drawer-section-head">
              <h3 className="sg-drawer-section-title">Pre-Work Safety Checklist</h3>
              <span
                className={`sg-pill ${
                  completedCount === requiredChecklist.length && requiredChecklist.length > 0
                    ? 'sg-pill-issued'
                    : 'sg-pill-warning'
                }`}
              >
                {completedCount} / {requiredChecklist.length} completed
              </span>
            </div>

            {requiredChecklist.length === 0 ? (
              <p className="sg-muted">No checklist items generated yet.</p>
            ) : (
              <ul className="sg-checklist">
                {requiredChecklist.map((item) => {
                  const done = completedSet.has(item.id);
                  const unbacked = unbackedSet.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className={`sg-checklist-item ${done ? 'sg-check-done' : 'sg-check-missing'}`}
                    >
                      <span className="sg-check-icon" aria-hidden="true">
                        {done ? '✓' : unbacked ? '!' : '○'}
                      </span>
                      <span>
                        {item.label}
                        {unbacked && (
                          <strong> — ticked, but no atmospheric test is recorded</strong>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Supervisor Sign-off & Mitigation Notes */}
          {evaluation?.requiresSupervisorSignOff && (
            <div className="sg-drawer-section">
              <h3 className="sg-drawer-section-title">Restricted Gate Controls</h3>
              <div
                className={`sg-callout ${
                  permit.supervisorSignOff && permit.supervisorAccountId
                    ? 'sg-callout-ok'
                    : 'sg-callout-warning'
                }`}
              >
                <div>
                  <strong>Supervisor Sign-Off:</strong>{' '}
                  {permit.supervisorSignOff && permit.supervisorAccountId
                    ? `Signed off in Jira${permit.supervisorName ? ` by ${permit.supervisorName}` : ''}${permit.supervisorSignedAt ? ` at ${permit.supervisorSignedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}`
                    : 'Pending: a Shift Supervisor must sign off in their own Jira session'}
                </div>
                {permit.mitigationNotes ? (
                  <div className="sg-mitigation-note">
                    <strong>Mitigation Controls:</strong> {permit.mitigationNotes}
                  </div>
                ) : (
                  <div className="sg-mitigation-note">
                    Mitigation notes required before issuance.
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="sg-drawer-section">
            <h3 className="sg-drawer-section-title">Evidence &amp; Close-out</h3>
            {evidence ? (
              <>
                <div
                  className={`sg-mitigation-note ${
                    evidence.gas.status === 'MISSING' ||
                    evidence.gas.status === 'OUT_OF_LIMITS' ||
                    evidence.gas.status === 'STALE'
                      ? 'sg-evidence-bad'
                      : ''
                  }`}
                >
                  <strong>Atmospheric test:</strong> {evidence.gas.text}
                </div>
                <div
                  className={`sg-mitigation-note ${
                    evidence.isolation.status === 'MISSING' ? 'sg-evidence-bad' : ''
                  }`}
                >
                  <strong>Isolation / LOTO reference:</strong> {evidence.isolation.text}
                </div>
              </>
            ) : (
              permit.isolationReference && (
                <div className="sg-mitigation-note">
                  <strong>Isolation / LOTO reference:</strong> {permit.isolationReference}
                </div>
              )
            )}
            {permit.closeReason && (
              <div className="sg-mitigation-note">
                <strong>{permit.closeReason === 'COMPLETED' ? 'Closed (work completed)' : 'Cancelled / revoked'}:</strong>{' '}
                {permit.closedAt ? `${permit.closedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}
                {permit.closedByDisplayName ? ` by ${permit.closedByDisplayName}` : ''}
                {permit.closeNote ? ` — ${permit.closeNote}` : ''}
              </div>
            )}
          </div>

          {/* Block Reasons */}
          {blockingGates.length > 0 && (
            <div className="sg-drawer-section">
              <h3 className="sg-drawer-section-title">Blocking Gates</h3>
              <ul className="sg-block-list">
                {blockingGates.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="sg-drawer-footer">
          {isSyntheticDemoKey(permit.issueKey) ? (
            <button type="button" className="sg-btn sg-btn-secondary sg-btn-full" disabled>
              Local Demo Permit — No Jira Ticket
            </button>
          ) : (
            <button
              type="button"
              className="sg-btn sg-btn-primary sg-btn-full"
              onClick={() => openJiraIssue(permit.issueKey)}
            >
              {openLabel}
            </button>
          )}
          <button
            type="button"
            className="sg-btn sg-btn-secondary sg-btn-full"
            onClick={() => onPrint(permit.issueKey)}
            title="Print a field copy to display at the work site"
          >
            Print Field Copy
          </button>
        </div>
      </div>
    </aside>
  );
};
