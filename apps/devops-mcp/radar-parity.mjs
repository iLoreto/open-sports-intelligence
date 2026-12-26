// Owner-only production diagnostic transport. Never forward incoming DevOps,
// GitHub or Cloudflare credentials. Exchange the separately provisioned
// diagnostics client secret for a short-lived, narrowly scoped access token.
const RADAR='https://open-sports-intelligence.iloreto97.workers.dev';
const MAX=2*1024*1024;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const id=x=>typeof x==='string'&&/^[1-9][0-9]{0,11}$/.test(x);
const stamp=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(x)&&Number.isFinite(Date.parse(x));
const providerDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(x)&&Number.isFinite(Date.parse(x));
const snapshot=x=>typeof x==='string'&&/^espn-normalized-v1:[a-f0-9]{64}$/.test(x);
const fingerprint=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const standard=['nba','nfl','nhl','mlb','wnba','ncaaf','ncaam','ncaav'];
const leagues=[...standard,'epl','champions','seriea','laliga','bundesliga','ligue1','ligamx','mls'];
export const parityProperties={
 kind:{type:'string',enum:['analyze_matchup','deep_dive_matchup','deep_dive_teams']},
 league:{type:'string',enum:leagues},eventId:{type:'string'},
 leftTeamId:{type:'string'},rightTeamId:{type:'string'},
 portalLeftId:{type:'string'},portalRightId:{type:'string'},
 sample:{type:'string',enum:['5','10','20']}
};
export const parityRequired=['kind','league'];
const sameKeys=(a,keys)=>Object.keys(a).length===keys.length&&keys.every(k=>Object.hasOwn(a,k));

function selection(a){
 const {kind,league}=a;
 if(!leagues.includes(league)||!parityProperties.kind.enum.includes(kind))return null;
 if(kind!=='deep_dive_teams'){
  if(!sameKeys(a,['kind','league','eventId'])||!id(a.eventId)||kind==='analyze_matchup'&&!standard.includes(league))return null;
  return {path:(kind==='analyze_matchup'?'/api/games/analyze':'/api/games/deep-dive')+'?'+new URLSearchParams({league,game:a.eventId}),
   args:{league,eventId:a.eventId},expectedSample:10,teamIds:null};
 }
 const nba=league==='nba';
 const keys=['kind','league','leftTeamId','rightTeamId','sample',...(nba?['portalLeftId','portalRightId']:[])];
 if(!sameKeys(a,keys)||!id(a.leftTeamId)||!id(a.rightTeamId)||a.leftTeamId===a.rightTeamId||!['5','10','20'].includes(a.sample))return null;
 if(nba&&(!id(a.portalLeftId)||!id(a.portalRightId)||Number(a.portalLeftId)>30||Number(a.portalRightId)>30||a.portalLeftId===a.portalRightId))return null;
 return {path:'/api/teams/deep-dive?'+new URLSearchParams({league,left:nba?a.portalLeftId:a.leftTeamId,right:nba?a.portalRightId:a.rightTeamId,sample:a.sample}),
  args:{league,leftTeamId:a.leftTeamId,rightTeamId:a.rightTeamId,sample:Number(a.sample)},expectedSample:Number(a.sample),teamIds:[a.leftTeamId,a.rightTeamId]};
}

// Read at most the fixed byte bound, including decoded/streamed bodies.
async function readJson(response,max=MAX){
 if(!response.body)throw Error('missing body');
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let bytes=0,text='';
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   bytes+=value.byteLength;if(bytes>max){await reader.cancel();throw Error('oversize');}
   text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
 }finally{reader.releaseLock();}
}
const requestId=r=>{const x=r.headers.get('X-Sports-Request-Id');return x&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x)?x:null;};
const credential=e=>typeof e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET==='string'&&/^[a-f0-9]{64}$/.test(e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET)?e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET:null;
async function request(fetcher,path,init={},timeout=12000,max=MAX){
 let r;
 try{
  r=await fetcher(RADAR+path,{...init,redirect:'manual',signal:AbortSignal.timeout(timeout)});
  const meta={http:r.status,requestId:requestId(r)};
  if(!r.ok){
   const status=r.status===401?'unauthorized':r.status===403?'forbidden':r.status===429?'rate_limited':r.status>=300&&r.status<400?'unexpected_redirect':'http_error';
   const bearerChallenge=/^Bearer\b/i.test(r.headers.get('WWW-Authenticate')??'');
   await r.body?.cancel();
   return {...meta,status,bearerChallenge};
  }
  return {...meta,status:'ok',payload:await readJson(r,max)};
 }catch{return {http:r?.status??null,requestId:r?requestId(r):null,status:r?'invalid_response':'transport_error'};}
}
async function accessToken(e,fetcher){
 const secret=credential(e);
 if(!secret)return {http:null,requestId:null,status:'credential_missing'};
 const response=await request(fetcher,'/oauth/devops/token',{method:'POST',headers:{
  Authorization:'Basic '+btoa('iloreto-devops:'+secret),'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
  body:new URLSearchParams({grant_type:'client_credentials',scope:'sports:diagnostics',resource:RADAR+'/mcp'}).toString()},12000,8192);
 if(response.status!=='ok')return response;
 const {payload,...meta}=response;
 if(!object(payload)||payload.token_type!=='Bearer'||payload.scope!=='sports:diagnostics'||payload.expires_in!==300||
  typeof payload.access_token!=='string'||!/^srd1\.\d{10}\.\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(payload.access_token)||Object.hasOwn(payload,'refresh_token'))
  return {...meta,status:'invalid_response'};
 return {...meta,token:payload.access_token};
}
async function mcp(fetcher,name,args,accessToken){
 // The deployed Sports Radar transport is stateless JSON. Avoid initialize:
 // its existing storage bootstrap is outside this read-only diagnostic.
 const response=await request(fetcher,'/mcp',{method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})},95000);
 if(response.status!=='ok')return response;
 const {payload:rpc,...meta}=response;
 if(!object(rpc)||rpc.jsonrpc!=='2.0'||rpc.id!==1)return {...meta,status:'invalid_response'};
 if(rpc.error)return {...meta,status:'rpc_error'};
 if(!object(rpc.result)||!Array.isArray(rpc.result.content)||rpc.result.content.length!==1||rpc.result.content[0]?.type!=='text'||typeof rpc.result.content[0].text!=='string')return {...meta,status:'invalid_response'};
 let payload;try{payload=JSON.parse(rpc.result.content[0].text);}catch{return {...meta,status:'invalid_response'};}
 if(rpc.result.isError===true)return {...meta,status:payload?.code==='RATE_LIMITED'?'rate_limited':payload?.code==='RATE_LIMIT_UNAVAILABLE'?'rate_limit_unavailable':'tool_error'};
 if(rpc.result.isError!==false||!object(payload)||Object.hasOwn(payload,'error'))return {...meta,status:'invalid_response'};
 return {...meta,payload};
}
function evidence(response){const {payload,token,...meta}=response;return meta;}
function block(response){return ['unauthorized','forbidden','credential_missing'].includes(response.status)?'BLOCKED_AUTH':'UNAVAILABLE';}

export async function smokeRadar(a,e,fetcher){
 const startedAt=new Date().toISOString();
 const health=await request(fetcher,'/api/health',{},12000,65536);
 const healthOk=health.status==='ok'&&health.payload?.status==='ok'&&health.payload?.backgroundScanning===false;
 const auth=await accessToken(e,fetcher);
 const m=auth.status==='ok'?await mcp(fetcher,'get_scoreboard',a,auth.token):{http:null,requestId:null,status:auth.status==='credential_missing'?'credential_missing':'not_run'};
 const p=m.payload;
 const source='https://site.api.espn.com/apis/site/v2/sports/'+({nba:'basketball/nba',nhl:'hockey/nhl',champions:'soccer/uefa.champions'}[a.league])+'/scoreboard?dates='+a.date+'&limit=100';
 const valid=m.status==='ok'&&Array.isArray(p?.data?.events)&&p.source===source&&stamp(p.fetchedAt);
 const mcpResult=valid?{...evidence(m),authenticated:true,events:p.data.events.length,source:p.source,fetchedAt:p.fetchedAt}:
  {...evidence(m),status:m.status==='ok'?'invalid_response':m.status,authenticated:block(auth)==='BLOCKED_AUTH'||block(m)==='BLOCKED_AUTH'?false:null};
 return {startedAt,status:!healthOk?'UNAVAILABLE':valid?'PASS':auth.status!=='ok'?block(auth):m.status==='ok'?'UNAVAILABLE':block(m),
  health:{...evidence(health),status:healthOk?'ok':health.status==='ok'?'invalid_response':health.status,backgroundScanning:health.payload?.backgroundScanning===false?false:null},
  auth:evidence(auth),mcp:mcpResult,coverage:'An authenticated successful scoreboard response is required for PASS. Missing credentials are not an outage. Empty events are not proof of no fixtures.'};
}

// Canonical equality ignores only the top-level retrieval timestamp, preserves
// array order, and compares all remaining fields (including stats and model).
function canonical(x){
 if(Array.isArray(x))return x.map(canonical);
 if(object(x))return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));
 return x;
}
const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const count=x=>Number.isSafeInteger(x)&&x>=0;
const numericOrNull=x=>x===null||Number.isFinite(x);
const strings=x=>Array.isArray(x)&&x.every(v=>typeof v==='string');
const form=x=>object(x)&&count(x.sample)&&count(x.wins)&&count(x.draws)&&count(x.losses)&&x.wins+x.draws+x.losses===x.sample&&numericOrNull(x.averageScored)&&numericOrNull(x.averageAllowed);
const meeting=x=>object(x)&&providerDate(x.date)&&Array.isArray(x.scores)&&x.scores.length===2&&x.scores.every(Number.isFinite);
function validReport(p,kind,a,selected){
 if(!object(p)||p.source!=='ESPN'||!stamp(p.fetchedAt)||!snapshot(p.snapshotId)||typeof p.historyPartial!=='boolean'||
   !Array.isArray(p.teams)||p.teams.length!==2||p.teams.some(t=>!id(t?.id)||typeof t.name!=='string'||!t.name||!Array.isArray(t.recent)||typeof t.historyPartial!=='boolean'||
   !(t.poll===null||object(t.poll))||!(t.standing===null||object(t.standing))||!(t.injuries===null||Array.isArray(t.injuries))||
   t.recent.some(g=>!object(g)||!providerDate(g.date)||typeof g.opponent!=='string'||!Number.isFinite(g.scored)||!Number.isFinite(g.allowed)||!['W','L','T'].includes(g.result)))||p.teams[0].id===p.teams[1].id)return false;
 if(kind==='analyze_matchup')return !Object.hasOwn(p,'reportFingerprint')&&!Object.hasOwn(p,'modelVersion')&&p.teams.every(t=>t.recent.length<=5)&&Array.isArray(p.headToHead)&&p.headToHead.every(meeting);
 return p.schemaVersion===1&&p.reportType==='deep-dive'&&p.coverage==='partial'&&p.league===a.league&&p.eventId===(a.eventId??null)&&
  (p.eventDate===null||providerDate(p.eventDate))&&p.requestedSample===selected.expectedSample&&
  fingerprint(p.reportFingerprint)&&typeof p.modelVersion==='string'&&/^[a-z0-9-]{1,64}$/.test(p.modelVersion)&&p.assessment?.version===p.modelVersion&&Object.hasOwn(p.assessment,'probability')&&
  object(p.headToHead)&&Array.isArray(p.headToHead.meetings)&&p.headToHead.meetings.every(meeting)&&p.headToHead.sample===p.headToHead.meetings.length&&
  count(p.headToHead.leftWins)&&count(p.headToHead.rightWins)&&count(p.headToHead.draws)&&p.headToHead.leftWins+p.headToHead.rightWins+p.headToHead.draws===p.headToHead.sample&&
  Array.isArray(p.charts)&&p.charts.length>0&&strings(p.missing)&&strings(p.notes)&&p.teams.every(t=>
   ['last5','last10','selected','recentHome','recentAway'].every(k=>form(t[k]))&&t.selected.sample===t.recent.length&&t.recent.length<=selected.expectedSample);
}
function reportEvidence(p){
 return {source:p.source,fetchedAt:p.fetchedAt,snapshotId:p.snapshotId,reportFingerprint:p.reportFingerprint??null,modelVersion:p.modelVersion??null,historyPartial:p.historyPartial,coverage:p.coverage==='partial'?'partial':null,
  teams:p.teams.map(t=>({id:t.id,sample:t.recent.length,...(t.selected?{selected:Object.fromEntries(['wins','draws','losses','averageScored','averageAllowed'].map(k=>[k,Number.isFinite(t.selected[k])?t.selected[k]:null]))}:{})})),headToHeadSample:Array.isArray(p.headToHead)?p.headToHead.length:p.headToHead.meetings.length};
}
export async function verifyParity(a,e,fetcher){
 const selected=selection(a);
 if(!selected)throw Error('Invalid parity selection');
 const startedAt=new Date().toISOString();
 const base={startedAt,kind:a.kind,league:a.league,request:selected.args};
 const auth=await accessToken(e,fetcher);
 if(auth.status!=='ok')return {...base,status:block(auth),auth:evidence(auth),api:{status:'not_run',http:null},mcp:{status:auth.status==='credential_missing'?'credential_missing':'not_run',http:null},matches:null};
 base.auth=evidence(auth);
 // Authenticate on the real MCP before making another expensive provider call.
 const m=await mcp(fetcher,a.kind,selected.args,auth.token);
 if(m.status!=='ok')return {...base,status:block(m),api:{status:'not_run',http:null},mcp:evidence(m),matches:null};
 if(!validReport(m.payload,a.kind,a,selected))return {...base,status:'UNAVAILABLE',api:{status:'not_run',http:null},mcp:{...evidence(m),status:'invalid_response'},matches:null};
 const api=await request(fetcher,selected.path,{headers:{Accept:'application/json'}},95000);
 const mp=m.payload;
 const mcpEvidence={...evidence(m),...reportEvidence(mp)};
 if(api.status!=='ok')return {...base,status:block(api),api:evidence(api),mcp:mcpEvidence,matches:null};
 if(!validReport(api.payload,a.kind,a,selected))return {...base,status:'UNAVAILABLE',api:{...evidence(api),status:'invalid_response'},mcp:mcpEvidence,matches:null};
 const ap=api.payload;
 const {fetchedAt:af,...ar}=ap,{fetchedAt:mf,...mr}=mp;
 const fields=[...new Set([...Object.keys(ar),...Object.keys(mr)])].sort().filter(k=>!Object.hasOwn(ar,k)||!Object.hasOwn(mr,k)||!equal(ar[k],mr[k]));
 const identities=ap.teams.map(t=>t.id),mcpIds=mp.teams.map(t=>t.id);
 const sameTeams=equal(identities,mcpIds)&&(!selected.teamIds||equal(identities,selected.teamIds));
 const sameSnapshot=ap.snapshotId===mp.snapshotId;
 const sameModel=(ap.modelVersion??null)===(mp.modelVersion??null);
 const sameFingerprint=(ap.reportFingerprint??null)===(mp.reportFingerprint??null);
 const sameReport=fields.length===0;
 const status=!sameTeams||!sameModel?'MISMATCH':sameSnapshot?(sameReport?'MATCH':'MISMATCH'):'DATA_CHANGED';
 return {...base,status,api:{...evidence(api),...reportEvidence(ap)},mcp:mcpEvidence,
  matches:{teams:sameTeams,snapshot:sameSnapshot,model:a.kind==='analyze_matchup'?null:sameModel,fingerprint:a.kind==='analyze_matchup'?null:sameFingerprint,teamStatistics:equal(ap.teams,mp.teams),headToHead:equal(ap.headToHead,mp.headToHead),normalizedReport:sameReport},
  // Only report differences in known contract fields, never upstream values/keys.
  differingFields:fields.filter(k=>['source','snapshotId','teams','headToHead','historyPartial','schemaVersion','reportType','coverage','eventId','league','eventDate','requestedSample','charts','assessment','missing','notes','reportFingerprint','modelVersion'].includes(k)),
  otherDifferingFieldCount:fields.filter(k=>!['source','snapshotId','teams','headToHead','historyPartial','schemaVersion','reportType','coverage','eventId','league','eventDate','requestedSample','charts','assessment','missing','notes','reportFingerprint','modelVersion'].includes(k)).length,
  coverage:'One production request per transport; DATA_CHANGED means different snapshot identities and is inconclusive, not parity success. Partial history stays partial. Not installed ChatGPT acceptance or proof across other inputs.'};
}
