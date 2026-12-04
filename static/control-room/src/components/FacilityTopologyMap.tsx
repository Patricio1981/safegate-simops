import React, { useMemo } from 'react';
import type {
  FacilityConfig,
  PermitEvaluationResult,
  PermitRecord,
  SiteSafetyBriefing,
  ZoneNode,
} from '../types';
import { getPermitCountsAsLive } from '../utils';

interface FacilityTopologyMapProps {
  facility: FacilityConfig;
  permits: PermitRecord[];
  evaluations: Record<string, PermitEvaluationResult>;
  briefing: SiteSafetyBriefing;
  selectedZoneId: string | null;
  onSelectZone: (zoneId: string | null) => void;
}

const LEVEL_ORDER: ZoneNode['level'][] = ['ROOF', 'ELEVATED', 'GROUND', 'ISOLATED'];

const LEVEL_LABELS: Record<ZoneNode['level'], string> = {
  ROOF: 'ROOF',
  ELEVATED: 'ELEVATED',
  GROUND: 'GROUND',
  ISOLATED: 'ISOLATED',
};

type ZoneTone = 'prohibited' | 'restricted' | 'clear' | 'idle';

interface NodeLayout {
  zone: ZoneNode;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  tone: ZoneTone;
  permitCount: number;
  isRedZone: boolean;
}

interface ConnectorEdge {
  key: string;
  kind: 'vertical' | 'adjacent';
  severity: 'prohibited' | 'restricted' | 'clear';
  from: NodeLayout;
  to: NodeLayout;
}

const SVG_WIDTH = 880;
const LEFT_RAIL_W = 86;
const PAD_RIGHT = 18;
const TIER_HEIGHT = 96;
const TIER_GAP = 22;
const TOP_PAD = 14;
const BOTTOM_PAD = 14;
const NODE_H = 68;
const NODE_GAP_X = 20;

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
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
    const activeLevels = LEVEL_ORDER.filter((lvl) =>
      facility.zones.some((z) => z.level === lvl),
    );

    const tierMeta = activeLevels.map((level, tierIdx) => ({
      level,
      y: TOP_PAD + tierIdx * (TIER_HEIGHT + TIER_GAP),
      zones: facility.zones.filter((z) => z.level === level),
    }));

    const contentWidth = SVG_WIDTH - LEFT_RAIL_W - PAD_RIGHT - 16;
    const nodeMap = new Map<string, NodeLayout>();
    const layoutNodes: NodeLayout[] = [];

    for (const tier of tierMeta) {
      const count = tier.zones.length;
      const maxCardW = 246;
      const computedW = Math.min(
        maxCardW,
        Math.floor((contentWidth - Math.max(0, count - 1) * NODE_GAP_X) / Math.max(1, count)),
      );
      const totalRowW = count * computedW + Math.max(0, count - 1) * NODE_GAP_X;
      const startX = LEFT_RAIL_W + 8 + Math.floor((contentWidth - totalRowW) / 2);
      const nodeY = tier.y + Math.floor((TIER_HEIGHT - NODE_H) / 2);

      tier.zones.forEach((zone, idx) => {
        const zonePermits = activePermits.filter((p) => p.zoneId === zone.id);
        const isRedZone = redZoneSet.has(zone.id);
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

        const x = startX + idx * (computedW + NODE_GAP_X);
        const layout: NodeLayout = {
          zone,
          x,
          y: nodeY,
          w: computedW,
          h: NODE_H,
          cx: x + computedW / 2,
          cy: nodeY + NODE_H / 2,
          tone,
          permitCount: zonePermits.length,
          isRedZone,
        };
        nodeMap.set(zone.id, layout);
        layoutNodes.push(layout);
      });
    }

    // Index active conflict severity between pairs of zones
    const pairSeverity = new Map<string, 'prohibited' | 'restricted'>();
    for (const conflict of briefing.activeConflicts) {
      const zA = permitZoneByKey.get(conflict.permitA);
      const zB = permitZoneByKey.get(conflict.permitB);
      if (!zA || !zB || zA === zB) continue;
      const key = [zA, zB].sort().join('::');
      const next: 'prohibited' | 'restricted' =
        conflict.severity === 'PROHIBITED' ? 'prohibited' : 'restricted';
      if (pairSeverity.get(key) !== 'prohibited') {
        pairSeverity.set(key, next);
      }
    }

    const layoutEdges: ConnectorEdge[] = [];
    const seenAdjacent = new Set<string>();

    for (const node of layoutNodes) {
      for (const belowId of node.zone.zonesBelow) {
        const target = nodeMap.get(belowId);
        if (!target) continue;
        const pairKey = [node.zone.id, target.zone.id].sort().join('::');
        layoutEdges.push({
          key: `v-${node.zone.id}-${target.zone.id}`,
          kind: 'vertical',
          severity: pairSeverity.get(pairKey) ?? 'clear',
          from: node,
          to: target,
        });
      }

      for (const adjId of node.zone.adjacentZones) {
        const pairKey = [node.zone.id, adjId].sort().join('::');
        if (seenAdjacent.has(pairKey)) continue;
        seenAdjacent.add(pairKey);
        const target = nodeMap.get(adjId);
        if (!target) continue;
        layoutEdges.push({
          key: `a-${pairKey}`,
          kind: 'adjacent',
          severity: pairSeverity.get(pairKey) ?? 'clear',
          from: node,
          to: target,
        });
      }
    }

    const height =
      TOP_PAD +
      activeLevels.length * TIER_HEIGHT +
      Math.max(0, activeLevels.length - 1) * TIER_GAP +
      BOTTOM_PAD;

    return { tiers: tierMeta, nodes: layoutNodes, edges: layoutEdges, svgHeight: height };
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
                height={TIER_HEIGHT}
                rx={10}
                className={`sg-topo-tier sg-topo-tier-${tier.level.toLowerCase()}`}
              />
              <text
                x={LEFT_RAIL_W / 2 + 4}
                y={tier.y + TIER_HEIGHT / 2 + 4}
                textAnchor="middle"
                className="sg-topo-tier-label"
              >
                {LEVEL_LABELS[tier.level]}
              </text>
            </g>
          ))}

          {/* Spatial connectors (drawn behind nodes) */}
          {edges.map((edge) => {
            if (edge.kind === 'vertical') {
              const x1 = edge.from.cx;
              const y1 = edge.from.y + edge.from.h;
              const x2 = edge.to.cx;
              const y2 = edge.to.y - 3;
              const midY = (y1 + y2) / 2;
              const pathD = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
              return (
                <path
                  key={edge.key}
                  d={pathD}
                  fill="none"
                  className={`sg-topo-edge-vertical sg-topo-edge-${edge.severity}`}
                  markerEnd={`url(#sg-arrow-${edge.severity})`}
                />
              );
            }

            // Horizontal adjacency connector
            const leftNode = edge.from.cx <= edge.to.cx ? edge.from : edge.to;
            const rightNode = edge.from.cx <= edge.to.cx ? edge.to : edge.from;
            const x1 = leftNode.x + leftNode.w;
            const y1 = leftNode.cy;
            const x2 = rightNode.x;
            const y2 = rightNode.cy;
            return (
              <line
                key={edge.key}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                className={`sg-topo-edge-adjacent sg-topo-edge-${edge.severity}`}
              />
            );
          })}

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
                  {truncate(node.zone.name, node.w < 200 ? 22 : 28)}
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
