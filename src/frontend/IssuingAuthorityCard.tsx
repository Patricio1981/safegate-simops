import React, { useState } from 'react';
import { Box, Heading, Inline, LoadingButton, Stack, Text, User, UserPicker } from '@forge/react';
import type { PermitRecord } from '../core';
import { cardStyle } from './constants';

interface IssuingAuthorityCardProps {
  permit: PermitRecord;
  busyAction: string | null;
  onNotify: (issuingAuthorityAccountId: string) => Promise<boolean>;
}

/**
 * Four-Eyes hand-off (v3.8.0, T23): the requester picks the independent Jira user who must issue
 * the permit. SafeGate posts a comment that mentions them, so Jira sends its own notification.
 */
export const IssuingAuthorityCard: React.FC<IssuingAuthorityCardProps> = ({
  permit,
  busyAction,
  onNotify,
}) => {
  const [selected, setSelected] = useState<string | null>(null);
  const request = permit.issuingAuthorityRequest;

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.100">
        <Heading size="small">Issuing Authority (Four-Eyes)</Heading>
        <Text size="small" color="color.text.subtlest">
          An independent Jira user must review and issue this permit. Choose who, and Jira will
          notify them with a comment on this issue.
        </Text>
        {request && (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text size="small">Last asked:</Text>
            <User accountId={request.accountId} />
            <Text size="small" color="color.text.subtlest">
              on {request.requestedAt.slice(0, 16).replace('T', ' ')} UTC
            </Text>
          </Inline>
        )}
        <UserPicker
          name="sg-issuing-authority"
          label="Issuing Authority"
          placeholder="Search for a Jira user"
          onChange={(user) => setSelected(user?.id ?? null)}
        />
        <Inline>
          <LoadingButton
            appearance="default"
            isLoading={busyAction === 'notify'}
            isDisabled={!selected || busyAction !== null}
            onClick={() => {
              if (selected) void onNotify(selected);
            }}
          >
            {request ? 'Notify again' : 'Notify Issuing Authority'}
          </LoadingButton>
        </Inline>
      </Stack>
    </Box>
  );
};
