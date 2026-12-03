import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import type { IssuePermitState } from '../services';
import type { PermitFormValues } from './PermitScopeEditor';
import { buildUtcWindow, formatUtcWindow, splitIsoToDateAndTime } from './timeUtils';

export interface ActionFeedback {
  appearance: 'success' | 'warning' | 'error';
  title: string;
  body: string;
}

const DEFAULT_FORM: PermitFormValues = {
  zoneId: '',
  hazards: [],
  workDate: '',
  startHHMM: '10:00',
  endHHMM: '12:00',
  team: 'Operations Crew',
  allowSameTimeAsFullDay: false,
};

export function useIssuePermitController() {
  const [state, setState] = useState<IssuePermitState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [form, setForm] = useState<PermitFormValues>(DEFAULT_FORM);
  const [completedChecklistIds, setCompletedChecklistIds] = useState<string[]>([]);
  const [supervisorSignOff, setSupervisorSignOff] = useState(false);
  const [supervisorName, setSupervisorName] = useState('');
  const [mitigationNotes, setMitigationNotes] = useState('');
  const [allowSelfApprovalOverride, setAllowSelfApprovalOverride] = useState(false);
  const [showEditor, setShowEditor] = useState(false);

  const hydrateFormFromState = useCallback((next: IssuePermitState) => {
    const source = next.permit ?? next.suggestedDraft;
    const startParts = splitIsoToDateAndTime(source.startTime);
    const endParts = splitIsoToDateAndTime(source.endTime);
    const startMs = Date.parse(source.startTime);
    const endMs = Date.parse(source.endTime);
    const isFullDay =
      startParts.time === endParts.time &&
      !Number.isNaN(startMs) &&
      !Number.isNaN(endMs) &&
      endMs > startMs &&
      endMs - startMs <= 24 * 60 * 60 * 1000;

    setForm({
      zoneId: source.zoneId,
      hazards: source.hazards,
      workDate: startParts.date,
      startHHMM: startParts.time,
      endHHMM: endParts.time,
      team: source.team || 'Operations Crew',
      allowSameTimeAsFullDay: isFullDay,
    });

    if (next.permit) {
      setCompletedChecklistIds(next.permit.completedChecklistIds ?? []);
      setSupervisorSignOff(Boolean(next.permit.supervisorSignOff));
      setSupervisorName(next.permit.supervisorName ?? '');
      setMitigationNotes(next.permit.mitigationNotes ?? '');
      setAllowSelfApprovalOverride(false);
      setShowEditor(false);
    } else {
      setCompletedChecklistIds([]);
      setSupervisorSignOff(false);
      setSupervisorName('');
      setMitigationNotes('');
      setAllowSelfApprovalOverride(false);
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

  const updateForm = useCallback((patch: Partial<PermitFormValues>) => {
    setForm((previous) => ({ ...previous, ...patch }));
  }, []);

  const handleSaveParameters = useCallback(
    async (useSuggestedDraft = false) => {
      if (!state) return;
      setBusyAction('save');
      setFeedback(null);
      setError(null);
      try {
        const draft = state.suggestedDraft;
        const windowObj = useSuggestedDraft
          ? { startTime: draft.startTime, endTime: draft.endTime }
          : buildUtcWindow(
              form.workDate,
              form.startHHMM,
              form.endHHMM,
              form.allowSameTimeAsFullDay,
            );

        const next = (await invoke('savePermitParameters', {
          zoneId: useSuggestedDraft ? draft.zoneId : form.zoneId,
          hazards: useSuggestedDraft ? draft.hazards : form.hazards,
          startTime: windowObj.startTime,
          endTime: windowObj.endTime,
          team: useSuggestedDraft ? draft.team : form.team,
          completedChecklistIds,
          supervisorSignOff,
          supervisorName,
          mitigationNotes,
        })) as IssuePermitState;

        setState(next);
        hydrateFormFromState(next);
        const simopsStatus = next.evaluation?.simopsStatus;
        setFeedback({
          appearance:
            simopsStatus === 'PROHIBITED' || simopsStatus === 'INVALID'
              ? 'error'
              : simopsStatus === 'RESTRICTED'
                ? 'warning'
                : 'success',
          title: `Permit parameters saved — SIMOPS verdict: ${
            next.evaluation?.decision ?? 'EVALUATED'
          }`,
          body:
            simopsStatus === 'INVALID'
              ? next.evaluation?.blockReasons.join(' ') ||
                'Resolve the permit validation errors before issuing.'
              : simopsStatus === 'PROHIBITED'
                ? 'Active SIMOPS collision detected. Review conflicting permits or apply a safe window below.'
                : simopsStatus === 'RESTRICTED'
                  ? 'Restricted SIMOPS overlap detected. Complete mitigation controls, supervisor sign-off, and checklist before issuing.'
                  : 'No SIMOPS pair conflicts detected. Complete mandatory pre-work checklist to approve and issue permit.',
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [
      state,
      form,
      completedChecklistIds,
      supervisorSignOff,
      supervisorName,
      mitigationNotes,
      hydrateFormFromState,
    ],
  );

  const handleApplySafeWindow = useCallback(
    async (startTime: string, endTime: string) => {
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
            body: `Updated shift window to ${formatUtcWindow(
              startTime,
              endTime,
            )}. Complete checklist and click Approve & Issue Permit.`,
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
    },
    [state, hydrateFormFromState],
  );

  const handleApprovePermit = useCallback(async () => {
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
        allowSelfApprovalOverride,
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
  }, [
    state,
    completedChecklistIds,
    supervisorSignOff,
    supervisorName,
    mitigationNotes,
    allowSelfApprovalOverride,
    hydrateFormFromState,
  ]);

  const handleCancelPermit = useCallback(async () => {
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
  }, [state, hydrateFormFromState]);

  const toggleChecklistItem = useCallback((id: string) => {
    setCompletedChecklistIds((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id],
    );
  }, []);

  return {
    state,
    loading,
    busyAction,
    error,
    feedback,
    form,
    completedChecklistIds,
    supervisorSignOff,
    supervisorName,
    mitigationNotes,
    allowSelfApprovalOverride,
    showEditor,
    setShowEditor,
    updateForm,
    setSupervisorSignOff,
    setSupervisorName,
    setMitigationNotes,
    setAllowSelfApprovalOverride,
    loadState,
    handleSaveParameters,
    handleApplySafeWindow,
    handleApprovePermit,
    handleCancelPermit,
    toggleChecklistItem,
  };
}