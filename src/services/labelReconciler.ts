import { evaluatePermit, isPermitEffectivelyExpired, isSyntheticDemoKey } from '../core';
import { getEffectiveFacility } from './facilityService';
import { computeDesiredLabels, forgeJiraSyncAdapter } from './jiraSync';
import type { ServiceDeps } from './serviceTypes';
import {
  forgeKvsAdapter,
  getProjectSettings,
  listProjectPermits,
  listRegisteredProjects,
} from './storage';

/** Only permits whose window ended within this many hours are reconciled by the scheduled job. */
export const LABEL_RECONCILE_LOOKBACK_HOURS = 7 * 24;

const PROJECT_KEY_FROM_STORAGE_KEY = /^project:([A-Z0-9_]+):/;

export interface LabelReconcileResult {
  projectsScanned: number;
  updated: string[];
  failed: string[];
}

/**
 * F-12: an ISSUED permit that expires naturally keeps `ptw-issued` in Jira until someone opens
 * its panel. This job (Forge scheduled trigger, hourly) moves recently expired ISSUED permits to
 * `ptw-expired` as the app, writing only when the managed labels differ, so JQL filters and
 * boards stop showing expired permits as live. KVS stays the source of truth: the workflow
 * validator already blocks expired permits.
 */
export async function reconcileExpiredPermitLabels(
  deps: ServiceDeps = {},
): Promise<LabelReconcileResult> {
  const storage = deps.storage ?? forgeKvsAdapter;
  const jira = deps.jira ?? forgeJiraSyncAdapter;
  const nowMs = (deps.now ? deps.now() : new Date()).getTime();
  const result: LabelReconcileResult = { projectsScanned: 0, updated: [], failed: [] };
  if (!jira.reconcileManagedLabels) return result;

  // Review R3: projects come from the registry; a key scan is added for projects that held
  // data before the registry existed (the scan alone is capped by the KVS page limit).
  const registered = await listRegisteredProjects(storage);
  const scanned = (await storage.listByPrefix<unknown>('project:'))
    .map((e) => PROJECT_KEY_FROM_STORAGE_KEY.exec(e.key)?.[1])
    .filter((k): k is string => Boolean(k));
  const projectKeys = Array.from(new Set([...registered, ...scanned])).sort();

  const lookbackMs = LABEL_RECONCILE_LOOKBACK_HOURS * 60 * 60 * 1000;
  for (const projectKey of projectKeys) {
    result.projectsScanned += 1;
    try {
      const [settings, permits] = await Promise.all([
        getProjectSettings(projectKey, storage),
        listProjectPermits(projectKey, storage),
      ]);
      const candidates = permits.filter((p) => {
        if (p.status !== 'ISSUED' || isSyntheticDemoKey(p.issueKey)) return false;
        if (!isPermitEffectivelyExpired(p, nowMs)) return false;
        const endMs = Date.parse(p.endTime);
        return !Number.isNaN(endMs) && nowMs - endMs <= lookbackMs;
      });
      if (candidates.length === 0) continue;
      const facility = await getEffectiveFacility(settings, storage);
      for (const permit of candidates) {
        // One failing issue or project never stops the rest of the run.
        try {
          const evaluation = evaluatePermit(permit, permits, facility, {
            bufferMinutes: settings.bufferMinutes,
          });
          const outcome = await jira.reconcileManagedLabels(permit.issueKey, {
            idle: computeDesiredLabels(permit, evaluation, nowMs),
            inProgress: computeDesiredLabels(permit, evaluation, nowMs, { isInProgressInJira: true }),
          });
          if (outcome === 'updated') result.updated.push(permit.issueKey);
          if (outcome === 'failed') result.failed.push(permit.issueKey);
        } catch (err) {
          result.failed.push(permit.issueKey);
          console.warn(`SafeGate label reconcile failed for ${permit.issueKey}:`, err);
        }
      }
    } catch (err) {
      console.warn(`SafeGate label reconcile skipped project ${projectKey}:`, err);
    }
  }
  if (result.failed.length > 0) {
    console.warn(`SafeGate label reconcile: ${result.failed.length} issue(s) not updated: ${result.failed.join(', ')}`);
  }
  return result;
}

/** Forge scheduled trigger entry point. */
export async function labelReconcileTriggerHandler(): Promise<void> {
  await reconcileExpiredPermitLabels();
}
