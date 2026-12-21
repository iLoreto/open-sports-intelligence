const {test,expect}=require('@playwright/test');
test('European soccer selector scans shared API without altering the research league',async({page})=>{
 await page.route('**/api/nba/teams',route=>route.fulfill({json:{teams:[]}}));
 await page.route('**/api/markets/scan?**',async route=>{
   const url=new URL(route.request().url());
   expect(route.request().method()).toBe('POST');
   expect(url.searchParams.get('provider')).toBe('kalshi');
   expect(url.searchParams.get('league')).toBe('laliga');
   await route.fulfill({json:{source:'Kalshi public API',scannedAt:'2026-12-21T19:00:00Z',markets:[
     {eventTicker:'KXLALIGAGAME-FIXTURE',espnGameId:'654',ticker:'KXLALIGAGAME-FIXTURE-TIE',event:'Bilbao vs Real Betis',title:'Draw · regulation time',side:'YES',askCents:58,yesBid:'0.57',yesAsk:'0.58',noAsk:'0.43',last:'0.57',volume24h:null}
   ],partialCoverage:false,note:'Fixture',pagesScanned:1,sportsEvents:1,scheduledGames:1}});
 });
 await page.goto('http://127.0.0.1:4179/');
 await page.getByRole('button',{name:'Market Scanner',exact:true}).click();
 await page.getByRole('combobox',{name:'European soccer market league'}).selectOption('laliga');
 await page.getByRole('button',{name:/Scan now/}).click();
 await expect(page.getByText('Draw · regulation time',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Deep Dive Bilbao vs Real Betis'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Analyze Bilbao vs Real Betis'})).toHaveCount(0);
 await page.getByRole('button',{name:'Research',exact:true}).click();
 await expect(page.getByText('NBA / TEAM COMPARISON',{exact:true})).toBeVisible();
});
