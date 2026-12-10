import React from 'react';
import { Box, Heading, Inline, LoadingButton, Lozenge, Stack, Text } from '@forge/react';
import type { SafeWindowSlot } from '../core';
import { cardStyle } from './constants';
import { formatLocalWindowPreview, formatUtcWindow } from './timeUtils';

interface SafeWindowSuggestionsProps {
  slots: SafeWindowSlot[];
  /** True when a PROHIBITED collision blocks the permit: an empty list must then say so. */
  isBlocked?: boolean;
  busyAction: string | null;
  onApply: (startTime: string, endTime: string) => void;
}

export const SafeWindowSuggestions: React.FC<SafeWindowSuggestionsProps> = ({
  slots,
  isBlocked = false,
  busyAction,
  onApply,
}) => {
  if (slots.length === 0) {
    if (!isBlocked) return null;
    return (
      <Box xcss={cardStyle}>
        <Stack space="space.100">
          <Heading as="h4">No Verified Safe Window Found</Heading>
          <Text size="small" color="color.text.subtlest">
            SafeGate found no conflict-free slot for this zone and hazard scope. Reschedule manually
            to a window clear of the conflicting permits above, or change the zone or hazard scope.
          </Text>
        </Stack>
      </Box>
    );
  }

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.100">
        <Heading as="h4">Verified Safe Windows (1-Click Reschedule)</Heading>
        <Text size="small" color="color.text.subtlest">
          Computed deterministically across target, adjacent, and vertical zones with buffer.
          RESTRICTED slots still require mitigation controls and Shift Supervisor sign-off in Jira.
        </Text>
        {slots.map((slot) => {
          const localPreview = formatLocalWindowPreview(slot.startTime, slot.endTime);
          return (
            <Inline
              key={slot.startTime}
              spread="space-between"
              alignBlock="center"
              shouldWrap
              rowSpace="space.100"
            >
              <Stack space="space.025">
                <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                  <Text>{formatUtcWindow(slot.startTime, slot.endTime)}</Text>
                  <Lozenge appearance={slot.simopsStatus === 'CLEAR' ? 'success' : 'moved'}>
                    {slot.simopsStatus}
                  </Lozenge>
                </Inline>
                {localPreview && (
                  <Text size="small" color="color.text.subtlest">
                    {`Local: ${localPreview}`}
                  </Text>
                )}
              </Stack>
              <LoadingButton
                appearance="primary"
                spacing="compact"
                isLoading={busyAction === `window:${slot.startTime}`}
                isDisabled={busyAction !== null}
                onClick={() => onApply(slot.startTime, slot.endTime)}
              >
                Apply Safe Window
              </LoadingButton>
            </Inline>
          );
        })}
      </Stack>
    </Box>
  );
};