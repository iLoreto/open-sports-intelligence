import { arr,obj,str,espn,selected,clean,tool,day,numericId,season,createMcp,type Args } from './transport.ts';
import { readEspn, EspnResponseError, normalizedInjuryLeague } from './espn-service.ts';
type Game={id:string;date:string;teams:{id:string;name:string|null;score:number;venue:string|null}[]};
function score(v:unknown):number|null{
 if(obj(v))v=v.value??v.displayValue;
 if((typeof v!=='number'&&typeof v!=='string')||String(v).trim()==='')return null;
 const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;
}
export function completed(data:Record<string,unknown>,cutoff:number):Game[]{
 const out=new Map<string,Game>();
 for(const e of arr(data.events)){
  const c=arr(e.competitions)[0];if(!c)continue;
  const status=obj(e.status)?e.status:obj(c.status)?c.status:{};
  if(!obj(status.type)||status.type.completed!==true)continue;
  const date=str(e.date??c.date),id=str(e.id);
  if(!date||!id||!Number.isFinite(Date.parse(date))||Date.parse(date)>=cutoff)continue;
  const sides=arr(c.competitors).map(x=>({id:obj(x.team)?str(x.team.id):null,name:obj(x.team)?str(x.team.displayName??x.team.name):null,score:score(x.score),venue:x.homeAway==='home'||x.homeAway==='away'?x.homeAway:null}));
  if(sides.length!==2||sides.some(x=>!x.id||x.score===null)||sides[0].id===sides[1].id)continue;
  out.set(id,{id,date,teams:sides as Game['teams']});
 }
 return [...out.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
}
function form(games:Game[],id:string){
 const rows=games.flatMap(g=>{
  const a=g.teams.find(x=>x.id===id),b=g.teams.find(x=>x.id!==id);
  return a&&b?[{id:g.id,date:g.date,opponent:b.name,opponentId:b.id,venue:a.venue,scored:a.score,allowed:b.score,result:a.score>b.score?'W':a.score<b.score?'L':'T'}]:[];
 });
 const summarize=(x:typeof rows)=>({sample:x.length,wins:x.filter(r=>r.result==='W').length,losses:x.filter(r=>r.result==='L').length,ties:x.filter(r=>r.result==='T').length,averageScored:x.length?x.reduce((s,r)=>s+r.scored,0)/x.length:null,averageAllowed:x.length?x.reduce((s,r)=>s+r.allowed,0)/x.length:null});
 return {last5:summarize(rows.slice(0,5)),last10:summarize(rows),home:summarize(rows.filter(r=>r.venue==='home')),away:summarize(rows.filter(r=>r.venue==='away')),games:rows};
}
export function teamService(name:string,paths:Record<string,string>,soccer:boolean){
 const league={type:'string' as const,enum:Object.keys(paths)};
 const tools=[
  tool('get_scoreboard','ESPN fixtures, status and scores for a date. Coverage may be partial.',{league,date:day},['league','date']),
  tool('get_match_details',soccer?'ESPN match summary, available lineups, formations and match statistics. Lineup confirmation and xG are not guaranteed.':'ESPN game summary, box score, player statistics and available injury/lineup information.',{league,eventId:numericId},['league','eventId']),
  tool('get_standings','ESPN league standings.',{league},['league']),
  tool('get_team_profile','ESPN team record and available profile statistics.',{league,teamId:numericId},['league','teamId']),
  tool('get_roster','ESPN team roster, not a confirmed starting lineup.',{league,teamId:numericId},['league','teamId']),
  tool('get_league_statistics','ESPN league statistical leaders; available fields depend on provider.',{league},['league']),
  tool('get_recent_form','Last five/ten completed team games, home/away splits, points or goals scored and allowed. Two requested seasons; date is an exclusive UTC cutoff.',{league,teamId:numericId,season,date:day},['league','teamId','season','date']),
  tool('get_head_to_head','Up to ten completed meetings from both team schedules over two seasons, before exclusive UTC cutoff.',{league,leftId:numericId,rightId:numericId,season,date:day},['league','leftId','rightId','season','date']),
  ...(!soccer?[tool('get_injuries','ESPN league injuries. Not necessarily complete or confirmed for the matchup.',{league},['league'])]:[]),
  tool('get_health','Supported league identifiers; does not probe upstream.',{},[])
 ];
 async function execute(name:string,args:Args,fetcher:typeof fetch){
  if(name==='get_health')return {source:'ESPN public JSON',leagues:Object.keys(paths),upstreamChecked:false};
  const path=paths[String(args.league)],base='https://site.api.espn.com/apis/site/v2/sports/'+path;
  if(name==='get_recent_form'||name==='get_head_to_head'){
   const ids=name==='get_recent_form'?[String(args.teamId)]:[String(args.leftId),String(args.rightId)];
   if(ids.length===2&&ids[0]===ids[1])throw Error('Choose different teams');
   const d=String(args.date),cutoff=Math.min(Date.now(),Date.parse(d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6)+'T00:00:00Z'));
   const urls=ids.flatMap(id=>[Number(args.season),Number(args.season)-1].map(y=>base+'/teams/'+id+'/schedule?season='+y));
   const responses=await Promise.allSettled(urls.map(async url=>{
    const p=await espn(url,fetcher);if(!Array.isArray(p.data.events))throw Error('Missing schedule events');
    return {source:p.source,fetchedAt:p.fetchedAt,games:completed(p.data,cutoff)};
   }));
   const ok=responses.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
   if(!ok.length)throw Error('ESPN team schedules unavailable');
   const games=[...new Map(ok.flatMap(r=>r.games).map(g=>[g.id,g])).values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
   const meta={source:'ESPN',sources:ok.map(({source,fetchedAt})=>({source,fetchedAt})),failedSources:urls.filter((_,i)=>responses[i].status==='rejected'),coverage:'Partial by design: limited seasons and league schedules; missing games are not proof of no meetings.',cutoff:new Date(cutoff).toISOString(),scoreBasis:'ESPN completed-event score; not a verified regulation-only result.'};
   if(name==='get_recent_form'){
    const recent=games.filter(g=>g.teams.some(t=>t.id===ids[0])).slice(0,10);
    return {...meta,teamId:ids[0],...form(recent,ids[0])};
   }
   const meetings=games.filter(g=>ids.every(id=>g.teams.some(t=>t.id===id))).slice(0,10).map(g=>({...g,scores:ids.map(id=>g.teams.find(t=>t.id===id)!.score)}));
   return {...meta,teamIds:ids,sample:meetings.length,leftWins:meetings.filter(g=>g.scores[0]>g.scores[1]).length,rightWins:meetings.filter(g=>g.scores[1]>g.scores[0]).length,ties:meetings.filter(g=>g.scores[0]===g.scores[1]).length,meetings};
  }
  if(name==='get_injuries'&&normalizedInjuryLeague(args.league)){
   const r=await readEspn(name,args,fetcher);
   if(r.ok===false)throw new EspnResponseError(r.value.errorCode??'network',r.value.error,r.value.httpStatus);
   return r.value;
  }
  let url:string,keys:string[];
  switch(name){
   case 'get_scoreboard':url=base+'/scoreboard?dates='+args.date+'&limit=100';keys=['events','leagues','season'];break;
   case 'get_match_details':url=base+'/summary?event='+args.eventId;keys=['header','boxscore','rosters','leaders','injuries','gameInfo','standings','keyEvents','commentary','statistics'];break;
   case 'get_standings':url='https://site.api.espn.com/apis/v2/sports/'+path+'/standings';keys=['children','standings','name','season'];break;
   case 'get_team_profile':url=base+'/teams/'+args.teamId;keys=['team'];break;
   case 'get_roster':url=base+'/teams/'+args.teamId+'/roster';keys=['team','athletes','coach','season'];break;
   case 'get_league_statistics':url=base+'/statistics';keys=['stats','leaders','categories','statistics','season'];break;
   case 'get_injuries':url=base+'/injuries?limit=1000';keys=['injuries'];break;
   default:throw Error('Unsupported tool');
  }
  const p=await espn(url,fetcher),data=selected(p.data,keys);
  if(!Object.keys(data).length||(name==='get_scoreboard'&&!Array.isArray(data.events)))throw Error('Requested ESPN fields unavailable');
  return {source:p.source,fetchedAt:p.fetchedAt,coverage:'Provider-reported fields only. Missing data is not zero or confirmed absence.',data};
 }
 return {tools,execute,handle:createMcp(name,tools,execute)};
}
