// Shared stateless Streamable HTTP transport for read-only sports services.
// Independent from the web app, market scanner and premium entitlements.
type Property={type:'string'|'integer';description?:string;enum?:string[];pattern?:string;minimum?:number;maximum?:number};
export type Tool={name:string;description:string;inputSchema:{type:'object';properties:Record<string,Property>;required:string[];additionalProperties:false};annotations:{readOnlyHint:true;destructiveHint:false;idempotentHint:true;openWorldHint:true}};
export type Args=Record<string,unknown>;
export const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export const arr=(v:unknown):Record<string,unknown>[]=>Array.isArray(v)?v.filter(obj):[];
export const str=(v:unknown):string|null=>typeof v==='string'?v:typeof v==='number'&&Number.isFinite(v)?String(v):null;
export const numericId:Property={type:'string',pattern:'^[0-9]{1,12}$'};
export const day:Property={type:'string',pattern:'^[0-9]{8}$',description:'YYYYMMDD calendar date'};
export const season:Property={type:'integer',minimum:1900,maximum:2100};
export function tool(name:string,description:string,properties:Record<string,Property>,required:string[]):Tool{
 return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true}};
}
export function validDate(v:unknown):v is string{
 if(typeof v!=='string'||!/^\d{8}$/.test(v))return false;
 const iso=v.slice(0,4)+'-'+v.slice(4,6)+'-'+v.slice(6);
 const d=new Date(iso+'T00:00:00Z');
 return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===iso;
}
export function validate(t:Tool,args:Args){
 const schema=t.inputSchema;
 if(Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k))||schema.required.some(k=>!Object.hasOwn(args,k)))throw Error('Invalid arguments');
 for(const [key,value] of Object.entries(args)){
  const p=schema.properties[key];
  if(p.type==='string'&&(typeof value!=='string'||(p.enum&&!p.enum.includes(value))||(p.pattern&&!new RegExp(p.pattern).test(value))))throw Error('Invalid '+key);
  if(p.type==='integer'&&(!Number.isInteger(value)||Number(value)<(p.minimum??-Infinity)||Number(value)>(p.maximum??Infinity)))throw Error('Invalid '+key);
  if(key==='date'&&!validDate(value))throw Error('Invalid date');
 }
}
// Remove provider betting fields rather than forwarding them into the research layer.
const excluded=new Set(['odds','betting','bettingodds','moneyline','spread','pointspread','overunder','pickcenter','predictor','winprobability','winprobabilities','probability','probabilities','sportsbook','sportsbooks','againstthespread','picks','bettinglines']);
export function clean(v:unknown):unknown{
 if(Array.isArray(v))return v.map(clean);
 if(obj(v))return Object.fromEntries(Object.entries(v).filter(([k])=>!excluded.has(k.toLowerCase().replace(/[^a-z]/g,''))).map(([k,x])=>[k,clean(x)]));
 return v;
}
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
async function bounded(stream:ReadableStream<Uint8Array>|null,max:number){
 if(!stream)throw Error('Missing response body');
 const reader=stream.getReader(),decoder=new TextDecoder();let size=0,text='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error('Payload exceeds limit');}text+=decoder.decode(value,{stream:true});}return text+decoder.decode();}
 finally{reader.releaseLock();}
}
export async function espn(url:string,fetcher:typeof fetch){
 const u=new URL(url);
 if(u.protocol!=='https:'||!['site.api.espn.com','site.web.api.espn.com','sports.core.api.espn.com'].includes(u.hostname)||u.port||u.username||u.password)throw Error('Provider not allowed');
 const response=await fetcher(url,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw Error('ESPN HTTP '+response.status);
 const data:unknown=JSON.parse(await bounded(response.body,1024*1024));
 if(!obj(data)||data.error||data.errors)throw Error('Unexpected ESPN payload');
 return {source:url,fetchedAt:new Date().toISOString(),data};
}
export function selected(data:Record<string,unknown>,keys:string[]){
 return Object.fromEntries(keys.filter(k=>Object.hasOwn(data,k)).map(k=>[k,clean(data[k])]));
}
export function createMcp(name:string,tools:Tool[],execute:(name:string,args:Args,fetcher:typeof fetch)=>Promise<unknown>){
 const versions=['2025-11-25','2025-06-18','2025-03-26'];
 const reply=(id:unknown,result:unknown)=>Response.json({jsonrpc:'2.0',id,result},{headers});
 const error=(id:unknown,code:number,message:string,status=200)=>Response.json({jsonrpc:'2.0',id:id??null,error:{code,message}},{status,headers});
 const result=(value:unknown,isError=false)=>({content:[{type:'text',text:JSON.stringify(value)}],isError});
 return async function handle(request:Request,fetcher:typeof fetch=fetch):Promise<Response>{
  const url=new URL(request.url);
  if(url.pathname!=='/mcp')return new Response('Not found',{status:404});
  const origin=request.headers.get('Origin');if(origin!==null&&origin!==url.origin)return error(null,-32600,'Forbidden origin',403);
  if(request.method!=='POST')return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))return error(null,-32600,'Expected application/json',415);
  const version=request.headers.get('MCP-Protocol-Version');if(version&&!versions.includes(version))return error(null,-32600,'Unsupported protocol version',400);
  let msg:unknown;try{msg=JSON.parse(await bounded(request.body,16384));}catch{return error(null,-32700,'Invalid or oversized JSON',400);}
  if(!obj(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||(Object.hasOwn(msg,'id')&&typeof msg.id!=='string'&&typeof msg.id!=='number'))return error(null,-32600,'Invalid request',400);
  if(!Object.hasOwn(msg,'id'))return new Response(null,{status:202,headers});
  const p=msg.params===undefined?{}:msg.params;if(!obj(p))return error(msg.id,-32602,'Invalid parameters');
  if(msg.method==='initialize'){
   if(typeof p.protocolVersion!=='string')return error(msg.id,-32602,'Missing protocol version');
   return reply(msg.id,{protocolVersion:versions.includes(p.protocolVersion)?p.protocolVersion:versions[0],capabilities:{tools:{}},serverInfo:{name,version:'0.1.0'},instructions:'Sports statistics only. Report source, retrieval time and sample coverage. No market prices or provider predictions; never invent data.'});
  }
  if(msg.method==='ping')return reply(msg.id,{});
  if(msg.method==='tools/list')return reply(msg.id,{tools});
  if(msg.method==='tools/call'){
   const t=tools.find(x=>x.name===p.name);
   if(!t||(p.arguments!==undefined&&!obj(p.arguments)))return error(msg.id,-32602,'Invalid tool or arguments');
   try{const args=(p.arguments??{}) as Args;validate(t,args);return reply(msg.id,result(await execute(t.name,args,fetcher)));}
   catch(e){return reply(msg.id,result({error:e instanceof Error?e.message:'Provider unavailable'},true));}
  }
  return error(msg.id,-32601,'Method not found');
 };
}
