import { FacilityConfig, getFacilityPreset } from '../core';
import type { ProjectFacilitySettings } from './storage';

export function getEffectiveFacility(settings: ProjectFacilitySettings): FacilityConfig {
  const base = getFacilityPreset(settings.presetId);
  return {
    ...base,
    defaultBufferMinutes: settings.bufferMinutes,
  };
}