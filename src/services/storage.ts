import { kvs } from '@forge/kvs';
import {
  DEFAULT_BUFFER_MINUTES,
  FacilityPresetId,
  PermitRecord,
} from '../core';

export interface ProjectFacilitySettings {
  projectKey: string;
  presetId: FacilityPresetId;
  bufferMinutes: number;
  updatedAt: string;
}

export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
}

const MAX_PROJECT_PERMITS = 200;
const MAX_KVS_VALUE_BYTES = 200_000; // Safe margin below Forge KVS 240 KB per-value limit

function measureJsonUtf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function enforceKvsByteBudget(
  normalizedProject: string,
  map: Record<string, PermitRecord>,
  protectedKey?: string,
): void {
  while (measureJsonUtf8Bytes(map) > MAX_KVS_VALUE_BYTES) {
    const evictable = Object.values(map)
      .filter(
        (p) =>
          p.issueKey !== protectedKey &&
          (p.status === 'CANCELLED' || p.status === 'EXPIRED'),
      )
      .sort((a, b) => a.endTime.localeCompare(b.endTime))[0];
    if (!evictable) {
      throw new Error(
        `Project ${normalizedProject} permit store exceeded safe KVS byte budget (${MAX_KVS_VALUE_BYTES} bytes). Cancel or archive inactive permits before adding more.`,
      );
    }
    delete map[evictable.issueKey];
  }
}

export const forgeKvsAdapter: StorageAdapter = {
  async get<T>(key: string): Promise<T | undefined> {
    return kvs.get<T>(key);
  },
  async set<T>(key: string, value: T): Promise<void> {
    await kvs.set(key, value);
  },
  async delete(key: string): Promise<void> {
    await kvs.delete(key);
  },
};

export function createMemoryStorageAdapter(): StorageAdapter {
  const store = new Map<string, unknown>();
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const value = store.get(key);
      return value === undefined ? undefined : (structuredClone(value) as T);
    },
    async set<T>(key: string, value: T): Promise<void> {
      store.set(key, structuredClone(value));
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
  };
}

function normalizeProjectKey(projectKey: string): string {
  const cleaned = projectKey.trim().toUpperCase();
  if (!cleaned || !/^[A-Z0-9_]+$/.test(cleaned)) {
    throw new Error(`Invalid Jira project key: "${projectKey}"`);
  }
  return cleaned;
}

function settingsKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:config`;
}

function permitsKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:permits`;
}

export function deriveProjectKeyFromIssueKey(issueKey: string): string | null {
  const trimmed = issueKey.trim().toUpperCase();
  const match = /^([A-Z][A-Z0-9_]*)-(\d+)$/.exec(trimmed);
  return match ? match[1] : null;
}

export async function getProjectSettings(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<ProjectFacilitySettings> {
  const normalized = normalizeProjectKey(projectKey);
  const existing = await storage.get<ProjectFacilitySettings>(settingsKey(normalized));
  if (existing && (existing.presetId === 'ENERGY_PLANT' || existing.presetId === 'DATA_CENTER')) {
    const rawBuffer = Number(existing.bufferMinutes);
    return {
      ...existing,
      bufferMinutes: Math.max(
        DEFAULT_BUFFER_MINUTES,
        Math.min(180, Number.isFinite(rawBuffer) ? Math.round(rawBuffer) : DEFAULT_BUFFER_MINUTES),
      ),
    };
  }
  return {
    projectKey: normalized,
    presetId: 'ENERGY_PLANT',
    bufferMinutes: DEFAULT_BUFFER_MINUTES,
    updatedAt: new Date().toISOString(),
  };
}

export async function saveProjectSettings(
  projectKey: string,
  presetId: FacilityPresetId,
  bufferMinutes: number = DEFAULT_BUFFER_MINUTES,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<ProjectFacilitySettings> {
  const normalized = normalizeProjectKey(projectKey);
  const rawBuffer = Number(bufferMinutes);
  // Enforce minimum 30-min federal baseline floor (OSHA 29 CFR 1910.252(a)(2)(iii)(B))
  const safeBuffer = Math.max(
    DEFAULT_BUFFER_MINUTES,
    Math.min(180, Number.isFinite(rawBuffer) ? Math.round(rawBuffer) : DEFAULT_BUFFER_MINUTES),
  );
  const settings: ProjectFacilitySettings = {
    projectKey: normalized,
    presetId,
    bufferMinutes: safeBuffer,
    updatedAt: new Date().toISOString(),
  };
  await storage.set(settingsKey(normalized), settings);
  return settings;
}

export async function getProjectPermitsMap(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<Record<string, PermitRecord>> {
  const normalized = normalizeProjectKey(projectKey);
  const map = await storage.get<Record<string, PermitRecord>>(permitsKey(normalized));
  return map && typeof map === 'object' ? map : {};
}

export async function listProjectPermits(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord[]> {
  const map = await getProjectPermitsMap(projectKey, storage);
  return Object.values(map).sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export async function getPermitByIssueKey(
  projectKey: string,
  issueKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord | null> {
  const map = await getProjectPermitsMap(projectKey, storage);
  return map[issueKey.trim().toUpperCase()] ?? null;
}

export async function upsertProjectPermit(
  projectKey: string,
  permit: PermitRecord,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord[]> {
  const normalizedProject = normalizeProjectKey(projectKey);
  const normalizedKey = permit.issueKey.trim().toUpperCase();
  const map = await getProjectPermitsMap(normalizedProject, storage);

  if (!map[normalizedKey] && Object.keys(map).length >= MAX_PROJECT_PERMITS) {
    // Evict oldest CANCELLED/EXPIRED permit first to stay well under Forge KVS 240KB value limit
    const evictable = Object.values(map)
      .filter((p) => p.status === 'CANCELLED' || p.status === 'EXPIRED')
      .sort((a, b) => a.endTime.localeCompare(b.endTime))[0];
    if (evictable) {
      delete map[evictable.issueKey];
    } else {
      throw new Error(
        `Project ${normalizedProject} reached the maximum active permit capacity (${MAX_PROJECT_PERMITS}).`,
      );
    }
  }

  map[normalizedKey] = {
    ...permit,
    id: normalizedKey,
    issueKey: normalizedKey,
  };
  enforceKvsByteBudget(normalizedProject, map, normalizedKey);
  await storage.set(permitsKey(normalizedProject), map);
  return Object.values(map).sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export async function replaceProjectPermits(
  projectKey: string,
  permits: PermitRecord[],
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord[]> {
  const normalizedProject = normalizeProjectKey(projectKey);
  const map: Record<string, PermitRecord> = {};
  for (const permit of permits.slice(0, MAX_PROJECT_PERMITS)) {
    const key = permit.issueKey.trim().toUpperCase();
    map[key] = { ...permit, id: key, issueKey: key };
  }
  enforceKvsByteBudget(normalizedProject, map);
  await storage.set(permitsKey(normalizedProject), map);
  return Object.values(map).sort((a, b) => a.startTime.localeCompare(b.startTime));
}
