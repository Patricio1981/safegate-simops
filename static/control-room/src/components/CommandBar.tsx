import React, { useState } from 'react';
import type {
  FacilityConfig,
  FacilityPresetId,
  ProjectFacilitySettings,
  StartWindowPolicy,
} from '../types';
import { getLocalTimezoneBadge } from '../utils';
import { SELF_APPROVAL_DEVIATES_DISCLOSURE } from '../../../../src/core/display';

interface CommandBarProps {
  projectKey: string;
  canAdministerProject?: boolean;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  hasCustomFacility?: boolean;
  customFacilityVersion?: number;
  isLoading: boolean;
  isUpdatingConfig: boolean;
  seedingPreset: FacilityPresetId | null;
  /** Permits in the project; the demo seeder is only prominent while there are none (T36). */
  permitCount?: number;
  /** Set when real permits are active: the server would refuse to seed (F-22). */
  demoBlockedReason?: string | null;
  onRefresh: () => void;
  onOpenCustomizeZones: () => void;
  onChangePreset: (presetId: FacilityPresetId) => void;
  onChangeBuffer: (bufferMinutes: number) => void;
  onChangeStartWindowPolicy: (policy: StartWindowPolicy) => void;
  onToggleAdminOverride: (enabled: boolean) => void;
  /** F-04 (v3.9.0): turn "permit required before work starts" on or off (off asks a reason). */
  onTogglePermitRequired: (required: boolean) => void;
  onSeedDemo: (presetId: FacilityPresetId) => void;
  onOpenEmergencyStop: () => void;
}

export const CommandBar: React.FC<CommandBarProps> = ({
  projectKey,
  canAdministerProject = false,
  facility,
  settings,
  hasCustomFacility = false,
  customFacilityVersion,
  isLoading,
  isUpdatingConfig,
  seedingPreset,
  permitCount = 0,
  demoBlockedReason = null,
  onRefresh,
  onOpenCustomizeZones,
  onChangePreset,
  onChangeBuffer,
  onChangeStartWindowPolicy,
  onToggleAdminOverride,
  onTogglePermitRequired,
  onSeedDemo,
  onOpenEmergencyStop,
}) => {
  const busy = isLoading || isUpdatingConfig || seedingPreset !== null;
  const adminDisabled = busy || !canAdministerProject;
  const isCustomMode = settings.presetId === 'CUSTOM';
  const adminTooltip = canAdministerProject
    ? undefined
    : 'Requires Jira Project Administrator permission (ADMINISTER_PROJECTS)';
  const seedTooltip = isCustomMode
    ? 'Demo Seeder is disabled in CUSTOM mode. Switch to Energy Plant or Data Center preset to seed sample permits.'
    : adminTooltip;
  // Visible (not tooltip-only) reason when a control is disabled for a reason other than a running action.
  const seedDisabledReason = isCustomMode
    ? 'Demo disabled: custom topology is active. Switch to the Data Center or Energy Plant preset.'
    : !canAdministerProject
      ? 'Requires the Jira project Administrators role.'
      : demoBlockedReason;

  const isEmpty = permitCount === 0;
  // Site settings start open only on an empty project (first setup); afterwards the daily view
  // is the matrix, and the current values stay readable in the summary line.
  const [settingsOpen, setSettingsOpen] = useState(isEmpty);
  const startPolicyLabel =
    settings.startWindowPolicy === 'STRICT_15M'
      ? 'Strict 15 min'
      : settings.startWindowPolicy === 'STRICT_30M'
        ? 'Strict 30 min'
        : 'Flexible start';
  const settingsSummary = [
    settings.presetId === 'CUSTOM' ? 'Custom topology' : settings.presetId.replace('_', ' '),
    `${settings.bufferMinutes} min buffer`,
    startPolicyLabel,
    settings.allowSingleUserAdminOverride ? 'Single-user override ON' : 'Four-Eyes strict',
    settings.permitRequired === false ? 'Permit optional' : 'Permit required',
  ].join(' · ');

  const seeder = (
    <div className="sg-control-group sg-control-seed">
      <span className="sg-control-label">
        {isEmpty ? '1-Click Demo Facility Seeder' : 'Demo data (replaces stored permits)'}
      </span>
      <div className="sg-seed-buttons">
        <button
          type="button"
          className={`sg-btn ${isEmpty ? 'sg-btn-primary' : 'sg-btn-subtle'}`}
          disabled={adminDisabled || isCustomMode || Boolean(demoBlockedReason)}
          title={seedTooltip}
          onClick={() => onSeedDemo('DATA_CENTER')}
        >
          {seedingPreset === 'DATA_CENTER' ? 'Seeding Data Center…' : '🖥 Load Data Center Demo'}
        </button>
        <button
          type="button"
          className="sg-btn sg-btn-subtle"
          disabled={adminDisabled || isCustomMode || Boolean(demoBlockedReason)}
          title={seedTooltip}
          onClick={() => onSeedDemo('ENERGY_PLANT')}
        >
          {seedingPreset === 'ENERGY_PLANT' ? 'Seeding Energy Plant…' : '⚡ Load Energy Plant Demo'}
        </button>
      </div>
      {seedDisabledReason && <span className="sg-control-hint">{seedDisabledReason}</span>}
    </div>
  );

  return (
    <header className="sg-command-bar">
      <div className="sg-command-top">
        <div className="sg-brand-group">
          <div className="sg-brand-mark" aria-hidden="true">
            SG
          </div>
          <div>
            <div className="sg-title-row">
              <h1 className="sg-title">SafeGate SIMOPS — Control Room</h1>
              <span className="sg-pill sg-pill-facility">{facility.name}</span>
              {projectKey && <span className="sg-pill sg-pill-project">{projectKey}</span>}
            </div>
            <p className="sg-subtitle">
              Deterministic Permit-to-Work &amp; Simultaneous Operations (SIMOPS) Matrix ·{' '}
              {getLocalTimezoneBadge()}
            </p>
          </div>
        </div>

        <div className="sg-command-actions">
          <button
            type="button"
            className="sg-btn sg-btn-secondary"
            onClick={onOpenCustomizeZones}
            disabled={adminDisabled}
            title={adminTooltip ?? 'Define or edit custom site zones (Project Admin only)'}
          >
            ⚙ Customize Zones
          </button>
          <button
            type="button"
            className="sg-btn sg-btn-secondary"
            onClick={onRefresh}
            disabled={busy}
            title="Refresh live permits and Jira governance status"
          >
            {isLoading ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
      </div>

      <details
        className="sg-site-settings"
        open={settingsOpen}
        onToggle={(e) => setSettingsOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="sg-site-settings-summary">
          <span className="sg-site-settings-title">Site settings</span>
          <span className="sg-site-settings-state">{settingsSummary}</span>
        </summary>
        <div className="sg-command-controls">
        <div className="sg-control-group">
          <label className="sg-control-label" htmlFor="sg-preset-select">
            Facility Preset
          </label>
          <select
            id="sg-preset-select"
            className="sg-select"
            value={settings.presetId}
            disabled={adminDisabled}
            title={adminTooltip}
            onChange={(e) => onChangePreset(e.target.value as FacilityPresetId)}
          >
            <option value="DATA_CENTER">
              Hyperscale Critical Data Center (DATA_CENTER)
            </option>
            <option value="ENERGY_PLANT">
              Industrial Energy &amp; Process Plant (ENERGY_PLANT)
            </option>
            {(hasCustomFacility || isCustomMode) && (
              <option value="CUSTOM">
                Custom Facility Topology
                {customFacilityVersion ? ` (v${customFacilityVersion})` : ' (CUSTOM)'}
              </option>
            )}
          </select>
        </div>

        <div className="sg-control-group">
          <label className="sg-control-label" htmlFor="sg-buffer-select">
            Safety Buffer Policy
          </label>
          <select
            id="sg-buffer-select"
            className="sg-select"
            value={String(settings.bufferMinutes)}
            disabled={adminDisabled}
            title={adminTooltip}
            onChange={(e) => onChangeBuffer(Number(e.target.value))}
          >
            <option value="30">30 min (SafeGate default, informed by OSHA 1910.252 fire watch)</option>
            <option value="60">60 min (NFPA 51B reference, text not verified by SafeGate)</option>
            <option value="90">90 min (Extended post-work watch)</option>
            <option value="120">120 min (2h Gas-freeing / purge)</option>
            <option value="180">180 min (3h Maximum safety buffer)</option>
          </select>
        </div>

        <div className="sg-control-group">
          <label className="sg-control-label" htmlFor="sg-start-window-select">
            Start-Window Policy
          </label>
          <select
            id="sg-start-window-select"
            className="sg-select"
            value={settings.startWindowPolicy ?? 'FLEXIBLE'}
            disabled={adminDisabled}
            title={
              adminTooltip ??
              'Strict blocks only on transitions that have the SafeGate SIMOPS Safety Gate validator (see INSTALL).'
            }
            onChange={(e) => onChangeStartWindowPolicy(e.target.value as StartWindowPolicy)}
          >
            <option value="FLEXIBLE">Flexible — Alert only on early start</option>
            <option value="STRICT_15M">Strict — Block &gt;15 min before start</option>
            <option value="STRICT_30M">Strict — Block &gt;30 min before start</option>
          </select>
          <span className="sg-control-hint">
            Strict blocks only on transitions that have the SafeGate SIMOPS Safety Gate validator
            (see INSTALL).
          </span>
        </div>

        <div className="sg-control-group">
          <span className="sg-control-label">Four-Eyes Governance Policy</span>
          <label
            className={`sg-toggle-label${adminDisabled ? ' sg-toggle-disabled' : ''}`}
            htmlFor="sg-admin-override-toggle"
            title={
              canAdministerProject
                ? `Allow Jira Project Admins to self-approve permits under an audited ADMIN_SELF_APPROVAL_OVERRIDE entry (requires explicit reason). ${SELF_APPROVAL_DEVIATES_DISCLOSURE}`
                : 'Requires Jira Project Administrator permission (ADMINISTER_PROJECTS)'
            }
          >
            <input
              id="sg-admin-override-toggle"
              type="checkbox"
              checked={Boolean(settings.allowSingleUserAdminOverride)}
              disabled={busy || !canAdministerProject}
              onChange={(e) => onToggleAdminOverride(e.target.checked)}
            />
            <span>Allow single-user admin override</span>
          </label>
          <span className="sg-control-hint">{SELF_APPROVAL_DEVIATES_DISCLOSURE}</span>
        </div>

        <div className="sg-control-group">
          <span className="sg-control-label">Workflow validator</span>
          <label
            className={`sg-toggle-label${adminDisabled ? ' sg-toggle-disabled' : ''}`}
            htmlFor="sg-permit-required-toggle"
          >
            <input
              id="sg-permit-required-toggle"
              type="checkbox"
              checked={settings.permitRequired !== false}
              disabled={busy || !canAdministerProject}
              onChange={(e) => onTogglePermitRequired(e.target.checked)}
            />
            <span>Permit required before work starts</span>
          </label>
          <span className="sg-control-hint">
            Where the SafeGate validator is on a transition, a ticket without an issued SafeGate
            permit cannot pass. Turning this off needs a justification and is audited.
          </span>
        </div>

          {seeder}
        </div>
      </details>

      <div className="sg-command-controls sg-command-emergency">
        <div className="sg-control-group">
          <span className="sg-control-label">Site Emergency Control</span>
          <button
            type="button"
            className="sg-btn sg-btn-danger"
            disabled={adminDisabled}
            title={
              adminTooltip ??
              'Immediately revoke all ISSUED permits in this project to PENDING (one click on a reason)'
            }
            onClick={onOpenEmergencyStop}
          >
            🛑 Emergency Stop — Revoke All Active Permits
          </button>
          {!canAdministerProject && (
            <span className="sg-control-hint">Requires the Jira project Administrators role.</span>
          )}
        </div>
      </div>
    </header>
  );
};
