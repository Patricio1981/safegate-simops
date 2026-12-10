import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, view } from '@forge/bridge';
import type { IssuePermitState } from '../services';
import type { PermitFormValues } from './PermitScopeEditor';
import {
  cleanBridgeErrorMessage,
  formatUtcWindow,
  splitIsoToDateAndTime,
} from './timeUtils';
import { buildBaseScope, buildPermitScopePayload, buildSaveFeedback } from './savePayload';
import { gasRecordFeedback } from './gasReadingForm';
import { createLatestWinsSaver } from './latestWinsSaver';
import { shouldRefreshAfterLabelFix } from './panelStatus';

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
  team: '',
  allowSameTimeAsFullDay: false,
};

export function useIssuePermitController() {
  const [state, setState] = useState<IssuePermitState | null>(null);
  // A second click arrives before React re-renders the disabled buttons (E2E 7 Dec, E1/E11):
  // one permit action at a time.
  const actionInFlight = useRef(false);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Gas-recording errors are shown next to the Record button, not at the top of the panel (E12).
  const [gasError, setGasError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [form, setForm] = useState<PermitFormValues>(DEFAULT_FORM);
  const [completedChecklistIds, setCompletedChecklistIds] = useState<string[]>([]);
  const [supervisorSignOff, setSupervisorSignOff] = useState(false);
  const [supervisorName, setSupervisorName] = useState('');
  const [mitigationNotes, setMitigationNotes] = useState('');
  const [isolationReference, setIsolationReference] = useState('');
  const [labelSyncFailed, setLabelSyncFailed] = useState(false);
  const [allowSelfApprovalOverride, setAllowSelfApprovalOverride] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showJiraReloadHint, setShowJiraReloadHint] = useState(false);

  // F-20: ticks are saved one request at a time, newest value last, so a tick clicked while
  // the previous one is still saving is never lost or overwritten by an older answer.
  const checklistIdsRef = useRef<string[]>([]);
  useEffect(() => {
    checklistIdsRef.current = completedChecklistIds;
  }, [completedChecklistIds]);
  const checklistSaverRef = useRef(
    createLatestWinsSaver<{ ids: string[]; baseScope: ReturnType<typeof buildBaseScope> }, unknown>(
      // Review R1: each tick carries the scope it was made on; the server ignores ticks of a
      // scope that is no longer the stored one.
      ({ ids, baseScope }) =>
        invoke('saveChecklistProgress', { completedChecklistIds: ids, baseScope }),
      (updated) => {
        if (updated && typeof updated === 'object') {
          setState(updated as IssuePermitState);
        }
      },
      () => {
        // Keep the on-screen selection; it is also submitted on Save / Approve.
      },
      { debounceMs: 450 },
    ),
  );

  const tryRefreshJiraView = useCallback(() => {
    void view
      .refresh()
      .then(() => {
        setShowJiraReloadHint(false);
      })
      .catch(() => {
        setShowJiraReloadHint(true);
      });
  }, []);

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
      team: source.team ?? '',
      allowSameTimeAsFullDay: isFullDay,
    });

    if (next.permit) {
      setCompletedChecklistIds(next.permit.completedChecklistIds ?? []);
      setSupervisorSignOff(Boolean(next.permit.supervisorSignOff));
      setSupervisorName(next.permit.supervisorName ?? '');
      setMitigationNotes(next.permit.mitigationNotes ?? '');
      setIsolationReference(next.permit.isolationReference ?? '');
      setAllowSelfApprovalOverride(false);
      setShowEditor(false);
    } else {
      setCompletedChecklistIds([]);
      setSupervisorSignOff(false);
      setSupervisorName('');
      setMitigationNotes('');
      setIsolationReference('');
      setAllowSelfApprovalOverride(false);
      setShowEditor(true);
    }
    // F1: Jira labels are written as the current user; tell them when that failed.
    setLabelSyncFailed(next.lastSync ? next.lastSync.labelsSynced === false : false);
  }, []);

  const loadState = useCallback(async (options: { userRefresh?: boolean } = {}) => {
    checklistSaverRef.current.cancel();
    setLoading(true);
    setError(null);
    try {
      const result = (await invoke('getIssuePermitState')) as IssuePermitState;
      setState(result);
      hydrateFormFromState(result);
      // The Jira panel reloads after a save (view.refresh); restore the result message it just
      // cleared. Otherwise (and always on a manual Refresh) drop any earlier banner so it never
      // contradicts the fresh state below it (F-15).
      setFeedback(
        result.recentSave && !options.userRefresh ? buildSaveFeedback(result) : null,
      );
      // F-12: this load corrected stale SafeGate labels; refresh the issue view once so the
      // sidebar labels match the panel (the next load finds them in sync, so no loop).
      if (result.labelsReconciledOnLoad && shouldRefreshAfterLabelFix(result.issueKey)) {
        tryRefreshJiraView();
      }
    } catch (err) {
      setError(cleanBridgeErrorMessage(err, 'Unable to load SafeGate permit state.'));
    } finally {
      setLoading(false);
    }
  }, [hydrateFormFromState, tryRefreshJiraView]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const updateForm = useCallback((patch: Partial<PermitFormValues>) => {
    setForm((previous) => ({ ...previous, ...patch }));
  }, []);

  const handleSaveParameters = useCallback(
    async (useSuggestedDraft = false, overrides: Partial<PermitFormValues> = {}) => {
      if (!state || actionInFlight.current) return;
      actionInFlight.current = true;
      checklistSaverRef.current.cancel();
      setBusyAction('save');
      setFeedback(null);
      setError(null);
      try {
        const scope = buildPermitScopePayload(
          form,
          state.suggestedDraft,
          useSuggestedDraft,
          overrides,
        );

        const next = (await invoke('savePermitParameters', {
          ...scope,
          completedChecklistIds,
          supervisorSignOff,
          supervisorName,
          mitigationNotes,
          isolationReference,
          baseScope: buildBaseScope(state.permit),
        })) as IssuePermitState;

        setState(next);
        hydrateFormFromState(next);
        tryRefreshJiraView();
        setFeedback(buildSaveFeedback(next));
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to save permit parameters.'));
      } finally {
        actionInFlight.current = false;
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
      isolationReference,
      hydrateFormFromState,
      tryRefreshJiraView,
    ],
  );

  const handleApplySafeWindow = useCallback(
    async (startTime: string, endTime: string) => {
      if (!state || actionInFlight.current) return;
      actionInFlight.current = true;
      checklistSaverRef.current.cancel();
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
          tryRefreshJiraView();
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
        setError(cleanBridgeErrorMessage(err, 'Failed to apply safe window.'));
      } finally {
        actionInFlight.current = false;
        setBusyAction(null);
      }
    },
    [state, hydrateFormFromState, tryRefreshJiraView],
  );

  const handleApprovePermit = useCallback(async () => {
    if (!state || actionInFlight.current) return;
    actionInFlight.current = true;
    checklistSaverRef.current.cancel();
    setBusyAction('approve');
    setFeedback(null);
    setError(null);
    try {
      const next = (await invoke('approveAndIssuePermit', {
        completedChecklistIds,
        supervisorSignOff,
        supervisorName,
        mitigationNotes,
        isolationReference,
        allowSelfApprovalOverride,
      })) as IssuePermitState & { approved: boolean };

      setState(next);
      hydrateFormFromState(next);
      if (next.approved) {
        tryRefreshJiraView();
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
      setError(cleanBridgeErrorMessage(err, 'Failed to issue permit.'));
    } finally {
      actionInFlight.current = false;
      setBusyAction(null);
    }
  }, [
    state,
    completedChecklistIds,
    supervisorSignOff,
    supervisorName,
    mitigationNotes,
    isolationReference,
    allowSelfApprovalOverride,
    hydrateFormFromState,
    tryRefreshJiraView,
  ]);

  const handleCancelPermit = useCallback(
    async (customReason?: string) => {
      if (!state || actionInFlight.current) return;
      actionInFlight.current = true;
      checklistSaverRef.current.cancel();
      setBusyAction('cancel');
      setFeedback(null);
      setError(null);
      try {
        const trimmedReason =
          typeof customReason === 'string' && customReason.trim().length > 0
            ? customReason.trim()
            : 'Cancelled by Permit Coordinator in SafeGate Issue Panel.';
        const next = (await invoke('cancelPermit', {
          reason: trimmedReason,
        })) as IssuePermitState;
        setState(next);
        hydrateFormFromState(next);
        tryRefreshJiraView();
        setFeedback({
          appearance: 'warning',
          title: 'Permit Cancelled / Revoked',
          body: 'Zone and time window have been released for other simultaneous operations.',
        });
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to cancel permit.'));
      } finally {
        actionInFlight.current = false;
        setBusyAction(null);
      }
    },
    [state, hydrateFormFromState, tryRefreshJiraView],
  );

  const handleRecordGasReading = useCallback(
    async (reading: Record<string, unknown>): Promise<boolean> => {
      if (!state || actionInFlight.current) return false;
      actionInFlight.current = true;
      setBusyAction('gas');
      setFeedback(null);
      setError(null);
      setGasError(null);
      try {
        const res = (await invoke('recordGasReading', { reading })) as
          | IssuePermitState
          | { rejected: true; message: string };
        if ('rejected' in res && res.rejected) {
          setGasError(res.message);
          return false;
        }
        const next = res as IssuePermitState;
        const wasIssued = state.permit?.status === 'ISSUED';
        setState(next);
        if (wasIssued && next.permit?.status === 'PENDING') {
          // F-01 (v3.9.0): an out-of-limits test revoked the issued permit.
          hydrateFormFromState(next);
          tryRefreshJiraView();
          setFeedback({
            appearance: 'error',
            title: 'Permit REVOKED: atmosphere outside limits',
            body: `Stop work and make the area safe. ${next.gasEvaluation?.blockReasons.join(' ') ?? ''} The permit is back to PENDING and must be re-issued after a new in-limit test.`,
          });
        } else {
          setFeedback(gasRecordFeedback(next.gasEvaluation));
        }
        return true;
      } catch (err) {
        setGasError(cleanBridgeErrorMessage(err, 'Failed to record the atmospheric test.'));
        return false;
      } finally {
        actionInFlight.current = false;
        setBusyAction(null);
      }
    },
    [state, hydrateFormFromState, tryRefreshJiraView],
  );

  /** F-08 (v3.9.0): the signed-in user signs off as Shift Supervisor (server checks who it is). */
  const handleSupervisorSignOff = useCallback(async () => {
    if (!state || actionInFlight.current) return;
    actionInFlight.current = true;
    setBusyAction('supervisor');
    setFeedback(null);
    setError(null);
    try {
      const next = (await invoke('signOffAsSupervisor', { mitigationNotes })) as IssuePermitState;
      setState(next);
      hydrateFormFromState(next);
      tryRefreshJiraView();
      setFeedback({
        appearance: 'success',
        title: 'Shift Supervisor sign-off recorded',
        body: `Signed off by ${next.permit?.supervisorName ?? 'you'} in Jira. A different Jira user issues the permit.`,
      });
    } catch (err) {
      setError(cleanBridgeErrorMessage(err, 'Failed to record the Shift Supervisor sign-off.'));
    } finally {
      actionInFlight.current = false;
      setBusyAction(null);
    }
  }, [state, mitigationNotes, hydrateFormFromState, tryRefreshJiraView]);

  const handleNotifyIssuingAuthority = useCallback(
    async (issuingAuthorityAccountId: string): Promise<boolean> => {
      if (!state || actionInFlight.current) return false;
      actionInFlight.current = true;
      setBusyAction('notify');
      setFeedback(null);
      setError(null);
      try {
        const next = (await invoke('notifyIssuingAuthority', {
          issuingAuthorityAccountId,
        })) as IssuePermitState;
        setState(next);
        setFeedback({
          appearance: 'success',
          title: 'Issuing Authority notified',
          body: 'SafeGate added a Jira comment that mentions them. Jira sends the notification.',
        });
        return true;
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to notify the Issuing Authority.'));
        return false;
      } finally {
        actionInFlight.current = false;
        setBusyAction(null);
      }
    },
    [state],
  );

  const handleClosePermit = useCallback(
    async (note: string) => {
      if (!state || actionInFlight.current) return;
      actionInFlight.current = true;
      checklistSaverRef.current.cancel();
      setBusyAction('close');
      setFeedback(null);
      setError(null);
      try {
        const next = (await invoke('closePermit', { note })) as IssuePermitState;
        setState(next);
        hydrateFormFromState(next);
        tryRefreshJiraView();
        setFeedback({
          appearance: 'success',
          title: 'Permit closed: work completed',
          body: 'The hand-back is recorded in a Jira audit comment. The zone is released; after hot work it stays blocked for the safety buffer as a fire watch.',
        });
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to close the permit.'));
      } finally {
        actionInFlight.current = false;
        setBusyAction(null);
      }
    },
    [state, hydrateFormFromState, tryRefreshJiraView],
  );

  const toggleChecklistItem = useCallback(
    (id: string) => {
      const previous = checklistIdsRef.current;
      const nextIds = previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous, id];
      checklistIdsRef.current = nextIds;
      setCompletedChecklistIds(nextIds);
      if (state?.permit && (state.permit.status === 'PENDING' || state.permit.status === 'DRAFT')) {
        checklistSaverRef.current.push({ ids: nextIds, baseScope: buildBaseScope(state.permit) });
      }
    },
    [state],
  );

  const handleCloneCancelledPermit = useCallback(() => {
    if (!state?.permit) return;
    // Use the conflict-free window computed by the server (E14). Without one, keep the next
    // full hour but say clearly that it may collide, so the user picks another window.
    const proposed = state.safeWindows[0];
    const nextStart = proposed ? new Date(proposed.startTime) : new Date();
    if (!proposed) {
      nextStart.setUTCMinutes(0, 0, 0);
      nextStart.setUTCHours(nextStart.getUTCHours() + 1);
    }
    const nextEnd = proposed
      ? new Date(proposed.endTime)
      : new Date(nextStart.getTime() + 2 * 60 * 60 * 1000);
    const workDate = nextStart.toISOString().slice(0, 10);
    const startHHMM = nextStart.toISOString().slice(11, 16);
    const endHHMM = nextEnd.toISOString().slice(11, 16);
    setForm({
      zoneId: state.permit.zoneId,
      hazards: [...state.permit.hazards],
      workDate,
      startHHMM,
      endHHMM,
      team: state.permit.team ?? '',
      allowSameTimeAsFullDay: false,
    });
    setCompletedChecklistIds([]);
    setSupervisorSignOff(false);
    setSupervisorName('');
    setMitigationNotes('');
    setIsolationReference('');
    setAllowSelfApprovalOverride(false);
    setFeedback({
      appearance: 'warning',
      title: 'Cloned from cancelled permit',
      body: proposed
        ? 'Zone, hazards, and crew copied. The shift window is the first conflict-free slot found in UTC. Review it and click Save & Evaluate SIMOPS.'
        : 'Zone, hazards, and crew copied. No conflict-free slot was found from the next hour, so choose a shift window and click Save & Evaluate SIMOPS.',
    });
    setShowEditor(true);
  }, [state]);

  return {
    state,
    loading,
    busyAction,
    error,
    gasError,
    feedback,
    form,
    completedChecklistIds,
    supervisorSignOff,
    supervisorName,
    mitigationNotes,
    isolationReference,
    labelSyncFailed,
    allowSelfApprovalOverride,
    showEditor,
    showJiraReloadHint,
    setShowEditor,
    updateForm,
    setSupervisorSignOff,
    setSupervisorName,
    setMitigationNotes,
    setIsolationReference,
    setAllowSelfApprovalOverride,
    loadState,
    handleSaveParameters,
    handleApplySafeWindow,
    handleApprovePermit,
    handleCancelPermit,
    handleClosePermit,
    handleRecordGasReading,
    handleSupervisorSignOff,
    handleNotifyIssuingAuthority,
    handleCloneCancelledPermit,
    toggleChecklistItem,
  };
}