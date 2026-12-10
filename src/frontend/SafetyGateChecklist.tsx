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
import { GAS_RECORD_CHECKLIST_IDS } from '../core';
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
  mitigationNotes: string;
  allowSelfApprovalOverride: boolean;
  isolationReference: string;
  isolationRequired: boolean;
  /** False while the permit needs a recent in-limit atmospheric test it does not have yet. */
  gasTestOk: boolean;
  /** True while a project-wide Emergency Stop is active; issuing is blocked server-side too. */
  isEmergencyStopActive?: boolean;
  busyAction: string | null;
  onToggleChecklistItem: (id: string) => void;
  /** F-08: the signed-in user signs off as Shift Supervisor (checked server-side). */
  onSupervisorSignOff: () => void;
  onMitigationNotesChange: (value: string) => void;
  onAllowSelfApprovalOverrideChange: (value: boolean) => void;
  onIsolationReferenceChange: (value: string) => void;
  onApprove: () => void;
  onCancel: (reason?: string) => void;
  onClose: (note: string) => void;
}

export const SafetyGateChecklist: React.FC<SafetyGateChecklistProps> = ({
  evaluation,
  permit,
  fourEyes,
  completedChecklistIds,
  mitigationNotes,
  allowSelfApprovalOverride,
  isolationReference,
  isolationRequired,
  gasTestOk,
  isEmergencyStopActive = false,
  busyAction,
  onToggleChecklistItem,
  onSupervisorSignOff,
  onMitigationNotesChange,
  onAllowSelfApprovalOverrideChange,
  onIsolationReferenceChange,
  onApprove,
  onCancel,
  onClose,
}) => {
  const requiredChecklist = evaluation.requiredChecklist;
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [closeNote, setCloseNote] = useState('');
  const [handBackConfirmed, setHandBackConfirmed] = useState(false);
  const isolationReady = !isolationRequired || isolationReference.trim().length >= 3;
  // F-02 (v3.9.0): work that has not started cannot be closed as completed (server enforces it).
  const startMs = Date.parse(permit.startTime);
  const workNotStarted = Number.isNaN(startMs) || Date.now() < startMs;

  const allChecklistDone =
    requiredChecklist.length > 0 &&
    requiredChecklist.every((item) => completedChecklistIds.includes(item.id));
  const supervisorSigned = Boolean(permit.supervisorSignOff && permit.supervisorAccountId);
  const mitigationMatchesSignOff =
    mitigationNotes.trim() === (permit.mitigationNotes ?? '').trim();
  const restrictedReady =
    evaluation.simopsStatus !== 'RESTRICTED' ||
    (supervisorSigned && mitigationMatchesSignOff && mitigationNotes.trim().length > 0);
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
    gasTestOk &&
    isolationReady &&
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
              isDisabled={
                permit.status === 'ISSUED' ||
                busyAction !== null ||
                (GAS_RECORD_CHECKLIST_IDS.has(item.id) &&
                  !completedChecklistIds.includes(item.id) &&
                  (permit.gasReadings ?? []).length === 0)
              }
              onChange={() => onToggleChecklistItem(item.id)}
            />
          ))}
          {permit.status !== 'ISSUED' &&
            (permit.gasReadings ?? []).length === 0 &&
            requiredChecklist.some((item) => GAS_RECORD_CHECKLIST_IDS.has(item.id)) && (
              <Text size="small">
                The atmospheric test item can be ticked once a test is recorded in the Atmospheric
                Test Record.
              </Text>
            )}
        </Stack>

        {isolationRequired && (
          <Stack space="space.050">
            <Label labelFor="sg-isolation-ref">
              Isolation / LOTO reference (lockbox ID, isolation certificate or tag numbers)
            </Label>
            <Textfield
              id="sg-isolation-ref"
              key={savedTextFieldKey('iso', permit)}
              defaultValue={isolationReference}
              isDisabled={permit.status === 'ISSUED' || busyAction !== null}
              placeholder="e.g., Lockbox LB-14 · Isolation cert IC-2231 · Tags T-301 to T-306"
              onChange={(event) => onIsolationReferenceChange(event.target.value)}
            />
            <Text size="small" color="color.text.subtlest">
              SafeGate rule: the permit points to the physical isolation. OSHA 29 CFR
              1910.147(d)(4)(i) requires lockout or tagout devices on each energy-isolating device.
            </Text>
          </Stack>
        )}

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
            <Stack space="space.075">
              <Text weight="medium">Shift Supervisor sign-off</Text>
              {supervisorSigned ? (
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance="success">Signed off in Jira</Lozenge>
                  <Text size="small">
                    {`${permit.supervisorName ?? 'Jira user'}${permit.supervisorSignedAt ? ` · ${permit.supervisorSignedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}${permit.supervisorSelfOverride ? ' · single-user admin override' : ''}`}
                  </Text>
                </Inline>
              ) : (
                <Lozenge appearance="removed">Not signed off</Lozenge>
              )}
              {supervisorSigned && !mitigationMatchesSignOff && (
                <Text size="small" color="color.text.warning">
                  The mitigation controls changed after the sign-off. Saving or issuing with the new
                  text voids the sign-off; the supervisor signs off again.
                </Text>
              )}
              <Text size="small" color="color.text.subtlest">
                SafeGate rule: a Shift Supervisor who is a different Jira user from the requester
                and the issuer opens this ticket in their own Jira session and signs off on the
                controls above. A typed name is not accepted.
              </Text>
              {permit.status === 'PENDING' && (
                <Inline space="space.100">
                  <LoadingButton
                    appearance="default"
                    isLoading={busyAction === 'supervisor'}
                    isDisabled={busyAction !== null || mitigationNotes.trim().length === 0}
                    onClick={onSupervisorSignOff}
                  >
                    Sign off as Shift Supervisor
                  </LoadingButton>
                </Inline>
              )}
            </Stack>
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

          {permit.status === 'ISSUED' && !showCloseConfirm && !showCancelConfirm && (
            <LoadingButton
              appearance="default"
              isLoading={busyAction === 'close'}
              isDisabled={busyAction !== null || workNotStarted}
              onClick={() => {
                setCloseNote('');
                setHandBackConfirmed(false);
                setShowCloseConfirm(true);
              }}
            >
              Close Permit — Work Complete
            </LoadingButton>
          )}

          {!showCancelConfirm && !showCloseConfirm && (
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

        {permit.status === 'ISSUED' && workNotStarted && (
          <Text size="small" color="color.text.subtlest">
            {`Work has not started (window opens ${permit.startTime.slice(0, 16).replace('T', ' ')} UTC), so it cannot be closed as completed. Use Revoke / Cancel if the work will not happen.`}
          </Text>
        )}

        {showCloseConfirm && (
          <SectionMessage appearance="information" title="Close permit and hand the area back">
            <Stack space="space.100">
              <Text size="small">
                Closing records that the work is finished and the area is returned to operations
                (UK HSE HSG250: cancellation certifies the work is done and the plant is safe to
                return to service). The zone is released; after hot work it stays blocked for the
                site safety buffer as a fire watch (SafeGate rule).
              </Text>
              <Stack space="space.050">
                <Label labelFor="sg-close-note">Hand-back note (optional)</Label>
                <Textfield
                  id="sg-close-note"
                  defaultValue={closeNote}
                  onChange={(event) => setCloseNote(event.target.value)}
                  placeholder="e.g., Area inspected, isolations removed, handed to control room"
                />
              </Stack>
              <Checkbox
                name="sg-handback-confirm"
                label="Work finished, area inspected and handed back to operations"
                isChecked={handBackConfirmed}
                onChange={() => setHandBackConfirmed(!handBackConfirmed)}
              />
              <Inline space="space.100">
                <LoadingButton
                  appearance="primary"
                  isLoading={busyAction === 'close'}
                  isDisabled={busyAction !== null || !handBackConfirmed}
                  onClick={() => {
                    setShowCloseConfirm(false);
                    onClose(closeNote.trim());
                  }}
                >
                  Confirm Close
                </LoadingButton>
                <Button
                  appearance="subtle"
                  isDisabled={busyAction !== null}
                  onClick={() => setShowCloseConfirm(false)}
                >
                  Keep Permit Open
                </Button>
              </Inline>
            </Stack>
          </SectionMessage>
        )}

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
                    : !gasTestOk
                      ? 'Record an atmospheric test within the profile limits (Atmospheric Test Record above) to enable issuance.'
                      : !isolationReady
                        ? 'Enter the isolation / LOTO reference to enable issuance.'
                        : !restrictedReady
                      ? 'Document mitigation controls and have a Shift Supervisor sign off from their own Jira account to enable issuance.'
                      : canAdminOverrideSelf
                        ? 'Confirm the Project Admin Single-User Override above (or have a second Jira user approve) to enable permit issuance.'
                        : 'A different Jira user (Issuing Authority) must approve and issue this permit under Four-Eyes Separation of Duties.'}
          </Text>
        )}
      </Stack>
    </Box>
  );
};