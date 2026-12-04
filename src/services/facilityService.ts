import { FacilityConfig, getFacilityPreset, isBuiltInPresetId } from '../core';
import {
  forgeKvsAdapter,
  getCustomFacility,
  type ProjectFacilitySettings,
  type StorageAdapter,
} from './storage';

export async function getEffectiveFacility(
  settings: ProjectFacilitySettings,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<FacilityConfig> {
  if (settings.presetId === 'CUSTOM') {
    const customDoc = await getCustomFacility(settings.projectKey, storage);
    if (!customDoc || !customDoc.facility || customDoc.facility.zones.length === 0) {
      throw new Error(
        `Fail-closed safety hold: custom facility topology for project "${settings.projectKey}" is missing or unreadable in Forge storage.`,
      );
    }
    return {
      ...customDoc.facility,
      id: 'CUSTOM',
      defaultBufferMinutes: settings.bufferMinutes,
    };
  }

  const presetId = isBuiltInPresetId(settings.presetId) ? settings.presetId : 'ENERGY_PLANT';
  const base = getFacilityPreset(presetId);
  return {
    ...base,
    defaultBufferMinutes: settings.bufferMinutes,
  };
}
