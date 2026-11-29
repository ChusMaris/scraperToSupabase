import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  new URL('../supabase/migrations/20261129_prevent_live_score_regressions.sql', import.meta.url),
  'utf8'
);

test('rejects regressive match scores before any child snapshot changes', () => {
  assert.match(
    migration,
    /WHERE COALESCE\(current_match\.puntos_local, -1\) <= EXCLUDED\.puntos_local\s+AND COALESCE\(current_match\.puntos_visitante, -1\) <= EXCLUDED\.puntos_visitante/
  );
  assert.match(migration, /RAISE EXCEPTION 'stale_live_snapshot'\s+USING ERRCODE = 'P0001'/);

  const staleGuardIndex = migration.indexOf("IF v_match_id IS NULL");
  const firstChildMutationIndex = migration.indexOf("IF jsonb_array_length");
  assert.ok(staleGuardIndex >= 0);
  assert.ok(firstChildMutationIndex > staleGuardIndex);
  assert.match(migration, /FROM PUBLIC, anon, authenticated;/);
  assert.match(migration, /TO service_role;/);
});
