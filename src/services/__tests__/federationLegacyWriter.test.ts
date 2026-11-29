import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { normalizeFederationMatch } from '../federationNormalizer';
import {
  persistFederationMatchToLegacy,
  StaleLiveSnapshotError,
  toLegacyBigintId
} from '../federationLegacyWriter';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const stats = JSON.parse(readFileSync(resolve(__dirname, '../../../stats.json'), 'utf8'));
const pbp = JSON.parse(readFileSync(resolve(__dirname, '../../../pbp.json'), 'utf8'));

const createRecordingDatabase = (
  rpcError: { message: string; code?: string } | null = null,
  categoryIsMini = false
) => {
  const operations: Array<{ table: string; method: string; value?: any }> = [];
  let nextId = 0;

  const from = (table: string) => {
    let data: any = [];
    const query: any = {
      upsert(value: any) {
        operations.push({ table, method: 'upsert', value });
        data = {
          id: `${table}-${++nextId}`,
          ...(table === 'categorias' ? { es_mini: categoryIsMini } : {})
        };
        return query;
      },
      insert(value: any) {
        operations.push({ table, method: 'insert', value });
        data = value;
        return query;
      },
      delete() {
        operations.push({ table, method: 'delete' });
        data = [];
        return query;
      },
      select() {
        return query;
      },
      single() {
        return Promise.resolve({ data, error: null });
      },
      eq() {
        return query;
      },
      in() {
        return query;
      },
      then(resolve: (value: any) => unknown, reject: (reason: unknown) => unknown) {
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      }
    };
    return query;
  };

  const rpc = (name: string, value: any) => {
    operations.push({ table: name, method: 'rpc', value });
    return Promise.resolve({ data: rpcError ? null : 'live-match-row-id', error: rpcError });
  };

  return { database: { from, rpc }, operations };
};

test('persists the normalized match only through existing legacy tables', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database, operations } = createRecordingDatabase();
  const progressLogs: string[] = [];
  const result = await persistFederationMatchToLegacy(
    normalized,
    { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
    7,
    'https://www.basquetcatala.cat/match/95332c8d-eefc-43ed-ac9a-d9af7d4f926d',
    database,
    message => progressLogs.push(message)
  );

  const writtenTables = new Set(operations.map(operation => operation.table));
  assert.equal(operations.some(operation => operation.method === 'rpc'), false);
  assert.equal(result.sourceMatchId, '95332c8d-eefc-43ed-ac9a-d9af7d4f926d');
  assert.match(result.externalMatchId, /^\d+$/);
  assert.equal(result.externalMatchId, toLegacyBigintId(result.sourceMatchId));
  assert.equal(result.seasonName, '2026/27');
  assert.equal(writtenTables.has('temporadas'), true);
  assert.equal(writtenTables.has('categorias'), true);
  assert.equal(writtenTables.has('competiciones'), true);
  assert.equal(writtenTables.has('partidos'), true);
  assert.equal(writtenTables.has('jugadores'), true);
  assert.equal(writtenTables.has('estadisticas_jugador_partido'), true);
  assert.equal(writtenTables.has('detalle_tiros_jugador'), true);
  assert.equal(writtenTables.has('partido_marcador_evolucion'), true);
  assert.equal(writtenTables.has('partido_movimientos'), true);
  assert.equal([...writtenTables].every(table => !table.startsWith('fed_')), true);

  const matchWrite = operations.find(operation => operation.table === 'partidos' && operation.method === 'upsert');
  assert.equal(matchWrite?.value.jornada, 7);
  assert.equal(matchWrite?.value.id_match_extern, result.externalMatchId);
  assert.equal(matchWrite?.value.fecha_hora, new Date(stats.header.date).toISOString());
  assert.equal(matchWrite?.value.puntos_local, stats.header.score.local);
  assert.equal(matchWrite?.value.puntos_visitante, stats.header.score.visitor);
  assert.equal(result.fechaHora, new Date(stats.header.date).toISOString());
  assert.equal(result.puntosLocal, stats.header.score.local);
  assert.equal(result.puntosVisitante, stats.header.score.visitor);
  assert.ok(progressLogs.some(message => message.includes('Guardando temporada')));
  assert.ok(progressLogs.some(message => message.includes('Guardando estadísticas de')));
  assert.ok(progressLogs.some(message => message.includes('Guardando 276 eventos')));
  assert.ok(progressLogs.some(message => message.includes('Importación completa')));
  assert.equal(matchWrite?.value.puntos_local, normalized.match.finalScoreLocal);
  assert.equal(matchWrite?.value.puntos_visitante, normalized.match.finalScoreVisitor);

  const teamWrites = operations.filter(operation => operation.table === 'equipos' && operation.method === 'upsert');
  assert.equal(teamWrites.length, 2);
  assert.equal(teamWrites.every(operation => !('team_id_intern_fce' in operation.value)), true);

  const playerWrites = operations.filter(operation => operation.table === 'jugadores' && operation.method === 'upsert');
  assert.equal(playerWrites.length, normalized.players.length);
  assert.equal(playerWrites.every(operation => /^\d+$/.test(String(operation.value.actor_id))), true);
  assert.equal(
    playerWrites[0].value.actor_id,
    toLegacyBigintId(normalized.players[0].externalUuid ?? normalized.players[0].id)
  );
});

test('uses the direct-match ID as the stable legacy match identity when provided', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database, operations } = createRecordingDatabase();
  const result = await persistFederationMatchToLegacy(
    normalized,
    { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
    7,
    'https://www.basquetcatala.cat/estadistica/partit/95332c8d-eefc-43ed-ac9a-d9af7d4f926d',
    database,
    undefined,
    '302113'
  );

  assert.equal(result.sourceMatchId, '302113');
  assert.equal(result.externalMatchId, '302113');
  const rpcCall = operations.find(operation => operation.table === 'replace_live_match_snapshot' && operation.method === 'rpc');
  assert.equal(rpcCall?.value.p_match.id_match_extern, '302113');
  const rpcPlayerStats = rpcCall?.value.p_player_stats;
  assert.ok(Array.isArray(rpcPlayerStats));
  assert.ok(rpcPlayerStats.some((stat: { mas_menos?: number | null }) => typeof stat.mas_menos === 'number'));
  const startingRows = rpcCall?.value.p_movements.filter((row: { event_uuid: string }) =>
    row.event_uuid.includes('_starting_')
  );
  assert.equal(startingRows.length, 10);
  assert.ok(startingRows.every((row: { minuto: number }) => row.minuto === 10));
  assert.equal(result.statsDiagnostics.normalizedPlayers, normalized.players.length);
  assert.equal(result.statsDiagnostics.normalizedPlayerStatRecords, normalized.playerStats.length);
  assert.equal(result.statsDiagnostics.playerStatsRowsSentToRpc, rpcPlayerStats.length);
  assert.ok(result.statsDiagnostics.numericPlayerStatRecords > 0);
  assert.equal(operations.some(operation => operation.table === 'partidos' && operation.method === 'upsert'), false);
  assert.equal(operations.some(operation => operation.table === 'partido_movimientos' && operation.method === 'delete'), false);
});

test('preserves federation playing time as seconds in live and legacy imports', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const firstPlayer = normalized.players[0];
  const playerStat = normalized.playerStats.find(stat => stat.playerId === firstPlayer.id);
  assert.ok(playerStat?.secondsPlayed);
  const expectedSeconds = playerStat.secondsPlayed;
  const metadata = {
    temporada: '2026/27',
    categoria: normalized.category.name,
    competicion: normalized.competition.name
  };

  const liveDb = createRecordingDatabase();
  await persistFederationMatchToLegacy(
    normalized, metadata, 7, undefined, liveDb.database, undefined, '302113'
  );
  const liveRows = liveDb.operations.find(operation => operation.table === 'replace_live_match_snapshot')
    ?.value.p_player_stats as Array<{ jugador_id: string; tiempo_jugado: number }>;
  assert.equal(liveRows[0].tiempo_jugado, expectedSeconds);

  const legacyDb = createRecordingDatabase();
  await persistFederationMatchToLegacy(normalized, metadata, 7, undefined, legacyDb.database);
  const legacyRows = legacyDb.operations.filter(operation =>
    operation.table === 'estadisticas_jugador_partido' && operation.method === 'upsert'
  );
  assert.equal(legacyRows[0].value.tiempo_jugado, expectedSeconds);
  assert.equal('mas_menos' in legacyRows[0].value, false);
});

test('preserves boxscore plus-minus and uses six-minute starter markers for mini matches', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const firstPlayerStat = normalized.playerStats.find(stat => stat.playerId === normalized.players[0].id);
  assert.ok(firstPlayerStat);
  firstPlayerStat.onCourtPlusMinus = 99;

  const { database, operations } = createRecordingDatabase(null, true);
  await persistFederationMatchToLegacy(
    normalized,
    { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
    7,
    undefined,
    database,
    undefined,
    '302113'
  );

  const rpcCall = operations.find(operation => operation.table === 'replace_live_match_snapshot');
  assert.equal(rpcCall?.value.p_player_stats[0].mas_menos, 99);
  const startingRows = rpcCall?.value.p_movements.filter((row: { event_uuid: string }) =>
    row.event_uuid.includes('_starting_')
  );
  assert.ok(startingRows.length > 0);
  assert.ok(startingRows.every((row: { minuto: number }) => row.minuto === 6));
});

test('falls back to a period stat when the cumulative player stat has no numeric values', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const cumulativeStat = normalized.playerStats.find(stat => stat.period === 0);
  assert.ok(cumulativeStat);
  const periodStat = normalized.playerStats.find(stat =>
    stat.playerId === cumulativeStat.playerId && stat.period !== 0
  );
  assert.ok(periodStat);
  assert.equal(typeof periodStat.pts, 'number');

  Object.assign(cumulativeStat, {
    pts: undefined,
    t2m: undefined,
    t2a: undefined,
    t3m: undefined,
    t3a: undefined,
    ftm: undefined,
    fta: undefined,
    fgm: undefined,
    fga: undefined,
    fc: undefined,
    secondsPlayed: undefined
  });

  const liveDb = createRecordingDatabase();
  await persistFederationMatchToLegacy(
    normalized,
    { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
    7,
    undefined,
    liveDb.database,
    undefined,
    '302113'
  );

  const liveRows = liveDb.operations.find(operation => operation.table === 'replace_live_match_snapshot')
    ?.value.p_player_stats as Array<{ puntos: number }>;
  const expectedStatPlayers = new Set(normalized.playerStats
    .filter(stat => ['pts', 't2m', 't2a', 't3m', 't3a', 'ftm', 'fta', 'fgm', 'fga', 'fc', 'secondsPlayed']
      .some(field => typeof stat[field as keyof typeof stat] === 'number'))
    .map(stat => stat.playerId));
  assert.equal(liveRows.length, expectedStatPlayers.size);
});

test('uses a separate service-role database client for the live snapshot RPC', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database: anonDatabase, operations: anonOperations } = createRecordingDatabase();
  const { database: serviceDatabase, operations: serviceOperations } = createRecordingDatabase();

  await persistFederationMatchToLegacy(
    normalized,
    { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
    7,
    undefined,
    anonDatabase,
    undefined,
    '302113',
    serviceDatabase
  );

  assert.equal(anonOperations.some(operation => operation.method === 'rpc'), false);
  assert.equal(
    serviceOperations.filter(operation => operation.table === 'replace_live_match_snapshot' && operation.method === 'rpc').length,
    1
  );
  assert.equal(anonOperations.some(operation => operation.table === 'jugadores' && operation.method === 'upsert'), true);
});

test('reports live snapshot RPC failures without falling back to non-atomic writes', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database, operations } = createRecordingDatabase({ message: 'transaction failed' });

  await assert.rejects(
    persistFederationMatchToLegacy(
      normalized,
      { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
      7,
      undefined,
      database,
      undefined,
      '302113'
    ),
    /Sustitución transaccional del snapshot: transaction failed/
  );
  assert.equal(operations.some(operation => operation.table === 'partidos' && operation.method === 'upsert'), false);
  assert.equal(operations.some(operation => operation.table === 'partido_marcador_evolucion' && operation.method === 'delete'), false);
});

test('identifies stale snapshot RPC responses without falling back to non-atomic writes', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database, operations } = createRecordingDatabase({
    code: 'P0001',
    message: 'stale_live_snapshot'
  });

  await assert.rejects(
    persistFederationMatchToLegacy(
      normalized,
      { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
      7,
      undefined,
      database,
      undefined,
      '302113'
    ),
    StaleLiveSnapshotError
  );
  assert.equal(operations.some(operation => operation.table === 'partido_marcador_evolucion' && operation.method === 'delete'), false);
});

test('deduplicates movement rows by event UUID before calling the live snapshot RPC', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const event = normalized.events[0];
  const duplicatedSnapshot = {
    ...normalized,
    events: [...normalized.events, { ...event, localScore: 99 }]
  };
  const { database, operations } = createRecordingDatabase();

  await persistFederationMatchToLegacy(
    duplicatedSnapshot,
    { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
    7,
    undefined,
    database,
    undefined,
    '302113'
  );

  const rpcCall = operations.find(operation => operation.table === 'replace_live_match_snapshot');
  const movements = rpcCall?.value.p_movements as Array<{ event_uuid: string; marcador: string }>;
  assert.equal(new Set(movements.map(movement => movement.event_uuid)).size, movements.length);
  assert.equal(
    movements.find(movement => movement.event_uuid === `live_302113_event_${event.eventUuid}`)?.marcador,
    '99-0'
  );
  assert.ok(movements.every(movement => movement.event_uuid.startsWith('live_302113_')));
});

test('namespaces movement UUIDs by live match to avoid collisions between matches', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const metadata = {
    temporada: '2026/27',
    categoria: normalized.category.name,
    competicion: normalized.competition.name
  };
  const firstDb = createRecordingDatabase();
  const secondDb = createRecordingDatabase();

  await persistFederationMatchToLegacy(normalized, metadata, 7, undefined, firstDb.database, undefined, '302113');
  await persistFederationMatchToLegacy(normalized, metadata, 7, undefined, secondDb.database, undefined, '302114');

  const firstRpc = firstDb.operations.find(operation => operation.table === 'replace_live_match_snapshot');
  const secondRpc = secondDb.operations.find(operation => operation.table === 'replace_live_match_snapshot');
  const firstEventId = (firstRpc?.value.p_movements as Array<{ event_uuid: string }>)
    .find(movement => movement.event_uuid.endsWith(normalized.events[0].eventUuid))?.event_uuid;
  const secondEventId = (secondRpc?.value.p_movements as Array<{ event_uuid: string }>)
    .find(movement => movement.event_uuid.endsWith(normalized.events[0].eventUuid))?.event_uuid;

  assert.ok(firstEventId);
  assert.ok(secondEventId);
  assert.notEqual(firstEventId, secondEventId);
  assert.match(firstEventId, /^live_302113_event_/);
  assert.match(secondEventId, /^live_302114_event_/);
});

test('namespaces shot UUIDs by live match and deduplicates repeated shot IDs', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const shot = normalized.shots[0];
  const duplicatedSnapshot = {
    ...normalized,
    shots: [...normalized.shots, { ...shot, x: (shot.x ?? 0) + 1 }]
  };
  const metadata = {
    temporada: '2026/27',
    categoria: normalized.category.name,
    competicion: normalized.competition.name
  };
  const firstDb = createRecordingDatabase();
  const secondDb = createRecordingDatabase();

  await persistFederationMatchToLegacy(duplicatedSnapshot, metadata, 7, undefined, firstDb.database, undefined, '302113');
  await persistFederationMatchToLegacy(normalized, metadata, 7, undefined, secondDb.database, undefined, '302114');

  const firstShots = firstDb.operations.find(operation => operation.table === 'replace_live_match_snapshot')
    ?.value.p_shots as Array<{ event_uuid: string; x: number }>;
  const secondShots = secondDb.operations.find(operation => operation.table === 'replace_live_match_snapshot')
    ?.value.p_shots as Array<{ event_uuid: string }>;
  assert.equal(new Set(firstShots.map(row => row.event_uuid)).size, firstShots.length);
  assert.ok(firstShots.every(row => row.event_uuid.startsWith('live_302113_shot_')));
  assert.ok(secondShots.every(row => row.event_uuid.startsWith('live_302114_shot_')));
  assert.equal(
    firstShots.find(row => row.event_uuid === `live_302113_shot_${shot.eventUuid}`)?.x,
    (shot.x ?? 0) + 1
  );
});

test('replaces successive live snapshots using one identity and the newest child rows', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database, operations } = createRecordingDatabase();
  const metadata = {
    temporada: '2026/27',
    categoria: normalized.category.name,
    competicion: normalized.competition.name
  };
  const first = await persistFederationMatchToLegacy(
    normalized, metadata, 7, undefined, database, undefined, '302113'
  );
  const extraEvent = {
    ...normalized.events[normalized.events.length - 1],
    eventUuid: '9a64cc1c-3241-4e1c-ab2e-ace6dfd5b44b',
    localScore: (normalized.match.finalScoreLocal ?? 0) + 1
  };
  const laterSnapshot = {
    ...normalized,
    match: { ...normalized.match, finalScoreLocal: extraEvent.localScore },
    events: [...normalized.events, extraEvent]
  };
  const second = await persistFederationMatchToLegacy(
    laterSnapshot, metadata, 7, undefined, database, undefined, '302113'
  );
  const rpcCalls = operations.filter(operation => operation.table === 'replace_live_match_snapshot');

  assert.equal(first.sourceMatchId, second.sourceMatchId);
  assert.equal(first.externalMatchId, second.externalMatchId);
  assert.equal(rpcCalls.length, 2);
  assert.equal(rpcCalls[0].value.p_match.id_match_extern, rpcCalls[1].value.p_match.id_match_extern);
  const firstMovementIds = (rpcCalls[0].value.p_movements as Array<{ event_uuid: string }>)
    .map(movement => movement.event_uuid)
    .filter(id => id.startsWith('live_302113_event_'));
  const secondMovementIds = (rpcCalls[1].value.p_movements as Array<{ event_uuid: string }>)
    .map(movement => movement.event_uuid)
    .filter(id => id.startsWith('live_302113_event_'));
  assert.ok(firstMovementIds.every(id => secondMovementIds.includes(id)));
  assert.equal(rpcCalls[1].value.p_match.puntos_local, extraEvent.localScore);
  assert.ok(rpcCalls[1].value.p_movements.some((movement: { event_uuid: string }) =>
    movement.event_uuid === `live_302113_event_${extraEvent.eventUuid}`
  ));
});

test('rejects missing match date or score before writing any database row', async () => {
  const normalized = normalizeFederationMatch(stats, pbp);
  const { database, operations } = createRecordingDatabase();

  await assert.rejects(
    persistFederationMatchToLegacy(
      { ...normalized, match: { ...normalized.match, date: null } },
      { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
      1,
      undefined,
      database
    ),
    /header\.date/
  );
  assert.equal(operations.length, 0);

  await assert.rejects(
    persistFederationMatchToLegacy(
      { ...normalized, match: { ...normalized.match, finalScoreVisitor: null } },
      { temporada: '2026/27', categoria: normalized.category.name, competicion: normalized.competition.name },
      1,
      undefined,
      database
    ),
    /header\.score\.visitor/
  );
  assert.equal(operations.length, 0);
});

test('keeps legacy numeric match IDs intact and hashes UUIDs deterministically', () => {
  const uuid = 'e1d84c8f-dcf4-4840-8c59-b161140248ee';
  const hashedId = toLegacyBigintId(uuid);

  assert.equal(toLegacyBigintId('20170042'), '20170042');
  assert.equal(toLegacyBigintId(uuid), hashedId);
  assert.match(hashedId, /^\d+$/);
  assert.ok(BigInt(hashedId) <= 9_223_372_036_854_775_807n);
});
