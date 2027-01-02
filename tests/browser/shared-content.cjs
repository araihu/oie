// Independent global catalog fixture. Source associations, filters and cursors
// are canonical API data; provider URLs never become browser media sources.
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),fs=require('node:fs/promises'),{createHash}=require('node:crypto');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{chromium}=require('playwright');
const id=n=>'019a5df0-0000-7000-8000-'+String(n).padStart(12,'0');
(async()=>{
 const engine=id(1),alpha=id(2),beta=id(3),chatA=id(4),chatB=id(5),revision=id(6),streams=new Set(),state={seq:0,mode:'normal',pending:true,catalogReads:[],downloads:new Map(),stars:new Map(),starEffects:0,unexpectedWrites:0,videoReads:0,documentPreviewReads:0};
 const audio=await fs.readFile(path.join(__dirname,'fixtures/covered-tone.mp3'));
 const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8/x8AAwMCAO+aM3sAAAAASUVORK5CYII=','base64'),hash=createHash('sha256').update(image).digest('hex');
 const animated=Buffer.from('R0lGODlhAgABAIEAAABkyAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAEAAAACwAAAAAAgABAAAIBQABAAgIACH5BAEQAAIALAAAAAABAAEAgQBkyPUyQQAAAAAAAAgEAAMEBAA7','base64');
 const gifHash=createHash('sha256').update(animated).digest('hex');
 const accounts=[{id:alpha,revisionId:revision,label:'Personal',address:'alice@fixture',protocol:'xmpp',createdAt:'2026-11-08T12:00:00Z'},{id:beta,revisionId:revision,label:'Work',address:'work@fixture',protocol:'xmpp',createdAt:'2026-11-08T12:00:00Z'}];
 const chats=[{id:chatA,accountId:alpha,title:'Family',address:'family@fixture',kind:'room'},{id:chatB,accountId:beta,title:'Team',address:'team@fixture',kind:'direct'}].map(c=>({...c,revisionId:revision,updatedAt:'2026-11-08T12:00:00Z',unreadCount:0,archived:false,favorite:false,lastMessage:'Shared reference'}));
 const items=Array.from({length:63},(_,n)=>{const kind=n<54?'image':n===54?'audio':n===55?'video':n<59?'link':'document',owner=n<2?chats[0]:chats[n%2],url=kind==='link'?'https://social.example.test/post/'+n:'https://files.example.test/'+(kind==='document'?'invoice-'+n+'.pdf':kind==='audio'?'recording.mp3':kind==='video'?'video.mp4':'photo-'+n+'.png'),message={id:id(100+(n<2?0:n)),revisionId:revision,accountId:owner.accountId,conversationId:owner.id,sender:{id:id(20+n%2),displayName:n<2?'Bob':'Sender '+n},originalText:n<2?'Exact original 😀\r\nhttps://files.example.test/photo-0.png\r\nhttps://files.example.test/photo-1.png':'Caption café '+n+'\n'+url,createdAt:n<2?'2026-11-08T12:00:00Z':n===2?'2026-11-01T01:00:00Z':new Date(Date.UTC(2026,9,33-n,12)).toISOString(),isOwn:false,sendState:'received'};return{id:id(500+n),revisionId:revision,kind,url,fileName:kind==='link'?'':decodeURIComponent(new URL(url).pathname.split('/').at(-1)),accountLabel:accounts.find(a=>a.id===owner.accountId).label,conversationTitle:owner.title,message,...(['image','link'].includes(kind)?{preview:{id:id(300+n),revisionId:revision,accountId:message.accountId,conversationId:message.conversationId,messageId:message.id,url,kind,state:'ready',downloadState:'not_downloaded',...(kind==='link'?{title:'Article <script>safe</script> café',description:'Useful metadata',imageHash:hash}:{}),updatedAt:'2026-11-08T12:00:00Z'}}:{})}});
 const favorites=items.slice(2,8).map(({message})=>({
  message,
  conversation:chats.find(chat=>chat.id===message.conversationId),
  star:{messageId:message.id,accountId:message.accountId,conversationId:message.conversationId,starred:true,revisionId:revision,updatedAt:message.createdAt},
 }));
 const schedules=Array.from({length:6},(_,n)=>({
  conversation:chats[n%2],
  message:{...favorites[n].message,id:id(700+n),isOwn:true,sendState:'queued',
   composition:{originalText:'Scheduled message '+n},scheduledAt:new Date(Date.UTC(2026,10,n<5?15:16,12+n)).toISOString()},
 }));
 const emit=(type='message.preview_changed',data={})=>{state.seq++;for(const stream of streams)stream.write(`id: ${engine}:${state.seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`)};
 const currentStar=messageId=>state.stars.get(messageId)||{messageId,accountId:items.find(i=>i.message.id===messageId)?.message.accountId||alpha,conversationId:items.find(i=>i.message.id===messageId)?.message.conversationId||chatA,starred:false,revisionId:null,updatedAt:null};
 const api=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://fixture');res.setHeader('Content-Type','application/json');const send=(code,data)=>{res.statusCode=code;res.end(JSON.stringify(data))};
  if (state.galleryItems && req.method==='POST'){
   const match=state.galleryItems.find(i=>u.pathname==='/api/v1/previews/'+i.preview.id+'/download');
   if(match)return send(200,match.preview);
  }
  const preview=items.find(i=>i.preview&&u.pathname===`/api/v1/previews/${i.preview.id}/download`);
  if(preview?.preview.downloadState==='ready'&&req.method==='POST')return send(200,preview.preview);
  if(preview&&req.method==='POST'){state.downloads.set(preview.id,(state.downloads.get(preview.id)||0)+1);Object.assign(preview.preview,{downloadState:'ready',imageHash:hash,fileHash:hash,fileMimeType:'image/png',fileSize:image.length,revisionId:id(900+state.seq)});send(200,preview.preview);emit();return}
  const starPath=u.pathname.match(/^\/api\/v1\/messages\/([^/]+)\/star$/);
  if(starPath){if(req.method==='PUT'){let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text),value={...currentStar(starPath[1]),starred:body.starred,revisionId:id(2000+state.starEffects),updatedAt:'2026-11-08T12:00:00Z'};state.stars.set(starPath[1],value);state.starEffects++;send(200,value);emit('message.star_changed',{star:value});return}return send(200,currentStar(starPath[1]))}
  if(req.method!=='GET'){state.unexpectedWrites++;return send(500,{status:500})}
  if(u.pathname==='/api/v1/engine')return send(200,{id:engine,role:'hosted',apiVersion:state.gallery?'0.49.0':'0.10.0',eventCursor:engine+':'+state.seq});
  if(u.pathname==='/api/v1/accounts')return send(200,{items:accounts});
  if(u.pathname.endsWith('/connection'))return send(200,{accountId:u.pathname.includes(beta)?beta:alpha,state:'connected',updatedAt:'2026-11-08T12:00:00Z'});
  if(u.pathname.endsWith('/history'))return send(200,{accountId:alpha,state:'complete',retainedMessages:600,conversations:2,updatedAt:'2026-11-08T12:00:00Z'});
  if(u.pathname.endsWith('/avatars'))return send(200,{items:[]});
  if(state.gallery&&u.pathname==='/api/v1/shared-content/image-context')return state.gallery(u,send);
  if(u.pathname==='/api/v1/shared-content'){
   const held=state.heldCatalog;if(held&&u.searchParams.get('type')===held.type){held.started();await held.wait}
   const type=u.searchParams.get('type'),limit=['video','audio'].includes(type)?100:50;
   state.catalogReads.push(Object.fromEntries(u.searchParams));assert.equal(u.searchParams.get('limit'),String(limit));if(state.mode==='unavailable')return send(503,{status:503});if(u.searchParams.get('cursor')&&!['page-2'].includes(u.searchParams.get('cursor')))return send(400,{status:400});
   const belongs=(item,type)=>['video','audio'].includes(type)?item.kind===type:type==='links'?item.kind==='link':type==='documents'?item.kind==='document':['image','audio','video'].includes(item.kind);
   const account=u.searchParams.get('accountId'),accounts=u.searchParams.getAll('accountIds');
   const conversation=u.searchParams.get('conversationId'),q=u.searchParams.get('q');
   const ids=u.searchParams.getAll('messageId');if(ids.length){assert(conversation);assert(ids.length<=100)}
   const scoped=items.filter(item=>(!account||item.message.accountId===account)&&(!accounts.length||accounts.includes(item.message.accountId))&&
    (!conversation||item.message.conversationId===conversation)&&(!ids.length||ids.includes(item.message.id))&&
    (!q||[item.url,item.fileName,item.message.originalText,item.preview?.title,item.preview?.description,item.message.sender.displayName,item.conversationTitle,item.accountLabel].join(' ').toLocaleLowerCase().includes(q.toLocaleLowerCase())));
   const selected=scoped.filter(item=>belongs(item,type));
   selected.sort((a,b)=>Date.parse(b.message.createdAt)-Date.parse(a.message.createdAt)||b.id.localeCompare(a.id));
   const start=u.searchParams.get('cursor')?limit:0,page=selected.slice(start,start+limit);
   const firstPageCounts=u.searchParams.get('includeFirstPageCounts')==='true'?
    Object.fromEntries(['media','links','documents'].map(type=>[type,Math.min(50,scoped.filter(item=>belongs(item,type)).length)])):undefined;
   if(state.mode==='foreign'&&page.length)return send(200,{items:[{...page[0],message:{...page[0].message,accountId:id(99)}}],indexing:{state:'complete',indexedMessages:600,totalMessages:600}});
   return send(200,{items:page,firstPageCounts,nextCursor:selected.length>start+limit?'page-2':undefined,indexing:{state:state.pending?'pending':'complete',indexedMessages:state.pending?250:600,totalMessages:600}});
  }
  if(u.pathname==='/api/v1/starred-messages'){
   const q=u.searchParams.get('q');
   return send(200,{items:favorites.filter(({message})=>!q||message.originalText.includes(q))});
  }
  if(u.pathname==='/api/v1/scheduled-messages'){
   const conversations=[...u.searchParams.getAll('conversationId'),...u.searchParams.getAll('conversationIds')];
   const selected=schedules.filter(({conversation})=>!conversations.length||conversations.includes(conversation.id));
   return send(200,{engineId:engine,items:selected});
  }
  if(u.pathname==='/api/v1/conversations')return send(200,{items:chats});
  for(const chat of chats){if(u.pathname===`/api/v1/conversations/${chat.id}`)return send(200,chat);if(u.pathname===`/api/v1/conversations/${chat.id}/messages`)return send(200,{items:[...new Map(items.filter(i=>i.message.conversationId===chat.id).map(i=>[i.message.id,i.message])).values()].slice(0,50)});const context=u.pathname.match(new RegExp('^/api/v1/conversations/'+chat.id+'/messages/([^/]+)/context$'));if(context){const source=items.find(i=>i.message.id===context[1]&&i.message.conversationId===chat.id);return source?send(200,{targetId:source.message.id,items:[source.message],hasOlder:false,hasNewer:true}):send(404,{status:404})}}
  if(u.pathname==='/api/v1/media/'+gifHash){res.setHeader('Content-Type','image/gif');res.end(animated);return}
  if(u.pathname.startsWith('/api/v1/media/')){res.setHeader('Content-Type','image/png');res.end(image);return}
  const content=u.pathname.match(/^\/api\/v1\/shared-content\/([^/]+)\/content$/);
  if(content){
   const item=items.find(item=>item.id===content[1]);
   if(item?.kind==='audio'){
    const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
    const start=match?Number(match[1]):0;
    const end=match?.[2]?Math.min(Number(match[2]),audio.length-1):audio.length-1;
    if(start>end){
     res.setHeader('Content-Range','bytes */'+audio.length);
     return send(416,{status:416});
    }
    res.setHeader('Content-Type','audio/mpeg');
    res.setHeader('Accept-Ranges','bytes');
    res.setHeader('Content-Length',end-start+1);
    if(match)res.setHeader('Content-Range',`bytes ${start}-${end}/${audio.length}`);
    res.writeHead(match?206:200);
    return res.end(audio.subarray(start,end+1));
   }
   if(item?.kind==='video')state.videoReads++;
   else if(item?.kind==='document'){
    assert.equal(req.headers.range,'bytes=0-65535');
    state.documentPreviewReads++;
   }
   return send(503,{status:503});
  }
  if(u.pathname.endsWith('/message-stars'))return send(200,{items:u.searchParams.getAll('messageId').map(currentStar)});
  if(u.pathname.endsWith('/previews'))return send(200,{items:items.filter(i=>i.preview&&u.searchParams.getAll('messageId').includes(i.message.id)).map(i=>i.preview)});
  if(u.pathname==='/api/v1/events'){res.setHeader('Content-Type','text/event-stream');res.write(': ready\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return}
  return send(404,{status:404});
 });api.listen(0,'127.0.0.1');await once(api,'listening');const allocation=http.createServer();allocation.listen(0,'127.0.0.1');await once(allocation,'listening');const port=allocation.address().port;await new Promise(r=>allocation.close(r));
 const child=spawn(process.env.OIE_WEB_BINARY||path.resolve(__dirname,'../../bin/oie-shared-content-ui'),['--role','bff','--listen','127.0.0.1:'+port,'--engine-url','http://127.0.0.1:'+api.address().port],{stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
 const base='http://127.0.0.1:'+port,browser=await chromium.launch({headless:true}),errors=[],external=[],findings=[],preference='oie.device.auto-image-downloads.v1';
 const until=async(fn,label)=>{for(let n=0;n<240;n++){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('Timed out: '+label+' '+stderr.slice(-1800))};const tile=(page,n)=>page.locator('[data-shared-item="'+items[n].id+'"]');
 async function holdFirstPage(page,match){
  let release;
  const gate=new Promise(resolve=>release=resolve);
  const handler=async route=>{await gate;await route.continue();};
  await page.route(match,handler);
  return {release,handler};
 }
 const watch=async context=>{await context.addInitScript(()=>{try{localStorage.setItem('oie.device.auto-video-previews.v1','false')}catch{}});await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==base){external.push(route.request().url());route.abort()}else route.continue()});context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)))};
 try{
  await until(async()=>{try{return(await fetch(base)).ok}catch{return false}},'BFF startup');
  // Two references share a source message. Only the marked URL is sticker artwork.
  {
   const originals=items.slice(0,2);
   for(const [i,item] of originals.entries()){
    items[i]={...item,message:{...item.message,stickerUrl:originals[0].url},
     preview:{...item.preview,imageHash:hash,fileHash:gifHash,fileMimeType:'image/gif',downloadState:'ready'}};
   }
   try{
    for(const [width,query] of [[1440,'section=media'],[375,'section=media'],[390,'chat='+chatA+'&open=details&infoView=shared&infoType=media']]){
     const caption=width===375?'': 'Festa!';
     items[0].message={...items[0].message,originalText:'> Original\n'+caption+'\n'+items[0].url,
      reply:{available:false,bodyText:[caption,items[0].url].filter(Boolean).join('\n')}};
     const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce',serviceWorkers:'block'});
     try{
      await watch(context);
      await context.addInitScript(({base,key})=>{
       if(location.origin===base)localStorage.setItem(key,'false');
      },{base,key:preference});
      const page=await context.newPage();
      await page.goto(base+'/?'+query);
      const sticker=tile(page,0),regular=tile(page,1);
      await sticker.scrollIntoViewIfNeeded();
      const style=card=>card.evaluate(el=>{
       const img=el.querySelector('.oie-preview-thumbnail'),rect=img.getBoundingClientRect();
       return {background:getComputedStyle(el).backgroundColor,border:getComputedStyle(el).border,
        fit:getComputedStyle(img).objectFit,width:rect.width,height:rect.height};
      });
      const assertArtworkFits=async()=>{
       const button=sticker.locator('.oie-preview-image-button');
       const frame=await button.boundingBox(),image=await button.locator('img').boundingBox();
       assert(image.width<=frame.width+1 && image.height<=frame.height+1);
       assert(Math.abs(image.x+image.width/2-frame.x-frame.width/2)<=1);
       assert(Math.abs(image.y+image.height/2-frame.y-frame.height/2)<=1);
       assert.equal(await button.getAttribute('aria-description'),caption||null);
      };
      const waitForSource=async suffix=>{
       for(const card of [sticker,regular]){
        await until(()=>card.locator('img.oie-preview-thumbnail').evaluate((img,end)=>
         img.complete && img.naturalWidth>0 && img.currentSrc.endsWith(end),suffix),'gallery image '+suffix);
       }
      };
      await waitForSource(hash);
      await assertArtworkFits();
      const compact=await style(sticker),normal=await style(regular);
      assert.equal(compact.background,normal.background);
      assert.equal(compact.border,normal.border);
      assert.equal(compact.fit,'contain');
      assert(compact.width>0 && compact.width<=160 && compact.height>0 && compact.height<=160);
      assert.equal(normal.fit,'cover');
      const before=await sticker.boundingBox();
      await page.emulateMedia({reducedMotion:'no-preference'});
      await waitForSource(gifHash+'?original=1');
      await assertArtworkFits();
      assert.deepEqual(await sticker.boundingBox(),before);
      await page.emulateMedia({reducedMotion:'reduce'});
      await waitForSource(hash);
      await sticker.locator('[data-preview-expand]').first().click();
      const opened=page.locator('#oie-image-viewer .oie-expanded-image');
      await until(()=>opened.evaluate(img=>img.complete&&img.naturalWidth>0&&img.currentSrc.startsWith('blob:')),'explicit GIF playback');
      assert.deepEqual(await opened.evaluate(async img=>Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()))),[...animated]);
     } finally { await context.close(); }
    }
   } finally { items.splice(0,2,...originals); }
  }
  // A paginated clip whose waveform read fails still exposes native playback.
  {
   const page=await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});
   await watch(page.context());
   await page.addInitScript(key=>localStorage.setItem(key,'false'),preference);
   await page.route('**/ui/shared-content/'+items[54].id+'/content?*',route=>
    route.request().headers().range==='bytes=0-20971519'
     ? route.fulfill({status:503,contentType:'application/problem+json',body:'{}'}) : route.continue());
   const failed=page.waitForResponse(response=>response.url().includes(items[54].id+'/content')&&response.status()===503);
   await page.goto(base+'/?section=media&lang=en');
   const card=tile(page,54);
   await page.locator('[data-shared-item]').first().waitFor();
   await page.locator('#shared-content-scroll').evaluate(scroll=>scroll.scrollTop=scroll.scrollHeight);
   await card.scrollIntoViewIfNeeded();
   await failed;
   await card.getByRole('button',{name:/^Play audio/}).click();
   const native=card.locator('audio[controls]');
   await native.waitFor();
   await page.waitForFunction(audio=>audio.currentTime>.05&&!audio.error,await native.elementHandle());
   await page.close();
  }
  // The native player uses the card menu for recovery and original downloads.
  {
   const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
   await watch(page.context());
   await page.addInitScript(key=>{
    localStorage.setItem(key,'false');
    // Exercise the native-only path while still allowing the browser to decode audio.
    HTMLMediaElement.prototype.canPlayType=()=> '';
   },preference);
   let unavailable=true;
   const item=items[54];
   await page.route('**/ui/shared-content/'+item.id+'/content?*',route=>
    unavailable ? route.fulfill({status:503,contentType:'application/problem+json',body:'{}'}) : route.continue());
   await page.goto(base+'/?section=media&lang=en');
   await page.locator('[data-shared-item]').first().waitFor();
   await page.locator('#shared-content-scroll').evaluate(scroll=>scroll.scrollTop=scroll.scrollHeight);
   const card=tile(page,54),menu=card.locator('[data-shared-menu-trigger]');
   await card.scrollIntoViewIfNeeded();
   const native=card.locator('audio[data-audio-player]');
   const controls=card.locator('[data-message-audio]');
   const retry=card.getByRole('menuitem',{name:'Try again',exact:true});
   assert.equal(await card.locator('button[data-audio-retry]').count(),0);
   await menu.click();
   await card.getByRole('menuitem',{name:'Download audio',exact:true}).waitFor();
   assert.equal(await retry.count(),0);
   await page.keyboard.press('Escape');
   const height=(await controls.boundingBox()).height;
   await native.evaluate(player=>{player.focus();void player.play().catch(()=>{});});
   await native.waitFor({state:'hidden'});
   assert.equal((await controls.boundingBox()).height,height);
   await until(()=>menu.evaluate(trigger=>trigger===document.activeElement),'failed audio returns focus to its menu');
   async function openAudioMenu() {
    await menu.press('Enter');
    // Keyboard opening focuses the first item after the dropdown is positioned.
    await until(()=>card.getByRole('menu').evaluate(panel=>
     document.activeElement===panel.querySelector('[role="menuitem"]') &&
     getComputedStyle(panel).opacity==='1' && panel.getAnimations().length===0
    ),'audio menu opened with keyboard focus');
   }
   unavailable=false;
   await openAudioMenu();
   await retry.waitFor();
   await retry.press('Enter');
   await page.waitForFunction(player=>player.currentTime>.05&&!player.error,await native.elementHandle());
   await until(()=>menu.evaluate(trigger=>trigger===document.activeElement&&trigger.getAttribute('aria-expanded')==='false'),'audio retry closes only its menu and restores focus');
   assert.equal((await controls.boundingBox()).height,height);
   await openAudioMenu();
   const downloadAction=card.getByRole('menuitem',{name:'Download audio',exact:true});
   await downloadAction.waitFor();
   assert.equal(await retry.count(),0);
   const [file]=await Promise.all([page.waitForEvent('download'),downloadAction.press('Enter')]);
   assert.deepEqual(await fs.readFile(await file.path()),audio);
   await page.close();
  }
  // A metadata refresh updates the label without replacing or pausing the player.
  {
   const page=await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});
   await watch(page.context());
   await page.addInitScript(key=>localStorage.setItem(key,'false'),preference);
   const item=items[54];
   const original={...item};
   item.message={...item.message,createdAt:'2026-11-25T12:00:00Z'};
   try{
    await page.goto(base+'/?section=media&lang=en');
    const card=tile(page,54);
    const slider=card.getByRole('slider',{name:'Audio position'});
    await slider.waitFor();
    const audio=await card.locator('audio').elementHandle();
    await audio.evaluate(node=>{ node.loop=true; window.originalCatalogAudio=node; });
    await card.getByRole('button',{name:/^Play audio/}).click();
    await page.waitForFunction(node=>node.currentTime>.05,audio);
    await slider.focus();
    const version=await card.getAttribute('data-shared-record-version');
    item.fileName='Renamed recording.mp3';
    item.message={...item.message,revisionId:id(9898)};
    emit('account.history_changed');
    await until(async()=>await card.getAttribute('data-shared-record-version')!==version,'audio metadata update');
    assert.equal(await card.locator('.oie-audio-card > strong').textContent(),item.fileName);
    assert(await audio.evaluate(node=>node===window.originalCatalogAudio&&node.isConnected&&!node.paused));
    assert(await slider.evaluate(node=>node===document.activeElement));
    await card.getByRole('button',{name:'Pause audio · '+item.fileName,exact:true}).click();
    assert(await audio.evaluate(node=>node.paused));
    await card.getByRole('button',{name:/^Play audio/}).click();
    await page.waitForFunction(node=>!node.paused,audio);
    item.url='https://files.example.test/replacement.mp3';
    item.message={...item.message,originalText:item.url,revisionId:id(9899)};
    emit('account.history_changed');
    await page.waitForFunction(node=>!node.isConnected&&node.paused,audio);
    assert(await card.locator('audio').evaluate(node=>node.paused));
   }finally{
    Object.assign(item,original);
    await page.close();
   }
  }
  // Closing the details drawer releases its audio and keeps narrow controls usable.
  {
   const page=await browser.newPage({viewport:{width:320,height:800},serviceWorkers:'block'});
   await watch(page.context());
   await page.addInitScript(key=>localStorage.setItem(key,'false'),preference);
   const item=items[54];
   await page.goto(base+'/?chat='+item.message.conversationId+'&open=details&infoView=shared&infoType=media&lang=en');
   const card=page.locator('#info-shared-results [data-shared-item="'+item.id+'"]');
   await card.scrollIntoViewIfNeeded();
   const slider=card.getByRole('slider',{name:'Audio position'});
   await slider.waitFor();
   const play=card.getByRole('button',{name:/^Play audio/});
   const playBox=await play.boundingBox();
   const waveBox=await slider.boundingBox();
   assert(waveBox.width>=24&&playBox.x+playBox.width<waveBox.x);
   const audio=await card.locator('audio').elementHandle();
   await audio.evaluate(node=>{node.loop=true;});
   await play.click();
   await page.waitForFunction(node=>node.currentTime>.05,audio);
   await page.keyboard.press('Escape');
   await page.getByRole('dialog',{name:'Conversation details',exact:true}).waitFor({state:'hidden'});
   await page.waitForFunction(node=>node.paused&&!node.hasAttribute('src'),audio);
   await page.close();
  }

  for(const {width,locale,mode,columns} of [
   {width:390,locale:'pt-BR',mode:'light',columns:1},
   {width:1440,locale:'en',mode:'dark',columns:3},
   {width:2160,locale:'pt-BR',mode:'dark',columns:5},
  ]){
   const ctx=await browser.newContext({viewport:{width,height:900},locale,timezoneId:'America/Sao_Paulo'});
   await watch(ctx);
   await ctx.addInitScript(key=>{if(location.origin!=='null')localStorage.setItem(key,'false')},preference);
   const p=await ctx.newPage();
   const open=section=>p.goto(base+'/?section='+section+'&contentType=links&lang='+locale+'&theme='+mode);
   const closeTo=(actual,expected,label)=>assert(Math.abs(actual-expected)<=1,JSON.stringify({width,label,actual,expected}));
   const geometry=selector=>p.locator(selector).evaluate(grid=>{
    const bounds=node=>node.getBoundingClientRect().toJSON();
    const items=[...grid.querySelectorAll('[data-favorite-source], .oie-agenda-card, [data-shared-item]')].map(bounds);
    const days=[...grid.querySelectorAll('.oie-agenda-day:not([hidden])')].map(bounds);
    return {grid:bounds(grid),items,days,columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
     title:bounds(document.querySelector('.oie-shared-header :is(h1,h2)')),
     overflow:[document.documentElement,document.getElementById('workspace'),grid].some(node=>node.scrollWidth>node.clientWidth+1)};
   });
   await open('media');
   const media=await geometry('#shared-content-results .oie-shared-grid');
   await open('favorites');
   await p.locator('#favorites-results[data-masonry]').waitFor();
   const starred=await geometry('#favorites-results');
   await open('scheduled');
   const scheduled=await geometry('#scheduled-results .oie-schedule-list');
   assert.equal(starred.items.length,6);
   assert.equal(scheduled.items.length,6);
   assert.equal(await p.locator('[data-schedule-agenda]').getByRole('listitem').count(),6);
   for(const result of [starred,scheduled]){
    closeTo(result.grid.x,media.grid.x,'result alignment');
    closeTo(result.grid.right,media.grid.right,'available result width');
    closeTo(result.title.x,media.title.x,'heading alignment');
    assert.equal(result.columns,columns);
    assert.equal(result.overflow,false);
   }
   assert.equal(new Set(starred.items.map(item=>item.x)).size,starred.columns);
   assert.equal(new Set(scheduled.items.slice(0,5).map(item=>item.x)).size,scheduled.columns);
   assert.equal(scheduled.days.length,2);
   for(const day of scheduled.days)closeTo(day.width,scheduled.grid.width,'date spans every column');
   assert(scheduled.days[1].top>=Math.max(...scheduled.items.slice(0,5).map(item=>item.bottom)));
   closeTo(scheduled.items[5].x,scheduled.items[0].x,'next day starts at the first column');

   // Keep the heading and current cards steady while the agenda filter is pending.
   const filter=p.locator('#schedule-conversation');
   const trigger=filter.getByRole('combobox');
   await trigger.click();
   const match=url=>url.pathname==='/'&&url.searchParams.get('scheduleConversation')===chatA;
   const held=await holdFirstPage(p,match);
   try{
    await filter.locator('[role=option][data-value="'+chatA+'"]').click();
    await p.locator('#scheduled-results[aria-busy=true]').waitFor();
    await p.evaluate(()=>{window.agendaRects=[];window.sampleAgenda=true;const sample=()=>{
     if(!window.sampleAgenda)return;
     window.agendaRects.push([...document.querySelectorAll('.oie-shared-header,[data-agenda-filter-control],.oie-agenda-card')].map(node=>{
      const {x,y,width,height}=node.getBoundingClientRect();return [x,y,width,height];
     }));
     requestAnimationFrame(sample);
    };requestAnimationFrame(sample)});
    await p.waitForTimeout(150);
    const frames=await p.evaluate(()=>{window.sampleAgenda=false;return window.agendaRects});
    assert(frames.length>2,'pending filter has painted frames');
    for(const frame of frames.slice(1))frame.forEach((rect,i)=>rect.forEach((value,k)=>closeTo(value,frames[0][i][k],'pending filter geometry')));
   }finally{held.release()}
   await p.waitForURL(match);
   assert.equal(await p.locator('[data-scheduled-row]').count(),3);
   await p.keyboard.press('Escape');
   await until(()=>trigger.evaluate(node=>node===document.activeElement),'agenda filter restores focus');
   await p.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});
   const violations=await p.evaluate(async()=> (await axe.run(document.querySelector('#scheduled-results'),{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}})).violations.map(({id})=>id));
   assert.deepEqual(violations,[]);
   await ctx.close();
  }
  findings.push('Favorites and Scheduled align with Media & links at 390, 1440 and 2160 px; same-day schedules fill available columns and stay put during filtering');
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'en',timezoneId:'America/Sao_Paulo'});await watch(context);await context.addInitScript(key=>{if(location.origin!=='null')localStorage.setItem(key,'false');window.copied=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}})},preference);const page=await context.newPage(),accountRequests=[];let pageDocuments=0;page.on('request',request=>{const url=new URL(request.url());if(request.isNavigationRequest()&&request.resourceType()==='document')pageDocuments++;if(url.origin===base&&url.pathname==='/'&&url.searchParams.has('q'))accountRequests.push({q:url.searchParams.get('q'),account:url.searchParams.get('account'),cursor:url.searchParams.get('contentCursor')})});
  const chatURL=`${base}/?chat=${chatA}&account=${alpha}&lang=en&theme=dark`;await page.goto(chatURL);const draft='Draft survives gallery and source navigation 😀';await page.evaluate(value=>localStorage.setItem(['oie.draft.v1',document.body.dataset.engineId,document.body.dataset.accountId,document.body.dataset.conversationId].join(':'),JSON.stringify({text:value,key:'',pending:false})),draft);
  const query=new URLSearchParams({section:'media',lang:'en',theme:'dark'});
  const mediaEntry=url=>url.pathname==='/'&&url.searchParams.get('section')==='media'&&!url.searchParams.get('contentType');
  const heldEntry=await holdFirstPage(page,mediaEntry);
  await page.locator('#desktop-navigation').getByRole('link',{name:'Media & links',exact:true}).click();
  const entrySkeleton=page.locator('[data-shared-entry-skeleton]');
  try{
   await entrySkeleton.waitFor({state:'visible'});
   assert.equal(await entrySkeleton.getAttribute('data-content-type'),'media');
   assert.equal(await entrySkeleton.locator('.oie-shared-placeholder').count(),6);
   assert.deepEqual(await entrySkeleton.boundingBox(),await page.locator('.oie-main').boundingBox());
   assert(await page.locator('#desktop-navigation').isVisible());
  }finally{heldEntry.release();}
  await page.locator('#shared-content-scroll').waitFor({state:'visible'});
  await page.unroute(mediaEntry,heldEntry.handler);
  await page.goto(base+'/?'+query);assert.equal(await page.locator('#conversation-list').count(),0);assert.equal(await page.locator('#shared-content-search button[type=submit]').count(),0);assert.equal(await page.locator('[data-shared-item]').count(),50);assert(await page.locator('[data-shared-indexing]').isVisible());assert.equal(state.downloads.size,0);assert((await tile(page,2).locator('xpath=..').locator('xpath=..').locator('h3.oie-shared-month').textContent()).includes('October'));
  assert.equal(await page.locator('#shared-content-pagination [data-shared-page]').getAttribute('data-shared-first-page-documents'),'4');
  await tile(page,2).evaluate(node=>{window.timeZoneBoundaryTile=node;});
  await page.locator('[data-navigation-settings]:visible').click();
  const settings=page.getByRole('dialog',{name:'Settings',exact:true});
  const timeZone=settings.getByRole('combobox',{name:'Display time zone'});
  const chooseTimeZone=async(query,value)=>{
   await timeZone.click();
   const picker=settings.locator('#settings-time-zone');
   await picker.locator('[data-combobox-search]').fill(query);
   await picker.getByRole('option').and(picker.locator('[data-value="'+value+'"]')).click();
  };
  const month=tile(page,2).locator('xpath=../..').locator('.oie-shared-month');
  await chooseTimeZone('UTC','UTC');
  await until(async()=> (await month.textContent()).includes('November'),'display time zone moves the tile across the month boundary');
  assert(await tile(page,2).evaluate(node=>node===window.timeZoneBoundaryTile));
  await chooseTimeZone('System time zone','');
  await until(async()=> (await month.textContent()).includes('October'),'system time zone restores the grouping');
  await settings.getByRole('button',{name:'Close',exact:true}).click();
  await settings.waitFor({state:'hidden'});
  assert.equal(await page.locator('[data-shared-item][data-shared-conversation="'+chatA+'"]').count()>0,true);assert.equal(await page.locator('[data-shared-item][data-shared-conversation="'+chatB+'"]').count()>0,true);const duplicateIDs=await page.evaluate(()=>[...document.querySelectorAll('[id]')].map(el=>el.id).filter((id,index,ids)=>ids.indexOf(id)!==index));assert.deepEqual(duplicateIDs,[]);
  assert.equal(await page.locator('[data-shared-item] button[data-preview-download]').count(),0);
  const imageFrame=tile(page,0).locator('.oie-image-preview');
  const beforeLoad=await imageFrame.boundingBox();
  await tile(page,0).locator('[data-shared-menu-trigger]').click();
  await tile(page,0).getByRole('menuitem',{name:'Load image',exact:true}).click();
  await until(async()=>await tile(page,0).locator('[data-preview-id]').getAttribute('data-preview-download')==='ready','manual retained image');
  assert.equal(state.downloads.size,1);
  assert.equal((await imageFrame.boundingBox()).height,beforeLoad.height);
  await tile(page,0).locator('[data-preview-expand]').first().click();
  await page.locator('#oie-image-viewer').waitFor({state:'visible'});
  assert.equal(await page.locator('.oie-viewer-sender strong').textContent(),'Bob');
  const viewerStar=page.locator('.oie-viewer-header [data-star-message]');
  await until(async()=>await viewerStar.getAttribute('data-star-message')===items[0].message.id&&!await viewerStar.isHidden(),'source star available');
  await viewerStar.click();
  await until(async()=>await viewerStar.getAttribute('aria-pressed')==='true','source star current');
  assert.equal(state.starEffects,1);
  assert.equal(state.stars.get(items[0].message.id).conversationId,chatA);
  await page.locator('#oie-image-viewer [data-viewer-action=close]').click();
  await tile(page,0).locator('[data-shared-menu-trigger]').click();
  assert.equal(await tile(page,0).getByRole('menuitem',{name:'Load image',exact:true}).count(),0);
  await page.keyboard.press('Escape');
  await tile(page,1).locator('[data-shared-menu-trigger]').click();
  await tile(page,1).getByRole('menuitem',{name:'Load image',exact:true}).click();
  await until(async()=>await tile(page,1).locator('[data-preview-id]').getAttribute('data-preview-download')==='ready','second image');
  await tile(page,1).locator('[data-preview-expand]').first().click();
  await until(async()=>await viewerStar.getAttribute('aria-pressed')==='true','same source second image');
  assert.equal(await page.locator('.oie-viewer-sender strong').textContent(),'Bob');
  assert.equal(state.starEffects,1);
  await page.locator('#oie-image-viewer [data-viewer-action=close]').click();
  findings.push('Full main pane aggregates50 refs across chats/accounts; local month grouping respects device timezone; duplicate IDs0; auto opt-out sends nothing until explicit request;2 images share one source identity and Star without duplicate effects');
  const audioSource=url=>url.pathname===`/ui/shared-content/${items[54].id}/content`;
  const heldAudio=await holdFirstPage(page,audioSource);
  const beforeOlder=page.url();await page.locator('#shared-content-scroll').evaluate(scroll=>scroll.scrollTop=scroll.scrollHeight);await until(async()=>await page.locator('[data-shared-item]').count()===56,'older cards appended');assert.equal(page.url(),beforeOlder);assert.equal(new URL(page.url()).searchParams.get('contentCursor'),null);assert.equal(await page.locator('audio').count(),1);assert.equal(await page.locator('video[src],video source').count(),0);assert.equal(await tile(page,55).locator('video[controls][playsinline][preload=none]').count(),1);assert.equal(state.videoReads,0);assert.equal(await tile(page,54).locator('[data-shared-reference]').count(),0);assert.equal(await tile(page,54).locator('[data-shared-menu-trigger]').count(),1);
  const audioCard=tile(page,54);
  const controls=audioCard.locator('[data-message-audio]');
  const playAudio=audioCard.getByRole('button',{name:/^Play audio/});
  await audioCard.scrollIntoViewIfNeeded();
  const slider=audioCard.getByRole('slider',{name:'Audio position'});
  try{
   await playAudio.waitFor();
   assert.equal(await audioCard.locator('.oie-shared-kind').count(),0);
   const before=await controls.boundingBox();
   const rail=await audioCard.boundingBox();
   assert(before.width>rail.width-26,'controls use the card width');
   assert(before.x>=rail.x && before.x+before.width<=rail.x+rail.width);
   heldAudio.release();
   await slider.waitFor();
   assert.deepEqual(await controls.boundingBox(),before);
   const waveform = await slider.boundingBox();
   const play = await playAudio.boundingBox();
   const duration = await controls.locator('[data-message-audio-time]').boundingBox();
   const centerY=box=>box.y+box.height/2;
   assert(Math.abs(centerY(play)-centerY(waveform))<=1,'play and waveform share a center line');
   assert(Math.abs(centerY(play)-centerY(duration))<=1,'play and duration share a center line');
   assert(play.x+play.width<waveform.x && waveform.x+waveform.width<=duration.x,'controls fit side by side');
   await playAudio.click();
   await page.waitForFunction(node=>node.ended&&node.currentTime>.5&&!node.error,
    await controls.locator('audio').elementHandle());
  }finally{
   heldAudio.release();
   await page.unroute(audioSource,heldAudio.handler);
  }
  const categories=page.locator('#shared-search-results [data-navbar-secondary] nav');
  const selectedCategoryStyle=await categories.locator('[aria-current=page]').getAttribute('class');
  const otherCategoryStyle=await categories.locator('[data-shared-tab=links]').getAttribute('class');
  assert.notEqual(selectedCategoryStyle,otherCategoryStyle);
  // A pending tab request keeps the shell, old cards and viewport intact.
  await page.locator('#shared-content-scroll').evaluate(scroll=>scroll.scrollTop=800);
  const viewport=await page.evaluate(()=>{const ids=['oie-app','shared-content-search','shared-search','shared-search-results','shared-content-scroll'];window.tabNodes=ids.map(id=>document.getElementById(id));return{rect:document.getElementById('shared-content-scroll').getBoundingClientRect().toJSON(),scroll:document.getElementById('shared-content-scroll').scrollTop}});
  // Refresh Links while Media is open, before Links has ever been visited.
  const addedLink={...items[56],id:id(5000),url:'https://social.example.test/post/added',preview:undefined};
  await page.evaluate(()=>document.addEventListener('oie:shared-refresh',event=>{
   window.refreshedLinkCount=event.detail.querySelector('#live-shared-pagination [data-shared-page]')?.dataset.sharedFirstPageLinks;
  }));
  items.push(addedLink);emit();
  await page.waitForFunction(()=>window.refreshedLinkCount==='4');
  let releaseTab,startedTab;const tabGate=new Promise(resolve=>releaseTab=resolve),tabStarted=new Promise(resolve=>startedTab=resolve);
  const linksRoute=url=>url.pathname==='/'&&url.searchParams.get('contentType')==='links',holdLinks=async route=>{startedTab();await tabGate;await route.continue()};await page.route(linksRoute,holdLinks);
  await categories.locator('[data-shared-tab=links]').press('Enter');await tabStarted;
  assert.equal(await page.locator('[data-shared-item]').count(),56);assert.equal(await page.locator('#shared-content-scroll').getAttribute('aria-busy'),'true');
  const catalogSkeleton=page.locator('[data-shared-skeleton]');
  await catalogSkeleton.waitFor({state:'visible'});
  assert.equal(await catalogSkeleton.getAttribute('data-content-type'),'links');
  assert.equal(await catalogSkeleton.locator('.oie-shared-placeholder').count(),4,'first switch uses the refreshed count for the unvisited tab');
  assert(await catalogSkeleton.locator('.oie-shared-placeholder').evaluateAll(cards=>new Set(cards.map(card=>card.getBoundingClientRect().x)).size>1));
  assert.deepEqual(await page.locator('#shared-content-scroll').evaluate(node=>node.getBoundingClientRect().toJSON()),viewport.rect);assert.equal(await page.locator('#shared-content-scroll').evaluate(node=>node.scrollTop),viewport.scroll);
  releaseTab();
  await until(async()=>await page.locator('[data-shared-tab=links]').getAttribute('aria-current')==='page'&&await page.locator('[data-shared-item]').count()===4,'partial links settle');
  assert.equal(await categories.locator('[aria-current=page]').count(),1);
  assert.equal(await categories.locator('[data-shared-tab=links]').getAttribute('class'),selectedCategoryStyle);
  assert.equal(await categories.locator('[data-shared-tab=media]').getAttribute('class'),otherCategoryStyle);
  await page.waitForFunction(()=>document.querySelector('#shared-content-results [data-masonry-grid][data-masonry]'));
  const linkColumns=await page.locator('#shared-content-results [data-shared-item]').evaluateAll(cards=>{
   const columns=new Map();
   for(const card of cards){
    const rect=card.getBoundingClientRect();
    if(!columns.has(rect.x))columns.set(rect.x,[]);
    columns.get(rect.x).push({top:rect.top,bottom:rect.bottom});
   }
   return [...columns.values()];
  });
  assert.equal(linkColumns.length,3);
  const stacked=linkColumns.find(column=>column.length===2);
  assert(stacked&&Math.abs(stacked[1].top-stacked[0].bottom-17)<=1,'short link cards use their own column height');
  await page.unroute(linksRoute,holdLinks);
  assert(await page.evaluate(()=>tabNodes.every(node=>node===document.getElementById(node.id))),'tab navigation replaced persistent shell nodes');assert.equal(await page.locator('#shared-content-search input[name=contentType]').inputValue(),'links');assert.deepEqual(await page.locator('#shared-content-scroll').evaluate(node=>node.getBoundingClientRect().toJSON()),viewport.rect);
  await page.goBack();await until(async()=>await page.locator('[data-shared-item]').count()===56&&await page.locator('#shared-content-scroll').evaluate(node=>node.scrollTop)===viewport.scroll,'Back restores media window and scroll');
  await page.goForward();await until(async()=>await page.locator('[data-shared-tab=links]').getAttribute('aria-current')==='page'&&await page.locator('[data-shared-item]').count()===4,'Forward restores links');
  assert(await page.evaluate(()=>tabNodes.every(node=>node===document.getElementById(node.id))),'tab history replaced persistent shell nodes');
  await catalogSkeleton.waitFor({state:'hidden'});
  items.pop();emit();
  await until(async()=>await page.locator('[data-shared-item]').count()===3,'link snapshot returns to three cards');
  await page.emulateMedia({reducedMotion:'reduce'});await until(async()=>(await page.locator('[data-shared-tab=media]').getAttribute('hx-swap')).includes('swap:0ms'),'reduced motion removes swap delay');assert.equal(await page.locator('#shared-content-scroll').evaluate(node=>getComputedStyle(node).transitionDuration),'0s');await page.emulateMedia({reducedMotion:'no-preference'});
  findings.push('Category tabs preserve shell/input/viewport DOM identity and dimensions during delayed requests, retain old cards until arrival, restore paginated media scroll with Back/Forward, align hidden form and active tab, and remove fade/delay for reduced motion');
  assert.equal(new URL(page.url()).searchParams.get('contentCursor'),null);await until(async()=>await page.locator('[data-shared-item]').count()===3,'links page ready');assert.equal(await page.locator('[data-shared-item]').count(),3);assert.equal(await page.locator('#shared-content-results script').count(),0);assert((await page.locator('#shared-content-results').textContent()).includes('Article <script>safe</script> café'));
  let releaseCatalog,startedCatalog;const catalogGate=new Promise(resolve=>releaseCatalog=resolve),catalogStarted=new Promise(resolve=>startedCatalog=resolve);state.heldCatalog={type:'documents',wait:catalogGate,started:startedCatalog};
  await page.locator('[data-shared-tab=documents]').click();await catalogStarted;await page.locator('[data-shared-tab=media]').click();await until(async()=>await page.locator('[data-shared-tab=media]').getAttribute('aria-current')==='page'&&await page.locator('[data-shared-item]').count()===56,'newer media request wins');releaseCatalog();state.heldCatalog=null;await page.waitForTimeout(200);assert.equal(await page.locator('[data-shared-tab=media]').getAttribute('aria-current'),'page');assert.equal(await page.locator('#shared-content-search input[name=contentType]').inputValue(),'media');assert.equal(await page.locator('[data-document-item]').count(),0);
  await page.locator('[data-shared-tab=links]').click();await until(async()=>await page.locator('[data-shared-tab=links]').getAttribute('aria-current')==='page'&&await page.locator('[data-shared-item]').count()===3,'links after overlapping category requests');findings.push('A delayed Documents response cannot overwrite a newer Media selection or its URL/form state');
  await page.locator('#shared-search').fill('CAFÉ');await until(()=>new URL(page.url()).searchParams.get('q')==='CAFÉ','typing updates the main query without Search');
  const picker=page.locator('#shared-account[data-combobox]'),trigger=page.getByRole('combobox',{name:'Accounts',exact:true}),pickerSearch=picker.locator('[data-combobox-search]'),storageKey='goshtoso:combobox:shared-account:selected';
  const selected=()=>page.locator('#shared-content-search').evaluate(form=>new FormData(form).getAll('contentAccount').sort().join(','));
  assert.equal(await picker.getAttribute('data-combobox-persist'),'false');await page.evaluate(({key,value})=>sessionStorage.setItem(key,JSON.stringify([value])),{key:storageKey,value:alpha});
  const beforeSelection=page.url(),beforeSelectionRequests=accountRequests.length,beforeSelectionDocuments=pageDocuments;await trigger.focus();await page.keyboard.press('Enter');await pickerSearch.waitFor({state:'visible'});assert.equal(await pickerSearch.getAttribute('aria-label'),'Search accounts');
  await pickerSearch.fill('Work');assert.equal(await picker.getByRole('option').count(),1);assert(await picker.getByRole('option',{name:'Work',exact:true}).isVisible());
  const workRow=picker.getByRole('option',{name:'Work',exact:true});
  assert(await workRow.locator('[data-avatar-account="'+beta+'"][data-avatar-address="work@fixture"] [data-avatar-initials]').isVisible());
  const optionLayout=()=>workRow.evaluate(row=>{
   const checkbox=row.querySelector('input[type=checkbox]').getBoundingClientRect();
   const avatar=row.querySelector('[data-avatar-initials] > *');
   const name=row.querySelector('[data-combobox-option-label]').getBoundingClientRect();
   const bounds=avatar.getBoundingClientRect();
   return {ordered:checkbox.right<=bounds.left && bounds.right<=name.left,hasBorder:avatar.classList.contains('border-2'),size:[bounds.width,bounds.height]};
  });
  await until(async()=> (await optionLayout()).size.every(value=>value===24),'account picker opening transition settles');
  assert.deepEqual(await optionLayout(),{ordered:true,hasBorder:true,size:[24,24]});
  assert(!(await workRow.innerText()).includes('work@fixture'));
  await pickerSearch.fill('work@fixture');assert.equal(await picker.getByRole('option').count(),1);assert.deepEqual(await page.locator('#shared-content-search').evaluate(form=>new FormData(form).getAll('q')),['CAFÉ']);await page.waitForTimeout(350);assert.equal(page.url(),beforeSelection);assert.equal(accountRequests.length,beforeSelectionRequests,'picker typeahead stays local');
  await page.keyboard.press('ArrowDown');await until(async()=>await picker.getByRole('option',{name:'Work',exact:true}).evaluate(option=>document.activeElement===option),'keyboard focuses filtered Work option');await page.keyboard.press('Enter');await until(async()=>await selected()===beta&&new URL(page.url()).searchParams.get('contentAccount')===beta,'keyboard account choice applies immediately');assert.equal(accountRequests.length,beforeSelectionRequests+1);assert.equal(pageDocuments,beforeSelectionDocuments);assert.equal(new URL(page.url()).searchParams.get('contentCursor'),null);assert.equal(new URL(page.url()).searchParams.get('contentType'),'links');
  assert.equal((await trigger.innerText()).trim(),'Work');assert.equal(await page.locator('body').getAttribute('data-account-id'),'');
  assert.deepEqual(new URL(page.url()).searchParams.getAll('q'),['CAFÉ']);assert.deepEqual(state.catalogReads.at(-1).q,'CAFÉ');await until(async()=>await page.locator('[data-shared-item]').count()===1,'filtered Work link');assert.equal(await page.locator('[data-shared-conversation="'+chatA+'"]').count(),0);
  const filteredDocs=url=>url.pathname==='/'&&url.searchParams.get('contentType')==='documents'&&url.searchParams.get('contentAccount')===beta;
  const heldDocs=await holdFirstPage(page,filteredDocs);
  await page.locator('[data-shared-tab=documents]').click();
  try{
   await catalogSkeleton.waitFor({state:'visible'});
   assert.equal(await catalogSkeleton.locator('.oie-shared-placeholder').count(),2,'first switch uses the current search and account');
  }finally{heldDocs.release();}
  await page.waitForURL(filteredDocs);
  await page.unroute(filteredDocs,heldDocs.handler);await until(async()=>await page.locator('[data-document-item]').count()===2&&await selected()===beta,'document fragment retains account');assert.equal((await trigger.innerText()).trim(),'Work');
  await page.goBack();await until(async()=>new URL(page.url()).searchParams.get('contentType')==='links'&&await selected()===beta,'Back retains URL account');await page.goForward();await until(async()=>new URL(page.url()).searchParams.get('contentType')==='documents'&&await selected()===beta,'Forward retains URL account');
  await page.reload();await until(async()=>await selected()===beta,'reload ignores stale stored account');assert.equal((await trigger.innerText()).trim(),'Work');assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),storageKey),JSON.stringify([alpha]));
  assert.deepEqual(new URL(page.url()).searchParams.getAll('q'),['CAFÉ']);assert.equal(await page.locator('audio,video,[data-preview-download]').count(),0);
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  await trigger.click();
  const workOption=picker.getByRole('option',{name:'Work',exact:true});
  assert.equal(await workOption.getAttribute('aria-selected'),'true');
  assert(await workOption.locator('input[type=checkbox]').isChecked());
  const personalOption=picker.getByRole('option',{name:'Personal',exact:true});
  await personalOption.click();
  await until(async()=>await selected()===[alpha,beta].sort().join(',')&&new URL(page.url()).searchParams.getAll('contentAccount').length===2&&await page.locator('[data-document-item]').count()===4,'select two accounts');
  assert.equal(await trigger.getAttribute('aria-expanded'),'true');
  assert(await personalOption.locator('input[type=checkbox]').isChecked());
  assert(await workOption.locator('input[type=checkbox]').isChecked());
  assert.match(await trigger.textContent(),/2 accounts selected/);
  await personalOption.click();
  await until(async()=>await selected()===beta&&new URL(page.url()).searchParams.getAll('contentAccount').join(',')===beta,'uncheck one account');
  const beforeAllDocuments=pageDocuments;await picker.locator('[data-combobox-clear-all]').click();await until(async()=>await selected()==='','clearing accounts empties selection');
  await until(async()=>!new URL(page.url()).searchParams.get('contentAccount')&&await page.locator('[data-document-item]').count()===4,'All accounts applies without Search');assert((await trigger.textContent()).includes('All accounts'));assert.deepEqual(await page.locator('#shared-content-search').evaluate(form=>new FormData(form).getAll('q')),['CAFÉ']);assert.equal(pageDocuments,beforeAllDocuments);assert.equal(new URL(page.url()).searchParams.get('contentType'),'documents');assert.equal(new URL(page.url()).searchParams.get('contentCursor'),null);
  assert.deepEqual(new URL(page.url()).searchParams.getAll('q'),['CAFÉ']);assert(!state.catalogReads.at(-1).accountId);
  await page.goBack();await until(async()=>new URL(page.url()).searchParams.get('contentAccount')===beta&&await selected()===beta,'Back restores committed Work account');assert.equal((await trigger.innerText()).trim(),'Work');await page.goForward();await until(async()=>!new URL(page.url()).searchParams.get('contentAccount')&&await selected()==='','Forward restores All accounts');
  await page.reload();assert.equal(await selected(),'');assert((await trigger.textContent()).includes('All accounts'));
  findings.push('Searchable account checkboxes apply single and multiple selections, clear to All accounts, keep picker typeahead local, and trust URL selection through fragment navigation/Back/Forward/reload despite stale session storage');
  findings.push('Stable older-page cursor, category reset, Unicode metadata search and account filter retain URL context; links remain literal, documents retain their previews, audio cards play in place with stable geometry, and video controls have no source or body requests before explicit Play');
  await page.goto(base+'/?'+query);await page.locator('#shared-search').focus();await page.locator('#shared-content-scroll').evaluate(el=>el.scrollTop=800);const before=await page.locator('[data-shared-item]').evaluateAll(items=>{const top=document.querySelector('#shared-content-scroll').getBoundingClientRect().top,item=items.find(item=>item.getBoundingClientRect().bottom>top);return{id:item.dataset.sharedItem,top:item.getBoundingClientRect().top}});state.pending=false;emit('account.history_changed');await until(async()=>await page.locator('[data-shared-indexing]').count()===0,'local index completion');assert(await page.locator('#shared-search').evaluate(el=>document.activeElement===el));assert(Math.abs((await page.locator(`[data-shared-item="${before.id}"]`).boundingBox()).y-before.top)<3,'index completion moved visible reference');
  await tile(page,0).locator('[data-shared-menu-trigger]').click();const sourceAction=tile(page,0).getByRole('menuitem',{name:'Go to message',exact:true});const source=new URL(await sourceAction.getAttribute('href'),base);assert.equal(source.searchParams.get('chat'),chatA);assert.equal(source.searchParams.get('message'),items[0].message.id);assert.equal(source.searchParams.get('section'),'chats');await sourceAction.click();await until(async()=>await page.locator('[data-message-id="'+items[0].message.id+'"]').evaluate(el=>document.activeElement===el),'source context focus');assert.equal(await page.locator('#message-composer').inputValue(),draft);await page.locator('[data-message-menu-trigger="'+items[0].message.id+'"]').click();await page.locator('#copy-message-'+items[0].message.id).click();await until(async()=>await page.evaluate(()=>copied.length)===1,'original copied');assert.equal(await page.evaluate(()=>copied[0]),items[0].message.originalText);
  await page.goto(base+'/?'+query);
  await tile(page,0).locator('[data-preview-expand]').first().click();
  await page.locator('#oie-image-viewer [data-viewer-more]').click();
  await page.locator('#oie-image-viewer [data-image-action=source]').click();
  await page.locator('#oie-image-viewer').waitFor({state:'hidden'});
  await until(()=>page.url()===source.href,'canonical message URL from viewer');
  await until(()=>page.locator('[data-message-id="'+items[0].message.id+'"]').evaluate(el=>document.activeElement===el),'viewer source focus');
  for(const mode of ['unavailable','foreign']){state.mode=mode;await page.goto(base+'/?'+query);assert(await page.locator('[data-shared-retry]').isVisible());assert.equal(await page.locator('[data-shared-item]').count(),0);state.mode='normal';await page.locator('[data-shared-retry]').click();await until(async()=>await page.locator('[data-shared-item]').count()===50,'retried gallery ready');assert.equal(await page.locator('[data-shared-item]').count(),50)}await page.goto(base+'/?'+query+'&contentCursor=invalid');assert((await page.locator('#shared-content-status').textContent()).includes('no longer available'));await Promise.all([page.waitForURL(url=>!url.searchParams.has('contentCursor')),page.getByRole('link',{name:'Show newest items'}).click()]);await until(async()=>await page.locator('[data-shared-item]').count()===50,'newest gallery ready');assert.equal(new URL(page.url()).searchParams.get('contentCursor'),null);await context.close();
  findings.push('Index/SSE refresh preserves search focus and scroll; Go to message clears gallery mode and focuses retained source with draft and exact CRLF/Unicode copy; error/foreign/stale-cursor recovery stays in shell');
  const automatic=await browser.newContext({viewport:{width:1440,height:1000},locale:'en'});await watch(automatic);const auto=await automatic.newPage();await auto.goto(base+'/?'+query);await until(()=>state.downloads.size>2,'visible default auto image download');await auto.waitForTimeout(600);assert.equal(state.downloads.has(items[49].id),false);assert(state.downloads.size<50);await automatic.close();
  const denied=await browser.newContext({viewport:{width:390,height:844},locale:'en'});await watch(denied);await denied.addInitScript(()=>{for(const name of ['getItem','setItem','removeItem'])Object.defineProperty(Storage.prototype,name,{configurable:true,value(){throw new DOMException('Denied','SecurityError')}})});const deniedPage=await denied.newPage();await deniedPage.goto(base+'/?'+query);assert.equal(await deniedPage.locator('[data-shared-item]').count(),50);await deniedPage.locator('.oie-mobile-nav [data-account-switcher]').click();await deniedPage.locator('[data-navigation-settings]:visible').click();await deniedPage.locator('[data-device-preference-warning]').waitFor({state:'visible'});assert(await deniedPage.locator('[data-device-preference-warning]').isVisible());await denied.close();
  {
   const compact=await browser.newContext({
    viewport:{width:568,height:240},hasTouch:true,locale:'en',
    storageState:{cookies:[],origins:[{origin:base,localStorage:[{name:preference,value:'false'}]}]}
   });
   await watch(compact);
   const phone=await compact.newPage();
   await phone.goto(base+'/?section=media&lang=en');
   const navigation=phone.locator('.oie-mobile-nav');
   async function tapCategory(type){
    await phone.locator('[data-shared-tab='+type+']').tap({timeout:5000});
    await phone.locator('[data-shared-tab='+type+'][aria-current=page]').waitFor();
   }
   await tapCategory('documents');
   for(const section of ['favorites','scheduled','chats','media']){
    const tab=navigation.locator('.oie-mobile-tab[href*="section='+section+'"]');
    await tab.tap();
    await navigation.locator('.oie-mobile-tab[href*="section='+section+'"][aria-current=page]').waitFor();
   }
   await navigation.getByRole('button',{name:'Accounts'}).tap();
   await phone.locator('#mobile-accounts-panel').waitFor();
   await phone.keyboard.press('Escape');
   await phone.setViewportSize({width:390,height:844});
   await phone.locator('#shared-search').focus();
   await phone.evaluate(()=>{
    Object.defineProperty(visualViewport,'height',{configurable:true,value:245});
    visualViewport.dispatchEvent(new Event('resize'));
   });
   await navigation.waitFor({state:'hidden'});
   await tapCategory('links');
   await phone.evaluate(()=>{
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event('resize'));
   });
   await navigation.waitFor();
   await compact.close();
  }
  await require('./fixtures/image-gallery.cjs')({browser,base,engine,items,state,id,hash,image,tile,preference,until,emit});
  const artifacts=path.join(__dirname,'artifacts');await fs.mkdir(artifacts,{recursive:true});
  for(const width of [390,1440])for(const theme of ['goshtoso','minimal'])for(const mode of ['light','dark'])for(const locale of ['en','pt-BR']){
   const ctx=await browser.newContext({viewport:{width,height:1000},locale,timezoneId:'America/Sao_Paulo',hasTouch:width===390});await watch(ctx);await ctx.addInitScript(key=>{if(location.origin!=='null')localStorage.setItem(key,'false')},preference);const p=await ctx.newPage();const q=new URLSearchParams(query);q.set('lang',locale);q.set('theme',mode);await p.goto(base+'/?'+q);await p.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(await p.locator('#conversation-list').count(),0);
   const toolbar=await p.locator('.oie-shared-toolbar').boundingBox();
   const retractions=await p.locator('label[for="shared-include-retracted"]').boundingBox();
   assert(retractions.y-toolbar.y-toolbar.height>=7,'the retraction filter clears the search toolbar');
   await p.getByRole('combobox',{name:locale==='en'?'Accounts':'Contas',exact:true}).click();const search=p.getByRole('textbox',{name:locale==='en'?'Search accounts':'Pesquisar contas',exact:true});await search.waitFor({state:'visible'});await search.fill('work@fixture');assert.equal(await p.locator('#shared-account').getByRole('option').count(),1);await search.fill('missing-account');assert.equal(await p.locator('#shared-account').getByRole('option').count(),0);assert(await p.locator('#shared-account').getByText(locale==='en'?'No accounts found':'Nenhuma conta encontrada',{exact:true}).isVisible());
   await p.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});const axe=await p.evaluate(()=>window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));if(axe.violations.length)console.error('Account picker accessibility evidence',JSON.stringify(axe.violations));assert.deepEqual(axe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],`${width} ${theme} ${mode} ${locale}`);await p.keyboard.press('Escape');await search.waitFor({state:'hidden'});
   const bounds=await p.evaluate(()=>{window.tabViewport=document.getElementById('shared-content-scroll');return tabViewport.getBoundingClientRect().toJSON()});
   for(const type of ['links','documents','media']){await p.locator('[data-shared-tab='+type+']').click();await until(async()=>await p.locator('#shared-content-search input[name=contentType]').inputValue()===type&&await p.locator('#shared-content-scroll').getAttribute('aria-busy')!=='true','responsive category '+type);assert(await p.evaluate(()=>tabViewport===document.getElementById('shared-content-scroll')));assert.deepEqual(await p.locator('#shared-content-scroll').evaluate(node=>node.getBoundingClientRect().toJSON()),bounds);assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))}
   if(theme==='goshtoso')await p.screenshot({path:path.join(artifacts,`shared-content-${width}-${mode}-${locale}.png`)});findings.push({width,theme,mode,locale,axe:0});await ctx.close();
  }
  assert.equal(state.unexpectedWrites,0);assert.equal(state.videoReads,0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await fs.writeFile(path.join(artifacts,'shared-content-report.json'),JSON.stringify({findings,imageEnsureEffects:[...state.downloads],starEffects:state.starEffects,unexpectedMutations:state.unexpectedWrites,videoBodyReads:state.videoReads,documentPreviewReads:state.documentPreviewReads,catalogReadCount:state.catalogReads.length,pageErrors:errors,externalBrowserRequests:external},null,2));console.log('PASS: global shared-content gallery, filters/cursors/source jumps, scoped image viewer/star, device image policy, safe references, live preservation and16 accessible responsive variants');
 }finally{await browser.close();child.kill('SIGTERM');for(const stream of streams)stream.end();api.closeAllConnections();await new Promise(r=>api.close(r))}
})().catch(error=>{console.error(error);process.exitCode=1});
