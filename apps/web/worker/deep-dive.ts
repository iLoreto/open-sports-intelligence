import { assessMatchup } from './deep-dive-forecast.ts';
import { getMatchupAnalysis, getTeamComparisonAnalysis, analysisFailure, espnDeepDiveSports, type EspnDeepDiveSport } from './matchup-analysis.ts';
import { recordProvider, traceId, createAnalysisPayloadProbe, type AnalysisPayloadProbe } from './diagnostics.ts';
type FormGame={scored:number;allowed:number;result:string;venue?:string|null};
type EntitlementService={fetch(request:Request):Promise<Response>};
function summarize(games:FormGame[]){
 const n=games.length;
 return {sample:n,wins:games.filter(g=>g.result==='W').length,draws:games.filter(g=>g.result==='T').length,losses:games.filter(g=>g.result==='L').length,
  averageScored:n?games.reduce((s,g)=>s+g.scored,0)/n:null,averageAllowed:n?games.reduce((s,g)=>s+g.allowed,0)/n:null};
}
export async function getDeepDive(league:EspnDeepDiveSport,eventId:string,signal:AbortSignal,fetcher:typeof fetch=fetch,probe?:AnalysisPayloadProbe){
 const base=await getMatchupAnalysis(league,eventId,signal,{deep:true,fetcher,probe});
 return buildReport(league,base,eventId,10);
}
export async function getTeamDeepDive(league:EspnDeepDiveSport,left:string,right:string,sample:number,signal:AbortSignal,fetcher:typeof fetch=fetch,probe?:AnalysisPayloadProbe){
 const base=await getTeamComparisonAnalysis(league,left,right,sample,signal,fetcher,probe);
 if(base.teams.some(t=>!t.recent.length))throw Error('No verified completed games for one or both teams');
 return buildReport(league,base,null,sample);
}
async function buildReport(league:EspnDeepDiveSport,base:Awaited<ReturnType<typeof getMatchupAnalysis>>,eventId:string|null,requestedSample:number){
 const soccer=espnDeepDiveSports[league].startsWith('soccer/');
 const teams=base.teams.map(t=>({...t,last5:summarize(t.recent.slice(0,5)),last10:summarize(t.recent.slice(0,10)),selected:summarize(t.recent.slice(0,requestedSample)),recent:t.recent.slice(0,requestedSample),
  recentHome:summarize(t.recent.slice(0,requestedSample).filter(g=>g.venue==='home')),recentAway:summarize(t.recent.slice(0,requestedSample).filter(g=>g.venue==='away'))}));
 const meetings=base.headToHead;
 const h2h={sample:meetings.length,leftWins:meetings.filter(g=>g.scores[0]>g.scores[1]).length,
  rightWins:meetings.filter(g=>g.scores[1]>g.scores[0]).length,draws:meetings.filter(g=>g.scores[0]===g.scores[1]).length,
  ...(soccer?{bothScored:meetings.filter(g=>g.scores.every(x=>x>0)).length}:{}),meetings};
 const charts=[
  {id:'recent-scoring',title:soccer?'Recent goals per match':'Recent scoring per game',unit:soccer?'goals':'score',
   categories:teams.map(t=>t.name),series:[{label:'Scored',values:teams.map(t=>t.selected.averageScored)},{label:'Allowed',values:teams.map(t=>t.selected.averageAllowed)}]},
  {id:'form',title:'Recent results',unit:'games',categories:teams.map(t=>t.name),series:[{label:'Wins',values:teams.map(t=>t.selected.wins)},{label:'Draws / ties',values:teams.map(t=>t.selected.draws)},{label:'Losses',values:teams.map(t=>t.selected.losses)}]},
  {id:'head-to-head',title:'Head-to-head results',unit:'games',categories:[teams[0].name,'Draws / ties',teams[1].name],series:[{label:'Meetings',values:[h2h.leftWins,h2h.draws,h2h.rightWins]}]}
 ];
 const assessment=assessMatchup(teams,h2h,{soccer,historyPartial:base.historyPartial,eventId});
 const missing=['confirmed lineups / starting players','live event statistics','opponent-strength adjustment','independent probability model',
  ...(soccer?['xG, big chances, possession, shot quality']:league==='nba'||league==='wnba'||league==='ncaam'?['pace, offensive / defensive efficiency, shooting splits']:league==='nhl'?['MoneyPuck xG, goalie confirmation, special teams']:[])];
 const report={schemaVersion:1,reportType:'deep-dive',coverage:'partial',source:base.source,snapshotId:base.snapshotId,fetchedAt:base.fetchedAt,eventId,league,eventDate:base.eventDate??null,
  historyPartial:base.historyPartial,requestedSample,teams,headToHead:h2h,charts,assessment,missing,
  notes:['Recent home/away splits are within the selected historical sample, not full-season splits.',
   eventId?'Only completed games before event start are used.':'Historical comparison as of retrieval; no upcoming event, venue or starting lineup is assumed.',
   'Soccer history is limited to schedules returned by ESPN; cross-competition meetings may be missing.',
   'No bookmaker price or implied probability is used. The historical assessment is directional only; calibrated win probabilities are not yet available.']};
 const {fetchedAt,...stable}=report;
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(stable)));
 return {...report,reportFingerprint:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join(''),modelVersion:assessment.version};
}
export async function handleDeepDive(request:Request,entitlements?:EntitlementService,accessMode?:string,nbaTeamPaths:readonly string[]=[],payloadDiagnostics?:string):Promise<Response>{
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
 if(request.method!=='GET')return json({error:'Method not allowed'},405);
 const url=new URL(request.url),league=url.searchParams.get('league')||'',game=url.searchParams.get('game')||'';
 const compare=url.pathname==='/api/teams/deep-dive';
 const left=url.searchParams.get('left')||'',right=url.searchParams.get('right')||'',sample=Number(url.searchParams.get('sample')||10);
 const id=(value:string)=>/^[1-9][0-9]{0,11}$/.test(value);
 if(!Object.hasOwn(espnDeepDiveSports,league)||(!compare&&!id(game))||(compare&&(!id(left)||!id(right)||left===right||![5,10,20].includes(sample))))return json({error:'Select a supported team sport and valid matchup or two different teams and sample.'},400);
 const teamPath=(value:string)=>league==='nba'?nbaTeamPaths[Number(value)-1]?.toLowerCase():value;
 const a=compare?teamPath(left):undefined,b=compare?teamPath(right):undefined;
 if(compare&&(!a||!b))return json({error:'Invalid team selection'},400);
 // Public preview is an explicit server-side configuration. All other modes fail closed.
 if(accessMode!=='free'){
 if(!entitlements)return json({error:'Premium entitlement service not configured'},503);
 const cookie=request.headers.get('Cookie');
 if(!cookie)return json({error:'Sign in to access Deep Dive'},401);
 try{
  const decision=await entitlements.fetch(new Request('https://entitlements.internal/check',{method:'POST',
   headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({feature:'sports-deep-dive'})}));
  if(!decision.ok)return json({error:'Premium access not verified'},403);
  const body=await decision.json() as {allowed?:boolean};
  if(body.allowed!==true)return json({error:'Deep Dive subscription required'},403);
 }catch{return json({error:'Premium entitlement verification unavailable'},503);}
 }
 const started=Date.now(),idForDiagnostics=traceId(request);
 try{
  const probe=createAnalysisPayloadProbe(payloadDiagnostics,idForDiagnostics);
  const report=compare?await getTeamDeepDive(league as EspnDeepDiveSport,a!,b!,sample,request.signal,fetch,probe):await getDeepDive(league as EspnDeepDiveSport,game,request.signal,fetch,probe);
  recordProvider(idForDiagnostics,'espn','deep_dive','ok',started,{snapshotAt:report.fetchedAt,modelVersion:report.assessment.version,partial:report.coverage==='partial',httpStatus:200});
  return json(report);
 }catch(error){
  const failure=analysisFailure(error,'Verified ESPN deep-dive data unavailable');
  recordProvider(idForDiagnostics,'espn','deep_dive',failure.errorCode?'provider_error':'service_or_provider_error',started,failure);
  return json(failure,502);
 }
}
