import assert from 'node:assert/strict';
import test from 'node:test';

import { deriveLivePlayerPlusMinus } from '../federationLivePlusMinus';

const localTeamId = 'local';
const visitorTeamId = 'visitor';
const players = [
  ...Array.from({ length: 5 }, (_, index) => ({
    id: `local-${index + 1}`,
    teamId: localTeamId,
    starting: false
  })),
  ...Array.from({ length: 5 }, (_, index) => ({
    id: `visitor-${index + 1}`,
    teamId: visitorTeamId,
    starting: false
  })),
  { id: 'local-bench', teamId: localTeamId, starting: false }
];

const event = (
  eventTypeCode: string,
  period: number,
  minute: number,
  second: number,
  localScore: number,
  visitorScore: number,
  playerId: string | null,
  teamId: string | null,
  externalEventTypeId: number
) => ({
  eventTypeCode,
  period,
  minute,
  second,
  localScore,
  visitorScore,
  playerId,
  teamId,
  externalEventTypeId
});

const standardFirstPeriodEvents = [
  event('INIPER', 1, 10, 0, 0, 0, null, null, 121),
  event('D2', 1, 9, 0, 2, 0, 'local-1', localTeamId, 524),
  event('F1', 1, 8, 30, 2, 0, 'local-2', localTeamId, 110),
  event('D2', 1, 8, 0, 2, 2, 'visitor-1', visitorTeamId, 524),
  event('F1', 1, 7, 30, 2, 2, 'local-3', localTeamId, 110),
  event('F1', 1, 7, 20, 2, 2, 'local-4', localTeamId, 110),
  event('F1', 1, 7, 10, 2, 2, 'local-5', localTeamId, 110),
  event('F1', 1, 7, 0, 2, 2, 'visitor-2', visitorTeamId, 110),
  event('F1', 1, 6, 50, 2, 2, 'visitor-3', visitorTeamId, 110),
  event('F1', 1, 6, 40, 2, 2, 'visitor-4', visitorTeamId, 110),
  event('F1', 1, 6, 30, 2, 2, 'visitor-5', visitorTeamId, 110),
  event('IN', 1, 6, 0, 2, 2, 'local-bench', localTeamId, 112),
  event('OUT', 1, 6, 0, 2, 2, 'local-1', localTeamId, 115),
  event('D3', 1, 5, 0, 5, 2, 'local-bench', localTeamId, 526)
];

const input = (events: ReturnType<typeof event>[]) => ({
  localTeamId,
  visitorTeamId,
  players,
  events
});

test('derives plus-minus for inferred starters and substitution stints', () => {
  const { plusMinusByPlayer, initialPlayerIds } = deriveLivePlayerPlusMinus(
    input(standardFirstPeriodEvents),
    false
  );

  assert.equal(plusMinusByPlayer.get('local-1'), 0);
  assert.equal(plusMinusByPlayer.get('local-2'), 3);
  assert.equal(plusMinusByPlayer.get('local-bench'), 3);
  assert.equal(plusMinusByPlayer.get('visitor-1'), -3);
  assert.equal(initialPlayerIds.size, 10);
});

test('resolves provider team UUID slugs through the PBP actor roster', () => {
  const providerTeamEvents = standardFirstPeriodEvents.map(item => ({
    ...item,
    teamId: item.teamId === localTeamId
      ? 'provider-local-team'
      : item.teamId === visitorTeamId
        ? 'provider-visitor-team'
        : item.teamId
  }));
  const { plusMinusByPlayer } = deriveLivePlayerPlusMinus(input(providerTeamEvents), false);

  assert.equal(plusMinusByPlayer.get('local-2'), 3);
  assert.equal(plusMinusByPlayer.get('visitor-1'), -3);
});

test('does not assign a starter value when the first-period lineup is ambiguous', () => {
  const ambiguousPlayers = [
    ...players,
    { id: 'local-extra', teamId: localTeamId, starting: false }
  ];
  const events = [
    ...standardFirstPeriodEvents.filter(item => item.eventTypeCode !== 'IN' && item.eventTypeCode !== 'OUT'),
    event('F1', 1, 4, 0, 5, 2, 'local-extra', localTeamId, 110),
    event('IN', 1, 3, 0, 5, 2, 'local-bench', localTeamId, 112),
    event('D2', 1, 2, 0, 7, 2, 'local-bench', localTeamId, 524)
  ];

  const { plusMinusByPlayer, initialPlayerIds } = deriveLivePlayerPlusMinus({
    ...input(events),
    players: ambiguousPlayers
  }, false);

  assert.equal(plusMinusByPlayer.has('local-1'), false);
  assert.equal(plusMinusByPlayer.get('local-bench'), 2);
  assert.equal(initialPlayerIds.has('local-1'), false);
});

test('resets the score baseline between mini periods', () => {
  const events = [
    ...standardFirstPeriodEvents,
    event('INIPER', 2, 6, 0, 0, 0, null, null, 121),
    event('D2', 2, 5, 0, 1, 0, 'local-2', localTeamId, 524)
  ];

  const { plusMinusByPlayer } = deriveLivePlayerPlusMinus(input(events), true);

  assert.equal(plusMinusByPlayer.get('local-2'), 4);
});
