const {test,expect}=require('@playwright/test');
const base='http://127.0.0.1:4179/';
const assessment={version:'historical-lean-v1',status:'lean',favorite:'Alpha',favoriteId:'1',strength:'clear',probability:null,signals:[{label:'Recent 10-game result rate',left:0.8,right:0.3,unit:'rate',weight:0.4}],reasons:['Alpha has better recent form.'],risks:['Opponent strength is not modeled.']};

test.beforeEach(async({page})=>{
 await page.route('https://fonts.googleapis.com/**',r=>r.abort());
 await page.route('https://fonts.gstatic.com/**',r=>r.abort());
 await page.route('**/api/nba/teams',r=>r.fulfill({json:{teams:[{id:2,full_name:'Boston Celtics'},{id:10,full_name:'Golden State Warriors'}]}}));
});
async function openApp(page){
 const response=await page.goto(base,{waitUntil:'domcontentloaded'});
 expect(response?.status(),'E2E server must serve the built Angular index').toBe(200);
 await expect(page.getByRole('heading',{name:'Sports Research Workbench'})).toBeVisible();
}
const scan={source:'Fixture',scannedAt:'2026-12-08T20:00:00Z',partialCoverage:false,note:'Test fixture',pagesScanned:1,sportsEvents:1,scheduledGames:1,markets:[{eventTicker:'KXNBAGAME-FIXTURE',espnGameId:'123',ticker:'KXNBAGAME-FIXTURE-A',event:'Alpha vs Beta',title:'Alpha wins',side:'YES',askCents:60,yesAsk:'0.60',yesBid:null,noAsk:null,last:null,volume24h:null}]};
async function openScanner(page){
 await page.route('**/api/markets/scan?**',r=>r.fulfill({json:scan}));
 await openApp(page);await page.getByRole('button',{name:'Market Scanner',exact:true}).click();await page.getByRole('button',{name:/Scan now/}).click();
 await expect(page.getByRole('button',{name:'Analyze Alpha vs Beta'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Deep Dive Alpha vs Beta'})).toBeVisible();
}
test('Deep Dive is adjacent to Analyze and shows a truthful unavailable state',async({page})=>{
 await page.route('**/api/games/deep-dive?**',r=>r.fulfill({status:503,json:{error:'Verified ESPN deep-dive data temporarily unavailable'}}));
 await openScanner(page);
 await expect(page.locator('.market-matchup button')).toHaveCount(2);
 await page.getByRole('button',{name:'Deep Dive Alpha vs Beta'}).click();
 const dialog=page.locator('osi-deep-dive dialog');
 await expect(dialog).toBeVisible();
 await expect(dialog.getByRole('heading',{name:'Deep Dive not yet available'})).toBeVisible();
 await dialog.getByRole('button',{name:'Close'}).click();
 await expect(dialog).not.toBeVisible();
 await expect(page.getByRole('button',{name:'Analyze Alpha vs Beta'})).toBeVisible();
});
test('free public report renders comparative charts and honest final forecast section',async({page})=>{
 const summary={sample:1,wins:1,draws:0,losses:0,averageScored:100,averageAllowed:90};
 const team=name=>({name,standing:null,recent:[{date:'2026-12-01T00:00:00Z',opponent:'Opponent',scored:100,allowed:90,result:'W',venue:'home'}],injuries:[],last5:summary,last10:summary,recentHome:summary,recentAway:{...summary,sample:0,wins:0}});
 await page.route('**/api/games/deep-dive?**',r=>r.fulfill({json:{source:'ESPN',fetchedAt:'2026-12-08T20:00:00Z',eventDate:null,coverage:'partial',historyPartial:false,teams:[team('Alpha'),team('Beta')],headToHead:{sample:1,leftWins:1,rightWins:0,draws:0,meetings:[{date:'2026-12-01T00:00:00Z',scores:[100,90]}]},charts:[{id:'scoring',title:'Recent scoring per game',unit:'points',categories:['Alpha','Beta'],series:[{label:'Scored',values:[100,90]}]}],assessment,missing:['independent probability model'],notes:['Fixture report']}}));
 await openScanner(page);await page.getByRole('button',{name:'Deep Dive Alpha vs Beta'}).click();
 const dialog=page.locator('osi-deep-dive dialog');await expect(dialog.getByRole('heading',{name:'Recent scoring per game'})).toBeVisible();await expect(dialog.locator('.bar')).toHaveCount(2);
 await expect(dialog.getByRole('heading',{name:'Most Likely Winners'})).toBeVisible();await expect(dialog.locator('.forecast').getByRole('heading',{name:'Alpha',exact:true})).toBeVisible();await expect(dialog.locator('.forecast')).toContainText('Alpha has better recent form.');await expect(dialog.locator('.forecast')).toContainText('not a calibrated win probability');
});

test('Research tab runs the shared free Deep Dive for two selected teams and sample',async({page})=>{
 const summary={sample:20,wins:12,draws:0,losses:8,averageScored:110,averageAllowed:100};
 const team=name=>({name,standing:null,recent:[],injuries:[],last5:{...summary,sample:5,wins:3,losses:2},last10:{...summary,sample:10,wins:6,losses:4},selected:summary,recentHome:summary,recentAway:{...summary,sample:0,wins:0}});
 let requests=0;
 await page.route('**/api/teams/deep-dive?**',r=>{
  requests++;const q=new URL(r.request().url()).searchParams;
  expect(q.get('league')).toBe('nba');expect(q.get('left')).toBe('2');expect(q.get('right')).toBe('10');expect(q.get('sample')).toBe('20');
  return r.fulfill({json:{source:'ESPN',requestedSample:20,fetchedAt:'2026-12-08T20:00:00Z',eventDate:null,coverage:'partial',historyPartial:false,teams:[team('Boston Celtics'),team('Golden State Warriors')],headToHead:{sample:0,leftWins:0,rightWins:0,draws:0,meetings:[]},charts:[{id:'scoring',title:'Recent scoring per game',unit:'points',categories:['Boston Celtics','Golden State Warriors'],series:[{label:'Scored',values:[110,110]}]}],assessment:{...assessment,favorite:'Boston Celtics',reasons:['Boston has better recent form.']},missing:['independent probability model'],notes:['Historical comparison']}});
 });
 await openApp(page);
 const teamA=page.getByRole('combobox',{name:'Team A',exact:true});
 const teamB=page.getByRole('combobox',{name:'Team B',exact:true});
 const sampleSelect=page.getByRole('combobox',{name:'Completed games to compare',exact:true});
 await expect(teamA).toBeVisible();
 await expect(teamB).toBeVisible();
 await expect(teamA.locator('option[value="2"]')).toHaveText('Boston Celtics');
 await expect(teamB.locator('option[value="10"]')).toHaveText('Golden State Warriors');
 await teamA.selectOption('2');
 await teamB.selectOption('10');
 await sampleSelect.selectOption('20');
 await expect(teamA).toHaveValue('2');
 await expect(teamB).toHaveValue('10');
 await expect(sampleSelect).toHaveValue('20');
 await page.getByRole('button',{name:/Run Deep Dive/}).click();
 const dialog=page.locator('osi-deep-dive dialog');
 await expect(dialog.getByRole('heading',{name:'Boston Celtics vs Golden State Warriors'})).toBeVisible();
 await expect(dialog.getByRole('heading',{name:'Last 20 · 20 games'})).toHaveCount(2);
 await expect(dialog.getByRole('heading',{name:'Recent scoring per game'})).toBeVisible();
 await expect(dialog.getByRole('heading',{name:'Most Likely Winners'})).toBeVisible();
 await expect(dialog.locator('.forecast').getByRole('heading',{name:'Boston Celtics',exact:true})).toBeVisible();
 expect(requests).toBe(1);
 await dialog.getByRole('button',{name:'Close'}).click();
 await expect(page.getByRole('button',{name:'Basic comparison'})).toBeVisible();
});

test('Deep Dive retries a browser syntax failure with an absolute same-origin URL',async({page})=>{
 await page.addInitScript(()=>{
  const original=window.fetch.bind(window);let failed=false;
  window.fetch=(input,init)=>{
   if(String(input).includes('/api/games/deep-dive?')&&!failed){
    failed=true;
    return Promise.reject(new DOMException('The string did not match the expected pattern.','SyntaxError'));
   }
   return original(input,init);
  };
 });
 let calls=0;
 await page.route('**/api/games/deep-dive?**',r=>{
  calls++;const url=new URL(r.request().url());
  expect(url.origin).toBe(new URL(base).origin);
  expect(url.searchParams.get('game')).toBe('123');
  return r.fulfill({status:503,json:{error:'Verified ESPN deep-dive data temporarily unavailable'}});
 });
 await openScanner(page);
 await page.getByRole('button',{name:'Deep Dive Alpha vs Beta'}).click();
 await expect(page.locator('osi-deep-dive dialog')).toContainText('Verified ESPN deep-dive data temporarily unavailable');
 expect(calls).toBe(1);
});
test('Deep Dive identifies malformed HTTP responses',async({page})=>{
 await page.route('**/api/games/deep-dive?**',r=>r.fulfill({status:502,contentType:'text/html',body:'Bad gateway'}));
 await openScanner(page);
 await page.getByRole('button',{name:'Deep Dive Alpha vs Beta'}).click();
 await expect(page.locator('osi-deep-dive dialog')).toContainText('Deep Dive returned an invalid response (HTTP 502)');
});
