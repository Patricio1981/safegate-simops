import React from 'react';
import {
  Box,
  Checkbox,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  Stack,
  Text,
  TextArea,
  Textfield,
} from '@forge/react';
import type { PermitEvaluationResult, PermitRecord } from '../core';
import { isPermitLiveExpired } from '../services/governance';
import { cardStyle } from './constants';

interface SafetyGateChecklistProps {
  evaluation: PermitEvaluationResult;
  permit: PermitRecord;
  completedChecklistIds: string[];
  supervisorSignOff: boolean;
  supervisorName: string;
  mitigationNotes: string;
  busyAction: string | null;
  onToggleChecklistItem: (id: string) => void;
  onSupervisorSignOffChange: (value: boolean) => void;
  onSupervisorNameChange: (value: string) => void;
  onMitigationNotesChange: (value: string) => void;
  onApprove: () => void;
  onCancel: () => void;
}

export const SafetyGateChecklist: React.FC<SafetyGateChecklistProps> = ({
  evaluation,
  permit,
  completedChecklistIds,
  supervisorSignOff,
  supervisorName,
  mitigationNotes,
  busyAction,
  onToggleChecklistItem,
  onSupervisorSignOffChange,
  onSupervisorNameChange,
  onMitigationNotesChange,
  onApprove,
  onCancel,
}) => {
  const requiredChecklist = evaluation.requiredChecklist;
  const allChecklistDone =
    requiredChecklist.length > 0 &&
    requiredChecklist.every((item) => completedChecklistIds.includes(item.id));
  const restrictedReady =
    evaluation.simopsStatus !== 'RESTRICTED' ||
    (supervisorSignOff && supervisorName.trim().length > 0 && mitigationNotes.trim().length > 0);
  const isPermitExpired =
    permit.status === 'EXPIRED' || isPermitLiveExpired(permit, new Date());
  const canClickApprove =
    permit.status !== 'ISSUED' &&
    permit.status !== 'CANCELLED' &&
    permit.status !== 'EXPIRED' &&
    !isPermitExpired &&
    evaluation.simopsStatus !== 'PROHIBITED' &&
    evaluation.simopsStatus !== 'INVALID' &&
    allChecklistDone &&
    restrictedReady;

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
              value={mitigationNotes}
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
                value={supervisorName}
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

        <Inline space="space.100" rowSpace="space.100" alignBlock="center" shouldWrap>
          <LoadingButton
            appearance="primary"
            isLoading={busyAction === 'approve'}
            isDisabled={!canClickApprove || busyAction !== null}
            onClick={onApprove}
          >
            {permit.status === 'ISSUED' ? 'Permit Issued' : 'Approve & Issue Permit'}
          </LoadingButton>

          <LoadingButton
            appearance="danger"
            isLoading={busyAction === 'cancel'}
            isDisabled={busyAction !== null}
            onClick={onCancel}
          >
            Revoke / Cancel Permit
          </LoadingButton>
        </Inline>

        {!canClickApprove && permit.status !== 'ISSUED' && (
          <Text size="small" color="color.text.subtlest">
            {isPermitExpired
              ? 'This permit window has expired. Update the schedule to a future UTC window and re-save before issuing.'
              : evaluation.simopsStatus === 'INVALID'
                ? evaluation.blockReasons.join(' ') ||
                  'Resolve the permit validation errors before issuing.'
                : evaluation.simopsStatus === 'PROHIBITED'
                  ? 'Hard safety block: PROHIBITED collisions cannot be overridden. Apply a safe window first.'
                  : !allChecklistDone
                    ? 'Complete every mandatory pre-work checklist item to enable permit issuance.'
                    : 'Document mitigation controls, enter the authorizing Shift Supervisor name, and confirm sign-off to enable issuance.'}
          </Text>
        )}
      </Stack>
    </Box>
  );
};