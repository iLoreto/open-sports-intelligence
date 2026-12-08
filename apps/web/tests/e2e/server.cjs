const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
// CI builds Angular before Playwright. Serve the actual built application and
// copied public assets, not just the three standalone monitor HTML fixtures.
const root=path.resolve(__dirname,'../../dist/web/browser');
if(!fs.existsSync(path.join(root,'index.html'))){
 console.error('Angular build missing. Run npm run build before Playwright.');
 process.exit(1);
}
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.map':'application/json'};
http.createServer((req,res)=>{
 let pathname;
 try{pathname=decodeURIComponent(new URL(req.url||'/', 'http://127.0.0.1:4179').pathname);}
 catch{res.writeHead(400);res.end('Bad Request');return;}
 if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end('Method Not Allowed');return;}
 // Tests intercept their API calls; unmocked calls must not silently return HTML.
 if(pathname.startsWith('/api/')||pathname==='/mcp'){res.writeHead(404,{'content-type':'application/json'});res.end(JSON.stringify({error:'Unmocked test API'}));return;}
 const file=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
 if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end('Forbidden');return;}
 fs.readFile(file,(error,body)=>{
  if(error){res.writeHead(404,{'content-type':'text/plain'});res.end('Not Found: '+pathname);return;}
  res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(req.method==='HEAD'?undefined:body);
 });
}).listen(4179,'127.0.0.1');
