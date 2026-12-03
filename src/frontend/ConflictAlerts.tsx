import React from 'react';
import { Box, Inline, Link, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { isSyntheticDemoKey } from '../core';
import type { PermitEvaluationResult, PermitRecord } from '../core';
import { isIssuedPermitExpired } from '../services/governance';
import { conflictItemStyle, RELATION_LABELS, restrictedItemStyle } from './constants';
import { formatUtcWindow } from './timeUtils';

interface ConflictAlertsProps {
  evaluation: PermitEvaluationResult;
  permit: PermitRecord;
}

function ConflictIssueKey({ issueKey }: { issueKey: string }) {
  if (isSyntheticDemoKey(issueKey)) {
    return <Lozenge appearance="default">{issueKey}</Lozenge>;
  }
  return (
    <Link href={`/browse/${issueKey}`} openNewTab>
      {issueKey}
    </Link>
  );
}

export const ConflictAlerts: React.FC<ConflictAlertsProps> = ({ evaluation, permit }) => {
  const liveExpired = isIssuedPermitExpired(permit, new Date());

  return (
    <Stack space="space.150">
      {liveExpired && (
        <SectionMessage
          appearance="warning"
          title="Permit EXPIRED (OVERDUE) — Halt Work / Renew or Hand Back"
        >
          <Text>
            {`The issued work window ended at ${formatUtcWindow(
              permit.startTime,
              permit.endTime,
            )}. This permit can no longer authorize execution. Reschedule to a future window and complete the pre-work gates again.`}
          </Text>
        </SectionMessage>
      )}

      {evaluation.simopsStatus === 'INVALID' && (
        <SectionMessage
          appearance="error"
          title="INVALID Permit Configuration — Fail-Closed Safety Gate"
        >
          <Stack space="space.050">
            <Text>
              SafeGate cannot evaluate this permit until the following configuration errors are
              resolved:
            </Text>
            {(evaluation.blockReasons.length > 0
              ? evaluation.blockReasons
              : evaluation.validationErrors.map((error) => error.message)
            ).map((reason) => (
              <Text key={reason} size="small">
                {`• ${reason}`}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {evaluation.simopsStatus === 'PROHIBITED' && (
        <SectionMessage
          appearance="error"
          title={`PROHIBITED SIMOPS Collision (${evaluation.conflicts.length}) — Permit Cannot Be Issued`}
        >
          <Stack space="space.100">
            <Text>
              Deterministic engine detected incompatible simultaneous operations. Resolve or
              reschedule before authorization.
            </Text>
            {evaluation.conflicts.map((conflict, index) => (
              <Box
                key={`${conflict.conflictingIssueKey}-${conflict.candidateHazard}-${conflict.existingHazard}-${index}`}
                xcss={conflictItemStyle}
              >
                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                    <ConflictIssueKey issueKey={conflict.conflictingIssueKey} />
                    <Lozenge maxWidth="100%" appearance="removed">
                      {conflict.severity}
                    </Lozenge>
                    <Lozenge maxWidth="100%" appearance="default">
                      {RELATION_LABELS[conflict.relation] ?? conflict.relation}
                    </Lozenge>
                  </Inline>
                  <Text size="small">
                    {`${conflict.conflictingTitle} (${conflict.conflictingZoneId})`}
                  </Text>
                  <Text size="small">{conflict.reason}</Text>
                </Stack>
              </Box>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {evaluation.simopsStatus === 'RESTRICTED' && (
        <SectionMessage
          appearance="warning"
          title={`RESTRICTED SIMOPS Overlap (${evaluation.conflicts.length}) — Controls & Sign-Off Required`}
        >
          <Stack space="space.100">
            {evaluation.conflicts.map((conflict, index) => (
              <Box
                key={`${conflict.conflictingIssueKey}-${conflict.candidateHazard}-${conflict.existingHazard}-${index}`}
                xcss={restrictedItemStyle}
              >
                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                    <ConflictIssueKey issueKey={conflict.conflictingIssueKey} />
                    <Lozenge maxWidth="100%" appearance="moved">
                      {conflict.severity}
                    </Lozenge>
                    <Lozenge maxWidth="100%" appearance="default">
                      {RELATION_LABELS[conflict.relation] ?? conflict.relation}
                    </Lozenge>
                  </Inline>
                  <Text size="small">{conflict.reason}</Text>
                </Stack>
              </Box>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {evaluation.simopsStatus === 'CLEAR' &&
        permit.status !== 'CANCELLED' &&
        !liveExpired && (
          <SectionMessage
            appearance="success"
            title={
              permit.status === 'ISSUED'
                ? 'Permit ISSUED — No SIMOPS Pair Conflicts Detected'
                : 'No SIMOPS Pair Conflicts Detected — Complete Checklist to Issue'
            }
          >
            <Text>
              {`No SIMOPS pair conflicts detected in ${permit.zoneId} or connected adjacent/vertical zones within the ${evaluation.bufferMinutesApplied}-minute safety buffer. Verify all mandatory on-site safety controls before work begins.`}
            </Text>
          </SectionMessage>
        )}
    </Stack>
  );
};