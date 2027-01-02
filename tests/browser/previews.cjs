// Independent canonical API fixture. No original/provider URLs are fetched.
const assert=require('node:assert/strict');
const http=require('node:http'),path=require('node:path'),fs=require('node:fs/promises');
const {createHash}=require('node:crypto'),{deflateSync}=require('node:zlib');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {chromium}=require('playwright');
const id=n=>'019a5df0-0000-7000-8000-'+String(n).padStart(12,'0');
function thumbnail(color,width=8,height=8){
 const crc=buffer=>{let value=0xffffffff;for(const b of buffer){value^=b;for(let n=0;n<8;n++)value=(value>>>1)^((value&1)?0xedb88320:0)}return(value^0xffffffff)>>>0};
 const chunk=(type,data)=>{const name=Buffer.from(type),size=Buffer.alloc(4),sum=Buffer.alloc(4);size.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([size,name,data,sum])};
 const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
 const stride=1+width*4,pixels=Buffer.alloc(height*stride);const rgba=Buffer.from([...color,255]);
 for(let y=0;y<height;y++)pixels.fill(rgba,y*stride+1,(y+1)*stride);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}(async()=>{
 const engine=id(1),account=id(2),chat=id(3),revision=id(4),streams=new Set();
 const thumb=thumbnail([25,166,122],256,144),original=thumbnail([200,60,140],600,400);
 const thumbHash=createHash('sha256').update(thumb).digest('hex'),originalHash=createHash('sha256').update(original).digest('hex');
 const state={seq:0,downloads:0,originalReads:0,batchReads:0,room:false,failNext:false,ensureRequests:new Map()};
 const accountData={id:account,revisionId:revision,address:'alice@fixture',label:'Alice',protocol:'xmpp',createdAt:'2026-11-08T12:00:00Z',connectionState:'connected'};
 const conversation=()=>({id:chat,revisionId:revision,accountId:account,kind:state.room?'room':'direct',address:state.room?'room@fixture':'bob@fixture',title:state.room?'Saved room':'Bob',lastMessage:'Latest',updatedAt:'2026-11-08T12:00:00Z',unreadCount:0,archived:false,favorite:false});
 const messages=Array.from({length:24},(_,i)=>({id:id(100+i),revisionId:revision,accountId:account,conversationId:chat,sender:{id:i%2?account:id(9),displayName:i%2?'Alice':'Bob'},originalText:'Retained message '+i,createdAt:new Date(Date.UTC(2026,10,8,12,i)).toISOString(),isOwn:i%2===1,sendState:i%2?'submitted':'received'}));
 const preview=(n,kind,extra={})=>({id:id(300+n),revisionId:revision,accountId:account,conversationId:chat,messageId:messages[n].id,url:kind==='link'?'https://social.example.test/post/'+n:'https://images.example.test/photo'+n+'.png',kind,state:'ready',downloadState:'not_downloaded',updatedAt:'2026-11-08T12:00:00Z',...extra});
 const previews=[preview(16,'link',{state:'queued'}),preview(18,'image'),preview(20,'image',{imageHash:thumbHash,title:'Image with a supplied thumbnail'}),preview(22,'image'),preview(0,'image'),preview(4,'image'),preview(6,'image'),preview(8,'image'),preview(10,'image'),preview(12,'link'),preview(23,'image')];
 for(const p of previews)messages.find(m=>m.id===p.messageId).originalText=p.url;
 messages[4].originalText='Caption stays\n'+previews[5].url+'\n';
 messages[6].originalText='```text\n'+previews[6].url+'\n```';
 messages[8].originalText='`'+previews[7].url+'`';
 messages[10].originalText='Read this '+previews[8].url+' in this example';
 const emit=type=>{state.seq++;for(const stream of streams)stream.write(`id: ${engine}:${state.seq}\nevent: ${type}\ndata: {}\n\n`)};
 const finish=(p,fail=false)=>{p.revisionId=id(500+state.seq);p.downloadState=fail?'failed':'ready';if(fail)p.lastErrorCode='fetch_failed';else{p.imageHash=thumbHash;p.fileHash=originalHash;p.fileMimeType='image/png';p.fileSize=original.length;p.integrity='computed_only';delete p.lastErrorCode}emit('message.preview_changed')};
 // Two-frame 2×1 GIF. Keep its original separate from the still PNG thumbnail.
 const animated=Buffer.from('R0lGODlhAgABAIEAAABkyAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAEAAAACwAAAAAAgABAAAIBQABAAgIACH5BAEQAAIALAAAAAABAAEAgQBkyPUyQQAAAAAAAAgEAAMEBAA7','base64');
 const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKwBkY//2Q==','base64');
 const jpegHash=createHash('sha256').update(jpeg).digest('hex');
 const animatedHash=createHash('sha256').update(animated).digest('hex');
 function addAnimation(n,sticker) {
  const p=preview(n,'image',{url:'https://images.example.test/animation'+n+'.gif',downloadState:'ready',fileMimeType:'image/gif',fileSize:animated.length,fileHash:animatedHash,imageHash:thumbHash});
  Object.assign(messages[n],{originalText:sticker?'🎉':p.url,stickerUrl:sticker?p.url:undefined});
  previews.push(p);
  return p;
 }
 const api=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://fixture');res.setHeader('Content-Type','application/json');const send=(code,data)=>{res.statusCode=code;res.end(JSON.stringify(data))};
  if(u.pathname==='/api/v1/engine')return send(200,{id:engine,role:'hosted',apiVersion:'0.5.0',eventCursor:engine+':'+state.seq});
  if(u.pathname==='/api/v1/accounts')return send(200,{items:[accountData]});
  if(u.pathname===`/api/v1/accounts/${account}`)return send(200,accountData);
  if(u.pathname===`/api/v1/accounts/${account}/avatars`)return send(200,{items:[]});
  if(u.pathname===`/api/v1/accounts/${account}/connection`)return send(200,{accountId:account,state:'connected',updatedAt:'2026-11-08T12:00:00Z'});
  if(u.pathname===`/api/v1/accounts/${account}/history`)return send(200,{accountId:account,state:'complete',retainedMessages:messages.length,conversations:1,updatedAt:'2026-11-08T12:00:00Z'});
  if(u.pathname==='/api/v1/conversations')return send(200,{items:[conversation()]});
  if(u.pathname===`/api/v1/conversations/${chat}`)return send(200,conversation());
  if(u.pathname.endsWith('/context')){
   const item=messages.find(m=>u.pathname==='/api/v1/conversations/'+chat+'/messages/'+m.id+'/context');
   return item?send(200,{items:[item],targetId:item.id,hasOlder:false,hasNewer:false}):send(404,{status:404});
  }
  if(u.pathname.startsWith('/api/v1/messages/')){const message=messages.find(item=>item.id===u.pathname.split('/').at(-1));return message?send(200,message):send(404,{status:404})}
  if(u.pathname===`/api/v1/conversations/${chat}/messages`){
   const all=[...messages].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
   const limit=Number(u.searchParams.get('limit')||50),direction=u.searchParams.get('direction')||'older',cursor=u.searchParams.get('cursor'),index=cursor?all.findIndex(item=>item.id===cursor):all.length;
   if(!Number.isInteger(limit)||limit<1||limit>100||!['older','newer'].includes(direction))return send(400,{status:400});
   if(index<0)return send(409,{status:409,code:'invalid_cursor'});
   const start=direction==='newer'?index+1:Math.max(0,index-limit),end=direction==='newer'?Math.min(all.length,start+limit):index,items=all.slice(start,end).reverse();
   const nextCursor=direction==='newer'?(end<all.length?items[0]?.id:undefined):(start>0?items.at(-1)?.id:undefined);
   return send(200,{items,nextCursor});
  }
  if(u.pathname===`/api/v1/conversations/${chat}/previews`){
   state.batchReads++;const ids=u.searchParams.getAll('messageId');assert(ids.length>0&&ids.length<=50);assert.equal(new Set(ids).size,ids.length);assert(ids.every(value=>messages.some(message=>message.id===value)));
   return send(200,{items:previews.filter(item=>ids.includes(item.messageId))});
  }
  for(const p of previews){
   if(u.pathname===`/api/v1/previews/${p.id}`)return send(200,p);
   if(u.pathname===`/api/v1/previews/${p.id}/download`){
    assert.equal(req.method,'POST');state.ensureRequests.set(p.id,(state.ensureRequests.get(p.id)||0)+1);if(p.downloadState==='ready')return send(200,p);
    state.downloads++;p.downloadState='queued';p.revisionId=id(400+state.seq);emit('message.preview_changed');send(202,p);setTimeout(()=>finish(p,state.failNext),p===previews[2]?600:250);return;
   }
  }
  if(u.pathname.startsWith('/api/v1/media/')){const hash=u.pathname.split('/').at(-1);if(hash===jpegHash){res.setHeader('Content-Type','image/jpeg');res.end(jpeg);return}if(hash===animatedHash){res.setHeader('Content-Type','image/gif');res.end(animated);return}if(hash===originalHash)state.originalReads++;res.setHeader('Content-Type','image/png');res.end(hash===originalHash?original:thumb);return}
  if(u.pathname==='/api/v1/events'){res.setHeader('Content-Type','text/event-stream');res.write(': ready\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return}
  send(404,{status:404});
 });
 api.listen(0,'127.0.0.1');await once(api,'listening');
 const allocation=http.createServer();allocation.listen(0,'127.0.0.1');await once(allocation,'listening');const port=allocation.address().port;await new Promise(r=>allocation.close(r));
 const child=spawn(process.env.OIE_WEB_BINARY||path.resolve(__dirname,'../../bin/oie-preview-ui'),['--role','bff','--listen','127.0.0.1:'+port,'--engine-url','http://127.0.0.1:'+api.address().port],{stdio:['ignore','ignore','pipe']});
 // Chromium replaces non-ASCII suggested filenames with "download" in the C locale.
 const base='http://127.0.0.1:'+port,browser=await chromium.launch({headless:true,env:{...process.env,LC_ALL:'C.UTF-8'}}),errors=[],external=[],findings=[];
 const until=async(fn,label)=>{for(let i=0;i<180;i++){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('Timed out: '+label)};
 const scope=(page,p)=>page.locator(`#message-timeline [data-preview-id="${p.id}"]`);
 async function checkImageViewer(p,other,mobile){
  const context=await browser.newContext({
   viewport:mobile?{width:390,height:844}:{width:1280,height:850},
   hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce',
  });
  const activate=locator=>mobile?locator.tap():locator.click();
  await context.addInitScript(()=>localStorage.setItem('oie.device.auto-image-downloads.v1','false'));
  const page=await context.newPage(),errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const opener=scope(page,p).locator('[data-preview-expand]').first();
  const viewer=page.locator('#oie-image-viewer');
  const viewport=viewer.locator('gs-media-viewport');
  const image=viewport.locator('img');
  const retry=viewer.locator('[data-viewer-action=retry]');
  const originalRoute='**/ui/media/'+originalHash+'?download=*';
  const ready=width=>until(()=>image.evaluate(img=>img.naturalWidth).then(w=>w===width),'image width '+width);
  let releaseScript,releaseOriginal,requests=0;
  const scriptGate=new Promise(resolve=>{releaseScript=resolve});
  const originalGate=new Promise(resolve=>{releaseOriginal=resolve});
  await page.route('**/assets/js/media-viewer.js',async route=>{await scriptGate;await route.continue()});
  await page.route(originalRoute,async route=>{
   requests++;
   if(requests===1){await originalGate;await route.abort('internetdisconnected')}
   else await route.continue();
  });
  try{
   await page.goto(base+'/?account='+account+'&chat='+chat+'&lang=pt-BR&theme=dark');
   await page.locator('#message-composer').fill('Rascunho da conversa');
   await opener.scrollIntoViewIfNeeded();
   await page.evaluate(()=>document.fonts.ready);
   await page.waitForTimeout(250);
   assert.deepEqual(await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('media-view'))),[]);
   await page.evaluate(()=>{
    const timeline=document.querySelector('#message-timeline'),composer=document.querySelector('#message-composer');
    window.viewerFrames=[];
    function sample(){
     window.viewerFrames.push([timeline.scrollTop,...[timeline,composer].flatMap(el=>{
      const {x,y,width,height}=el.getBoundingClientRect();return [x,y,width,height];
     })]);
     window.viewerFrame=requestAnimationFrame(sample);
    }
    sample();
   });
   await activate(opener);
   await viewer.waitFor({state:'visible'});
   await ready(256);
   releaseScript();
   await until(()=>viewport.evaluate(el=>el.ready),'viewport loaded after first tap');
   assert.equal(await viewer.locator('dialog').count(),0);
   await viewport.focus();
   await page.keyboard.press('+');
   await until(()=>viewport.evaluate(el=>el.scale>1),'zoom on preview');
   releaseOriginal();
   await retry.waitFor();
   assert.equal(await image.evaluate(img=>img.naturalWidth),256);
   assert.equal(requests,1);
   await activate(retry);
   await ready(600);
   assert.equal(requests,2);
   assert(await viewport.evaluate(el=>el.scale>1),'zoom retained on decode');
   await viewport.focus();
   await page.keyboard.press('Home');
   assert.equal(await viewport.evaluate(el=>el.scale),1);
   await activate(viewer.locator('[data-viewer-action=tools]'));
   await page.keyboard.press('Escape');
   assert(await viewer.isVisible());
   await viewer.locator('[data-viewer-tools]').waitFor({state:'hidden'});
   if(mobile){
    const before=await image.boundingBox();
    await image.tap();
    await viewer.locator('gs-media-viewer[data-immersive]').waitFor();
    assert.deepEqual(await image.boundingBox(),before);
    await image.tap();
    await viewer.locator('gs-media-viewer:not([data-immersive])').waitFor();
    const session=await context.newCDPSession(page);
    const touch=(type,y)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:190,y}]:[]});
    await touch('touchStart',300);
    for(let y=330;y<=570;y+=30)await touch('touchMove',y);
    await touch('touchEnd');
    await viewer.waitFor({state:'hidden'});
    // The first tap after a pull may have no compatibility click.
    await opener.tap();
    await viewer.waitFor({state:'visible'});
    await ready(600);
   }
   await scope(page,p).evaluate(el=>el.replaceWith(el.cloneNode(true)));
   await page.keyboard.press('Escape');
   await viewer.waitFor({state:'hidden'});
   await until(()=>opener.evaluate(el=>el===document.activeElement),'focus on replacement opener');
   assert.equal(await page.locator('#message-composer').inputValue(),'Rascunho da conversa');
   const frames=await page.evaluate(()=>{cancelAnimationFrame(window.viewerFrame);return window.viewerFrames});
   assert(frames.length>3);
   for(const frame of frames)frame.forEach((value,i)=>assert(Math.abs(value-frames[0][i])<=1,JSON.stringify([frames[0],frame])));
   // A failed stylesheet can precede the custom element upgrade. The
   // thumbnail's load handler must not clear the retry in either order.
   const asset=mobile?'js/media-viewer.js':'media-viewer.css';
   let attempts=0;
   await page.route('**/assets/'+asset,route=>++attempts===1?route.abort():route.continue());
   await page.reload();
   await activate(opener);
   await retry.waitFor();
   assert.match(await viewer.locator('[data-viewer-feedback]').innerText(),/carregar os controles/);
   await ready(256);
   await activate(retry);
   await ready(600);
   assert.equal(attempts,2);
   await page.keyboard.press('Escape');
   await viewer.waitFor({state:'hidden'});
   if(!mobile){
    // Keep the selected item, but replace its original while decoding.
    await page.reload();
    let release;
    const delayed=new Promise(resolve=>{release=resolve});
    await page.route(originalRoute,async route=>{await delayed;await route.continue()});
    const request=page.waitForRequest(originalRoute);
    const aborted=page.waitForEvent('requestfailed',r=>r.url().includes(originalHash+'?download='));
    await activate(opener);
    await request;
    const previous={...p};
    Object.assign(p,{revisionId:id(997),fileHash:animatedHash,fileMimeType:'image/gif',fileSize:animated.length});
    emit('message.preview_changed');
    await ready(2);
    release();
    await aborted;
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.equal(await image.evaluate(img=>img.naturalWidth),2);
    Object.assign(p,previous);
    assert.deepEqual(errors,[]);
    return;
   }
   await page.unroute(originalRoute);
   // A delayed previous selection must never replace the current picture.
   let resume;
   const gate=new Promise(resolve=>{resume=resolve});
   await page.route(originalRoute,async route=>{await gate;await route.continue()});
   // A new document cannot reuse the decoded image from the retry.
   await page.reload();
   const pending=page.waitForRequest(originalRoute);
   const cancelled=page.waitForEvent('requestfailed',r=>r.url().includes(originalHash+'?download='));
   await activate(opener);
   await pending;
   await ready(256);
   await viewer.locator('[data-viewer-action=close]').tap();
   await viewer.waitFor({state:'hidden'});
   await scope(page,other).locator('[data-preview-expand]').first().tap();
   await ready(2);
   resume();
   await cancelled;
   await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
   assert.equal(await image.evaluate(img=>img.naturalWidth),2);
   await viewer.locator('[data-viewer-more]').tap();
   const saving=page.waitForEvent('download');
   await viewer.locator('[data-image-action=save]').tap();
   const selected=await saving;
   assert.equal(selected.suggestedFilename(),'animation21.gif');
   assert.deepEqual(await fs.readFile(await selected.path()),animated);
   await scope(page,other).evaluate(el=>el.remove());
   await viewer.waitFor({state:'hidden'});
   assert.deepEqual(errors,[]);
  }finally{releaseScript();releaseOriginal();await context.close()}
 }
 async function loadFromMessage(page, preview) {
  const row = page.locator('#message-timeline [data-message-id="' + preview.messageId + '"]');
  await row.locator('[data-message-menu-trigger]').click();
  await row.locator('#load-preview-' + preview.id).click();
 }
 try{
  await until(async()=>{try{return(await fetch(base)).ok}catch{return false}},'BFF startup');
  const preferenceKey='oie.device.auto-image-downloads.v1';
  const resetImage=p=>{p.downloadState='not_downloaded';delete p.fileHash;delete p.fileMimeType;delete p.fileSize;delete p.integrity;delete p.lastErrorCode;if(p!==previews[2])delete p.imageHash;p.revisionId=id(800+state.seq);};
  const changeSetting=async(page,enabled,checkOnly=false)=>{
   await page.evaluate(()=>window.dispatchEvent(new CustomEvent('drawer:open',{detail:{id:'settings'}})));
   await page.locator('[data-settings-target=device]:visible').click(); await page.locator('[data-settings-target=display]:visible').click();
   const control=page.locator('[data-auto-image-downloads]');await page.locator('label[for="auto-image-downloads"]').waitFor({state:'visible'});await page.waitForTimeout(250);
   if(!checkOnly&&await control.isChecked()!==enabled)await page.locator('label[for="auto-image-downloads"]').click();
   assert.equal(await control.isChecked(),enabled);await page.keyboard.press('Escape');await page.waitForTimeout(250);
  };
  const autoContext=await browser.newContext({viewport:{width:1440,height:1000},locale:'en'});
  await autoContext.addInitScript(()=>{
   const NativeObserver=window.IntersectionObserver;
   window.forwardPreviewObserverRoots=[];
   window.IntersectionObserver=class extends NativeObserver{
    constructor(callback,options){
     super(callback,options);
     if(options?.root?.closest('#forward-message-dialog'))window.forwardPreviewObserverRoots.push(options.root.id);
    }
   };
  });
  const automaticPage=await autoContext.newPage();automaticPage.on('pageerror',e=>errors.push(e.message));
  await automaticPage.goto(`${base}/?account=${account}&chat=${chat}&lang=en&theme=dark`);
  const automaticDraft='Keep this draft while nearby images load';await automaticPage.locator('#message-composer').fill(automaticDraft);await automaticPage.locator('#message-composer').focus();
  await until(()=>previews[3].downloadState==='ready','default nearby automatic image');await until(()=>previews.every(p=>!['queued','downloading'].includes(p.downloadState)),'automatic batch completes');
  assert(state.downloads>0);for(const count of state.ensureRequests.values())assert.equal(count,1);assert.equal(previews[4].downloadState,'not_downloaded');assert.equal(state.originalReads,0);assert.equal(await automaticPage.locator('#message-composer').inputValue(),automaticDraft);assert(await automaticPage.locator('#message-composer').evaluate(el=>document.activeElement===el));await changeSetting(automaticPage,true,true);
  findings.push('Automatic downloads default on for nearby raw images; distant old history is untouched and drafts/focus survive');
  const forwardDialog=automaticPage.locator('#forward-message-dialog');
  for(let i=0;i<3;i++){
   await automaticPage.locator(`[data-message-id="${messages[22].id}"] [data-message-menu-trigger]`).click();
   await automaticPage.locator(`#forward-message-${messages[22].id}`).click();
   // The previous preview stays in the closed dialog until the next open runs.
   // Wait for the new form to own focus before inspecting its image.
   await forwardDialog.locator('[data-forward-search]:focus').waitFor();
   const image=forwardDialog.locator(`[data-preview-id="${previews[3].id}"] img`);
   await until(async()=>await image.count()===1&&await image.evaluate(node=>node.naturalWidth>0),'forwarded image preview');
   await forwardDialog.evaluate(dialog=>{
    delete dialog.dataset.testClosed;
    dialog.addEventListener('close',()=>{dialog.dataset.testClosed='true'},{once:true});
   });
   await automaticPage.keyboard.press('Escape');
   await automaticPage.locator('#forward-message-dialog[data-test-closed=true]').waitFor({state:'attached'});
   await forwardDialog.waitFor({state:'hidden'});
  }
  assert.deepEqual(await automaticPage.evaluate(()=>window.forwardPreviewObserverRoots),['forward-message-dialog'],'reopening an image creates one stable forwarding observer root');
  findings.push('Repeated forwarding image previews share the same dialog observer root');
  await changeSetting(automaticPage,false);assert.equal(await automaticPage.evaluate(key=>localStorage.getItem(key),preferenceKey),'false');
  resetImage(previews[3]);emit('message.preview_changed');const beforeOptOut=state.downloads;
  await until(async()=>await scope(automaticPage,previews[3]).getAttribute('data-preview-download')==='not_downloaded','opt-out manual action');await automaticPage.waitForTimeout(400);assert.equal(state.downloads,beforeOptOut);
  await loadFromMessage(automaticPage,previews[3]);await until(()=>previews[3].downloadState==='ready','manual image with auto disabled');assert.equal(state.downloads,beforeOptOut+1);
  resetImage(previews[1]);emit('message.preview_changed');await automaticPage.reload();await automaticPage.waitForTimeout(400);await changeSetting(automaticPage,false,true);assert.equal(state.downloads,beforeOptOut+1);
  findings.push('The device switch persists across reload; disabling automatic downloads has zero ensure effects and manual loading still works');
  await autoContext.close();
  // A denied browser store still uses the default and holds changes in memory.
  for(const p of [previews[1],previews[2]])finish(p,false);resetImage(previews[3]);state.failNext=true;
  const deniedContext=await browser.newContext({viewport:{width:1440,height:1000},locale:'en'});
  await deniedContext.addInitScript(()=>{for(const method of ['getItem','setItem','removeItem'])Object.defineProperty(Storage.prototype,method,{configurable:true,value(){throw new DOMException('Denied','SecurityError')}})});
  const deniedPage=await deniedContext.newPage();deniedPage.on('pageerror',e=>errors.push(e.message));const beforeFailure=state.downloads;
  await deniedPage.goto(`${base}/?account=${account}&chat=${chat}&lang=en&theme=dark`);await until(()=>previews[3].downloadState==='failed','default automatic failure with denied storage');assert.equal(state.downloads,beforeFailure+1);
  for(let i=0;i<3;i++){emit('message.preview_changed');await deniedPage.waitForTimeout(150)}
  await deniedPage.evaluate(()=>{const timeline=document.querySelector('#message-timeline');timeline.scrollTop-=80;timeline.scrollTop+=80});await deniedPage.waitForTimeout(150);assert.equal(state.downloads,beforeFailure+1);
  state.failNext=false;await loadFromMessage(deniedPage,previews[3]);await until(()=>previews[3].downloadState==='ready','explicit failed-image retry');assert.equal(state.downloads,beforeFailure+2);
  await changeSetting(deniedPage,false);await deniedPage.evaluate(()=>window.dispatchEvent(new CustomEvent('drawer:open',{detail:{id:'settings'}})));await deniedPage.locator('[data-device-preference-warning]').waitFor({state:'visible'});await deniedPage.waitForTimeout(250);await deniedPage.keyboard.press('Escape');await deniedPage.waitForTimeout(250);resetImage(previews[3]);emit('message.preview_changed');await deniedPage.waitForTimeout(400);assert.equal(state.downloads,beforeFailure+2);
  findings.push('Denied storage keeps the default working and opt-out in memory; failed images never retry on refresh or scroll and one user action retries once');
  await deniedContext.close();
  const automaticDownloads=state.downloads;
  // Keep the established manual-mode checks as coverage of the explicit opt-out.
  for(const p of previews)if(p.kind==='image')resetImage(p);state.downloads=0;state.originalReads=0;
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'en'});await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==base){external.push(route.request().url());route.abort()}else route.continue()});
  await context.addInitScript(key=>{localStorage.setItem(key,'false');window.copied=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}})},preferenceKey);
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(`${base}/?account=${account}&chat=${chat}&lang=en&theme=dark`);await until(()=>streams.size>0,'SSE');
  await until(async()=>await scope(page,previews[2]).locator('img').evaluate(img=>img.naturalWidth===256),'automatic supplied thumbnail');
  assert.equal(state.downloads,0);assert.equal(state.originalReads,0);assert.equal(await scope(page,previews[1]).locator('img').getAttribute('src'),null);assert.equal(await scope(page,previews[1]).locator('button[data-preview-download]').count(),0);
  findings.push('With the device switch off, only supplied thumbnails load; raw originals and provider browser requests stay at zero');
  const messageRow=n=>page.locator(`[data-message-id="${messages[n].id}"]`);
  assert(!(await messageRow(18).textContent()).includes(previews[1].url));assert.equal(await messageRow(18).locator('[data-original-message]').textContent(),'');assert.equal(await messageRow(18).locator('.oie-bubble [data-preview-id]').count(),1);assert((await messageRow(18).locator('.oie-bubble').textContent()).includes('Bob'));
  assert((await messageRow(4).locator('[data-rendered-message]').textContent()).includes('Caption stays'));assert(!(await messageRow(4).locator('[data-rendered-message]').textContent()).includes(previews[5].url));
  for(const n of [6,8,10,12])assert((await messageRow(n).locator('[data-rendered-message]').textContent()).includes(messages[n].originalText.match(/https?:\/\/[^`\s]+/)[0]));
  assert.equal(await messageRow(23).locator('.oie-bubble').getAttribute('data-mine'),'true');assert.equal(await messageRow(23).locator('.oie-bubble [data-preview-id]').count(),1);assert(!(await messageRow(23).textContent()).includes(messages[23].originalText));
  await messageRow(4).locator('[data-message-menu-trigger]').click();await page.locator('#copy-message-'+messages[4].id).click();await until(async()=>await page.evaluate(()=>copied.length)===1,'caption original copied');assert.equal(await page.evaluate(()=>copied[0]),messages[4].originalText);
  assert.equal(await page.locator('[data-preview-id]').getByRole('button',{name:'Image info',exact:true}).count(),0);
  assert.equal(await messageRow(2).locator('template[data-viewer-source]').count(),0);
  assert.equal(await messageRow(16).locator('template[data-viewer-source]').count(),0);
  assert.equal(await messageRow(18).locator('template[data-viewer-source]').count(),1);
  const late=preview(14,'image');messages[14].originalText=late.url;await page.reload();await until(()=>streams.size>0,'reloaded live stream');
  const originalBody=messageRow(14).locator('[data-rendered-message]');assert((await originalBody.textContent()).includes(late.url));await page.locator('#message-composer').fill('Keep this image metadata draft');await page.locator('#message-composer').focus();await page.evaluate(()=>window.imageRow=document.querySelector('[data-message-id="019a5df0-0000-7000-8000-000000000114"]'));
  previews.push(late);emit('message.preview_changed');await until(async()=>!(await originalBody.textContent()).includes(late.url),'late image projection hides duplicate');assert(await page.evaluate(()=>document.querySelector('[data-message-id="019a5df0-0000-7000-8000-000000000114"]')===window.imageRow));assert(await page.locator('#message-composer').evaluate(el=>document.activeElement===el));assert.equal(await page.locator('#message-composer').inputValue(),'Keep this image metadata draft');
  findings.push('Image-only URL lines become image content in the same sender/own bubble; captions, inline/code examples and article links remain, Copy preserves the exact source, late metadata keeps row/focus/draft, and image details stay inside the expanded viewer');

  const draft='Draft survives link enrichment and image downloads';await page.locator('#message-composer').fill(draft);await page.locator('#message-composer').focus();
  await page.evaluate(()=>{window.previewRow=document.querySelector('[data-message-id]');const timeline=document.querySelector('#message-timeline');timeline.scrollTop=150;window.previewAnchor=[...timeline.querySelectorAll('[data-message-id]')].find(row=>row.getBoundingClientRect().bottom>=timeline.getBoundingClientRect().top);window.previewAnchorTop=window.previewAnchor.getBoundingClientRect().top});
  Object.assign(previews[0],{state:'ready',title:'<svg onload="bad()"> Social post',description:'A quoted <script> stays plain text.',siteName:'Example social',imageHash:thumbHash,revisionId:id(700)});emit('message.preview_changed');
  await until(async()=>await scope(page,previews[0]).locator('.oie-preview-title').textContent()==='<svg onload="bad()"> Social post','metadata enrichment');await page.waitForTimeout(80);
  assert(await page.locator('#message-composer').evaluate(el=>document.activeElement===el));assert.equal(await page.locator('#message-composer').inputValue(),draft);assert(await page.evaluate(()=>document.querySelector('[data-message-id]')===window.previewRow));assert(await page.evaluate(()=>Math.abs(window.previewAnchor.getBoundingClientRect().top-window.previewAnchorTop)<2));
  const card=scope(page,previews[0]).locator('[data-preview-page]');assert.equal(await card.getAttribute('href'),previews[0].url);assert.equal(await card.getAttribute('target'),'_blank');assert((await card.getAttribute('rel')).includes('noopener'));assert.equal(await scope(page,previews[0]).locator('script,[onload],[onerror]').count(),0);assert.equal(await scope(page,previews[0]).locator('[data-link-title] svg,.oie-preview-excerpt svg').count(),0);assert(await scope(page,previews[0]).locator('svg').evaluateAll(nodes=>nodes.every(node=>node.getAttribute('aria-hidden')==='true')));
  findings.push('Structured social title/description render as plain text in a safe external card; enrichment preserves focus, draft, message nodes and scroll anchor');
  const verifyOwn=async()=>{
   const styles=await page.locator('.oie-bubble').evaluateAll(rows=>rows.slice(-2).map(row=>{let bubble=row.querySelector('[data-message-presentation]');while(bubble!==row&&getComputedStyle(bubble).backgroundColor==='rgba(0, 0, 0, 0)')bubble=bubble.parentElement;const bounds=bubble.getBoundingClientRect();return {mine:row.dataset.mine,left:bounds.left,right:bounds.right,color:getComputedStyle(bubble).backgroundColor}}));
   const incoming=styles.find(s=>s.mine==='false'),own=styles.find(s=>s.mine==='true');assert(incoming&&own);assert(own.right>incoming.right+50,JSON.stringify(styles));assert.notEqual(own.color,incoming.color);
  };
  await verifyOwn();
  const raw=scope(page,previews[1]);await loadFromMessage(page,previews[1]);await until(()=>previews[1].downloadState==='ready','image retained');await until(async()=>await raw.locator('img').evaluate(img=>img.naturalWidth===256),'requested thumbnail');assert.equal(state.downloads,1);assert.equal(state.originalReads,0);assert.equal(await page.locator('#oie-image-viewer').count(),0);
  await raw.locator('[data-preview-expand]').first().click();await until(async()=>await page.locator('#oie-image-viewer .oie-expanded-image').evaluate(img=>img.naturalWidth===600),'retained original expands');assert.equal(state.originalReads,1);assert(await page.locator('#oie-image-viewer').evaluate(el=>el.open));assert.equal(await page.locator('.oie-viewer-toolbar [data-viewer-info]').count(),1);assert.equal((await page.locator('[data-viewer-info]').textContent()).trim(),'');await page.locator('[data-viewer-info]').click();await page.locator('#oie-image-info').waitFor({state:'visible'});assert.equal(await page.locator('[data-image-source]').getAttribute('href'),previews[1].url);assert.equal(await page.locator('[data-image-type]').textContent(),'image/png');assert.equal((await page.locator('[data-image-size]').textContent()).replace(/\D/g,''),String(original.length));
  messages.push({...messages[0],id:id(900),revisionId:id(901),originalText:'A new actual message projection',createdAt:'2026-11-08T13:00:00Z'});emit('message.created');await until(async()=>await page.locator('[data-message-id="'+id(900)+'"]').count()===1,'new message while viewer open');assert(await page.locator('#oie-image-viewer').evaluate(el=>el.open));await page.keyboard.press('Escape');await page.locator('#oie-image-info').waitFor({state:'hidden'});assert(await page.locator('#oie-image-viewer').evaluate(el=>el.open));assert(await page.locator('[data-viewer-info]').evaluate(el=>document.activeElement===el));await page.keyboard.press('Escape');await until(async()=>!(await page.locator('#oie-image-viewer').evaluate(el=>el.open)),'viewer closes');await until(async()=>await raw.locator('[data-preview-expand]').first().evaluate(el=>document.activeElement===el),'viewer restores surviving opener');assert.equal(await page.locator('#message-composer').inputValue(),draft);
  findings.push('Load image retains only after an explicit request; expansion fetches the cached original and survives a new message, restoring focus on Escape');
  const supplied=scope(page,previews[2]);await supplied.locator('[data-preview-expand]').first().click();assert(await page.locator('#oie-image-viewer').evaluate(el=>el.open));await page.waitForTimeout(100);await page.locator('[data-viewer-info]').click();await page.locator('#oie-image-info').waitFor({state:'visible'});await page.locator('[data-image-source]').focus();assert(await page.locator('[data-image-source]').evaluate(el=>document.activeElement===el));await until(()=>previews[2].downloadState==='ready','supplied thumbnail explicit original');await until(async()=>await page.locator('#oie-image-viewer .oie-expanded-image').evaluate(img=>img.naturalWidth===600&&img.src.startsWith('blob:')),'supplied image expansion');assert(await page.locator('[data-image-source]').evaluate(el=>document.activeElement===el));await page.locator('#oie-image-info').waitFor({state:'visible'});assert.equal(await page.locator('[data-image-type]').textContent(),'image/png');await page.keyboard.press('Escape');await page.locator('#oie-image-info').waitFor({state:'hidden'});assert(await page.locator('#oie-image-viewer').evaluate(el=>el.open));await page.keyboard.press('Escape');assert.equal(state.downloads,2);
  findings.push('Expanding an automatic small thumbnail explicitly requests the missing original');
  state.failNext=true;const failed=scope(page,previews[3]);await loadFromMessage(page,previews[3]);await until(async()=>await failed.locator('.oie-preview-status').textContent()==='The image could not be downloaded. Try again.','failed download visible');assert.equal(state.downloads,3);state.failNext=false;await loadFromMessage(page,previews[3]);await until(()=>previews[3].downloadState==='ready','failed image retry');assert.equal(state.downloads,4);
  findings.push('A failed original download reports a localized error and supports a safe retry');
  state.room=true;await page.goto(`${base}/?account=${account}&chat=${chat}&lang=en&theme=dark`);await verifyOwn();assert(await page.locator('#message-composer').isDisabled());
  findings.push('Canonical isOwn=true messages align right with primary color in both direct and read-only room views');
  const sentPreview=previews.find(p=>p.messageId===messages[23].id);
  finish(sentPreview);
  const mobilePreviews=[previews[1],sentPreview];
  const mobileFrames=mobilePreviews.map(p=>scope(page,p).locator('.oie-image-frame'));
  const mobileFrameSizes=()=>Promise.all(mobileFrames.map(frame=>frame.evaluate(el=>{
   const image=el.querySelector('img').getBoundingClientRect();
   const previews=el.closest('.oie-message-previews').getBoundingClientRect();
   return {offset:image.right-previews.right,width:image.width,height:image.height};
  })));
  let releaseThumbnails;
  const thumbnailGate=new Promise(resolve=>{releaseThumbnails=resolve});
  const thumbnailRoute=async route=>{await thumbnailGate;await route.continue()};
  const thumbnailURL='**/ui/media/'+thumbHash;
  await page.route(thumbnailURL,thumbnailRoute);
  await page.setViewportSize({width:390,height:844});
  await page.goto(`${base}/?account=${account}&chat=${chat}&lang=pt-BR&theme=dark`,{waitUntil:'domcontentloaded'});
  let beforeThumbnails;
  try{
   for(const [index,preview] of mobilePreviews.entries()){
    const row=page.locator(`[data-message-id="${preview.messageId}"] .oie-bubble`);
    assert.equal(await row.getAttribute('data-mine'),String(index===1));
   }
   for(const frame of mobileFrames){
    const image=frame.locator('img');
    await image.waitFor({state:'visible'});
    assert.equal(await image.evaluate(el=>el.naturalWidth),0,'thumbnail response is still delayed');
   }
   beforeThumbnails=await mobileFrameSizes();
   for(const {offset,width,height} of beforeThumbnails){
    assert(offset<=1&&width>0&&height>0,'image stays within the mobile bubble while loading');
   }
  }finally{releaseThumbnails()}
  for(const frame of mobileFrames)await until(()=>frame.locator('img').evaluate(img=>img.naturalWidth===256),'mobile thumbnail loaded');
  assert.deepEqual(await mobileFrameSizes(),beforeThumbnails,'decoded images keep the reserved frame geometry');
  await page.unroute(thumbnailURL,thumbnailRoute);
  findings.push('Received and sent image previews fit the mobile bubble before and after thumbnail decode');
  await scope(page,previews[1]).locator('[data-preview-expand]').first().click();await page.locator('#oie-image-viewer').waitFor({state:'visible'});await page.waitForTimeout(100);
  assert.equal(await page.locator('#oie-image-viewerTitle').textContent(),'Imagem');assert.equal(await page.locator('.oie-viewer-toolbar [data-viewer-info]').count(),1);assert.equal((await page.locator('[data-viewer-info]').textContent()).trim(),'');await page.locator('[data-viewer-info]').click();await page.locator('#oie-image-info').waitFor({state:'visible'});assert.equal(await page.locator('[data-image-source]').getAttribute('href'),previews[1].url);await page.locator('#oie-image-info').waitFor({state:'visible'});await page.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});const accessibility=await page.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa']}}));assert.deepEqual(accessibility.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  const artifacts=path.join(__dirname,'artifacts');await fs.mkdir(artifacts,{recursive:true});await page.screenshot({path:path.join(artifacts,'message-previews-mobile.png')});await page.screenshot({path:path.join(artifacts,'image-info-mobile.png')});await page.keyboard.press('Escape');await page.locator('#oie-image-info').waitFor({state:'hidden'});await page.keyboard.press('Escape');await page.setViewportSize({width:1440,height:1000});await scope(page,previews[0]).scrollIntoViewIfNeeded();await page.waitForTimeout(100);await page.screenshot({path:path.join(artifacts,'message-previews-desktop.png')});await messageRow(18).scrollIntoViewIfNeeded();await page.screenshot({path:path.join(artifacts,'image-message-desktop.png')});await fs.writeFile(path.join(artifacts,'message-previews-report.json'),JSON.stringify({findings,automaticDownloads,downloads:state.downloads,originalReads:state.originalReads,externalBrowserRequests:external,pageErrors:errors},null,2));
  const inlineImage=preview(10,'image');
  const inlineRow=messageRow(10);
  const retainedImage=previews.findIndex(p=>p.id===inlineImage.id);
  const [removed]=previews.splice(retainedImage,1);
  emit('message.preview_changed');
  await until(async()=>await inlineRow.locator('[data-preview-id],template[data-viewer-source]').count()===0,'removed inline image and viewer source');
  assert.equal(await inlineRow.locator('[data-message-previews]').count(),0,'empty inline preview list is removed');
  Object.assign(removed,{imageHash:thumbHash,fileHash:originalHash,downloadState:'ready'});
  previews.splice(retainedImage,0,removed);
  emit('message.preview_changed');
  const opener=inlineRow.locator('[data-preview-expand]').first();
  await opener.click();
  const viewer=page.locator('#oie-image-viewer');
  await viewer.waitFor({state:'visible'});
  assert.equal(await viewer.locator('.oie-viewer-sender strong').textContent(),'Bob');
  assert.equal(await viewer.locator('[data-viewer-date]').getAttribute('datetime'),messages[10].createdAt.replace('.000Z','Z'));
  // A bounded historical refresh proves only what it contains. Missing metadata
  // or a window that excludes the open image must preserve its viewer.
  async function refreshWindowRow(row, previewsKnown) {
    await row.evaluate((mounted,known)=>{
      const windowRows=document.createElement('div');
      windowRows.id='live-timeline';
      const fresh=mounted.cloneNode(true);
      fresh.querySelector('[data-message-presentation]').dataset.presentationKnown=String(known);
      fresh.querySelector('[data-message-previews]')?.remove();
      windowRows.append(fresh);
      document.dispatchEvent(new CustomEvent('oie:previews-refresh',{detail:windowRows}));
    },previewsKnown);
  }
  await refreshWindowRow(messageRow(2),true);
  await refreshWindowRow(inlineRow,false);
  assert(await viewer.evaluate(dialog=>dialog.open));
  assert.equal(await inlineRow.locator('template[data-viewer-source]').count(),1);
  await refreshWindowRow(inlineRow,true);
  await viewer.waitFor({state:'hidden'});
  assert.equal(await inlineRow.locator('template[data-viewer-source]').count(),0);
  await until(()=>inlineRow.evaluate(row=>row===document.activeElement),'focus returns to message after image removal');
  const first=preview(22,'image'), second=preview(22,'image',{id:id(950),url:'https://images.example.test/second.png'});
  resetImage(previews[3]);
  previews.push(second);
  messages[22].originalText=first.url+'\n'+second.url;
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  const row=messageRow(22), trigger=row.locator('[data-message-menu-trigger]');
  assert.equal(await row.locator('button[data-preview-download]').count(),0);
  await trigger.click();
  const secondAction=row.locator('#load-preview-'+second.id);
  assert.match(await secondAction.textContent(),/Carregar imagem.*second\.png/);
  await secondAction.click();
  await row.locator('[data-preview-id="'+second.id+'"][data-preview-download="ready"]').waitFor({state:'attached'});
  assert.equal(second.downloadState,'ready');
  assert.equal(previews[3].downloadState,'not_downloaded');
  await trigger.click();
  await row.locator('#load-preview-'+first.id).waitFor();
  assert.equal(await secondAction.isVisible(),false);
  const sticker=addAnimation(19,true), gif=addAnimation(21,false);
  messages[19].originalText='🎉 https://example.test/celebrate';
  const still=preview(17,'image',{imageHash:thumbHash,fileHash:jpegHash,fileSize:jpeg.length,fileMimeType:'image/jpeg',downloadState:'ready'});
  messages[17].stickerUrl=still.url;
  previews.push(still);
  const downloadedSticker={...sticker};
  resetImage(sticker);
  await page.reload();
  const stickerRow=messageRow(19);
  await stickerRow.locator('.oie-sticker-artwork').waitFor();
  await stickerRow.scrollIntoViewIfNeeded();
  await page.evaluate(id=>{
   const sample=()=>{
    const row=document.querySelector('[data-message-id="'+id+'"]');
    window.stickerHeights.push(row.getBoundingClientRect().height);
    window.stickerFrame=requestAnimationFrame(sample);
   };
   window.stickerHeights=[];sample();
  },messages[19].id);
  await page.waitForTimeout(150);
  Object.assign(sticker,downloadedSticker,{revisionId:id(993)});
  emit('message.preview_changed');
  await until(()=>scope(page,sticker).locator('img').evaluate(img=>img.complete && img.naturalWidth===2),'delayed sticker download');
  const heights=await page.evaluate(()=>{cancelAnimationFrame(window.stickerFrame);return window.stickerHeights});
  assert(Math.max(...heights)-Math.min(...heights)<=1,'sticker row changed height during download');
  for(const width of [390,1052]) {
   await page.setViewportSize({width,height:900});
   for(const motion of ['no-preference','reduce']) {
    await page.emulateMedia({reducedMotion:motion});
    for(const p of [sticker,gif]) {
     const image=scope(page,p).locator('img.oie-preview-thumbnail');
     const hash=motion==='reduce'?thumbHash:animatedHash+'?original=1';
     await until(()=>image.evaluate((img,hash)=>img.complete && img.naturalWidth>0 && img.currentSrc.endsWith(hash),hash),'inline image source for '+motion);
    }
    const stillImage=scope(page,still).locator('img.oie-preview-thumbnail');
    await stillImage.scrollIntoViewIfNeeded();
    await until(()=>stillImage.evaluate((img,hash)=>img.complete && img.naturalWidth>0 && img.currentSrc.endsWith(hash),thumbHash),'static JPEG sticker keeps the thumbnail');
    const frame=messageRow(19).locator('.oie-sticker .oie-image-frame');
    const box=await frame.boundingBox();
    assert(box.width>0 && box.width<=160 && box.height<=160);
    assert.equal(await frame.locator('img').evaluate(img=>getComputedStyle(img).objectFit),'contain');
    assert.equal(await messageRow(19).locator('.oie-bubble').count(),0);
    assert.equal(await messageRow(21).locator('.oie-bubble').count(),1);
   }
  }
  assert.equal(await stickerRow.locator('[data-message-presentation] a:visible').count(),0);
  assert.match(await scope(page,sticker).locator('[data-preview-expand]').first().getAttribute('aria-description'),/🎉/);
  const originalResponse=await page.request.get(base+'/ui/media/'+animatedHash+'?original=1');
  assert.equal(originalResponse.headers()['cache-control'],'private, no-cache');
  for(const p of [sticker,gif]) {
   await scope(page,p).locator('[data-preview-expand]').first().click();
   await until(()=>page.locator('.oie-expanded-image').evaluate(img=>img.complete && img.naturalWidth===2),'open animated original with reduced motion');
   await page.keyboard.press('Escape');
   await page.locator('#oie-image-viewer').waitFor({state:'hidden'});
  }
  // A fresh document avoids reusing a decoded GIF from the viewer above.
  const retryContext=await browser.newContext({reducedMotion:'no-preference'});
  await retryContext.addInitScript(key=>localStorage.setItem(key,'false'),preferenceKey);
  const retryPage=await retryContext.newPage();
  const originalRoute='**/ui/media/'+animatedHash+'?original=1';
  let originalFailures=0;
  await retryPage.route(originalRoute,async route=>{originalFailures++;await route.abort()});
  await retryPage.goto(page.url());
  const gifImage=scope(retryPage,gif).locator('img.oie-preview-thumbnail');
  await gifImage.scrollIntoViewIfNeeded();
  await until(()=>gifImage.evaluate((img,hash)=>img.complete && img.naturalWidth>0 && img.currentSrc.endsWith(hash),thumbHash).then(still=>originalFailures>0 && still),'fallback after failed animation');
  await retryPage.unroute(originalRoute);
  const previousFile={...gif};
  resetImage(gif);
  emit('message.preview_changed');
  await until(async()=>await scope(retryPage,gif).getAttribute('data-preview-file')==='','removed original');
  Object.assign(gif,previousFile,{revisionId:id(994)});
  emit('message.preview_changed');
  await until(()=>gifImage.evaluate((img,hash)=>img.complete && img.currentSrc.endsWith(hash+'?original=1'),animatedHash),'restored original can animate after failure');
  await retryContext.close();
  state.room=false;
  await checkImageViewer(previews[1],gif,true);
  await checkImageViewer(previews[1],gif,false);
  await require('./fixtures/image-gestures.cjs')({browser,scope,photo:previews[1],thumbnail,until,
   url:base+'/?account='+account+'&chat='+chat+'&lang=en'});
  previews[1].title='Férias na praia.png';
  await require('./fixtures/image-actions.cjs')({browser,scope,photo:previews[1],gif,original,animated,
   url:base+'/?account='+account+'&chat='+chat+'&lang=en'});
  console.log('PASS: lazy automatic/device-controlled image downloads, structured cards, image viewer actions, safe retries, focus/drafts, no provider browser requests and own alignment');
 }finally{await browser.close();child.kill('SIGTERM');for(const stream of streams)stream.end();api.closeAllConnections();await new Promise(r=>api.close(r))}
})().catch(error=>{console.error(error);process.exitCode=1});
