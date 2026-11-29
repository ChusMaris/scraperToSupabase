import assert from 'node:assert/strict';
import test from 'node:test';

import { persistLiveScoreUpdate } from './liveScore.js';

const createDatabase = (
  updateResult: { data: unknown; error: { message: string } | null },
  existingResult: { data: unknown; error: { message: string } | null }
) => {
  const operations: Array<{ method: string; args: unknown[] }> = [];

  const from = (table: string) => {
    assert.equal(table, 'partidos');
    let action: 'select' | 'update' = 'select';
    const query: any = {
      update(values: unknown) {
        action = 'update';
        operations.push({ method: 'update', args: [values] });
        return query;
      },
      select(columns: string) {
        operations.push({ method: 'select', args: [columns] });
        return query;
      },
      eq(column: string, value: unknown) {
        operations.push({ method: 'eq', args: [column, value] });
        return query;
      },
      lte(column: string, value: number) {
        operations.push({ method: 'lte', args: [column, value] });
        return query;
      },
      maybeSingle() {
        return Promise.resolve(action === 'update' ? updateResult : existingResult);
      }
    };
    return query;
  };

  return { database: { from }, operations };
};

test('rejects live score updates that would lower either stored score', async () => {
  for (const [incomingLocal, incomingVisitor] of [[24, 59], [57, 41]]) {
    const { database, operations } = createDatabase(
      { data: null, error: null },
      { data: { id: 'match-1', puntos_local: 57, puntos_visitante: 59 }, error: null }
    );

    const result = await persistLiveScoreUpdate(database, '302113', incomingLocal, incomingVisitor);

    assert.deepEqual(result, {
      status: 'stale',
      currentScore: { local: 57, visitor: 59 }
    });
    assert.deepEqual(
      operations.filter(operation => operation.method === 'lte').map(operation => operation.args),
      [['puntos_local', incomingLocal], ['puntos_visitante', incomingVisitor]]
    );
  }
});

test('accepts equal and increasing live scores through the guarded update', async () => {
  const { database, operations } = createDatabase(
    { data: { id: 'match-1' }, error: null },
    { data: null, error: null }
  );

  assert.deepEqual(await persistLiveScoreUpdate(database, '302113', 57, 60), { status: 'updated' });
  assert.equal(operations.filter(operation => operation.method === 'select').length, 1);
});

test('distinguishes a missing match after the guarded update affects no row', async () => {
  const { database } = createDatabase(
    { data: null, error: null },
    { data: null, error: null }
  );

  assert.deepEqual(await persistLiveScoreUpdate(database, '302113', 1, 0), { status: 'not_found' });
});

test('surfaces an unexpected no-op instead of treating it as success', async () => {
  const { database } = createDatabase(
    { data: null, error: null },
    { data: { id: 'match-1', puntos_local: 10, puntos_visitante: 10 }, error: null }
  );

  await assert.rejects(
    persistLiveScoreUpdate(database, '302113', 12, 12),
    /did not update its row/
  );
});
