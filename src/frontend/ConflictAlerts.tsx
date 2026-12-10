import React from 'react';
import { Box, Inline, Link, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { isSyntheticDemoKey } from '../core';
import type { ConflictDetail, PermitEvaluationResult, PermitRecord } from '../core';
import { isIssuedPermitExpired } from '../services/governance';
import { conflictItemStyle, RELATION_LABELS, restrictedItemStyle } from './constants';
import { formatUtcWindow } from './timeUtils';

interface ConflictAlertsProps {
  evaluation: PermitEvaluationResult;
  permit: PermitRecord;
  zoneName?: string;
}

function ConflictIssueKey({
  issueKey,
  permitIssueKey,
  source,
}: {
  issueKey: string;
  permitIssueKey: string;
  source?: ConflictDetail['source'];
}) {
  if (source === 'INTRINSIC_ZONE') {
    return <Lozenge appearance="default">Zone Safety Rule</Lozenge>;
  }
  if (source === 'INTRA_PERMIT' || issueKey === permitIssueKey) {
    return <Lozenge appearance="default">Intra-Permit Rule</Lozenge>;
  }
  if (isSyntheticDemoKey(issueKey)) {
    return <Lozenge appearance="default">{issueKey}</Lozenge>;
  }
  if (source === 'FIRE_WATCH_TAIL') {
    return (
      <Inline space="space.050" alignBlock="center">
        <Lozenge appearance="moved">Fire watch</Lozenge>
        <Link href={`/browse/${issueKey}`} openNewTab>
          {issueKey}
        </Link>
      </Inline>
    );
  }
  return (
    <Link href={`/browse/${issueKey}`} openNewTab>
      {issueKey}
    </Link>
  );
}

export const ConflictAlerts: React.FC<ConflictAlertsProps> = ({
  evaluation,
  permit,
  zoneName,
}) => {
  const liveExpired = isIssuedPermitExpired(permit, new Date());
  const zoneLabel = zoneName ? `${zoneName} (${permit.zoneId})` : permit.zoneId;
  const hasPairwiseProhibited = evaluation.conflicts.some(
    (c) =>
      c.severity === 'PROHIBITED' &&
      c.source !== 'INTRINSIC_ZONE' &&
      c.source !== 'INTRA_PERMIT' &&
      c.conflictingIssueKey !== permit.issueKey,
  );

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
          title={
            hasPairwiseProhibited
              ? `PROHIBITED SIMOPS Collision (${evaluation.conflicts.length}) — Permit Cannot Be Issued`
              : `PROHIBITED Zone / Scope Restriction (${evaluation.conflicts.length}) — Permit Cannot Be Issued`
          }
        >
          <Stack space="space.100">
            <Text>
              {hasPairwiseProhibited
                ? 'Deterministic engine detected incompatible simultaneous operations. Resolve or reschedule before authorization.'
                : 'This zone or hazard combination is intrinsically prohibited. Change the facility zone or hazard scope to resolve.'}
            </Text>
            {evaluation.conflicts.map((conflict, index) => (
              <Box
                key={`${conflict.conflictingIssueKey}-${conflict.candidateHazard}-${conflict.existingHazard}-${index}`}
                xcss={conflictItemStyle}
              >
                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                    <ConflictIssueKey
                      issueKey={conflict.conflictingIssueKey}
                      permitIssueKey={permit.issueKey}
                      source={conflict.source}
                    />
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

      {evaluation.simopsStatus === 'RESTRICTED' &&
        permit.status === 'PENDING' &&
        !liveExpired && (
        <SectionMessage
          appearance="warning"
          title={`RESTRICTED SIMOPS Gate (${evaluation.conflicts.length}) — Controls & Sign-Off Required`}
        >
          <Stack space="space.100">
            {evaluation.conflicts.map((conflict, index) => (
              <Box
                key={`${conflict.conflictingIssueKey}-${conflict.candidateHazard}-${conflict.existingHazard}-${index}`}
                xcss={restrictedItemStyle}
              >
                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                    <ConflictIssueKey
                      issueKey={conflict.conflictingIssueKey}
                      permitIssueKey={permit.issueKey}
                      source={conflict.source}
                    />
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

      {evaluation.simopsStatus === 'RESTRICTED' &&
        permit.status === 'ISSUED' &&
        !liveExpired && (
          <SectionMessage
            appearance="information"
            title={`Permit ISSUED — Authorized with RESTRICTED SIMOPS Controls (${evaluation.conflicts.length})`}
          >
            <Text>
              Controls were verified and the Shift Supervisor signed off in Jira before issue. Keep the
              mitigation in force for the whole window.
            </Text>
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
              {`No SIMOPS pair conflicts detected in ${zoneLabel} or connected adjacent/vertical zones within the ${evaluation.bufferMinutesApplied}-minute safety buffer. Verify all mandatory on-site safety controls before work begins.`}
            </Text>
          </SectionMessage>
        )}
      {permit.status === 'PENDING' && (evaluation.advisories?.length ?? 0) > 0 && (
        <SectionMessage
          appearance="information"
          title={`Overlapping requests (${evaluation.advisories!.length}), not issued yet`}
        >
          <Stack space="space.050">
            <Text>
              These requests overlap this one but are not issued, so they do not block it. Whichever
              is issued first blocks the other.
            </Text>
            {evaluation.advisories!.map((a, index) => (
              <Inline key={`${a.conflictingIssueKey}-${index}`} space="space.100" alignBlock="center" shouldWrap>
                <ConflictIssueKey issueKey={a.conflictingIssueKey} permitIssueKey={permit.issueKey} />
                <Lozenge appearance={a.severity === 'PROHIBITED' ? 'removed' : 'moved'}>
                  {`${a.severity} if issued`}
                </Lozenge>
                <Text size="small">{a.reason}</Text>
              </Inline>
            ))}
          </Stack>
        </SectionMessage>
      )}
    </Stack>
  );
};