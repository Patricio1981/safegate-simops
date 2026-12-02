import { xcss } from '@forge/react';
import { HAZARD_DETAILED_LABELS, RELATION_LABELS } from '../core';
import type { HazardClass } from '../core';
import { TIME_SLOTS } from './timeUtils';

export { TIME_SLOTS };

export const HAZARD_LABELS = HAZARD_DETAILED_LABELS;
export { RELATION_LABELS };

export const ALL_HAZARD_OPTIONS = (Object.keys(HAZARD_LABELS) as HazardClass[]).map(
  (value) => ({
    label: HAZARD_LABELS[value],
    value,
  }),
);

export const cardStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  padding: 'space.150',
  borderRadius: 'radius.small',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
});

export const conflictItemStyle = xcss({
  backgroundColor: 'elevation.surface',
  padding: 'space.100',
  borderRadius: 'radius.small',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border.danger',
});

export const restrictedItemStyle = xcss({
  backgroundColor: 'elevation.surface',
  padding: 'space.100',
  borderRadius: 'radius.small',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border.warning',
});