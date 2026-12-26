import { CommonModule } from '@angular/common';
import { Component, computed, signal } from '@angular/core';
import { BUILD_ID } from './build-info';
import { MatchupAnalysisComponent } from './matchup-analysis.component';
import { DeepDiveComponent } from './deep-dive.component';
type ScanLeague = 'nba' | 'nfl' | 'nhl' | 'mlb' | 'wnba' | 'ncaaf' | 'ncaam' | 'ncaav';
type SoccerMarketLeague = 'epl' | 'laliga' | 'seriea' | 'champions';
type MarketScanLeague = ScanLeague | SoccerMarketLeague;
type Sport = ScanLeague | 'tennis-men' | 'tennis-women';
interface LeagueOption { id: Sport; label: string; women?: boolean }
interface Team { id: number | string; full_name: string; abbreviation?: string }
interface Stats { games: number; wins: number; losses: number; ties?: number; pointsFor: number | null; pointsAgainst: number | null; recent: { date: string; scored: number; allowed: number; win: boolean }[] }
interface NhlXgTeam { abbreviation: string; games: number; xgShare: number; xgf60: number; xga60: number; xgd60: number; highDangerFor: number | null; highDangerAgainst: number | null }
interface NhlXgComparison { source: string; fetchedAt: string; season: number; left: NhlXgTeam; right: NhlXgTeam; note: string; attribution: string }
interface Market { novigQuote?: { outcomeSide: 'HOME' | 'AWAY'; bid: string | null; opposingBid: string; ask: string; askQuantity: number; last: string | null; allTimeVolume: number | null; openInterest: number | null; settlement?: string; voids: string }; eventTicker?: string; espnGameId?: string; gameStatus?: 'live' | 'upcoming' | 'final'; gameStartAt?: string; ticker: string; event: string; title: string; side: 'YES' | 'NO' | 'HOME' | 'AWAY'; askCents: number; yesBid: string | null; yesAsk: string | null; noAsk: string | null; last: string | null; volume24h: string | null }
interface ScanResult { source: string; scannedAt: string; markets: Market[]; partialCoverage: boolean; note: string; pagesScanned: number; sportsEvents: number; scheduledGames?: number; unavailableQuotes?: {reason: string}[]; cache?: {status: string; ageSeconds: number} }
interface Comparison { source: string; fetchedAt: string; sample: number; left: Stats; right: Stats; partial: boolean; note: string; h2h?: { games: number; leftWins: number; rightWins: number; ties: number; meetings: { date: string; leftScore: number; rightScore: number }[] }; metricProfile?: { unit: string; available: string[]; unavailable: string[] } }
const kalshiSeriesSlugs: Readonly<Record<string, string>> = {
  kxnbagame: 'nba-game',
  kxnflgame: 'nfl-game',
  kxnhlgame: 'nhl-game',
  kxmlbgame: 'professional-baseball-game',
  kxwnbagame: 'womens-pro-basketball-game',
  kxncaafgame: 'college-football-game',
  kxncaambgame: 'mens-college-basketball-game'
};

@Component({
  selector: 'osi-root', standalone: true, imports: [CommonModule, MatchupAnalysisComponent, DeepDiveComponent],
  template: `
  <main class="workbench">
    <header><div class="eyebrow">OPEN SPORTS INTELLIGENCE</div><h1>Sports Research Workbench</h1></header>
    <nav class="sports" aria-label="Workspaces"><button [class.selected]="tab() === 'research'" (click)="chooseTab('research')">Research</button><button [class.selected]="tab() === 'markets'" (click)="chooseTab('markets')">Market Scanner</button><a class="methodology-nav" href="/how-we-read-the-game.html" aria-label="Read Radar Methodology and discipline rules">Radar Methodology</a></nav>
    <nav class="league-nav" aria-label="Sports">
      <div class="league-row" *ngFor="let group of leagueGroups" role="group" [attr.aria-label]="group.label">
        <span class="league-heading" aria-hidden="true">{{ group.label }}</span>
        <div class="league-buttons">
          <button *ngFor="let league of group.leagues" type="button"
            [class.women]="league.women" [class.selected]="sport() === league.id"
            [attr.aria-pressed]="sport() === league.id" (click)="chooseSport(league.id)">{{ league.label }}</button>
        </div>
      </div>
    </nav>
    <ng-container *ngIf="tab() === 'research'">
    <section class="panel" *ngIf="!isTennis()">
      <div class="eyebrow">{{ sport() === 'ncaav' ? 'COLLEGE VOLLEYBALL' : sport().toUpperCase() }} / TEAM COMPARISON</div><h2>Team vs team</h2>
      <p>Select two teams and a historical sample to run a free Deep Dive with historical comparisons, injuries and charts.</p>
      <div class="columns">
        <label>Team A<select id="research-team-a" aria-label="Team A" [value]="left()" (change)="left.set($any($event.target).value)"><option [value]="0">Select team</option><option *ngFor="let team of teams()" [value]="team.id">{{ team.full_name }}</option></select></label>
        <label>Team B<select id="research-team-b" aria-label="Team B" [value]="right()" (change)="right.set($any($event.target).value)"><option [value]="0">Select team</option><option *ngFor="let team of teams()" [value]="team.id">{{ team.full_name }}</option></select></label>
      </div>
      <label>Completed games to compare<select id="research-sample" aria-label="Completed games to compare" [value]="sample()" (change)="sample.set(+$any($event.target).value)"><option [value]="5">Last 5</option><option [value]="10">Last 10</option><option [value]="20">Last 20</option></select></label>
      <div class="sports research-actions">
        <button class="run" [disabled]="loading() || left() == 0 || right() == 0 || left()+'' === right()+''" (click)="deepDive.openComparison(scanLeague(), left()+'', right()+'', sample(), teamName(left())+' vs '+teamName(right()))">Run Deep Dive →</button>
        <button type="button" [disabled]="loading() || left() == 0 || right() == 0 || left()+'' === right()+''" (click)="run()">{{ loading() ? 'Loading…' : 'Basic comparison' }}</button>
      </div>
      <p *ngIf="teamLoading()" class="hint">Loading {{ sport().toUpperCase() }} teams…</p><p class="hint">Deep Dive uses verified ESPN history and available injury data. Basic comparison retains the existing NHL MoneyPuck xG panel. No market prices enter the Deep Dive.</p>
    </section>
    <section class="panel" *ngIf="isTennis()">
      <h2>{{ tennisLabel() }} research</h2>
      <p>Player comparison data is unavailable for this tour.</p>
    </section>
    <section class="panel" *ngIf="!isTennis()" aria-live="polite"><h2>Results</h2>
      <p *ngIf="error()" class="error">{{ error() }}</p><p *ngIf="loading()">Retrieving provider data…</p>
      <p *ngIf="!loading() && !comparison() && !error()" class="hint">Choose two teams and run Deep Dive, or use Basic comparison for the original results.</p>
      <ng-container *ngIf="comparison() as c"><p class="meta">{{ c.source }} · {{ c.fetchedAt | date:'medium' }} · Last {{ c.sample }} games requested</p>
        <div class="columns">
          <div class="stats"><h3>{{ teamName(left()) }}</h3><p>{{ c.left.wins }}W–{{ c.left.losses }}L<span *ngIf="c.left.ties">–{{ c.left.ties }}T</span> ({{ c.left.games }} games)</p><p>{{ c.metricProfile?.unit || 'Points' }} scored: {{ c.left.pointsFor ?? '—' }} / game</p><p>{{ c.metricProfile?.unit || 'Points' }} allowed: {{ c.left.pointsAgainst ?? '—' }} / game</p><p *ngFor="let g of c.left.recent">{{ g.date | date:'shortDate' }} · {{ g.scored }}–{{ g.allowed }} · {{ g.win ? 'W' : 'L' }}</p></div>
          <div class="stats"><h3>{{ teamName(right()) }}</h3><p>{{ c.right.wins }}W–{{ c.right.losses }}L<span *ngIf="c.right.ties">–{{ c.right.ties }}T</span> ({{ c.right.games }} games)</p><p>{{ c.metricProfile?.unit || 'Points' }} scored: {{ c.right.pointsFor ?? '—' }} / game</p><p>{{ c.metricProfile?.unit || 'Points' }} allowed: {{ c.right.pointsAgainst ?? '—' }} / game</p><p *ngFor="let g of c.right.recent">{{ g.date | date:'shortDate' }} · {{ g.scored }}–{{ g.allowed }} · {{ g.win ? 'W' : 'L' }}</p></div>
        </div>
        <div class="stats" *ngIf="sport() === 'nhl' && nhlXg() as xg">
          <h3>Five-on-five expected goals · MoneyPuck</h3>
          <p class="meta">{{ xg.attribution }} · Snapshot {{ xg.fetchedAt | date:'medium' }} · {{ xg.season }}–{{ xg.season + 1 }} season</p>
          <div class="columns">
            <div><strong>{{ teamName(left()) }}</strong><p>xG share: {{ xg.left.xgShare * 100 | number:'1.1-1' }}%</p><p>xGF/60: {{ xg.left.xgf60 | number:'1.2-2' }} · xGA/60: {{ xg.left.xga60 | number:'1.2-2' }}</p><p>xG differential/60: {{ xg.left.xgd60 | number:'1.2-2' }}</p><p>High-danger shots: {{ xg.left.highDangerFor ?? '—' }} for / {{ xg.left.highDangerAgainst ?? '—' }} against</p></div>
            <div><strong>{{ teamName(right()) }}</strong><p>xG share: {{ xg.right.xgShare * 100 | number:'1.1-1' }}%</p><p>xGF/60: {{ xg.right.xgf60 | number:'1.2-2' }} · xGA/60: {{ xg.right.xga60 | number:'1.2-2' }}</p><p>xG differential/60: {{ xg.right.xgd60 | number:'1.2-2' }}</p><p>High-danger shots: {{ xg.right.highDangerFor ?? '—' }} for / {{ xg.right.highDangerAgainst ?? '—' }} against</p></div>
          </div><p class="hint">{{ xg.note }}</p>
        </div>
        <p *ngIf="sport() === 'nhl' && nhlXgError()" class="error">MoneyPuck xG unavailable: {{ nhlXgError() }}</p>
        <div class="stats" *ngIf="c.h2h as h"><h3>Direct head-to-head</h3><p>{{ h.games }} verified meetings in retrieved history · {{ teamName(left()) }}: {{ h.leftWins }} wins · {{ teamName(right()) }}: {{ h.rightWins }} wins · {{ h.ties }} ties</p><p *ngFor="let g of h.meetings">{{ g.date | date:'shortDate' }} · {{ g.leftScore }}–{{ g.rightScore }}</p><p *ngIf="!h.games">No direct meetings found in the retrieved window.</p></div><p class="hint" *ngIf="c.metricProfile">Advanced {{ sport().toUpperCase() }} metrics not yet available: {{ c.metricProfile.unavailable.join(', ') }}.</p><p class="hint">{{ c.note }} <strong *ngIf="c.partial">Provider pagination indicates incomplete coverage.</strong></p>
      </ng-container>
    </section></ng-container>
    <section class="panel" *ngIf="tab() === 'markets' && isTennis()">
      <h2>Market Scanner</h2><p>Game-winner scans are unavailable for {{ tennisLabel() }}.</p>
    </section>
    <section class="panel" *ngIf="tab() === 'markets' && !isTennis()"><div class="eyebrow">MANUAL MARKET RESEARCH</div><h2>Market Scanner</h2><p>Select a provider and ask range, then press Scan to retrieve a new market snapshot for the selected league. No scheduled scans or automatic refresh.</p>
      <div class="sports"><button [class.selected]="provider() === 'kalshi'" (click)="chooseProvider('kalshi')">Kalshi</button><button [class.selected]="provider() === 'novig'" (click)="chooseProvider('novig')">Novig</button></div>
      <label>European soccer<select aria-label="European soccer market league" [value]="soccerMarketLeague() ?? ''" (change)="chooseSoccerMarket($any($event.target).value)"><option value="">Use selected sport</option><option value="epl">Premier League</option><option value="laliga">La Liga</option><option value="seriea">Serie A</option><option value="champions">Champions League</option></select></label>
      <div class="range-header"><strong>Ask price range</strong><strong>{{ minPrice() }}¢ – {{ maxPrice() }}¢</strong></div>
      <div class="range-control" role="group" aria-label="Contract price range">
        <div class="range-values"><label for="min-ask">Minimum: {{ minPrice() }}¢</label><label for="max-ask">Maximum: {{ maxPrice() }}¢</label></div>
        <div class="dual-range" [style.--range-start.%]="(minPrice() - 1) / 98 * 100" [style.--range-end.%]="(maxPrice() - 1) / 98 * 100">
          <div class="dual-range-track"></div>
          <input id="min-ask" aria-label="Minimum ask price" type="range" min="1" max="99" step="1" [value]="minPrice()" (input)="setMinPrice(+$any($event.target).value)" />
          <input id="max-ask" aria-label="Maximum ask price" type="range" min="1" max="99" step="1" [value]="maxPrice()" (input)="setMaxPrice(+$any($event.target).value)" />
        </div>
        <div class="range-scale"><span>1¢</span><span>99¢</span></div>
      </div>
      <p class="hint">Game-winner markets only. Soccer includes separate regulation-time winner and draw contracts; NO is not necessarily an opposing team win. Matches provider asks in the selected range.</p>
      <p *ngIf="!validPriceRange()" class="error">Enter a valid range between 1¢ and 99¢, with minimum ≤ maximum.</p>
      <p *ngIf="provider() === 'novig'" class="hint">{{ marketLeague() === 'nfl' ? 'Novig NFL full-game winner quotes, including overtime; a final tie settles each outcome at 0.500. Asks exclude fees.' : marketLeague() === 'nba' ? 'Novig NBA full-game winner quotes only. Asks exclude fees.' : 'Novig is not yet verified for this league.' }}</p>
      <button class="run" [disabled]="scanLoading() || (provider() === 'novig' && marketLeague() !== 'nba' && marketLeague() !== 'nfl') || !validPriceRange()" (click)="scan()">{{ scanLoading() ? 'Scanning…' : 'Scan now →' }}</button>
      <p *ngIf="scanError()" class="error">{{ scanError() }}</p>
      <ng-container *ngIf="scanResult() as result">
        <p *ngIf="result.scheduledGames === 0; else scanDetails" class="hint" role="status">
          ESPN lists no live games or games starting in the next 12 hours for this league. The provider was skipped.
        </p>
        <ng-template #scanDetails>
          <p class="meta">{{ result.source }} · {{ result.scannedAt | date:'medium' }} · {{ result.markets.length }} matching offers · {{ result.sportsEvents }} matched games<span *ngIf="result.scheduledGames !== undefined"> of {{ result.scheduledGames }} on the ESPN schedule</span></p><p *ngIf="result.markets.length === 0" class="error">No matching contracts in the scanned portion. {{ result.partialCoverage ? 'Coverage is incomplete; this is NOT a full-book no-match result.' : 'Try widening the price range.' }}</p><p class="hint">{{ result.note }} <span *ngIf="result.cache as cache">Snapshot age: {{ cache.ageSeconds }}s ({{ cache.status }}). </span><span *ngIf="result.unavailableQuotes?.length">{{ result.unavailableQuotes?.length }} outcome asks unavailable. </span><strong *ngIf="result.partialCoverage">Coverage is incomplete.</strong></p>
          <article *ngFor="let group of marketGroups()" class="stats market-result">
            <div class="market-result-heading">
              <div class="market-matchup">
                <strong><span *ngIf="group.lead.gameStatus === 'live'" class="live-indicator" aria-label="Live game">LIVE</span>{{ group.lead.event }}</strong>
                <ng-container *ngIf="!soccerMarketLeague()"><button *ngIf="group.lead.espnGameId as gameId" class="analyze" type="button"
                  [attr.aria-label]="'Analyze ' + group.lead.event" (click)="matchupAnalysis.open(scanLeague(), gameId, group.lead.event)">Analyze</button></ng-container>
                <button *ngIf="group.lead.espnGameId as gameId" class="analyze deep-dive" type="button"
                  [attr.aria-label]="'Deep Dive ' + group.lead.event" (click)="deepDive.open(marketLeague(), gameId, group.lead.event)">Deep Dive</button>
              </div>
              <span class="market-percentage" [attr.aria-label]="'Ask price ' + group.askCents + ' cents'">{{ group.askCents }}¢</span>
            </div>
            <p *ngIf="group.lead.gameStartAt">{{ group.lead.gameStartAt | date:'short' }}</p>
            <div class="market-offers">
              <a *ngFor="let offer of group.offers" class="market-offer" [attr.href]="offer.novigQuote ? null : marketUrl(offer)" target="_blank" rel="noopener noreferrer">
                <strong>{{ offer.novigQuote?.outcomeSide ?? offer.side }}</strong> · {{ offer.title }}{{ offer.novigQuote ? '' : ' ↗' }}
                <span class="meta">{{ offer.ticker }}</span>
                <span *ngIf="offer.novigQuote as quote; else kalshiQuote" class="meta">Bid {{ quote.bid ?? '—' }} · Ask {{ quote.ask }} · Ask quantity {{ quote.askQuantity }} · Last {{ quote.last ?? '—' }} · All-time volume {{ quote.allTimeVolume ?? '—' }} · Open interest {{ quote.openInterest ?? '—' }} · Void {{ quote.voids }}<span *ngIf="quote.settlement"> · {{ quote.settlement }}</span></span><ng-template #kalshiQuote><span class="meta">YES bid {{ offer.yesBid ?? '—' }} · YES ask {{ offer.yesAsk ?? '—' }} · NO ask {{ offer.noAsk ?? '—' }} · Last {{ offer.last ?? '—' }} · 24h volume {{ offer.volume24h ?? '—' }}</span></ng-template>
              </a>
            </div>
          </article>
        </ng-template>
      </ng-container>
    </section>
    <osi-matchup-analysis #matchupAnalysis></osi-matchup-analysis>
    <osi-deep-dive #deepDive></osi-deep-dive>
    <footer class="build-footer" aria-label="Application build version">Build {{ buildId }}</footer>
  </main>`,
  styles: [`
    .methodology-nav{display:inline-flex;align-items:center;justify-content:center;padding:10px 16px;border:1px solid #70b8da;border-radius:9px;color:#c7edff;background:#15304a;font-weight:700;text-decoration:none;min-height:42px;white-space:nowrap}.methodology-nav:hover,.methodology-nav:focus-visible{background:#225272;color:#fff;outline-offset:3px}
    .live-indicator{display:inline-block;margin-right:10px;color:#ff3030;font-weight:900;letter-spacing:.08em;text-shadow:0 0 5px rgba(255,48,48,.25)}
    .build-footer{margin:1.5rem auto 0;text-align:center;font:600 12px/1.5 monospace;letter-spacing:.04em;color:#9aa9ba;opacity:.95;}
    :host{display:block;min-height:100vh;background:#0b1220;color:#e7edf7;font:16px system-ui,sans-serif}
    .workbench{max-width:960px;margin:auto;padding:40px 20px 80px}header{margin-bottom:28px}h1{font-size:clamp(2rem,5vw,3.4rem);letter-spacing:-.04em;margin:10px 0}h2{margin:0 0 20px}h3{margin:0}
    p{color:#a9b7cc;line-height:1.55}.eyebrow{font-size:12px;font-weight:800;letter-spacing:.17em;color:#73d8d0}.sports{display:flex;gap:12px;margin-bottom:22px;flex-wrap:wrap}.sports button{min-width:100px}.sports button{flex:1}
    button,select,input{font:inherit;border:1px solid #354359;border-radius:10px;padding:12px 14px;background:#18263a;color:#f5f8fd}input{width:100%;box-sizing:border-box;margin-top:8px}button{cursor:pointer}button.selected{border-color:#69d8d0;background:#123b45}button:disabled{opacity:.55;cursor:default}
    .league-nav{display:grid;gap:9px;margin-bottom:22px}
    .league-row{display:grid;grid-template-columns:52px minmax(0,1fr);gap:10px;align-items:center}
    .league-heading{color:#a9b7cc;font-size:13px;font-weight:700}
    .league-buttons{display:flex;gap:7px;flex-wrap:wrap}
    .league-buttons button{--league-accent:#a8d5ff;--league-border:#3b6895;--league-fill:#203f66;min-height:44px;padding:8px 10px;color:var(--league-accent);border-color:var(--league-border);font-size:13px;white-space:nowrap}
    .league-buttons button.women{--league-accent:#f4bde8;--league-border:#8b527d;--league-fill:#542d50}
    .league-buttons button.selected{background:var(--league-fill);border-color:var(--league-accent);box-shadow:inset 0 0 0 1px var(--league-accent)}
    .league-buttons button:focus-visible{outline:2px solid var(--league-accent);outline-offset:2px}
    .panel{background:#111d2d;border:1px solid #29394e;border-radius:16px;padding:24px;margin-bottom:18px}label{display:block;margin:16px 0 7px;font-size:13px;color:#c3d0df}select{display:block;width:100%;box-sizing:border-box;margin-top:8px}
    .columns{display:grid;grid-template-columns:1fr 1fr;gap:18px}.run{width:100%;background:#69d8d0;color:#08242c;border:0;font-weight:800;margin-top:22px}.hint,.meta{font-size:13px}.error{color:#ffaaa6}.stats{padding:15px;background:#172538;border-radius:10px}
    .range-header{display:flex;justify-content:space-between;gap:12px;align-items:center;margin-top:22px}
    .range-header strong:last-child{font-size:clamp(1.55rem,3.2vw,2.2rem);line-height:1.05;font-weight:900;letter-spacing:.01em;color:#a2eee7;text-shadow:0 0 16px rgba(105,216,208,.25)}
    .range-control{padding:14px 18px;background:#172538;border:1px solid #354359;border-radius:12px;margin-top:12px}
    .range-values,.range-scale{display:flex;justify-content:space-between;gap:12px}
    .range-values label{margin:0 0 12px;font-size:13px}
    .range-scale{font-size:12px;color:#a9b7cc;margin-top:9px}
    .dual-range{position:relative;height:32px;display:flex;align-items:center}
    .dual-range-track{height:7px;width:100%;border-radius:999px;background:linear-gradient(to right,#354359 0%,#354359 var(--range-start),#69d8d0 var(--range-start),#69d8d0 var(--range-end),#354359 var(--range-end),#354359 100%)}
    .dual-range input[type=range]{position:absolute;left:0;top:0;width:100%;height:32px;margin:0;padding:0;border:0;background:transparent;appearance:none;-webkit-appearance:none;pointer-events:none;cursor:pointer}
    .dual-range input[type=range]::-webkit-slider-runnable-track{height:7px;background:transparent}
    .dual-range input[type=range]::-moz-range-track{height:7px;background:transparent}
    .dual-range input[type=range]::-webkit-slider-thumb{appearance:none;-webkit-appearance:none;width:22px;height:22px;border-radius:50%;background:#69d8d0;border:3px solid #0c1728;box-shadow:0 0 0 1px #a2eee7;pointer-events:auto;margin-top:-7.5px}
    .dual-range input[type=range]::-moz-range-thumb{width:17px;height:17px;border-radius:50%;background:#69d8d0;border:3px solid #0c1728;pointer-events:auto}
    .dual-range input[type=range]:focus-visible{outline:2px solid #a2eee7;outline-offset:5px}
    .dual-range input[type=range]:first-of-type{z-index:2}
    .dual-range input[type=range]:last-of-type{z-index:3}
    .market-result{margin-top:10px;border:1px solid #354359}
    .market-result strong{color:#85e6dc}
    .market-offers{display:grid;gap:8px;margin-top:12px}
    .market-offer{display:block;padding:10px 12px;background:#111d2d;border:1px solid #354359;border-radius:8px;color:inherit;text-decoration:none;overflow-wrap:anywhere}
    .market-offer:hover,.market-offer:focus-visible{border-color:#69d8d0;background:#20354a;outline-offset:2px}
    .market-offer .meta{display:block;margin-top:4px;color:#a9b7cc}
    .market-matchup{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.market-matchup .analyze{padding:5px 10px;font-size:13px;border-color:#45757f}.market-matchup .deep-dive{background:#2454a4;color:#fff;border-color:#4d95ea}
    .market-result-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.market-percentage{font-size:clamp(24px,3vw,34px);line-height:1;font-weight:800;font-variant-numeric:tabular-nums;color:#85e6dc;white-space:nowrap}
    .stats p{font-size:14px;border-bottom:1px solid #29394e;padding-bottom:6px}@media(max-width:650px){.columns{grid-template-columns:1fr}}
  `]
})
export class AppComponent {
  marketUrl(offer: Market): string {
    // Older snapshots may omit the event ticker. Game-winner markets append a team suffix.
    const eventTicker = (offer.eventTicker ?? offer.ticker.replace(/-[^-]+$/, '')).toLowerCase();
    const series = eventTicker.split('-')[0];
    const matchupSlug = offer.event.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const slug = kalshiSeriesSlugs[series] ?? (matchupSlug || series);
    const path = [series, slug, eventTicker].map(encodeURIComponent).join('/');
    const url = new URL('https://kalshi.com/markets/' + path);
    url.searchParams.set('op_market_ticker', offer.ticker);
    return url.href;
  }
  readonly tab = signal<'research' | 'markets'>('research');
  readonly provider = signal<'kalshi' | 'novig'>('kalshi');
  readonly soccerMarketLeague = signal<SoccerMarketLeague | null>(null);
  readonly marketLeague = computed<MarketScanLeague | null>(() => this.soccerMarketLeague() ?? this.scanLeague());
  chooseSoccerMarket(value: string): void { this.soccerMarketLeague.set(['epl','laliga','seriea','champions'].includes(value) ? value as SoccerMarketLeague : null); this.invalidateScan(); }
  readonly minPrice = signal(50); readonly maxPrice = signal(72);
  setMinPrice(value: number): void { if (Number.isInteger(value)) { this.minPrice.set(Math.max(1, Math.min(value, this.maxPrice()))); this.invalidateScan(); } }
  setMaxPrice(value: number): void { if (Number.isInteger(value)) { this.maxPrice.set(Math.min(99, Math.max(value, this.minPrice()))); this.invalidateScan(); } }
  private invalidateScan(): void { this.scanId++; this.scanLoading.set(false); this.scanError.set(''); this.scanResult.set(null); }
  validPriceRange(): boolean { const a = this.minPrice(), b = this.maxPrice(); return Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b <= 99 && a <= b; }
  readonly scanLoading = signal(false); readonly scanError = signal(''); readonly scanResult = signal<ScanResult | null>(null);
  readonly marketGroups = computed(() => {
    const groups = new Map<string, { lead: Market; askCents: number; offers: Market[] }>();
    for (const offer of this.scanResult()?.markets ?? []) {
      const game = offer.eventTicker ?? (offer.gameStartAt ? JSON.stringify([offer.event, offer.gameStartAt]) : offer.ticker);
      const rawAsk = offer.novigQuote?.ask ?? (offer.side === 'YES' ? offer.yesAsk : offer.noAsk);
      const exactCents = rawAsk ? Number(rawAsk) * 100 : NaN;
      const askCents = Number.isFinite(exactCents) ? Number(exactCents.toFixed(4)) : offer.askCents;
      const key = game + ':' + askCents;
      const existing = groups.get(key);
      if (existing) existing.offers.push(offer);
      else groups.set(key, { lead: offer, askCents, offers: [offer] });
    }
    return [...groups.values()];
  });
  private scanId = 0;
  chooseTab(value: 'research' | 'markets'): void { if (value === 'research') this.soccerMarketLeague.set(null); this.tab.set(value); this.scanId++; this.scanLoading.set(false); this.scanError.set(''); this.scanResult.set(null); }
  chooseProvider(value: 'kalshi' | 'novig'): void { this.provider.set(value); this.scanId++; this.scanLoading.set(false); this.scanError.set(''); this.scanResult.set(null); }
  async scan(): Promise<void> {
    const league = this.marketLeague();
    const provider = this.provider();
    if (!league || (provider === 'novig' && league !== 'nba' && league !== 'nfl') || this.scanLoading() || !this.validPriceRange()) return;
    const id = ++this.scanId; this.scanLoading.set(true); this.scanError.set(''); this.scanResult.set(null);
    try {
      const response = await fetch('/api/markets/scan?provider=' + provider + '&league=' + encodeURIComponent(league) + '&min=' + this.minPrice() + '&max=' + this.maxPrice(), { method: 'POST', cache: 'no-store' });
      const body = await response.json() as ScanResult & { error?: string };
      if (!response.ok) throw new Error(body.error || 'Market scan unavailable');
      if (id === this.scanId && this.tab() === 'markets' && this.provider() === provider) this.scanResult.set(body);
    } catch(e) { if (id === this.scanId) this.scanError.set(e instanceof Error ? e.message : 'Scan unavailable'); }
    finally { if (id === this.scanId) this.scanLoading.set(false); }
  }
  readonly buildId = BUILD_ID;
  readonly leagueGroups: { label: string; leagues: LeagueOption[] }[] = [
    { label: 'Pro', leagues: [
      { id: 'nba', label: '🏀 NBA' }, { id: 'nfl', label: '🏈 NFL' }, { id: 'nhl', label: '🏒 NHL' },
      { id: 'mlb', label: '⚾ MLB' }, { id: 'wnba', label: '🏀 WNBA', women: true },
      { id: 'tennis-men', label: '🎾 Men’s Tennis' }, { id: 'tennis-women', label: '🎾 Women’s Tennis', women: true }
    ] },
    { label: 'College', leagues: [
      { id: 'ncaaf', label: '🏈 NCAA Football' }, { id: 'ncaam', label: '🏀 NCAA Basketball' },
      { id: 'ncaav', label: '🏐 Women’s College Volleyball', women: true }
    ] }
  ];
  readonly sport = signal<Sport>('nba');
  readonly scanLeague = computed<ScanLeague | null>(() => {
    const sport = this.sport();
    return sport === 'tennis-men' || sport === 'tennis-women' ? null : sport;
  });
  readonly isTennis = computed(() => this.scanLeague() === null);
  readonly tennisLabel = computed(() => this.sport() === 'tennis-women' ? 'Women’s Tennis' : 'Men’s Tennis');
  readonly teamLoading = signal(false);
  readonly teams = signal<Team[]>([]);
  readonly left = signal<string | number>(0); readonly right = signal<string | number>(0); readonly sample = signal(10);
  readonly nhlXg = signal<NhlXgComparison | null>(null); readonly nhlXgError = signal('');
  readonly loading = signal(false); readonly comparison = signal<Comparison | null>(null); readonly error = signal('');
  private requestId = 0;
  constructor() { void this.loadTeams(); }
  teamName(id: number | string): string { return this.teams().find(t => String(t.id) === String(id))?.full_name ?? 'Team'; }
  chooseSport(value: Sport): void {
    if (this.sport() === value && !this.soccerMarketLeague()) return;
    this.soccerMarketLeague.set(null);
    this.requestId++;
    this.invalidateScan();
    this.sport.set(value);
    this.teams.set([]);
    this.left.set(0);
    this.right.set(0);
    this.loading.set(false);
    this.teamLoading.set(false);
    this.comparison.set(null);
    this.nhlXg.set(null);
    this.nhlXgError.set('');
    this.error.set('');
    if (!this.isTennis()) void this.loadTeams();
  }
  async loadTeams(): Promise<void> {
    const selected = this.scanLeague(); if (!selected) return; const requestId = this.requestId; this.teamLoading.set(true);
    try {
      const response = await fetch(selected === 'nba' ? '/api/nba/teams' : '/api/leagues/' + selected + '/teams', { cache: 'no-store' });
      const body = await response.json() as { teams?: Team[]; message?: string };
      if (!response.ok) throw new Error(body.message || 'Unable to load NBA teams');
      if (requestId === this.requestId && selected === this.sport()) this.teams.set((body.teams || []).filter(t => t.id && t.full_name).sort((a,b) => a.full_name.localeCompare(b.full_name)));
    } catch(e) { if (requestId === this.requestId && selected === this.sport()) this.error.set(e instanceof Error ? e.message : 'Unable to load teams'); }
    finally { if (requestId === this.requestId) this.teamLoading.set(false); }
  }
  async run(): Promise<void> {
    if (this.isTennis() || !this.left() || !this.right() || String(this.left()) === String(this.right())) return;
    const id = ++this.requestId, a = this.left(), b = this.right(), n = this.sample();
    this.loading.set(true); this.error.set(''); this.comparison.set(null); this.nhlXg.set(null); this.nhlXgError.set('');
    try {
      const endpoint = this.sport() === 'nba' ? '/api/nba/compare' : '/api/leagues/' + this.sport() + '/compare';
      const response = await fetch(endpoint + '?left=' + encodeURIComponent(a) + '&right=' + encodeURIComponent(b) + '&sample=' + n, { cache: 'no-store' });
      const body = await response.json() as Comparison & { message?: string; error?: string };
      if (!response.ok) throw new Error(body.message || body.error || 'Comparison unavailable');
      if (id === this.requestId) this.comparison.set(body);
      if (this.sport() === 'nhl' && id === this.requestId) {
        const leftTeam = this.teams().find(t => String(t.id) === String(a));
        const rightTeam = this.teams().find(t => String(t.id) === String(b));
        if (!leftTeam?.abbreviation || !rightTeam?.abbreviation) this.nhlXgError.set('NHL team abbreviations missing from ESPN directory.');
        else {
          try {
            const xgResponse = await fetch('/api/nhl/xg-comparison?left=' + encodeURIComponent(leftTeam.abbreviation) + '&right=' + encodeURIComponent(rightTeam.abbreviation), { cache: 'no-store' });
            const xgBody = await xgResponse.json() as NhlXgComparison & { error?: string };
            if (!xgResponse.ok) throw new Error(xgBody.error || 'MoneyPuck unavailable');
            if (id === this.requestId) this.nhlXg.set(xgBody);
          } catch (e) { if (id === this.requestId) this.nhlXgError.set(e instanceof Error ? e.message : 'MoneyPuck unavailable'); }
        }
      }
    } catch(e) { if (id === this.requestId) this.error.set(e instanceof Error ? e.message : 'Unable to compare teams'); }
    finally { if (id === this.requestId) this.loading.set(false); }
  }
}

