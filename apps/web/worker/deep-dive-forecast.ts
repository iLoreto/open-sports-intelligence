// Transparent historical assessment, not a calibrated outcome probability.
// No market, bookmaker, or upstream prediction inputs are accepted.
type Summary={sample:number;wins:number;draws:number;losses:number;averageScored:number|null;averageAllowed:number|null};
type Team={name:string;id:string;last5:Summary;last10:Summary;recentHome:Summary;recentAway:Summary;venue?:string|null};
type H2H={sample:number;leftWins:number;rightWins:number;draws:number};
type Evidence={label:string;left:number;right:number;unit:'rate'|'margin';weight:number};
export type Assessment={version:string;status:'lean'|'even'|'insufficient';favorite:string|null;favoriteId:string|null;strength:'clear'|'slight'|null;probability:null;signals:Evidence[];reasons:string[];risks:string[]};
const rate=(s:Summary)=>(s.wins+0.5*s.draws)/s.sample;
const valid=(s:Summary,min:number)=>Number.isInteger(s.sample)&&s.sample>=min&&[s.wins,s.draws,s.losses].every(n=>Number.isInteger(n)&&n>=0)&&s.wins+s.draws+s.losses===s.sample;
const margin=(s:Summary)=>{
 if(s.averageScored===null||s.averageAllowed===null||!Number.isFinite(s.averageScored)||!Number.isFinite(s.averageAllowed)||s.averageScored<0||s.averageAllowed<0)return null;
 const total=s.averageScored+s.averageAllowed;
 return total>0?(s.averageScored-s.averageAllowed)/total:0;
};
const pct=(v:number)=>Math.round(v*100);
export function assessMatchup(teams:Team[],h2h:H2H,options:{soccer:boolean;historyPartial:boolean;eventId:string|null}):Assessment{
 const out:Assessment={version:'historical-lean-v1',status:'insufficient',favorite:null,favoriteId:null,strength:null,probability:null,signals:[],reasons:[],risks:['Opponent strength, confirmed lineups and injury impact are not modeled.','Historical form is not a calibrated win probability.']};
 if(options.historyPartial)out.risks.push('Some historical provider requests failed.');
 if(!options.eventId)out.risks.push('Hypothetical comparison: venue and starting lineups are unknown.');
 if(options.soccer)out.risks.push('A draw is possible; regulation-time and advancement probabilities are not modeled.');
 if(teams.length!==2||teams[0].id===teams[1].id||teams.some(t=>!valid(t.last10,5)||!valid(t.last5,5))){
  out.reasons.push('At least five verified completed games per team are needed for a directional assessment.');return out;
 }
 const [a,b]=teams;
 const add=(label:string,left:number,right:number,weight:number,unit:Evidence['unit']='rate')=>out.signals.push({label,left,right,weight,unit});
 add('Recent 10-game result rate',rate(a.last10),rate(b.last10),0.4);
 add('Recent 5-game result rate',rate(a.last5),rate(b.last5),0.2);
 const ma=margin(a.last10),mb=margin(b.last10);
 if(ma!==null&&mb!==null)add('Normalized scoring differential',ma,mb,0.3,'margin');
 if(h2h.sample>=3&&h2h.leftWins+h2h.rightWins+h2h.draws===h2h.sample)
  add('Head-to-head result rate',(h2h.leftWins+0.5*h2h.draws)/h2h.sample,(h2h.rightWins+0.5*h2h.draws)/h2h.sample,0.1);
 else out.risks.push('Fewer than three verified head-to-head meetings; H2H is excluded from the assessment.');
 const venue=(t:Team)=>t.venue==='home'?t.recentHome:t.venue==='away'?t.recentAway:null;
 const va=venue(a),vb=venue(b);
 if(options.eventId&&va&&vb&&a.venue!==b.venue&&valid(va,3)&&valid(vb,3))
  add('Match venue result rate',rate(va),rate(vb),0.1);
 const weight=out.signals.reduce((n,s)=>n+s.weight,0);
 const delta=out.signals.reduce((n,s)=>n+s.weight*(s.left-s.right),0)/weight;
 const direction=Math.sign(delta);
 const agree=out.signals.filter(s=>direction*(s.left-s.right)>0.025).length;
 const conflict=out.signals.filter(s=>direction*(s.left-s.right)<-0.025);
 if(Math.abs(delta)<0.08||agree<2){
  out.status='even';out.reasons.push('The historical indicators do not establish a clear favorite.');return out;
 }
 const favorite=direction>0?a:b,opponent=direction>0?b:a;
 out.status='lean';out.favorite=favorite.name;out.favoriteId=favorite.id;
 out.strength=Math.abs(delta)>=0.20&&agree>=3&&!options.historyPartial&&!conflict.length&&a.last10.sample>=10&&b.last10.sample>=10?'clear':'slight';
 const rateText=(s:Summary)=>s.wins+'W / '+s.draws+'T / '+s.losses+'L ('+s.sample+' games)';
 out.reasons.push(favorite.name+': '+rateText(favorite.last10)+'; '+opponent.name+': '+rateText(opponent.last10)+'.');
 for(const s of out.signals.filter(s=>direction*(s.left-s.right)>0.025)){
  const left=pct(direction>0?s.left:s.right),right=pct(direction>0?s.right:s.left);
  out.reasons.push(s.label+': '+left+'% versus '+right+'%.');
 }
 for(const s of conflict)out.risks.push(opponent.name+' leads on '+s.label.toLowerCase()+'.');
 return out;
}
