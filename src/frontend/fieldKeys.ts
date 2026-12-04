import type { PermitRecord } from '../core';

/**
 * Key for uncontrolled UI Kit text fields (defaultValue + onChange).
 * Controlled `value` fields drop characters when typing fast, because every keystroke
 * round-trips through the Forge bridge. An uncontrolled field keeps what the user typed;
 * the key only changes when the SAVED value or the permit changes, which remounts the field
 * so it shows the stored text again.
 */
export function savedTextFieldKey(
  prefix: string,
  permit: Pick<PermitRecord, 'issueKey' | 'status' | 'mitigationNotes' | 'supervisorName'>,
): string {
  const saved = prefix === 'sup' ? permit.supervisorName : permit.mitigationNotes;
  return `${prefix}-${permit.issueKey}-${permit.status}-${saved ?? ''}`;
}
