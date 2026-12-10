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
