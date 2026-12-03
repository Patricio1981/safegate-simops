import { kvs, WhereConditions } from '@forge/kvs';
import { DEFAULT_BUFFER_MINUTES } from '../core';
import type { FacilityPresetId, PermitRecord, ProjectFacilitySettings } from '../core';

export type { ProjectFacilitySettings } from '../core';

export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  listByPrefix?<T>(prefix: string): Promise<Array<{ key: string; value: T }>>;
}

const MAX_PROJECT_PERMITS = 200;
const MAX_KVS_VALUE_BYTES = 200_000; // Safe margin below Forge KVS 240 KB per-value limit

// In-process per-project serialization queue for custom legacy StorageAdapters that omit
// `listByPrefix`. Production Forge KVS always uses per-permit keys and never relies on this queue.
const projectWriteQueues = new Map<string, Promise<unknown>>();

async function withProjectWriteLock<T>(projectKey: string, task: () => Promise<T>): Promise<T> {
  const prev = projectWriteQueues.get(projectKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  projectWriteQueues.set(projectKey, tail);
  try {
    return await next;
  } finally {
    if (projectWriteQueues.get(projectKey) === tail) {
      projectWriteQueues.delete(projectKey);
    }
  }
}

function measureJsonUtf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** Legacy single-key adapter budget guard (Forge KVS uses per-permit values). */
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
      allowSingleUserAdminOverride: Boolean(existing.allowSingleUserAdminOverride),
    };
  }
  return {
    projectKey: normalized,
    presetId: 'ENERGY_PLANT',
    bufferMinutes: DEFAULT_BUFFER_MINUTES,
    allowSingleUserAdminOverride: false,
    updatedAt: new Date().toISOString(),
  };
}

export async function saveProjectSettings(
  projectKey: string,
  presetId: FacilityPresetId,
  bufferMinutes: number = DEFAULT_BUFFER_MINUTES,
  storage: StorageAdapter = forgeKvsAdapter,
  options: { allowSingleUserAdminOverride?: boolean } = {},
): Promise<ProjectFacilitySettings> {
  const normalized = normalizeProjectKey(projectKey);
  const rawBuffer = Number(bufferMinutes);
  // Enforce conservative 30-min default floor (policy informed by OSHA 29 CFR 1910.252(a)(2)(iii)(B))
  const safeBuffer = Math.max(
    DEFAULT_BUFFER_MINUTES,
    Math.min(180, Number.isFinite(rawBuffer) ? Math.round(rawBuffer) : DEFAULT_BUFFER_MINUTES),
  );
  const settings: ProjectFacilitySettings = {
    projectKey: normalized,
    presetId,
    bufferMinutes: safeBuffer,
    allowSingleUserAdminOverride: Boolean(options.allowSingleUserAdminOverride),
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
  if (storage.listByPrefix) {
    const entries = await storage.listByPrefix<PermitRecord>(permitKeyPrefix(normalized));
    for (const entry of entries) {
      if (entry.value && entry.value.issueKey) {
        map[entry.value.issueKey.trim().toUpperCase()] = entry.value;
      }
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
  if (storage.listByPrefix) {
    const direct = await storage.get<PermitRecord>(permitItemKey(normalizedProject, normalizedIssue));
    if (direct) return direct;
  }
  const map = await getProjectPermitsMap(normalizedProject, storage);
  return map[normalizedIssue] ?? null;
}

export async function upsertProjectPermit(
  projectKey: string,
  permit: PermitRecord,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<PermitRecord[]> {
  const normalizedProject = normalizeProjectKey(projectKey);
  const normalizedKey = permit.issueKey.trim().toUpperCase();
  const record: PermitRecord = {
    ...permit,
    id: normalizedKey,
    issueKey: normalizedKey,
  };

  if (storage.listByPrefix) {
    // Per-permit KVS key eliminates cross-permit read-modify-write lost updates
    if (measureJsonUtf8Bytes(record) > MAX_KVS_VALUE_BYTES) {
      throw new Error(
        `Permit ${normalizedKey} exceeds safe Forge KVS per-item byte budget (${MAX_KVS_VALUE_BYTES} bytes).`,
      );
    }
    await storage.set(permitItemKey(normalizedProject, normalizedKey), record);
    const listed = await listProjectPermits(normalizedProject, storage);
    // Read-your-own-writes overlay: Forge KVS query indexes can be briefly eventually consistent.
    const byIssueKey = new Map(listed.map((permit) => [permit.issueKey, permit]));
    byIssueKey.set(normalizedKey, record);
    return Array.from(byIssueKey.values()).sort((a, b) =>
      a.startTime.localeCompare(b.startTime),
    );
  }

  return withProjectWriteLock(normalizedProject, async () => {
    const map = await getProjectPermitsMap(normalizedProject, storage);

    if (!map[normalizedKey] && Object.keys(map).length >= MAX_PROJECT_PERMITS) {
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

    map[normalizedKey] = record;
    enforceKvsByteBudget(normalizedProject, map, normalizedKey);
    await storage.set(legacyPermitsKey(normalizedProject), map);
    return Object.values(map).sort((a, b) => a.startTime.localeCompare(b.startTime));
  });
}

function configAuditKey(projectKey: string): string {
  return `project:${normalizeProjectKey(projectKey)}:config_audit`;
}

export interface FacilityConfigAuditEntry {
  timestamp: string;
  actorAccountId: string;
  previousPresetId: FacilityPresetId;
  nextPresetId: FacilityPresetId;
  previousBufferMinutes: number;
  nextBufferMinutes: number;
  previousAllowSingleUserAdminOverride?: boolean;
  nextAllowSingleUserAdminOverride?: boolean;
}

export async function appendConfigAuditEntry(
  projectKey: string,
  entry: FacilityConfigAuditEntry,
  storage: StorageAdapter = forgeKvsAdapter,
): Promise<FacilityConfigAuditEntry[]> {
  const key = configAuditKey(projectKey);
  const existing = (await storage.get<FacilityConfigAuditEntry[]>(key)) ?? [];
  const next = [entry, ...existing].slice(0, 50);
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
  const bounded = permits.slice(0, MAX_PROJECT_PERMITS).map((permit) => {
    const key = permit.issueKey.trim().toUpperCase();
    return { ...permit, id: key, issueKey: key };
  });

  if (storage.listByPrefix) {
    const existingEntries = await storage.listByPrefix<PermitRecord>(
      permitKeyPrefix(normalizedProject),
    );
    const nextKeys = new Set(bounded.map((p) => permitItemKey(normalizedProject, p.issueKey)));
    const deletions = existingEntries
      .filter((e) => !nextKeys.has(e.key))
      .map((e) => storage.delete(e.key));
    await Promise.all([
      ...deletions,
      storage.delete(legacyPermitsKey(normalizedProject)),
      ...bounded.map((p) => storage.set(permitItemKey(normalizedProject, p.issueKey), p)),
    ]);
    return bounded.sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  return withProjectWriteLock(normalizedProject, async () => {
    const map: Record<string, PermitRecord> = {};
    for (const p of bounded) {
      map[p.issueKey] = p;
    }
    enforceKvsByteBudget(normalizedProject, map);
    await storage.set(legacyPermitsKey(normalizedProject), map);
    return Object.values(map).sort((a, b) => a.startTime.localeCompare(b.startTime));
  });
}
