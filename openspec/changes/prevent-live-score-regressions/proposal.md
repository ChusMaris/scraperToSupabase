## Why

Live snapshots can arrive out of order or contain a stale score. The current persistence path can then overwrite a higher stored score and replace its later movements and score evolution, corrupting an otherwise correct match result.

## What Changes

- Reject a full live snapshot atomically if either incoming team score is lower than the persisted score, preserving the existing match snapshot.
- Prevent `/api/federation/live-score` from lowering either persisted score and return a specific stale-update response.
- Add a database migration, API and persistence regression tests, and document the stale-update response.
- Keep legacy federation imports unchanged.

## Capabilities

### New Capabilities

- `live-score-regression-protection`: Prevent stale full snapshots and score-only updates from regressing persisted live-match scores or associated data.

### Modified Capabilities

None.

## Impact

- Scraper API live-import and live-score routes.
- The `replace_live_match_snapshot` Supabase RPC and a new SQL migration.
- API/persistence tests and API documentation.
