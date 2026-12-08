import { getMatchupAnalysis, espnDeepDiveSports, type EspnDeepDiveSport } from './matchup-analysis.ts';
type FormGame={scored:number;allowed:number;result:string;venue?:string|null};
type EntitlementService={fetch(request:Request):Promise<Response>};
function summarize(games:FormGame[]){
 const n=games.length;
 return {sample:n,wins:games.filter(g=>g.result==='W').length,draws:games.filter(g=>g.result==='T').length,losses:games.filter(g=>g.result==='L').length,
  averageScored:n?games.reduce((s,g)=>s+g.scored,0)/n:null,averageAllowed:n?games.reduce((s,g)=>s+g.allowed,0)/n:null};
}
export async function getDeepDive(league:EspnDeepDiveSport,eventId:string,signal:AbortSignal){
 const base=await getMatchupAnalysis(league,eventId,signal,{deep:true});
 const soccer=espnDeepDiveSports[league].startsWith('soccer/');
 const teams=base.teams.map(t=>({...t,last5:summarize(t.recent.slice(0,5)),last10:summarize(t.recent),
  recentHome:summarize(t.recent.filter(g=>g.venue==='home')),recentAway:summarize(t.recent.filter(g=>g.venue==='away'))}));
 const meetings=base.headToHead;
 const h2h={sample:meetings.length,leftWins:meetings.filter(g=>g.scores[0]>g.scores[1]).length,
  rightWins:meetings.filter(g=>g.scores[1]>g.scores[0]).length,draws:meetings.filter(g=>g.scores[0]===g.scores[1]).length,
  ...(soccer?{bothScored:meetings.filter(g=>g.scores.every(x=>x>0)).length}:{}),meetings};
 const charts=[
  {id:'recent-scoring',title:soccer?'Recent goals per match':'Recent scoring per game',unit:soccer?'goals':'score',
   categories:teams.map(t=>t.name),series:[{label:'Scored',values:teams.map(t=>t.last10.averageScored)},{label:'Allowed',values:teams.map(t=>t.last10.averageAllowed)}]},
  {id:'form',title:'Recent results',unit:'games',categories:teams.map(t=>t.name),series:[{label:'Wins',values:teams.map(t=>t.last10.wins)},{label:'Draws / ties',values:teams.map(t=>t.last10.draws)},{label:'Losses',values:teams.map(t=>t.last10.losses)}]},
  {id:'head-to-head',title:'Head-to-head results',unit:'games',categories:[teams[0].name,'Draws / ties',teams[1].name],series:[{label:'Meetings',values:[h2h.leftWins,h2h.draws,h2h.rightWins]}]}
 ];
 const missing=['confirmed lineups / starting players','live event statistics','opponent-strength adjustment','independent probability model',
  ...(soccer?['xG, big chances, possession, shot quality']:league==='nba'||league==='wnba'||league==='ncaam'?['pace, offensive / defensive efficiency, shooting splits']:league==='nhl'?['MoneyPuck xG, goalie confirmation, special teams']:[])];
 return {schemaVersion:1,reportType:'deep-dive',coverage:'partial',source:base.source,fetchedAt:base.fetchedAt,eventId,league,eventDate:base.eventDate??null,
  historyPartial:base.historyPartial,requestedSample:10,teams,headToHead:h2h,charts,missing,
  notes:['Recent home/away splits are within the retrieved recent-ten sample, not full-season splits.',
   'Only completed games before event start are used. Soccer history is limited to schedules returned by ESPN; cross-competition meetings may be missing.',
   'No bookmaker price or implied probability is used. No prediction is returned without a validated model.']};
}
export async function handleDeepDive(request:Request,entitlements?:EntitlementService,accessMode?:string):Promise<Response>{
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
 if(request.method!=='GET')return json({error:'Method not allowed'},405);
 const url=new URL(request.url),league=url.searchParams.get('league')||'',game=url.searchParams.get('game')||'';
 if(!Object.hasOwn(espnDeepDiveSports,league)||!/^\d{1,12}$/.test(game))return json({error:'Supported team-sport ESPN event required. Tennis provider pending.'},400);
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
 try{return json(await getDeepDive(league as EspnDeepDiveSport,game,request.signal));}
 catch{return json({error:'Verified ESPN deep-dive data unavailable'},502);}
}
