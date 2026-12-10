import React from 'react';
import { Box, Button, Heading, Inline, Stack, Text } from '@forge/react';
import type { FacilityConfig, PermitRecord } from '../core';
import { cardStyle, HAZARD_LABELS } from './constants';
import { formatLocalWindowPreview, formatUtcWindow } from './timeUtils';

interface PermitSummaryProps {
  permit: PermitRecord;
  facility: FacilityConfig;
  showEditor: boolean;
  /** False for a closed permit: it is a record; new work starts with "Clone as New Permit" (F-15). */
  canEdit?: boolean;
  onToggleEditor: () => void;
}

export const PermitSummary: React.FC<PermitSummaryProps> = ({
  permit,
  facility,
  showEditor,
  canEdit = true,
  onToggleEditor,
}) => {
  const localPreview = formatLocalWindowPreview(permit.startTime, permit.endTime);
  const crewLabel = permit.team && permit.team.trim().length > 0 ? permit.team.trim() : 'Not specified';
  return (
    <Box xcss={cardStyle}>
      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center" shouldWrap rowSpace="space.050">
          <Heading as="h4">Permit Parameters</Heading>
          {canEdit && (
            <Button appearance="subtle" spacing="compact" onClick={onToggleEditor}>
              {showEditor ? 'Hide Editor' : 'Edit Parameters'}
            </Button>
          )}
        </Inline>
        <Text size="small">
          {`Zone: ${
            facility.zones.find((zone) => zone.id === permit.zoneId)?.name ?? permit.zoneId
          }`}
        </Text>
        <Text size="small">
          {`Hazards: ${permit.hazards
            .map((hazard) => HAZARD_LABELS[hazard] ?? hazard)
            .join(' · ')}`}
        </Text>
        <Text size="small">
          {`Window: ${formatUtcWindow(permit.startTime, permit.endTime)}${
            localPreview ? ` (Local: ${localPreview})` : ''
          } · Crew: ${crewLabel}`}
        </Text>
      </Stack>
    </Box>
  );
};