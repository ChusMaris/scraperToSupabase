import assert from 'node:assert/strict';
import test from 'node:test';
import { openApiDocument } from './openapi.js';

test('documents current health, federation and complementary statistics routes', () => {
  assert.equal(openApiDocument.openapi, '3.0.3');
  assert.deepEqual(Object.keys(openApiDocument.paths).sort(), [
    '/api/complementary-stats/import',
    '/api/complementary-stats/options',
    '/api/federation/import',
    '/api/federation/live-import',
    '/api/federation/live-score',
    '/api/federation/options',
    '/health'
  ]);
});

test('uses the same unauthenticated access model as the existing federation import', () => {
  const operation = openApiDocument.paths['/api/complementary-stats/import'].post as { security?: unknown };
  const components = openApiDocument.components as { securitySchemes?: unknown };
  assert.equal(operation.security, undefined);
  assert.equal(components.securitySchemes, undefined);
});

test('documents separate legacy and direct-match import endpoints', () => {
  const legacyOperation = openApiDocument.paths['/api/federation/import'].post as {
    requestBody: {
      content: {
        'application/json': {
          schema: { properties: Record<string, unknown> };
        };
      };
    };
  };
  const liveOperation = openApiDocument.paths['/api/federation/live-import'].post as {
    requestBody: {
      content: {
        'application/json': {
          schema: { allOf: Array<{ required?: string[]; properties?: Record<string, unknown> }> };
        };
      };
    };
    responses: {
      '200': {
        content: {
          'application/json': {
            schema: {
              properties: {
                result: {
                  properties: {
                    statsDiagnostics: { properties: Record<string, unknown> };
                  };
                };
              };
            };
          };
        };
      };
    };
  };
  assert.equal('liveMatchId' in legacyOperation.requestBody.content['application/json'].schema.properties, false);
  const liveSchema = liveOperation.requestBody.content['application/json'].schema.allOf[1];
  assert.ok(liveSchema.required?.includes('liveMatchId'));
  assert.ok(liveSchema.properties?.liveMatchId);
  assert.deepEqual(
    Object.keys(liveOperation.responses['200'].content['application/json'].schema.properties.result
      .properties.statsDiagnostics.properties).sort(),
    [
      'normalizedPlayerStatRecords',
      'normalizedPlayers',
      'numericPlayerStatRecords',
      'playerStatsRowsSentToRpc',
      'sourceBoxscorePlayers'
    ]
  );
});

test('documents stale live snapshot and score response codes', () => {
  assert.deepEqual(
    openApiDocument.paths['/api/federation/live-import'].post.responses['409']
      .content['application/json'].schema.properties.code.enum,
    ['stale_live_snapshot']
  );
  assert.deepEqual(
    openApiDocument.paths['/api/federation/live-score'].post.responses['409']
      .content['application/json'].schema.properties.code.enum,
    ['stale_live_score']
  );
});