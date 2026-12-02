import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  DatePicker,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  TimePicker,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import type { HazardClass } from '../core';
import type { IssuePermitState } from '../services';

const HAZARD_LABELS: Record<HazardClass, string> = {
  HOT_WORK: 'Hot Work (Welding / Cutting / Sparks)',
  FLAMMABLE_LINE: 'Flammable Line (Purge / Hydrocarbon Opening)',
  CONFINED_SPACE: 'Confined Space Entry',
  ELECTRICAL_LOTO: 'Electrical LOTO (LV/MV/HV & Stored Energy)',
  OVERHEAD_CRANE: 'Overhead Crane / Suspended Load',
  PRESSURE_NDT: 'Pressure Testing / Radiography NDT',
};

const RELATION_LABELS: Record<string, string> = {
  SAME_ZONE: 'SAME ZONE',
  ADJACENT_ZONE: 'ADJACENT',
  VERTICAL_ABOVE: 'VERTICAL ABOVE',
  VERTICAL_BELOW: 'VERTICAL BELOW',
};

const ALL_HAZARD_OPTIONS = (Object.keys(HAZARD_LABELS) as HazardClass[]).map((value) => ({
  label: HAZARD_LABELS[value],
  value,
}));

const TIME_SLOTS = Array.from({ length: 48 }, (_, idx) => {
  const h = String(Math.floor(idx / 2)).padStart(2, '0');
  const m = idx % 2 === 0 ? '00' : '30';
  return `${h}:${m}`;
});

const cardStyle = xcss({
  backgroundColor: 'elevation.surface.sunken',
  padding: 'space.150',
  borderRadius: 'radius.small',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
});

const conflictItemStyle = xcss({
  backgroundColor: 'elevation.surface',
  padding: 'space.100',
  borderRadius: 'radius.small',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border.danger',
});

const restrictedItemStyle = xcss({
  backgroundColor: 'elevation.surface',
  padding: 'space.100',
  borderRadius: 'radius.small',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border.warning',
});

function splitIsoToDateAndTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return {
      date: now.toISOString().slice(0, 10),
      time: '10:00',
    };
  }
  return {
    date: d.toISOString().slice(0, 10),
    time: d.toISOString().slice(11, 16),
  };
}

function buildUtcWindow(
  dateStr: string,
  startHHMM: string,
  endHHMM: string,
): {
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  sameStartAndEnd: boolean;
  durationMinutes: number;
} {
  const startIso = `${dateStr}T${startHHMM}:00.000Z`;
  const startMs = Date.parse(startIso);
  let endIso = `${dateStr}T${endHHMM}:00.000Z`;
  let endMs = Date.parse(endIso);
  let crossesMidnight = false;
  const sameStartAndEnd = Boolean(startHHMM && endHHMM && startHHMM === endHHMM);

  if (!sameStartAndEnd && !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
    endMs += 24 * 60 * 60 * 1000;
    endIso = new Date(endMs).toISOString();
    crossesMidnight = true;
  }

  const durationMinutes =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? Math.round((endMs - startMs) / 60000)
      : 0;

  return { startTime: startIso, endTime: endIso, crossesMidnight, sameStartAndEnd, durationMinutes };
}

function formatUtcWindow(startIso: string, endIso: string): string {
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return `${startIso} – ${endIso}`;
  }
  const sDate = s.toISOString().slice(0, 10);
  const eDate = e.toISOString().slice(0, 10);
  const sTime = s.toISOString().slice(11, 16);
  const eTime = e.toISOString().slice(11, 16);
  return sDate === eDate
    ? `${sDate} ${sTime}–${eTime} UTC`
    : `${sDate} ${sTime} – ${eDate} ${eTime} UTC`;
}

function getDecisionLozengeAppearance(
  decision?: string,
): 'removed' | 'moved' | 'success' | 'default' {
  if (decision === 'PROHIBITED') return 'removed';
  if (decision === 'RESTRICTED') return 'moved';
  if (decision === 'CLEAR') return 'success';
  return 'default';
}

const App = () => {
  const [state, setState] = useState<IssuePermitState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    appearance: 'success' | 'warning' | 'error';
    title: string;
    body: string;
  } | null>(null);

  // Editable form state
  const [zoneId, setZoneId] = useState<string>('');
  const [hazards, setHazards] = useState<HazardClass[]>([]);
  const [workDate, setWorkDate] = useState<string>('');
  const [startHHMM, setStartHHMM] = useState<string>('10:00');
  const [endHHMM, setEndHHMM] = useState<string>('12:00');
  const [team, setTeam] = useState<string>('Operations Crew');
  const [completedChecklistIds, setCompletedChecklistIds] = useState<string[]>([]);
  const [supervisorSignOff, setSupervisorSignOff] = useState<boolean>(false);
  const [supervisorName, setSupervisorName] = useState<string>('');
  const [mitigationNotes, setMitigationNotes] = useState<string>('');
  const [showEditor, setShowEditor] = useState<boolean>(false);

  const hydrateFormFromState = useCallback((next: IssuePermitState) => {
    const source = next.permit ?? next.suggestedDraft;
    setZoneId(source.zoneId);
    setHazards(source.hazards);
    const startParts = splitIsoToDateAndTime(source.startTime);
    const endParts = splitIsoToDateAndTime(source.endTime);
    setWorkDate(startParts.date);
    setStartHHMM(startParts.time);
    setEndHHMM(endParts.time);
    setTeam(source.team || 'Operations Crew');

    if (next.permit) {
      setCompletedChecklistIds(next.permit.completedChecklistIds ?? []);
      setSupervisorSignOff(Boolean(next.permit.supervisorSignOff));
      setSupervisorName(next.permit.supervisorName ?? '');
      setMitigationNotes(next.permit.mitigationNotes ?? '');
      setShowEditor(false);
    } else {
      setCompletedChecklistIds([]);
      setSupervisorSignOff(false);
      setSupervisorName('');
      setMitigationNotes('');
      setShowEditor(true);
    }
  }, []);

  const loadState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = (await invoke('getIssuePermitState')) as IssuePermitState;
      setState(result);
      hydrateFormFromState(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [hydrateFormFromState]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const zoneOptions = useMemo(() => {
    if (!state) return [];
    return state.facility.zones.map((z) => ({
      label: `${z.name} [${z.level}]`,
      value: z.id,
    }));
  }, [state]);

  const handleSaveParameters = async (useSuggestedDraft = false) => {
    if (!state) return;
    setBusyAction('save');
    setFeedback(null);
    setError(null);
    try {
      const draft = state.suggestedDraft;
      const windowObj = useSuggestedDraft
        ? { startTime: draft.startTime, endTime: draft.endTime }
        : buildUtcWindow(workDate, startHHMM, endHHMM);

      const next = (await invoke('savePermitParameters', {
        zoneId: useSuggestedDraft ? draft.zoneId : zoneId,
        hazards: useSuggestedDraft ? draft.hazards : hazards,
        startTime: windowObj.startTime,
        endTime: windowObj.endTime,
        team: useSuggestedDraft ? draft.team : team,
        completedChecklistIds,
        supervisorSignOff,
        supervisorName,
        mitigationNotes,
      })) as IssuePermitState;

      setState(next);
      hydrateFormFromState(next);
      setFeedback({
        appearance:
          next.evaluation?.simopsStatus === 'PROHIBITED'
            ? 'error'
            : next.evaluation?.simopsStatus === 'RESTRICTED'
              ? 'warning'
              : 'success',
        title: `Permit parameters saved — SIMOPS verdict: ${next.evaluation?.decision ?? 'EVALUATED'}`,
        body:
          next.evaluation?.simopsStatus === 'PROHIBITED'
            ? 'Active SIMOPS collision detected. Review conflicting permits or apply a safe window below.'
            : next.evaluation?.simopsStatus === 'RESTRICTED'
              ? 'Restricted SIMOPS overlap detected. Complete mitigation controls, supervisor sign-off, and checklist before issuing.'
              : 'No SIMOPS conflicts detected. Complete pre-work checklist to approve and issue permit.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplySafeWindow = async (startTime: string, endTime: string) => {
    if (!state) return;
    setBusyAction(`window:${startTime}`);
    setFeedback(null);
    setError(null);
    try {
      const next = (await invoke('applySafeWindow', {
        startTime,
        endTime,
      })) as IssuePermitState & { rescheduled: boolean; rejectionReason?: string };

      setState(next);
      hydrateFormFromState(next);
      if (next.rescheduled) {
        setFeedback({
          appearance: 'success',
          title: 'Rescheduled to verified safe window',
          body: `Updated shift window to ${formatUtcWindow(startTime, endTime)}. Complete checklist and click Approve & Issue Permit.`,
        });
      } else {
        setFeedback({
          appearance: 'error',
          title: 'Safe window no longer available',
          body: next.rejectionReason ?? 'Another permit changed concurrently. Refreshing options.',
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApprovePermit = async () => {
    if (!state) return;
    setBusyAction('approve');
    setFeedback(null);
    setError(null);
    try {
      const next = (await invoke('approveAndIssuePermit', {
        completedChecklistIds,
        supervisorSignOff,
        supervisorName,
        mitigationNotes,
      })) as IssuePermitState & { approved: boolean };

      setState(next);
      hydrateFormFromState(next);
      if (next.approved) {
        setFeedback(
          next.lastSync?.warning
            ? {
                appearance: 'warning',
                title: 'Permit-to-Work ISSUED (Partial Jira Sync Warning)',
                body: `Permit issued in SafeGate KVS, but Jira sync reported: ${next.lastSync.warning}`,
              }
            : {
                appearance: 'success',
                title: 'Permit-to-Work ISSUED',
                body: 'SafeGate synced ptw-issued label, structured workflow property, and safety audit comment to Jira.',
              },
        );
      } else {
        setFeedback({
          appearance: 'error',
          title: 'Permit Issuance Blocked by Deterministic Gate',
          body: next.evaluation?.blockReasons.join(' ') || 'Safety requirements not met.',
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelPermit = async () => {
    if (!state) return;
    setBusyAction('cancel');
    setFeedback(null);
    setError(null);
    try {
      const next = (await invoke('cancelPermit', {
        reason: 'Cancelled by Permit Coordinator in SafeGate Issue Panel.',
      })) as IssuePermitState;
      setState(next);
      hydrateFormFromState(next);
      setFeedback({
        appearance: 'warning',
        title: 'Permit Cancelled / Revoked',
        body: 'Zone and time window have been released for other simultaneous operations.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const toggleChecklistItem = (id: string) => {
    setCompletedChecklistIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>Loading SafeGate SIMOPS deterministic engine...</Text>
      </Inline>
    );
  }

  if (error && !state) {
    return (
      <SectionMessage appearance="error" title="SafeGate SIMOPS error">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }

  if (!state) {
    return null;
  }

  const evaluation = state.evaluation;
  const permit = state.permit;
  const requiredChecklist = evaluation?.requiredChecklist ?? [];
  const allChecklistDone =
    requiredChecklist.length > 0 &&
    requiredChecklist.every((item) => completedChecklistIds.includes(item.id));
  const restrictedReady =
    evaluation?.simopsStatus !== 'RESTRICTED' ||
    (supervisorSignOff &&
      supervisorName.trim().length > 0 &&
      mitigationNotes.trim().length > 0);
  const isPermitExpired =
    Boolean(permit?.endTime) &&
    Number.isFinite(Date.parse(permit!.endTime)) &&
    Date.parse(permit!.endTime) <= Date.now();
  const canClickApprove =
    Boolean(permit) &&
    permit?.status !== 'ISSUED' &&
    permit?.status !== 'CANCELLED' &&
    permit?.status !== 'EXPIRED' &&
    !isPermitExpired &&
    evaluation?.simopsStatus !== 'PROHIBITED' &&
    evaluation?.simopsStatus !== 'INVALID' &&
    allChecklistDone &&
    restrictedReady;

  const selectedZoneOption = zoneOptions.find((o) => o.value === zoneId);
  const selectedHazardOptions = ALL_HAZARD_OPTIONS.filter((o) => hazards.includes(o.value));
  const previewWindow = buildUtcWindow(workDate, startHHMM, endHHMM);
  const hasHotWorkWithShortBuffer =
    (permit?.hazards.includes('HOT_WORK') || hazards.includes('HOT_WORK')) &&
    state.settings.bufferMinutes < 60;

  return (
    <Stack space="space.200">
      {/* Header Status Bar */}
      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center" shouldWrap rowSpace="space.050">
          <Heading as="h3">SafeGate SIMOPS</Heading>
          <Button
            appearance="subtle"
            spacing="compact"
            onClick={() => void loadState()}
            isDisabled={busyAction !== null}
          >
            Refresh
          </Button>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
          <Lozenge
            maxWidth="100%"
            appearance={
              state.isConfigured
                ? getDecisionLozengeAppearance(evaluation?.decision)
                : 'default'
            }
          >
            {state.isConfigured ? `SIMOPS: ${evaluation?.decision ?? 'PENDING'}` : 'NOT CONFIGURED'}
          </Lozenge>
          {permit && (
            <Lozenge
              maxWidth="100%"
              appearance={
                permit.status === 'ISSUED'
                  ? 'success'
                  : permit.status === 'CANCELLED'
                    ? 'default'
                    : 'inprogress'
              }
            >
              {`PTW: ${permit.status}`}
            </Lozenge>
          )}
        </Inline>
      </Stack>

      <Text size="small" color="color.text.subtlest">
        {`${state.facility.name} · ${state.settings.bufferMinutes} min minimum inter-permit separation buffer · ${state.totalProjectPermits} project permit(s) tracked`}
      </Text>

      {hasHotWorkWithShortBuffer && (
        <SectionMessage appearance="warning" title="NFPA 51B Post-Hot-Work Fire-Watch Advisory">
          <Text size="small">
            {`Active site buffer is ${state.settings.bufferMinutes} min (OSHA 29 CFR 1910.252(a)(2)(iii) federal minimum). NFPA 51B (2019/2024) specifies a 60-min post-hot-work fire watch — increase Safety Buffer Policy to 60 min in Control Room if NFPA 51B governs this facility.`}
          </Text>
        </SectionMessage>
      )}

      {/* Error / Action Feedback */}
      {error && (
        <SectionMessage appearance="error" title="Operation failed">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      {feedback && (
        <SectionMessage appearance={feedback.appearance} title={feedback.title}>
          <Text>{feedback.body}</Text>
        </SectionMessage>
      )}

      {/* Governance Drift Alert (when Jira issue moved manually without ISSUED permit) */}
      {state.governanceWarning && (
        <SectionMessage appearance="error" title="Jira Workflow Governance Alert">
          <Text>{state.governanceWarning}</Text>
        </SectionMessage>
      )}

      {/* Zero-Config Quick-Start Banner for Unconfigured Tickets */}
      {!state.isConfigured && (
        <SectionMessage appearance="information" title="Register Permit-to-Work (Zero-Config)">
          <Stack space="space.100">
            <Text>{state.suggestedDraft.reason}</Text>
            {state.suggestedDraft.hazards.length > 0 && (
              <>
                <Text size="small">
                  {`Suggested: ${state.suggestedDraft.zoneId} · ${state.suggestedDraft.hazards.join(', ')} · ${formatUtcWindow(state.suggestedDraft.startTime, state.suggestedDraft.endTime)}`}
                </Text>
                <Inline space="space.100">
                  <LoadingButton
                    appearance="primary"
                    isLoading={busyAction === 'save'}
                    isDisabled={busyAction !== null}
                    onClick={() => void handleSaveParameters(true)}
                  >
                    Confirm Suggested Permit & Evaluate SIMOPS
                  </LoadingButton>
                </Inline>
              </>
            )}
          </Stack>
        </SectionMessage>
      )}

      {/* Live SIMOPS Verdict & Conflicts */}
      {state.isConfigured && evaluation && permit && (
        <Stack space="space.150">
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
                {evaluation.conflicts.map((conflict) => (
                  <Box key={`${conflict.conflictingIssueKey}-${conflict.candidateHazard}`} xcss={conflictItemStyle}>
                    <Stack space="space.050">
                      <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                        <Link href={`/browse/${conflict.conflictingIssueKey}`} openNewTab>
                          {conflict.conflictingIssueKey}
                        </Link>
                        <Lozenge maxWidth="100%" appearance="removed">{conflict.severity}</Lozenge>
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
                {evaluation.conflicts.map((conflict) => (
                  <Box key={`${conflict.conflictingIssueKey}-${conflict.candidateHazard}`} xcss={restrictedItemStyle}>
                    <Stack space="space.050">
                      <Inline space="space.100" alignBlock="center" shouldWrap rowSpace="space.050">
                        <Link href={`/browse/${conflict.conflictingIssueKey}`} openNewTab>
                          {conflict.conflictingIssueKey}
                        </Link>
                        <Lozenge maxWidth="100%" appearance="moved">{conflict.severity}</Lozenge>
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

          {evaluation.simopsStatus === 'CLEAR' && permit.status !== 'CANCELLED' && (
            <SectionMessage
              appearance="success"
              title={
                permit.status === 'ISSUED'
                  ? 'Permit ISSUED — Spatial-Temporal Safety Verified'
                  : 'SIMOPS Clear — Ready for Pre-Work Checklist & Issuance'
              }
            >
              <Text>
                {`Zero conflicting permits found in ${permit.zoneId} or connected adjacent/vertical zones within the ${evaluation.bufferMinutesApplied}-minute safety buffer.`}
              </Text>
            </SectionMessage>
          )}

          {/* Deterministic Safe Window Suggestions */}
          {state.safeWindows.length > 0 && permit.status !== 'CANCELLED' && (
            <Box xcss={cardStyle}>
              <Stack space="space.100">
                <Heading as="h4">Verified Conflict-Free Windows (1-Click Reschedule)</Heading>
                <Text size="small" color="color.text.subtlest">
                  Computed deterministically across target, adjacent, and vertical zones with buffer.
                </Text>
                {state.safeWindows.map((slot) => (
                  <Inline
                    key={slot.startTime}
                    spread="space-between"
                    alignBlock="center"
                    shouldWrap
                    rowSpace="space.100"
                  >
                    <Text>{formatUtcWindow(slot.startTime, slot.endTime)}</Text>
                    <LoadingButton
                      appearance="primary"
                      spacing="compact"
                      isLoading={busyAction === `window:${slot.startTime}`}
                      isDisabled={busyAction !== null}
                      onClick={() => void handleApplySafeWindow(slot.startTime, slot.endTime)}
                    >
                      Apply Safe Window
                    </LoadingButton>
                  </Inline>
                ))}
              </Stack>
            </Box>
          )}

          {/* Current Permit Summary + Edit Toggle */}
          <Box xcss={cardStyle}>
            <Stack space="space.100">
              <Inline spread="space-between" alignBlock="center" shouldWrap rowSpace="space.050">
                <Heading as="h4">Permit Parameters</Heading>
                <Button
                  appearance="subtle"
                  spacing="compact"
                  onClick={() => setShowEditor((prev) => !prev)}
                >
                  {showEditor ? 'Hide Editor' : 'Edit Parameters'}
                </Button>
              </Inline>
              <Text size="small">
                {`Zone: ${state.facility.zones.find((z) => z.id === permit.zoneId)?.name ?? permit.zoneId}`}
              </Text>
              <Text size="small">
                {`Hazards: ${permit.hazards.map((h) => HAZARD_LABELS[h] ?? h).join(' · ')}`}
              </Text>
              <Text size="small">
                {`Window: ${formatUtcWindow(permit.startTime, permit.endTime)} · Crew: ${permit.team ?? 'Operations Crew'}`}
              </Text>
            </Stack>
          </Box>
        </Stack>
      )}

      {/* Permit Parameters Editor */}
      {showEditor && (
        <Box xcss={cardStyle}>
          <Stack space="space.150">
            <Heading as="h4">
              {state.isConfigured ? 'Edit Permit Scope' : 'Configure Permit Scope'}
            </Heading>

            <Stack space="space.050">
              <Label labelFor="sg-zone">Facility Zone</Label>
              <Select
                inputId="sg-zone"
                options={zoneOptions}
                value={selectedZoneOption}
                onChange={(opt) => {
                  const chosen = opt as { value?: string } | null;
                  if (chosen?.value) setZoneId(chosen.value);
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
                onChange={(opts) => {
                  const list = Array.isArray(opts)
                    ? (opts as Array<{ value: HazardClass }>).map((item) => item.value)
                    : [];
                  setHazards(list);
                }}
              />
            </Stack>

            <Stack space="space.050">
              <Label labelFor="sg-date">Shift Date (UTC)</Label>
              <DatePicker
                id="sg-date"
                value={workDate}
                onChange={(val) => setWorkDate(val)}
              />
            </Stack>

            <Inline space="space.150" rowSpace="space.100" alignBlock="end" shouldWrap>
              <Stack space="space.050">
                <Label labelFor="sg-start">Start (UTC)</Label>
                <TimePicker
                  id="sg-start"
                  value={startHHMM}
                  times={TIME_SLOTS}
                  timeFormat="HH:mm"
                  onChange={(val) => setStartHHMM(val)}
                />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="sg-end">End (UTC)</Label>
                <TimePicker
                  id="sg-end"
                  value={endHHMM}
                  times={TIME_SLOTS}
                  timeFormat="HH:mm"
                  onChange={(val) => setEndHHMM(val)}
                />
              </Stack>
            </Inline>
            {previewWindow.sameStartAndEnd && (
              <SectionMessage appearance="error" title="Invalid Zero-Length Shift Window">
                <Text size="small">
                  Start (UTC) and End (UTC) cannot be identical. Select distinct start and end times (single-shift permits should not exceed 12 hours without handover revalidation).
                </Text>
              </SectionMessage>
            )}
            {previewWindow.crossesMidnight && !previewWindow.sameStartAndEnd && (
              <HelperMessage>
                End time is earlier than start time — automatically scheduled across UTC midnight (+1 day).
              </HelperMessage>
            )}
            {previewWindow.durationMinutes > 12 * 60 && !previewWindow.sameStartAndEnd && (
              <SectionMessage appearance="warning" title="Extended Shift Handover Revalidation (> 12h)">
                <Text size="small">
                  {`Selected window spans ${(previewWindow.durationMinutes / 60).toFixed(1)} hours. Per UK HSE HSG250 & IOGP Report 577, permits exceeding a 12-hour shift require formal oncoming Shift Supervisor handover revalidation.`}
                </Text>
              </SectionMessage>
            )}

            <Stack space="space.050">
              <Label labelFor="sg-team">Crew / Team</Label>
              <Textfield
                id="sg-team"
                value={team}
                onChange={(e) => setTeam(e.target.value)}
                placeholder="e.g., Mechanical Maintenance"
              />
            </Stack>

            <Inline space="space.100" rowSpace="space.100" shouldWrap>
              <LoadingButton
                appearance="primary"
                isLoading={busyAction === 'save'}
                isDisabled={
                  busyAction !== null ||
                  !zoneId ||
                  hazards.length === 0 ||
                  !workDate ||
                  previewWindow.sameStartAndEnd
                }
                onClick={() => void handleSaveParameters(false)}
              >
                Save & Evaluate SIMOPS
              </LoadingButton>
              {state.isConfigured && (
                <Button appearance="subtle" onClick={() => setShowEditor(false)}>
                  Cancel
                </Button>
              )}
            </Inline>
          </Stack>
        </Box>
      )}

      {/* Mandatory Pre-Work Safety Gate Checklist & Issuance */}
      {state.isConfigured && permit && evaluation && permit.status !== 'CANCELLED' && (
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
                  onChange={() => toggleChecklistItem(item.id)}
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
                  onChange={(e) => setMitigationNotes(e.target.value)}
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
                    onChange={(e) => setSupervisorName(e.target.value)}
                  />
                </Stack>
                <Checkbox
                  name="sg-supervisor-signoff"
                  label="Shift Supervisor sign-off confirmed for RESTRICTED simultaneous operations"
                  isChecked={supervisorSignOff}
                  isDisabled={permit.status === 'ISSUED' || busyAction !== null}
                  onChange={() => setSupervisorSignOff((prev) => !prev)}
                />
              </Stack>
            )}

            <Inline space="space.100" rowSpace="space.100" alignBlock="center" shouldWrap>
              <LoadingButton
                appearance="primary"
                isLoading={busyAction === 'approve'}
                isDisabled={!canClickApprove || busyAction !== null}
                onClick={() => void handleApprovePermit()}
              >
                {permit.status === 'ISSUED' ? 'Permit Issued' : 'Approve & Issue Permit'}
              </LoadingButton>

              <LoadingButton
                appearance="danger"
                isLoading={busyAction === 'cancel'}
                isDisabled={busyAction !== null}
                onClick={() => void handleCancelPermit()}
              >
                Revoke / Cancel Permit
              </LoadingButton>
            </Inline>

            {!canClickApprove && permit.status !== 'ISSUED' && (
              <Text size="small" color="color.text.subtlest">
                {permit.status === 'EXPIRED' || isPermitExpired
                  ? 'This permit window has expired. Update the schedule to a future UTC window and re-save before issuing.'
                  : evaluation.simopsStatus === 'PROHIBITED'
                    ? 'Hard safety block: PROHIBITED collisions cannot be overridden. Apply a safe window first.'
                    : !allChecklistDone
                      ? 'Complete every mandatory pre-work checklist item to enable permit issuance.'
                      : 'Document mitigation controls, enter the authorizing Shift Supervisor name, and confirm sign-off to enable issuance.'}
              </Text>
            )}
          </Stack>
        </Box>
      )}

      {/* Decision-Support Disclaimer */}
      <Text size="small" color="color.text.subtlest">
        SafeGate SIMOPS is a deterministic decision-support conflict checker (demonstration rules inspired by OSHA 29 CFR 1910.252(a)(2)(iii), 1910.146, 1910.147, NFPA 51B, IOGP Report 577 &amp; ISO 45001:2018 Clauses 6.1.2/8.1 operational control framing; default 30-min OSHA baseline buffer, configurable to 60 min for NFPA 51B in Control Room). It complements, and does not replace, certified physical LOTO and on-site gas testing.
      </Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
