import React from 'react';
import {
  Button,
  Heading,
  Inline,
  Lozenge,
  Stack,
  Text,
} from '@forge/react';
import type { PermitDecision, PermitLifecycleStatus } from '../core';
import { getDecisionLozengeAppearance } from './timeUtils';

interface IssuePanelHeaderProps {
  facilityName: string;
  bufferMinutes: number;
  totalProjectPermits: number;
  isConfigured: boolean;
  decision?: PermitDecision;
  permitStatus?: PermitLifecycleStatus;
  liveExpired: boolean;
  isBusy: boolean;
  onRefresh: () => void;
}

export const IssuePanelHeader: React.FC<IssuePanelHeaderProps> = ({
  facilityName,
  bufferMinutes,
  totalProjectPermits,
  isConfigured,
  decision,
  permitStatus,
  liveExpired,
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
          <Lozenge
            maxWidth="100%"
            appearance={isConfigured ? getDecisionLozengeAppearance(decision) : 'default'}
          >
            {isConfigured ? `SIMOPS: ${decision ?? 'PENDING'}` : 'NOT CONFIGURED'}
          </Lozenge>
          {permitStatus && (
            <Lozenge
              maxWidth="100%"
              appearance={
                liveExpired
                  ? 'default'
                  : permitStatus === 'ISSUED'
                    ? 'success'
                    : permitStatus === 'CANCELLED'
                      ? 'default'
                      : 'inprogress'
              }
            >
              {`PTW: ${liveExpired ? 'EXPIRED (OVERDUE)' : permitStatus}`}
            </Lozenge>
          )}
        </Inline>
      </Stack>

      <Text size="small" color="color.text.subtlest">
        {`${facilityName} · ${bufferMinutes} min minimum inter-permit separation buffer · ${totalProjectPermits} project permit(s) tracked`}
      </Text>
    </>
  );
};