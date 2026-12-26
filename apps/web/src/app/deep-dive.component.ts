import { CommonModule } from '@angular/common';
import { Component, ElementRef, ViewChild, signal } from '@angular/core';

type Summary={sample:number;wins:number;draws:number;losses:number;averageScored:number|null;averageAllowed:number|null};
type Team={name:string;venue?:string|null;standing:{rank:number|null;group:string|null;record:string|null}|null;recent:{date:string;opponent:string;scored:number;allowed:number;result:string;venue?:string|null}[];injuries:{player:string;status:string|null;detail:string|null;updatedAt:string|null}[]|null;last5:Summary;last10:Summary;selected?:Summary;recentHome:Summary;recentAway:Summary};
type Assessment={version:string;status:'lean'|'even'|'insufficient';favorite:string|null;strength:'clear'|'slight'|null;probability:null;signals:{label:string;left:number;right:number;unit:string;weight:number}[];reasons:string[];risks:string[]};
type Report={assessment?:Assessment;requestedSample?:number;source:string;fetchedAt:string;eventDate:string|null;coverage:string;historyPartial:boolean;teams:Team[];headToHead:{sample:number;leftWins:number;rightWins:number;draws:number;meetings:{date:string;scores:number[];venues?:string[]}[]};charts:{id:string;title:string;unit:string;categories:string[];series:{label:string;values:(number|null)[]}[]}[];missing:string[];notes:string[]};

@Component({
 selector:'osi-deep-dive',standalone:true,imports:[CommonModule],
 template:`
 <dialog #dialog aria-labelledby="deep-dive-title" (close)="onClose()">
  <header><div><p class="meta">SPORTS RADAR · DEEP DIVE</p><h2 id="deep-dive-title">{{title()}}</h2><p>Deep Dive</p></div><button type="button" (click)="dialog.close()">Close</button></header>
  <p *ngIf="loading()" role="status">Loading verified sports data…</p>
  <section *ngIf="error()" role="alert" class="panel"><h3>{{accessTitle()}}</h3><p>{{error()}}</p><p>Basic Analyze remains available for free.</p></section>
  <ng-container *ngIf="data() as report">
   <p class="meta">Source: {{report.source}} · Retrieved {{report.fetchedAt | date:'medium'}} · Coverage: {{report.coverage}}</p>
   <p *ngIf="report.eventDate">Event: {{report.eventDate | date:'medium'}} (local time)</p>
   <div class="teams">
    <section class="panel" *ngFor="let team of report.teams">
     <h3>{{team.name}}</h3><p *ngIf="team.standing as st">{{st.group || 'Standings'}} · {{st.record || 'Record unavailable'}}</p>
     <h4>Last {{report.requestedSample || 10}} · {{(team.selected || team.last10).sample}} games</h4>
     <div class="form"><span *ngFor="let game of team.recent" [class.win]="game.result==='W'" [class.loss]="game.result==='L'" [attr.title]="game.opponent+' '+game.scored+'–'+game.allowed">{{game.result}}</span></div>
     <p>{{(team.selected || team.last10).wins}} W · {{(team.selected || team.last10).draws}} T · {{(team.selected || team.last10).losses}} L</p>
     <p>Last 5: {{team.last5.wins}} W / {{team.last5.sample}} games · Last 10: {{team.last10.wins}} W / {{team.last10.sample}} games</p>
     <p>Home: {{team.recentHome.wins}} W / {{team.recentHome.sample}} · Away: {{team.recentAway.wins}} W / {{team.recentAway.sample}}</p>
     <h4>Recent results</h4>
     <div *ngFor="let game of team.recent" class="line"><span>{{game.date | date:'MMM d'}} · {{game.opponent}} ({{game.venue || 'venue unknown'}})</span><strong>{{game.scored}}–{{game.allowed}}</strong></div>
     <h4>Injuries</h4><p *ngIf="team.injuries===null">Injury data unavailable.</p><p *ngIf="team.injuries?.length===0">No injuries listed by provider.</p>
     <div *ngFor="let injury of team.injuries" class="line"><span>{{injury.player}}</span><span>{{injury.status || 'Unknown'}} · {{injury.updatedAt | date:'MMM d'}}</span></div>
    </section>
   </div>
   <section class="panel chart" *ngFor="let chart of report.charts"><h3>{{chart.title}}</h3><p class="meta">Unit: {{chart.unit}}</p>
    <div *ngFor="let category of chart.categories;let i=index" class="category"><strong>{{category}}</strong>
     <div *ngFor="let series of chart.series;let j=index" class="bar-row"><span>{{series.label}}</span><div class="track"><div class="bar" [class.alt]="j%2===1" [class.third]="j===2" [style.width.%]="barWidth(series.values[i],chart)"></div></div><strong>{{series.values[i]===null || series.values[i]===undefined ? '—' : (series.values[i] | number:'1.0-1')}}</strong></div>
    </div>
   </section>
   <section class="panel"><h3>Head-to-head · {{report.headToHead.sample}} meetings</h3><p *ngIf="report.historyPartial">Historical coverage may be incomplete.</p><div *ngFor="let m of report.headToHead.meetings" class="line"><span>{{m.date | date:'MMM d, y'}}</span><strong>{{report.teams[0].name}} {{m.scores[0]}}–{{m.scores[1]}} {{report.teams[1].name}}</strong></div></section>
   <section class="panel"><h3>Coverage and sources</h3><p *ngFor="let note of report.notes">{{note}}</p><h4>Not yet available</h4><ul><li *ngFor="let item of report.missing">{{item}}</li></ul></section>
   <section class="panel forecast"><h3>Most Likely Winners</h3>
    <ng-container *ngIf="report.assessment as a; else pendingAssessment">
     <div *ngIf="a.status==='lean'" class="forecast-pick"><span class="meta">STATISTICAL LEAN · {{a.strength==='clear'?'Clear historical edge':'Slight historical edge'}}</span><h2>{{a.favorite}}</h2></div>
     <h4 *ngIf="a.status==='even'">No clear favorite · closely matched</h4>
     <h4 *ngIf="a.status==='insufficient'">Insufficient completed-game evidence</h4>
     <p *ngFor="let reason of a.reasons">{{reason}}</p>
     <h4 *ngIf="a.signals.length">Evidence comparison</h4>
     <div *ngFor="let signal of a.signals" class="category"><strong>{{signal.label}}</strong>
       <div class="line"><span>{{report.teams[0].name}}</span><strong>{{signal.left | percent:'1.0-1'}}</strong></div>
       <div class="line"><span>{{report.teams[1].name}}</span><strong>{{signal.right | percent:'1.0-1'}}</strong></div>
     </div>
     <h4>Upset risks and limitations</h4><p *ngFor="let risk of a.risks">{{risk}}</p>
     <p class="meta">Historical assessment {{a.version}} · not a calibrated win probability.</p>
    </ng-container>
    <ng-template #pendingAssessment><p>Historical assessment missing from this response. Refresh the report.</p></ng-template>
    <p class="meta">Sports outcomes only; no market prices used.</p></section>
  </ng-container>
 </dialog>`,
 styles:[`
 dialog{box-sizing:border-box;width:min(1080px,calc(100% - 24px));max-height:92vh;overflow:auto;padding:20px 24px;background:#111d2d;color:#e7edf7;border:1px solid #354359;border-radius:16px;font:15px/1.5 system-ui,sans-serif}
 dialog::backdrop{background:#050b14c9}header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:16px}header button{font:inherit;border:1px solid #354359;border-radius:8px;padding:7px 12px;background:#18263a;color:inherit;cursor:pointer}
  .forecast-pick{padding:12px 0;color:#8de1af}.forecast-pick h2{margin-top:4px}.forecast-pick .meta{color:#b7c6d8}h2,h3,h4,p{margin:0}h2{font-size:clamp(19px,3vw,27px)}h3{font-size:17px}h4{margin-top:14px}p{margin:5px 0;color:#b7c6d8}.meta{font-size:12px}.teams{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.panel{padding:14px;border:1px solid #29394e;background:#172538;border-radius:10px;margin-top:12px}.form{display:flex;gap:4px;flex-wrap:wrap;margin:6px 0}.form span{padding:2px 6px;background:#526276;border-radius:4px}.form .win{background:#17683e}.form .loss{background:#a32d38}.line{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 0;border-top:1px solid #29394e}.line span{color:#b7c6d8}.category{margin:12px 0}.bar-row{display:grid;grid-template-columns:minmax(76px,120px) 1fr 52px;align-items:center;gap:8px;margin:6px 0;font-size:13px}.track{height:14px;background:#26394c;border-radius:4px;overflow:hidden}.bar{height:100%;background:#4d95ea;border-radius:4px}.bar.alt{background:#e5a13d}.bar.third{background:#b47ebd}.bar-row strong{text-align:right;font-variant-numeric:tabular-nums}@media(max-width:620px){dialog{padding:14px}.teams{grid-template-columns:1fr}.bar-row{grid-template-columns:86px 1fr 40px}}
 `]
})
export class DeepDiveComponent{
 @ViewChild('dialog',{static:true}) private dialog!:ElementRef<HTMLDialogElement>;
 readonly title=signal('');readonly loading=signal(false);readonly error=signal('');readonly accessTitle=signal('Deep Dive unavailable');readonly data=signal<Report|null>(null);
 private request?:AbortController;
 barWidth(value:number|null|undefined,chart:Report['charts'][number]):number{
  const max=Math.max(0,...chart.series.flatMap(s=>s.values.filter((v):v is number=>typeof v==='number'&&Number.isFinite(v))));
  return typeof value==='number'&&max>0?Math.min(100,Math.max(0,value/max*100)):0;
 }
 async open(league:string|null,eventId:string,title:string){
  if(!league)return;
  return this.load('/api/games/deep-dive?'+new URLSearchParams({league,game:eventId}),title);
 }
 async openComparison(league:string|null,left:string,right:string,sample:number,title:string){
  if(!league||!left||!right||left===right)return;
  return this.load('/api/teams/deep-dive?'+new URLSearchParams({league,left,right,sample:String(sample)}),title);
 }
 private async load(endpoint:string,title:string){
  this.request?.abort();const request=new AbortController();this.request=request;
  this.title.set(title);this.loading.set(true);this.error.set('');this.data.set(null);this.accessTitle.set('Deep Dive unavailable');
  if(!this.dialog.nativeElement.open)this.dialog.nativeElement.showModal();
  try{
   const url=new URL(endpoint,window.location.origin);
   let response:Response;
   try{
    response=await fetch(url.href,{signal:request.signal,credentials:'same-origin',headers:{Accept:'application/json'}});
   }catch(e){
    if(request.signal.aborted)throw e;
    // Some WebKit versions reject a fetch with a DOM syntax error before a response.
    if(!(e instanceof DOMException)||e.name!=='SyntaxError')throw Error('Deep Dive network request failed. Please retry.');
    response=await fetch(url.href,{credentials:'same-origin',headers:{Accept:'application/json'}});
   }
   if(this.request!==request||request.signal.aborted)return;
   let body:Report & {error?:string};
   try{body=await response.json();}
   catch{throw Error('Deep Dive returned an invalid response (HTTP '+response.status+'). Please retry.');}
   if(!body||typeof body!=='object')throw Error('Incomplete report response.');
   if(this.request!==request)return;
   if(!response.ok){
    this.accessTitle.set(response.status===401?'Sign in required':response.status===403?'Premium access required':response.status===503?'Deep Dive not yet available':'Report unavailable');
    throw Error(body.error||'Deep Dive could not be retrieved.');
   }
   if(!Array.isArray(body.teams)||!Array.isArray(body.charts)||!body.headToHead)throw Error('Incomplete report response.');
   this.data.set(body);
  }catch(e){if(this.request===request)this.error.set(e instanceof Error?e.message:'Report unavailable');}
  finally{if(this.request===request)this.loading.set(false);}
 }
 onClose(){if(this.dialog.nativeElement.open)return;this.request?.abort();this.request=undefined;}
}
