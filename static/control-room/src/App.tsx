import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import { CommandBar } from './components/CommandBar';
import { KpiStrip } from './components/KpiStrip';
import { GovernanceAlertsBanner } from './components/GovernanceAlertsBanner';
import { FacilityTopologyMap } from './components/FacilityTopologyMap';
import { SimopsMatrix } from './components/SimopsMatrix';
import { CollisionsPanel } from './components/CollisionsPanel';
import { ConfigAuditPanel } from './components/ConfigAuditPanel';
import { PermitInspectorDrawer } from './components/PermitInspectorDrawer';
import { ParameterProfilePanel } from './components/ParameterProfilePanel';
import { PrintablePermit } from './components/PrintablePermit';
import { buildAuditCsv, buildPermitRegisterCsv, csvFileName, downloadCsv } from './exportCsv';
import { useModalKeyboard } from './useModalKeyboard';
import {
  CustomFacilityModal,
  type CustomFacilitySavePayload,
} from './components/CustomFacilityModal';
import type {
  ControlRoomState,
  FacilityPresetId,
  PublicConfigAuditEntry,
  SeedDemoResult,
  StartWindowPolicy,
} from './types';
import { PRODUCT_DISCLAIMER, SELF_APPROVAL_DEVIATES_DISCLOSURE } from '../../../src/core/display';
import { cleanBridgeErrorMessage, isSyntheticDemoKey, openJiraIssue } from './utils';
import { demoSeedBlockReason } from './demoSeedGuard';

interface SeedConfirmation {
  presetId: FacilityPresetId;
  createdIssueKeys: string[];
  realIssueKeys: string[];
  usedRealJiraIssues: boolean;
}

async function callResolver<T>(
  functionKey: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  const raw = (await invoke(functionKey, payload)) as unknown;
  if (raw && typeof raw === 'object' && 'body' in raw && 'statusCode' in raw) {
    return (raw as { body: T }).body;
  }
  return raw as T;
}

export const App: React.FC = () => {
  const [state, setState] = useState<ControlRoomState | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isUpdatingConfig, setIsUpdatingConfig] = useState<boolean>(false);
  const [seedingPreset, setSeedingPreset] = useState<FacilityPresetId | null>(null);
  const [pendingSeedPreset, setPendingSeedPreset] = useState<FacilityPresetId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seedConfirmation, setSeedConfirmation] = useState<SeedConfirmation | null>(null);
  const [selectedIssueKey, setSelectedIssueKey] = useState<string | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [timelineOffsetHours, setTimelineOffsetHours] = useState<number>(0);
  const [showCustomizeModal, setShowCustomizeModal] = useState<boolean>(false);
  const [isSavingCustom, setIsSavingCustom] = useState<boolean>(false);
  const [customModalError, setCustomModalError] = useState<string | null>(null);
  const [showOverrideModal, setShowOverrideModal] = useState<boolean>(false);
  const [overrideReason, setOverrideReason] = useState<string>('');
  const [showEmergencyStopModal, setShowEmergencyStopModal] = useState<boolean>(false);
  const [emergencyStopReason, setEmergencyStopReason] = useState<string>('');
  const [isTriggeringEmergencyStop, setIsTriggeringEmergencyStop] = useState<boolean>(false);
  const [isSavingProfile, setIsSavingProfile] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [printIssueKey, setPrintIssueKey] = useState<string | null>(null);
  const overrideDialogRef = useRef<HTMLDivElement>(null);
  const emergencyDialogRef = useRef<HTMLDivElement>(null);
  useModalKeyboard(overrideDialogRef, showOverrideModal, () => {
    if (!isUpdatingConfig) setShowOverrideModal(false);
  });
  useModalKeyboard(emergencyDialogRef, showEmergencyStopModal, () => {
    if (!isTriggeringEmergencyStop) setShowEmergencyStopModal(false);
  });

  // Field copy: render the print-only permit, open the browser print dialog, then clear it.
  // Forge Custom UI iframes allow modals (checked live 5 Dec 2026), which window.print() needs.
  useEffect(() => {
    if (!printIssueKey) return undefined;
    const clear = () => setPrintIssueKey(null);
    window.addEventListener('afterprint', clear);
    const timer = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', clear);
    };
  }, [printIssueKey]);

  const loadControlRoom = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await callResolver<ControlRoomState>('getControlRoomState');
      setState(data);
    } catch (err) {
      setError(cleanBridgeErrorMessage(err, 'Unable to load SafeGate Control Room state.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadControlRoom();
  }, [loadControlRoom]);

  const handleUpdateConfig = useCallback(
    async (
      presetId: FacilityPresetId,
      bufferMinutes: number,
      options: {
        allowSingleUserAdminOverride?: boolean;
        startWindowPolicy?: StartWindowPolicy;
        overrideReason?: string;
      } = {},
    ) => {
      setIsUpdatingConfig(true);
      setError(null);
      try {
        const updated = await callResolver<ControlRoomState>('updateFacilityConfig', {
          presetId,
          bufferMinutes,
          ...(options.allowSingleUserAdminOverride !== undefined
            ? { allowSingleUserAdminOverride: options.allowSingleUserAdminOverride }
            : {}),
          ...(options.startWindowPolicy !== undefined
            ? { startWindowPolicy: options.startWindowPolicy }
            : {}),
          ...(options.overrideReason ? { overrideReason: options.overrideReason } : {}),
        });
        setState(updated);
        setSelectedZoneId(null);
        setShowOverrideModal(false);
        setOverrideReason('');
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to update facility configuration.'));
      } finally {
        setIsUpdatingConfig(false);
      }
    },
    [],
  );

  const handleSaveParameter = useCallback(
    async (parameterId: string, value: number | null): Promise<boolean> => {
      setIsSavingProfile(true);
      setError(null);
      try {
        const updated = await callResolver<ControlRoomState>('updateParameterProfile', {
          parameterId,
          value,
        });
        setState(updated);
        return true;
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to update the parameter profile.'));
        return false;
      } finally {
        setIsSavingProfile(false);
      }
    },
    [],
  );

  const handleExportPermits = useCallback(() => {
    if (!state) return;
    const now = new Date();
    setExportError(null);
    try {
      downloadCsv(
        csvFileName('permit-register', state.projectKey, now),
        buildPermitRegisterCsv(state, now),
      );
    } catch (err) {
      setExportError(cleanBridgeErrorMessage(err, 'The browser blocked the CSV download.'));
    }
  }, [state]);

  const handleExportAudit = useCallback(async () => {
    if (!state) return;
    setIsExporting(true);
    setExportError(null);
    try {
      const data = await callResolver<{
        entries: PublicConfigAuditEntry[];
        retentionLimit: number;
      }>('getConfigAuditExport');
      const now = new Date();
      downloadCsv(
        csvFileName('audit-log', state.projectKey, now),
        buildAuditCsv(state.projectKey, data.entries, data.retentionLimit, now),
      );
    } catch (err) {
      setExportError(cleanBridgeErrorMessage(err, 'Failed to export the audit log.'));
    } finally {
      setIsExporting(false);
    }
  }, [state]);

  const handleChangePreset = useCallback(
    (presetId: FacilityPresetId) => {
      const currentBuffer = state?.settings.bufferMinutes ?? 30;
      void handleUpdateConfig(presetId, currentBuffer);
    },
    [state, handleUpdateConfig],
  );

  const handleChangeBuffer = useCallback(
    (bufferMinutes: number) => {
      const currentPreset = state?.settings.presetId ?? 'DATA_CENTER';
      void handleUpdateConfig(currentPreset, bufferMinutes);
    },
    [state, handleUpdateConfig],
  );

  const handleChangeStartWindowPolicy = useCallback(
    (startWindowPolicy: StartWindowPolicy) => {
      const currentPreset = state?.settings.presetId ?? 'DATA_CENTER';
      const currentBuffer = state?.settings.bufferMinutes ?? 30;
      void handleUpdateConfig(currentPreset, currentBuffer, { startWindowPolicy });
    },
    [state, handleUpdateConfig],
  );

  const handleToggleAdminOverride = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        setOverrideReason('');
        setShowOverrideModal(true);
        return;
      }
      const currentPreset = state?.settings.presetId ?? 'DATA_CENTER';
      const currentBuffer = state?.settings.bufferMinutes ?? 30;
      void handleUpdateConfig(currentPreset, currentBuffer, {
        allowSingleUserAdminOverride: false,
      });
    },
    [state, handleUpdateConfig],
  );

  const handleConfirmEmergencyStop = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = emergencyStopReason.trim();
      if (trimmed.length < 3) return;
      setIsTriggeringEmergencyStop(true);
      setError(null);
      try {
        const result = await callResolver<{ controlRoom: ControlRoomState }>(
          'triggerEmergencyStop',
          { reason: trimmed },
        );
        setState(result.controlRoom);
        setShowEmergencyStopModal(false);
        setEmergencyStopReason('');
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to trigger Emergency Stop.'));
      } finally {
        setIsTriggeringEmergencyStop(false);
      }
    },
    [emergencyStopReason],
  );

  const handleAcknowledgeEmergencyStop = useCallback(async () => {
    setIsTriggeringEmergencyStop(true);
    setError(null);
    try {
      const result = await callResolver<{ controlRoom: ControlRoomState }>(
        'acknowledgeEmergencyStop',
      );
      setState(result.controlRoom);
    } catch (err) {
      setError(cleanBridgeErrorMessage(err, 'Failed to acknowledge Emergency Stop.'));
    } finally {
      setIsTriggeringEmergencyStop(false);
    }
  }, []);

  const handleConfirmEnableOverride = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = overrideReason.trim();
      if (trimmed.length < 3) return;
      const currentPreset = state?.settings.presetId ?? 'DATA_CENTER';
      const currentBuffer = state?.settings.bufferMinutes ?? 30;
      void handleUpdateConfig(currentPreset, currentBuffer, {
        allowSingleUserAdminOverride: true,
        overrideReason: trimmed,
      });
    },
    [state, overrideReason, handleUpdateConfig],
  );

  const handleSaveCustomFacility = useCallback(async (payload: CustomFacilitySavePayload) => {
    setIsSavingCustom(true);
    setCustomModalError(null);
    try {
      const updated = await callResolver<ControlRoomState>('updateCustomFacility', {
        facility: payload.facility,
        clonedFromPresetId: payload.clonedFromPresetId,
        confirmRemovedRestrictions: payload.confirmRemovedRestrictions,
      });
      setState(updated);
      setSelectedZoneId(null);
      setShowCustomizeModal(false);
      if (updated.topologyUpdateWarning) {
        setError(updated.topologyUpdateWarning);
      } else {
        setError(null);
      }
    } catch (err) {
      setCustomModalError(
        cleanBridgeErrorMessage(err, 'Failed to save custom facility topology.'),
      );
    } finally {
      setIsSavingCustom(false);
    }
  }, []);

  const executeSeedDemo = useCallback(
    async (presetId: FacilityPresetId, confirmReplace: boolean) => {
      setSeedingPreset(presetId);
      setPendingSeedPreset(null);
      setError(null);
      setSeedConfirmation(null);
      try {
        const result = await callResolver<SeedDemoResult>('seedDemoFacility', {
          presetId,
          confirmReplace,
        });
        setState(result.controlRoom);
        setSelectedIssueKey(null);
        setSelectedZoneId(null);
        setTimelineOffsetHours(0);
        setSeedConfirmation({
          presetId: result.presetId,
          createdIssueKeys: result.createdIssueKeys,
          realIssueKeys:
            result.realIssueKeys ??
            result.createdIssueKeys.filter((k) => !isSyntheticDemoKey(k)),
          usedRealJiraIssues: result.usedRealJiraIssues,
        });
        // A17: Re-fetch live Control Room state immediately after seeding so all permits/KPIs stay fresh without navigating away
        void callResolver<ControlRoomState>('getControlRoomState')
          .then((fresh) => {
            if (fresh) setState(fresh);
          })
          .catch(() => undefined);
      } catch (err) {
        setError(cleanBridgeErrorMessage(err, 'Failed to seed demo facility permits.'));
      } finally {
        setSeedingPreset(null);
      }
    },
    [],
  );

  const handleSeedDemo = useCallback(
    (presetId: FacilityPresetId) => {
      // F-22: never show a "will replace" confirmation that the server is going to refuse.
      const blocked = state ? demoSeedBlockReason(state.permits, Boolean(state.emergencyStop?.active)) : null;
      if (blocked) {
        setError(blocked);
        return;
      }
      if (state && state.permits.length > 0) {
        setPendingSeedPreset(presetId);
        return;
      }
      void executeSeedDemo(presetId, false);
    },
    [state, executeSeedDemo],
  );

  const selectedPermit =
    state && selectedIssueKey
      ? state.permits.find((p) => p.issueKey === selectedIssueKey) ?? null
      : null;

  const selectedEvaluation =
    state && selectedPermit ? state.evaluations[selectedPermit.issueKey] : undefined;

  const unmappedPermits = state
    ? state.unmappedPermits ??
      (() => {
        const validZoneIds = new Set(state.facility.zones.map((z) => z.id));
        return state.permits.filter(
          (p) =>
            p.status !== 'CANCELLED' && p.status !== 'EXPIRED' && !validZoneIds.has(p.zoneId),
        );
      })()
    : [];

  const alternatePresetId: FacilityPresetId =
    state?.settings.presetId === 'DATA_CENTER' ? 'ENERGY_PLANT' : 'DATA_CENTER';
  const alternatePresetLabel =
    alternatePresetId === 'DATA_CENTER'
      ? 'Hyperscale Critical Data Center'
      : 'Industrial Energy & Process Plant';

  if (isLoading && !state) {
    return (
      <div className="sg-app">
        <div className="sg-loading-card">
          <div className="sg-spinner" aria-hidden="true" />
          <div>
            <h1 className="sg-loading-title">Loading SafeGate SIMOPS Control Room…</h1>
            <p className="sg-loading-sub">
              Evaluating live Jira permits, spatial zone topology, and governance status.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (error && !state) {
    return (
      <div className="sg-app">
        <div className="sg-error-card" role="alert">
          <h1 className="sg-error-title">Control Room Connection Error</h1>
          <p className="sg-error-msg">{error}</p>
          <button type="button" className="sg-btn sg-btn-primary" onClick={loadControlRoom}>
            Retry Loading Control Room
          </button>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="sg-app">
        <div className="sg-error-card" role="alert">
          <h1 className="sg-error-title">Control Room Empty Response</h1>
          <p className="sg-error-msg">
            The backend resolver returned an empty payload for this project.
          </p>
          <button type="button" className="sg-btn sg-btn-primary" onClick={loadControlRoom}>
            Retry Loading Control Room
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sg-app">
      <CommandBar
        projectKey={state.projectKey}
        canAdministerProject={state.canAdministerProject}
        facility={state.facility}
        settings={state.settings}
        hasCustomFacility={state.hasCustomFacility}
        customFacilityVersion={state.customFacilityVersion}
        isLoading={isLoading}
        isUpdatingConfig={isUpdatingConfig}
        seedingPreset={seedingPreset}
        permitCount={state.permits.length}
        demoBlockedReason={demoSeedBlockReason(state.permits, Boolean(state.emergencyStop?.active))}
        onRefresh={loadControlRoom}
        onOpenCustomizeZones={() => {
          setCustomModalError(null);
          setShowCustomizeModal(true);
        }}
        onChangePreset={handleChangePreset}
        onChangeBuffer={handleChangeBuffer}
        onChangeStartWindowPolicy={handleChangeStartWindowPolicy}
        onToggleAdminOverride={handleToggleAdminOverride}
        onSeedDemo={handleSeedDemo}
        onOpenEmergencyStop={() => {
          setEmergencyStopReason('');
          setShowEmergencyStopModal(true);
        }}
      />

      {!state.canAdministerProject && (
        // One notice above the controls says how to unlock them (E3). Wording deliberately names
        // the Jira role, not menu paths, which can differ between Jira versions.
        <div className="sg-banner sg-banner-warn" role="note">
          <div className="sg-banner-content">
            <strong>Configuration is locked for your user.</strong> Facility preset, buffer,
            Four-Eyes, zone customisation, the preset seeder and Emergency Stop need the Jira
            Administrators role on this project. Ask a Jira administrator of this project to add
            your user to that role, then reload this page.
          </div>
        </div>
      )}

      {state.emergencyStop?.active && (
        <div className="sg-banner sg-banner-error" role="alert">
          <div className="sg-banner-content">
            <strong>🛑 EMERGENCY STOP ACTIVE</strong> — Triggered by{' '}
            <strong>{state.emergencyStop.triggeredByDisplayName}</strong> at{' '}
            <span className="sg-mono">
              {state.emergencyStop.triggeredAt.slice(0, 19).replace('T', ' ')} UTC
            </span>
            . Reason: <em>{state.emergencyStop.reason}</em>.{' '}
            {state.emergencyStop.revokedIssueKeys.length > 0
              ? `Revoked ${state.emergencyStop.revokedIssueKeys.length} permit(s) to PENDING (${state.emergencyStop.revokedIssueKeys.join(', ')}) — each requires a fresh checklist and Four-Eyes re-approval before resuming.`
              : 'No active ISSUED permits were open at the time of the stop.'}
          </div>
          {state.canAdministerProject && (
            <div className="sg-banner-actions">
              <button
                type="button"
                className="sg-btn sg-btn-xs sg-btn-secondary"
                disabled={isTriggeringEmergencyStop}
                onClick={() => void handleAcknowledgeEmergencyStop()}
              >
                {isTriggeringEmergencyStop ? 'Resuming…' : 'Acknowledge / resume'}
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="sg-banner sg-banner-error" role="alert">
          <span>
            <strong>Action failed:</strong> {error}
          </span>
          <button
            type="button"
            className="sg-banner-close"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            ✕
          </button>
        </div>
      )}

      {pendingSeedPreset && (
        <div className="sg-banner sg-banner-warn" role="alert">
          <div className="sg-banner-content">
            <strong>Confirm Demo Dataset Replace:</strong> Loading the{' '}
            {pendingSeedPreset === 'DATA_CENTER'
              ? 'Hyperscale Critical Data Center'
              : 'Industrial Energy & Process Plant'}{' '}
            demo will replace the {state.permits.length} stored permit record(s) in{' '}
            <strong>{state.projectKey}</strong> with 6 fresh demo Jira tickets.
          </div>
          <div className="sg-banner-actions">
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-primary"
              disabled={seedingPreset !== null}
              onClick={() => void executeSeedDemo(pendingSeedPreset, true)}
            >
              Confirm &amp; Load Demo
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-secondary"
              onClick={() => setPendingSeedPreset(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {seedConfirmation && (
        <div className="sg-banner sg-banner-success" role="status">
          <div className="sg-banner-content">
            <strong>
              Demo Facility Loaded (
              {seedConfirmation.presetId === 'DATA_CENTER'
                ? 'Hyperscale Critical Data Center'
                : 'Industrial Energy & Process Plant'}
              )
            </strong>{' '}
            —{' '}
            {seedConfirmation.usedRealJiraIssues
              ? `Created ${seedConfirmation.createdIssueKeys.length} live Jira permit tickets:`
              : `Seeded ${seedConfirmation.createdIssueKeys.length} deterministic permit records (${seedConfirmation.realIssueKeys.length} live Jira tickets):`}
            <span className="sg-seed-keys">
              {seedConfirmation.createdIssueKeys.map((key) => {
                const isReal =
                  seedConfirmation.realIssueKeys.includes(key) && !isSyntheticDemoKey(key);
                return isReal ? (
                  <button
                    key={key}
                    type="button"
                    className="sg-issue-link sg-seed-key-btn"
                    onClick={() => openJiraIssue(key)}
                  >
                    {key} ↗
                  </button>
                ) : (
                  <span key={key} className="sg-seed-key-plain" title="Local deterministic demo record">
                    {key}
                  </span>
                );
              })}
            </span>
          </div>
          <button
            type="button"
            className="sg-banner-close"
            onClick={() => setSeedConfirmation(null)}
            aria-label="Dismiss seed confirmation"
          >
            ✕
          </button>
        </div>
      )}

      <KpiStrip kpis={state.kpis} governanceAlerts={state.governanceAlerts} />

      <GovernanceAlertsBanner alerts={state.governanceAlerts} />

      {unmappedPermits.length > 0 && (
        <div className="sg-banner sg-banner-warn" role="alert">
          <div className="sg-banner-content">
            <strong>
              Zone Topology Mismatch ({unmappedPermits.length} unmapped active{' '}
              {unmappedPermits.length === 1 ? 'permit' : 'permits'}):
            </strong>{' '}
            The active permits ({unmappedPermits.map((p) => `${p.issueKey}→${p.zoneId}`).join(', ')})
            belong to a different facility zone topology and cannot be mapped onto{' '}
            <strong>{state.facility.name}</strong>. SIMOPS evaluation is held fail-closed until
            resolved.
          </div>
          <div className="sg-banner-actions">
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-primary"
              disabled={
                seedingPreset !== null ||
                isUpdatingConfig ||
                !state.canAdministerProject ||
                state.settings.presetId === 'CUSTOM'
              }
              title={
                state.settings.presetId === 'CUSTOM'
                  ? 'Demo Seeder is disabled in CUSTOM mode. Switch to Data Center or Energy Plant preset first.'
                  : undefined
              }
              onClick={() => handleSeedDemo(state.settings.presetId)}
            >
              Load {state.settings.presetId === 'DATA_CENTER' ? 'Data Center' : 'Energy Plant'} Demo
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-xs sg-btn-secondary"
              disabled={seedingPreset !== null || isUpdatingConfig}
              onClick={() => handleChangePreset(alternatePresetId)}
            >
              Switch Back to {alternatePresetLabel}
            </button>
          </div>
        </div>
      )}

      {state.permits.length === 0 ? (
        <>
          <FacilityTopologyMap
            facility={state.facility}
            permits={state.permits}
            evaluations={state.evaluations}
            briefing={state.briefing}
            selectedZoneId={selectedZoneId}
            onSelectZone={setSelectedZoneId}
          />
          <section className="sg-empty-card" aria-label="Zero-Config Onboarding">
            <div className="sg-empty-badge">
              {state.settings.presetId === 'CUSTOM' ? 'CUSTOM TOPOLOGY READY' : 'GETTING STARTED'}
            </div>
            <h2 className="sg-empty-title">No Permits Configured in {state.projectKey} Yet</h2>
            <p className="sg-empty-desc">
              {state.settings.presetId === 'CUSTOM'
                ? 'Your custom site topology is live above. Open any Jira issue in this project and attach the SafeGate SIMOPS panel (Apps icon) to register and evaluate permits against your zones.'
                : 'Model your own facility zones first, seed a 6-ticket demo shift to inspect live PROHIBITED collisions and RESTRICTED gates, or open any Jira issue to configure a permit from the SafeGate issue panel.'}
            </p>
            <div className="sg-empty-actions">
              <button
                type="button"
                className="sg-btn sg-btn-primary sg-btn-lg"
                disabled={!state.canAdministerProject || isUpdatingConfig || seedingPreset !== null}
                title={
                  state.canAdministerProject
                    ? 'Model your site zones, elevations, and safety restrictions'
                    : 'Requires Jira Project Administrator permission (ADMINISTER_PROJECTS)'
                }
                onClick={() => {
                  setCustomModalError(null);
                  setShowCustomizeModal(true);
                }}
              >
                ⚙ Model Your Site (Customize Zones)
              </button>
              <button
                type="button"
                className="sg-btn sg-btn-secondary sg-btn-lg"
                disabled={
                  !state.canAdministerProject ||
                  state.settings.presetId === 'CUSTOM' ||
                  seedingPreset !== null
                }
                title={
                  state.settings.presetId === 'CUSTOM'
                    ? 'Demo Seeder is disabled in CUSTOM mode. Switch to Data Center or Energy Plant preset first.'
                    : state.canAdministerProject
                      ? undefined
                      : 'Requires Jira Project Administrator permission (ADMINISTER_PROJECTS)'
                }
                onClick={() => handleSeedDemo('DATA_CENTER')}
              >
                {seedingPreset === 'DATA_CENTER'
                  ? 'Creating 6 Data Center Tickets…'
                  : 'Load Data Center Demo (6 Jira Tickets)'}
              </button>
              <button
                type="button"
                className="sg-btn sg-btn-subtle sg-btn-lg"
                disabled={
                  !state.canAdministerProject ||
                  state.settings.presetId === 'CUSTOM' ||
                  seedingPreset !== null
                }
                title={
                  state.settings.presetId === 'CUSTOM'
                    ? 'Demo Seeder is disabled in CUSTOM mode. Switch to Data Center or Energy Plant preset first.'
                    : state.canAdministerProject
                      ? undefined
                      : 'Requires Jira Project Administrator permission (ADMINISTER_PROJECTS)'
                }
                onClick={() => handleSeedDemo('ENERGY_PLANT')}
              >
                {seedingPreset === 'ENERGY_PLANT'
                  ? 'Creating 6 Energy Plant Tickets…'
                  : 'Load Energy Plant Demo (6 Jira Tickets)'}
              </button>
            </div>
          </section>
        </>
      ) : (
        <>
          <FacilityTopologyMap
            facility={state.facility}
            permits={state.permits}
            evaluations={state.evaluations}
            briefing={state.briefing}
            selectedZoneId={selectedZoneId}
            onSelectZone={setSelectedZoneId}
          />

          <SimopsMatrix
            facility={state.facility}
            bufferMinutes={state.settings.bufferMinutes}
            permits={state.permits}
            evaluations={state.evaluations}
            redZones={state.briefing.redZones}
            selectedIssueKey={selectedIssueKey}
            selectedZoneId={selectedZoneId}
            onClearZoneFilter={() => setSelectedZoneId(null)}
            timelineOffsetHours={timelineOffsetHours}
            onShiftTimeline={(delta) => setTimelineOffsetHours((prev) => prev + delta)}
            onResetTimeline={() => setTimelineOffsetHours(0)}
            onSelectPermit={(issueKey) => setSelectedIssueKey(issueKey)}
          />

          <CollisionsPanel
            briefing={state.briefing}
            unmappedPermits={unmappedPermits}
            onSelectPermit={(issueKey) => setSelectedIssueKey(issueKey)}
          />
        </>
      )}

      {state.parameterProfile && (
        <ParameterProfilePanel
          profile={state.parameterProfile}
          bufferMinutes={state.settings.bufferMinutes}
          canEdit={Boolean(state.canAdministerProject)}
          isSaving={isSavingProfile}
          onSave={handleSaveParameter}
        />
      )}

      <ConfigAuditPanel
        entries={state.configAudit ?? []}
        retentionLimit={state.auditRetentionLimit}
        onExportAudit={() => void handleExportAudit()}
        onExportPermits={handleExportPermits}
        isExporting={isExporting}
        exportError={exportError}
      />

      <PermitInspectorDrawer
        permit={selectedPermit}
        evaluation={selectedEvaluation}
        facility={state.facility}
        profile={state.parameterProfile}
        onClose={() => setSelectedIssueKey(null)}
        onPrint={(issueKey) => setPrintIssueKey(issueKey)}
        onSelectPermit={(issueKey) => setSelectedIssueKey(issueKey)}
      />

      {showOverrideModal && (
        <div
          ref={overrideDialogRef}
          className="sg-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Enable Single-User Admin Override"
        >
          <div className="sg-modal-card sg-modal-card-sm">
            <div className="sg-modal-header">
              <div>
                <h2 className="sg-modal-title">Enable Single-User Admin Override</h2>
                <p className="sg-modal-subtitle">
                  Four-Eyes Separation of Duties normally requires a second Jira user to issue a
                  permit. Enabling this waiver allows Project Admins to self-approve with an audited
                  ADMIN_SELF_APPROVAL_OVERRIDE entry.
                </p>
                <p className="sg-modal-subtitle">
                  <strong>Deviation:</strong> {SELF_APPROVAL_DEVIATES_DISCLOSURE}
                </p>
              </div>
              <button
                type="button"
                className="sg-btn sg-btn-secondary"
                onClick={() => setShowOverrideModal(false)}
                disabled={isUpdatingConfig}
              >
                ✕ Close
              </button>
            </div>
            <form onSubmit={handleConfirmEnableOverride} className="sg-modal-body">
              <div className="sg-control-group">
                <label className="sg-control-label" htmlFor="sg-override-reason">
                  Justification Reason (required, recorded in Configuration Audit Log)
                </label>
                <input
                  id="sg-override-reason"
                  type="text"
                  className="sg-input"
                  required
                  minLength={3}
                  maxLength={300}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="e.g., Single-user sandbox evaluation / Emergency night shift coverage"
                />
              </div>
              <div className="sg-modal-footer">
                <span className="sg-modal-hint">
                  This action is recorded with your name and timestamp in Forge KVS.
                </span>
                <div className="sg-modal-actions">
                  <button
                    type="button"
                    className="sg-btn sg-btn-secondary"
                    onClick={() => setShowOverrideModal(false)}
                    disabled={isUpdatingConfig}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="sg-btn sg-btn-primary"
                    disabled={isUpdatingConfig || overrideReason.trim().length < 3}
                  >
                    {isUpdatingConfig ? 'Enabling…' : 'Confirm & Enable Override'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEmergencyStopModal && (
        <div
          ref={emergencyDialogRef}
          className="sg-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Emergency Stop"
        >
          <div className="sg-modal-card sg-modal-card-sm">
            <div className="sg-modal-header">
              <div>
                <h2 className="sg-modal-title">🛑 Emergency Stop — Revoke All Active Permits</h2>
                <p className="sg-modal-subtitle">
                  All ISSUED permits in <strong>{state.projectKey}</strong> will be immediately
                  revoked to PENDING, their checklists cleared, and an audit comment posted to each
                  ticket. Permits will not auto-reissue.
                </p>
              </div>
              <button
                type="button"
                className="sg-btn sg-btn-subtle sg-btn-xs"
                onClick={() => setShowEmergencyStopModal(false)}
                disabled={isTriggeringEmergencyStop}
              >
                ✕ Close
              </button>
            </div>
            <form onSubmit={handleConfirmEmergencyStop} className="sg-modal-body">
              <div className="sg-control-group">
                <label className="sg-control-label" htmlFor="sg-emergency-stop-reason">
                  Emergency Reason (required, recorded in ticket comments &amp; Audit Log)
                </label>
                <input
                  id="sg-emergency-stop-reason"
                  type="text"
                  className="sg-input"
                  required
                  minLength={3}
                  maxLength={300}
                  value={emergencyStopReason}
                  onChange={(e) => setEmergencyStopReason(e.target.value)}
                  placeholder="e.g., Gas detector alarm in Tank Farm / Unplanned site evacuation"
                />
              </div>
              <div className="sg-modal-footer">
                <span className="sg-modal-hint">
                  {(() => {
                    const preview = state.emergencyStopPreview;
                    const total = preview?.issuedTotal ?? state.kpis.issuedPermits;
                    const pastEnd = preview?.issuedPastWindowEnd ?? 0;
                    const withinWindow = total - pastEnd;
                    return pastEnd > 0
                      ? `Permits that will be revoked: ${total} ISSUED (${withinWindow} within or before their window, ${pastEnd} past window end but still ISSUED).`
                      : `Permits that will be revoked: ${total} ISSUED.`;
                  })()}
                </span>
                <div className="sg-modal-actions">
                  <button
                    type="button"
                    className="sg-btn sg-btn-secondary"
                    onClick={() => setShowEmergencyStopModal(false)}
                    disabled={isTriggeringEmergencyStop}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="sg-btn sg-btn-danger"
                    disabled={isTriggeringEmergencyStop || emergencyStopReason.trim().length < 3}
                  >
                    {isTriggeringEmergencyStop ? 'Revoking…' : 'Confirm Emergency Stop'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCustomizeModal && (
        <CustomFacilityModal
          currentFacility={state.facility}
          currentPresetId={state.settings.presetId}
          clonedFromPresetId={state.customFacilityClonedFrom}
          presets={state.presets}
          referencedZoneIds={state.referencedZoneIds ?? []}
          activeZoneIds={state.activeZoneIds ?? []}
          isSaving={isSavingCustom}
          error={customModalError}
          onClose={() => setShowCustomizeModal(false)}
          onSave={(payload) => void handleSaveCustomFacility(payload)}
        />
      )}

      <footer className="sg-footer">{PRODUCT_DISCLAIMER}</footer>

      {printIssueKey &&
        (() => {
          const printPermit = state.permits.find((p) => p.issueKey === printIssueKey);
          return printPermit ? (
            <div className="sg-print-root">
              <PrintablePermit
                projectKey={state.projectKey}
                permit={printPermit}
                evaluation={state.evaluations[printPermit.issueKey]}
                facility={state.facility}
                profile={state.parameterProfile}
                printedAt={new Date()}
              />
            </div>
          ) : null;
        })()}
    </div>
  );
};

export default App;
