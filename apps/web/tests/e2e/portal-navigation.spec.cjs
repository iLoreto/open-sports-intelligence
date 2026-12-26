const {test,expect}=require('@playwright/test');
const fs=require('node:fs'),path=require('node:path');
test('active portal navigation contains only supported workspaces',async({page})=>{
 await page.goto('http://127.0.0.1:4179/');
 const nav=page.getByRole('navigation',{name:'Workspaces'});
 await expect(nav.getByRole('button',{name:'Research',exact:true})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Market Scanner',exact:true})).toBeVisible();
 await expect(nav.getByText(/Live Monitor/i)).toHaveCount(0);
 await expect(page.locator('a[href="/live-monitor.html"]')).toHaveCount(0);
});
test('removed monitor pages are absent from the actual Angular build',()=>{
 const root=path.resolve(__dirname,'../../dist/web/browser');
 for(const file of ['live-monitor.html','nations-live.html','nba-momentum-monitor.html']){
  expect(fs.existsSync(path.join(root,file)),file).toBe(false);
 }
});
test('NHL basic comparison labels cached snapshot, renders missing counts and retains ESPN results on stale data',async({page})=>{
 const fetchedAt='2026-12-25T12:00:59.000Z';
 await page.route('**/api/nba/teams',route=>route.fulfill({json:{teams:[]}}));
 await page.route('**/api/leagues/nhl/teams',route=>route.fulfill({json:{teams:[
  {id:'1',full_name:'Boston Bruins',abbreviation:'BOS'},
  {id:'2',full_name:'New York Rangers',abbreviation:'NYR'}
 ]}}));
 const history={games:5,wins:3,losses:2,pointsFor:3,pointsAgainst:2,recent:[]};
 await page.route('**/api/leagues/nhl/compare?**',route=>route.fulfill({json:{source:'ESPN fixture',fetchedAt,sample:5,left:history,right:history,partial:false,note:'Historical fixture'}}));
 let stale=false;
 const row=abbreviation=>({abbreviation,games:20,xgShare:.6,xgf60:3,xga60:2,xgd60:1,highDangerFor:null,highDangerAgainst:2});
 await page.route('**/api/nhl/xg-comparison?**',async route=>{
  const q=new URL(route.request().url()).searchParams;
  expect(q.get('left')).toBe('BOS');expect(q.get('right')).toBe('NYR');
  return stale?route.fulfill({status:503,json:{error:'MoneyPuck snapshot is stale; wait for a successful provider refresh.',code:'STALE_SNAPSHOT'}}):
   route.fulfill({json:{source:'MoneyPuck cached season summary (5-on-5)',fetchedAt,harvestedAt:fetchedAt,season:2026,stale:false,left:row('BOS'),right:row('NYR'),note:'Cached fixture',attribution:'Data: MoneyPuck.com'}});
 });
 await page.goto('http://127.0.0.1:4179/');
 await page.getByRole('button',{name:/NHL/}).click();
 await page.getByLabel('Team A',{exact:true}).selectOption('1');
 await page.getByLabel('Team B',{exact:true}).selectOption('2');
 await page.getByRole('button',{name:'Basic comparison'}).click();
 await expect(page.getByText(/Data: MoneyPuck.com · Snapshot/)).toBeVisible();
 await expect(page.getByText('High-danger shots: — for / 2 against').first()).toBeVisible();
 stale=true;
 await page.getByRole('button',{name:'Basic comparison'}).click();
 await expect(page.getByText(/MoneyPuck xG unavailable: MoneyPuck snapshot is stale/)).toBeVisible();
 await expect(page.getByText(/ESPN fixture/)).toBeVisible();
 await expect(page.getByRole('heading',{name:'Five-on-five expected goals · MoneyPuck'})).toHaveCount(0);
});
