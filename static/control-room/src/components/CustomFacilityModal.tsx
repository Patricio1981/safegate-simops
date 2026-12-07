import React, { useMemo, useRef, useState } from 'react';
import type {
  BuiltInFacilityPresetId,
  FacilityConfig,
  HazardClass,
  ZoneHazardRestriction,
  ZoneNode,
} from '../types';
import { useModalKeyboard } from '../useModalKeyboard';
import {
  diffRemovedIntrinsicRestrictions,
  MAX_CUSTOM_ZONES,
} from '../../../../src/core/facilityValidation';

const ALL_HAZARDS: HazardClass[] = [
  'HOT_WORK',
  'FLAMMABLE_LINE',
  'CONFINED_SPACE',
  'ELECTRICAL_LOTO',
  'OVERHEAD_CRANE',
  'PRESSURE_NDT',
];

const LEVELS: Array<ZoneNode['level']> = ['ROOF', 'ELEVATED', 'GROUND', 'ISOLATED'];
// Single source of truth with the server-side validator (16 since v3.8.0).
const MAX_ZONES = MAX_CUSTOM_ZONES;

interface EditableZoneRow extends ZoneNode {
  _uid: string;
  idTouched: boolean;
}

function slugifyZoneId(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (!cleaned) return '';
  return /^[A-Z]/.test(cleaned) ? cleaned : `Z_${cleaned}`.slice(0, 32);
}

function cloneFacilityRows(
  f: FacilityConfig,
  nextUid: () => string,
): { name: string; zones: EditableZoneRow[] } {
  return {
    name: f.name,
    zones: f.zones.map((z) => ({
      ...z,
      adjacentZones: [...z.adjacentZones],
      zonesBelow: [...z.zonesBelow],
      zonesAbove: [...z.zonesAbove],
      intrinsicRestrictions: (z.intrinsicRestrictions ?? []).map((r) => ({ ...r })),
      _uid: nextUid(),
      // Existing zones keep their ID stable unless the user edits the ID field directly
      idTouched: true,
    })),
  };
}

function serializeForDirtyCheck(siteName: string, zones: EditableZoneRow[]): string {
  return JSON.stringify({
    name: siteName,
    zones: zones.map(({ _uid: _u, idTouched: _t, ...rest }) => rest),
  });
}

function rewriteListRef(list: string[], oldId: string, nextId: string): string[] {
  if (!oldId || oldId === nextId) return list;
  const out: string[] = [];
  for (const item of list) {
    const mapped = item === oldId ? nextId : item;
    if (mapped && !out.includes(mapped)) {
      out.push(mapped);
    }
  }
  return out;
}

export interface CustomFacilitySavePayload {
  facility: {
    name: string;
    zones: ZoneNode[];
  };
  clonedFromPresetId: BuiltInFacilityPresetId;
  confirmRemovedRestrictions: boolean;
}

interface CustomFacilityModalProps {
  currentFacility: FacilityConfig;
  currentPresetId: string;
  clonedFromPresetId?: BuiltInFacilityPresetId;
  presets?: Record<BuiltInFacilityPresetId, FacilityConfig>;
  referencedZoneIds: string[];
  activeZoneIds: string[];
  isSaving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (payload: CustomFacilitySavePayload) => void;
}

export const CustomFacilityModal: React.FC<CustomFacilityModalProps> = ({
  currentFacility,
  currentPresetId,
  clonedFromPresetId,
  presets,
  referencedZoneIds,
  activeZoneIds,
  isSaving,
  error,
  onClose,
  onSave,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const uidCounter = useRef(0);
  const nextUid = () => {
    uidCounter.current += 1;
    return `zone-row-${uidCounter.current}`;
  };

  const initialSourcePreset: BuiltInFacilityPresetId =
    clonedFromPresetId ??
    (currentPresetId === 'ENERGY_PLANT' ? 'ENERGY_PLANT' : 'DATA_CENTER');

  const [sourcePreset, setSourcePreset] = useState<BuiltInFacilityPresetId>(initialSourcePreset);
  const discardBannerRef = useRef<HTMLDivElement>(null);
  const [initialState] = useState(() => cloneFacilityRows(currentFacility, nextUid));
  const [siteName, setSiteName] = useState<string>(initialState.name);
  const [zones, setZones] = useState<EditableZoneRow[]>(initialState.zones);
  const [baselineSnapshot] = useState<string>(() =>
    serializeForDirtyCheck(initialState.name, initialState.zones),
  );
  const [confirmRemoved, setConfirmRemoved] = useState<boolean>(false);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<
    | { kind: 'close' }
    | { kind: 'preset'; presetId: BuiltInFacilityPresetId }
    | null
  >(null);

  const isDirty = useMemo(
    () => serializeForDirtyCheck(siteName, zones) !== baselineSnapshot,
    [siteName, zones, baselineSnapshot],
  );

  const referencedSet = useMemo(() => new Set(referencedZoneIds), [referencedZoneIds]);
  const activeSet = useMemo(() => new Set(activeZoneIds), [activeZoneIds]);

  // Same rule as the server (E2E 7 Dec, E5): deleting a zone removes its restrictions too.
  const removedRestrictions = useMemo(
    () =>
      diffRemovedIntrinsicRestrictions(
        currentFacility,
        { zones: zones.map((z) => ({ ...z, id: z.id.trim().toUpperCase() })) },
        { previousIsCustom: currentPresetId === 'CUSTOM' },
      ),
    [currentFacility, zones, currentPresetId],
  );

  const applyPresetClone = (presetId: BuiltInFacilityPresetId) => {
    setSourcePreset(presetId);
    const tpl = presets?.[presetId];
    if (tpl) {
      const cloned = cloneFacilityRows(tpl, nextUid);
      setSiteName(cloned.name);
      setZones(cloned.zones);
      setConfirmRemoved(false);
    }
    setPendingDiscardAction(null);
  };

  // The discard confirmation sits at the top of a scrolled modal: bring it into view (E17).
  React.useEffect(() => {
    if (pendingDiscardAction) {
      discardBannerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [pendingDiscardAction]);

  const handleRequestClose = () => {
    if (isSaving) return;
    if (isDirty) {
      setPendingDiscardAction({ kind: 'close' });
      return;
    }
    onClose();
  };

  useModalKeyboard(dialogRef, true, handleRequestClose);

  const handleCloneFromPreset = (presetId: BuiltInFacilityPresetId) => {
    if (isDirty) {
      setPendingDiscardAction({ kind: 'preset', presetId });
      return;
    }
    applyPresetClone(presetId);
  };

  const updateZone = (index: number, patch: Partial<EditableZoneRow>) => {
    setZones((prev) => prev.map((z, i) => (i === index ? { ...z, ...patch } : z)));
  };

  const renameZoneId = (index: number, rawNextId: string, markTouched: boolean) => {
    const nextId = rawNextId.toUpperCase();
    setZones((prev) => {
      const oldId = prev[index]?.id ?? '';
      return prev.map((z, i) => {
        if (i === index) {
          return {
            ...z,
            id: nextId,
            idTouched: markTouched ? true : z.idTouched,
            adjacentZones: z.adjacentZones.filter((id) => id !== nextId),
            zonesBelow: z.zonesBelow.filter((id) => id !== nextId),
            zonesAbove: z.zonesAbove.filter((id) => id !== nextId),
          };
        }
        return {
          ...z,
          adjacentZones: rewriteListRef(z.adjacentZones, oldId, nextId),
          zonesBelow: rewriteListRef(z.zonesBelow, oldId, nextId),
          zonesAbove: rewriteListRef(z.zonesAbove, oldId, nextId),
        };
      });
    });
  };

  const toggleRelation = (
    index: number,
    field: 'adjacentZones' | 'zonesBelow',
    targetId: string,
  ) => {
    setZones((prev) =>
      prev.map((z, i) => {
        if (i !== index) return z;
        const exists = z[field].includes(targetId);
        return {
          ...z,
          [field]: exists ? z[field].filter((id) => id !== targetId) : [...z[field], targetId],
        };
      }),
    );
  };

  const handleAddZone = () => {
    if (zones.length >= MAX_ZONES) return;
    const nextNum = zones.length + 1;
    let candidateId = `ZONE_${nextNum}`;
    const existingIds = new Set(zones.map((z) => z.id));
    let suffix = nextNum;
    while (existingIds.has(candidateId)) {
      suffix += 1;
      candidateId = `ZONE_${suffix}`;
    }
    setZones((prev) => [
      ...prev,
      {
        _uid: nextUid(),
        idTouched: false,
        id: candidateId,
        name: `New Zone ${suffix}`,
        level: 'GROUND',
        adjacentZones: [],
        zonesBelow: [],
        zonesAbove: [],
        intrinsicRestrictions: [],
      },
    ]);
  };

  const handleDeleteZone = (index: number) => {
    const targetId = zones[index]?.id;
    if (!targetId || activeSet.has(targetId)) return;
    setZones((prev) =>
      prev
        .filter((_, i) => i !== index)
        .map((z) => ({
          ...z,
          adjacentZones: z.adjacentZones.filter((id) => id !== targetId),
          zonesBelow: z.zonesBelow.filter((id) => id !== targetId),
          zonesAbove: z.zonesAbove.filter((id) => id !== targetId),
        })),
    );
  };

  const handleAddRestriction = (zoneIndex: number) => {
    setZones((prev) =>
      prev.map((zone, i) => {
        if (i !== zoneIndex) return zone;
        const used = new Set((zone.intrinsicRestrictions ?? []).map((r) => r.hazard));
        const nextHazard = ALL_HAZARDS.find((h) => !used.has(h));
        if (!nextHazard) return zone;
        const nextRule: ZoneHazardRestriction = {
          hazard: nextHazard,
          severity: 'RESTRICTED',
          reason: 'Site-specific safety restriction enforced by Project Admin.',
        };
        return {
          ...zone,
          intrinsicRestrictions: [...(zone.intrinsicRestrictions ?? []), nextRule],
        };
      }),
    );
  };

  const handleUpdateRestriction = (
    zoneIndex: number,
    ruleIndex: number,
    patch: Partial<ZoneHazardRestriction>,
  ) => {
    setZones((prev) =>
      prev.map((zone, i) => {
        if (i !== zoneIndex) return zone;
        const list = zone.intrinsicRestrictions ?? [];
        return {
          ...zone,
          intrinsicRestrictions: list.map((r, ri) => (ri === ruleIndex ? { ...r, ...patch } : r)),
        };
      }),
    );
  };

  const handleRemoveRestriction = (zoneIndex: number, ruleIndex: number) => {
    setZones((prev) =>
      prev.map((zone, i) => {
        if (i !== zoneIndex) return zone;
        const list = zone.intrinsicRestrictions ?? [];
        return {
          ...zone,
          intrinsicRestrictions: list.filter((_, ri) => ri !== ruleIndex),
        };
      }),
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedZones: ZoneNode[] = zones.map(({ _uid: _u, idTouched: _t, ...z }) => ({
      ...z,
      id: z.id.trim().toUpperCase(),
      name: z.name.trim(),
      adjacentZones: z.adjacentZones.map((id) => id.trim().toUpperCase()).filter(Boolean),
      zonesBelow: z.zonesBelow.map((id) => id.trim().toUpperCase()).filter(Boolean),
      zonesAbove: [], // Server auto-symmetrizes zonesAbove from zonesBelow
    }));
    onSave({
      facility: {
        name: siteName.trim(),
        zones: cleanedZones,
      },
      clonedFromPresetId: sourcePreset,
      confirmRemovedRestrictions: confirmRemoved,
    });
  };

  const allCurrentIds = useMemo(() => new Set(zones.map((z) => z.id).filter(Boolean)), [zones]);

  return (
    <div
      ref={dialogRef}
      className="sg-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Customize Facility Zones"
    >
      <div className="sg-modal-card">
        <div className="sg-modal-header">
          <div>
            <h2 className="sg-modal-title">Customize Facility Topology (CUSTOM)</h2>
            <p className="sg-modal-subtitle">
              Edit site zones, elevations, and adjacencies (max {MAX_ZONES} zones). The 6×6 SIMOPS
              hazard matrix and safety checklists remain fixed and deterministic.
            </p>
          </div>
          <button
            type="button"
            className="sg-btn sg-btn-secondary"
            onClick={handleRequestClose}
            disabled={isSaving}
          >
            ✕ Close
          </button>
        </div>

        <form onSubmit={handleSubmit} className="sg-modal-body">
          {pendingDiscardAction && (
            <div
              className="sg-banner sg-banner-warn"
              role="alert"
              ref={discardBannerRef}
            >
              <span>
                <strong>Unsaved topology changes:</strong>{' '}
                {pendingDiscardAction.kind === 'close'
                  ? 'Discard your unsaved zone edits and close?'
                  : 'Switching presets will discard your unsaved edits. Continue?'}
              </span>
              <div className="sg-banner-actions">
                <button
                  type="button"
                  className="sg-btn sg-btn-secondary sg-btn-xs"
                  onClick={() => setPendingDiscardAction(null)}
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  className="sg-btn sg-btn-primary sg-btn-xs"
                  onClick={() => {
                    if (pendingDiscardAction.kind === 'close') {
                      setPendingDiscardAction(null);
                      onClose();
                    } else {
                      applyPresetClone(pendingDiscardAction.presetId);
                    }
                  }}
                >
                  Discard Changes
                </button>
              </div>
            </div>
          )}

          <div className="sg-custom-toolbar">
            <div className="sg-control-group">
              <label className="sg-control-label" htmlFor="sg-custom-site-name">
                Facility Name (max 80 chars)
              </label>
              <input
                id="sg-custom-site-name"
                type="text"
                className="sg-input"
                maxLength={80}
                required
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
                placeholder="e.g., Hospital Wing Renovation"
              />
            </div>

            {presets && (
              <div className="sg-control-group">
                <label className="sg-control-label" htmlFor="sg-clone-preset-select">
                  Start from Preset
                </label>
                <div className="sg-inline-row">
                  <select
                    id="sg-clone-preset-select"
                    className="sg-select"
                    value=""
                    onChange={(e) => {
                      // Placeholder stays selected, so picking the preset just cloned still fires (E17).
                      if (e.target.value) {
                        handleCloneFromPreset(e.target.value as BuiltInFacilityPresetId);
                      }
                    }}
                  >
                    <option value="">Choose a preset…</option>
                    <option value="DATA_CENTER">Hyperscale Critical Data Center</option>
                    <option value="ENERGY_PLANT">Industrial Energy &amp; Process Plant</option>
                  </select>
                </div>
              </div>
            )}

            <div className="sg-control-group">
              <span className="sg-control-label">
                Zones ({zones.length}/{MAX_ZONES})
              </span>
              <button
                type="button"
                className="sg-btn sg-btn-secondary"
                onClick={handleAddZone}
                disabled={zones.length >= MAX_ZONES || isSaving}
              >
                + Add Zone
              </button>
            </div>
          </div>

          {error && (
            <div className="sg-banner sg-banner-error" role="alert">
              <span>{error}</span>
            </div>
          )}

          <div className="sg-custom-table-wrap">
            <table className="sg-custom-table">
              <thead>
                <tr>
                  <th>Zone ID &amp; Name</th>
                  <th>Level</th>
                  <th>Adjacent Zones</th>
                  <th>Directly Above (Zones Below)</th>
                  <th>Intrinsic Zone Restrictions</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {zones.map((zone, idx) => {
                  const idLocked = referencedSet.has(zone.id);
                  const deleteLocked = activeSet.has(zone.id);
                  const otherZones = zones.filter((o) => o._uid !== zone._uid && o.id);
                  const danglingAdjacent = zone.adjacentZones.filter(
                    (id) => !allCurrentIds.has(id) || id === zone.id,
                  );
                  const danglingBelow = zone.zonesBelow.filter(
                    (id) => !allCurrentIds.has(id) || id === zone.id,
                  );

                  return (
                    <tr key={zone._uid}>
                      <td>
                        <div className="sg-zone-id-cell">
                          <input
                            type="text"
                            className="sg-input sg-input-sm"
                            value={zone.id}
                            disabled={idLocked}
                            maxLength={32}
                            title={
                              idLocked
                                ? 'Zone ID is immutable while referenced by existing permits'
                                : 'Uppercase ID (A-Z, 0-9, _). Renaming updates links across all zones.'
                            }
                            onChange={(e) => renameZoneId(idx, e.target.value, true)}
                            placeholder="ZONE_ID"
                          />
                          <input
                            type="text"
                            className="sg-input sg-input-sm"
                            value={zone.name}
                            maxLength={60}
                            required
                            onChange={(e) => {
                              const nextName = e.target.value;
                              if (!idLocked && !zone.idTouched) {
                                const slug = slugifyZoneId(nextName);
                                if (
                                  slug &&
                                  !zones.some((o, oi) => oi !== idx && o.id === slug)
                                ) {
                                  updateZone(idx, { name: nextName });
                                  renameZoneId(idx, slug, false);
                                  return;
                                }
                              }
                              updateZone(idx, { name: nextName });
                            }}
                            placeholder="Zone display name"
                          />
                          {idLocked && (
                            <span className="sg-control-hint">
                              🔒 ID locked: existing permits use this zone. The name can still change.
                            </span>
                          )}
                        </div>
                      </td>

                      <td>
                        <select
                          className="sg-select sg-select-sm"
                          value={zone.level}
                          onChange={(e) =>
                            updateZone(idx, { level: e.target.value as ZoneNode['level'] })
                          }
                        >
                          {LEVELS.map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {lvl}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td>
                        <div className="sg-chip-list">
                          {otherZones.map((other) => {
                            const checked = zone.adjacentZones.includes(other.id);
                            return (
                              <label key={other._uid} className="sg-chip-toggle">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleRelation(idx, 'adjacentZones', other.id)}
                                />
                                <span>{other.id}</span>
                              </label>
                            );
                          })}
                          {danglingAdjacent.map((orphanId) => (
                            <button
                              key={`orphan-adj-${orphanId}`}
                              type="button"
                              className="sg-chip-toggle sg-chip-orphan"
                              title="Unknown zone reference — click to remove"
                              onClick={() => toggleRelation(idx, 'adjacentZones', orphanId)}
                            >
                              ⚠ {orphanId} ✕
                            </button>
                          ))}
                        </div>
                      </td>

                      <td>
                        <div className="sg-chip-list">
                          {otherZones.map((other) => {
                            const checked = zone.zonesBelow.includes(other.id);
                            return (
                              <label key={other._uid} className="sg-chip-toggle">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleRelation(idx, 'zonesBelow', other.id)}
                                />
                                <span>{other.id}</span>
                              </label>
                            );
                          })}
                          {danglingBelow.map((orphanId) => (
                            <button
                              key={`orphan-below-${orphanId}`}
                              type="button"
                              className="sg-chip-toggle sg-chip-orphan"
                              title="Unknown zone reference — click to remove"
                              onClick={() => toggleRelation(idx, 'zonesBelow', orphanId)}
                            >
                              ⚠ {orphanId} ✕
                            </button>
                          ))}
                        </div>
                      </td>

                      <td>
                        <div className="sg-restrictions-cell">
                          {(zone.intrinsicRestrictions ?? []).map((rule, rIdx) => (
                            <div key={`${zone._uid}-r-${rIdx}`} className="sg-restriction-row">
                              <select
                                className="sg-select sg-select-xs"
                                value={rule.hazard}
                                onChange={(e) =>
                                  handleUpdateRestriction(idx, rIdx, {
                                    hazard: e.target.value as HazardClass,
                                  })
                                }
                              >
                                {ALL_HAZARDS.map((h) => (
                                  <option key={h} value={h}>
                                    {h}
                                  </option>
                                ))}
                              </select>
                              <select
                                className="sg-select sg-select-xs"
                                value={rule.severity}
                                onChange={(e) =>
                                  handleUpdateRestriction(idx, rIdx, {
                                    severity: e.target.value as 'RESTRICTED' | 'PROHIBITED',
                                  })
                                }
                              >
                                <option value="RESTRICTED">RESTRICTED</option>
                                <option value="PROHIBITED">PROHIBITED</option>
                              </select>
                              <input
                                type="text"
                                className="sg-input sg-input-xs"
                                maxLength={300}
                                value={rule.reason}
                                onChange={(e) =>
                                  handleUpdateRestriction(idx, rIdx, { reason: e.target.value })
                                }
                                placeholder="Safety reason (max 300 chars)"
                              />
                              <button
                                type="button"
                                className="sg-btn sg-btn-subtle sg-btn-xs"
                                onClick={() => handleRemoveRestriction(idx, rIdx)}
                                title="Remove intrinsic restriction"
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            className="sg-btn sg-btn-subtle sg-btn-xs"
                            onClick={() => handleAddRestriction(idx)}
                            disabled={(zone.intrinsicRestrictions ?? []).length >= ALL_HAZARDS.length}
                          >
                            + Add Restriction
                          </button>
                        </div>
                      </td>

                      <td>
                        <button
                          type="button"
                          className="sg-btn sg-btn-subtle sg-btn-xs"
                          disabled={deleteLocked || zones.length <= 1}
                          title={
                            deleteLocked
                              ? 'Cannot delete zone while ISSUED or PENDING permits reference it'
                              : 'Delete zone'
                          }
                          onClick={() => handleDeleteZone(idx)}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {removedRestrictions.length > 0 && (
            <div className="sg-banner sg-banner-warn" role="alert">
              <label className="sg-toggle-label">
                <input
                  type="checkbox"
                  checked={confirmRemoved}
                  onChange={(e) => setConfirmRemoved(e.target.checked)}
                />
                <span>
                  <strong>
                    This removes or weakens {removedRestrictions.length} safety restriction(s){' '}
                    {currentPresetId === 'CUSTOM'
                      ? 'configured for this facility'
                      : 'inherited from the preset'}
                  </strong>{' '}
                  ({removedRestrictions
                    .map((r) => `${r.zoneId}:${r.hazard}${r.zoneDeleted ? ' (zone deleted)' : ''}`)
                    .join(', ')}
                  ). Confirm
                  removal (recorded in Configuration Audit Log).
                </span>
              </label>
            </div>
          )}

          <div className="sg-modal-footer">
            <span className="sg-modal-hint">
              Adjacencies and vertical links are auto-symmetrized. Active ISSUED permits affected by
              new conflicts are automatically revoked to PENDING (REVOKED).
            </span>
            <div className="sg-modal-actions">
              <button
                type="button"
                className="sg-btn sg-btn-secondary"
                onClick={handleRequestClose}
                disabled={isSaving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="sg-btn sg-btn-primary"
                disabled={isSaving || (removedRestrictions.length > 0 && !confirmRemoved)}
              >
                {isSaving ? 'Saving Topology…' : 'Save Custom Topology'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
