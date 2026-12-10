import React, { useState } from 'react';
import {
  compareToReference,
  PROFILE_FIXED_LOGIC,
  PROFILE_NAME,
  US_REFERENCE_FIXED_VALUES,
  US_REFERENCE_PARAMETERS,
  validateParameterValue,
  type ProfileParameterDefinition,
  type ResolvedProfile,
} from '../../../../src/core/parameterProfile';

interface ParameterProfilePanelProps {
  profile: ResolvedProfile;
  bufferMinutes: number;
  canEdit: boolean;
  isSaving: boolean;
  onSave: (parameterId: string, value: number | null, justification?: string) => Promise<boolean>;
}

function floorText(def: ProfileParameterDefinition): string {
  const direction = def.stricter === 'LOWER' ? 'at most' : 'at least';
  // LT comparators ("must be below") and exclusive floors read as strict, never "at most" (E17).
  if (def.floorExclusive || def.comparator === 'LT') {
    return `${def.stricter === 'LOWER' ? 'below' : 'above'} ${def.floor} ${def.unit}`;
  }
  return `${direction} ${def.floor} ${def.unit}`;
}

export const ParameterProfilePanel: React.FC<ParameterProfilePanelProps> = ({
  profile,
  bufferMinutes,
  canEdit,
  isSaving,
  onSave,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [justification, setJustification] = useState('');
  const comparisons = US_REFERENCE_PARAMETERS.map((d) => compareToReference(d.id, profile[d.id]));
  const stricterCount = comparisons.filter((c) => c === 'STRICTER').length;
  const looserCount = comparisons.filter((c) => c === 'LOOSER').length;
  const draftNumber = Number(draft.replace(',', '.'));
  const draftError =
    editingId && draft.trim() !== ''
      ? validateParameterValue(editingId, draftNumber, profile)
      : null;
  // F-06: loosening a value past the reference default needs a written reason (audited).
  const draftIsLooser =
    editingId !== null &&
    draft.trim() !== '' &&
    !draftError &&
    Number.isFinite(draftNumber) &&
    compareToReference(editingId, draftNumber) === 'LOOSER';
  const justificationMissing = draftIsLooser && justification.trim().length < 10;

  return (
    <section className="sg-panel sg-profile-panel" aria-label="Parameter profile">
      <div className="sg-panel-head">
        <div>
          <h2 className="sg-panel-title">Parameter Profile</h2>
          <p className="sg-panel-subtitle">
            {PROFILE_NAME}.{' '}
            {stricterCount + looserCount === 0
              ? 'All values are the reference defaults.'
              : `Changed from the reference: ${stricterCount} stricter, ${looserCount} looser (still within the floor).`}{' '}
            Values can never go past the floor (the published limit); every change is audited. Not
            a compliance claim.
          </p>
        </div>
        <button
          type="button"
          className="sg-btn sg-btn-secondary sg-btn-sm"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'Hide Profile' : 'View Profile'}
        </button>
      </div>

      {expanded && (
        <div className="sg-audit-body">
          <table className="sg-collisions-table sg-profile-table">
            <thead>
              <tr>
                <th>Parameter</th>
                <th>Project value</th>
                <th>Reference default</th>
                <th>Floor (loosest allowed)</th>
                <th>Source</th>
                {canEdit && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {US_REFERENCE_PARAMETERS.map((def) => {
                const isEditing = editingId === def.id;
                const comparison = compareToReference(def.id, profile[def.id]);
                const changed = comparison !== 'DEFAULT';
                return (
                  <tr key={def.id}>
                    <td>{def.label}</td>
                    <td className="sg-mono">
                      {isEditing ? (
                        <input
                          className="sg-input sg-input-narrow"
                          type="number"
                          step="0.1"
                          value={draft}
                          aria-label={`New value for ${def.label}`}
                          aria-invalid={Boolean(draftError)}
                          autoFocus
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              setEditingId(null);
                            }
                          }}
                        />
                      ) : (
                        <>
                          {profile[def.id]} {def.unit}
                          {comparison === 'STRICTER' && (
                            <span className="sg-pill sg-pill-neutral sg-pill-xs">stricter than reference</span>
                          )}
                          {comparison === 'LOOSER' && (
                            <span className="sg-pill sg-pill-warning sg-pill-xs">
                              looser than reference, within floor
                            </span>
                          )}
                        </>
                      )}
                      {isEditing && draftError && <div className="sg-error-inline">{draftError}</div>}
                      {isEditing && draftIsLooser && (
                        <div>
                          <input
                            className="sg-input"
                            type="text"
                            maxLength={300}
                            value={justification}
                            aria-label={`Reason for loosening ${def.label}`}
                            placeholder="Reason (required, at least 10 characters)"
                            onChange={(e) => setJustification(e.target.value)}
                          />
                          <div className="sg-muted sg-small">
                            Looser than the reference default: the reason is recorded in the Audit
                            Log, and ISSUED permits that no longer meet the new value are revoked.
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="sg-mono">
                      {def.defaultValue} {def.unit}
                    </td>
                    <td className="sg-mono">{floorText(def)}</td>
                    <td>
                      {def.source}
                      {def.sourceNote && <div className="sg-muted sg-small">{def.sourceNote}</div>}
                    </td>
                    {canEdit && (
                      <td className="sg-nowrap">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              className="sg-btn sg-btn-primary sg-btn-sm"
                              disabled={
                                isSaving ||
                                draft.trim() === '' ||
                                Boolean(draftError) ||
                                justificationMissing
                              }
                              onClick={() => {
                                void onSave(
                                  def.id,
                                  draftNumber,
                                  draftIsLooser ? justification.trim() : undefined,
                                ).then((ok) => {
                                  if (ok) setEditingId(null);
                                });
                              }}
                            >
                              Save
                            </button>{' '}
                            <button
                              type="button"
                              className="sg-btn sg-btn-secondary sg-btn-sm"
                              disabled={isSaving}
                              onClick={() => setEditingId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : def.fixed ? (
                          <span className="sg-muted sg-small">Fixed (SafeGate rule)</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="sg-btn sg-btn-secondary sg-btn-sm"
                              disabled={isSaving}
                              onClick={() => {
                                setEditingId(def.id);
                                setDraft(String(profile[def.id]));
                                setJustification('');
                              }}
                            >
                              Adjust
                            </button>
                            {changed && (
                              <>
                                {' '}
                                <button
                                  type="button"
                                  className="sg-btn sg-btn-secondary sg-btn-sm"
                                  disabled={isSaving}
                                  onClick={() => void onSave(def.id, null)}
                                >
                                  Reset
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>

          <h3 className="sg-drawer-section-title">Fixed reference values</h3>
          <table className="sg-collisions-table sg-profile-table">
            <tbody>
              {US_REFERENCE_FIXED_VALUES.map((row) => (
                <tr key={row.label}>
                  <td>{row.label}</td>
                  <td className="sg-mono">
                    {row.label.startsWith('Post-hot-work')
                      ? `${bufferMinutes} min in use (floor 30 min)`
                      : row.value}
                  </td>
                  <td>{row.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="sg-muted sg-small">{PROFILE_FIXED_LOGIC}</p>
        </div>
      )}
    </section>
  );
};
