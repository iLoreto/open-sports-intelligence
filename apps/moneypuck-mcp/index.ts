import { readManifest, metadata, attribution, type ReadBucket, type Kind, type Row } from '../moneypuck-core/data.ts';
type Env={DATASETS:ReadBucket;PUBLIC_ACCESS?:string};
const versions=['2025-11-25','2025-06-18','2025-03-26'];
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const team={type:'string',pattern:'^[A-Z]{2,4}$'};
const situation={type:'string',enum:['all','5on5','5on4','4on5','other']};
const limit={type:'integer',minimum:1,maximum:50};
function tool(name:string,description:string,properties:Record<string,unknown>,required:string[]){
 return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}};
}
const lineId={type:'string',pattern:'^[0-9]{1,32}$'};
const minMinutes={type:'number',minimum:0,maximum:10000};
const tools=[
 tool('get_dataset_status','Last successful MoneyPuck snapshot, season and freshness.',{},[]),
 tool('get_team_stats','Season-to-date NHL team metrics from cached MoneyPuck data.',{team,situation},['team']),
 tool('get_expected_goals','Five-on-five team xG share, xGF and xGA per 60.',{team},['team']),
 tool('get_skater_stats','Cached skater metrics for one NHL team and situation; optional maximum number of rows (default 30).',{team,situation,limit},['team']),
 tool('get_goalie_stats','Cached goalie metrics for one NHL team and situation, including goals saved above expected.',{team,situation,limit},['team']),
 tool('get_special_teams','Cached team 5-on-4 and 4-on-5 metrics; not official PP/PK percentages.',{team},['team']),
 tool('get_forward_lines','Historical five-on-five forward combinations, ranked by shared ice time; not confirmed lineups.',{team,limit,minMinutes},['team']),
 tool('get_defensive_pairings','Historical five-on-five defensive pairings ranked by shared ice time; not confirmed lineups.',{team,limit,minMinutes},['team']),
 tool('compare_lines','Compare two historical combinations by team and exact provider line ID; not confirmed lineups.',{left:team,right:team,leftLineId:lineId,rightLineId:lineId},['left','right','leftLineId','rightLineId']),
 tool('compare_teams','Compare two NHL teams at five-on-five using the same snapshot.',{left:team,right:team},['left','right'])
];
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const reply=(id:unknown,result:unknown)=>Response.json({jsonrpc:'2.0',id,result},{headers});
const error=(id:unknown,code:number,message:string,status=200)=>Response.json({jsonrpc:'2.0',id:id??null,error:{code,message}},{status,headers});
const result=(data:unknown,isError=false)=>({content:[{type:'text',text:JSON.stringify(data)}],isError});
async function readBody(req:Request):Promise<string>{
 if(!req.body)throw Error('Missing body');
 const reader=req.body.getReader(),decoder=new TextDecoder();let size=0,text='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384){await reader.cancel();throw Error('Request too large');}text+=decoder.decode(value,{stream:true});}return text+decoder.decode();}finally{reader.releaseLock();}
}
const aliases:Record<string,string>={LA:'LAK',SJ:'SJS',TB:'TBL',UT:'UTA',UTAH:'UTA',LV:'VGK',NJ:'NJD'};
const normalize=(t:string)=>Object.hasOwn(aliases,t)?aliases[t]:t;
export async function query(bucket:ReadBucket,name:string,args:Record<string,unknown>,now=Date.now()){
 const definition=tools.find(t=>t.name===name);
 if(!definition)throw Error('Unknown tool');
 if(Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))throw Error('Invalid arguments');
 for(const k of ['team','left','right'])if(Object.hasOwn(args,k)&&(typeof args[k]!=='string'||!/^[A-Z]{2,4}$/.test(args[k] as string)))throw Error('Invalid team');
 if(args.situation!==undefined&&!situation.enum.includes(args.situation as string))throw Error('Invalid situation');
 if(args.limit!==undefined&&(!Number.isInteger(args.limit)||Number(args.limit)<1||Number(args.limit)>50))throw Error('Invalid limit');
 if(name==='compare_teams'&&normalize(String(args.left))===normalize(String(args.right)))throw Error('Choose different teams');
 for(const k of ['leftLineId','rightLineId'])if(Object.hasOwn(args,k)&&(typeof args[k]!=='string'||!/^[0-9]{1,32}$/.test(args[k] as string)))throw Error('Invalid line ID');
 if(args.minMinutes!==undefined&&(typeof args.minMinutes!=='number'||!Number.isFinite(args.minMinutes)||args.minMinutes<0||args.minMinutes>10000))throw Error('Invalid minimum minutes');
 const m=await readManifest(bucket),meta=metadata(m,now);
 if(name==='get_dataset_status')return meta;
 const kind:Kind=['get_forward_lines','get_defensive_pairings','compare_lines'].includes(name)?'lines':name==='get_skater_stats'?'skaters':name==='get_goalie_stats'?'goalies':'teams';
 const file=await bucket.get(m.prefix+'/'+kind+'.json');
 if(!file)throw Error('Snapshot data unavailable');
 const rows=JSON.parse(await file.text()) as Row[];
 if(!Array.isArray(rows)||rows.length!==m.datasets[kind].rows)throw Error('Snapshot integrity check failed');
 const find=(t:unknown,s:string)=>rows.filter(r=>r.team===normalize(String(t))&&r.situation===s);
 const required=(t:unknown,s:string)=>{const found=find(t,s);if(!found.length)throw Error('No rows for team and situation');return found;};
 if(kind==='lines'){
  const historical={...meta,situation:'5on5',historical:true,lineupConfirmed:false};
  const format=(r:Row)=>({...r,sharedMinutes:Number(r.icetime)/60});
  if(name==='compare_lines'){
   const pick=(t:unknown,id:unknown)=>{const found=find(t,'5on5').filter(r=>r.lineId===id);if(found.length!==1)throw Error('Line not uniquely found');return format(found[0]);};
   return {...historical,left:pick(args.left,args.leftLineId),right:pick(args.right,args.rightLineId)};
  }
  const matched=find(args.team,'5on5').filter(r=>r.position===(name==='get_forward_lines'?'line':'pairing')&&Number(r.icetime)>=Number(args.minMinutes??0)*60).sort((a,b)=>Number(b.icetime)-Number(a.icetime));
  const cap=Number(args.limit??30);
  return {...historical,totalRows:matched.length,truncated:matched.length>cap,rows:matched.slice(0,cap).map(format)};
 }
 if(name==='compare_teams')return {...meta,situation:'5on5',left:required(args.left,'5on5'),right:required(args.right,'5on5')};
 if(name==='get_special_teams')return {...meta,powerPlay:required(args.team,'5on4'),penaltyKill:required(args.team,'4on5')};
 const s=name==='get_expected_goals'?'5on5':String(args.situation??(kind==='teams'?'5on5':'all'));
 const matched=required(args.team,s),cap=Number(args.limit??30);
 const sorted=kind==='skaters'?matched.slice().sort((a,b)=>Number(b.I_F_xGoals??0)-Number(a.I_F_xGoals??0)):matched;
 return {...meta,situation:s,totalRows:matched.length,truncated:matched.length>cap,rows:sorted.slice(0,cap)};
}
export async function handleMcp(req:Request,env:Env):Promise<Response>{
 const url=new URL(req.url);
 if(url.pathname!=='/mcp')return new Response('Not found',{status:404});
 if(env.PUBLIC_ACCESS!=='enabled')return new Response('Service disabled pending approval',{status:503});
 const origin=req.headers.get('Origin');
 if(origin!==null&&origin!==url.origin)return error(null,-32600,'Forbidden origin',403);
 if(req.method!=='POST')return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))return error(null,-32600,'Expected application/json',415);
 const version=req.headers.get('MCP-Protocol-Version');
 if(version&&!versions.includes(version))return error(null,-32600,'Unsupported version',400);
 let msg:unknown;try{msg=JSON.parse(await readBody(req));}catch{return error(null,-32700,'Invalid or oversized JSON',400);}
 if(!object(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||(Object.hasOwn(msg,'id')&&typeof msg.id!=='string'&&typeof msg.id!=='number'))return error(null,-32600,'Invalid request',400);
 if(!Object.hasOwn(msg,'id'))return new Response(null,{status:202,headers});
 const params=msg.params??{};if(!object(params))return error(msg.id,-32602,'Invalid parameters');
 if(msg.method==='initialize'){
  if(typeof params.protocolVersion!=='string')return error(msg.id,-32602,'Missing protocol version');
  return reply(msg.id,{protocolVersion:versions.includes(params.protocolVersion)?params.protocolVersion:versions[0],capabilities:{tools:{}},serverInfo:{name:'moneypuck-mcp',version:'0.1.0'},instructions:'Use cached NHL statistics only. Credit MoneyPuck.com and report harvest date and stale status. Never infer live stats or confirmed lineups from historical lines; cross-check current lineup reports.'});
 }
 if(msg.method==='ping')return reply(msg.id,{});
 if(msg.method==='tools/list')return reply(msg.id,{tools});
 if(msg.method==='tools/call'){
  if(typeof params.name!=='string'||!tools.some(t=>t.name===params.name)||(params.arguments!==undefined&&!object(params.arguments)))return error(msg.id,-32602,'Invalid tool or arguments');
  try{return reply(msg.id,result(await query(env.DATASETS,params.name,(params.arguments??{}) as Record<string,unknown>)));}
  catch(e){return reply(msg.id,result({attribution,error:e instanceof Error?e.message:'Dataset unavailable'},true));}
 }
 return error(msg.id,-32601,'Method not found');
}
export default {fetch:handleMcp};
};
const minMinutes={type:'number',minimum:0,maximum:10000};
const tools=[
 tool('get_dataset_status','Last successful MoneyPuck snapshot, season and freshness.',{},[]),
 tool('get_team_stats','Season-to-date NHL team metrics from cached MoneyPuck data.',{team,situation},['team']),
 tool('get_expected_goals','Five-on-five team xG share, xGF and xGA per 60.',{team},['team']),
 tool('get_skater_stats','Cached skater metrics for one NHL team and situation; optional maximum number of rows (default 30).',{team,situation,limit},['team']),
 tool('get_goalie_stats','Cached goalie metrics for one NHL team and situation, including goals saved above expected.',{team,situation,limit},['team']),
 tool('get_special_teams','Cached team 5-on-4 and 4-on-5 metrics; not official PP/PK percentages.',{team},['team']),
 tool('compare_teams','Compare two NHL teams at five-on-five using the same snapshot.',{left:team,right:team},['left','right'])
];
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const reply=(id:unknown,result:unknown)=>Response.json({jsonrpc:'2.0',id,result},{headers});
const error=(id:unknown,code:number,message:string,status=200)=>Response.json({jsonrpc:'2.0',id:id??null,error:{code,message}},{status,headers});
const result=(data:unknown,isError=false)=>({content:[{type:'text',text:JSON.stringify(data)}],isError});
async function readBody(req:Request):Promise<string>{
 if(!req.body)throw Error('Missing body');
 const reader=req.body.getReader(),decoder=new TextDecoder();let size=0,text='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384){await reader.cancel();throw Error('Request too large');}text+=decoder.decode(value,{stream:true});}return text+decoder.decode();}finally{reader.releaseLock();}
}
const aliases:Record<string,string>={LA:'LAK',SJ:'SJS',TB:'TBL',UT:'UTA',UTAH:'UTA',LV:'VGK',NJ:'NJD'};
const normalize=(t:string)=>Object.hasOwn(aliases,t)?aliases[t]:t;
export async function query(bucket:ReadBucket,name:string,args:Record<string,unknown>,now=Date.now()){
 const definition=tools.find(t=>t.name===name);
 if(!definition)throw Error('Unknown tool');
 if(Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))throw Error('Invalid arguments');
 for(const k of ['team','left','right'])if(Object.hasOwn(args,k)&&(typeof args[k]!=='string'||!/^[A-Z]{2,4}$/.test(args[k] as string)))throw Error('Invalid team');
 if(args.situation!==undefined&&!situation.enum.includes(args.situation as string))throw Error('Invalid situation');
 if(args.limit!==undefined&&(!Number.isInteger(args.limit)||Number(args.limit)<1||Number(args.limit)>50))throw Error('Invalid limit');
 if(name==='compare_teams'&&normalize(String(args.left))===normalize(String(args.right)))throw Error('Choose different teams');
 const m=await readManifest(bucket),meta=metadata(m,now);
 if(name==='get_dataset_status')return meta;
 const kind:Kind=name==='get_skater_stats'?'skaters':name==='get_goalie_stats'?'goalies':'teams';
 const file=await bucket.get(m.prefix+'/'+kind+'.json');
 if(!file)throw Error('Snapshot data unavailable');
 const rows=JSON.parse(await file.text()) as Row[];
 if(!Array.isArray(rows)||rows.length!==m.datasets[kind].rows)throw Error('Snapshot integrity check failed');
 const find=(t:unknown,s:string)=>rows.filter(r=>r.team===normalize(String(t))&&r.situation===s);
 const required=(t:unknown,s:string)=>{const found=find(t,s);if(!found.length)throw Error('No rows for team and situation');return found;};
 if(name==='compare_teams')return {...meta,situation:'5on5',left:required(args.left,'5on5'),right:required(args.right,'5on5')};
 if(name==='get_special_teams')return {...meta,powerPlay:required(args.team,'5on4'),penaltyKill:required(args.team,'4on5')};
 const s=name==='get_expected_goals'?'5on5':String(args.situation??(kind==='teams'?'5on5':'all'));
 const matched=required(args.team,s),cap=Number(args.limit??30);
 const sorted=kind==='skaters'?matched.slice().sort((a,b)=>Number(b.I_F_xGoals??0)-Number(a.I_F_xGoals??0)):matched;
 return {...meta,situation:s,totalRows:matched.length,truncated:matched.length>cap,rows:sorted.slice(0,cap)};
}
export async function handleMcp(req:Request,env:Env):Promise<Response>{
 const url=new URL(req.url);
 if(url.pathname!=='/mcp')return new Response('Not found',{status:404});
 if(env.PUBLIC_ACCESS!=='enabled')return new Response('Service disabled pending approval',{status:503});
 const origin=req.headers.get('Origin');
 if(origin!==null&&origin!==url.origin)return error(null,-32600,'Forbidden origin',403);
 if(req.method!=='POST')return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))return error(null,-32600,'Expected application/json',415);
 const version=req.headers.get('MCP-Protocol-Version');
 if(version&&!versions.includes(version))return error(null,-32600,'Unsupported version',400);
 let msg:unknown;try{msg=JSON.parse(await readBody(req));}catch{return error(null,-32700,'Invalid or oversized JSON',400);}
 if(!object(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||(Object.hasOwn(msg,'id')&&typeof msg.id!=='string'&&typeof msg.id!=='number'))return error(null,-32600,'Invalid request',400);
 if(!Object.hasOwn(msg,'id'))return new Response(null,{status:202,headers});
 const params=msg.params??{};if(!object(params))return error(msg.id,-32602,'Invalid parameters');
 if(msg.method==='initialize'){
  if(typeof params.protocolVersion!=='string')return error(msg.id,-32602,'Missing protocol version');
  return reply(msg.id,{protocolVersion:versions.includes(params.protocolVersion)?params.protocolVersion:versions[0],capabilities:{tools:{}},serverInfo:{name:'moneypuck-mcp',version:'0.1.0'},instructions:'Use cached NHL statistics only. Credit MoneyPuck.com and report harvest date and stale status. Never infer live stats.'});
 }
 if(msg.method==='ping')return reply(msg.id,{});
 if(msg.method==='tools/list')return reply(msg.id,{tools});
 if(msg.method==='tools/call'){
  if(typeof params.name!=='string'||!tools.some(t=>t.name===params.name)||(params.arguments!==undefined&&!object(params.arguments)))return error(msg.id,-32602,'Invalid tool or arguments');
  try{return reply(msg.id,result(await query(env.DATASETS,params.name,(params.arguments??{}) as Record<string,unknown>)));}
  catch(e){return reply(msg.id,result({attribution,error:e instanceof Error?e.message:'Dataset unavailable'},true));}
 }
 return error(msg.id,-32601,'Method not found');
}
export default {fetch:handleMcp};
