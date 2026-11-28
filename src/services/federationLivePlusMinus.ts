import type { FederationEventRecord, FederationPlayerRecord } from './federationNormalizer.js';

type LivePlusMinusInput = {
  localTeamId: string;
  visitorTeamId: string;
  players: Pick<FederationPlayerRecord, 'id' | 'teamId' | 'starting'>[];
  events: Pick<
    FederationEventRecord,
    | 'eventTypeCode'
    | 'externalEventTypeId'
    | 'period'
    | 'minute'
    | 'second'
    | 'localScore'
    | 'visitorScore'
    | 'playerId'
    | 'teamId'
  >[];
};

type OrderedEvent = {
  event: LivePlusMinusInput['events'][number];
  seq: number;
  movementType: number;
};

type PlayerInterval = {
  startSeq: number;
  endSeq: number;
  period: number;
};

export type LivePlusMinusResult = {
  plusMinusByPlayer: Map<string, number>;
  initialPlayerIds: Set<string>;
};

const numericValue = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const movementType = (event: LivePlusMinusInput['events'][number]): 'IN' | 'OUT' | null => {
  const code = event.eventTypeCode?.toUpperCase();
  const typeId = Number(event.externalEventTypeId);
  if (code === 'IN' || typeId === 112 || typeId === 113) return 'IN';
  if (code === 'OUT' || typeId === 115) return 'OUT';
  return null;
};

const orderEvents = (events: LivePlusMinusInput['events']): OrderedEvent[] => events
  .map((event, index) => ({
    event,
    index,
    movementType: Number(event.externalEventTypeId) || 0
  }))
  .sort((left, right) => {
    const periodDifference = numericValue(left.event.period) - numericValue(right.event.period);
    if (periodDifference !== 0) return periodDifference;

    const minuteDifference = numericValue(right.event.minute) - numericValue(left.event.minute);
    if (minuteDifference !== 0) return minuteDifference;

    const secondDifference = numericValue(right.event.second) - numericValue(left.event.second);
    if (secondDifference !== 0) return secondDifference;

    const typeDifference = left.movementType - right.movementType;
    return typeDifference || left.index - right.index;
  })
  .map(({ event, movementType: type }, seq) => ({ event, seq, movementType: type }));

export const deriveLivePlayerPlusMinus = (
  input: LivePlusMinusInput,
  isMini: boolean
): LivePlusMinusResult => {
  const orderedEvents = orderEvents(input.events);
  if (orderedEvents.length === 0) {
    return { plusMinusByPlayer: new Map(), initialPlayerIds: new Set() };
  }

  const playersById = new Map(input.players.map(player => [player.id, player]));
  const teamPlayers = new Map<string, string[]>();
  for (const player of input.players) {
    if (!player.teamId) continue;
    const players = teamPlayers.get(player.teamId) ?? [];
    players.push(player.id);
    teamPlayers.set(player.teamId, players);
  }

  const teamForEvent = (event: LivePlusMinusInput['events'][number]): string | null => {
    if (event.teamId === input.localTeamId || event.teamId === input.visitorTeamId) {
      return event.teamId;
    }

    const playerTeamId = event.playerId ? playersById.get(event.playerId)?.teamId : null;
    return playerTeamId === input.localTeamId || playerTeamId === input.visitorTeamId
      ? playerTeamId
      : null;
  };

  const firstPeriod = numericValue(orderedEvents[0].event.period);
  const firstPeriodEvents = orderedEvents.filter(
    item => numericValue(item.event.period) === firstPeriod
  );
  const firstSequence = firstPeriodEvents[0]?.seq ?? 0;
  const activeByTeam = new Map<string, Set<string>>();
  const initialPlayerIds = new Set<string>();

  for (const teamId of [input.localTeamId, input.visitorTeamId]) {
    const roster = teamPlayers.get(teamId) ?? [];
    const declaredStarters = roster.filter(playerId => playersById.get(playerId)?.starting);
    let starters: string[] = declaredStarters.length === 5 ? declaredStarters : [];

    if (starters.length === 0) {
      const firstSubstitution = new Map<string, 'IN' | 'OUT'>();
      const playersWithActions = new Set<string>();

      for (const item of firstPeriodEvents) {
        const playerId = item.event.playerId;
        if (!playerId || teamForEvent(item.event) !== teamId) continue;

        const substitution = movementType(item.event);
        if (substitution) {
          if (!firstSubstitution.has(playerId)) firstSubstitution.set(playerId, substitution);
        } else if (!['TM', 'INIPER', 'FINPER'].includes(item.event.eventTypeCode ?? '')) {
          playersWithActions.add(playerId);
        }
      }

      starters = roster.filter(playerId => {
        const firstSub = firstSubstitution.get(playerId);
        return firstSub === 'OUT' || (firstSub === undefined && playersWithActions.has(playerId));
      });
      if (starters.length !== 5) starters = [];
    }

    activeByTeam.set(teamId, new Set(starters));
    for (const playerId of starters) initialPlayerIds.add(playerId);
  }

  let nextScore = { local: 0, visitor: 0, period: 0 };
  const scoreEvents = new Map<number, { deltaLocal: number; deltaVisitor: number; period: number }>();
  for (const item of orderedEvents) {
    const { localScore, visitorScore } = item.event;
    if (localScore === null || localScore === undefined
      || visitorScore === null || visitorScore === undefined) continue;

    const currentLocal = numericValue(localScore);
    const currentVisitor = numericValue(visitorScore);
    const period = numericValue(item.event.period);
    const resetPeriod = isMini && period !== nextScore.period;
    const deltaLocal = currentLocal - (resetPeriod ? 0 : nextScore.local);
    const deltaVisitor = currentVisitor - (resetPeriod ? 0 : nextScore.visitor);

    if (deltaLocal < 0 || deltaVisitor < 0 || (deltaLocal === 0 && deltaVisitor === 0)) continue;

    scoreEvents.set(item.seq, { deltaLocal, deltaVisitor, period });
    nextScore = { local: currentLocal, visitor: currentVisitor, period };
  }

  const intervals = new Map<string, PlayerInterval[]>();
  const startSequence = new Map<string, number>();
  for (const teamId of [input.localTeamId, input.visitorTeamId]) {
    for (const playerId of activeByTeam.get(teamId) ?? []) {
      startSequence.set(playerId, firstSequence - 1);
    }
  }

  let groupEndSequence = firstSequence - 1;
  let currentPeriod: number | null = null;

  const closeActiveIntervals = (period: number, endSeq: number) => {
    for (const activePlayers of activeByTeam.values()) {
      for (const playerId of activePlayers) {
        const startSeq = startSequence.get(playerId);
        if (startSeq === undefined) continue;
        const playerIntervals = intervals.get(playerId) ?? [];
        playerIntervals.push({ startSeq, endSeq, period });
        intervals.set(playerId, playerIntervals);
      }
    }
  };

  for (const item of orderedEvents) {
    const period = numericValue(item.event.period);
    if (currentPeriod !== period) {
      if (currentPeriod !== null) {
        closeActiveIntervals(currentPeriod, groupEndSequence);
      }
      currentPeriod = period;
      groupEndSequence = item.seq;
      for (const activePlayers of activeByTeam.values()) {
        for (const playerId of activePlayers) startSequence.set(playerId, item.seq - 1);
      }
    } else {
      groupEndSequence = item.seq;
    }

    const playerId = item.event.playerId;
    const teamId = playerId ? teamForEvent(item.event) : null;
    const substitution = movementType(item.event);
    if (!playerId || !teamId || !substitution) continue;

    const activePlayers = activeByTeam.get(teamId);
    if (!activePlayers) continue;
    if (substitution === 'IN' && !activePlayers.has(playerId)) {
      activePlayers.add(playerId);
      startSequence.set(playerId, item.seq);
    } else if (substitution === 'OUT' && activePlayers.has(playerId)) {
      const startSeq = startSequence.get(playerId);
      if (startSeq !== undefined) {
        const playerIntervals = intervals.get(playerId) ?? [];
        playerIntervals.push({ startSeq, endSeq: item.seq, period });
        intervals.set(playerId, playerIntervals);
      }
      activePlayers.delete(playerId);
      startSequence.delete(playerId);
    }
  }

  if (currentPeriod !== null) closeActiveIntervals(currentPeriod, groupEndSequence);

  const plusMinusByPlayer = new Map<string, number>();
  for (const [playerId, playerIntervals] of intervals) {
    const teamId = playersById.get(playerId)?.teamId;
    if (teamId !== input.localTeamId && teamId !== input.visitorTeamId) continue;

    const isLocal = teamId === input.localTeamId;
    const plusMinus = playerIntervals.reduce((total, interval) => {
      for (const [sequence, scoreEvent] of scoreEvents) {
        if (scoreEvent.period !== interval.period
          || sequence <= interval.startSeq
          || sequence > interval.endSeq) continue;
        total += isLocal
          ? scoreEvent.deltaLocal - scoreEvent.deltaVisitor
          : scoreEvent.deltaVisitor - scoreEvent.deltaLocal;
      }
      return total;
    }, 0);
    plusMinusByPlayer.set(playerId, plusMinus);
  }

  return { plusMinusByPlayer, initialPlayerIds };
};
