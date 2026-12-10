const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
(async()=>{
 const assets=path.join(__dirname,'TD-Client/client');
 const server=http.createServer((req,res)=>{const p=req.url==='/'?'index.html':req.url.slice(1);if(!['index.html','app.js','styles.css','td-approved-logo.png'].includes(p))return res.writeHead(404).end();res.setHeader('Content-Type',p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':p.endsWith('.png')?'image/png':'text/html');res.end(fs.readFileSync(path.join(assets,p)));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{}),headless:true,args:['--no-sandbox']});
 try {
 const page=await browser.newPage();let activated=false,created=false,posts=0,errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/session',r=>r.fulfill({json:{licensing:{activated,requestCode:'TDR1.test',ownerPrepared:true},bootstrapRequired:!created,localLoginAvailable:true,user:null}}));
 await page.route('**/api/license/activate',async r=>{posts++;await new Promise(r=>setTimeout(r,150));activated=true;await r.fulfill({json:{activated:true}})});
 await page.route('**/auth/bootstrap',async r=>{posts++;await new Promise(r=>setTimeout(r,150));created=true;await r.fulfill({json:{id:'admin'}})});
 await page.goto('http://127.0.0.1:'+server.address().port);
 await page.locator('#activation-form textarea').fill('test-key');
 await page.locator('#activation-form button').click();
 await page.locator('#bootstrap').waitFor({state:'visible'});
 await page.locator('#bootstrap .inline-action-feedback').getByText('activated successfully',{exact:false}).waitFor();
 for(const [k,v] of Object.entries({setupKey:'test',id:'admin',name:'Test Admin',email:'a@example.test',password:'test-password-123',confirmPassword:'test-password-123'}))await page.locator('#bootstrap-form [name='+k+']').fill(v);
 await page.locator('#bootstrap-form button:not(.reveal-toggle)').click();
 await page.locator('#sign-in').waitFor({state:'visible'});
 await page.locator('#sign-in .inline-action-feedback').getByText('Administrator created successfully',{exact:false}).waitFor();
 assert.equal(posts,2);assert.deepEqual(errors,[]);
 await page.reload();await page.locator('#sign-in').waitFor({state:'visible'});
 assert.equal(await page.locator('#activation').isVisible(),false);
 console.log('PASS Chromium onboarding: activation and administrator confirmation, automatic progression, persisted session state, no browser exceptions');
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
