## Context

The live-import RPC currently updates the match score unconditionally and replaces score evolution and movements in the same transaction. The separate `/api/federation/live-score` route also updates the score without comparing it to the stored values. A delayed or stale payload can therefore overwrite both the result and later match data.

The comparison must be performed atomically with the database write. A read in the API followed by a write would still allow concurrent requests to race.

## Goals / Non-Goals

**Goals:**

- Prevent a live snapshot from replacing a stored match if either team score would decrease.
- Prevent score-only requests from decreasing either score.
- Keep the complete prior snapshot intact when a full snapshot is rejected.
- Return stable, machine-readable stale-update responses.
- Preserve the existing legacy import behavior.

**Non-Goals:**

- Recover events that the browser never captured before the federation redirects away from `/directe`.
- Add an administrative API for correcting an official score downwards.
- Change how MatchOnline captures or calculates scores.

## Decisions

- Enforce the full-snapshot rule inside `replace_live_match_snapshot` using a conditional conflict update. If either persisted score is greater than its corresponding incoming score, the RPC raises a specific stale-snapshot error before deleting or inserting any child rows. The transaction therefore preserves the complete prior snapshot.
- Apply the same component-wise non-decreasing rule to `/api/federation/live-score` in the database update predicate. If the match exists but the predicate rejects the update, return HTTP 409 with a stable stale-score code; return 404 only when the match does not exist.
- Map only the RPC's explicit stale-snapshot SQL error to HTTP 409. Other database errors remain failures and retain normal error reporting.
- Treat equal scores as valid, so repeated snapshots and updates containing new movements at the same score continue to work. A snapshot is accepted only when both scores are greater than or equal to their stored values.
- Create a new migration that replaces the RPC definition; do not edit or rerun the original migration, because doing so could overwrite later function changes on an already-migrated database.

## Risks / Trade-offs

- An official score correction can legitimately lower a score → The strict monotonic rule follows the requested invariant; a future correction must use a deliberate administrative database procedure rather than the live ingestion endpoints.
- A score-only update that is stale must distinguish a missing match from an existing match without relying on a read-before-write → Keep the guarded update atomic, then perform a read only to classify the no-update result.
- Supabase RPC errors can be mistaken for generic failures → Use a dedicated SQLSTATE/message pair and map only that exact pair to the stale response.
- A stale snapshot may contain other data that is newer despite a lower score → Reject the entire snapshot rather than preserving the score while replacing movements or score evolution.

## Migration Plan

1. Add and test the new migration locally; retain the existing RPC security settings and grants.
2. Deploy the migration through the repository's Supabase migration workflow after confirming the remote migration history. Do not rerun the original `20261109` migration.
3. Deploy the API, then MatchOnline, so both clients understand the stable 409 response.
4. Verify that a stale full snapshot leaves the match, player statistics, shots, score evolution, and movements unchanged, and that equal/higher snapshots still persist.
5. If rollback is needed, stop live imports and restore the prior RPC/API versions. Already-rejected stale snapshots do not require data restoration.

## Open Questions

- None. The live endpoints intentionally reject score corrections that move either team backwards.
