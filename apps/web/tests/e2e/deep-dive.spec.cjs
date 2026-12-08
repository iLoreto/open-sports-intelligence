const {test,expect}=require('@playwright/test');
const base='http://127.0.0.1:4179/';
const scan={source:'Fixture',scannedAt:'2026-12-08T20:00:00Z',partialCoverage:false,note:'Test fixture',pagesScanned:1,sportsEvents:1,scheduledGames:1,markets:[{eventTicker:'KXNBAGAME-FIXTURE',espnGameId:'123',ticker:'KXNBAGAME-FIXTURE-A',event:'Alpha vs Beta',title:'Alpha wins',side:'YES',askCents:60,yesAsk:'0.60',yesBid:null,noAsk:null,last:null,volume24h:null}]};
async function openScanner(page){
 await page.route('**/api/markets/scan?**',r=>r.fulfill({json:scan}));
 await page.goto(base);await page.getByRole('button',{name:'Market Scanner',exact:true}).click();await page.getByRole('button',{name:/Scan now/}).click();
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
 await page.route('**/api/games/deep-dive?**',r=>r.fulfill({json:{source:'ESPN',fetchedAt:'2026-12-08T20:00:00Z',eventDate:null,coverage:'partial',historyPartial:false,teams:[team('Alpha'),team('Beta')],headToHead:{sample:1,leftWins:1,rightWins:0,draws:0,meetings:[{date:'2026-12-01T00:00:00Z',scores:[100,90]}]},charts:[{id:'scoring',title:'Recent scoring per game',unit:'points',categories:['Alpha','Beta'],series:[{label:'Scored',values:[100,90]}]}],missing:['independent probability model'],notes:['Fixture report']}}));
 await openScanner(page);await page.getByRole('button',{name:'Deep Dive Alpha vs Beta'}).click();
 const dialog=page.locator('osi-deep-dive dialog');await expect(dialog.getByRole('heading',{name:'Recent scoring per game'})).toBeVisible();await expect(dialog.locator('.bar')).toHaveCount(2);
 await expect(dialog.getByRole('heading',{name:'Most Likely Winners'})).toBeVisible();await expect(dialog).toContainText('No verified forecast is available');
});
