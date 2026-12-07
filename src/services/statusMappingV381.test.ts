import { describe, expect, it } from 'vitest';
import { DATA_CENTER_FACILITY, evaluatePermit, PermitRecord } from '../core';
import { classifyGovernanceWarning } from './governance';
import type { JiraIssueSnapshot } from './jiraSync';
import { isWorkActiveInJira } from './jiraStatus';

// Blind customer evaluation, 7 Dec 2026: a company-managed Kanban board in Spanish puts
// "Seleccionado para desarrollo" (Selected for Development) in Jira's In Progress status
// category although no work has started. The panel then showed "Permit revoked while in
// progress" for a permit that was never issued.

const NOW = new Date('2026-12-07T08:00:00.000Z');

const permit: PermitRecord = {
  id: 'PNS-1',
  issueKey: 'PNS-1',
  title: 'Izaje',
  zoneId: 'HALL_A',
  hazards: ['HOT_WORK'],
  startTime: '2026-12-07T12:00:00.000Z',
  endTime: '2026-12-07T14:00:00.000Z',
  status: 'PENDING',
  completedChecklistIds: [],
};

function issue(statusName: string, statusCategoryKey: string, labels: string[] = []): JiraIssueSnapshot {
  return {
    issueKey: 'PNS-1',
    projectKey: 'PNS',
    summary: 'Izaje',
    statusName,
    statusCategoryKey,
    labels,
    assigneeDisplayName: null,
  };
}

describe('v3.8.1 Jira status mapping (queued statuses are not active work)', () => {
  it('treats Selected for Development (EN/ES/PT) as queued even in the In Progress category', () => {
    for (const name of [
      'Selected for Development',
      'Seleccionado para desarrollo',
      'SELECCIONADO PARA DESARROLLO',
      'Selecionado para desenvolvimento',
      'Ready for Development',
      'Listo para desarrollo',
    ]) {
      expect(isWorkActiveInJira(issue(name, 'indeterminate'))).toBe(false);
    }
  });

  it('keeps real in-progress statuses active, in any language, and To Do / Done inactive', () => {
    expect(isWorkActiveInJira(issue('In Progress', 'indeterminate'))).toBe(true);
    expect(isWorkActiveInJira(issue('En curso', 'indeterminate'))).toBe(true);
    expect(isWorkActiveInJira(issue('En progreso', 'indeterminate'))).toBe(true);
    expect(isWorkActiveInJira(issue('Work in progress', 'indeterminate'))).toBe(true);
    expect(isWorkActiveInJira(issue('Por hacer', 'new'))).toBe(false);
    expect(isWorkActiveInJira(issue('Listo', 'done'))).toBe(false);
  });

  it('raises no governance alert for a PENDING permit on a "Seleccionado para desarrollo" ticket', () => {
    const evaluation = evaluatePermit(permit, [permit], DATA_CENTER_FACILITY);
    const warning = classifyGovernanceWarning(
      permit,
      evaluation,
      issue('Seleccionado para desarrollo', 'indeterminate', ['simops-invalidated']),
      NOW,
    );
    expect(warning).toBeNull();
  });

  it('never says "revoked" for a permit that was never revoked, even if the Jira label is present', () => {
    const evaluation = evaluatePermit(permit, [permit], DATA_CENTER_FACILITY);
    const warning = classifyGovernanceWarning(
      permit,
      evaluation,
      issue('En curso', 'indeterminate', ['simops-invalidated']),
      NOW,
    );
    expect(warning?.category).toBe('NO_ISSUED_PERMIT');
    expect(warning?.message).not.toMatch(/revoked/i);
  });

  it('still reports REVOKED_IN_PROGRESS when the permit carries revokedAt', () => {
    const revoked = { ...permit, revokedAt: '2026-12-07T07:30:00.000Z' };
    const evaluation = evaluatePermit(revoked, [revoked], DATA_CENTER_FACILITY);
    const warning = classifyGovernanceWarning(revoked, evaluation, issue('En curso', 'indeterminate'), NOW);
    expect(warning?.category).toBe('REVOKED_IN_PROGRESS');
  });
});

// E2E review, 7 Dec 2026 (finding E2): Jira Service Management puts its waiting statuses
// ("Pending", "Waiting for customer", "Waiting for support") in the In Progress category.
// EVSG-13 in "Pending" raised a governance alert although nobody was working.
describe('v3.8.1 JSM waiting statuses are not active work', () => {
  it('treats JSM waiting statuses (EN/ES/PT) as not active', () => {
    for (const name of [
      'Pending',
      'Waiting for customer',
      'Waiting for support',
      'Waiting for approval',
      'Pendiente',
      'Esperando al cliente',
      'Esperando la asistencia',
      'Esperando soporte',
      'Esperando aprobación',
      'Pendente',
      'Aguardando cliente',
      'Aguardando suporte',
      'Aguardando aprovação',
    ]) {
      expect(isWorkActiveInJira(issue(name, 'indeterminate'))).toBe(false);
    }
  });

  it('still treats JSM "Work in progress" / "En curso" as active', () => {
    expect(isWorkActiveInJira(issue('Work in progress', 'indeterminate'))).toBe(true);
    expect(isWorkActiveInJira(issue('Trabajo en curso', 'indeterminate'))).toBe(true);
  });
});
