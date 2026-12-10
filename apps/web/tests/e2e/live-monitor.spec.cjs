const {test,expect}=require('@playwright/test');
const base='http://127.0.0.1:4179';
test('retired monitor bookmark shows static retirement notice and working home link',async({page})=>{
 const calls=[];page.on('request',r=>{if(r.url().includes('/api/live-monitor'))calls.push(r.url());});
 const response=await page.goto(base+'/live-monitor.html');
 expect(response.status()).toBe(200);
 await expect(page.getByRole('heading',{name:'Live Monitor retired'})).toBeVisible();
 await expect(page.locator('script, input, form, button')).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Back to Sports Radar'})).toHaveAttribute('href','/');
 expect(calls).toEqual([]);
});
test('legacy Nations bookmark reaches retirement notice',async({page})=>{
 await page.goto(base+'/nations-live.html');
 await expect(page).toHaveURL(/\/live-monitor\.html$/);
 await expect(page.getByRole('heading',{name:'Live Monitor retired'})).toBeVisible();
});
test('retirement preserves existing local browser ticket records',async({page})=>{
 await page.goto(base+'/live-monitor.html');
 const keys=['iloreto:live-monitor-imports:v1','iloreto:live-monitor-removed:v1','iloreto:nba-monitor-removed:v1'];
 await page.evaluate(keys=>keys.forEach((key,i)=>localStorage.setItem(key,JSON.stringify([{fixture:i}]))),keys);
 await page.reload();
 expect(await page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),keys)).toEqual(keys.map((_,i)=>JSON.stringify([{fixture:i}])));
});
test('active portal navigation no longer advertises Live Monitor',async({page})=>{
 await page.goto(base+'/');
 const nav=page.getByRole('navigation',{name:'Workspaces'});
 await expect(nav.getByRole('button',{name:'Research',exact:true})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Market Scanner',exact:true})).toBeVisible();
 await expect(nav.getByText(/Live Monitor/i)).toHaveCount(0);
 await expect(page.locator('a[href="/live-monitor.html"]')).toHaveCount(0);
});
