import express from 'express';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { normalizeFederationMatch } from '../src/services/federationNormalizer.js';
import {
  persistFederationMatchToLegacy,
  StaleLiveSnapshotError
} from '../src/services/federationLegacyWriter.js';
import { getComplementaryStatsOptions, importComplementaryStats } from './complementaryStats.js';
import { persistLiveScoreUpdate } from './liveScore.js';
import {
  getLiveMatchId,
  validateFederationImportBody,
  validateLiveScoreUpdateBody
} from './federationImport.js';
import swaggerUi from 'swagger-ui-express';
import { openApiDocument } from './openapi.js';

dotenv.config();

const app = express();
const port = Number(process.env.PORT || 4000);

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

app.use(express.json({ limit: '25mb' }));

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('[api] Missing Supabase env values. Import endpoint will fail until they are configured.');
}

const supabase = supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null;
const supabaseServiceRole = supabaseUrl && supabaseServiceRoleKey
  ? createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    })
  : null;

app.get('/health', (_req, res) => {
  res.json({ ok: true, status: 'healthy' });
});

app.get('/openapi.json', (_req, res) => {
  res.json(openApiDocument);
});

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));

app.get('/api/federation/options', async (_req, res) => {
  if (!supabase) {
    res.status(503).json({ ok: false, error: 'Supabase client is not configured' });
    return;
  }

  try {
    const [seasonsResult, categoriesResult, competitionsResult, matchdaysResult] = await Promise.all([
      supabase.from('temporadas').select('nombre').order('nombre', { ascending: true }),
      supabase.from('categorias').select('nombre').order('nombre', { ascending: true }),
      supabase.from('competiciones').select('nombre').order('nombre', { ascending: true }),
      supabase.from('partidos').select('jornada').not('jornada', 'is', null).order('jornada', { ascending: true })
    ]);

    const queryError = seasonsResult.error || categoriesResult.error || competitionsResult.error || matchdaysResult.error;
    if (queryError) {
      throw new Error(queryError.message);
    }

    const uniqueNames = (rows: Array<{ nombre: string | null }> | null) =>
      [...new Set((rows ?? []).map(row => row.nombre?.trim()).filter((name): name is string => Boolean(name)))];
    const jornadas = [...new Set((matchdaysResult.data ?? [])
      .map((row: { jornada: unknown }) => Number(row.jornada))
      .filter((jornada: number) => Number.isInteger(jornada) && jornada > 0))]
      .sort((first, second) => first - second);

    res.json({
      ok: true,
      options: {
        temporadas: uniqueNames(seasonsResult.data),
        categorias: uniqueNames(categoriesResult.data),
        competiciones: uniqueNames(competitionsResult.data),
        jornadas
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown catalog query error';
    console.error('[api] Catalog query failed:', message);
    res.status(500).json({ ok: false, error: message });
  }
});

app.get('/api/complementary-stats/options', async (req, res) => {
  if (!supabase) {
    res.status(503).json({ ok: false, error: 'Supabase client is not configured' });
    return;
  }

  try {
    const parameters = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') parameters.set(key, value);
    }
    const options = await getComplementaryStatsOptions(supabase, parameters);
    res.json({ ok: true, options });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown catalog query error';
    const statusCode = typeof error === 'object' && error !== null && 'statusCode' in error
      ? Number(error.statusCode) || 400
      : 500;
    res.status(statusCode).json({ ok: false, error: message });
  }
});

app.post('/api/complementary-stats/import', async (req, res) => {
  if (!supabase) {
    res.status(503).json({ ok: false, error: 'Supabase client is not configured' });
    return;
  }

  try {
    const result = await importComplementaryStats(supabase, req.body?.context, req.body?.rows);
    console.info(`[api] Complementary player statistics updated: ${result.updatedRows} rows for ${result.teamName}.`);
    res.status(200).json({ ok: true, ...result });
  } catch (error) {
    const details = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {};
    const message = error instanceof Error ? error.message : 'Unknown complementary statistics import error';
    const statusCode = typeof details.statusCode === 'number' ? details.statusCode : 500;
    res.status(statusCode).json({
      ok: false,
      error: message,
      ...(typeof details.failedJersey === 'string' ? { failedJersey: details.failedJersey } : {}),
      ...(typeof details.updatedRows === 'number' ? { updatedRows: details.updatedRows } : {}),
      ...(Array.isArray(details.updatedDorsals) ? { updatedDorsals: details.updatedDorsals } : {})
    });
  }
});

const createFederationImportHandler = (mode: 'legacy' | 'live') => async (req: express.Request, res: express.Response) => {
  const validationError = validateFederationImportBody(req.body, mode);
  if (validationError) {
    res.status(400).json({ ok: false, error: validationError });
    return;
  }

  if (!supabase) {
    res.status(503).json({ ok: false, error: 'Supabase client is not configured' });
    return;
  }

  const liveMatchId = mode === 'live' ? getLiveMatchId(req.body) : undefined;
  if (liveMatchId && !supabaseServiceRole) {
    res.status(503).json({
      ok: false,
      error: 'Live imports require SUPABASE_SERVICE_ROLE_KEY to be configured on the API server'
    });
    return;
  }

  const wantsEventStream = req.get('accept')?.includes('text/event-stream') ?? false;
  const countBoxscorePlayers = (boxscore: unknown): number => {
    if (!Array.isArray(boxscore)) return 0;
    const identities = new Set<string>();

    for (const [periodIndex, period] of boxscore.entries()) {
      if (!period || typeof period !== 'object') continue;
      const periodData = period as Record<string, unknown>;
      for (const side of ['local', 'visitor'] as const) {
        const team = periodData[side];
        if (!team || typeof team !== 'object') continue;
        const roster = (team as Record<string, unknown>).players;
        if (!Array.isArray(roster)) continue;

        for (const [playerIndex, player] of roster.entries()) {
          if (!player || typeof player !== 'object') {
            identities.add(`${side}:${periodIndex}:${playerIndex}`);
            continue;
          }
          const record = player as Record<string, unknown>;
          const uuid = typeof record.uuid === 'string' && record.uuid.trim() ? record.uuid.trim() : null;
          const name = typeof record.name === 'string' ? record.name.trim() : '';
          const dorsal = typeof record.dorsal === 'string' || typeof record.dorsal === 'number'
            ? String(record.dorsal)
            : '';
          identities.add(uuid ?? `${side}:${name}:${dorsal || playerIndex}`);
        }
      }
    }

    return identities.size;
  };
  const writeEvent = (event: Record<string, unknown>) => {
    if (wantsEventStream && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };

  if (wantsEventStream) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
  }

  try {
    writeEvent({ type: 'log', level: 'info', message: 'Petición recibida; preparando importación.' });
    const statsPayload = req.body.statsPayload ?? req.body.mainJson;
    const pbpPayload = req.body.pbpPayload ?? req.body.movesJson;
    const metadata = req.body.metadata ?? statsPayload.metadata ?? {};
    writeEvent({
      type: 'log',
      level: 'info',
      message: `Payload recibido: fecha=${JSON.stringify(statsPayload?.header?.date)}, marcador=${JSON.stringify(statsPayload?.header?.score)}, boxscore=${Array.isArray(statsPayload?.boxscore) ? statsPayload.boxscore.length : 'ausente'}, eventosPBP=${Array.isArray(pbpPayload?.playByPlay) ? pbpPayload.playByPlay.length : 'ausente'}.`
    });
    const normalized = normalizeFederationMatch(statsPayload, pbpPayload, {
      derivePlayerStatsFromPlayByPlay: mode === 'live'
    });
    writeEvent({ type: 'log', level: 'success', message: `JSON normalizados: ${normalized.teams.length} equipos, ${normalized.players.length} jugadores, ${normalized.events.length} eventos.` });
    const legacyMetadata = {
      temporada: typeof metadata.temporada === 'string' && metadata.temporada.trim()
        ? metadata.temporada.trim()
        : normalized.season.name,
      categoria: typeof metadata.categoria === 'string' && metadata.categoria.trim()
        ? metadata.categoria.trim()
        : normalized.category.name,
      competicion: typeof metadata.competicion === 'string' && metadata.competicion.trim()
        ? metadata.competicion.trim()
        : normalized.competition.name
    };
    const requestedMatchDay = Number(metadata.jornada);
    const matchDay = Number.isInteger(requestedMatchDay) && requestedMatchDay > 0
      ? requestedMatchDay
      : normalized.match.matchDayNum ?? null;
    const result = await persistFederationMatchToLegacy(
      normalized,
      legacyMetadata,
      matchDay,
      req.body.sourceUrl,
      supabase,
      (message, level = 'info') => writeEvent({ type: 'log', level, message }),
      liveMatchId,
      supabaseServiceRole ?? undefined
    );
    const responseResult = mode === 'live'
      ? {
          ...result,
          statsDiagnostics: {
            ...('statsDiagnostics' in result ? result.statsDiagnostics : {}),
            sourceBoxscorePlayers: countBoxscorePlayers(statsPayload?.boxscore)
          }
        }
      : result;

    if (wantsEventStream) {
      writeEvent({ type: 'complete', result: responseResult });
      res.end();
    } else {
      res.status(200).json({ ok: true, result: responseResult });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown import error';
    if (error instanceof StaleLiveSnapshotError) {
      console.info(`[api] Stale live snapshot ignored for match ${liveMatchId}.`);
      if (wantsEventStream) {
        writeEvent({ type: 'error', code: error.code, error: message });
        res.end();
      } else {
        res.status(409).json({ ok: false, code: error.code, error: message });
      }
      return;
    }

    console.error(`[api] ${mode === 'live' ? 'Live import' : 'Import'} failed:`, message);
    if (wantsEventStream) {
      writeEvent({ type: 'error', error: message });
      res.end();
    } else {
      res.status(500).json({ ok: false, error: message });
    }
  }
};

app.post('/api/federation/import', createFederationImportHandler('legacy'));
app.post('/api/federation/live-import', createFederationImportHandler('live'));

app.post('/api/federation/live-score', async (req, res) => {
  const validationError = validateLiveScoreUpdateBody(req.body);
  if (validationError) {
    res.status(400).json({ ok: false, error: validationError });
    return;
  }

  if (!supabaseServiceRole) {
    res.status(503).json({
      ok: false,
      error: 'Live score updates require SUPABASE_SERVICE_ROLE_KEY to be configured on the API server'
    });
    return;
  }

  const liveMatchId = getLiveMatchId(req.body);
  if (!liveMatchId) {
    res.status(400).json({ ok: false, error: 'Live score updates require liveMatchId' });
    return;
  }

  try {
    const localScore = Number(req.body.localScore);
    const visitorScore = Number(req.body.visitorScore);
    const updateResult = await persistLiveScoreUpdate(
      supabaseServiceRole,
      liveMatchId,
      localScore,
      visitorScore
    );
    if (updateResult.status === 'not_found') {
      res.status(404).json({
        ok: false,
        error: `No live snapshot exists for match ${liveMatchId}; submit a full live-import first`
      });
      return;
    }
    if (updateResult.status === 'stale') {
      console.info(`[api] Stale live score ignored: ${liveMatchId} ${localScore}-${visitorScore}.`);
      res.status(409).json({
        ok: false,
        code: 'stale_live_score',
        error: 'The incoming live score is lower than the persisted score.',
        currentScore: updateResult.currentScore
      });
      return;
    }

    console.info(`[api] Live score updated: ${liveMatchId} ${localScore}-${visitorScore}.`);
    res.status(200).json({ ok: true, score: { local: localScore, visitor: visitorScore } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown live score update error';
    console.error('[api] Live score update failed:', message);
    res.status(500).json({ ok: false, error: message });
  }
});

app.listen(port, () => {
  console.log(`Federation API running on http://localhost:${port}`);
});
