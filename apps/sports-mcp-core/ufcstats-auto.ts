import { readUfcStatsSnapshot, ufcStatsSchemaStatus, validateUfcStatsSnapshot, type UFCStatsStorage } from './ufcstats-service.ts';

export type BrowserBinding = {quickAction(action:'scrape',options:Record<string,unknown>):Promise<Response>};
export type UFCStatsAutoEnv = UFCStatsStorage & {UFCSTATS_BROWSER?:BrowserBinding};
const ROOT='https://ufcstats.com';
const FIRST='tr.b-statistics__table-row td:nth-child(1) a';
const LAST='tr.b-statistics__table-row td:nth-child(2) a';
const NAME='.b-content__title-highlight';
const RECORD='.b-content__title-record';
const FIELDS='li.b-list__box-list-item';
const MAX=2*1024*1024;
const TTL=6*60*60;
const clean=(x:string)=>x.normalize('NFKC').replace(/\s+/g,' ').trim();
const same=(a:string,b:string)=>clean(a).toLowerCase()===clean(b).toLowerCase();
const validName=(v:unknown):v is string=>typeof v==='string'&&v.length<=100&&/^[\p{L}\p{M}][\p{L}\p{M}\s.'’-]+$/u.test(v)&&clean(v).includes(' ');
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{16}$/.test(v);
type Element={text:string;attributes:{name:string;value:string}[]};
type Group={selector:string;results:Element[]};
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
function fail(error:string){return {ok:false as const,value:{error,provider:'UFCStats',live:false}};}
async function scrape(browser:BrowserBinding,url:string,selectors:string[]){
 const response=await browser.quickAction('scrape',{url,elements:selectors.map(selector=>({selector})),gotoOptions:{waitUntil:'domcontentloaded',timeout:12000},waitForSelector:{selector:selectors[0],timeout:10000},actionTimeout:15000});
 if(!response.ok)throw Error('UFCStats browser request failed: HTTP '+response.status);
 const reader=response.body?.getReader();
 if(!reader)throw Error('UFCStats browser response missing');
 const decoder=new TextDecoder();let bytes=0,body='';
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>MAX){await reader.cancel();throw Error('UFCStats response exceeded limit');}body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}
 finally{reader.releaseLock();}
 const envelope=JSON.parse(body);
 if(envelope?.success!==true||!Array.isArray(envelope.result))throw Error('UFCStats browser returned no usable results');
 const groups:Group[]=envelope.result;
 if(groups.length!==selectors.length||selectors.some(selector=>groups.filter(g=>g?.selector===selector).length!==1))throw Error('Unexpected UFCStats selector response');
 for(const g of groups){if(!Array.isArray(g.results)||g.results.length>3000||g.results.some(e=>typeof e?.text!=='string'||e.text.length>1000||!Array.isArray(e.attributes)))throw Error('Invalid UFCStats browser result');}
 return groups;
}
function elements(groups:Group[],selector:string){return groups.find(g=>g.selector===selector)!.results;}
function linkId(e:Element):string|null{
 const href=e.attributes.find(a=>a.name==='href')?.value;
 if(typeof href!=='string')return null;
 try{const u=new URL(href,ROOT);if(!['http:','https:'].includes(u.protocol)||!['ufcstats.com','www.ufcstats.com'].includes(u.hostname)||u.port||u.username||u.password||u.search||u.hash)return null;
 return /^\/fighter-details\/([0-9a-f]{16})\/?$/.exec(u.pathname)?.[1]??null;}catch{return null;}
}
function resolve(groups:Group[],fullName:string):string{
 const first=elements(groups,FIRST),last=elements(groups,LAST),matches=new Set<string>();
 if(!first.length||first.length!==last.length)throw Error('UFCStats directory unavailable or incomplete');
 for(let i=0;i<first.length;i++){const id=linkId(first[i]);if(!id||linkId(last[i])!==id)throw Error('UFCStats directory identity mismatch');
 if(same(first[i].text+' '+last[i].text,fullName))matches.add(id);}
 if(matches.size!==1)throw Error(matches.size?'Ambiguous UFCStats fighter name':'No exact UFCStats fighter name match');
 return [...matches][0];
}
const labels:Record<string,[string,string]>={'SLpM':['significantStrikesLandedPerMinute','per_minute'],'SApM':['significantStrikesAbsorbedPerMinute','per_minute'],'Str. Acc.':['significantStrikeAccuracy','percent'],'Str. Def.':['significantStrikeDefense','percent'],'TD Avg.':['takedownsPer15Minutes','per_15_minutes'],'TD Acc.':['takedownAccuracy','percent'],'TD Def.':['takedownDefense','percent'],'Sub. Avg.':['submissionAttemptsPer15Minutes','per_15_minutes']};
function profile(groups:Group[],expected:string){
 const title=elements(groups,NAME),record=elements(groups,RECORD),fields=elements(groups,FIELDS);
 if(title.length!==1||!same(title[0].text,expected)||record.length!==1||!/^Record:\s*\d+-\d+-\d+/.test(clean(record[0].text)))throw Error('UFCStats fighter profile identity or record mismatch');
 const profileFields:Record<string,string>={};
 for(const element of fields){const match=/^([^:]+):\s*(.*)$/.exec(clean(element.text));if(!match)continue;
 let key=match[1].trim();if(key==='Str. Def')key='Str. Def.';
 if(!Object.hasOwn(labels,key)&&!['Height','Weight','Reach','STANCE','DOB'].includes(key))continue;
 if(Object.hasOwn(profileFields,key)&&profileFields[key]!==match[2])throw Error('Conflicting UFCStats field');
 profileFields[key]=match[2];}
 const normalizedMetrics:Record<string,unknown>={};let count=0;
 for(const [label,[key,unit]] of Object.entries(labels)){
 if(!Object.hasOwn(profileFields,label))throw Error('Missing UFCStats career field: '+label);
 const display=profileFields[label],missing=/^(?:--+|-|n\/a)?$/i.test(display);
 const pattern=unit==='percent'?/^\d+(?:\.\d+)?\s*%$/:/^\d+(?:\.\d+)?$/;
 const value=missing?null:pattern.test(display)?Number.parseFloat(display):NaN;
 if(value!==null&&(!Number.isFinite(value)||value<0||value>(unit==='percent'?100:999999)))throw Error('Invalid UFCStats metric: '+label);
 if(value!==null)count++;
 normalizedMetrics[key]={display,unit,value,missingReason:missing?'not_reported':null};}
 if(!count)throw Error('No UFCStats career statistics');
 return {fullName:clean(title[0].text),recordDisplay:clean(record[0].text),profileFields,normalizedMetrics};
}
/** A single exact-name query; at most two ordinary browser requests, no fallback. */
export async function getUfcStatsFighter(args:Record<string,unknown>,env:UFCStatsAutoEnv,wait=pause){
 if(Object.keys(args).length!==1||!validName(args.fullName))return fail('Provide one complete fighter name');
 if(env.UFCSTATS_SNAPSHOT_ACCESS!=='enabled'||!env.DB)return fail('UFCStats storage access disabled');
 const fullName=clean(args.fullName),db=env.DB;
 try{
 if(await ufcStatsSchemaStatus(env)!=='ready')return fail('UFCStats storage schema unavailable');
 const found=await db.prepare("SELECT count(DISTINCT provider_id) AS n, min(provider_id) AS id FROM ufcstats_snapshots WHERE kind='fighter' AND json_valid(payload) AND lower(json_extract(payload,'$.fullName'))=lower(?)").bind(fullName).first<{n:number;id:string|null}>();
 if(!found||found.n>1)return fail('Ambiguous or unavailable UFCStats name cache');
 let id=found.id;
 if(validId(id)){
 const cached=await readUfcStatsSnapshot({kind:'fighter',providerId:id,cutoff:new Date().toISOString()},env);
 if(cached.ok&&'data' in cached.value&&same(String(cached.value.data.fullName),fullName)&&cached.value.ageSeconds<TTL)return {...cached,value:{...cached.value,cache:'hit'}};
 }
 const browser=env.UFCSTATS_BROWSER;
 if(!browser)return fail('UFCStats browser binding unavailable');
 if(!validId(id)){
 const search=new URL(ROOT+'/statistics/fighters/search');
 search.searchParams.set('query',fullName.split(' ').at(-1)!);search.searchParams.set('page','all');
 const directory=await scrape(browser,search.toString(),[FIRST,LAST]);
 id=resolve(directory,fullName);
 // Respect the Free-plan Quick Action interval; never retry a denied request.
 await wait(11000);
 }
 const source=ROOT+'/fighter-details/'+id;
 const evidence=await scrape(browser,source,[NAME,RECORD,FIELDS]);
 const parsed=profile(evidence,fullName),capturedAt=new Date().toISOString();
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(evidence))))).map(n=>n.toString(16).padStart(2,'0')).join('');
 const payload={...parsed,type:'fighter',id,source,capturedAt,importedAt:new Date().toISOString(),sha256:hash,normalizationVersion:'ufcstats-browser-v1'};
 if(!validateUfcStatsSnapshot(payload,'fighter',id,capturedAt,hash))return fail('Invalid normalized UFCStats fighter');
 const encoded=JSON.stringify(payload);
 if(new TextEncoder().encode(encoded).byteLength>61440)return fail('UFCStats snapshot too large');
 await db.prepare('INSERT INTO ufcstats_snapshots (kind,provider_id,captured_at,snapshot_sha256,payload) VALUES (?,?,?,?,?)').bind('fighter',id,capturedAt,hash,encoded).run();
 if(Date.now()===Date.parse(capturedAt))await pause(2);
 const result=await readUfcStatsSnapshot({kind:'fighter',providerId:id,cutoff:new Date().toISOString()},env);
 if(!result.ok)return result;
 return {...result,value:{...result.value,cache:'miss'}};
 }catch(e){return fail(e instanceof Error&&/^(?:UFCStats|Invalid UFCStats|Missing UFCStats|No exact UFCStats|Ambiguous UFCStats|Conflicting UFCStats|No UFCStats|Unexpected UFCStats)/.test(e.message)?e.message:'UFCStats automatic retrieval or storage failed');}
}
