import { arr,obj,str,espn,selected,clean,tool,day,numericId,validDate,createMcp,type Args } from '../sports-mcp-core/transport.ts';
const tour={type:'string' as const,enum:['atp','wta']};
const tools=[
 tool('get_scoreboard','ATP/WTA ESPN tournament and singles match scores by date. Challenger and ITF coverage not guaranteed.',{tour,date:day},['tour','date']),
 tool('get_rankings','ESPN tour rankings, depth varies.',{tour},['tour']),
 tool('get_match_details','Find singles match by ESPN competition ID on the selected scoreboard date.',{tour,date:day,matchId:numericId},['tour','date','matchId']),
 tool('get_player_stats','Candidate ESPN athlete statistics endpoint; missing fields are reported, not inferred.',{tour,playerId:numericId},['tour','playerId']),
 tool('get_recent_form','Completed singles matches in a bounded date window (maximum 31 days); up to ten, not full career history.',{tour,playerId:numericId,from:day,date:day},['tour','playerId','from','date']),
 tool('get_head_to_head','Completed singles meetings between two ESPN athlete IDs in a bounded date window (maximum 31 days). Not a career H2H.',{tour,leftId:numericId,rightId:numericId,from:day,date:day},['tour','leftId','rightId','from','date']),
 tool('get_health','Provider coverage notes; no upstream probe.',{},[])
];
type Player={id:string;name:string|null;winner:boolean|null;sets:unknown};
type Match={id:string;tournament:string|null;surface:string|null;draw:string;date:string|null;round:string|null;status:unknown;completed:boolean;players:Player[];statistics:unknown};
function label(v:unknown):string|null{return obj(v)?str(v.displayName??v.name??v.description):str(v);}
export function singles(data:Record<string,unknown>):Match[]{
 if(!Array.isArray(data.events))throw Error('ESPN scoreboard events missing');
 const matches=new Map<string,Match>();
 for(const event of arr(data.events)){
  for(const grouping of arr(event.groupings)){
   const draw=label(grouping.grouping??grouping.type)??'';
   if(!/\bsingles\b/i.test(draw)||/doubles/i.test(draw))continue;
   for(const c of arr(grouping.competitions)){
    const id=str(c.id);if(!id)continue;
    const players=arr(c.competitors).map(p=>{
     const a=obj(p.athlete)?p.athlete:{};return {id:str(a.id??p.id),name:str(a.displayName??a.fullName??p.displayName),winner:typeof p.winner==='boolean'?p.winner:null,sets:clean(p.linescores??null)};
    });
    if(players.length!==2||players.some(p=>!p.id)||players[0].id===players[1].id)continue;
    const status=obj(c.status)?c.status:null,type=status&&obj(status.type)?status.type:null;
    const date=str(c.date??c.startDate);
    matches.set(id,{id,tournament:label(event),surface:label(c.surface??event.surface),draw,date:date&&Number.isFinite(Date.parse(date))?date:null,round:label(c.round),status:clean(status),completed:type?.completed===true,players:players as Player[],statistics:clean(c.statistics??null)});
   }
  }
 }
 return [...matches.values()];
}
const iso=(d:string)=>d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6)+'T00:00:00Z';
function range(from:unknown,to:unknown){
 if(!validDate(from)||!validDate(to))throw Error('Invalid date range');
 const start=Date.parse(iso(from)),end=Date.parse(iso(to));
 if(end<start||end-start>30*86400000)throw Error('Date window must be 1–31 days');
 return {start,end:end+86400000,query:from+'-'+to};
}
async function execute(name:string,args:Args,fetcher:typeof fetch){
 if(name==='get_health')return {source:'ESPN public JSON',tours:['atp','wta'],upstreamChecked:false,missing:['verified Challenger/ITF coverage','career H2H','verified surface history and complete serve/return metrics']};
 const base='https://site.api.espn.com/apis/site/v2/sports/tennis/'+args.tour;
 const coverage='ESPN-reported ATP/WTA coverage only. Missing matches, rankings or statistics are not evidence of absence. Challenger and ITF are unverified.';
 if(name==='get_rankings'||name==='get_player_stats'){
  const url=name==='get_rankings'?base+'/rankings':'https://site.web.api.espn.com/apis/common/v3/sports/tennis/'+args.tour+'/athletes/'+args.playerId+'/stats';
  const p=await espn(url,fetcher),data=selected(p.data,name==='get_rankings'?['rankings','ranks','athletes','season']:['athlete','categories','splits','statistics','stats','season']);
  if(!Object.keys(data).length)throw Error('Requested ESPN fields unavailable');
  return {source:p.source,fetchedAt:p.fetchedAt,coverage,data};
 }
 const history=name==='get_recent_form'||name==='get_head_to_head';
 const window=history?range(args.from,args.date):null;
 if(name==='get_head_to_head'&&args.leftId===args.rightId)throw Error('Choose different players');
 const p=await espn(base+'/scoreboard?dates='+(window?.query??args.date)+'&limit=100',fetcher);
 const matches=singles(p.data);
 const meta={source:p.source,fetchedAt:p.fetchedAt,coverage};
 if(name==='get_scoreboard')return {...meta,tournamentCount:arr(p.data.events).length,matchCount:matches.length,matches};
 if(name==='get_match_details'){
  const match=matches.find(m=>m.id===args.matchId);if(!match)throw Error('Match not found in ESPN singles scoreboard for this date');
  return {...meta,match};
 }
 const completed=matches.filter(m=>m.completed&&m.date&&Date.parse(m.date)>=window!.start&&Date.parse(m.date)<Math.min(window!.end,Date.now())&&m.players.filter(p=>p.winner===true).length===1&&m.players.filter(p=>p.winner===false).length===1).sort((a,b)=>Date.parse(b.date!)-Date.parse(a.date!));
 if(name==='get_recent_form'){
  const recent=completed.filter(m=>m.players.some(p=>p.id===args.playerId)).slice(0,10);
  const wins=recent.filter(m=>m.players.some(p=>p.id===args.playerId&&p.winner===true)).length;
  return {...meta,window:{from:args.from,to:args.date},sample:recent.length,wins,losses:recent.length-wins,matches:recent};
 }
 if(name==='get_head_to_head'){
  const meetings=completed.filter(m=>[args.leftId,args.rightId].every(id=>m.players.some(p=>p.id===id))).slice(0,10);
  const wins=(id:unknown)=>meetings.filter(m=>m.players.some(p=>p.id===id&&p.winner===true)).length;
  return {...meta,window:{from:args.from,to:args.date},sample:meetings.length,leftWins:wins(args.leftId),rightWins:wins(args.rightId),meetings};
 }
 throw Error('Unsupported tool');
}
export const service={tools,execute,handle:createMcp('tennis-mcp',tools,execute)};
export default {fetch(request:Request,env:{PUBLIC_ACCESS?:string}){if(env.PUBLIC_ACCESS!=='enabled')return new Response('Service disabled pending review',{status:503});return service.handle(request);}};
