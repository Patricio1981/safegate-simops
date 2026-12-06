import React, { useMemo } from 'react';
import type {
  FacilityConfig,
  PermitEvaluationResult,
  PermitRecord,
  SiteSafetyBriefing,
  ZoneNode,
} from '../types';
import { getPermitCountsAsLive } from '../utils';
import {
  computeTopologyLayout,
  MAP_SVG_WIDTH as SVG_WIDTH,
  maxNameCharsForWidth,
  pairKeyOf,
  truncateText,
  type NodeGeometry,
} from '../topologyLayout';

const LEFT_RAIL_W = 86;

interface FacilityTopologyMapProps {
  facility: FacilityConfig;
  permits: PermitRecord[];
  evaluations: Record<string, PermitEvaluationResult>;
  briefing: SiteSafetyBriefing;
  selectedZoneId: string | null;
  onSelectZone: (zoneId: string | null) => void;
}

const LEVEL_LABELS: Record<ZoneNode['level'], string> = {
  ROOF: 'ROOF',
  ELEVATED: 'ELEVATED',
  GROUND: 'GROUND',
  ISOLATED: 'ISOLATED',
};

type ZoneTone = 'prohibited' | 'restricted' | 'clear' | 'idle';
type EdgeSeverity = 'prohibited' | 'restricted' | 'clear';

interface NodeLayout extends NodeGeometry {
  tone: ZoneTone;
  permitCount: number;
  isRedZone: boolean;
}

interface ConnectorEdge {
  key: string;
  kind: 'vertical' | 'adjacent';
  severity: EdgeSeverity;
  d: string;
}

export const FacilityTopologyMap: React.FC<FacilityTopologyMapProps> = ({
  facility,
  permits,
  evaluations,
  briefing,
  selectedZoneId,
  onSelectZone,
}) => {
  const redZoneSet = useMemo(() => new Set(briefing.redZones), [briefing.redZones]);

  const activePermits = useMemo(
    () => permits.filter((p) => getPermitCountsAsLive(p)),
    [permits],
  );

  const permitZoneByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of activePermits) {
      map.set(p.issueKey, p.zoneId);
    }
    return map;
  }, [activePermits]);

  const { tiers, nodes, edges, svgHeight } = useMemo(() => {
    // Geometry is pure and unit-tested (topologyLayout.ts); this memo only adds live status.
    const layout = computeTopologyLayout(facility.zones);

    const layoutNodes: NodeLayout[] = layout.nodes.map((geo) => {
      const zonePermits = activePermits.filter((p) => p.zoneId === geo.zone.id);
      const isRedZone = redZoneSet.has(geo.zone.id);
      let tone: ZoneTone = 'idle';
      if (isRedZone) {
        tone = 'prohibited';
      } else if (zonePermits.length > 0) {
        const hasProhibited = zonePermits.some(
          (p) => evaluations[p.issueKey]?.simopsStatus === 'PROHIBITED',
        );
        const hasRestricted = zonePermits.some(
          (p) => evaluations[p.issueKey]?.simopsStatus === 'RESTRICTED',
        );
        tone = hasProhibited ? 'prohibited' : hasRestricted ? 'restricted' : 'clear';
      }
      return { ...geo, tone, permitCount: zonePermits.length, isRedZone };
    });

    // Index active conflict severity between pairs of zones
    const pairSeverity = new Map<string, 'prohibited' | 'restricted'>();
    for (const conflict of briefing.activeConflicts) {
      const zA = permitZoneByKey.get(conflict.permitA);
      const zB = permitZoneByKey.get(conflict.permitB);
      if (!zA || !zB || zA === zB) continue;
      const key = pairKeyOf(zA, zB);
      const next: 'prohibited' | 'restricted' =
        conflict.severity === 'PROHIBITED' ? 'prohibited' : 'restricted';
      if (pairSeverity.get(key) !== 'prohibited') {
        pairSeverity.set(key, next);
      }
    }

    const layoutEdges: ConnectorEdge[] = [
      ...layout.verticalPaths.map((p) => ({
        key: `v-${p.fromId}-${p.toId}`,
        kind: 'vertical' as const,
        severity: (pairSeverity.get(p.pairKey) ?? 'clear') as EdgeSeverity,
        d: p.d,
      })),
      ...layout.adjacentPaths.map((p) => ({
        key: `a-${p.pairKey}`,
        kind: 'adjacent' as const,
        severity: (pairSeverity.get(p.pairKey) ?? 'clear') as EdgeSeverity,
        d: p.d,
      })),
    ];

    return {
      tiers: layout.tiers,
      nodes: layoutNodes,
      edges: layoutEdges,
      svgHeight: layout.svgHeight,
    };
  }, [facility.zones, activePermits, evaluations, briefing.activeConflicts, permitZoneByKey, redZoneSet]);

  const verticalConflicts = briefing.activeConflicts.filter(
    (c) => c.relation === 'VERTICAL_ABOVE' || c.relation === 'VERTICAL_BELOW',
  ).length;
  const adjacentConflicts = briefing.activeConflicts.filter(
    (c) => c.relation === 'ADJACENT_ZONE',
  ).length;

  return (
    <section className="sg-panel sg-topology-panel" aria-label="3D Spatial Elevation Topology">
      <div className="sg-panel-header">
        <div>
          <h2 className="sg-panel-title">3D Spatial Elevation &amp; Adjacency Map</h2>
          <p className="sg-panel-subtitle">
            Live physical zone hierarchy for <strong>{facility.name}</strong> · Click any zone to
            focus the SIMOPS matrix below
          </p>
        </div>

        <div className="sg-topology-legend" aria-label="Spatial Link Legend">
          <span className="sg-topo-legend-item">
            <span className="sg-topo-swatch sg-topo-swatch-vertical" />
            Vertical Drop ({verticalConflicts} active)
          </span>
          <span className="sg-topo-legend-item">
            <span className="sg-topo-swatch sg-topo-swatch-adjacent" />
            Adjacent Zone ({adjacentConflicts} active)
          </span>
          {selectedZoneId && (
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-secondary"
              onClick={() => onSelectZone(null)}
            >
              Show All Zones
            </button>
          )}
        </div>
      </div>

      <div className="sg-topology-canvas-wrap">
        <svg
          className="sg-topology-svg"
          viewBox={`0 0 ${SVG_WIDTH} ${svgHeight}`}
          role="img"
          aria-label={`Spatial elevation map for ${facility.name} with ${nodes.length} zones`}
        >
          <defs>
            <marker
              id="sg-arrow-clear"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" className="sg-marker-clear" />
            </marker>
            <marker
              id="sg-arrow-restricted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" className="sg-marker-restricted" />
            </marker>
            <marker
              id="sg-arrow-prohibited"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" className="sg-marker-prohibited" />
            </marker>
          </defs>

          {/* Elevation tier bands */}
          {tiers.map((tier) => (
            <g key={tier.level}>
              <rect
                x={8}
                y={tier.y}
                width={SVG_WIDTH - 16}
                height={tier.height}
                rx={10}
                className={`sg-topo-tier sg-topo-tier-${tier.level.toLowerCase()}`}
              />
              <text
                x={LEFT_RAIL_W / 2 + 4}
                y={tier.y + tier.height / 2 + 4}
                textAnchor="middle"
                className="sg-topo-tier-label"
              >
                {LEVEL_LABELS[tier.level]}
              </text>
            </g>
          ))}

          {/* Spatial connectors (drawn behind nodes) */}
          {edges.map((edge) =>
            edge.kind === 'vertical' ? (
              <path
                key={edge.key}
                d={edge.d}
                fill="none"
                className={`sg-topo-edge-vertical sg-topo-edge-${edge.severity}`}
                markerEnd={`url(#sg-arrow-${edge.severity})`}
              />
            ) : (
              // Adjacency: straight on the same row, curved between rows of a wrapped level.
              <path
                key={edge.key}
                d={edge.d}
                fill="none"
                className={`sg-topo-edge-adjacent sg-topo-edge-${edge.severity}`}
              />
            ),
          )}

          {/* Zone nodes */}
          {nodes.map((node) => {
            const isSelected = selectedZoneId === node.zone.id;
            const isDimmed = selectedZoneId !== null && !isSelected;
            const statusText =
              node.tone === 'prohibited'
                ? 'PROHIBITED'
                : node.tone === 'restricted'
                  ? 'RESTRICTED'
                  : node.tone === 'clear'
                    ? 'CLEAR'
                    : 'IDLE';
            const permitLabel =
              node.permitCount === 0
                ? '0 permits'
                : `${node.permitCount} ${node.permitCount === 1 ? 'permit' : 'permits'}`;

            return (
              <g
                key={node.zone.id}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={`${node.zone.name} (${node.zone.level}), ${permitLabel}, status ${statusText}`}
                className={[
                  'sg-topo-node',
                  `sg-topo-node-${node.tone}`,
                  isSelected ? 'sg-topo-node-selected' : '',
                  isDimmed ? 'sg-topo-node-dimmed' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onSelectZone(isSelected ? null : node.zone.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectZone(isSelected ? null : node.zone.id);
                  }
                }}
              >
                <title>{`${node.zone.name} (${node.zone.id})`}</title>
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.w}
                  height={node.h}
                  rx={8}
                  className="sg-topo-node-box"
                />
                <rect
                  x={node.x}
                  y={node.y}
                  width={5}
                  height={node.h}
                  rx={2}
                  className="sg-topo-node-accent"
                />
                <text x={node.x + 14} y={node.y + 22} className="sg-topo-node-name">
                  {truncateText(node.zone.name, maxNameCharsForWidth(node.w))}
                </text>
                <text x={node.x + 14} y={node.y + 39} className="sg-topo-node-id">
                  {node.zone.id}
                </text>
                <text x={node.x + 14} y={node.y + 56} className="sg-topo-node-meta">
                  {permitLabel}
                </text>
                <text
                  x={node.x + node.w - 10}
                  y={node.y + 56}
                  textAnchor="end"
                  className={`sg-topo-node-status sg-topo-status-${node.tone}`}
                >
                  {node.isRedZone && node.tone === 'prohibited' ? '● RED ZONE' : statusText}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
};
