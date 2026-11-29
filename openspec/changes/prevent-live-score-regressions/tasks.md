## 1. Guard full live snapshots

- [x] 1.1 Add a new Supabase migration that atomically rejects lower scores in `replace_live_match_snapshot` before any match child rows are replaced.
- [x] 1.2 Preserve the RPC security settings and emit a specific SQL error that distinguishes a stale snapshot from other persistence failures.
- [x] 1.3 Add migration-guard and persistence-writer tests proving the stale check precedes child mutations and does not fall back to non-atomic writes.

## 2. Guard live score-only updates

- [x] 2.1 Make `/api/federation/live-score` update only when both incoming scores are non-decreasing, using an atomic database predicate.
- [x] 2.2 Return a stable HTTP 409 stale-score response for an existing match and retain HTTP 404 for a missing match.
- [x] 2.3 Add focused API tests for stale, equal, increasing, and missing-match score updates.

## 3. Expose and document stale full-snapshot responses

- [x] 3.1 Map only the RPC's explicit stale-snapshot error to HTTP 409 with a stable machine-readable code.
- [x] 3.2 Add regression tests proving stale RPC errors are classified specifically while unrelated database errors remain failures.
- [x] 3.3 Update OpenAPI and API documentation for both stale response codes.

## 4. Validate and apply the database migration

- [x] 4.1 Run focused API and persistence tests plus the repository's relevant type/build checks.
- [x] 4.2 Check for Supabase CLI/project linkage; apply the migration only if the remote project is available and the migration is pending.
- [ ] 4.3 Verify the deployed RPC rejects a regressive snapshot without changing the prior snapshot.
