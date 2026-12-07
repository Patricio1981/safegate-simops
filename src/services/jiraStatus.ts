import type { JiraIssueSnapshot } from './jiraSync';

/**
 * Jira puts every board column between the first and the last one in the "In Progress"
 * status category ('indeterminate'). Queue columns such as "Selected for Development"
 * ("Seleccionado para desarrollo" on Spanish sites) therefore look active although no work
 * has started. These normalized names are treated as queued, not as active work.
 * Matching is case-, accent- and whitespace-insensitive; status categories stay the source
 * of truth for every other status, in any language.
 */
const QUEUED_STATUS_NAMES: ReadonlySet<string> = new Set([
  // English
  'selected for development',
  'ready for development',
  'ready for dev',
  'ready to start',
  // Spanish
  'seleccionado para desarrollo',
  'seleccionada para desarrollo',
  'listo para desarrollo',
  'lista para desarrollo',
  'listo para comenzar',
  'listo para iniciar',
  // Portuguese
  'selecionado para desenvolvimento',
  'pronto para desenvolvimento',
  // Jira Service Management waiting statuses (In Progress category, but nobody is working)
  'pending',
  'waiting for customer',
  'waiting for support',
  'waiting for approval',
  'pendiente',
  'esperando al cliente',
  'esperando la asistencia',
  'esperando asistencia',
  'esperando soporte',
  'esperando aprobacion',
  'pendente',
  'aguardando cliente',
  'aguardando suporte',
  'aguardando aprovacao',
]);

export function normalizeStatusName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isQueuedStatusName(name: string | null | undefined): boolean {
  if (!name) return false;
  return QUEUED_STATUS_NAMES.has(normalizeStatusName(name));
}

type StatusLike = Pick<JiraIssueSnapshot, 'statusName' | 'statusCategoryKey'>;

/** True when the Jira status means physical work is under way (In Progress category, not a queue). */
export function isWorkActiveInJira(issue: StatusLike | null | undefined): boolean {
  if (!issue) return false;
  return issue.statusCategoryKey === 'indeterminate' && !isQueuedStatusName(issue.statusName);
}

/** True when work is under way or the ticket is already Done. */
export function isWorkActiveOrDoneInJira(issue: StatusLike | null | undefined): boolean {
  if (!issue) return false;
  return issue.statusCategoryKey === 'done' || isWorkActiveInJira(issue);
}
