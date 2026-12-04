import React, { useMemo, useState } from 'react';
import type {
  FacilityConfig,
  PermitEvaluationResult,
  PermitRecord,
  ZoneNode,
} from '../types';
import {
  computeTimelineOriginMs,
  formatUtcDateLabel,
  formatUtcTime,
  getPermitCountsAsLive,
  getPermitVisualVariant,
  HAZARD_SHORT_LABELS,
  packZoneLanes,
  placePermitOnTimeline,
  SLOT_DURATION_MS,
  TIMELINE_SLOTS,
} from '../utils';

type MatrixFilterId =
  | 'ALL'
  | 'BLOCKED'
  | 'RESTRICTED'
  | 'HOT_WORK'
  | 'ELECTRICAL_LOTO'
  | 'FLAMMABLE_LINE'
  | 'VERTICAL';

interface FilterOption {
  id: MatrixFilterId;
  label: string;
}

const MATRIX_FILTERS: FilterOption[] = [
  { id: 'ALL', label: 'All Permits' },
  { id: 'BLOCKED', label: 'Blocked' },
  { id: 'RESTRICTED', label: 'Restricted' },
  { id: 'HOT_WORK', label: 'Hot Work' },
  { id: 'ELECTRICAL_LOTO', label: 'LOTO' },
  { id: 'FLAMMABLE_LINE', label: 'Flammable' },
  { id: 'VERTICAL', label: 'Vertical Drop' },
];

function matchesMatrixFilter(
  permit: PermitRecord,
  evaluation: PermitEvaluationResult | undefined,
  filter: MatrixFilterId,
): boolean {
  switch (filter) {
    case 'ALL':
      return true;
    case 'BLOCKED':
      return evaluation?.simopsStatus === 'PROHIBITED';
    case 'RESTRICTED':
      return evaluation?.simopsStatus === 'RESTRICTED';
    case 'HOT_WORK':
      return permit.hazards.includes('HOT_WORK');
    case 'ELECTRICAL_LOTO':
      return permit.hazards.includes('ELECTRICAL_LOTO');
    case 'FLAMMABLE_LINE':
      return permit.hazards.includes('FLAMMABLE_LINE');
    case 'VERTICAL':
      return Boolean(
        evaluation?.conflicts.some(
          (c) => c.relation === 'VERTICAL_ABOVE' || c.relation === 'VERTICAL_BELOW',
        ),
      );
  }
}

interface SimopsMatrixProps {
  facility: FacilityConfig;
  permits: PermitRecord[];
  evaluations: Record<string, PermitEvaluationResult>;
  redZones: string[];
  selectedIssueKey: string | null;
  selectedZoneId?: string | null;
  onClearZoneFilter?: () => void;
  timelineOffsetHours: number;
  onShiftTimeline: (deltaHours: number) => void;
  onResetTimeline: () => void;
  onSelectPermit: (issueKey: string) => void;
}

const ZONE_LEVEL_RANK: Record<ZoneNode['level'], number> = {
  ROOF: 0,
  ELEVATED: 1,
  GROUND: 2,
  ISOLATED: 3,
};

function formatSpatialLinks(zone: ZoneNode): string[] {
  const parts: string[] = [];
  if (zone.zonesBelow.length > 0) {
    parts.push(`Over: ${zone.zonesBelow.join(', ')}`);
  }
  if (zone.zonesAbove.length > 0) {
    parts.push(`Under: ${zone.zonesAbove.join(', ')}`);
  }
  if (zone.adjacentZones.length > 0) {
    parts.push(`Adjacent: ${zone.adjacentZones.join(', ')}`);
  }
  return parts;
}

export const SimopsMatrix: React.FC<SimopsMatrixProps> = ({
  facility,
  permits,
  evaluations,
  redZones,
  selectedIssueKey,
  selectedZoneId = null,
  onClearZoneFilter,
  timelineOffsetHours,
  onShiftTimeline,
  onResetTimeline,
  onSelectPermit,
}) => {
  const [activeFilter, setActiveFilter] = useState<MatrixFilterId>('ALL');
  const redZoneSet = useMemo(() => new Set(redZones), [redZones]);

  const originMs = useMemo(
    () => computeTimelineOriginMs(permits, timelineOffsetHours),
    [permits, timelineOffsetHours],
  );

  const slotHeaders = useMemo(() => {
    const slots: Array<{ index: number; label: string; isHour: boolean }> = [];
    for (let i = 0; i < TIMELINE_SLOTS; i++) {
      const ms = originMs + i * SLOT_DURATION_MS;
      const d = new Date(ms);
      slots.push({
        index: i,
        label: formatUtcTime(d.toISOString()),
        isHour: d.getUTCMinutes() === 0,
      });
    }
    return slots;
  }, [originMs]);

  const activePermits = useMemo(
    // Overdue ISSUED permits stay visible (they carry an EXPIRED (OVERDUE) badge so a crew that
    // overran its window is obvious); dead drafts and cancelled/expired permits are dropped.
    () => permits.filter((p) => p.status === 'ISSUED' || getPermitCountsAsLive(p)),
    [permits],
  );

  const filterCounts = useMemo(() => {
    const counts: Record<MatrixFilterId, number> = {
      ALL: activePermits.length,
      BLOCKED: 0,
      RESTRICTED: 0,
      HOT_WORK: 0,
      ELECTRICAL_LOTO: 0,
      FLAMMABLE_LINE: 0,
      VERTICAL: 0,
    };
    for (const permit of activePermits) {
      // An overdue permit no longer blocks anyone, so it must not inflate the BLOCKED/RESTRICTED
      // chips while the KPI strip (live permits only) shows 0.
      const ev = getPermitCountsAsLive(permit) ? evaluations[permit.issueKey] : undefined;
      for (const option of MATRIX_FILTERS) {
        if (option.id !== 'ALL' && matchesMatrixFilter(permit, ev, option.id)) {
          counts[option.id] += 1;
        }
      }
    }
    return counts;
  }, [activePermits, evaluations]);

  const filteredPermits = useMemo(
    () =>
      activeFilter === 'ALL'
        ? activePermits
        : activePermits.filter((p) =>
            // Same rule as the chip counts: overdue permits do not match risk filters.
            matchesMatrixFilter(
              p,
              getPermitCountsAsLive(p) ? evaluations[p.issueKey] : undefined,
              activeFilter,
            ),
          ),
    [activePermits, evaluations, activeFilter],
  );

  const bufferMinutes = facility.defaultBufferMinutes;

  const orderedZones = useMemo(() => {
    const sorted = facility.zones
      .map((zone, index) => ({ zone, index }))
      .sort(
        (a, b) =>
          (ZONE_LEVEL_RANK[a.zone.level] ?? 99) - (ZONE_LEVEL_RANK[b.zone.level] ?? 99) ||
          a.index - b.index,
      )
      .map((item) => item.zone);
    if (!selectedZoneId) return sorted;
    return sorted.filter((z) => z.id === selectedZoneId);
  }, [facility.zones, selectedZoneId]);

  const focusedZoneName = useMemo(
    () => (selectedZoneId ? facility.zones.find((z) => z.id === selectedZoneId)?.name ?? selectedZoneId : null),
    [facility.zones, selectedZoneId],
  );

  const zoneRows = useMemo(() => {
    return orderedZones.map((zone) => {
      const zonePermits = filteredPermits.filter((p) => p.zoneId === zone.id);
      const placements = zonePermits
        .map((permit) =>
          placePermitOnTimeline(permit, evaluations[permit.issueKey], originMs, bufferMinutes),
        )
        .filter((p): p is NonNullable<typeof p> => p !== null);
      const lanes = packZoneLanes(placements);
      const offWindowCount = zonePermits.length - placements.length;
      const validStarts = zonePermits
        .map((p) => Date.parse(p.startTime))
        .filter((ms) => !Number.isNaN(ms));
      const validEnds = zonePermits
        .map((p) => Date.parse(p.endTime))
        .filter((ms) => !Number.isNaN(ms));
      const earliestStartMs = validStarts.length > 0 ? Math.min(...validStarts) : null;
      const latestEndMs = validEnds.length > 0 ? Math.max(...validEnds) : null;
      const scheduleLabel =
        earliestStartMs !== null && latestEndMs !== null
          ? `${formatUtcTime(new Date(earliestStartMs).toISOString())}–${formatUtcTime(
              new Date(latestEndMs).toISOString(),
            )} UTC`
          : null;
      const jumpDeltaHours =
        offWindowCount > 0 && earliestStartMs !== null
          ? Math.floor((earliestStartMs - originMs) / (60 * 60 * 1000))
          : null;
      return {
        zone,
        lanes,
        totalCount: zonePermits.length,
        offWindowCount,
        scheduleLabel,
        jumpDeltaHours,
      };
    });
  }, [orderedZones, filteredPermits, evaluations, originMs, bufferMinutes]);

  const totalOffWindow = zoneRows.reduce((acc, r) => acc + r.offWindowCount, 0);

  return (
    <section className="sg-panel sg-matrix-panel" aria-label="Zone by Time SIMOPS Matrix">
      <div className="sg-panel-header">
        <div>
          <h2 className="sg-panel-title">Zone × Time SIMOPS Matrix</h2>
          <p className="sg-panel-subtitle">
            Shift Window: <strong>{formatUtcDateLabel(originMs)}</strong> · 30-min UTC slots ·
            Safety Buffer: <strong>{bufferMinutes} min</strong> · Click any permit bar to inspect
            conflicts
          </p>
        </div>

        <div className="sg-matrix-toolbar">
          <div className="sg-legend" aria-label="Permit Status Legend">
            <span className="sg-legend-item">
              <span className="sg-legend-dot sg-dot-prohibited" />
              Prohibited
            </span>
            <span className="sg-legend-item">
              <span className="sg-legend-dot sg-dot-restricted" />
              Restricted
            </span>
            <span className="sg-legend-item">
              <span className="sg-legend-dot sg-dot-issued" />
              Issued (Clear)
            </span>
            <span className="sg-legend-item">
              <span className="sg-legend-dot sg-dot-pending" />
              Pending (Clear)
            </span>
            {bufferMinutes > 0 && (
              <span className="sg-legend-item">
                <span className="sg-legend-dot sg-dot-buffer" />
                Buffer (+{bufferMinutes}m)
              </span>
            )}
          </div>

          <div className="sg-time-nav" role="group" aria-label="Timeline Shift Navigation">
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-secondary"
              onClick={() => onShiftTimeline(-2)}
            >
              ◀ -2h
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-secondary"
              onClick={onResetTimeline}
              disabled={timelineOffsetHours === 0}
            >
              Shift Start
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-secondary"
              onClick={() => onShiftTimeline(2)}
            >
              +2h ▶
            </button>
          </div>
        </div>
      </div>

      <div className="sg-filter-bar" role="group" aria-label="Filter Matrix Permits">
        <div className="sg-filter-chips">
          {MATRIX_FILTERS.map((option) => {
            const count = filterCounts[option.id];
            const isActive = activeFilter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                className={`sg-filter-chip ${isActive ? 'sg-filter-chip-active' : ''}`}
                aria-pressed={isActive}
                onClick={() => setActiveFilter(option.id)}
              >
                <span>{option.label}</span>
                <span className="sg-filter-count">{count}</span>
              </button>
            );
          })}
        </div>

        {(activeFilter !== 'ALL' || focusedZoneName) && (
          <div className="sg-filter-meta">
            {focusedZoneName && (
              <>
                <span>
                  Zone: <strong>{focusedZoneName}</strong>
                </span>
                {onClearZoneFilter && (
                  <button
                    type="button"
                    className="sg-link-subtle"
                    onClick={onClearZoneFilter}
                  >
                    Show All Zones
                  </button>
                )}
              </>
            )}
            {activeFilter !== 'ALL' && (
              <>
                <span>
                  Showing <strong>{filteredPermits.length}</strong> of {activePermits.length} active
                </span>
                <button
                  type="button"
                  className="sg-link-subtle"
                  onClick={() => setActiveFilter('ALL')}
                >
                  Reset
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {totalOffWindow > 0 && (
        <div className="sg-matrix-hint">
          {totalOffWindow} active {totalOffWindow === 1 ? 'permit falls' : 'permits fall'} outside
          the current 8-hour view. Use <strong>-2h / +2h</strong> to pan the shift timeline.
        </div>
      )}

      <div className="sg-matrix-scroll">
        <div className="sg-matrix-table">
          {/* Header row */}
          <div className="sg-matrix-head-row">
            <div className="sg-zone-col sg-matrix-head-zone">Facility Zone &amp; Topology</div>
            <div className="sg-timeline-grid sg-timeline-head">
              {slotHeaders.map((slot) => (
                <div
                  key={slot.index}
                  className={`sg-time-cell ${slot.isHour ? 'sg-time-cell-hour' : ''}`}
                >
                  {slot.isHour ? slot.label : ''}
                </div>
              ))}
            </div>
          </div>

          {/* Zone rows */}
          {zoneRows.map(({ zone, lanes, totalCount, offWindowCount, scheduleLabel, jumpDeltaHours }) => {
            const isRedZone = redZoneSet.has(zone.id);
            const links = formatSpatialLinks(zone);
            return (
              <div
                key={zone.id}
                className={`sg-matrix-row ${isRedZone ? 'sg-matrix-row-red' : ''}`}
              >
                <div className="sg-zone-col sg-zone-cell">
                  <div className="sg-zone-title-row">
                    <span className="sg-zone-name">{zone.name}</span>
                    <span className={`sg-level-badge sg-level-${zone.level.toLowerCase()}`}>
                      {zone.level}
                    </span>
                  </div>
                  <div className="sg-zone-id-row">
                    <span className="sg-zone-id">{zone.id}</span>
                    {isRedZone && <span className="sg-redzone-pill">RED ZONE</span>}
                  </div>
                  {totalCount > 0 && scheduleLabel && (
                    <div className="sg-zone-schedule-row">
                      <span className="sg-zone-schedule-chip">
                        {totalCount} {totalCount === 1 ? 'permit' : 'permits'} · {scheduleLabel}
                      </span>
                      {offWindowCount > 0 && jumpDeltaHours !== null && jumpDeltaHours !== 0 && (
                        <button
                          type="button"
                          className="sg-zone-jump-btn"
                          onClick={() => onShiftTimeline(jumpDeltaHours)}
                        >
                          {jumpDeltaHours > 0 ? 'Jump →' : '← Jump'}
                        </button>
                      )}
                    </div>
                  )}
                  {links.length > 0 && (
                    <div className="sg-zone-links">
                      {links.map((l) => (
                        <span key={l} className="sg-zone-link-chip">
                          {l}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="sg-timeline-body">
                  {/* Background 16-slot grid lines */}
                  <div className="sg-timeline-grid sg-timeline-bg" aria-hidden="true">
                    {slotHeaders.map((slot) => (
                      <div
                        key={slot.index}
                        className={`sg-bg-slot ${slot.isHour ? 'sg-bg-slot-hour' : ''}`}
                      />
                    ))}
                  </div>

                  {/* Permit lanes */}
                  <div className="sg-timeline-lanes">
                    {lanes.length === 0 ? (
                      <div className="sg-empty-lane">
                        {activeFilter === 'ALL'
                          ? 'No active permits in window'
                          : 'No matching permits in window'}
                      </div>
                    ) : (
                      lanes.map((lane, laneIdx) => (
                        <div key={laneIdx} className="sg-timeline-grid sg-lane-row">
                          {lane.map((item) => {
                            const { variant, badge } = getPermitVisualVariant(
                              item.permit,
                              item.evaluation,
                            );
                            const isSelected = selectedIssueKey === item.permit.issueKey;
                            const colStartClass = `sg-col-start-${item.startSlot}`;
                            const colSpanClass = `sg-col-span-${item.spanSlots}`;

                            return (
                              <React.Fragment key={item.permit.issueKey}>
                                <button
                                  type="button"
                                  onClick={() => onSelectPermit(item.permit.issueKey)}
                                  className={[
                                    'sg-permit-bar',
                                    `sg-bar-${variant}`,
                                    colStartClass,
                                    colSpanClass,
                                    isSelected ? 'sg-bar-selected' : '',
                                    item.clippedLeft ? 'sg-bar-clip-left' : '',
                                    item.clippedRight ? 'sg-bar-clip-right' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                  title={`${item.permit.issueKey}: ${item.permit.title} (${formatUtcTime(
                                    item.permit.startTime,
                                  )}–${formatUtcTime(item.permit.endTime)} UTC)`}
                                >
                                  <div className="sg-bar-top">
                                    <span className="sg-bar-key">{item.permit.issueKey}</span>
                                    <span className="sg-bar-badge">{badge}</span>
                                  </div>
                                  <div className="sg-bar-title">{item.permit.title}</div>
                                  <div className="sg-bar-meta">
                                    <span className="sg-bar-time">
                                      {formatUtcTime(item.permit.startTime)}–
                                      {formatUtcTime(item.permit.endTime)}
                                    </span>
                                    <span className="sg-bar-hazards">
                                      {item.permit.hazards
                                        .map((h) => HAZARD_SHORT_LABELS[h] ?? h)
                                        .join(' · ')}
                                    </span>
                                  </div>
                                </button>
                                {item.bufferTailSlots > 0 && (
                                  <div
                                    className={[
                                      'sg-buffer-tail',
                                      `sg-buffer-${variant}`,
                                      `sg-col-start-${item.bufferStartSlot}`,
                                      `sg-col-span-${item.bufferTailSlots}`,
                                    ].join(' ')}
                                    title={`Mandatory +${bufferMinutes} min post-work safety buffer (${item.permit.issueKey})`}
                                    aria-hidden="true"
                                  >
                                    <span className="sg-buffer-label">+{bufferMinutes}m</span>
                                  </div>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
