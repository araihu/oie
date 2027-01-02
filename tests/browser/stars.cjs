const assert=require('node:assert/strict');const http=require('node:http'),path=require('node:path'),fs=require('node:fs/promises');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createHash}=require('node:crypto'),{deflateSync}=require('node:zlib');const {chromium}=require('playwright');
const id=n=>'019a5df0-0000-7000-8000-'+String(n).padStart(12,'0');
function thumbnail(color,width=8,height=8){
 const crc=buffer=>{let value=0xffffffff;for(const b of buffer){value^=b;for(let n=0;n<8;n++)value=(value>>>1)^((value&1)?0xedb88320:0)}return(value^0xffffffff)>>>0};
 const chunk=(type,data)=>{const name=Buffer.from(type),size=Buffer.alloc(4),sum=Buffer.alloc(4);size.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([size,name,data,sum])};
 const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
 const stride=1+width*4,pixels=Buffer.alloc(height*stride);for(let y=0;y<height;y++)for(let x=0;x<width;x++)Buffer.from([...color,255]).copy(pixels,y*stride+1+x*4);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
(async()=>{
 const engine=id(1),account=id(2),chat=id(3),revision=id(4),streams=new Set(),ops=new Map();
 const bytes=thumbnail([18,170,120],256,144),hash=createHash('sha256').update(bytes).digest('hex');
 const messages=[0,1,2].map((n)=>({id:id(100+n),revisionId:revision,accountId:account,conversationId:chat,sender:{id:n===2?account:id(9),displayName:n===2?'Alice':'Bob'},originalText:n===0?'**Keep** exact source\r\n':n===1?'https://images.example.test/one.png\nhttps://images.example.test/two.png':'https://images.example.test/three.png',createdAt:new Date(Date.UTC(2026,10,8,12,n)).toISOString(),isOwn:n===2,sendState:n===2?'submitted':'received'}));
 const previews=[0,1,2].map(n=>({id:id(300+n),revisionId:revision,accountId:account,conversationId:chat,messageId:n<2?messages[1].id:messages[2].id,url:'https://images.example.test/photo'+n+'.png',kind:'image',state:'ready',downloadState:'ready',imageHash:hash,fileHash:hash,fileMimeType:'image/png',fileSize:bytes.length,title:'photo'+n+'.png',updatedAt:'2026-11-08T12:00:00Z'}));
 // Additional identities exercise compact/plain and tall card bubbles without
 // changing the original three sources used by conflict and viewer assertions.
 const extra=[{text:'A received separator',own:false},{text:'OK',own:true},{text:'Grouped own text',own:true},{text:'https://articles.example.test/long-card',own:false},{text:'OK',own:false}];
 for(const [n,item]of extra.entries())messages.push({id:id(103+n),revisionId:revision,accountId:account,conversationId:chat,sender:{id:item.own?account:id(9),displayName:item.own?'Alice':'Bob'},originalText:item.text,createdAt:new Date(Date.UTC(2026,10,8,12,3+n)).toISOString(),isOwn:item.own,sendState:item.own?'submitted':'received'});
 previews.push({id:id(303),revisionId:revision,accountId:account,conversationId:chat,messageId:messages[6].id,url:messages[6].originalText,kind:'link',state:'ready',downloadState:'not_downloaded',imageHash:hash,title:'A tall article card with a long localized-looking title',description:'Description text remains readable beside the message action. '.repeat(5),siteName:'Fixture articles',updatedAt:'2026-11-08T12:00:00Z'});
 const stars=new Map(messages.map(m=>[m.id,{messageId:m.id,accountId:account,conversationId:chat,starred:false,revisionId:null,updatedAt:null}]));
 const state={seq:0,effects:0,puts:[],provider:0,batchUnavailable:false};
 const emit=(type,payload)=>{state.seq++;for(const s of streams)s.write(`id: ${engine}:${state.seq}\nevent: ${type}\ndata: ${JSON.stringify({type,...payload})}\n\n`)};
 const api=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://fixture');res.setHeader('Content-Type','application/json');const send=(code,data)=>{res.statusCode=code;res.end(JSON.stringify(data))};let raw='';for await(const chunk of req)raw+=chunk;let input={};try{if(raw)input=JSON.parse(raw)}catch{return send(400,{code:'invalid_request'})}
  if(u.pathname==='/api/v1/engine')return send(200,{id:engine,role:'hosted',apiVersion:'0.6.0',eventCursor:engine+':'+state.seq});
  if(u.pathname==='/api/v1/accounts')return send(200,{items:[{id:account,revisionId:revision,address:'alice@fixture',label:'Alice',protocol:'xmpp',createdAt:'2026-11-08T12:00:00Z',connectionState:'connected'}]});
  if(u.pathname.endsWith('/avatars'))return send(200,{items:[]});
  if(u.pathname.endsWith('/connection'))return send(200,{accountId:account,state:'connected',updatedAt:'2026-11-08T12:00:00Z'});
  if(u.pathname.endsWith('/history'))return send(200,{accountId:account,state:'complete',retainedMessages:messages.length,conversations:1,updatedAt:'2026-11-08T12:00:00Z'});
  const c={id:chat,revisionId:revision,accountId:account,kind:'direct',address:'bob@fixture',title:'Bob',lastMessage:'Image',updatedAt:'2026-11-08T12:00:00Z',unreadCount:0,archived:false,favorite:false};
  if(u.pathname==='/api/v1/conversations')return send(200,{items:[c]});if(u.pathname===`/api/v1/conversations/${chat}`)return send(200,c);
  if(u.pathname.endsWith('/message-stars')){if(state.batchUnavailable)return send(503,{code:'unavailable',status:503});return send(200,{items:u.searchParams.getAll('messageId').map(value=>stars.get(value))})}
  if(u.pathname.endsWith('/messages')){if(req.method!=='GET'){state.provider++;return send(500,{code:'unexpected_send'})}return send(200,{items:[...messages].reverse()})}
  if(u.pathname.endsWith('/context')){
   const target=messages.find(m=>u.pathname==='/api/v1/conversations/'+chat+'/messages/'+m.id+'/context');
   return target?send(200,{items:[target],targetId:target.id,hasOlder:false,hasNewer:false}):send(404,{});
  }
  if(u.pathname.endsWith('/previews'))return send(200,{items:previews});
  if(req.method==='POST'&&u.pathname.endsWith('/download')){
   const retained=previews.find(preview=>preview.kind==='image'&&u.pathname===`/api/v1/previews/${preview.id}/download`);
   if(retained){
    assert.match(req.headers['x-oie-download-device'],/^[0-9a-f-]{36}$/);
    return send(200,retained);
   }
  }
  if(u.pathname.startsWith('/api/v1/media/')){res.setHeader('Content-Type','image/png');res.end(bytes);return}
  if(u.pathname.startsWith('/api/v1/operations/')){const operation=ops.get(u.pathname.split('/').at(-1));return operation?send(200,{id:operation.key,kind:'set_message_star',resourceId:operation.snapshot.messageId,status:'succeeded',createdAt:'2026-11-08T12:00:00Z'}):send(404,{code:'not_found'})}
  const match=u.pathname.match(/^\/api\/v1\/messages\/([^/]+)\/star$/);
  if(match){const current=stars.get(match[1]);if(req.method==='GET')return send(200,current);
   assert.equal(req.method,'PUT');const key=req.headers['idempotency-key'];state.puts.push({key,body:JSON.stringify(input),messageId:current.messageId});const replay=ops.get(key);
   if(replay)return replay.body===JSON.stringify(input)?send(200,replay.snapshot):send(409,{code:'idempotency_conflict',status:409});
   if(input.expectedRevisionId!==current.revisionId)return send(409,{code:'state_conflict',status:409,currentStar:current});
   const snapshot={...current,starred:input.starred,revisionId:id(500+state.effects),updatedAt:new Date().toISOString()};state.effects++;stars.set(current.messageId,snapshot);ops.set(key,{key,body:JSON.stringify(input),snapshot});emit('message.star_changed',{star:snapshot});return send(200,snapshot);
  }
  if(u.pathname==='/api/v1/events'){res.setHeader('Content-Type','text/event-stream');res.write(': ready\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return}
  send(404,{code:'not_found',status:404});
 });api.listen(0,'127.0.0.1');await once(api,'listening');const allocation=http.createServer();allocation.listen(0,'127.0.0.1');await once(allocation,'listening');const port=allocation.address().port;await new Promise(r=>allocation.close(r));
 const child=spawn(process.env.OIE_WEB_BINARY||path.resolve(__dirname,'../../bin/oie-stars-ui'),['--role','bff','--listen','127.0.0.1:'+port,'--engine-url','http://127.0.0.1:'+api.address().port],{stdio:['ignore','ignore','pipe']});
 const base='http://127.0.0.1:'+port,browser=await chromium.launch({headless:true}),errors=[],external=[],findings=[];
 const until=async(fn,label)=>{for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('Timed out: '+label)};
 const menu=(page,id)=>page.locator(`[data-message-menu-trigger="${id}"]`),star=(page,id)=>page.locator('#star-message-'+id);
 const sourceRow=(page,id)=>page.locator('[data-message-id="'+id+'"]');
 const openMenu=async(page,id)=>{
  if(await menu(page,id).getAttribute('aria-expanded')!=='true')await menu(page,id).click();
  await star(page,id).waitFor({state:'visible'});
 };
 const clickStar=async(page,id)=>{await openMenu(page,id);await star(page,id).click();await star(page,id).waitFor({state:'detached'});};
 const pressed=(page,id,value)=>until(async()=>await sourceRow(page,id).getAttribute('data-starred')===String(value),'settled star state '+value);
 try{
  await until(async()=>{try{return(await fetch(base)).ok}catch{return false}},'BFF startup');
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'en',timezoneId:'America/Sao_Paulo'});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==base){external.push(route.request().url());route.abort()}else route.continue()});
  await context.addInitScript(()=>{window.copied=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}})});
  const a=await context.newPage(),b=await context.newPage();for(const page of [a,b])page.on('pageerror',e=>errors.push(e.message));
  await b.route('**/ui/events*',route=>route.abort());await b.route('**/ui/refresh*',route=>route.abort());const url=`${base}/?chat=${chat}&account=${account}&lang=en&theme=dark`;await a.goto(url);await b.goto(url);
  const first=messages[0].id;
  const recovery=await context.newPage();
  await recovery.route('**/ui/refresh*',route=>route.abort());
  state.batchUnavailable=true;
  await recovery.goto(url);
  assert.equal(await recovery.locator('#oie-star-data').getAttribute('data-known'),'false');
  state.batchUnavailable=false;
  await openMenu(recovery,first);
  assert.equal(await star(recovery,first).getAttribute('aria-label'),'Star message');
  await recovery.keyboard.press('Escape');
  await star(recovery,first).waitFor({state:'detached'});
  const requested=Promise.withResolvers(),releaseMenu=Promise.withResolvers();
  await recovery.route('**/ui/message-menu?*',async route=>{
   const response=await route.fetch();
   requested.resolve(route.request().url());
   await releaseMenu.promise;
   await route.fulfill({response});
  });
  await menu(recovery,first).click();
  await requested.promise;
  const originalStar=stars.get(first);
  stars.set(first,{...originalStar,starred:true,revisionId:id(790),updatedAt:'2026-11-08T12:05:00Z'});
  const readStart=await recovery.evaluate(()=>performance.now());
  const fresh=await context.request.get(base+'/ui/refresh?chat='+chat+'&lang=en');
  assert.equal(fresh.status(),200);
  await recovery.evaluate(({html,startedAt})=>{
   const page=new DOMParser().parseFromString(html,'text/html');
   document.dispatchEvent(new CustomEvent('oie:stars-refresh',{detail:{page,generation:0,startedAt}}));
  },{html:await fresh.text(),startedAt:readStart});
  releaseMenu.resolve();
  await star(recovery,first).waitFor({state:'visible'});
  assert.equal(await star(recovery,first).getAttribute('aria-label'),'Unstar message');
  stars.set(first,originalStar);
  await recovery.close();
  const panels=a.locator('[data-message-menu-slot] [role="menu"]');
  assert.equal(await panels.count(),0);
  assert.equal(await a.locator('[data-message-menu-slot][data-menu-url]').count(),0);
  const menuURL=new URL(await requested.promise);
  for(const [field,value,status] of [['messageId','invalid',400],['accountId',id(999),404],['engineId',id(999),409],['messageId',id(999),404]]){
   const url=new URL(menuURL);url.searchParams.set(field,value);
   assert.equal((await context.request.get(url.href)).status(),status);
  }
  await menu(a,first).focus();
  assert.equal(await panels.count(),0);
  await a.keyboard.press('ArrowDown');
  await panels.waitFor({state:'visible'});
  assert.equal(await panels.count(),1);
  await a.keyboard.press('Escape');
  await panels.waitFor({state:'detached'});
  assert(await menu(a,first).evaluate(node=>node===document.activeElement));
  // A slow menu must not displace the selection or steal its keyboard focus.
  let release;
  const hold=new Promise(resolve=>{release=resolve});
  const slow=a.waitForRequest(req=>req.url()===menuURL.href);
  await a.route(menuURL.href,async route=>{
   const response=await route.fetch();await hold;await route.fulfill({response});
  });
  await menu(a,first).press('Enter');await slow;
  const second=messages[1].id;
  await menu(a,second).click();await star(a,second).waitFor({state:'visible'});
  release();await a.unrouteAll({behavior:'wait'});
  assert.equal(await panels.count(),1);
  assert.equal(await menu(a,second).getAttribute('aria-expanded'),'true');
  assert.equal(await a.locator('#star-message-'+first).count(),0);
  await a.keyboard.press('Escape');await panels.waitFor({state:'detached'});
  // A disconnected browser can copy the original and retry just the menu.
  await context.setOffline(true);
  await menu(a,first).click();
  await a.locator('#retry-menu-'+first).waitFor({state:'visible'});
  await a.locator('#copy-message-'+first).click();
  await until(async()=>await a.evaluate(()=>copied.length)===1,'offline copy completed');
  assert.equal(await a.evaluate(()=>copied.pop()),messages[0].originalText);
  await panels.waitFor({state:'detached'});
  await context.setOffline(false);
  // Live updates can refresh an open menu. Keep the simulated outage active
  // until the user actually activates Retry, including during its transition.
  await a.route('**/ui/message-menu?*',async route=>{
   if(await a.evaluate(()=>window.menuRetryClicked))return route.continue();
   return route.fulfill({status:503});
  });
  await menu(a,first).click();const retry=a.locator('#retry-menu-'+first);
  await retry.waitFor({state:'visible'});
  await retry.evaluate(button=>button.addEventListener('click',()=>{window.menuRetryClicked=true},{capture:true,once:true}));
  await retry.click();await star(a,first).waitFor({state:'visible'});
  await a.unroute('**/ui/message-menu?*');
  await a.keyboard.press('Escape');await panels.waitFor({state:'detached'});
  await openMenu(b,first);
  await clickStar(a,first);await pressed(a,first,true);assert.equal(state.effects,1);
  await clickStar(b,first);await pressed(b,first,true);assert.equal(state.effects,1);assert((await b.locator('#oie-star-status').textContent()).includes('changed elsewhere'));
  await b.unroute('**/ui/events*');await b.unroute('**/ui/refresh*');await b.reload();await until(()=>streams.size===2,'two live tabs');await clickStar(b,first);await pressed(a,first,false);await pressed(b,first,false);assert.equal(state.effects,2);
  findings.push('Two tabs use independent intents; stale revision conflicts do not retry or change provider/content state, then authoritative SSE refetch converges both');
  let dropped=false;await a.route('**/ui/messages/star',async route=>{if(!dropped){dropped=true;await route.fetch();await route.abort('connectionreset')}else route.continue()});
  await clickStar(a,first);await openMenu(a,first);await until(async()=>await star(a,first).getAttribute('aria-label')==='Retry star change','lost response retry');assert.equal(state.effects,3);const pendingKey=state.puts.at(-1).key,pendingBody=state.puts.at(-1).body,oldSnapshot={...stars.get(first)};
  await clickStar(b,first);await pressed(b,first,false);assert.equal(state.effects,4);await a.reload();await openMenu(a,first);assert.equal(await star(a,first).getAttribute('aria-label'),'Retry star change');await clickStar(a,first);await openMenu(a,first);await until(async()=>await star(a,first).getAttribute('aria-label')==='Star message','replay resolved');await pressed(a,first,false);assert.equal(state.effects,4);assert.equal(state.puts.at(-1).key,pendingKey);assert.equal(state.puts.at(-1).body,pendingBody);
  findings.push('Lost accepted response retains operation key/body across reload; retry replays its historical receipt but GET displays the newer unstar without another effect');
  await a.keyboard.press('Escape');await panels.waitFor({state:'detached'});
  await a.evaluate(id=>{window.starValues=[];new MutationObserver(()=>starValues.push(document.querySelector('[data-message-id="'+id+'"]').dataset.starred)).observe(document.querySelector('[data-message-id="'+id+'"]'),{attributes:true,attributeFilter:['data-starred']})},first);emit('message.star_changed',{star:oldSnapshot});await a.waitForTimeout(500);assert((await a.evaluate(()=>starValues)).every(value=>value==='false'));await pressed(a,first,false);
  const draft='Keep source draft while stars change';await a.locator('#message-composer').fill(draft);await a.locator('#message-composer').focus();await clickStar(b,first);await pressed(a,first,true);assert.equal(await a.locator('#message-composer').inputValue(),draft);assert(await a.locator('#message-composer').evaluate(el=>document.activeElement===el));
  findings.push('A delayed old star event never re-stars a newer unstar; refetch and remote changes preserve composer text/focus');
  await menu(a,first).focus();await a.keyboard.press('Enter');await until(async()=>await a.locator('#copy-message-'+first).evaluate(el=>document.activeElement===el),'keyboard copy focus');await star(a,first).waitFor({state:'visible'});await a.keyboard.press('ArrowDown');await until(async()=>await star(a,first).evaluate(el=>document.activeElement===el),'keyboard star focus');await a.keyboard.press('Escape');await until(async()=>await menu(a,first).evaluate(el=>document.activeElement===el),'menu escape restores trigger');
  await menu(a,first).click();await a.locator('#copy-message-'+first).click();await until(async()=>await a.evaluate(()=>copied.length)===1,'source copied');assert.equal(await a.evaluate(()=>copied[0]),messages[0].originalText);
  findings.push('Public chevron menu supports Enter/arrow keys/Escape and exact original-source Copy');
  const inlineID=messages[4].id,indicator=a.locator(`[data-message-bubble="${inlineID}"] [data-message-star-indicator]`),beforeInline=state.effects;
  assert.equal(await indicator.count(),0,'unstarred messages have no inactive badge');
  await clickStar(a,inlineID);await pressed(a,inlineID,true);await indicator.waitFor({state:'visible'});assert.equal(state.effects,beforeInline+1);assert.equal(await indicator.getAttribute('aria-label'),'Starred message');
  assert.equal(await indicator.evaluate(node=>node.tagName),'SPAN');assert.equal(await indicator.getAttribute('data-star-message'),null);assert.equal(await indicator.getAttribute('tabindex'),null);
  const stamp=await indicator.evaluate(node=>{const time=node.nextElementSibling,a=node.getBoundingClientRect(),b=time.getBoundingClientRect();return {time:time.matches('time[data-message-time]'),gap:b.left-a.right,aligned:Math.abs((a.top+a.bottom)-(b.top+b.bottom))/2<3}});assert(stamp.time&&stamp.gap>=0&&stamp.gap<=8&&stamp.aligned);
  await indicator.evaluate(node=>node.dispatchEvent(new MouseEvent('click',{bubbles:true})));await a.waitForTimeout(120);assert.equal(state.effects,beforeInline+1,'passive star must not mutate the source');
  await clickStar(a,inlineID);await pressed(a,inlineID,false);await indicator.waitFor({state:'hidden'});assert.equal(state.effects,beforeInline+2);
  await clickStar(a,inlineID);await pressed(a,inlineID,true);await indicator.waitFor({state:'visible'});assert.equal(state.effects,beforeInline+3);assert.equal(await a.locator('#message-composer').inputValue(),draft);
  findings.push('Only the chevron menu changes the source star; the passive indicator tracks state next to the message time without direct action or keyboard focus');
  if(process.env.OIE_STAR_FOCUSED){
   for(const locale of ['en','pt-BR']){
    const device=await browser.newContext({viewport:{width:390,height:844},locale,hasTouch:true,isMobile:true,reducedMotion:'reduce'}),p=await device.newPage();p.on('pageerror',e=>errors.push(e.message));
    await p.goto(`${base}/?chat=${chat}&lang=${locale}&theme=dark`);await until(async()=>await p.locator('[data-message-bubble]').count()===messages.length,'message stamps ready');
    const target=p.locator(`[data-message-bubble="${inlineID}"]`),badge=target.locator('[data-message-star-indicator]');await badge.waitFor({state:'visible'});
    assert.equal(await badge.getAttribute('aria-label'),locale==='en'?'Starred message':'Mensagem com estrela');assert.equal(await target.locator('button[data-message-star-indicator]').count(),0);
    assert.equal(await p.locator('[data-message-time]').count(),messages.length);
    const geometry=await target.evaluate(node=>{const indicator=node.querySelector('[data-message-star-indicator]'),time=node.querySelector('[data-message-time]'),i=indicator.getBoundingClientRect(),t=time.getBoundingClientRect(),b=node.parentElement.getBoundingClientRect();return {adjacent:t.left-i.right>=0&&t.left-i.right<=8,inside:i.left>=b.left&&t.right<=b.right&&t.bottom<=b.bottom,passive:indicator.tagName==='SPAN'&&!indicator.hasAttribute('tabindex')&&!indicator.hasAttribute('data-star-message')}});assert(geometry.adjacent&&geometry.inside&&geometry.passive,JSON.stringify(geometry));
    await p.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});const audit=await p.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa']}}));assert.deepEqual(audit.violations.map(v=>v.id),[]);await device.close();
   }
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log('PASS: read-only timestamp stars, menu-only toggles, no click effect, EN/PT touch layout and accessibility, original draft preserved');return;
  }
  const media=messages[1].id;await a.locator(`[data-preview-id="${previews[0].id}"] [data-preview-expand]`).first().click();await a.locator('#oie-image-viewer').waitFor({state:'visible'});await until(async()=>await a.locator('.oie-viewer-sender strong').textContent()==='Bob','actual source sender');assert((await a.locator('[data-viewer-date]').textContent()).includes('9:01'));assert.equal(await a.locator('.oie-viewer-header [data-star-message]').getAttribute('data-star-message'),media);
  const viewerStar=a.locator('.oie-viewer-header [data-star-message]');await viewerStar.click();await until(async()=>await viewerStar.getAttribute('aria-pressed')==='true','viewer star');assert.equal(stars.get(media).starred,true);assert.equal(await a.locator('#star-message-'+media).count(),0);assert.equal(await a.locator(`[data-message-id="${media}"] [data-image-menu-trigger]`).count(),2);
  await a.locator('#oie-image-viewer [data-viewer-action=close]').click();await a.locator(`[data-preview-id="${previews[1].id}"] [data-preview-expand]`).first().click();await until(async()=>await viewerStar.getAttribute('aria-pressed')==='true','second image shares source star');assert.equal(await a.locator('.oie-viewer-sender strong').textContent(),'Bob');assert.equal(await a.locator('.oie-image-integrity').count(),0);await a.locator('#oie-image-viewer [data-viewer-action=close]').click();
  const single=messages[2].id;assert.equal(await a.locator(`[data-message-id="${single}"] [data-image-menu-trigger]`).count(),0);await menu(a,single).click();const downloadPromise=a.waitForEvent('download');await a.locator('#save-preview-'+previews[2].id).click();const download=await downloadPromise;assert.equal(download.suggestedFilename(),'photo2.png');assert.deepEqual(await fs.readFile(await download.path()),bytes);
  findings.push('Compact source header uses actual sender/device time and shared star across images; one-image messages have one menu with cached same-origin Save, multiple images have scoped actions');
  const mobileContext=await browser.newContext({viewport:{width:390,height:844},locale:'pt-BR',timezoneId:'America/Sao_Paulo',hasTouch:true,isMobile:true});await mobileContext.addInitScript(()=>{for(const name of ['getItem','setItem','removeItem'])Object.defineProperty(Storage.prototype,name,{configurable:true,value(){throw new DOMException('Denied','SecurityError')}})});const mobile=await mobileContext.newPage();mobile.on('pageerror',e=>errors.push(e.message));await mobile.goto(`${base}/?chat=${chat}&lang=pt-BR&theme=dark`);assert.equal(await menu(mobile,single).evaluate(el=>getComputedStyle(el).opacity),'1');await clickStar(mobile,single);await pressed(mobile,single,true);assert(await mobile.locator('#oie-star-storage-warning').isVisible());await mobile.locator(`[data-preview-id="${previews[2].id}"] [data-preview-expand]`).first().click();await mobile.locator('#oie-image-viewer').waitFor({state:'visible'});assert.equal(await mobile.locator('.oie-viewer-sender strong').textContent(),'Alice');const header=await mobile.locator('.oie-viewer-header').boundingBox();assert(header.width<=390&&header.height<=75);await mobile.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});const accessibility=await mobile.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa']}}));assert.deepEqual(accessibility.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[]);
  const mobileInline=mobile.locator(`[data-message-bubble="${single}"] [data-message-star-indicator]`);assert.equal(await mobileInline.evaluate(node=>node.tagName),'SPAN');assert.equal(await mobileInline.getAttribute('aria-label'),'Mensagem com estrela');
  findings.push('Denied storage keeps explicit stars usable in memory; touch menus remain actionable and in-bubble stars remain passive and narrow pt-BR source header passes accessibility');
  // Observe the painted public ChatBubble ancestor, rather than moving its
  // private markup through CSS. Text ranges detect real glyph overlap.
  const geometry=[];const cases=[['received-header',messages[0]],['received-grouped-images',messages[1]],['own-image',messages[2]],['own-short',messages[4]],['own-grouped-short',messages[5]],['received-link',messages[6]],['received-grouped-short',messages[7]]];
  for(const width of [1440,818,390])for(const mode of ['light','dark']){
   const ctx=await browser.newContext({viewport:{width,height:1000},locale:'en',hasTouch:width===390,isMobile:width===390});await ctx.route('**/*',route=>{if(new URL(route.request().url()).origin!==base){external.push(route.request().url());route.abort()}else route.continue()});const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(`${base}/?chat=${chat}&lang=en&theme=${mode}`);await until(async()=>await p.locator('[data-message-bubble]').count()===messages.length,'public message body wrappers');
   for(const [name,message]of cases){
    const row=p.locator('#message-timeline > [data-message-id="'+message.id+'"]'),trigger=menu(p,message.id);await row.scrollIntoViewIfNeeded();if(width!==390)await row.hover();
    const box=await trigger.evaluate(button=>{
     const scope=button.closest('[data-message-bubble]'),paint=scope.parentElement,bubble=paint.getBoundingClientRect(),rect=button.getBoundingClientRect(),overlaps=[];
     const walk=document.createTreeWalker(scope,NodeFilter.SHOW_TEXT);let text;while((text=walk.nextNode())){if(!text.textContent.trim()||text.parentElement.closest('[data-message-menu-slot],[role=menu],.oie-image-menu'))continue;const range=document.createRange();range.selectNodeContents(text);for(const line of range.getClientRects()){if(Math.min(line.right,rect.right)-Math.max(line.left,rect.left)>1&&Math.min(line.bottom,rect.bottom)-Math.max(line.top,rect.top)>1)overlaps.push(text.textContent.trim())}}
     const indicator=scope.querySelector('[data-message-star-indicator]'),stamp=scope.querySelector('[data-message-time]'),starRect=stamp.getBoundingClientRect();if(indicator&&(indicator.tagName!=='SPAN'||indicator.hasAttribute('data-star-message')||indicator.hasAttribute('tabindex')))throw Error('interactive chat star');
     return {star:{x:starRect.x,y:starRect.y,right:starRect.right,bottom:starRect.bottom,width:starRect.width,height:starRect.height},trigger:{x:rect.x,y:rect.y,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height},paint:{x:bubble.x,y:bubble.y,right:bubble.right,bottom:bubble.bottom,height:bubble.height},background:getComputedStyle(paint).backgroundColor,opacity:getComputedStyle(button).opacity,overlaps};
    });
    assert(!['transparent','rgba(0, 0, 0, 0)'].includes(box.background),name+' actual painted parent');assert(box.trigger.width>0&&box.trigger.height>0,name+' visible target geometry');assert(box.trigger.x>=box.paint.x-1&&box.trigger.right<=box.paint.right+1&&box.trigger.y>=box.paint.y-1&&box.trigger.bottom<=box.paint.bottom+1,JSON.stringify({name,width,mode,...box}));assert(box.trigger.y-box.paint.y<=28&&box.paint.right-box.trigger.right<=28,JSON.stringify({name,width,mode,...box}));assert.deepEqual(box.overlaps,[],JSON.stringify({name,width,mode,...box}));if(width===390)assert.equal(box.opacity,'1','touch action is discoverable');
    assert(box.star.width>0&&box.star.height>0,name+' timestamp geometry');assert(box.star.x>=box.paint.x-1&&box.star.right<=box.paint.right+1&&box.star.y>=box.paint.y-1&&box.star.bottom<=box.paint.bottom+1,JSON.stringify({name,width,mode,...box}));assert(box.paint.bottom-box.star.bottom<=28&&box.paint.right-box.star.right<=28,JSON.stringify({name,width,mode,...box}));
    await p.evaluate(id=>{window.messageMenuPaints={active:true,frames:[]};const tick=()=>{if(!messageMenuPaints.active)return;const panel=document.getElementById('copy-message-'+id)?.closest('[role=menu]');if(panel?.isConnected){const style=getComputedStyle(panel),r=panel.getBoundingClientRect();if(style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)>0){messageMenuPaints.frames.push({x:r.x,y:r.y,right:r.right,bottom:r.bottom})}}requestAnimationFrame(tick)};requestAnimationFrame(tick)},message.id);
    if(width===390)await trigger.tap();else{await trigger.focus();await p.keyboard.press('Enter')};await p.locator('#copy-message-'+message.id).waitFor({state:'visible'});
    let panel;
    await until(async()=>{
     panel=await p.evaluate(id=>{
      const menu=document.getElementById('copy-message-'+id)?.closest('[role=menu]');
      if(!menu?.isConnected||getComputedStyle(menu).display==='none'||!menu.getAnimations({subtree:true}).every(animation=>animation.playState==='finished'))return null;
      const rect=menu.getBoundingClientRect();
      return {x:rect.x,y:rect.y,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height};
     },message.id);
     return panel!==null;
    },'current settled menu '+name+' '+width+' '+mode);
    assert(panel.x>=-1&&panel.right<=width+1&&panel.y>=-1&&panel.bottom<=1001,JSON.stringify({name,width,mode,panel}));await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const paints=await p.evaluate(()=>{messageMenuPaints.active=false;return messageMenuPaints.frames});assert(paints.length>0,'menu painted-frame samples');for(const sample of paints)assert(sample.x>=-1&&sample.right<=width+1&&sample.y>=-1&&sample.bottom<=1001,JSON.stringify({name,width,mode,paintedFrame:sample}));await p.keyboard.press('Escape');await until(async()=>await trigger.evaluate(el=>document.activeElement===el),'layout menu Escape '+name);await p.locator('#copy-message-'+message.id).waitFor({state:'hidden'});geometry.push({name,width,mode,...box,panel,paintedFrames:paints});
   }
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await p.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});const check=await p.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));assert.deepEqual(check.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],width+' '+mode+' layout accessibility');await fs.mkdir(path.join(__dirname,'artifacts'),{recursive:true});await p.screenshot({path:path.join(__dirname,'artifacts',`message-menu-layout-${width}-${mode}.png`)});await ctx.close();
  }
  findings.push('Action chevrons sit inside the actual painted bubble top-right for own/received/grouped short text and tall media/link cards at1440/818/390px in light/dark; text/header ranges never overlap; keyboard/touch/Escape and accessibility remain usable');
  await fs.writeFile(path.join(__dirname,'artifacts','message-menu-layout-report.json'),JSON.stringify(geometry,null,2));
  assert.equal(state.provider,0);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);for(const message of messages)assert.equal(message.revisionId,revision);
  const artifacts=path.join(__dirname,'artifacts');await fs.mkdir(artifacts,{recursive:true});await mobile.screenshot({path:path.join(artifacts,'source-stars-mobile.png')});await fs.writeFile(path.join(artifacts,'source-stars-report.json'),JSON.stringify({findings,effects:state.effects,putRequests:state.puts.length,providerEffects:state.provider,pageErrors:errors,externalBrowserRequests:external},null,2));console.log('PASS: source stars conflict/replay/two-tab/delayed events, menus/copy/save, compact viewer identity, denied storage and mobile accessibility');
 }finally{await browser.close();child.kill('SIGTERM');for(const stream of streams)stream.end();api.closeAllConnections();await new Promise(r=>api.close(r))}
})().catch(error=>{console.error(error);process.exitCode=1});
