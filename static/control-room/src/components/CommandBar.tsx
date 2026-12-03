import React from 'react';
import type { FacilityConfig, FacilityPresetId, ProjectFacilitySettings } from '../types';
import { getLocalTimezoneBadge } from '../utils';

interface CommandBarProps {
  projectKey: string;
  facility: FacilityConfig;
  settings: ProjectFacilitySettings;
  isLoading: boolean;
  isUpdatingConfig: boolean;
  seedingPreset: FacilityPresetId | null;
  onRefresh: () => void;
  onChangePreset: (presetId: FacilityPresetId) => void;
  onChangeBuffer: (bufferMinutes: number) => void;
  onSeedDemo: (presetId: FacilityPresetId) => void;
}

export const CommandBar: React.FC<CommandBarProps> = ({
  projectKey,
  facility,
  settings,
  isLoading,
  isUpdatingConfig,
  seedingPreset,
  onRefresh,
  onChangePreset,
  onChangeBuffer,
  onSeedDemo,
}) => {
  const busy = isLoading || isUpdatingConfig || seedingPreset !== null;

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
            onClick={onRefresh}
            disabled={busy}
            title="Refresh live permits and Jira governance status"
          >
            {isLoading ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
      </div>

      <div className="sg-command-controls">
        <div className="sg-control-group">
          <label className="sg-control-label" htmlFor="sg-preset-select">
            Facility Preset
          </label>
          <select
            id="sg-preset-select"
            className="sg-select"
            value={settings.presetId}
            disabled={busy}
            onChange={(e) => onChangePreset(e.target.value as FacilityPresetId)}
          >
            <option value="ENERGY_PLANT">
              Industrial Energy &amp; Process Plant (ENERGY_PLANT)
            </option>
            <option value="DATA_CENTER">
              Hyperscale Critical Data Center (DATA_CENTER)
            </option>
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
            disabled={busy}
            onChange={(e) => onChangeBuffer(Number(e.target.value))}
          >
            <option value="30">30 min (OSHA 1910.252 baseline)</option>
            <option value="60">60 min (NFPA 51B 2019/2024)</option>
            <option value="90">90 min (Extended post-work watch)</option>
            <option value="120">120 min (2h Gas-freeing / purge)</option>
            <option value="180">180 min (3h Maximum safety buffer)</option>
          </select>
        </div>

        <div className="sg-control-group sg-control-seed">
          <span className="sg-control-label">1-Click Demo Facility Seeder</span>
          <div className="sg-seed-buttons">
            <button
              type="button"
              className="sg-btn sg-btn-primary"
              disabled={busy}
              onClick={() => onSeedDemo('ENERGY_PLANT')}
            >
              {seedingPreset === 'ENERGY_PLANT'
                ? 'Seeding Energy Plant…'
                : '⚡ Load Energy Plant Demo'}
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-subtle"
              disabled={busy}
              onClick={() => onSeedDemo('DATA_CENTER')}
            >
              {seedingPreset === 'DATA_CENTER'
                ? 'Seeding Data Center…'
                : '🖥 Load Data Center Demo'}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
