export const openApiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Scraper API',
    version: '1.0.0',
    description: 'API de importación federativa y actualización de estadísticas complementarias de jugadores.'
  },
  servers: [{ url: '/', description: 'Servidor actual' }],
  tags: [
    { name: 'General' },
    { name: 'Federación' },
    { name: 'Estadísticas complementarias' }
  ],
  paths: {
    '/health': {
      get: {
        tags: ['General'],
        summary: 'Estado del servidor',
        responses: {
          '200': {
            description: 'Servidor disponible',
            content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, status: { type: 'string' } } } } }
          }
        }
      }
    },
    '/api/federation/options': {
      get: {
        tags: ['Federación'],
        summary: 'Obtener opciones de importación federativa',
        responses: { '200': { description: 'Catálogos de Federación' }, '503': { description: 'Supabase no está configurado' } }
      }
    },
    '/api/federation/import': {
      post: {
        tags: ['Federación'],
        summary: 'Importar payload de partido y play-by-play',
        description: 'Ruta original usada por la extensión de Scraper. No admite liveMatchId; usa /api/federation/live-import para snapshots de MatchOnline.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['statsPayload', 'pbpPayload'],
                properties: {
                  statsPayload: {
                    type: 'object',
                    required: ['header', 'boxscore'],
                    properties: {
                      header: {
                        type: 'object',
                        required: ['date', 'localTeam', 'visitorTeam', 'score'],
                        properties: {
                          date: { type: 'string', format: 'date-time' },
                          localTeam: { type: 'object', required: ['name'], properties: { uuid: { type: 'string' }, name: { type: 'string' }, shortName: { type: 'string' } } },
                          visitorTeam: { type: 'object', required: ['name'], properties: { uuid: { type: 'string' }, name: { type: 'string' }, shortName: { type: 'string' } } },
                          score: { type: 'object', required: ['local', 'visitor'], properties: { local: { type: 'number' }, visitor: { type: 'number' } } }
                        }
                      },
                      boxscore: { type: 'array', items: { type: 'object' } },
                      shotChart: { type: 'object' },
                      scoreEvolution: { type: 'array', items: { type: 'object' } }
                    }
                  },
                  pbpPayload: {
                    type: 'object',
                    required: ['playByPlay'],
                    properties: { playByPlay: { type: 'array', items: { type: 'object' } } }
                  },
                  metadata: { type: 'object', additionalProperties: true },
                  sourceUrl: { type: 'string', format: 'uri' }
                }
              }
            }
          }
        },
        responses: { '200': { description: 'Partido importado' }, '400': { description: 'Payload no válido' }, '500': { description: 'Error durante la importación' } }
      }
    },
    '/api/federation/live-import': {
      post: {
        tags: ['Federación'],
        summary: 'Importar o reemplazar un snapshot de partido directo',
        description: 'Endpoint exclusivo para MatchOnline. Repetir liveMatchId reemplaza atómicamente los datos del snapshot. Si faltan estadísticas individuales en boxscore, deriva puntos de las transiciones PBP y faltas personales de eventos F1; también calcula mas_menos a partir de cambios de marcador e intervalos IN/OUT, infiriendo titulares solo cuando el quinteto inicial es inequívoco. La importación federativa original permanece sin estas derivaciones en /api/federation/import.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                allOf: [
                  { $ref: '#/paths/~1api~1federation~1import/post/requestBody/content/application~1json/schema' },
                  {
                    type: 'object',
                    required: ['liveMatchId'],
                    properties: {
                      liveMatchId: {
                        oneOf: [
                          { type: 'integer', minimum: 1, maximum: 9007199254740991 },
                          { type: 'string', pattern: '^[1-9][0-9]*$' }
                        ],
                        description: 'Identificador numérico de /directe/<id>. Repetir este ID sustituye atómicamente el snapshot anterior.'
                      }
                    }
                  }
                ]
              }
            }
          }
        },
        responses: {
          '200': {
            description: 'Snapshot importado; result.statsDiagnostics contiene conteos del boxscore, normalización y filas enviadas a la RPC',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                    result: {
                      type: 'object',
                      properties: {
                        statsDiagnostics: {
                          type: 'object',
                          properties: {
                            sourceBoxscorePlayers: { type: 'integer' },
                            normalizedPlayers: { type: 'integer' },
                            normalizedPlayerStatRecords: { type: 'integer' },
                            numericPlayerStatRecords: { type: 'integer' },
                            playerStatsRowsSentToRpc: { type: 'integer' }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          '400': { description: 'Snapshot o liveMatchId no válido' },
          '409': {
            description: 'Snapshot descartado porque su marcador es inferior al ya guardado',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', enum: [false] },
                    code: { type: 'string', enum: ['stale_live_snapshot'] },
                    error: { type: 'string' }
                  }
                }
              }
            }
          },
          '503': { description: 'Importación en directo no configurada' },
          '500': { description: 'Error durante la importación' }
        }
      }
    },
    '/api/federation/live-score': {
      post: {
        tags: ['Federación'],
        summary: 'Actualizar inmediatamente el marcador de un partido directo',
        description: 'Actualiza únicamente los puntos del partido existente. No reemplaza estadísticas, jugadas ni el snapshot completo.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['liveMatchId', 'localScore', 'visitorScore'],
                properties: {
                  liveMatchId: {
                    oneOf: [
                      { type: 'integer', minimum: 1, maximum: 9007199254740991 },
                      { type: 'string', pattern: '^[1-9][0-9]*$' }
                    ]
                  },
                  localScore: { type: 'integer', minimum: 0 },
                  visitorScore: { type: 'integer', minimum: 0 }
                }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Marcador actualizado; los demás datos del snapshot no cambian' },
          '400': { description: 'ID o marcador no válido' },
          '404': { description: 'Aún no existe un snapshot completo para este partido' },
          '409': {
            description: 'Actualización descartada porque reduciría el marcador guardado',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', enum: [false] },
                    code: { type: 'string', enum: ['stale_live_score'] },
                    error: { type: 'string' },
                    currentScore: {
                      type: 'object',
                      properties: {
                        local: { type: 'integer', nullable: true },
                        visitor: { type: 'integer', nullable: true }
                      }
                    }
                  }
                }
              }
            }
          },
          '503': { description: 'Actualización en directo no configurada' },
          '500': { description: 'Error actualizando el marcador' }
        }
      }
    },
    '/api/complementary-stats/options': {
      get: {
        tags: ['Estadísticas complementarias'],
        summary: 'Consultar opciones de catálogo filtradas',
        parameters: [
          {
            name: 'type', in: 'query', required: true,
            schema: { type: 'string', enum: ['seasons', 'categories', 'competitions', 'matchdays', 'matches', 'teams'] }
          },
          { name: 'seasonId', in: 'query', schema: { type: 'string' }, description: 'Requerido para categories y competitions' },
          { name: 'categoryId', in: 'query', schema: { type: 'string' }, description: 'Requerido para competitions' },
          { name: 'competitionId', in: 'query', schema: { type: 'string' }, description: 'Requerido para matchdays y matches' },
          { name: 'matchday', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'Requerido para matches' },
          { name: 'matchId', in: 'query', schema: { type: 'string' }, description: 'Requerido para teams' }
        ],
        responses: {
          '200': { description: 'Opciones asociadas al contexto solicitado', content: { 'application/json': { schema: { $ref: '#/components/schemas/OptionsResponse' } } } },
          '400': { description: 'Tipo de catálogo o filtros no válidos' },
          '503': { description: 'Supabase no está configurado' }
        }
      }
    },
    '/api/complementary-stats/import': {
      post: {
        tags: ['Estadísticas complementarias'],
        summary: 'Actualizar estadísticas complementarias de un partido',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ComplementaryImportRequest' } } }
        },
        responses: {
          '200': { description: 'Filas actualizadas' },
          '400': { description: 'Contexto, dorsal o estadística no válidos' },
          '503': { description: 'Importación no configurada' }
        }
      }
    }
  },
  components: {
    schemas: {
      OptionsResponse: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', example: true },
          options: { type: 'array', items: { type: 'object', properties: { id: { oneOf: [{ type: 'string' }, { type: 'integer' }] }, name: { type: 'string' } } } }
        }
      },
      ComplementaryImportRequest: {
        type: 'object',
        required: ['context', 'rows'],
        properties: {
          context: {
            type: 'object',
            required: ['seasonId', 'categoryId', 'competitionId', 'matchday', 'matchId', 'teamId', 'includedMatchCount', 'confirmedSingleMatch'],
            properties: {
              seasonId: { type: 'string' }, categoryId: { type: 'string' }, competitionId: { type: 'string' },
              matchday: { type: 'integer', minimum: 1 }, matchId: { type: 'string' }, teamId: { type: 'string' },
              includedMatchCount: { type: 'integer', enum: [1] }, confirmedSingleMatch: { type: 'boolean', enum: [true] }
            }
          },
          rows: {
            type: 'array', minItems: 1, maxItems: 100,
            items: {
              type: 'object', required: [
                'jerseyNumber', 't2Made', 't2Attempted', 't3Made', 't3Attempted', 'tlMade', 'tlAttempted',
                'rebounds', 'assists', 'steals', 'turnovers'
              ],
              properties: {
                jerseyNumber: { type: 'string', pattern: '^\\d+$' }, playerName: { type: 'string' },
                t2Made: { type: 'integer', minimum: 0 }, t2Attempted: { type: 'integer', minimum: 0 },
                t3Made: { type: 'integer', minimum: 0 }, t3Attempted: { type: 'integer', minimum: 0 },
                tlMade: { type: 'integer', minimum: 0 }, tlAttempted: { type: 'integer', minimum: 0 },
                rebounds: { type: 'integer', minimum: 0 }, assists: { type: 'integer', minimum: 0 },
                steals: { type: 'integer', minimum: 0 }, turnovers: { type: 'integer', minimum: 0 }
              }
            }
          }
        }
      }
    }
  }
};