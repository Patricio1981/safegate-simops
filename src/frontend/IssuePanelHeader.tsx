import React from 'react';
import {
  Button,
  Heading,
  Inline,
  Lozenge,
  Stack,
  Text,
} from '@forge/react';
import type { PanelBadges } from './panelStatus';
import { formatSeparationBuffer } from '../core/display';

interface IssuePanelHeaderProps {
  facilityName: string;
  bufferMinutes: number;
  totalProjectPermits: number;
  /** Null while the issue has no permit yet. */
  badges: PanelBadges | null;
  isBusy: boolean;
  onRefresh: () => void;
}

export const IssuePanelHeader: React.FC<IssuePanelHeaderProps> = ({
  facilityName,
  bufferMinutes,
  totalProjectPermits,
  badges,
  isBusy,
  onRefresh,
}) => {
  return (
    <>
      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center" shouldWrap rowSpace="space.050">
          <Heading as="h3">SafeGate SIMOPS</Heading>
          <Button appearance="subtle" spacing="compact" onClick={onRefresh} isDisabled={isBusy}>
            Refresh
          </Button>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
          {badges ? (
            <>
              <Lozenge maxWidth="100%" appearance={badges.simops.appearance}>
                {badges.simops.text}
              </Lozenge>
              <Lozenge maxWidth="100%" appearance={badges.ptw.appearance}>
                {badges.ptw.text}
              </Lozenge>
              {badges.checklist && (
                <Lozenge maxWidth="100%" appearance={badges.checklist.appearance}>
                  {badges.checklist.text}
                </Lozenge>
              )}
            </>
          ) : (
            <Lozenge maxWidth="100%" appearance="default">
              NOT CONFIGURED
            </Lozenge>
          )}
        </Inline>
      </Stack>

      <Text size="small" color="color.text.subtlest">
        {`${facilityName} · ${formatSeparationBuffer(bufferMinutes)} between incompatible permits · ${totalProjectPermits} project permit(s) tracked`}
      </Text>
    </>
  );
};
