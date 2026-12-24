const {test,expect}=require('@playwright/test');
test('Novig NBA manual scanner displays exact provider asks and disables unsupported leagues',async({page})=>{
 await page.route('**/api/nba/teams',route=>route.fulfill({json:{teams:[]}}));
 await page.route('**/api/markets/scan?**',async route=>{
   const url=new URL(route.request().url());
   expect(route.request().method()).toBe('POST');
   expect(url.searchParams.get('provider')).toBe('novig');
   expect(url.searchParams.get('league')).toBe('nba');
   await route.fulfill({json:{source:'Novig public API',scannedAt:'2026-12-21T19:00:00Z',markets:[
     {eventTicker:'event-id',espnGameId:'401910171',ticker:'market-id',event:'Dallas Mavericks @ Golden State Warriors',title:'Golden State Warriors wins · full game',side:'HOME',askCents:60.5,yesBid:null,yesAsk:null,noAsk:null,last:null,volume24h:null,novigQuote:{outcomeSide:'HOME',bid:'0.595',opposingBid:'0.395',ask:'0.605',askQuantity:10800,last:'0.58',allTimeVolume:49328,openInterest:42166,voids:'FMV'}}
   ],partialCoverage:false,note:'Fixture',pagesScanned:1,sportsEvents:1,scheduledGames:1}});
 });
 await page.goto('http://127.0.0.1:4179/');
 await page.getByRole('button',{name:'Market Scanner',exact:true}).click();
 await page.getByRole('button',{name:'Novig',exact:true}).click();
 await page.getByRole('button',{name:/Scan now/}).click();
 await expect(page.getByLabel('Ask price 60.5 cents')).toBeVisible();
 await expect(page.getByText('Golden State Warriors wins · full game',{exact:false})).toBeVisible();
 await expect(page.locator('.market-offer[href]')).toHaveCount(0);
 await page.getByRole('combobox',{name:'European soccer market league'}).selectOption('laliga');
 await expect(page.getByRole('button',{name:/Scan now/})).toBeDisabled();
 await page.getByRole('button',{name:'Kalshi',exact:true}).click();
 await expect(page.getByRole('button',{name:/Scan now/})).toBeEnabled();
});

test('Novig NFL scanner shows tie settlement and uses the NFL request, leaving hockey disabled',async({page})=>{
 await page.route('**/api/nba/teams',route=>route.fulfill({json:{teams:[]}}));
 await page.route('**/api/markets/scan?**',async route=>{
   const url=new URL(route.request().url());
   expect(url.searchParams.get('provider')).toBe('novig');
   expect(url.searchParams.get('league')).toBe('nfl');
   await route.fulfill({json:{source:'Novig public API',scannedAt:'2026-12-24T22:13:23Z',markets:[
     {eventTicker:'nfl-event',espnGameId:'401873155',ticker:'nfl-market',event:'New York Giants @ Detroit Lions',title:'Detroit Lions wins · full game',side:'HOME',askCents:72,yesBid:null,yesAsk:null,noAsk:null,last:null,volume24h:null,novigQuote:{outcomeSide:'HOME',bid:'0.715',opposingBid:'0.28',ask:'0.720',askQuantity:1453326,last:'0.72',allTimeVolume:null,openInterest:null,settlement:'NFL full-game winner (including overtime; final tie pays 0.500 per outcome)',voids:'FMV'}}
   ],partialCoverage:false,note:'Fixture',pagesScanned:1,sportsEvents:1,scheduledGames:1}});
 });
 await page.goto('http://127.0.0.1:4179/');
 await page.getByRole('button',{name:/NFL/}).click();
 await page.getByRole('button',{name:'Market Scanner',exact:true}).click();
 await page.getByRole('button',{name:'Novig',exact:true}).click();
 await expect(page.getByText(/a final tie settles each outcome at 0.500/)).toBeVisible();
 await page.getByRole('button',{name:/Scan now/}).click();
 await expect(page.getByLabel('Ask price 72 cents')).toBeVisible();
 await expect(page.getByText(/final tie pays 0.500 per outcome/)).toBeVisible();
 await page.getByRole('button',{name:/NHL/}).click();
 await expect(page.getByRole('button',{name:/Scan now/})).toBeDisabled();
});
