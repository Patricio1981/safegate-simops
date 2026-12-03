import React, { useMemo } from 'react';
import {
  Box,
  Button,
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
  onSave: () => void;
  onCancel: () => void;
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
  const localPreview = !previewWindow.sameStartAndEnd
    ? formatLocalWindowPreview(previewWindow.startTime, previewWindow.endTime)
    : null;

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
          <Label labelFor="sg-date">Shift Date (UTC)</Label>
          <DatePicker
            id="sg-date"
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
              onChange={(value) => handleTimeChange({ endHHMM: value })}
            />
          </Stack>
        </Inline>

        {!previewWindow.sameStartAndEnd && values.workDate && (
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
        {previewWindow.durationMinutes > 12 * 60 && !previewWindow.sameStartAndEnd && (
          <SectionMessage appearance="warning" title="Extended Shift Handover Revalidation (> 12h)">
            <Text size="small">
              {`Selected window spans ${(previewWindow.durationMinutes / 60).toFixed(
                1,
              )} hours. Per UK HSE HSG250 & IOGP Report 577, permits exceeding a 12-hour shift require formal oncoming Shift Supervisor handover revalidation.`}
            </Text>
          </SectionMessage>
        )}

        <Stack space="space.050">
          <Label labelFor="sg-team">Crew / Team</Label>
          <Textfield
            id="sg-team"
            value={values.team}
            onChange={(event) => onChange({ team: event.target.value })}
            placeholder="e.g., Mechanical Maintenance"
          />
        </Stack>

        <Inline space="space.100" rowSpace="space.100" shouldWrap>
          <LoadingButton
            appearance="primary"
            isLoading={isSaving}
            isDisabled={
              isBusy ||
              !values.zoneId ||
              values.hazards.length === 0 ||
              !values.workDate ||
              previewWindow.sameStartAndEnd
            }
            onClick={onSave}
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