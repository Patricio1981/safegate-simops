import React, { useState } from 'react';
import {
  Box,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import {
  applicableLelLimits,
  checkReading,
  type GasEvaluation,
  type HazardClass,
  type PermitRecord,
  type ResolvedProfile,
} from '../core';
import { cardStyle } from './constants';
import {
  buildGasReadingTakenAt,
  describeGasTestTime,
  GAS_FIELD_LABELS,
  latestReadingsFirst,
  type GasReadingDraft,
} from './gasReadingForm';

interface GasReadingsCardProps {
  permit: PermitRecord;
  profile: ResolvedProfile;
  gasEvaluation?: GasEvaluation;
  busyAction: string | null;
  onRecord: (reading: Record<string, unknown>) => Promise<boolean>;
  error?: string | null;
}

const EMPTY_DRAFT: GasReadingDraft = {
  timeHHMM: '',
  o2Pct: '',
  lelPct: '',
  h2sPpm: '',
  coPpm: '',
  detectorId: '',
  testerName: '',
};

function limitsLine(hazards: HazardClass[], profile: ResolvedProfile): string {
  const lel = applicableLelLimits(hazards, profile)
    .map((l) => `LEL ${l.comparator === 'LT' ? 'below' : 'at most'} ${l.value} % (${l.label})`)
    .join(', ');
  return `Limits (project profile): O2 ${profile.o2MinPct}–${profile.o2MaxPct} %, ${lel}, H2S at most ${profile.h2sMaxPpm} ppm, CO at most ${profile.coMaxPpm} ppm. Latest test must be at most ${profile.readingValidityMinutes} min old at issue (measured at the window start if issued early) and again when the ticket moves to work in progress.`;
}

export const GasReadingsCard: React.FC<GasReadingsCardProps> = ({
  permit,
  profile,
  gasEvaluation,
  busyAction,
  onRecord,
  error,
}) => {
  const [draft, setDraft] = useState<GasReadingDraft>(EMPTY_DRAFT);
  const [formKey, setFormKey] = useState(0);
  const readings = latestReadingsFirst(permit.gasReadings ?? [], 5);
  const canRecord = permit.status === 'PENDING' || permit.status === 'ISSUED';
  const isBusy = busyAction !== null;
  const update = (patch: Partial<GasReadingDraft>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" shouldWrap rowSpace="space.050">
          <Heading as="h4">Atmospheric Test Record</Heading>
          {gasEvaluation?.required && (
            <Lozenge appearance={gasEvaluation.ok ? 'success' : 'removed'}>
              {gasEvaluation.ok ? 'Test OK for issue' : 'Test required'}
            </Lozenge>
          )}
        </Inline>
        <Text size="small">{limitsLine(permit.hazards, profile)}</Text>
        <Text size="small" color="color.text.subtlest">
          Test in this order: oxygen, then flammables, then toxics (OSHA 29 CFR
          1910.146(d)(5)(iii)). Record the tester name or initials and the test time with every
          reading (OSHA 29 CFR 1910.146(f)(10)).
        </Text>

        {readings.length > 0 && (
          <Stack space="space.075">
            {readings.map((r, index) => {
              const checks = checkReading(r, permit.hazards, profile);
              const allPass = checks.every((c) => c.pass);
              return (
                <Inline key={r.id} space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={allPass ? 'success' : 'removed'}>
                    {allPass ? 'Within limits' : 'Outside limits'}
                  </Lozenge>
                  <Text size="small">
                    {`${index === 0 ? 'Latest: ' : ''}${r.takenAt.slice(0, 16).replace('T', ' ')} UTC · O2 ${r.o2Pct} % · LEL ${r.lelPct} % · H2S ${r.h2sPpm} ppm · CO ${r.coPpm} ppm · tester ${r.testerName} · detector ${r.detectorId}`}
                  </Text>
                </Inline>
              );
            })}
          </Stack>
        )}

        {gasEvaluation?.voidedReadings ? (
          <Text size="small" color="color.text.warning">
            {`${gasEvaluation.voidedReadings} earlier test(s) were taken before the last Emergency Stop and no longer count.`}
          </Text>
        ) : null}

        {permit.status === 'ISSUED' && gasEvaluation?.outOfLimits && (
          <SectionMessage appearance="error" title="Atmosphere outside limits: stop work">
            <Text size="small">{gasEvaluation.blockReasons.join(' ')}</Text>
          </SectionMessage>
        )}

        {permit.status !== 'ISSUED' && gasEvaluation && gasEvaluation.blockReasons.length > 0 && (
          <SectionMessage appearance="warning" title="Atmospheric test blocks issue">
            <Text size="small">{gasEvaluation.blockReasons.join(' ')}</Text>
          </SectionMessage>
        )}

        {canRecord && (
          <Stack space="space.100" key={`gas-form-${formKey}`}>
            <Inline space="space.100" shouldWrap rowSpace="space.100">
              <Stack space="space.025">
                <Label labelFor="sg-gas-o2">{GAS_FIELD_LABELS.o2}</Label>
                <Textfield
                  id="sg-gas-o2"
                  type="number"
                  width={90}
                  isDisabled={isBusy}
                  onChange={(e) => update({ o2Pct: e.target.value })}
                />
              </Stack>
              <Stack space="space.025">
                <Label labelFor="sg-gas-lel">{GAS_FIELD_LABELS.lel}</Label>
                <Textfield
                  id="sg-gas-lel"
                  type="number"
                  width={90}
                  isDisabled={isBusy}
                  onChange={(e) => update({ lelPct: e.target.value })}
                />
              </Stack>
              <Stack space="space.025">
                <Label labelFor="sg-gas-h2s">{GAS_FIELD_LABELS.h2s}</Label>
                <Textfield
                  id="sg-gas-h2s"
                  type="number"
                  width={90}
                  isDisabled={isBusy}
                  onChange={(e) => update({ h2sPpm: e.target.value })}
                />
              </Stack>
              <Stack space="space.025">
                <Label labelFor="sg-gas-co">{GAS_FIELD_LABELS.co}</Label>
                <Textfield
                  id="sg-gas-co"
                  type="number"
                  width={90}
                  isDisabled={isBusy}
                  onChange={(e) => update({ coPpm: e.target.value })}
                />
              </Stack>
            </Inline>
            <Inline space="space.100" shouldWrap rowSpace="space.100">
              <Stack space="space.025">
                <Label labelFor="sg-gas-detector">Detector ID</Label>
                <Textfield
                  id="sg-gas-detector"
                  width={140}
                  isDisabled={isBusy}
                  placeholder="e.g., MX4-0193"
                  onChange={(e) => update({ detectorId: e.target.value })}
                />
              </Stack>
              <Stack space="space.025">
                <Label labelFor="sg-gas-tester">Tester name or initials</Label>
                <Textfield
                  id="sg-gas-tester"
                  width={170}
                  isDisabled={isBusy}
                  placeholder="e.g., J. Ortega"
                  onChange={(e) => update({ testerName: e.target.value })}
                />
              </Stack>
              <Stack space="space.025">
                <Label labelFor="sg-gas-time">Test time, UTC (HH:MM or YYYY-MM-DD HH:MM)</Label>
                <Textfield
                  id="sg-gas-time"
                  width={170}
                  isDisabled={isBusy}
                  placeholder="blank = now"
                  onChange={(e) => update({ timeHHMM: e.target.value })}
                />
                <Text size="small" color="color.text.subtlest">
                  {describeGasTestTime(draft.timeHHMM, new Date())}
                </Text>
              </Stack>
            </Inline>
            <Inline space="space.100">
              <LoadingButton
                appearance="default"
                isLoading={busyAction === 'gas'}
                isDisabled={isBusy}
                onClick={() => {
                  const reading = {
                    o2Pct: draft.o2Pct,
                    lelPct: draft.lelPct,
                    h2sPpm: draft.h2sPpm,
                    coPpm: draft.coPpm,
                    detectorId: draft.detectorId,
                    testerName: draft.testerName,
                    takenAt: buildGasReadingTakenAt(draft.timeHHMM, new Date()),
                  };
                  void onRecord(reading).then((ok) => {
                    if (ok) {
                      setDraft(EMPTY_DRAFT);
                      setFormKey((k) => k + 1);
                    }
                  });
                }}
              >
                Record Atmospheric Test
              </LoadingButton>
            </Inline>
            {error && (
              <SectionMessage appearance="error" title="Atmospheric test not recorded">
                <Text>{error}</Text>
              </SectionMessage>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
};
