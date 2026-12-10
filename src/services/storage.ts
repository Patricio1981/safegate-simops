import { kvs, WhereConditions } from '@forge/kvs';
import { DEFAULT_BUFFER_MINUTES, resolveProfile, US_REFERENCE_PARAMETERS } from '../core';
import type {
  CustomFacilityDocument,
  ParameterOverrides,
  ProfileParameterId,
  FacilityPresetId,
  PermitRecord,
  ProjectFacilitySettings,
  StartWindowPolicy,
} from '../core';

export type { ProjectFacilitySettings } from '../core';

export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  listByPrefix<T>(prefix: string): Promise<Array<{ key: string; value: T }>>;
}

const MAX_KVS_VALUE_BYTES = 200_000; // Safe margin below Forge KVS 240 KB per-value limit

function measureJsonUtf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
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
  async listByPrefix<T>(prefix: string): Promise<Array<{ key: string; value: T }>> {
    const items: Array<{ key: string; value: T }> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) {
        q = q.cursor(cursor);
      }
      const res = await q.getMany<T>();
      for (const entry of res.results) {
        items.push({ key: entry.key, value: entry.value });
      }
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return items;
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
    async listByPrefix<T>(prefix: string): Promise<Array<{ key: string; value: T }>> {
      const results: Array<{ key: string; value: T }> = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix)) {
          results.push({ key: k, value: structuredClone(v) as T });
        }
      }
      return results;
    },
  };
}

/**
 * Review R3: registry of projects that hold SafeGate data, so background jobs find every project
 * with one read instead of scanning (and being capped by) every stored permit key.
 */
const PROJECT_REGISTRY_KEY = 'safegate:projects';

async function registerProject(normalizedProjectKey: string, storage: StorageAdapter): Promise<void> {
  const current = (await storage.get<string[]>(PROJECT_REGISTRY_KEY)) ?? [];
  if (Array.isArray(current) && current.includes(normalizedProjectKey)) return;
  const next = Array.from(new Set([...(Array.isArray(current) ? current : []), normalizedProjectKey])).sort();
  await storage.set(PROJECT_REGISTRY_KEY, next);
}

export async function listRegisteredProjects(
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<string[]> {
  const current = await storage.get<string[]>(PROJECT_REGISTRY_KEY);
  return Array.isArray(current) ? current.filter((k) => typeof k === 'string') : [];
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

function legacyPermitsKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:permits`;
}

function permitKeyPrefix(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:permit:`;
}

function permitItemKey(projectKey: string, issueKey: string): string {
  return `${permitKeyPrefix(projectKey)}${issueKey.trim().toUpperCase()}`;
}

export function deriveProjectKeyFromIssueKey(issueKey: string): string | null {
  const trimmed = issueKey.trim().toUpperCase();
  const match = /^([A-Z][A-Z0-9_]*)-(\d+)$/.exec(trimmed);
  return match ? match[1] : null;
}

export function normalizeStartWindowPolicy(value: unknown): StartWindowPolicy {
  if (value === 'STRICT_15M' || value === 'STRICT_30M' || value === 'FLEXIBLE') {
    return value;
  }
  return 'FLEXIBLE';
}

/** Keeps only known parameter IDs with numeric values that the profile allows (stricter-only). */
export function normalizeParameterOverrides(value: unknown): ParameterOverrides {
  if (!value || typeof value !== 'object') return {};
  const resolved = resolveProfile(value as ParameterOverrides);
  const out: ParameterOverrides = {};
  for (const def of US_REFERENCE_PARAMETERS) {
    const raw = (value as Record<string, unknown>)[def.id];
    if (typeof raw === 'number' && resolved[def.id] !== def.defaultValue) {
      out[def.id] = resolved[def.id];
    }
  }
  return out;
}

export async function getProjectSettings(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<ProjectFacilitySettings> {
  const normalized = normalizeProjectKey(projectKey);
  const existing = await storage.get<ProjectFacilitySettings>(settingsKey(normalized));
  if (
    existing &&
    (existing.presetId === 'ENERGY_PLANT' ||
      existing.presetId === 'DATA_CENTER' ||
      existing.presetId === 'CUSTOM')
  ) {
    const rawBuffer = Number(existing.bufferMinutes);
    return {
      ...existing,
      bufferMinutes: Math.max(
        DEFAULT_BUFFER_MINUTES,
        Math.min(180, Number.isFinite(rawBuffer) ? Math.round(rawBuffer) : DEFAULT_BUFFER_MINUTES),
      ),
      allowSingleUserAdminOverride: Boolean(existing.allowSingleUserAdminOverride),
      startWindowPolicy: normalizeStartWindowPolicy(existing.startWindowPolicy),
      parameterOverrides: normalizeParameterOverrides(existing.parameterOverrides),
      // Anything but an explicit false means required (fail closed).
      permitRequired: existing.permitRequired !== false,
    };
  }
  return {
    projectKey: normalized,
    presetId: 'DATA_CENTER',
    bufferMinutes: DEFAULT_BUFFER_MINUTES,
    allowSingleUserAdminOverride: false,
    startWindowPolicy: 'FLEXIBLE',
    permitRequired: true,
    updatedAt: new Date().toISOString(),
  };
}

export async function saveProjectSettings(
  projectKey: string,
  presetId: FacilityPresetId,
  bufferMinutes: number = DEFAULT_BUFFER_MINUTES,
  storage: StorageAdapter = forgeKvsAdapter,
  options: {
    allowSingleUserAdminOverride?: boolean;
    startWindowPolicy?: StartWindowPolicy;
    /** Omit to keep the stored overrides unchanged. */
    parameterOverrides?: ParameterOverrides;
    /** Omit to keep the stored value (default: required). */
    permitRequired?: boolean;
  } = {},
): Promise<ProjectFacilitySettings> {
  const normalized = normalizeProjectKey(projectKey);
  await registerProject(normalized, storage);
  const previous = await storage.get<ProjectFacilitySettings>(settingsKey(normalized));
  const parameterOverrides = normalizeParameterOverrides(
    options.parameterOverrides !== undefined
      ? options.parameterOverrides
      : previous?.parameterOverrides,
  );
  const rawBuffer = Number(bufferMinutes);
  // SafeGate 30-min default buffer floor, informed by the OSHA 29 CFR 1910.252(a)(2)(iii)(B) fire watch
  // (OSHA does not require a buffer between permits)
  const safeBuffer = Math.max(
    DEFAULT_BUFFER_MINUTES,
    Math.min(180, Number.isFinite(rawBuffer) ? Math.round(rawBuffer) : DEFAULT_BUFFER_MINUTES),
  );
  const settings: ProjectFacilitySettings = {
    projectKey: normalized,
    presetId,
    bufferMinutes: safeBuffer,
    allowSingleUserAdminOverride: Boolean(options.allowSingleUserAdminOverride),
    startWindowPolicy: normalizeStartWindowPolicy(options.startWindowPolicy),
    parameterOverrides,
    permitRequired:
      options.permitRequired !== undefined
        ? options.permitRequired !== false
        : previous?.permitRequired !== false,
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
  const map: Record<string, PermitRecord> = {};
  const legacy = await storage.get<Record<string, PermitRecord>>(legacyPermitsKey(normalized));
  if (legacy && typeof legacy === 'object') {
    for (const [k, v] of Object.entries(legacy)) {
      if (v && v.issueKey) {
        map[v.issueKey.trim().toUpperCase() || k.trim().toUpperCase()] = v;
      }
    }
  }
  const entries = await storage.listByPrefix<PermitRecord>(permitKeyPrefix(normalized));
  for (const entry of entries) {
    if (entry.value && entry.value.issueKey) {
      map[entry.value.issueKey.trim().toUpperCase()] = entry.value;
    }
  }
  return map;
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
  const normalizedProject = normalizeProjectKey(projectKey);
  const normalizedIssue = issueKey.trim().toUpperCase();
  const direct = await storage.get<PermitRecord>(permitItemKey(normalizedProject, normalizedIssue));
  if (direct) return direct;
  const map = await getProjectPermitsMap(normalizedProject, storage);
  return map[normalizedIssue] ?? null;
}

export async function upsertProjectPermit(
  projectKey: string,
  permit: PermitRecord,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord[]> {
  const normalizedProject = normalizeProjectKey(projectKey);
  await registerProject(normalizedProject, storage);
  const normalizedKey = permit.issueKey.trim().toUpperCase();
  const record: PermitRecord = {
    ...permit,
    id: normalizedKey,
    issueKey: normalizedKey,
  };

  // Per-permit KVS key eliminates cross-permit read-modify-write lost updates
  if (measureJsonUtf8Bytes(record) > MAX_KVS_VALUE_BYTES) {
    throw new Error(
      `Permit ${normalizedKey} exceeds safe Forge KVS per-item byte budget (${MAX_KVS_VALUE_BYTES} bytes).`,
    );
  }
  await storage.set(permitItemKey(normalizedProject, normalizedKey), record);
  const listed = await listProjectPermits(normalizedProject, storage);
  // Read-your-own-writes overlay: Forge KVS query indexes can be briefly eventually consistent.
  const byIssueKey = new Map(listed.map((p) => [p.issueKey, p]));
  byIssueKey.set(normalizedKey, record);
  return Array.from(byIssueKey.values()).sort((a, b) => a.startTime.localeCompare(b.startTime));
}

function customFacilityKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:custom_facility`;
}

export async function getCustomFacility(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<CustomFacilityDocument | null> {
  const normalized = normalizeProjectKey(projectKey);
  const doc = await storage.get<CustomFacilityDocument>(customFacilityKey(normalized));
  if (!doc || !doc.facility || !Array.isArray(doc.facility.zones)) {
    return null;
  }
  return doc;
}

export async function saveCustomFacility(
  projectKey: string,
  doc: CustomFacilityDocument,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<CustomFacilityDocument> {
  const normalized = normalizeProjectKey(projectKey);
  if (measureJsonUtf8Bytes(doc) > MAX_KVS_VALUE_BYTES) {
    throw new Error(
      `Custom facility topology for project ${normalized} exceeds safe Forge KVS byte budget (${MAX_KVS_VALUE_BYTES} bytes).`,
    );
  }
  await storage.set(customFacilityKey(normalized), doc);
  return doc;
}

function emergencyStopKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:emergency_stop`;
}

export interface EmergencyStopState {
  active: boolean;
  reason: string;
  triggeredAt: string;
  triggeredByDisplayName: string;
  revokedIssueKeys: string[];
  acknowledgedAt?: string;
  acknowledgedByDisplayName?: string;
  /** F-03 (v3.9.0): the all-clear note the admin wrote to resume. */
  allClearNote?: string;
}

export async function getEmergencyStopState(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<EmergencyStopState | null> {
  const state = await storage.get<EmergencyStopState>(emergencyStopKey(projectKey));
  if (!state || typeof state.active !== 'boolean') {
    return null;
  }
  return state;
}

export async function saveEmergencyStopState(
  projectKey: string,
  state: EmergencyStopState,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<EmergencyStopState> {
  await storage.set(emergencyStopKey(projectKey), state);
  return state;
}

function configAuditKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:config_audit`;
}

export interface FacilityConfigAuditEntry {
  timestamp: string;
  actorAccountId: string;
  actorDisplayName?: string;
  eventType?:
    | 'CONFIG_CHANGE'
    | 'EMERGENCY_STOP'
    | 'EMERGENCY_STOP_ACKNOWLEDGED'
    | 'SELF_APPROVAL_OVERRIDE_USED'
    | 'PARAMETER_CHANGE'
    | 'DEMO_SEED';
  previousPresetId: FacilityPresetId;
  nextPresetId: FacilityPresetId;
  previousBufferMinutes: number;
  nextBufferMinutes: number;
  previousAllowSingleUserAdminOverride?: boolean;
  nextAllowSingleUserAdminOverride?: boolean;
  previousStartWindowPolicy?: StartWindowPolicy;
  nextStartWindowPolicy?: StartWindowPolicy;
  previousPermitRequired?: boolean;
  nextPermitRequired?: boolean;
  overrideReason?: string;
  topologyVersion?: number;
  zonesChanged?: string[];
  removedRestrictions?: string[];
  emergencyStopReason?: string;
  revokedIssueKeys?: string[];
  parameterId?: ProfileParameterId;
  previousValue?: number;
  nextValue?: number;
  /** DEMO_SEED: issue keys created by the demo seeder and how many were seeded as ISSUED. */
  seededIssueKeys?: string[];
  seededIssuedCount?: number;
}

/**
 * Configuration audit events kept per project (newest first). Older events beyond this count,
 * or beyond the Forge KVS per-value size budget, are dropped; the export states the limit.
 */
export const CONFIG_AUDIT_RETENTION = 500;

export async function appendConfigAuditEntry(
  projectKey: string,
  entry: FacilityConfigAuditEntry,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<FacilityConfigAuditEntry[]> {
  const key = configAuditKey(projectKey);
  const existing = (await storage.get<FacilityConfigAuditEntry[]>(key)) ?? [];
  const next = [entry, ...existing].slice(0, CONFIG_AUDIT_RETENTION);
  while (next.length > 1 && measureJsonUtf8Bytes(next) > MAX_KVS_VALUE_BYTES) {
    next.pop();
  }
  await storage.set(key, next);
  return next;
}

export async function listConfigAuditEntries(
  projectKey: string,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<FacilityConfigAuditEntry[]> {
  return (await storage.get<FacilityConfigAuditEntry[]>(configAuditKey(projectKey))) ?? [];
}

export async function replaceProjectPermits(
  projectKey: string,
  permits: PermitRecord[],
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord[]> {
  const normalizedProject = normalizeProjectKey(projectKey);
  await registerProject(normalizedProject, storage);
  const normalized = permits.map((permit) => {
    const key = permit.issueKey.trim().toUpperCase();
    return { ...permit, id: key, issueKey: key };
  });

  const existingEntries = await storage.listByPrefix<PermitRecord>(
    permitKeyPrefix(normalizedProject),
  );
  const nextKeys = new Set(normalized.map((p) => permitItemKey(normalizedProject, p.issueKey)));
  const deletions = existingEntries
    .filter((e) => !nextKeys.has(e.key))
    .map((e) => storage.delete(e.key));
  await Promise.all([
    ...deletions,
    storage.delete(legacyPermitsKey(normalizedProject)),
    ...normalized.map((p) => storage.set(permitItemKey(normalizedProject, p.issueKey), p)),
  ]);
  return normalized.sort((a, b) => a.startTime.localeCompare(b.startTime));
}
