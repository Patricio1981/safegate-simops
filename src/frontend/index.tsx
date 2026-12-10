import React, { useMemo } from 'react';
import ForgeReconciler, {
  Button,
  Inline,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { PRODUCT_DISCLAIMER } from '../core/display';
import { isIssuedPermitExpired } from '../services/governance';
import { ConflictAlerts } from './ConflictAlerts';
import { IssuePanelHeader } from './IssuePanelHeader';
import { PermitScopeEditor } from './PermitScopeEditor';
import { PermitSummary } from './PermitSummary';
import { GasReadingsCard } from './GasReadingsCard';
import { IssuingAuthorityCard } from './IssuingAuthorityCard';
import { SafetyGateChecklist } from './SafetyGateChecklist';
import { SafeWindowSuggestions } from './SafeWindowSuggestions';
import { formatSuggestedScope } from './savePayload';
import { useIssuePermitController } from './useIssuePermitController';
import { buildPanelBadges, canEditPermitScope } from './panelStatus';

const App = () => {
  const controller = useIssuePermitController();
  const {
    state,
    loading,
    busyAction,
    error,
    gasError,
    feedback,
    form,
    completedChecklistIds,
    mitigationNotes,
    isolationReference,
    labelSyncFailed,
    allowSelfApprovalOverride,
    showEditor,
    showJiraReloadHint,
    setShowEditor,
    updateForm,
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
  } = controller;

  const zoneOptions = useMemo(() => {
    if (!state) return [];
    return state.facility.zones.map((zone) => ({
      label: `${zone.name} [${zone.level}]`,
      value: zone.id,
    }));
  }, [state]);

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
  const liveExpired = permit ? isIssuedPermitExpired(permit, new Date()) : false;
  const hasHotWorkWithShortBuffer =
    (permit?.hazards.includes('HOT_WORK') || form.hazards.includes('HOT_WORK')) &&
    state.settings.bufferMinutes < 60;

  return (
    <Stack space="space.200">
      <IssuePanelHeader
        facilityName={state.facility.name}
        bufferMinutes={state.settings.bufferMinutes}
        totalProjectPermits={state.totalProjectPermits}
        badges={state.isConfigured ? buildPanelBadges(permit, evaluation, liveExpired) : null}
        isBusy={busyAction !== null}
        onRefresh={() => void loadState({ userRefresh: true })}
      />

      {state.governanceWarning && (
        <SectionMessage
          appearance={
            state.governanceWarningCategory === 'EARLY_START' ||
            state.governanceWarningCategory === 'CLOSED_IN_PROGRESS'
              ? 'warning'
              : 'error'
          }
          title={
            state.governanceWarningCategory === 'EARLY_START'
              ? 'Started before the permit window'
              : state.governanceWarningCategory === 'CLOSED_IN_PROGRESS'
                ? 'Permit closed — move ticket out of In Progress'
                : state.governanceWarningCategory === 'REVOKED_IN_PROGRESS'
                  ? 'Permit revoked while in progress'
                  : state.governanceWarningCategory === 'WINDOW_ENDED_IN_PROGRESS'
                    ? 'Still in progress after permit window ended'
                    : 'In progress without an issued permit'
          }
        >
          <Text>{state.governanceWarning}</Text>
        </SectionMessage>
      )}

      {hasHotWorkWithShortBuffer && (
        <SectionMessage appearance="information" title="Post-hot-work fire watch">
          <Text size="small">
            {`Active site buffer is ${state.settings.bufferMinutes} min: the SafeGate default buffer, informed by the OSHA 29 CFR 1910.252(a)(2)(iii)(B) 30-min fire watch (OSHA does not require a buffer between permits). If your site follows NFPA 51B, a Project Admin can set the buffer to 60 min in the Control Room (NFPA 51B reference, text not verified by SafeGate).`}
          </Text>
        </SectionMessage>
      )}

      {state.emergencyStop?.active && (
        <SectionMessage appearance="error" title="EMERGENCY STOP ACTIVE — Permits cannot be issued">
          <Stack space="space.050">
            <Text>
              {`Triggered ${state.emergencyStop.triggeredAt.slice(0, 16).replace('T', ' ')} UTC by ${state.emergencyStop.triggeredByDisplayName}. Reason: ${state.emergencyStop.reason}.`}
            </Text>
            <Text size="small">
              Issuing is blocked and workflow transitions are held until a Project Admin acknowledges the stop in the SafeGate Control Room.
            </Text>
          </Stack>
        </SectionMessage>
      )}

      {labelSyncFailed && (
        <SectionMessage appearance="warning" title="Jira labels not updated">
          <Text size="small">
            SafeGate saved the permit, but Jira refused to update this issue&apos;s labels for your
            user (usually because you cannot edit the issue&apos;s fields). The SafeGate panel,
            Control Room and workflow validator use the saved permit state; the sidebar labels stay
            out of date until a user who can edit the issue saves the permit again.
          </Text>
        </SectionMessage>
      )}

      {error && (
        <SectionMessage appearance="error" title="Operation failed">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      {feedback && (
        <SectionMessage appearance={feedback.appearance} title={feedback.title}>
          <Stack space="space.050">
            <Text>{feedback.body}</Text>
            {showJiraReloadHint && (
              <Text size="small" color="color.text.subtlest">
                Reload the Jira page to refresh sidebar labels and audit comments.
              </Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {!state.isConfigured && (
        <SectionMessage appearance="information" title="Register Permit-to-Work (Zero-Config)">
          <Stack space="space.100">
            <Text>{state.suggestedDraft.reason}</Text>
            {state.suggestedDraft.hazards.length > 0 && (
              <>
                <Text size="small">
                  {`Suggested: ${formatSuggestedScope(state.suggestedDraft, state.facility.zones)}`}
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

      {state.isConfigured && evaluation && permit && (
        <Stack space="space.150">
          {permit.status !== 'CANCELLED' && (
            <ConflictAlerts
              evaluation={evaluation}
              permit={permit}
              zoneName={state.facility.zones.find((z) => z.id === permit.zoneId)?.name}
            />
          )}

          {permit.status !== 'CANCELLED' && (
            <SafeWindowSuggestions
              slots={state.safeWindows}
              isBlocked={
                evaluation?.simopsStatus === 'PROHIBITED' &&
                evaluation.conflicts.some(
                  (c) =>
                    c.severity === 'PROHIBITED' &&
                    c.source !== 'INTRINSIC_ZONE' &&
                    c.source !== 'INTRA_PERMIT',
                )
              }
              busyAction={busyAction}
              onApply={(startTime, endTime) =>
                void handleApplySafeWindow(startTime, endTime)
              }
            />
          )}

          <PermitSummary
            permit={permit}
            facility={state.facility}
            showEditor={showEditor}
            canEdit={canEditPermitScope(permit)}
            onToggleEditor={() => setShowEditor((previous) => !previous)}
          />
        </Stack>
      )}

      {showEditor && (
        <PermitScopeEditor
          isConfigured={state.isConfigured}
          values={form}
          zoneOptions={zoneOptions}
          isSaving={busyAction === 'save'}
          isBusy={busyAction !== null}
          onChange={updateForm}
          onSave={(overrides) => void handleSaveParameters(false, overrides)}
          onCancel={() => setShowEditor(false)}
          currentPermit={permit}
        />
      )}

      {state.isConfigured && permit && permit.status === 'CANCELLED' && (
        <SectionMessage
          appearance={permit.closeReason === 'COMPLETED' ? 'success' : 'warning'}
          title={
            permit.closeReason === 'COMPLETED'
              ? 'Permit Closed — Work Completed'
              : 'Permit Cancelled'
          }
        >
          <Stack space="space.100">
            {permit.closedAt && (
              <Text size="small">
                {`${permit.closeReason === 'COMPLETED' ? 'Closed' : 'Cancelled'} ${permit.closedAt
                  .slice(0, 16)
                  .replace('T', ' ')} UTC${permit.closedByDisplayName ? ` by ${permit.closedByDisplayName}` : ''}${permit.closeNote ? `. Note: ${permit.closeNote}` : ''}.`}
              </Text>
            )}
            <Text size="small">
              {permit.closeReason === 'COMPLETED'
                ? 'For more work in this zone, raise a new permit.'
                : 'Create a new permit; cancelled permits cannot be reopened.'}
            </Text>
            <Inline space="space.100">
              <Button appearance="primary" onClick={handleCloneCancelledPermit}>
                Clone as New Permit
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      )}

      {state.isConfigured &&
        permit &&
        state.parameterProfile &&
        (permit.status === 'PENDING' || permit.status === 'ISSUED') &&
        (state.gasEvaluation?.required || (permit.gasReadings?.length ?? 0) > 0) && (
          <GasReadingsCard
            permit={permit}
            profile={state.parameterProfile}
            gasEvaluation={state.gasEvaluation}
            busyAction={busyAction}
            onRecord={handleRecordGasReading}
            error={gasError}
          />
        )}

      {state.isConfigured && permit && permit.status === 'PENDING' && (
        <IssuingAuthorityCard
          permit={permit}
          busyAction={busyAction}
          onNotify={handleNotifyIssuingAuthority}
        />
      )}

      {state.isConfigured && permit && evaluation && permit.status !== 'CANCELLED' && (
        <SafetyGateChecklist
          evaluation={evaluation}
          permit={permit}
          fourEyes={state.fourEyes}
          completedChecklistIds={completedChecklistIds}
          mitigationNotes={mitigationNotes}
          allowSelfApprovalOverride={allowSelfApprovalOverride}
          isolationReference={isolationReference}
          isolationRequired={Boolean(state.isolationRequired)}
          gasTestOk={state.gasEvaluation?.ok ?? true}
          onIsolationReferenceChange={setIsolationReference}
          onClose={(note) => void handleClosePermit(note)}
          isEmergencyStopActive={Boolean(state.emergencyStop?.active)}
          busyAction={busyAction}
          onToggleChecklistItem={toggleChecklistItem}
          onSupervisorSignOff={() => void handleSupervisorSignOff()}
          onMitigationNotesChange={setMitigationNotes}
          onAllowSelfApprovalOverrideChange={setAllowSelfApprovalOverride}
          onApprove={() => void handleApprovePermit()}
          onCancel={(reason) => void handleCancelPermit(reason)}
        />
      )}

      <Text size="small" color="color.text.subtlest">
        {PRODUCT_DISCLAIMER}
      </Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);