export type LiveScoreUpdateResult =
  | { status: 'updated' }
  | { status: 'not_found' }
  | {
      status: 'stale';
      currentScore: { local: number | null; visitor: number | null };
    };

export const persistLiveScoreUpdate = async (
  database: any,
  liveMatchId: string,
  localScore: number,
  visitorScore: number
): Promise<LiveScoreUpdateResult> => {
  const { data, error } = await database
    .from('partidos')
    .update({ puntos_local: localScore, puntos_visitante: visitorScore })
    .eq('id_match_extern', liveMatchId)
    .lte('puntos_local', localScore)
    .lte('puntos_visitante', visitorScore)
    .select('id')
    .maybeSingle();

  if (error) throw new Error(`Live score update failed: ${error.message}`);
  if (data) return { status: 'updated' };

  const { data: existingMatch, error: lookupError } = await database
    .from('partidos')
    .select('id, puntos_local, puntos_visitante')
    .eq('id_match_extern', liveMatchId)
    .maybeSingle();

  if (lookupError) throw new Error(`Live score lookup failed: ${lookupError.message}`);
  if (!existingMatch) return { status: 'not_found' };

  const storedLocal = typeof existingMatch.puntos_local === 'number'
    ? existingMatch.puntos_local
    : null;
  const storedVisitor = typeof existingMatch.puntos_visitante === 'number'
    ? existingMatch.puntos_visitante
    : null;
  if ((storedLocal !== null && storedLocal > localScore)
    || (storedVisitor !== null && storedVisitor > visitorScore)) {
    return {
      status: 'stale',
      currentScore: { local: storedLocal, visitor: storedVisitor }
    };
  }

  throw new Error(`Live score update matched ${liveMatchId} but did not update its row.`);
};
