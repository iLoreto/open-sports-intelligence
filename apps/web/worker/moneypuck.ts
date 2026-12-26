// Both existing Sports Radar channels read the same already deployed private
// MoneyPuck RPC and immutable nightly snapshot. Never download CSVs here.
import { attribution, normalizeMoneyPuckTeam, seasonFor, snapshotMaxAgeMs } from '../../moneypuck-core/data.ts';
import { recordProvider } from './diagnostics.ts';

export type MoneyPuckService={callTool(name:string,args:Record<string,unknown>):Promise<string>};
type RpcPayload={isError:boolean;content:[{type:'text';text:string}]};
const isObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);

export async function readMoneyPuckRpc(service:MoneyPuckService,name:string,args:Record<string,unknown>):Promise<{payload:RpcPayload;bytes:number}>{
 const raw=await service.callTool(name,args);
 const bytes=typeof raw==='string'?new TextEncoder().encode(raw).byteLength:0;
 if(typeof raw!=='string'||bytes>512*1024)throw Error('Invalid response size');
 const value:unknown=JSON.parse(raw);
 if(!isObject(value)||typeof value.isError!=='boolean'||!Array.isArray(value.content)||value.content.length!==1||
    !isObject(value.content[0])||value.content[0].type!=='text'||typeof value.content[0].text!=='string')
   throw Error('Invalid MoneyPuck RPC envelope');
 return {payload:{isError:value.isError,content:[{type:'text',text:value.content[0].text}]},bytes};
}

type ComparisonEnv={MONEYPUCK_MCP?:MoneyPuckService;MONEYPUCK_GATEWAY_ACCESS?:string};
export interface XgTeam {
 abbreviation:string;games:number;xgShare:number;xgf60:number;xga60:number;xgd60:number;
 highDangerFor:number|null;highDangerAgainst:number|null;
}
const nonnegative=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const count=(v:unknown)=>nonnegative(v)&&Number.isInteger(v)?v:null;
function projectTeam(rows:unknown,expected:string):XgTeam {
 if(!Array.isArray(rows)||rows.length!==1||!isObject(rows[0]))throw Error('Missing or ambiguous team row');
 const r=rows[0];
 if(r.team!==expected||r.situation!=='5on5'||!nonnegative(r.games_played)||!Number.isInteger(r.games_played)||r.games_played===0||
    !nonnegative(r.xgShare)||r.xgShare>1||!nonnegative(r.xgf60)||!nonnegative(r.xga60))
   throw Error('Invalid cached xG row');
 return {abbreviation:expected,games:r.games_played,xgShare:r.xgShare,xgf60:r.xgf60,xga60:r.xga60,
   xgd60:r.xgf60-r.xga60,highDangerFor:count(r.highDangerShotsFor),highDangerAgainst:count(r.highDangerShotsAgainst)};
}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

// Public portal retains only its existing two-team 5-on-5 projection. It
// cannot choose an RPC method, return full cached rows, or invoke a harvest.
export async function moneyPuckComparison(left:string,right:string,env:ComparisonEnv,correlationId:string|null,now=Date.now()):Promise<Response>{
 if(!/^[A-Z]{2,4}$/.test(left)||!/^[A-Z]{2,4}$/.test(right)||normalizeMoneyPuckTeam(left)===normalizeMoneyPuckTeam(right))
   return json({error:'Select two different NHL team abbreviations.'},400);
 if(env.MONEYPUCK_GATEWAY_ACCESS!=='enabled'||!env.MONEYPUCK_MCP)
   return json({error:'MoneyPuck cached comparison is temporarily unavailable.',code:'SERVICE_UNAVAILABLE'},503);
 const started=Date.now();
 try{
   const {payload,bytes}=await readMoneyPuckRpc(env.MONEYPUCK_MCP,'compare_teams',{left,right});
   const value:unknown=JSON.parse(payload.content[0].text);
   if(!isObject(value))throw Error('Invalid MoneyPuck comparison');
   const timestamp=typeof value.harvestedAt==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.harvestedAt)&&Number.isFinite(Date.parse(value.harvestedAt))
     ?value.harvestedAt:null;
   const season=typeof value.season==='number'&&Number.isInteger(value.season)?value.season:null;
   if(value.stale===true||(!payload.isError&&timestamp!==null&&season!==null&&(season!==seasonFor(new Date(now))||now-Date.parse(timestamp)>snapshotMaxAgeMs))){
     recordProvider(correlationId,'moneypuck','moneypuck_rpc','service_or_provider_error',started,{payloadBytes:bytes,snapshotAt:timestamp});
     return json({error:'MoneyPuck snapshot is stale; wait for a successful provider refresh.',code:'STALE_SNAPSHOT',stale:true,harvestedAt:timestamp,season,attribution},503);
   }
   if(payload.isError){
     recordProvider(correlationId,'moneypuck','moneypuck_rpc','service_or_provider_error',started,{payloadBytes:bytes});
     return json({error:'MoneyPuck cached comparison unavailable for the selected teams.',code:'COMPARISON_UNAVAILABLE'},502);
   }
   if(timestamp===null||Date.parse(timestamp)>now||season===null||value.stale!==false||
      value.origin!=='provider-harvest'||value.attribution!==attribution||value.situation!=='5on5')throw Error('Invalid snapshot metadata');
   const a=projectTeam(value.left,normalizeMoneyPuckTeam(left)),b=projectTeam(value.right,normalizeMoneyPuckTeam(right));
   recordProvider(correlationId,'moneypuck','moneypuck_rpc','ok',started,{payloadBytes:bytes,snapshotAt:timestamp});
   return json({source:'MoneyPuck cached season summary (5-on-5)',fetchedAt:timestamp,harvestedAt:timestamp,
     cacheExpiresAt:new Date(Date.parse(timestamp)+snapshotMaxAgeMs).toISOString(),cacheTtlSeconds:snapshotMaxAgeMs/1000,stale:false,season,
     situation:'5on5',left:a,right:b,origin:value.origin,
     note:'Cached season-to-date expected goals, not game-win probabilities. Does not include current injuries, starting goalies, or market quotes. Missing high-danger counts are unavailable.',
     attribution});
 }catch{
   recordProvider(correlationId,'moneypuck','moneypuck_rpc','service_error',started);
   return json({error:'MoneyPuck internal service unavailable or invalid response.',code:'INVALID_OR_UNAVAILABLE_RESPONSE'},502);
 }
}
