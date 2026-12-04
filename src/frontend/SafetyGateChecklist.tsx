import React, { useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Stack,
  Text,
  TextArea,
  Textfield,
} from '@forge/react';
import type { PermitEvaluationResult, PermitRecord } from '../core';
import type { FourEyesStatus } from '../services';
import { isIssuedPermitExpired } from '../services/governance';
import { cardStyle } from './constants';
import { savedTextFieldKey } from './fieldKeys';

interface SafetyGateChecklistProps {
  evaluation: PermitEvaluationResult;
  permit: PermitRecord;
  fourEyes?: FourEyesStatus;
  completedChecklistIds: string[];
  supervisorSignOff: boolean;
  supervisorName: string;
  mitigationNotes: string;
  allowSelfApprovalOverride: boolean;
  /** True while a project-wide Emergency Stop is active; issuing is blocked server-side too. */
  isEmergencyStopActive?: boolean;
  busyAction: string | null;
  onToggleChecklistItem: (id: string) => void;
  onSupervisorSignOffChange: (value: boolean) => void;
  onSupervisorNameChange: (value: string) => void;
  onMitigationNotesChange: (value: string) => void;
  onAllowSelfApprovalOverrideChange: (value: boolean) => void;
  onApprove: () => void;
  onCancel: (reason?: string) => void;
}

export const SafetyGateChecklist: React.FC<SafetyGateChecklistProps> = ({
  evaluation,
  permit,
  fourEyes,
  completedChecklistIds,
  supervisorSignOff,
  supervisorName,
  mitigationNotes,
  allowSelfApprovalOverride,
  isEmergencyStopActive = false,
  busyAction,
  onToggleChecklistItem,
  onSupervisorSignOffChange,
  onSupervisorNameChange,
  onMitigationNotesChange,
  onAllowSelfApprovalOverrideChange,
  onApprove,
  onCancel,
}) => {
  const requiredChecklist = evaluation.requiredChecklist;
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const allChecklistDone =
    requiredChecklist.length > 0 &&
    requiredChecklist.every((item) => completedChecklistIds.includes(item.id));
  const restrictedReady =
    evaluation.simopsStatus !== 'RESTRICTED' ||
    (supervisorSignOff && supervisorName.trim().length > 0 && mitigationNotes.trim().length > 0);
  const isPermitExpired =
    permit.status === 'EXPIRED' || isIssuedPermitExpired(permit, new Date());
  const isFourEyesBlocked = Boolean(
    (fourEyes?.isFourEyesBlocked ?? fourEyes?.isSelfRequester) && permit.status === 'PENDING',
  );
  const canAdminOverrideSelf = Boolean(fourEyes?.canAdminSelfApprove);
  const fourEyesReady = !isFourEyesBlocked || (canAdminOverrideSelf && allowSelfApprovalOverride);
  const hasPairwiseProhibited = evaluation.conflicts.some(
    (c) =>
      c.severity === 'PROHIBITED' &&
      c.source !== 'INTRINSIC_ZONE' &&
      c.source !== 'INTRA_PERMIT' &&
      c.conflictingIssueKey !== permit.issueKey,
  );
  const canClickApprove =
    permit.status !== 'ISSUED' &&
    permit.status !== 'CANCELLED' &&
    permit.status !== 'EXPIRED' &&
    !isPermitExpired &&
    !isEmergencyStopActive &&
    evaluation.simopsStatus !== 'PROHIBITED' &&
    evaluation.simopsStatus !== 'INVALID' &&
    allChecklistDone &&
    restrictedReady &&
    fourEyesReady;

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" shouldWrap rowSpace="space.050">
          <Heading as="h4">Mandatory Pre-Work Safety Gate</Heading>
          <Lozenge maxWidth="100%" appearance={allChecklistDone ? 'success' : 'default'}>
            {`${completedChecklistIds.length}/${requiredChecklist.length} Verified`}
          </Lozenge>
        </Inline>

        <Stack space="space.050">
          {requiredChecklist.map((item) => (
            <Checkbox
              key={item.id}
              name={item.id}
              label={item.label}
              isChecked={completedChecklistIds.includes(item.id)}
              isDisabled={permit.status === 'ISSUED' || busyAction !== null}
              onChange={() => onToggleChecklistItem(item.id)}
            />
          ))}
        </Stack>

        {evaluation.simopsStatus === 'RESTRICTED' && (
          <Stack space="space.100">
            <Label labelFor="sg-mitigation">
              Required Mitigation Controls (for RESTRICTED SIMOPS)
            </Label>
            <TextArea
              id="sg-mitigation"
              key={savedTextFieldKey('mit', permit)}
              defaultValue={mitigationNotes}
              isDisabled={permit.status === 'ISSUED' || busyAction !== null}
              placeholder="Document barriers, continuous gas monitoring, spotters, or group LOTO lockbox ID..."
              onChange={(event) => onMitigationNotesChange(event.target.value)}
            />
            <Stack space="space.050">
              <Label labelFor="sg-supervisor-name">
                Authorizing Shift Supervisor (Full Name & Role / ID)
              </Label>
              <Textfield
                id="sg-supervisor-name"
                key={savedTextFieldKey('sup', permit)}
                defaultValue={supervisorName}
                isDisabled={permit.status === 'ISSUED' || busyAction !== null}
                placeholder="e.g., M. Alvarez — On-Duty Shift Superintendent"
                onChange={(event) => onSupervisorNameChange(event.target.value)}
              />
            </Stack>
            <Checkbox
              name="sg-supervisor-signoff"
              label="Shift Supervisor sign-off confirmed for RESTRICTED simultaneous operations"
              isChecked={supervisorSignOff}
              isDisabled={permit.status === 'ISSUED' || busyAction !== null}
              onChange={() => onSupervisorSignOffChange(!supervisorSignOff)}
            />
          </Stack>
        )}

        {isFourEyesBlocked && (
          <SectionMessage
            appearance="warning"
            title={
              fourEyes?.isScopeEditor && !fourEyes?.isSelfRequester
                ? 'Four-Eyes Separation of Duties (Scope Editor = Current User)'
                : 'Four-Eyes Separation of Duties (Permit Requester = Current User)'
            }
          >
            <Stack space="space.100">
              <Text size="small">
                {canAdminOverrideSelf
                  ? 'You authored or last modified this permit scope. Standard PTW governance requires an independent Jira user (Issuing Authority) to issue the permit. Because "Allow single-user admin override" is enabled for this project, you may explicitly authorize an audited Single-User Override below.'
                  : 'You authored or last modified this permit scope. Standard PTW governance requires a different Jira user (Issuing Authority) to approve and issue this permit. Project Admins can optionally enable "Allow single-user admin override" in the SafeGate Control Room.'}
              </Text>
              {canAdminOverrideSelf && (
                <Checkbox
                  name="sg-admin-self-override"
                  label="Project Admin Single-User Override: I authorize issuing this permit under an audited Four-Eyes waiver (ADMIN_SELF_APPROVAL_OVERRIDE)."
                  isChecked={allowSelfApprovalOverride}
                  isDisabled={busyAction !== null}
                  onChange={() => onAllowSelfApprovalOverrideChange(!allowSelfApprovalOverride)}
                />
              )}
            </Stack>
          </SectionMessage>
        )}

        <Inline space="space.100" rowSpace="space.100" alignBlock="center" shouldWrap>
          <LoadingButton
            appearance="primary"
            isLoading={busyAction === 'approve'}
            isDisabled={!canClickApprove || busyAction !== null}
            onClick={onApprove}
          >
            {permit.status === 'ISSUED' ? 'Permit Issued' : 'Approve & Issue Permit'}
          </LoadingButton>

          {!showCancelConfirm && (
            <LoadingButton
              appearance="danger"
              isLoading={busyAction === 'cancel'}
              isDisabled={busyAction !== null}
              onClick={() => {
                setCancelReason('');
                setShowCancelConfirm(true);
              }}
            >
              Revoke / Cancel Permit
            </LoadingButton>
          )}
        </Inline>

        {showCancelConfirm && (
          <SectionMessage appearance="warning" title="Confirm Permit Revocation / Cancellation">
            <Stack space="space.100">
              <Text size="small">
                Cancelling releases the zone and time window for other work. Cancelled permits
                cannot be reopened (you must clone or create a new permit).
              </Text>
              <Stack space="space.050">
                <Label labelFor="sg-cancel-reason">Cancellation Reason (required)</Label>
                <Textfield
                  id="sg-cancel-reason"
                  defaultValue={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  placeholder="e.g., Scope postponed to next shift / Weather hold"
                />
              </Stack>
              <Inline space="space.100">
                <LoadingButton
                  appearance="danger"
                  isLoading={busyAction === 'cancel'}
                  isDisabled={busyAction !== null || cancelReason.trim().length < 3}
                  onClick={() => {
                    const trimmed = cancelReason.trim();
                    setShowCancelConfirm(false);
                    onCancel(trimmed);
                  }}
                >
                  Confirm Revoke / Cancel
                </LoadingButton>
                <Button
                  appearance="subtle"
                  isDisabled={busyAction !== null}
                  onClick={() => setShowCancelConfirm(false)}
                >
                  Keep Permit
                </Button>
              </Inline>
            </Stack>
          </SectionMessage>
        )}

        {!canClickApprove && permit.status !== 'ISSUED' && (
          <Text size="small" color="color.text.subtlest">
            {isEmergencyStopActive
              ? 'Emergency Stop is active for this project. Issuing is blocked until a Project Admin acknowledges it in the SafeGate Control Room.'
              : isPermitExpired
              ? 'This permit window has expired. Update the schedule to a future UTC window and re-save before issuing.'
              : evaluation.simopsStatus === 'INVALID'
                ? evaluation.blockReasons.join(' ') ||
                  'Resolve the permit validation errors before issuing.'
                : evaluation.simopsStatus === 'PROHIBITED'
                  ? hasPairwiseProhibited
                    ? 'Hard safety block: PROHIBITED collisions cannot be overridden. Apply a verified safe window, or reschedule manually.'
                    : 'Hard safety block: intrinsic zone or intra-permit prohibition cannot be resolved by rescheduling. Change the facility zone or hazard scope.'
                  : !allChecklistDone
                    ? 'Complete every mandatory pre-work checklist item to enable permit issuance.'
                    : !restrictedReady
                      ? 'Document mitigation controls, enter the authorizing Shift Supervisor name, and confirm sign-off to enable issuance.'
                      : canAdminOverrideSelf
                        ? 'Confirm the Project Admin Single-User Override above (or have a second Jira user approve) to enable permit issuance.'
                        : 'A different Jira user (Issuing Authority) must approve and issue this permit under Four-Eyes Separation of Duties.'}
          </Text>
        )}
      </Stack>
    </Box>
  );
};