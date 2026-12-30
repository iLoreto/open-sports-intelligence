import { getMatchupAnalysis, espnTeamSports, analysisFailure, type EspnTeamSport } from './matchup-analysis.ts';
import { recordProvider, createAnalysisPayloadProbe } from './diagnostics.ts';

export const matchupLeagues = Object.keys(espnTeamSports);
export async function analyzeMatchup(league: unknown, eventId: unknown, signal: AbortSignal, correlationId: string | null, fetcher: typeof fetch = fetch, payloadDiagnostics?:string) {
  if (typeof league !== 'string' || !Object.hasOwn(espnTeamSports, league) || typeof eventId !== 'string' || !/^\d{1,12}$/.test(eventId)) {
    return {status:400, value:{error:'Select a supported ESPN matchup.'}};
  }
  const started = Date.now();
  try {
    const report = await getMatchupAnalysis(league as EspnTeamSport, eventId, signal, {fetcher,probe:createAnalysisPayloadProbe(payloadDiagnostics,correlationId)});
    recordProvider(correlationId,'espn','espn_read','ok',started,{snapshotAt:report.fetchedAt,partial:report.historyPartial,httpStatus:200});
    return {status:200,value:report};
  } catch (error) {
    const failure = analysisFailure(error, 'ESPN matchup analysis unavailable');
    recordProvider(correlationId,'espn','espn_read',failure.errorCode?'provider_error':'service_or_provider_error',started,failure);
    return {status:502,value:failure};
  }
}
