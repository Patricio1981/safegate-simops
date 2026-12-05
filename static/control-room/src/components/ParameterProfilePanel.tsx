import React, { useState } from 'react';
import {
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
  onSave: (parameterId: string, value: number | null) => Promise<boolean>;
}

function floorText(def: ProfileParameterDefinition): string {
  const direction = def.stricter === 'LOWER' ? 'at most' : 'at least';
  if (def.floorExclusive) {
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
  const changedCount = US_REFERENCE_PARAMETERS.filter((d) => profile[d.id] !== d.defaultValue).length;
  const draftNumber = Number(draft.replace(',', '.'));
  const draftError =
    editingId && draft.trim() !== ''
      ? validateParameterValue(editingId, draftNumber, profile)
      : null;

  return (
    <section className="sg-panel sg-profile-panel" aria-label="Parameter profile">
      <div className="sg-panel-head">
        <div>
          <h2 className="sg-panel-title">Parameter Profile</h2>
          <p className="sg-panel-subtitle">
            {PROFILE_NAME}.{' '}
            {changedCount === 0
              ? 'All values are the reference defaults.'
              : `${changedCount} value(s) made stricter for this project.`}{' '}
            Values can only be made stricter than the floor; every change is audited. Not a
            compliance claim.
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
                const changed = profile[def.id] !== def.defaultValue;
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
                          {changed && <span className="sg-pill sg-pill-neutral sg-pill-xs">stricter</span>}
                        </>
                      )}
                      {isEditing && draftError && <div className="sg-error-inline">{draftError}</div>}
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
                              disabled={isSaving || draft.trim() === '' || Boolean(draftError)}
                              onClick={() => {
                                void onSave(def.id, draftNumber).then((ok) => {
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
                        ) : (
                          <>
                            <button
                              type="button"
                              className="sg-btn sg-btn-secondary sg-btn-sm"
                              disabled={isSaving}
                              onClick={() => {
                                setEditingId(def.id);
                                setDraft(String(profile[def.id]));
                              }}
                            >
                              Make stricter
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
