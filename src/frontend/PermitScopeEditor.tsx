import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  DatePicker,
  Heading,
  HelperMessage,
  Inline,
  Label,
  LoadingButton,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
  TimePicker,
} from '@forge/react';
import type { HazardClass } from '../core';
import { ALL_HAZARD_OPTIONS, cardStyle } from './constants';
import { willRevokeIssuedPermit } from './savePayload';
import { isEndedWindowSaveBlocked } from './panelStatus';
import {
  buildUtcWindow,
  formatLocalWindowPreview,
  formatUtcWindow,
  getTimeSlots,
} from './timeUtils';

export interface PermitFormValues {
  zoneId: string;
  hazards: HazardClass[];
  workDate: string;
  startHHMM: string;
  endHHMM: string;
  team: string;
  allowSameTimeAsFullDay: boolean;
}

interface PermitScopeEditorProps {
  isConfigured: boolean;
  values: PermitFormValues;
  zoneOptions: Array<{ label: string; value: string }>;
  isSaving: boolean;
  isBusy: boolean;
  onChange: (patch: Partial<PermitFormValues>) => void;
  /** Receives values read at click time (e.g. Crew typed without blur). */
  onSave: (overrides?: Partial<PermitFormValues>) => void;
  onCancel: () => void;
  /** The stored permit, to warn before a save that would revoke it (E2E 7 Dec, E9). */
  currentPermit?: {
    status: string;
    zoneId: string;
    hazards: HazardClass[];
    startTime: string;
    endTime: string;
  } | null;
}

export const PermitScopeEditor: React.FC<PermitScopeEditorProps> = ({
  isConfigured,
  values,
  zoneOptions,
  isSaving,
  isBusy,
  onChange,
  onSave,
  onCancel,
  currentPermit,
}) => {
  const selectedZoneOption = zoneOptions.find((option) => option.value === values.zoneId);
  const selectedHazardOptions = ALL_HAZARD_OPTIONS.filter((option) =>
    values.hazards.includes(option.value),
  );
  const timeSlots = useMemo(
    () => getTimeSlots(values.startHHMM, values.endHHMM),
    [values.startHHMM, values.endHHMM],
  );
  const previewWindow = buildUtcWindow(
    values.workDate,
    values.startHHMM,
    values.endHHMM,
    values.allowSameTimeAsFullDay,
  );
  const localPreview = previewWindow.valid && !previewWindow.sameStartAndEnd
    ? formatLocalWindowPreview(previewWindow.startTime, previewWindow.endTime)
    : null;
  const requiresWindowConfirmation =
    previewWindow.valid &&
    !previewWindow.sameStartAndEnd &&
    Boolean(values.workDate) &&
    (previewWindow.crossesMidnight || previewWindow.durationMinutes > 12 * 60);
  const [confirmExtendedWindow, setConfirmExtendedWindow] = useState(false);
  const revokesIssued =
    previewWindow.valid &&
    willRevokeIssuedPermit(currentPermit, {
      zoneId: values.zoneId,
      hazards: values.hazards,
      startTime: previewWindow.startTime,
      endTime: previewWindow.endTime,
    });
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  // F-19: a window that has already ended can never be issued; block Save and say why now,
  // not after the approver has completed the checklist.
  // Review R7: block only where the server would refuse (new, changed or closed scope).
  const windowAlreadyEnded =
    previewWindow.valid &&
    !previewWindow.sameStartAndEnd &&
    Boolean(values.workDate) &&
    isEndedWindowSaveBlocked(
      currentPermit ?? null,
      {
        zoneId: values.zoneId,
        hazards: values.hazards,
        startTime: previewWindow.startTime,
        endTime: previewWindow.endTime,
      },
      Date.now(),
    );
  const teamRef = useRef(values.team);

  useEffect(() => {
    teamRef.current = values.team;
  }, [values.team]);

  useEffect(() => {
    setConfirmExtendedWindow(false);
  }, [values.workDate, values.startHHMM, values.endHHMM, values.allowSameTimeAsFullDay]);

  useEffect(() => {
    if (!revokesIssued) setConfirmRevoke(false);
  }, [revokesIssued]);

  const handleTimeChange = (patch: Partial<PermitFormValues>) => {
    onChange({ ...patch, allowSameTimeAsFullDay: false });
  };

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.150">
        <Heading as="h4">
          {isConfigured ? 'Edit Permit Scope' : 'Configure Permit Scope'}
        </Heading>

        <Stack space="space.050">
          <Label labelFor="sg-zone">Facility Zone</Label>
          <Select
            inputId="sg-zone"
            options={zoneOptions}
            value={selectedZoneOption}
            onChange={(option) => {
              const chosen = option as { value?: string } | null;
              if (chosen?.value) onChange({ zoneId: chosen.value });
            }}
          />
        </Stack>

        <Stack space="space.050">
          <Label labelFor="sg-hazards">Hazard Classes (select one or more)</Label>
          <Select
            inputId="sg-hazards"
            isMulti
            options={ALL_HAZARD_OPTIONS}
            value={selectedHazardOptions}
            onChange={(options) => {
              const list = Array.isArray(options)
                ? (options as Array<{ value: HazardClass }>).map((item) => item.value)
                : [];
              onChange({ hazards: list });
            }}
          />
        </Stack>

        <Stack space="space.050">
          <Label labelFor="sg-date">Shift Date (UTC — YYYY-MM-DD)</Label>
          <DatePicker
            id="sg-date"
            dateFormat="YYYY-MM-DD"
            placeholder="YYYY-MM-DD"
            value={values.workDate}
            onChange={(value) => onChange({ workDate: value })}
          />
        </Stack>

        <Inline space="space.150" rowSpace="space.100" alignBlock="end" shouldWrap>
          <Stack space="space.050">
            <Label labelFor="sg-start">Start (UTC)</Label>
            <TimePicker
              id="sg-start"
              value={values.startHHMM}
              times={timeSlots}
              timeFormat="HH:mm"
              placeholder="HH:MM"
              onChange={(value) => handleTimeChange({ startHHMM: value })}
            />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sg-end">End (UTC)</Label>
            <TimePicker
              id="sg-end"
              value={values.endHHMM}
              times={timeSlots}
              timeFormat="HH:mm"
              placeholder="HH:MM"
              onChange={(value) => handleTimeChange({ endHHMM: value })}
            />
          </Stack>
        </Inline>

        {!previewWindow.valid && (
          <HelperMessage>Choose a work date, a start time and an end time to save.</HelperMessage>
        )}
        {previewWindow.valid && !previewWindow.sameStartAndEnd && values.workDate && (
          <HelperMessage>
            {localPreview
              ? `Scheduled UTC window: ${formatUtcWindow(
                  previewWindow.startTime,
                  previewWindow.endTime,
                )} · Browser local equivalent: ${localPreview}`
              : `Scheduled UTC window: ${formatUtcWindow(
                  previewWindow.startTime,
                  previewWindow.endTime,
                )}`}
          </HelperMessage>
        )}

        {windowAlreadyEnded && (
          <SectionMessage appearance="error" title="This window has already ended">
            <Text size="small">
              {`The selected window ended at ${previewWindow.endTime
                .slice(0, 16)
                .replace('T', ' ')} UTC. Choose a date and time in the future.`}
            </Text>
          </SectionMessage>
        )}
        {previewWindow.isFullDay && (
          <HelperMessage>
            This 24-hour permit ends at the same UTC time on the following day.
          </HelperMessage>
        )}
        {previewWindow.sameStartAndEnd && (
          <SectionMessage appearance="error" title="Invalid Zero-Length Shift Window">
            <Text size="small">
              Start (UTC) and End (UTC) cannot be identical. Select distinct start and end times
              (single-shift permits should not exceed 12 hours without handover revalidation).
            </Text>
          </SectionMessage>
        )}
        {previewWindow.crossesMidnight &&
          !previewWindow.sameStartAndEnd &&
          !previewWindow.isFullDay && (
          <HelperMessage>
            {previewWindow.isFullDay
              ? 'End time is the same as start time — scheduled as a 24-hour window (+1 day).'
              : 'End time is earlier than start time — automatically scheduled across UTC midnight (+1 day).'}
          </HelperMessage>
        )}
        {requiresWindowConfirmation && (
          <SectionMessage
            appearance="warning"
            title={
              previewWindow.durationMinutes > 12 * 60
                ? 'Confirm Extended / Overnight Shift Window (> 12h)'
                : 'Confirm Overnight Shift Window (Crosses UTC Midnight)'
            }
          >
            <Stack space="space.050">
              <Text size="small">
                {previewWindow.durationMinutes > 12 * 60
                  ? `Selected window spans ${(previewWindow.durationMinutes / 60).toFixed(
                      1,
                    )} hours. SafeGate default: windows over 12 hours need Shift Supervisor handover revalidation. UK HSE HSG250 calls for permit handover at shift change but sets no fixed hour limit. Your site standard may be stricter.`
                  : 'End time is earlier than start time, so this permit crosses UTC midnight into the next day.'}
              </Text>
              <Checkbox
                name="sg-confirm-extended-window"
                label={`I confirm a ${(previewWindow.durationMinutes / 60).toFixed(
                  1,
                )} h window ending ${previewWindow.endTime.slice(0, 16).replace('T', ' ')} UTC`}
                isChecked={confirmExtendedWindow}
                isDisabled={isBusy}
                onChange={() => setConfirmExtendedWindow((prev) => !prev)}
              />
            </Stack>
          </SectionMessage>
        )}

        <Stack space="space.050">
          <Label labelFor="sg-team">Crew / Team</Label>
          <Textfield
            id="sg-team"
            key={`team-${isConfigured ? 'edit' : 'new'}-${values.zoneId}`}
            defaultValue={values.team}
            onChange={(event) => {
              teamRef.current = event.target.value;
            }}
            onBlur={(event) => {
              teamRef.current = event.target.value;
              if (event.target.value !== values.team) {
                onChange({ team: event.target.value });
              }
            }}
            placeholder="e.g., Mechanical Maintenance"
          />
        </Stack>

        {revokesIssued && (
          <SectionMessage appearance="error" title="Saving this change revokes the issued permit">
            <Stack space="space.050">
              <Text size="small">
                The zone, window or hazards differ from the issued scope. On save the permit returns
                to PENDING, work under it must stop, and the checklist, sign-off and atmospheric
                tests must be completed again before it is re-issued.
              </Text>
              <Checkbox
                name="sg-confirm-revoke"
                label="I understand: revoke the issued permit and stop the work"
                isChecked={confirmRevoke}
                isDisabled={isBusy}
                onChange={() => setConfirmRevoke((prev) => !prev)}
              />
            </Stack>
          </SectionMessage>
        )}

        <Inline space="space.100" rowSpace="space.100" shouldWrap>
          <LoadingButton
            appearance="primary"
            isLoading={isSaving}
            isDisabled={
              isBusy ||
              !values.zoneId ||
              values.hazards.length === 0 ||
              !values.workDate ||
              !previewWindow.valid ||
              previewWindow.sameStartAndEnd ||
              windowAlreadyEnded ||
              (requiresWindowConfirmation && !confirmExtendedWindow) ||
              (revokesIssued && !confirmRevoke)
            }
            onClick={() => {
              const team = teamRef.current;
              if (team !== values.team) {
                onChange({ team });
              }
              onSave({ team });
            }}
          >
            Save & Evaluate SIMOPS
          </LoadingButton>
          {isConfigured && (
            <Button appearance="subtle" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </Inline>
      </Stack>
    </Box>
  );
};