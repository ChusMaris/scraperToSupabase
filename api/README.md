# Federation Import API

This Express API receives match payloads captured by the federation extensions, validates them, normalizes them with the canonical federation normalizer, and writes the result into Supabase.

## Environment

Create a `.env` file in this folder with:

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
PORT=4000
```

`SUPABASE_SERVICE_ROLE_KEY` must remain a server-side secret and must never be included in an extension or frontend. It is used only for the transactional live-snapshot RPC; the existing anon client continues handling the other database operations.

## Local development

```bash
npm install
npm run dev
```

Run the API unit tests and strict TypeScript check with:

```bash
npm test
npm run build
```

## Deploy to Render

Use the repository root `render.yaml` file with a `rootDir: api` configuration, or create a Render web service pointing to the `api` directory and use these build/start commands:

```bash
npm install
npm run build
npm start
```

## Endpoint

Interactive OpenAPI documentation is served at `/api-docs`; the raw OpenAPI document is available at `/openapi.json`. The API currently exposes health, federation options/import, and complementary-statistics options/import operations.

The Express API enables CORS for browser-extension requests (`GET`, `POST`, and `OPTIONS`). CORS is required for the Chrome extension to read catalog responses; it is not an authorization mechanism.

The extension loads its editable catalog suggestions from the existing legacy tables through:

```http
GET /api/federation/options
```

This reads `temporadas`, `categorias`, `competiciones`, and `partidos` from the existing database.

Federation imports are normalized and persisted to the existing legacy tables. Imports from a live `/directe/<id>` page use `POST /api/federation/live-import` with `liveMatchId`; that route selects the stable match identity and the atomic snapshot-replacement RPC. The original `POST /api/federation/import` route remains for the Scraper extension and rejects `liveMatchId`.

Apply `supabase/migrations/20261109_replace_live_match_snapshot.sql`, `supabase/migrations/20261114_fix_live_match_snapshot_rls.sql`, `supabase/migrations/20261115_restrict_live_match_snapshot_rpc.sql`, `supabase/migrations/20261127_preserve_live_player_statistics.sql`, `supabase/migrations/20261128_store_live_player_plus_minus.sql`, and `supabase/migrations/20261129_prevent_live_score_regressions.sql` before enabling live imports. The RPC upserts player stats when present, preserves existing rows when a snapshot omits numeric stats, stores the live-calculated `mas_menos`, and rejects a snapshot that would lower either stored team score without changing the existing snapshot. Such snapshots return HTTP 409 with `code: "stale_live_snapshot"`. The `/api/federation/live-score` endpoint applies the same non-decreasing rule and returns HTTP 409 with `code: "stale_live_score"` for older scores. Configure `SUPABASE_SERVICE_ROLE_KEY` on the API server: only the `service_role` can execute the atomic snapshot RPC, while legacy requests continue to use the existing persistence path.

```http
POST /api/federation/import
Content-Type: application/json
```

Example body:

```json
{
  "statsPayload": { "header": {}, "boxscore": [] },
  "pbpPayload": { "playByPlay": [] },
  "metadata": {
    "temporada": "2026/27",
    "categoria": "C.C. JÚNIOR",
    "competicion": "FASE REGULAR",
    "jornada": 1
  },
  "sourceUrl": "https://www.basquetcatala.cat/directe/302113"
}
```

For the original import route, omit `liveMatchId`. Live snapshots use a separate request:

```http
POST /api/federation/live-import
Content-Type: application/json
```

Add `"liveMatchId": "302113"` to the body above. For a live import, both payloads must contain the complete federation structure: `statsPayload.header`, `statsPayload.boxscore`, and `pbpPayload.playByPlay`. Each request with the same `liveMatchId` updates the same match and atomically replaces its movements, score evolution, shots, and available player statistics with the received snapshot. Events without an actor remain match movements without a player association. If the boxscore omits numeric player statistics, the live endpoint derives points from attributed PBP score transitions, counts each `F1` event with a resolved player actor as one personal foul, and calculates `mas_menos` from score changes while each player is on court. Initial starters are inferred only when PBP identifies exactly five per team; ambiguous lineups are not assigned a fabricated starter value. Numeric boxscore values take precedence. These derivations are not used by `/api/federation/import`.

The extension user selects the season, category, competition, matchday, and refresh interval once for the direct-match ID, then explicitly starts or stops import. Leaving the direct URL stops future submissions. Deploy the RPC migration before enabling live import on clients.

Successful responses from `/api/federation/live-import` include `result.statsDiagnostics` with counts for distinct players in the source boxscore, normalized players, normalized player-stat records (including those with numeric values), and player-stat rows sent to the snapshot RPC. These counts contain no player names or statistic values and help identify whether missing statistics originated in the captured payload, normalization, or persistence.

## Complementary player statistics

The Chrome extension uses a separate endpoint. Catalog options are returned at the requested level and filtered by their selected parents:

```http
GET /api/complementary-stats/options?type=seasons
GET /api/complementary-stats/options?type=categories&seasonId=...
GET /api/complementary-stats/options?type=competitions&seasonId=...&categoryId=...
GET /api/complementary-stats/options?type=matchdays&competitionId=...
GET /api/complementary-stats/options?type=matches&competitionId=...&matchday=...
GET /api/complementary-stats/options?type=teams&matchId=...
```

Writes use the same API access model as the existing federation import endpoint:

```http
POST /api/complementary-stats/import
Content-Type: application/json
```

```json
{
  "context": {
    "seasonId": "1",
    "categoryId": "2",
    "competitionId": "3",
    "matchday": 1,
    "matchId": "4",
    "teamId": "5",
    "includedMatchCount": 1,
    "confirmedSingleMatch": true
  },
  "rows": [
    {
      "jerseyNumber": "2",
      "playerName": "Victor",
      "t2Made": 6,
      "t2Attempted": 16,
      "t3Made": 0,
      "t3Attempted": 0,
      "tlMade": 5,
      "tlAttempted": 12,
      "rebounds": 4,
      "assists": 0,
      "steals": 1,
      "turnovers": 5
    }
  ]
}
```

The endpoint validates the selected relationships and resolves each dorsal against that team's roster and the selected match before writing. It updates only the ten complementary statistics and never creates a missing match-statistics row.

**Security limitation:** the existing database RLS policy grants `UPDATE` to the Supabase `anon` role. This endpoint follows the same public access model and does not provide user-level authorization; review RLS separately before treating the database as restricted to trusted users.
