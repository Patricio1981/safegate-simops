import type { GasReadingRecord, HazardClass, PermitRecord } from './types';

/**
 * "US reference profile based on public OSHA/NRC text" (R-53).
 *
 * One profile per project. Each numeric parameter has a default, a visible source (an extract ID
 * from the SafeGate normative corpus, or the label "SafeGate default"), and a floor that a
 * Project Admin can never loosen: values may only be made stricter. Logic rules (SIMOPS matrix,
 * testing order, Four-Eyes, Emergency Stop) are not parameters and stay fixed.
 *
 * This is not a compliance claim. Sites remain responsible for their own standard.
 */

export type ProfileParameterId =
  | 'o2MinPct'
  | 'o2MaxPct'
  | 'lelConfinedPct'
  | 'lelHotWorkPct'
  | 'h2sMaxPpm'
  | 'coMaxPpm'
  | 'readingValidityMinutes';

export type ParameterOverrides = Partial<Record<ProfileParameterId, number>>;

export type ResolvedProfile = Record<ProfileParameterId, number>;

/**
 * How a reading is compared against the parameter value.
 * - `GTE`: reading must be at least the value (oxygen lower bound).
 * - `LTE`: reading must not exceed the value.
 * - `LT`: reading must be below the value.
 */
export type ReadingComparator = 'GTE' | 'LTE' | 'LT';

export interface ProfileParameterDefinition {
  id: ProfileParameterId;
  label: string;
  unit: string;
  defaultValue: number;
  /** Loosest value an admin may set (inclusive unless `floorExclusive`). */
  floor: number;
  floorExclusive?: boolean;
  /** Hard bounds of the input, independent of the floor. */
  min: number;
  max: number;
  /** Which direction is stricter. */
  stricter: 'LOWER' | 'HIGHER';
  comparator?: ReadingComparator;
  /** Visible source: corpus extract IDs or "SafeGate default". */
  source: string;
  /** Not adjustable: shown in the profile, but no value other than the default is accepted. */
  fixed?: boolean;
  sourceNote?: string;
}

export const PROFILE_NAME = 'US reference profile (based on public OSHA/NIOSH/NRC text)';

export const US_REFERENCE_PARAMETERS: ProfileParameterDefinition[] = [
  {
    id: 'o2MinPct',
    label: 'Oxygen, lowest acceptable reading',
    unit: '% O2',
    defaultValue: 19.5,
    floor: 19.5,
    min: 19.5,
    max: 23.4,
    stricter: 'HIGHER',
    comparator: 'GTE',
    source: 'OSHA 29 CFR 1910.146(b) "Hazardous atmosphere" (3)',
  },
  {
    id: 'o2MaxPct',
    label: 'Oxygen, highest acceptable reading',
    unit: '% O2',
    defaultValue: 23.5,
    floor: 23.5,
    min: 19.6,
    max: 23.5,
    stricter: 'LOWER',
    comparator: 'LTE',
    source: 'OSHA 29 CFR 1910.146(b) "Hazardous atmosphere" (3)',
  },
  {
    id: 'lelConfinedPct',
    label: 'Flammables, confined-space entry (reading must be below)',
    unit: '% LEL',
    defaultValue: 10,
    floor: 10,
    min: 1,
    max: 10,
    stricter: 'LOWER',
    comparator: 'LT',
    source: 'OSHA 29 CFR 1910.146(b) "Hazardous atmosphere" (1)',
    sourceNote: 'OSHA defines a hazardous atmosphere as flammables in excess of 10% of the LFL.',
  },
  {
    id: 'lelHotWorkPct',
    label: 'Flammables, hot work (highest acceptable reading)',
    unit: '% LEL',
    defaultValue: 0,
    floor: 0,
    min: 0,
    max: 0,
    stricter: 'LOWER',
    comparator: 'LTE',
    fixed: true,
    source: 'SafeGate rule',
    sourceNote:
      'Fixed at 0 % LEL: hot work needs a gas-free reading, the same value the hot-work checklist asks for. Not adjustable (v3.9.0).',
  },
  {
    id: 'h2sMaxPpm',
    label: 'Hydrogen sulfide, highest acceptable spot reading',
    unit: 'ppm H2S',
    defaultValue: 10,
    floor: 20,
    min: 1,
    max: 20,
    stricter: 'LOWER',
    comparator: 'LTE',
    source: 'Default: NIOSH REL ceiling 10 ppm. Floor: OSHA 29 CFR 1910.1000 Table Z-2 ceiling 20 ppm',
  },
  {
    id: 'coMaxPpm',
    label: 'Carbon monoxide, highest acceptable spot reading',
    unit: 'ppm CO',
    defaultValue: 35,
    floor: 50,
    min: 1,
    max: 50,
    stricter: 'LOWER',
    comparator: 'LTE',
    source: 'Default: NIOSH REL TWA 35 ppm. Floor: OSHA PEL TWA 50 ppm (as reported by NIOSH)',
    sourceNote: 'TWA values used as a conservative spot-reading limit (SafeGate method).',
  },
  {
    id: 'readingValidityMinutes',
    label: 'Gas reading validity (at issue and when work starts)',
    unit: 'min',
    defaultValue: 60,
    floor: 60,
    min: 15,
    max: 60,
    stricter: 'LOWER',
    source: 'SafeGate rule',
    sourceNote:
      'No public number found, so SafeGate fixes the loosest value at 60 min. The latest reading must be this recent when the permit is issued (measured at the window start if issued early) and again when the Jira ticket moves to work in progress. It can only be made shorter.',
  },
];

/** Fixed, non-editable reference values shown with the profile so every number has a source. */
export const US_REFERENCE_FIXED_VALUES: Array<{ label: string; value: string; source: string }> = [
  {
    label: 'Post-hot-work fire watch / site safety buffer floor',
    value: '30 min (60 min option available)',
    source:
      'SafeGate default buffer, informed by OSHA 1910.252(a)(2)(iii)(B) 30-min fire watch; OSHA does not require a buffer between permits. 60-min option: NFPA 51B reference, text not verified by SafeGate',
  },
  {
    label: 'Combustibles clearance (checklist text)',
    value: '35 ft (10.7 m)',
    source: 'OSHA 29 CFR 1910.252(a)(2)(vii)',
  },
  {
    label: 'Radiation boundary',
    value: 'below 2 mrem in any one hour',
    source: 'NRC 10 CFR 20.1301(a)(2)',
  },
  {
    label: 'Maximum permit window',
    value: '24 h',
    source: 'SafeGate limit (UK HSE HSG250 asks for a time limit but sets no number)',
  },
  {
    label: 'Handover confirmation for long or overnight windows',
    value: 'over 12 h or crossing midnight UTC',
    source: 'SafeGate default (UK HSE HSG250 shift handover guidance)',
  },
];

export const PROFILE_FIXED_LOGIC =
  'Fixed logic (not parameters): SIMOPS matrix, testing order O2 then flammables then toxics (OSHA 29 CFR 1910.146(c)(5)(ii)(C) and (d)(5)(iii)), Four-Eyes issuing, checklist reset on scope change, Emergency Stop.';

const DEFINITION_BY_ID = new Map(US_REFERENCE_PARAMETERS.map((d) => [d.id, d]));

export function getParameterDefinition(id: string): ProfileParameterDefinition | undefined {
  return DEFINITION_BY_ID.get(id as ProfileParameterId);
}

function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/**
 * Returns an error message when `value` is not allowed for `id`, or null when it is allowed.
 * `current` is the profile the change would apply to, used for cross-checks (O2 min < max).
 */
export function validateParameterValue(
  id: string,
  value: unknown,
  current: ResolvedProfile = defaultProfile(),
): string | null {
  const def = getParameterDefinition(id);
  if (!def) return `Unknown parameter "${String(id)}".`;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return `${def.label}: enter a number.`;
  }
  const v = roundTo(value, 1);
  if (v < def.min || v > def.max) {
    return `${def.label}: allowed range is ${def.min} to ${def.max} ${def.unit}.`;
  }
  const looser =
    def.stricter === 'LOWER'
      ? def.floorExclusive
        ? v >= def.floor
        : v > def.floor
      : def.floorExclusive
        ? v <= def.floor
        : v < def.floor;
  if (looser) {
    return `${def.label}: ${v} ${def.unit} is looser than the profile floor (${def.floorExclusive ? (def.stricter === 'LOWER' ? 'below ' : 'above ') : ''}${def.floor} ${def.unit}). Values can only be made stricter.`;
  }
  if (id === 'o2MinPct' && v >= current.o2MaxPct) {
    return 'Oxygen lowest acceptable reading must be below the highest acceptable reading.';
  }
  if (id === 'o2MaxPct' && v <= current.o2MinPct) {
    return 'Oxygen highest acceptable reading must be above the lowest acceptable reading.';
  }
  return null;
}

/**
 * How a project value compares with the US reference default (v3.7.1, G1). Values between the
 * default and the floor are allowed but are LOOSER than the reference, so the UI must not call
 * them "stricter".
 */
export function compareToReference(id: string, value: number): 'DEFAULT' | 'STRICTER' | 'LOOSER' {
  const def = getParameterDefinition(id);
  if (!def || value === def.defaultValue) return 'DEFAULT';
  const tighter = def.stricter === 'LOWER' ? value < def.defaultValue : value > def.defaultValue;
  return tighter ? 'STRICTER' : 'LOOSER';
}

export function defaultProfile(): ResolvedProfile {
  const out = {} as ResolvedProfile;
  for (const def of US_REFERENCE_PARAMETERS) out[def.id] = def.defaultValue;
  return out;
}

/**
 * Applies stored overrides on top of the defaults. Any stored value that is not allowed
 * (corrupt or looser than the floor) is ignored and the default is used: fail closed.
 */
export function resolveProfile(overrides?: ParameterOverrides | null): ResolvedProfile {
  const profile = defaultProfile();
  if (!overrides || typeof overrides !== 'object') return profile;
  for (const def of US_REFERENCE_PARAMETERS) {
    const raw = overrides[def.id];
    if (raw === undefined) continue;
    if (validateParameterValue(def.id, raw, profile) === null) {
      profile[def.id] = roundTo(raw as number, 1);
    }
  }
  if (profile.o2MinPct >= profile.o2MaxPct) {
    profile.o2MinPct = 19.5;
    profile.o2MaxPct = 23.5;
  }
  return profile;
}

// ---------------------------------------------------------------------------------------------
// Gas readings (R-40, R-41)
// ---------------------------------------------------------------------------------------------

/** One atmospheric test. Tester name or initials and time are kept per reading (OSHA 1910.146(f)(10)). */
export type GasReading = GasReadingRecord;

export const MAX_GAS_READINGS_PER_PERMIT = 20;

/** Hazards whose issuance requires a recorded atmospheric test. */
export const GAS_GATED_HAZARDS: HazardClass[] = ['CONFINED_SPACE', 'HOT_WORK'];

export function gasReadingsRequired(hazards: HazardClass[]): boolean {
  return hazards.some((h) => GAS_GATED_HAZARDS.includes(h));
}

/** Hazards whose issuance requires an isolation / LOTO reference. */
export const ISOLATION_GATED_HAZARDS: HazardClass[] = [
  'ELECTRICAL_LOTO',
  'FLAMMABLE_LINE',
  'CONFINED_SPACE',
];

export function isolationReferenceRequired(hazards: HazardClass[]): boolean {
  return hazards.some((h) => ISOLATION_GATED_HAZARDS.includes(h));
}

export interface GasReadingInput {
  takenAt?: unknown;
  o2Pct?: unknown;
  lelPct?: unknown;
  h2sPpm?: unknown;
  coPpm?: unknown;
  detectorId?: unknown;
  testerName?: unknown;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Validates raw input. Returns the list of problems (empty when valid) and the parsed values. */
export function parseGasReadingInput(
  input: GasReadingInput,
  nowMs: number,
): { errors: string[]; value?: Omit<GasReading, 'id' | 'recordedAt' | 'recordedByDisplayName'> } {
  const errors: string[] = [];
  const o2 = toNumber(input.o2Pct);
  const lel = toNumber(input.lelPct);
  const h2s = toNumber(input.h2sPpm);
  const co = toNumber(input.coPpm);
  if (o2 === null || o2 < 0 || o2 > 100) errors.push('Oxygen must be a number between 0 and 100 %.');
  if (lel === null || lel < 0 || lel > 100) errors.push('LEL must be a number between 0 and 100 %.');
  if (h2s === null || h2s < 0 || h2s > 10000) errors.push('H2S must be a number between 0 and 10000 ppm.');
  if (co === null || co < 0 || co > 10000) errors.push('CO must be a number between 0 and 10000 ppm.');
  const detectorId = typeof input.detectorId === 'string' ? input.detectorId.trim().slice(0, 60) : '';
  const testerName = typeof input.testerName === 'string' ? input.testerName.trim().slice(0, 80) : '';
  if (detectorId.length < 1) errors.push('Detector ID is required.');
  if (testerName.length < 2) errors.push('Tester name or initials are required.');
  let takenAtMs = nowMs;
  if (typeof input.takenAt === 'string' && input.takenAt.trim()) {
    const parsed = Date.parse(input.takenAt.trim());
    if (Number.isNaN(parsed)) {
      errors.push('Test time must be a valid date and time.');
    } else {
      takenAtMs = parsed;
    }
  }
  if (takenAtMs > nowMs + 5 * 60 * 1000) errors.push('Test time cannot be in the future.');
  if (errors.length > 0) return { errors };
  return {
    errors,
    value: {
      takenAt: new Date(takenAtMs).toISOString(),
      o2Pct: roundTo(o2 as number, 1),
      lelPct: roundTo(lel as number, 1),
      h2sPpm: roundTo(h2s as number, 1),
      coPpm: roundTo(co as number, 1),
      detectorId,
      testerName,
    },
  };
}

export interface GasCheckLine {
  parameter: 'O2' | 'LEL' | 'H2S' | 'CO';
  reading: number;
  unit: string;
  limitText: string;
  pass: boolean;
}

export interface GasEvaluation {
  required: boolean;
  /** True when no reading is required, or the latest reading is recent and within every limit. */
  ok: boolean;
  latest?: GasReading;
  ageMinutes?: number;
  checks: GasCheckLine[];
  blockReasons: string[];
  /** v3.9.0 (F-01): the latest valid reading fails a limit, whatever the hazards. */
  outOfLimits?: boolean;
  /** v3.9.0 (F-03): readings ignored because they were taken before the last Emergency Stop. */
  voidedReadings?: number;
}

export interface GasEvaluationOptions {
  /**
   * F-09: the permit window start. When the window opens after `nowMs`, the reading age is
   * measured at the start, so a test taken hours before entry does not pass.
   */
  startMs?: number | null;
  /** F-03: readings taken before this instant (the last Emergency Stop) are void. */
  voidBeforeMs?: number | null;
}

/** LEL limits that apply to these hazards. When both apply, the reading must meet both. */
export function applicableLelLimits(
  hazards: HazardClass[],
  profile: ResolvedProfile,
): Array<{ value: number; comparator: ReadingComparator; label: string }> {
  const limits: Array<{ value: number; comparator: ReadingComparator; label: string }> = [];
  if (hazards.includes('HOT_WORK')) {
    limits.push({ value: profile.lelHotWorkPct, comparator: 'LTE', label: 'hot work' });
  }
  if (hazards.includes('CONFINED_SPACE') || limits.length === 0) {
    limits.push({ value: profile.lelConfinedPct, comparator: 'LT', label: 'confined-space entry' });
  }
  return limits;
}

export function checkReading(
  reading: GasReading,
  hazards: HazardClass[],
  profile: ResolvedProfile,
): GasCheckLine[] {
  const lelLimits = applicableLelLimits(hazards, profile);
  const lelPass = lelLimits.every((l) =>
    l.comparator === 'LT' ? reading.lelPct < l.value : reading.lelPct <= l.value,
  );
  return [
    {
      parameter: 'O2',
      reading: reading.o2Pct,
      unit: '%',
      limitText: `${profile.o2MinPct}–${profile.o2MaxPct} %`,
      pass: reading.o2Pct >= profile.o2MinPct && reading.o2Pct <= profile.o2MaxPct,
    },
    {
      parameter: 'LEL',
      reading: reading.lelPct,
      unit: '% LEL',
      limitText: lelLimits
        .map((l) => `${l.comparator === 'LT' ? 'below' : 'at most'} ${l.value} % (${l.label})`)
        .join(' and '),
      pass: lelPass,
    },
    {
      parameter: 'H2S',
      reading: reading.h2sPpm,
      unit: 'ppm',
      limitText: `at most ${profile.h2sMaxPpm} ppm`,
      pass: reading.h2sPpm <= profile.h2sMaxPpm,
    },
    {
      parameter: 'CO',
      reading: reading.coPpm,
      unit: 'ppm',
      limitText: `at most ${profile.coMaxPpm} ppm`,
      pass: reading.coPpm <= profile.coMaxPpm,
    },
  ];
}

export function latestGasReading(permit: Pick<PermitRecord, 'gasReadings'>): GasReading | undefined {
  const readings = permit.gasReadings ?? [];
  let latest: GasReading | undefined;
  for (const r of readings) {
    if (!latest || Date.parse(r.takenAt) >= Date.parse(latest.takenAt)) latest = r;
  }
  return latest;
}

export function evaluateGasReadings(
  permit: Pick<PermitRecord, 'hazards' | 'gasReadings'>,
  profile: ResolvedProfile,
  nowMs: number,
  options: GasEvaluationOptions = {},
): GasEvaluation {
  const required = gasReadingsRequired(permit.hazards);
  const voidBeforeMs = options.voidBeforeMs ?? null;
  const allReadings = permit.gasReadings ?? [];
  // A reading with an unreadable time cannot be trusted: it is ignored (fail closed).
  const parsed = allReadings.filter((r) => !Number.isNaN(Date.parse(r.takenAt)));
  // Tests taken before the last Emergency Stop cannot authorize work after it (they are void for
  // issuing and starting), but a bad one still counts as an alarm until a newer passing test
  // clears it. A pre-stop passing test may still clear an older pre-stop bad one (history).
  const usable = parsed.filter(
    (r) => voidBeforeMs === null || Date.parse(r.takenAt) >= voidBeforeMs,
  );
  const voidedReadings = allReadings.length - usable.length;
  // F-01 (v3.9.0): a bad reading counts until a passing test clears it. A passing test clears it
  // only if it was both taken and recorded after the bad one, so a bad reading entered late with
  // an earlier test time cannot hide behind an older good one (and a good one cannot be
  // back-dated over a bad one). Unreadable record times never clear and are never cleared.
  const recordedMs = (r: GasReading, fallback: number): number => {
    const t = Date.parse(r.recordedAt);
    return Number.isNaN(t) ? fallback : t;
  };
  const failing = parsed.filter((r) =>
    checkReading(r, permit.hazards, profile).some((c) => !c.pass),
  );
  const uncleared = failing.filter(
    (bad) =>
      !parsed.some(
        (good) =>
          !failing.includes(good) &&
          Date.parse(good.takenAt) > Date.parse(bad.takenAt) &&
          recordedMs(good, -Infinity) >= recordedMs(bad, Infinity),
      ),
  );
  const latestByTime = latestGasReading({ gasReadings: usable });
  const latest =
    uncleared.length > 0
      ? uncleared.reduce((a, b) => (recordedMs(b, Infinity) >= recordedMs(a, Infinity) ? b : a))
      : latestByTime;
  if (!latest) {
    const blockReasons: string[] = [];
    if (required) {
      blockReasons.push(
        voidedReadings > 0 && voidBeforeMs !== null
          ? `Earlier atmospheric tests were taken before the Emergency Stop of ${new Date(voidBeforeMs).toISOString().slice(0, 16).replace('T', ' ')} UTC and are void. Record a new test (O2, LEL, H2S, CO, detector, tester).`
          : 'Record an atmospheric test (O2, LEL, H2S, CO, detector, tester) before issuing a hot work or confined-space permit.',
      );
    }
    return {
      required,
      ok: !required,
      checks: [],
      blockReasons,
      ...(voidedReadings > 0 ? { voidedReadings } : {}),
    };
  }
  const checks = checkReading(latest, permit.hazards, profile);
  const takenMs = Date.parse(latest.takenAt);
  const ageMinutes = Math.max(0, Math.round((nowMs - takenMs) / 60000));
  const startMs = options.startMs ?? null;
  const measuredAtMs = startMs !== null && startMs > nowMs ? startMs : nowMs;
  const ageAtStartMinutes = Math.max(0, Math.round((measuredAtMs - takenMs) / 60000));
  const blockReasons: string[] = [];
  const failed = checks.filter((c) => !c.pass);
  // F-01: a bad atmosphere is a bad atmosphere, whatever the permit hazards say.
  if (failed.length > 0) {
    blockReasons.push(
      `${latest === latestByTime ? 'Latest atmospheric test' : `Atmospheric test taken at ${latest.takenAt.slice(0, 16).replace('T', ' ')} UTC (recorded later, not cleared by a newer test)`} is outside the profile limits: ${failed
        .map((c) => `${c.parameter} ${c.reading} ${c.unit} (limit ${c.limitText})`)
        .join('; ')}. Ventilate or purge, then record a new test.`,
    );
  }
  if (required && ageAtStartMinutes > profile.readingValidityMinutes) {
    blockReasons.push(
      measuredAtMs > nowMs
        ? `Latest atmospheric test will be ${ageAtStartMinutes} min old when the window opens at ${new Date(measuredAtMs).toISOString().slice(0, 16).replace('T', ' ')} UTC; the profile requires a test taken within ${profile.readingValidityMinutes} min before work starts. Record a new test closer to the start.`
        : `Latest atmospheric test is ${ageMinutes} min old; the profile requires a test taken within ${profile.readingValidityMinutes} min.`,
    );
  }
  return {
    required,
    ok: blockReasons.length === 0,
    latest,
    ageMinutes,
    checks,
    blockReasons,
    outOfLimits: failed.length > 0,
    ...(voidedReadings > 0 ? { voidedReadings } : {}),
  };
}
