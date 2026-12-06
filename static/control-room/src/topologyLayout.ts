import type { ZoneNode } from './types';

/**
 * Pure geometry for the 3D Spatial Elevation & Adjacency Map (v3.8.0, T34/T41).
 * No React, no @forge/bridge: this module is imported directly by Vitest.
 *
 * Each elevation level is a horizontal tier band. A level with more than
 * MAX_CARDS_PER_ROW zones wraps into several balanced rows inside its tier, so a
 * 16-zone custom facility stays readable instead of shrinking cards to slivers.
 */

export const MAP_SVG_WIDTH = 880;
export const MAX_CARDS_PER_ROW = 4;

const LEFT_RAIL_W = 86;
const PAD_RIGHT = 18;
const TIER_PAD_Y = 14;
const TIER_GAP = 22;
const TOP_PAD = 14;
const BOTTOM_PAD = 14;
const NODE_H = 68;
const ROW_GAP = 14;
const NODE_GAP_X = 20;
const MAX_CARD_W = 246;
const CONTENT_X = LEFT_RAIL_W + 8;
const CONTENT_W = MAP_SVG_WIDTH - LEFT_RAIL_W - PAD_RIGHT - 16;
/** Approximate width of one character of the 13px zone-name font. */
const NAME_CHAR_PX = 7.6;

export const LEVEL_ORDER: ZoneNode['level'][] = ['ROOF', 'ELEVATED', 'GROUND', 'ISOLATED'];

export interface TierLayout {
  level: ZoneNode['level'];
  y: number;
  height: number;
  rowCount: number;
  zones: ZoneNode[];
}

export interface NodeGeometry {
  zone: ZoneNode;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  row: number;
}

export interface AdjacentPath {
  pairKey: string;
  fromId: string;
  toId: string;
  d: string;
}

export interface VerticalPath {
  pairKey: string;
  fromId: string;
  toId: string;
  d: string;
}

export interface TopologyLayout {
  tiers: TierLayout[];
  nodes: NodeGeometry[];
  adjacentPaths: AdjacentPath[];
  verticalPaths: VerticalPath[];
  svgHeight: number;
}

export function pairKeyOf(a: string, b: string): string {
  return [a, b].sort().join('::');
}

/** Longest zone name (in characters) that fits a card of width w. */
export function maxNameCharsForWidth(w: number): number {
  return Math.max(6, Math.floor((w - 24) / NAME_CHAR_PX));
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function tierHeight(rowCount: number): number {
  return TIER_PAD_Y * 2 + rowCount * NODE_H + Math.max(0, rowCount - 1) * ROW_GAP;
}

function adjacentPathD(a: NodeGeometry, b: NodeGeometry): string {
  if (a.y === b.y) {
    const left = a.cx <= b.cx ? a : b;
    const right = left === a ? b : a;
    return `M ${left.x + left.w} ${left.cy} L ${right.x} ${right.cy}`;
  }
  // Different rows (or tiers): leave from the facing horizontal edges and curve between them.
  const upper = a.y < b.y ? a : b;
  const lower = upper === a ? b : a;
  const x1 = upper.cx;
  const y1 = upper.y + upper.h;
  const x2 = lower.cx;
  const y2 = lower.y;
  const midY = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

function verticalPathD(from: NodeGeometry, to: NodeGeometry): string {
  const x1 = from.cx;
  const y1 = from.y + from.h;
  const x2 = to.cx;
  const y2 = to.y - 3;
  const midY = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

export function computeTopologyLayout(zones: ZoneNode[]): TopologyLayout {
  const tiers: TierLayout[] = [];
  let cursorY = TOP_PAD;
  for (const level of LEVEL_ORDER) {
    const levelZones = zones.filter((z) => z.level === level);
    if (levelZones.length === 0) continue;
    const rowCount = Math.ceil(levelZones.length / MAX_CARDS_PER_ROW);
    const height = tierHeight(rowCount);
    tiers.push({ level, y: cursorY, height, rowCount, zones: levelZones });
    cursorY += height + TIER_GAP;
  }

  const nodes: NodeGeometry[] = [];
  const byId = new Map<string, NodeGeometry>();
  for (const tier of tiers) {
    // Balance the rows: 5 zones -> 3 + 2, 7 -> 4 + 3, 9 -> 3 + 3 + 3.
    const perRow = Math.ceil(tier.zones.length / tier.rowCount);
    const cardW = Math.min(
      MAX_CARD_W,
      Math.floor((CONTENT_W - Math.max(0, perRow - 1) * NODE_GAP_X) / Math.max(1, perRow)),
    );
    for (let row = 0; row < tier.rowCount; row++) {
      const rowZones = tier.zones.slice(row * perRow, (row + 1) * perRow);
      const rowW = rowZones.length * cardW + Math.max(0, rowZones.length - 1) * NODE_GAP_X;
      const startX = CONTENT_X + Math.floor((CONTENT_W - rowW) / 2);
      const y = tier.y + TIER_PAD_Y + row * (NODE_H + ROW_GAP);
      rowZones.forEach((zone, idx) => {
        const x = startX + idx * (cardW + NODE_GAP_X);
        const node: NodeGeometry = {
          zone,
          x,
          y,
          w: cardW,
          h: NODE_H,
          cx: x + cardW / 2,
          cy: y + NODE_H / 2,
          row,
        };
        nodes.push(node);
        byId.set(zone.id, node);
      });
    }
  }

  const adjacentPaths: AdjacentPath[] = [];
  const verticalPaths: VerticalPath[] = [];
  const seenAdjacent = new Set<string>();
  for (const node of nodes) {
    for (const belowId of node.zone.zonesBelow) {
      const target = byId.get(belowId);
      if (!target) continue;
      verticalPaths.push({
        pairKey: pairKeyOf(node.zone.id, belowId),
        fromId: node.zone.id,
        toId: belowId,
        d: verticalPathD(node, target),
      });
    }
    for (const adjId of node.zone.adjacentZones) {
      const pairKey = pairKeyOf(node.zone.id, adjId);
      if (seenAdjacent.has(pairKey)) continue;
      seenAdjacent.add(pairKey);
      const target = byId.get(adjId);
      if (!target) continue;
      adjacentPaths.push({ pairKey, fromId: node.zone.id, toId: adjId, d: adjacentPathD(node, target) });
    }
  }

  const svgHeight = tiers.length > 0 ? cursorY - TIER_GAP + BOTTOM_PAD : TOP_PAD + BOTTOM_PAD;
  return { tiers, nodes, adjacentPaths, verticalPaths, svgHeight };
}
