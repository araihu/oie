// Retained-history paging against a separate read-only API fixture. Thousands
// of rows share one UTC second; UUID order alone cannot sort this history.
const {conversationMenuTrigger, openConversationDetails} = require('./fixtures/conversation-menu.cjs');
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),fs=require('node:fs/promises');
const {createHash}=require('node:crypto'),{spawn}=require('node:child_process'),{once}=require('node:events'),{chromium}=require('playwright');
const id=n=>'019a5df0-0000-7000-8000-'+String(n).padStart(12,'0'),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 const engine=id(1),account=id(2),otherAccount=id(3),chat=id(4),otherChat=id(5),revision=id(6),baseTime=Date.UTC(2026,10,8,12),streams=new Set();
 const clip=await fs.readFile(path.join(__dirname,'fixtures/tiny-video.webm')),image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8/x8AAwMCAO+aM3sAAAAASUVORK5CYII=','base64'),imageHash=createHash('sha256').update(image).digest('hex');
 const messages=Array.from({length:3000},(_,n)=>({id:id(10000+(n*7919)%1000000),revisionId:revision,accountId:account,conversationId:chat,sender:{id:n%2?account:id(9),displayName:n%2?'Alice':'Bob'},originalText:'',createdAt:new Date(baseTime+Math.floor(n/4)).toISOString(),isOwn:n%2===1,sendState:n%2?'submitted':'received'})).sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)||a.id.localeCompare(b.id));
 messages.forEach((message,n)=>message.originalText='Retained chronological message '+n);
 const imageIndex=1490,videoIndex=2997,imageURL='https://files.example.test/retained.png',videoURL='https://files.example.test/tiny-video.webm';messages[imageIndex].originalText+='\n'+imageURL;messages[videoIndex].originalText+='\n'+videoURL;
 const others=Array.from({length:50},(_,n)=>({...messages[n],id:id(8000000+n),accountId:otherAccount,conversationId:otherChat,originalText:'Other conversation '+n}));
 const state={seq:0,mode:'normal',hold:false,pending:[],aborted:[],reads:[],contexts:[],gets:[],writes:0,imageReady:false,videoReads:0,edits:new Map(),starred:new Set(),externalReplyOwner:null,aliases:new Map(),hidden:new Set()};
 const positionTime=message=>Date.parse(state.edits.get(message.id)?.timelineAt||message.createdAt);
 const compare=(a,b)=>positionTime(a)-positionTime(b)||a.id.localeCompare(b.id);
 const logical=()=>messages.filter(message=>!state.aliases.has(message.id)&&!state.hidden.has(message.id)).sort(compare);
 const positions=new Map(messages.map((message,n)=>[message.id,n])),messageAt=n=>messages[n],locate=messageID=>messages.find(message=>message.id===messageID)||others.find(message=>message.id===messageID);
 const accounts=[{id:account,label:'Personal',address:'alice@fixture'},{id:otherAccount,label:'Work',address:'work@fixture'}].map(value=>({...value,revisionId:revision,protocol:'xmpp',connectionState:'connected',createdAt:new Date(baseTime).toISOString()}));
 const conversations=[{id:chat,accountId:account,title:'Family',address:'family@fixture'},{id:otherChat,accountId:otherAccount,title:'Work',address:'work@fixture'}].map(value=>({...value,revisionId:revision,kind:'direct',lastMessage:'Retained history',updatedAt:new Date(baseTime).toISOString(),unreadCount:0,archived:false,favorite:false}));
 const project=message=>{const n=positions.get(message.id),edit=state.edits.get(message.id),copy={...message,...edit};if(message.conversationId===chat&&(n===state.externalReplyOwner||n>2&&n%37===0)){const target=messageAt(n===state.externalReplyOwner?1500:n-2);copy.reply={available:true,messageId:target.id,senderName:target.sender.displayName,excerpt:target.originalText,bodyText:copy.originalText}}return copy};
 const star=message=>({messageId:message.id,accountId:message.accountId,conversationId:message.conversationId,starred:state.starred.has(message.id),revisionId:state.starred.has(message.id)?id(9000001):null,updatedAt:state.starred.has(message.id)?new Date(baseTime+900).toISOString():null});
 const emit=(type='message.updated',data={})=>{state.seq++;for(const stream of streams)stream.write(`id: ${engine}:${state.seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`)};
 const release=()=>{state.hold=false;for(const pending of state.pending.splice(0))if(!pending.res.destroyed&&!pending.res.writableEnded)pending.respond()};
 const api=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://fixture');res.setHeader('Content-Type','application/json');const send=(status,data)=>{res.statusCode=status;res.end(JSON.stringify(data))};if(req.method!=='GET'){state.writes++;return send(405,{status:405,code:'unexpected_mutation'})}
  if(url.pathname==='/api/v1/engine')return send(200,{id:engine,role:'hosted',apiVersion:'0.16.0',eventCursor:engine+':'+state.seq});
  if(url.pathname==='/api/v1/accounts')return send(200,{items:accounts});const accountPath=url.pathname.match(/^\/api\/v1\/accounts\/([^/]+)$/);if(accountPath)return accounts.some(a=>a.id===accountPath[1])?send(200,accounts.find(a=>a.id===accountPath[1])):send(404,{status:404});
  if(url.pathname.endsWith('/connection'))return send(200,{accountId:url.pathname.includes(otherAccount)?otherAccount:account,state:'connected',updatedAt:new Date(baseTime).toISOString()});
  if(url.pathname.endsWith('/history'))return send(200,{accountId:url.pathname.includes(otherAccount)?otherAccount:account,state:'complete',retainedMessages:messages.length,conversations:1,updatedAt:new Date(baseTime).toISOString()});
  if(url.pathname.endsWith('/avatars'))return send(200,{items:[]});
  if(url.pathname==='/api/v1/conversations')return send(200,{items:conversations.filter(c=>!url.searchParams.get('accountId')||c.accountId===url.searchParams.get('accountId'))});
  for(const conversation of conversations){
   if(url.pathname===`/api/v1/conversations/${conversation.id}`)return send(200,conversation);
   if(url.pathname===`/api/v1/conversations/${conversation.id}/details`)return send(200,{conversationId:conversation.id,accountId:conversation.accountId,kind:'direct',address:conversation.address,state:'known',accountConnection:{accountId:conversation.accountId,state:'connected',updatedAt:conversation.updatedAt},checkedAt:conversation.updatedAt,participants:{scope:'peer',state:'unknown',items:[]},features:[]});
   if(url.pathname===`/api/v1/conversations/${conversation.id}/reactions`&&state.appendFixture){
    return send(200,{items:url.searchParams.getAll('messageId').map(messageId=>({messageId,accountId:conversation.accountId,conversationId:conversation.id,eligible:true,maxEmojis:8,items:[],ownEmojis:[]}))});
   }
   if(url.pathname===`/api/v1/conversations/${conversation.id}/message-stars`){const ids=url.searchParams.getAll('messageId');assert(ids.length<=100);return send(200,{items:ids.map(locate).filter(Boolean).map(star)})}
   if(url.pathname===`/api/v1/conversations/${conversation.id}/previews`){const ids=url.searchParams.getAll('messageId');assert(ids.length<=100);return send(200,{items:state.imageReady&&ids.includes(messageAt(imageIndex).id)?[{id:id(7000001),revisionId:id(7000002),accountId:account,conversationId:chat,messageId:messageAt(imageIndex).id,url:imageURL,kind:'image',state:'ready',downloadState:'ready',imageHash,fileHash:imageHash,fileMimeType:'image/png',fileSize:image.length,updatedAt:new Date(baseTime+900).toISOString()}]:[]})}
   if(url.pathname===`/api/v1/conversations/${conversation.id}/messages`){
    const collection=conversation.id===chat?logical():others,limit=Number(url.searchParams.get('limit')||50),cursor=url.searchParams.get('cursor')||'',direction=url.searchParams.get('direction')||'older';
    let index=cursor?collection.findIndex(message=>message.id===cursor):collection.length;
    if(index<0&&state.hidden.has(cursor)){
     const anchor=locate(cursor);
     index=collection.findIndex(message=>compare(message,anchor)>0);
     if(index<0)index=collection.length;
     if(direction==='newer')index--;
    }
    assert(limit>0&&limit<=100);state.reads.push({chat:conversation.id,limit,cursor,direction});if(cursor&&index<0)return send(400,{status:400,code:'invalid_cursor'});
    const start=direction==='newer'?index+1:Math.max(0,index-limit),end=direction==='newer'?Math.min(collection.length,start+limit):index;let page=collection.slice(start,end).map(project).reverse(),nextCursor=direction==='newer'?(end<collection.length?page[0]?.id:undefined):(start>0?page.at(-1)?.id:undefined);
    const respond=()=>{if(conversation.id===chat&&cursor&&direction==='older'&&limit===50){if(state.mode==='failure')return send(503,{status:503,code:'unavailable'});if(state.mode==='foreign')page=page.map((message,n)=>n?message:{...message,accountId:otherAccount,conversationId:otherChat});if(state.mode==='duplicate'){page=[project(collection[index])];nextCursor=cursor}if(state.mode==='nonadvancing')nextCursor=cursor;if(state.mode==='unordered')page=[...page].reverse();if(state.mode==='empty'){page=[];nextCursor=collection[Math.max(0,index-limit)].id}}send(200,{items:page,nextCursor})};
    if(conversation.id===chat&&cursor&&direction==='older'&&limit===50&&state.hold){const pending={res,respond,cursor};state.pending.push(pending);res.on('close',()=>{if(!res.writableEnded)state.aborted.push(cursor)});return}return respond();
   }
  }
  const contextPath=url.pathname.match(/^\/api\/v1\/conversations\/([^/]+)\/messages\/([^/]+)\/context$/);if(contextPath){const collection=contextPath[1]===chat?logical():others,requested=contextPath[2],canonical=state.aliases.get(requested)||requested,index=collection.findIndex(message=>message.id===canonical),limit=Number(url.searchParams.get('limit')||50);assert(limit===50||limit===1);state.contexts.push(requested);if(index<0)return send(404,{status:404,code:'not_found'});const start=limit===1?index:Math.max(0,index-24),end=Math.min(collection.length,start+limit);return send(200,{targetId:canonical,...(canonical!==requested?{requestedTargetId:requested}:{}),items:collection.slice(start,end).map(project).reverse(),hasOlder:start>0,hasNewer:end<collection.length})}
  const messagePath=url.pathname.match(/^\/api\/v1\/messages\/([^/]+)$/);if(messagePath){state.gets.push(messagePath[1]);const message=locate(state.aliases.get(messagePath[1])||messagePath[1]);return message?send(200,project(message)):send(404,{status:404,code:'not_found'})}
  if(url.pathname==='/api/v1/shared-content'){const ids=url.searchParams.getAll('messageId');assert(ids.length<=100);const videoMessage=messageAt(videoIndex);return send(200,{items:url.searchParams.get('type')==='video'&&ids.includes(videoMessage.id)?[{id:id(7000010),revisionId:revision,kind:'video',url:videoURL,fileName:'tiny-video.webm',accountLabel:'Personal',conversationTitle:'Family',message:project(videoMessage)}]:[],indexing:{state:'complete',indexedMessages:messages.length,totalMessages:messages.length}})}
  if(url.pathname===`/api/v1/media/${imageHash}`){res.setHeader('Content-Type','image/png');return res.end(image)}
  if(url.pathname===`/api/v1/shared-content/${id(7000010)}/content`){state.videoReads++;let first=0,last=clip.length-1;if(req.headers.range){const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);if(!match)return send(416,{status:416});first=Number(match[1]);if(match[2])last=Math.min(last,Number(match[2]));res.setHeader('Content-Range',`bytes ${first}-${last}/${clip.length}`);res.statusCode=206}res.setHeader('Content-Type','video/webm');res.setHeader('Content-Length',last-first+1);res.setHeader('Accept-Ranges','bytes');return res.end(clip.subarray(first,last+1))}
  if(url.pathname==='/api/v1/events'){res.setHeader('Content-Type','text/event-stream');res.write(': ready\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return}
  send(404,{status:404,code:'not_found'});
 });
 api.listen(0,'127.0.0.1');await once(api,'listening');const allocation=http.createServer();allocation.listen(0,'127.0.0.1');await once(allocation,'listening');const port=allocation.address().port;await new Promise(resolve=>allocation.close(resolve));
 const child=spawn(process.env.OIE_WEB_BINARY||path.resolve(__dirname,'../../bin/oie'),['--role','bff','--listen','127.0.0.1:'+port,'--engine-url','http://127.0.0.1:'+api.address().port],{stdio:['ignore','ignore','pipe']});let log='';child.stderr.on('data',chunk=>log+=chunk);
 const base='http://127.0.0.1:'+port,browser=await chromium.launch({headless:true}),errors=[],external=[],findings=[];let debugPage;
 const until=async(check,label)=>{for(let n=0;n<240;n++){if(await check())return;await sleep(50)}throw Error('Timed out: '+label+'\n'+log)};
 const open=async(params={},config={})=>{const context=await browser.newContext({viewport:{width:config.width||1280,height:900},locale:config.locale||'en',hasTouch:!!config.touch,isMobile:!!config.touch,reducedMotion:'reduce'});await context.addInitScript(()=>{
  // The timeline fixture is read-only. Explicit playback below still loads the video.
  localStorage.setItem('oie.device.auto-image-downloads.v1','false');
  localStorage.setItem('oie.device.auto-video-previews.v1','false');
  window.timelineToken=Math.random();
 });
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(['http:','https:'].includes(url.protocol)&&url.origin!==base){
   external.push(url.href);
   return route.abort();
  }
  if(!config.buffer&&route.request().headers()['x-oie-timeline-prefetch'])return route.abort();
  if(url.pathname==='/ui/events'&&config.eventGate)return config.eventGate.then(()=>route.continue()).catch(()=>{});
  return route.continue();
 });
 const page=await context.newPage(),reads=[];let documents=0;page.on('pageerror',error=>errors.push(error.message));page.on('request',request=>{if(request.resourceType()==='document')documents++;const url=new URL(request.url());if(url.pathname==='/ui/timeline'&&!request.headers()['x-oie-timeline-prefetch'])reads.push(Object.fromEntries(url.searchParams))});debugPage=page;await page.goto(base+'/?'+new URLSearchParams({chat,lang:config.locale||'en',theme:config.theme||'dark',...params}));await until(async()=>await page.locator('#message-timeline > [data-message-id]').count()===(config.count??50),'initial bounded page');return{context,page,reads,documents:()=>documents,token:await page.evaluate(()=>window.timelineToken)}};
 const rows=page=>page.locator('#message-timeline > [data-message-id]'),timeline=page=>page.locator('#message-timeline'),edge=(page,direction)=>page.locator(`[data-timeline-edge="${direction}"]`);
 const snapshot=async page=>{const actual=await rows(page).evaluateAll(nodes=>nodes.map(node=>({id:node.dataset.messageId,ms:Number(node.dataset.createdMs),account:node.dataset.messageAccount,conversation:node.dataset.messageConversation}))),order=new Map(logical().map((message,index)=>[message.id,index])),indices=actual.map(row=>order.get(row.id));assert(actual.length<=200,'timeline exceeded200 rows');assert.equal(new Set(actual.map(row=>row.id)).size,actual.length);for(let n=0;n<actual.length;n++){assert.notEqual(indices[n],undefined);assert.equal(actual[n].ms,positionTime(locate(actual[n].id)));assert.equal(actual[n].account,account);assert.equal(actual[n].conversation,chat);if(n)assert.equal(indices[n],indices[n-1]+1,'timeline has an ordering gap')}return{ids:actual.map(row=>row.id),indices,min:indices[0],max:indices.at(-1),count:actual.length}};
 const anchor=page=>timeline(page).evaluate(root=>{const bounds=root.getBoundingClientRect(),row=[...root.querySelectorAll(':scope > [data-message-id]')].find(row=>row.getBoundingClientRect().bottom>bounds.top+2);return{id:row.dataset.messageId,y:row.getBoundingClientRect().top}});
 const boundary=(page,direction)=>timeline(page).evaluate((root,direction)=>{root.scrollTop=direction==='older'?0:root.scrollHeight;const bounds=root.getBoundingClientRect(),row=[...root.querySelectorAll(':scope > [data-message-id]')].find(row=>row.getBoundingClientRect().bottom>bounds.top+2),position={id:row.dataset.messageId,y:row.getBoundingClientRect().top};root.dispatchEvent(new Event('scroll'));return position},direction);
 const pageOnce=async(page,direction)=>{await until(async()=>await timeline(page).getAttribute('data-timeline-busy')==='false','settled previous timeline request');await timeline(page).evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));const before=await snapshot(page),history=await page.evaluate(()=>history.length),url=page.url(),position=await boundary(page,direction);await until(async()=>{const ids=await rows(page).evaluateAll(nodes=>nodes.map(node=>node.dataset.messageId));return direction==='older'?ids[0]!==before.ids[0]:ids.at(-1)!==before.ids.at(-1)},direction+' page');const after=await snapshot(page);assert.equal(after.count,Math.min(200,before.count+50));assert.equal(direction==='older'?after.min:after.max,direction==='older'?before.min-50:before.max+50);assert.equal(page.url(),url);assert.equal(await page.evaluate(()=>history.length),history);try{await until(async()=>Math.abs((await page.locator(`[data-message-id="${position.id}"]`).boundingBox()).y-position.y)<3,'stable '+direction+' anchor')}catch(error){console.error('Anchor delta',JSON.stringify({direction,before:{min:before.min,max:before.max,count:before.count},after:{min:after.min,max:after.max,count:after.count},expected:position,actual:await page.locator(`[data-message-id="${position.id}"]`).boundingBox(),scroll:await timeline(page).evaluate(root=>({top:root.scrollTop,height:root.scrollHeight,client:root.clientHeight}))}));throw error}return after};
 try{
  await until(async()=>{try{return(await fetch(base)).ok}catch{return false}},'BFF startup');
  for(const [width,direction] of [[1280,'older'],[390,'newer']]){
   const {context,page,reads}=await open({message:messageAt(1500).id},{width,touch:width===390,locale:width===390?'pt-BR':'en'});
   const root=timeline(page),before=await snapshot(page);
   const requests=()=>reads.filter(read=>read.mode==='page');
   let releasePage,requested=false;
   const gate=new Promise(resolve=>{releasePage=resolve});
   await page.route('**/ui/timeline?*',async route=>{
    const query=new URL(route.request().url()).searchParams;
    if(query.get('mode')==='page'&&query.get('direction')===direction){
     requested=true;
     await gate;
    }
    await route.continue();
   });
   const scrollFromEdge=distance=>root.evaluate((node,{direction,distance})=>{
    node.scrollTop=direction==='older'?distance:node.scrollHeight-node.clientHeight-distance;
    return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   },{direction,distance});
   try{
    const viewportHeight=await root.evaluate(node=>node.clientHeight);
    await scrollFromEdge(viewportHeight+150);
    assert.equal(requests().length,0,'staying a viewport away does not page');
    await scrollFromEdge(350);
    await until(()=>requested,'early '+direction+' request');
    assert.equal(await root.evaluate((node,direction)=>direction==='older'?node.scrollTop:node.scrollHeight-node.clientHeight-node.scrollTop,direction),350);
    // Reverse while the response is in flight. The merge must anchor at the new position.
    await scrollFromEdge(425);
    const position=await anchor(page);
    const visibleRow=page.locator(`[data-message-id="${position.id}"]`);
    await visibleRow.evaluate(row=>{
     window.earlyPageFrames=[];
     function sample(){
      window.earlyPageFrames.push(row.getBoundingClientRect().top);
      window.earlyPageFrame=requestAnimationFrame(sample);
     }
     sample();
    });
    releasePage();
    await until(async()=>await rows(page).count()===100&&await root.getAttribute('data-timeline-busy')==='false','earlier page mounted');
    const frames=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{
     cancelAnimationFrame(window.earlyPageFrame);
     resolve(window.earlyPageFrames);
    })));
    assert(frames.length>1&&frames.every(y=>Math.abs(y-position.y)<=1),JSON.stringify({direction,position,frames}));
    const after=await snapshot(page);
    assert.equal(direction==='older'?after.min:after.max,direction==='older'?before.min-50:before.max+50);
    assert.equal(requests().length,1,'a finished page does not start another without scrolling');
   }finally{releasePage();await context.close()}
  }
  findings.push('Older and newer pages start before the edge, with one request in flight and a stable visible row after reversing direction.');
  for(const direction of ['older','newer']){
   const {context,page,reads}=await open({message:messageAt(1500).id},{buffer:true});
   const speculative=[];let completedSpeculative=0;
   let release;
   const held=new Promise(resolve=>{release=resolve});
   page.on('requestfinished',request=>{if(request.headers()['x-oie-timeline-prefetch'])completedSpeculative++});
   // Keep the first prefetch in flight until scrolling asks for the same page.
   await page.route('**/ui/timeline?*',async route=>{
    if(route.request().headers()['x-oie-timeline-prefetch']){
     speculative.push(new URL(route.request().url()).searchParams.get('cursor'));
     await held;
    }
    await route.continue().catch(()=>{});
   });
   try{
    await page.waitForFunction(()=>window.OieEvents.connected);
    const first=await pageOnce(page,direction);
    await until(()=>speculative.length===1,'next history page prefetched');
    assert.equal(speculative[0],direction==='older'?first.ids[0]:first.ids.at(-1));
    assert.equal(await rows(page).count(),100,'prefetch leaves the timeline mounted as-is');
    await page.evaluate(()=>{
     window.changedHistoryRows=[];
     document.addEventListener('oie:timeline-content',event=>{
      if(event.detail.rows)window.changedHistoryRows=event.detail.rows.map(row=>row.dataset.messageId);
     });
    });
    const requests=reads.filter(read=>read.mode==='page').length;
    await boundary(page,direction);
    await until(()=>timeline(page).getAttribute('data-timeline-busy').then(value=>value==='true'),'using in-flight prefetch');
    release();
    await until(()=>rows(page).count().then(count=>count===150),'buffered page mounted');
    const after=await snapshot(page),changed=await page.evaluate(()=>window.changedHistoryRows);
    assert.deepEqual([...changed].sort(),after.ids.filter(id=>!first.ids.includes(id)).sort());
    assert.equal(reads.filter(read=>read.mode==='page').length,requests,'buffer reuse issues no second foreground request');
    await until(()=>completedSpeculative===2,'second speculative response cached');
    const revised=messageAt(direction==='older'?after.min-1:after.max+1);
    state.edits.set(revised.id,{originalText:'Updated after prefetch',revisionId:id(7000060)});
    emit('message.updated',{message:project(revised)});
    try{
     await page.waitForFunction(cursor=>window.OieEvents.latest(document.body.dataset.eventCursor)===cursor,engine+':'+state.seq);
     await boundary(page,direction);
     await page.locator(`[data-message-id="${revised.id}"] [data-rendered-message]`).getByText('Updated after prefetch',{exact:true}).waitFor();
     assert(reads.filter(read=>read.mode==='page').length>requests,'event invalidates the prefetched response');
    }finally{state.edits.delete(revised.id)}

   }finally{release();await context.close()}
  }
  findings.push('History prefetch stays off the DOM, shares an in-flight response in either direction, and upgrades the new rows.');
  {
   let releaseEvents;
   const eventGate=new Promise(resolve=>{releaseEvents=resolve});
   const {context,page,reads}=await open({message:messageAt(1500).id},{buffer:true,eventGate});
   let prefetched=0;
   page.on('request',request=>{
    if(request.headers()['x-oie-timeline-prefetch'])prefetched++;
   });
   let revised;
   try{
    const first=await pageOnce(page,'older');
    assert.equal(await page.evaluate(()=>window.OieEvents.connected),false);
    revised=messageAt(first.min-1);
    const text='Updated while the event stream is unavailable';
    state.edits.set(revised.id,{originalText:text,revisionId:id(7000061)});
    emit('message.updated',{message:project(revised)});
    await pageOnce(page,'older');
    assert.equal(await page.locator(`[data-message-id="${revised.id}"] [data-rendered-message]`).textContent(),text);
    assert.equal(reads.filter(read=>read.mode==='page').length,2);
    assert.equal(prefetched,0);
   }finally{
    if(revised)state.edits.delete(revised.id);
    releaseEvents();
    await context.close();
   }
  }
  findings.push('Paging reads current history while the event stream is unavailable.');
  await require('./fixtures/scoped-history-actions.cjs')({open,pageOnce,anchor:messageAt(1500).id,messages:[1450,1451,1452].map(index=>messageAt(index).id),aliasTarget:messageAt(1480).id,state});
  findings.push('History page updates the shared controls for changed preview and star states.');
  await require('./live-message-append.cjs')({open,until,emit,messages,positions,conversation:conversations[0],state,id});
  if(process.env.OIE_LIVE_APPEND_ONLY==='1')return;
  let app=await open(),{page,context}=app;let bounds=await snapshot(page);assert.equal(bounds.min,2950);assert.equal(bounds.max,2999);const draft='Preserve my unfinished timeline draft 😀';await page.locator('#message-composer').fill(draft);
  const native=page.locator(`[data-message-id="${messageAt(videoIndex).id}"] video[data-video-player]`);await page.locator(`[data-message-id="${messageAt(videoIndex).id}"] [data-video-play]`).click();await until(()=>native.evaluate(video=>video.currentTime>0.05),'real native video playback');await native.evaluate(video=>{video.loop=true;window.timelineVideo=video});
  state.hold=true;state.pending=[];state.aborted=[];const initialURL=page.url(),initialHistory=await page.evaluate(()=>history.length),position=await boundary(page,'older');await until(()=>state.pending.length===1,'one held older page');for(let n=0;n<4;n++)await timeline(page).evaluate(root=>root.dispatchEvent(new Event('scroll')));assert.equal(state.pending.length,1);await openConversationDetails(page);await page.getByRole('dialog',{name:'Conversation details',exact:true}).waitFor({state:'visible'});assert.equal(state.aborted.length,0);await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'Conversation details',exact:true}).waitFor({state:'hidden'});await until(async()=>await conversationMenuTrigger(page).evaluate(button=>document.activeElement===button),'drawer restores opener');await page.locator('#message-composer').evaluate(input=>input.focus({preventScroll:true}));release();await until(async()=>await rows(page).count()===100,'older prepend');bounds=await snapshot(page);assert.equal(bounds.min,2900);assert.equal(page.url(),initialURL);assert.equal(await page.evaluate(()=>history.length),initialHistory);try{await until(async()=>Math.abs((await page.locator(`[data-message-id="${position.id}"]`).boundingBox()).y-position.y)<3,'held prepend anchor')}catch(error){console.error('Held anchor delta',JSON.stringify({expected:position,actual:await page.locator(`[data-message-id="${position.id}"]`).boundingBox(),scroll:await timeline(page).evaluate(root=>({top:root.scrollTop,height:root.scrollHeight,client:root.clientHeight}))}));throw error}assert(await page.locator('#message-composer').evaluate(input=>document.activeElement===input));assert.equal(await page.locator('#message-composer').inputValue(),draft);
  await pageOnce(page,'older');bounds=await pageOnce(page,'older');assert.equal(bounds.count,200);const protectedIDs=bounds.ids;await boundary(page,'older');await until(async()=>await edge(page,'older').getAttribute('data-state')==='paused','active video protects capped edge');assert.deepEqual((await snapshot(page)).ids,protectedIDs);assert(await native.evaluate(video=>video===window.timelineVideo&&!video.paused));await native.evaluate(video=>video.pause());await edge(page,'older').locator('[data-timeline-load="older"]').click();await until(async()=>await rows(page).first().getAttribute('data-message-id')!==protectedIDs[0],'resume after protected media pauses');bounds=await snapshot(page);assert.equal(bounds.min,2750);assert.equal(bounds.max,2949);assert(await page.evaluate(()=>!window.timelineVideo.isConnected&&window.timelineVideo.paused&&window.timelineVideo.getAttribute('src')===null));
  // Reading near the far end of a full window should measure logarithmically many rows.
  const measured=await timeline(page).evaluate(root=>{
   root.scrollTop=(root.scrollHeight-root.clientHeight)*0.8;
   const measure=Element.prototype.getBoundingClientRect;
   let reads=0;
   Element.prototype.getBoundingClientRect=function(){
    if(this.parentNode===root&&this.hasAttribute('data-message-source'))reads++;
    return measure.call(this);
   };
   try{root.dispatchEvent(new Event('scroll'))}finally{Element.prototype.getBoundingClientRect=measure}
   return reads;
  });
  assert(measured>0&&measured<=Math.ceil(Math.log2(200))+1,'reading position used '+measured+' row measurements');
  for(let n=0;n<3;n++)bounds=await pageOnce(page,'older');assert.equal(bounds.min,2600);assert.equal(bounds.count,200);for(let n=0;n<4;n++)bounds=await pageOnce(page,'newer');assert.equal(bounds.max,2999);assert.equal(bounds.count,200);assert.equal(await page.locator('#message-composer').inputValue(),draft);assert.equal(app.documents(),1);assert.equal(await page.evaluate(()=>window.timelineToken),app.token);findings.push('Exact50-row pages prepend/append around a stable viewport and focus; tied subsecond timestamps retain chronological order;200-row cap reloads evicted edges without holes and protects active native video until explicit pause');
  await pageOnce(page,'older');bounds=await pageOnce(page,'older');const visible=bounds.min+100;await page.locator(`[data-message-id="${messageAt(visible).id}"]`).evaluate(row=>row.scrollIntoView({block:'center'}));await page.locator('#message-composer').evaluate(input=>input.focus({preventScroll:true}));const pinned=await anchor(page),beforeLive=bounds.ids;state.edits.set(messageAt(visible).id,{revisionId:id(9000002),originalText:'Corrected retained body 😀',edited:true,editedAt:new Date(baseTime+900).toISOString()});state.starred.add(messageAt(visible).id);state.externalReplyOwner=visible;const live={...messageAt(2999),id:id(9000010),revisionId:id(9000011),originalText:'Disconnected latest must stay outside the historical window',createdAt:new Date(baseTime+900).toISOString()};positions.set(live.id,messages.length);messages.push(live);emit();await until(async()=>await page.locator(`[data-message-id="${messageAt(visible).id}"] [data-rendered-message]`).textContent()==='Corrected retained body 😀','visible retained correction');assert.deepEqual((await snapshot(page)).ids,beforeLive);assert.equal(await page.locator(`[data-message-id="${live.id}"]`).count(),0);assert(await page.locator(`[data-message-id="${messageAt(visible).id}"] [data-message-star-indicator]`).isVisible());assert.equal(await page.locator('#message-composer').inputValue(),draft);assert(await page.locator('#message-composer').evaluate(input=>document.activeElement===input));await until(async()=>Math.abs((await page.locator(`[data-message-id="${pinned.id}"]`).boundingBox()).y-pinned.y)<3,'historical SSE anchor');
  assert.equal(await page.locator(`[data-message-id="${messageAt(visible).id}"] [data-reply-target]`).count(),1);
  state.externalReplyOwner=messages.length-1;
  const jump=page.locator('[data-jump-latest]');
  await jump.waitFor({state:'visible'});
  const historicalTop=await timeline(page).evaluate(root=>{
   root.scrollTop=root.clientHeight+100;
   root.dispatchEvent(new Event('scroll'));
   window.jumpNodes=[root,document.getElementById('conversation-pane'),document.getElementById('message-composer')];
   return root.scrollTop;
  });
  const historicalURL=page.url(),historicalHistory=await page.evaluate(()=>history.length);
  const jumpRoute=request=>['timeline','conversation'].includes(request.headers()['x-oie-fragment']);
  const rejectJump=async route=>{
   if(jumpRoute(route.request()))await route.fulfill({status:503,body:'Unavailable'});
   else await route.continue();
  };
  await page.route(historicalURL,rejectJump);
  await jump.click();
  await page.locator('[data-toast-container]').getByText('Could not open this view. Try again.',{exact:true}).waitFor();
  assert.deepEqual((await snapshot(page)).ids,beforeLive);
  assert.equal(await timeline(page).evaluate(root=>root.scrollTop),historicalTop,'failed jump preserves the reading position');
  await page.unroute(historicalURL,rejectJump);
  let releaseJump,jumpRequest;
  const jumpGate=new Promise(resolve=>{releaseJump=resolve;});
  await page.route(historicalURL,async route=>{
   if(jumpRoute(route.request())){
    jumpRequest=route.request();
    await jumpGate;
   }
   await route.continue();
  });
  await page.evaluate(tail=>{
   const frames=[];
   function sample(){
    const root=document.getElementById('message-timeline'),last=[...root.querySelectorAll(':scope > [data-message-id]')].at(-1);
    const rect=node=>{const {x,y,width,height}=node.getBoundingClientRect();return [x,y,width,height]};
    frames.push({latest:last?.dataset.messageId===tail,scroll:root.scrollTop,end:root.scrollHeight-root.clientHeight,timeline:rect(root),composer:rect(document.getElementById('message-composer'))});
    window.jumpFrame=requestAnimationFrame(sample);
   }
   window.jumpFrames=frames;sample();
  },live.id);
  try{
   await jump.click();
   await until(()=>jumpRequest,'latest request held');
   assert.equal(await timeline(page).evaluate(root=>root.scrollTop),historicalTop,'pending jump preserves the reading position');
  }finally{releaseJump();}
  await until(async()=>await rows(page).count()===50&&await rows(page).last().getAttribute('data-message-id')===live.id,'natural historical window Jump to latest fetches current tail');
  await until(()=>timeline(page).evaluate(root=>Math.abs(root.scrollHeight-root.scrollTop-root.clientHeight)<=1),'same-URL historical jump reaches the bottom of the latest page');
  await jump.waitFor({state:'hidden'});
  const frames=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{cancelAnimationFrame(window.jumpFrame);resolve(window.jumpFrames)})));
  assert(frames.some(frame=>frame.latest),'sampled the latest page');
  for(const frame of frames){
   assert(Math.abs(frame.scroll-(frame.latest?frame.end:historicalTop))<=1,JSON.stringify(frame));
   for(const region of ['timeline','composer'])assert(frame[region].every((value,index)=>Math.abs(value-frames[0][region][index])<=1),JSON.stringify(frame));
  }
  assert.equal(jumpRequest.headers()['x-oie-fragment'],'timeline','historical jump uses the timeline fragment');
  assert(await page.evaluate(()=>window.jumpNodes.every(node=>node===document.getElementById(node.id))));
  assert.equal(page.url(),historicalURL);
  assert.equal(await page.evaluate(()=>history.length),historicalHistory);
  await page.unroute(historicalURL);
  assert.equal(await page.locator('#message-composer').inputValue(),draft);
  assert.equal(app.documents(),1);
  const target=messageAt(1500),source=page.locator(`[data-message-id="${live.id}"] [data-reply-target]`);await source.click();await until(async()=>new URL(page.url()).searchParams.get('message')===target.id&&await rows(page).count()===50,'reply opens bounded context');bounds=await snapshot(page);assert.equal(bounds.min,1476);assert.equal(bounds.max,1525);assert(await page.locator(`[data-message-id="${target.id}"]`).evaluate(row=>document.activeElement===row));const contextPosition=await anchor(page);state.imageReady=true;emit('message.preview_changed');await until(async()=>await page.locator(`[data-message-id="${messageAt(imageIndex).id}"] img.oie-preview-thumbnail`).evaluate(image=>image.complete&&image.naturalWidth===1),'late retained image height');await until(async()=>Math.abs((await page.locator(`[data-message-id="${contextPosition.id}"]`).boundingBox()).y-contextPosition.y)<3,'media height preserves context anchor');assert.equal(await page.locator('#message-composer').inputValue(),draft);await pageOnce(page,'older');await pageOnce(page,'newer');assert.equal(new URL(page.url()).searchParams.get('message'),target.id);assert(await page.locator('[data-jump-latest]').isVisible());await page.locator('[data-jump-latest]').click();await until(async()=>!new URL(page.url()).searchParams.has('message')&&await rows(page).count()===50&&await rows(page).last().getAttribute('data-message-id')===live.id,'Jump to latest bounded reset');assert.equal(await page.locator('#message-composer').inputValue(),draft);assert.equal(app.documents(),1);findings.push('Historical SSE refresh stays within retained window, applies canonical correction/star/reply metadata, and does not splice a disconnected latest batch; natural historical Jump to latest fetches the current tail; reply context pages both directions and late image layout preserves position; Jump to latest resets to50 rows');await context.close();
  app=await open({}, {width:390,locale:'pt-BR',touch:true});({page,context}=app);
  const mobileComposer=page.locator('#message-composer');
  const beforeGrowth=await timeline(page).boundingBox();
  await mobileComposer.fill('One\nTwo\nThree\nFour\nFive\nSix');
  await until(async()=>Math.abs((await timeline(page).boundingBox()).height-beforeGrowth.height)>40&&
   await timeline(page).evaluate(root=>root.scrollHeight-root.scrollTop-root.clientHeight<=1),
   'growing mobile composer keeps the latest message in view');
  await mobileComposer.clear();
  for(let n=0;n<4;n++)await pageOnce(page,'older');
  const mobileJump=page.getByRole('button',{name:'Ir para as mais recentes',exact:true});
  await mobileJump.waitFor();
  await timeline(page).evaluate(root=>{root.scrollTop=root.clientHeight+100;root.dispatchEvent(new Event('scroll'))});
  await mobileJump.tap();
  await until(async()=>await rows(page).count()===50&&await rows(page).last().getAttribute('data-message-id')===live.id&&
   await timeline(page).evaluate(root=>Math.abs(root.scrollHeight-root.scrollTop-root.clientHeight)<=1),'mobile historical jump reaches the last message and the bottom');
  await mobileJump.waitFor({state:'hidden'});
  await context.close();
  for(const mode of ['failure','foreign','duplicate','nonadvancing','unordered','empty']){state.mode='normal';app=await open();({page,context}=app);const original=await snapshot(page),cursor=original.ids[0];state.mode=mode;await boundary(page,'older');await until(async()=>await edge(page,'older').getAttribute('data-state')==='failed','explicit '+mode+' retry');assert.deepEqual((await snapshot(page)).ids,original.ids);const failed=state.reads.filter(read=>read.chat===chat&&read.cursor===cursor&&read.direction==='older').length;for(let n=0;n<3;n++)await boundary(page,'older');emit();await sleep(300);assert.equal(state.reads.filter(read=>read.chat===chat&&read.cursor===cursor&&read.direction==='older').length,failed,'automatic failed cursor loop '+mode);state.mode='normal';await edge(page,'older').locator('[data-timeline-load="older"]').click();await until(async()=>await rows(page).count()===100,'manual retry '+mode);await snapshot(page);assert.equal(state.reads.filter(read=>read.chat===chat&&read.cursor===cursor&&read.direction==='older').length,failed+1);await context.close()}
  for(const focused of [false,true]){
   state.mode='normal';state.aliases.clear();app=await open({message:messageAt(1024).id});({page,context}=app);await sleep(250);
   for(let n=0;n<3;n++)await pageOnce(page,'newer');
   const beforeAlias=await snapshot(page),alias=messageAt(1000),canonical=messageAt(100);
   assert.equal(beforeAlias.min,1000);assert.equal(beforeAlias.max,1199);
   const aliasURL=page.url(),aliasHistory=await page.evaluate(()=>history.length),readStart=state.reads.length;
   if(focused)await page.locator(`[data-message-id="${alias.id}"]`).evaluate((row,id)=>{
    document.addEventListener('oie:timeline-focus',event=>{
     if(event.detail.id===id)requestAnimationFrame(()=>{
      const target=document.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
      window.aliasHighlightObserved=target?.classList.contains('oie-reply-highlight')===true;
     });
    });
    row.focus({preventScroll:true});
   },canonical.id);
   else await page.locator('#message-composer').evaluate(input=>input.focus({preventScroll:true}));
   state.aliases.set(alias.id,canonical.id);await boundary(page,'older');
   if(focused){
    await until(async()=>await rows(page).count()===50&&await page.locator(`[data-message-id="${canonical.id}"]`).count()===1,'focused distant alias resets bounded context');
    const recovered=await snapshot(page);assert.deepEqual(recovered.ids,logical().slice(76,126).map(message=>message.id));
    assert(await page.locator(`[data-message-id="${canonical.id}"]`).evaluate(row=>document.activeElement===row));
    await page.waitForFunction(()=>window.aliasHighlightObserved===true);
   }else{
    await until(async()=>await page.locator(`[data-message-id="${alias.id}"]`).count()===0&&await rows(page).first().getAttribute('data-message-id')===messageAt(950).id,'nonfocused distant alias retires and retries surviving edge');
    const recovered=await snapshot(page);assert.deepEqual(recovered.ids,logical().slice(950,1150).map(message=>message.id));
    assert.equal(await page.locator(`[data-message-id="${canonical.id}"]`).count(),0);
    assert(state.reads.slice(readStart).some(read=>read.direction==='older'&&read.cursor===messageAt(1001).id&&read.limit===50));
    assert(!recovered.ids.some(messageID=>positions.get(messageID)<900));
   }
   assert.equal(page.url(),aliasURL);assert.equal(await page.evaluate(()=>history.length),aliasHistory);assert.equal(app.documents(),1);
   await context.close();state.aliases.clear();
  }
  findings.push('A distant after-mount correction alias never joins disconnected ranges: an unfocused edge retires and retries from its surviving neighbor; focused aliases reset to50 canonical context rows without navigation or history changes');
  app=await open();({page,context}=app);
  const staleEdge=messages.at(-1),staleWindow=await snapshot(page),hiddenInterior=messages.at(-25),staleItems=[hiddenInterior,...messages.slice(-2)];
  assert.equal(staleWindow.ids.at(-1),staleEdge.id);
  await timeline(page).evaluate((root,id)=>{
   const target=root.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
   root.scrollTop+=target.getBoundingClientRect().top-root.getBoundingClientRect().top+5;
   root.dispatchEvent(new Event('scroll'));
  },hiddenInterior.id);
  assert.equal((await anchor(page)).id,hiddenInterior.id);
  const survivorId=staleWindow.ids[staleWindow.ids.indexOf(hiddenInterior.id)+1];
  const survivor=page.locator(`[data-message-id="${survivorId}"]`),survivorTop=(await survivor.boundingBox()).y;
  for(const item of staleItems){
   state.hidden.add(item.id);
   state.edits.set(item.id,{revisionId:id(9000099),sendState:'queued',scheduledAt:new Date(baseTime+3600000).toISOString()});
  }
  emit('conversation.updated');
  await until(async()=>await page.locator(`[data-message-id="${staleEdge.id}"]`).count()===0,'refresh retires the hidden latest boundary without a message event');
  assert.deepEqual((await snapshot(page)).ids,staleWindow.ids.filter(id=>!state.hidden.has(id)));
  await until(async()=>Math.abs((await survivor.boundingBox()).y-survivorTop)<3,'hidden visible anchor preserves its surviving neighbor');
  assert(app.reads.some(read=>read.mode==='window'&&read.newest===staleEdge.id));
  assert.equal(app.documents(),1);
  await context.close();state.hidden.clear();for(const item of staleItems)state.edits.delete(item.id);
  findings.push('A refresh window removes multiple rescheduled boundary rows even when their message events were missed.');
  const queuedEdge=messages.at(-50),releaseTime=positionTime(messages.at(-1))+100;
  state.edits.set(queuedEdge.id,{isOwn:true,sendState:'queued'});
  app=await open();({page,context}=app);
  await sleep(250);
  const queuedWindow=await snapshot(page);
  assert.equal(queuedWindow.ids[0],queuedEdge.id);
  state.edits.set(queuedEdge.id,{isOwn:true,sendState:'submitted',revisionId:id(9000100),timelineAt:new Date(releaseTime).toISOString()});
  await boundary(page,'older');
  await until(async()=>await rows(page).count()>=99&&await edge(page,'older').getAttribute('data-state')!=='loading',
   'older paging retries from the stable neighbor of a released anchor');
  const afterRelease=await snapshot(page);
  assert.equal(afterRelease.min,queuedWindow.min-50);
  assert(app.reads.some(read=>read.direction==='older'&&read.cursor===queuedEdge.id));
  assert(app.reads.some(read=>read.direction==='older'&&read.cursor===queuedWindow.ids[1]));
  assert.equal(await edge(page,'older').getAttribute('data-state'),'');
  await context.close();state.edits.delete(queuedEdge.id);
  findings.push('Older paging recovers from an already released cursor without introducing a gap or remounting the conversation.');
  state.mode='normal';app=await open();({page,context}=app);state.hold=true;state.pending=[];state.aborted=[];await boundary(page,'older');await until(()=>state.pending.length===1,'held page before conversation switch');await page.locator(`a[data-conversation-id="${otherChat}"]`).click();await until(async()=>await page.locator('body').getAttribute('data-conversation-id')===otherChat&&await rows(page).count()===50,'new conversation replaces timeline');await until(()=>state.aborted.length===1,'conversation route aborts old page');release();await sleep(150);assert((await rows(page).evaluateAll(nodes=>nodes.map(node=>node.dataset.messageId))).every(messageID=>others.some(message=>message.id===messageID)));assert.equal(app.documents(),1);await context.close();findings.push('Foreign/unordered/duplicate/nonadvancing/empty/failing pages preserve the current scope and need explicit retry; conversation replacement aborts old reads and rejects late rows');
  for(const width of [1280,390]){
   const mobile=width===390;
   app=await open({}, {width,touch:mobile,locale:mobile?'pt-BR':'en'});({page,context}=app);
   await until(async()=>await timeline(page).getAttribute('data-timeline-busy')==='false','latest timeline settled before live messages');
   const newMessages=page.getByRole('button',{name:mobile?'Ir para as mais recentes':'Jump to latest',exact:true});
   const unreadBadge=newMessages.locator('[data-jump-latest-badge]');
   const composer=page.locator('#message-composer');
   await composer.fill(draft);
   const fromBottom=distance=>timeline(page).evaluate((root,distance)=>{
    root.scrollTop=root.scrollHeight-root.clientHeight-distance;
    root.dispatchEvent(new Event('scroll'));
   },distance);
   const atBottom=()=>timeline(page).evaluate(root=>Math.abs(root.scrollHeight-root.clientHeight-root.scrollTop)<=1);
   const afterRefresh=await timeline(page).evaluate(root=>{
    const originalDivider=root.querySelector('.oie-day-divider');
    const snapshot=document.createElement('div');
    const copy=root.cloneNode(true);
    copy.id='live-timeline';
    snapshot.append(copy);
    window.OieTimeline.refresh(snapshot);
    root.scrollTop=root.scrollHeight-root.clientHeight-30;
    root.dispatchEvent(new Event('scroll'));
    return new Promise(resolve=>requestAnimationFrame(()=>resolve({
     gap:root.scrollHeight-root.clientHeight-root.scrollTop,
     sameDivider:root.querySelector('.oie-day-divider')===originalDivider,
    })));
   });
   assert(Math.abs(afterRefresh.gap-30)<=1,'a scroll made during refresh preserves the reading position');
   assert(afterRefresh.sameDivider,'a refresh leaves the existing day divider mounted');
   const gapAfterPreviews=await timeline(page).evaluate(root=>new Promise(resolve=>{
    document.dispatchEvent(new CustomEvent('oie:previews-refresh',{detail:document.createElement('div')}));
    requestAnimationFrame(()=>resolve(root.scrollHeight-root.clientHeight-root.scrollTop));
   }));
   assert(Math.abs(gapAfterPreviews-30)<=1,'a preview refresh keeps its distance from the latest message');
   for(const initialGap of [0,250]){
    await fromBottom(initialGap);
    const finalGap=await timeline(page).evaluate(root=>{
     const snapshot=document.createElement('div');
     const copy=root.cloneNode(true);
     copy.id='live-timeline';
     snapshot.append(copy);
     return new Promise(resolve=>{
      // Native scroll notifications can arrive after an already queued correction.
      requestAnimationFrame(()=>{root.scrollTop=root.scrollHeight-root.clientHeight-500});
      window.OieTimeline.refresh(snapshot);
      requestAnimationFrame(()=>resolve(root.scrollHeight-root.clientHeight-root.scrollTop));
     });
    });
    assert(Math.abs(finalGap-500)<=1,`refresh must preserve a scroll before its event arrives (started ${initialGap}px from the bottom, ended ${finalGap}px away)`);
   }
   const queueIncoming=(suffix,text,sender='Bob')=>{
    const message={...messages.at(-1),id:id(suffix+width),revisionId:id(suffix+10000+width),sender:{id:id(sender==='Bob'?9:8),displayName:sender},originalText:text,createdAt:new Date(Date.parse(messages.at(-1).createdAt)+100).toISOString(),isOwn:false,sendState:'received'};
    positions.set(message.id,messages.length);messages.push(message);emit('message.created');
    return message.id;
   };
   const waitForTail=messageID=>until(async()=>await rows(page).last().getAttribute('data-message-id')===messageID&&await timeline(page).getAttribute('data-timeline-busy')==='false','incoming message finishes the live page');
   const watchArrival=async messageID=>{
    await page.evaluate(messageID=>{
     function received(event){
      if(!event.detail.querySelector(`#live-timeline [data-message-id="${CSS.escape(messageID)}"]`))return;
      window.arrivalSeen=messageID;
      document.removeEventListener('oie:previews-refresh',received);
     }
     document.addEventListener('oie:previews-refresh',received);
    },messageID);
    return ()=>page.waitForFunction(messageID=>window.arrivalSeen===messageID,messageID);
   };
   const sampleLiveFrames=()=>timeline(page).evaluate(root=>{
    const rect=node=>{const {x,y,width,height}=node.getBoundingClientRect();return [x,y,width,height]};
    const row=[...root.querySelectorAll(':scope > [data-message-id]')].find(row=>row.getBoundingClientRect().bottom>root.getBoundingClientRect().top);
    const frames=[];
    function sample(){
     frames.push([...rect(root),...rect(document.getElementById('message-composer')),row.getBoundingClientRect().top]);
     window.liveFrame=requestAnimationFrame(sample);
    }
    window.liveFrames=frames;sample();
   });
   const assertStableFrames=async(label)=>{
    const frames=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{cancelAnimationFrame(window.liveFrame);resolve(window.liveFrames)})));
    assert(frames.length>1,label+' samples painted frames');
    for(const frame of frames)assert(frame.every((value,index)=>Math.abs(value-frames[0][index])<=1),JSON.stringify({label,expected:frames[0],actual:frame}));
   };
   for(const moveWhileLoading of [false,true]){
    await composer.evaluate(input=>input.focus({preventScroll:true}));
    await fromBottom(moveWhileLoading?0:30);
    let releasePage,held=false;
    const gate=new Promise(resolve=>releasePage=resolve);
    const holdPage=async route=>{
     if(new URL(route.request().url()).searchParams.get('direction')==='newer'){held=true;await gate}
     await route.continue();
    };
    await page.route('**/ui/timeline?*',holdPage);
    if(!moveWhileLoading)await sampleLiveFrames();
    const unreadCount=moveWhileLoading?104:1;
    conversations[0].unreadCount=unreadCount;
    const incoming=queueIncoming(moveWhileLoading?9700000:9600000,'Incoming while reading history');
    try{
     await until(()=>held,'incoming page is pending');
     if(moveWhileLoading){
      assert(await atBottom());
      assert(await page.locator('[data-jump-latest]').isHidden(),'a pending live page must not show the jump button at the bottom');
      await fromBottom(400);
      await sampleLiveFrames();
     }
     await newMessages.waitFor();
     await unreadBadge.waitFor();
     assert.equal(await unreadBadge.textContent(),unreadCount>99?'+99':String(unreadCount));
     assert.equal(await newMessages.getAttribute('aria-description'),(mobile?'Não lidas':'Unread')+': '+unreadCount);
     assert.equal(await newMessages.locator('use[href$="#hi-16-solid-arrow-down"]').count(),1);
     const size=await newMessages.boundingBox();
     assert.equal(size.width,size.height);
     if(!moveWhileLoading){
      conversations[0].unreadCount=0;
      emit('conversation.updated');
      await unreadBadge.waitFor({state:'hidden'});
      assert.equal(await newMessages.getAttribute('aria-description'),null);
      assert(await newMessages.isVisible());
     }
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }finally{releasePage()}
    await waitForTail(incoming);
    await assertStableFrames('delayed incoming page, moveWhileLoading='+moveWhileLoading);
    assert(await newMessages.isVisible());
    assert.equal(await composer.inputValue(),draft);
    assert(await composer.evaluate(input=>document.activeElement===input));
    await page.unroute('**/ui/timeline?*',holdPage);
    await newMessages.focus();
    await newMessages.press('Enter');
    await until(atBottom,'new messages shortcut reaches the bottom');
    await newMessages.waitFor({state:'hidden'});
    assert(await timeline(page).evaluate(root=>document.activeElement===root),'keyboard jump leaves focus at the timeline');
    conversations[0].unreadCount=0;
   }
   const bounds=await timeline(page).boundingBox();
   await composer.evaluate(input=>input.focus({preventScroll:true}));
   await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
   const scrollTop=()=>timeline(page).evaluate(root=>root.scrollTop);
   for(let batch=0;batch<3;batch++){
    const previousTop=await scrollTop();
    await page.mouse.wheel(0,-320);
    await until(async()=>await scrollTop()<=previousTop-300,'wheel moves up through the history');
    await sampleLiveFrames();
    queueIncoming(9500000+batch*10,'A new message while scrolling');
    queueIncoming(9500001+batch*10,'Another message in the same burst','Rita');
    const last=queueIncoming(9500002+batch*10,'Last message in the burst');
    await waitForTail(last);
    await assertStableFrames('incoming burst '+batch);
    assert(await newMessages.isVisible());
   }

   state.hold=true;
   try{
    await page.mouse.wheel(0,-10000);
    await until(()=>state.pending.length===1,'older page is pending during wheel navigation');
    await sampleLiveFrames();
    const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/ui/refresh');
    queueIncoming(9510000,'First arrival during older paging');
    const last=queueIncoming(9510001,'Second arrival during older paging','Rita');
    assert.equal(await (await refreshed).finished(),null);
    release();
    await waitForTail(last);
    await assertStableFrames('older page and incoming messages');
   }finally{release()}
   assert(await newMessages.isVisible());
   assert.equal(await composer.inputValue(),draft);
   assert(await composer.evaluate(input=>document.activeElement===input));

   // A large wheel can stop short while Chromium settles the new scroll range.
   for(let gesture=0;gesture<3&&!await atBottom();gesture++){
    await page.mouse.wheel(0,100000);
    await timeline(page).evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   }
   await until(atBottom,'manually scrolling down reaches the latest message');
   await newMessages.waitFor({state:'hidden'});
   let followed;
   for(let n=0;n<55;n++)followed=queueIncoming(9800000+n,'Incoming burst at the bottom');
   await waitForTail(followed);
   assert(await atBottom());
   assert(await newMessages.isHidden());

   const roomForMessages=200-await rows(page).count();
   for(let n=0;n<roomForMessages;n++)followed=queueIncoming(9520000+n,'Incoming message before the window is full');
   await waitForTail(followed);
   assert.equal(await rows(page).count(),200);
   await timeline(page).evaluate(root=>{root.scrollTop=root.clientHeight+100;root.dispatchEvent(new Event('scroll'));});
   const pausedIncoming=queueIncoming(9530000,'Arrival while the oldest rows are visible');
   await until(async()=>await edge(page,'newer').getAttribute('data-state')==='paused','newer page pauses at capacity');
   await newMessages.waitFor();
   await fromBottom(0);
   assert(await newMessages.isVisible(),'the notice stays available at a stale bottom');
   let sendLatest,capturedLatest=false;
   const latestGate=new Promise(resolve=>sendLatest=resolve),jumpURL=page.url();
   const holdLatest=async route=>{
    if(route.request().headers()['x-oie-fragment']!=='timeline'){await route.continue();return}
    const response=await route.fetch();
    assert((await response.text()).includes(pausedIncoming));
    capturedLatest=true;
    await latestGate;
    await route.fulfill({response});
   };
   await page.route(jumpURL,holdLatest);
   const arrivalDuringJump=id(9530010+width);
   try{
    await newMessages.click();
    await until(()=>capturedLatest,'latest fragment has been fetched before the next arrival');
    const arrived=await watchArrival(arrivalDuringJump);
    queueIncoming(9530010,'Arrival while the latest fragment is held');
    await arrived();
    await composer.fill(draft+' while jumping');
   }finally{sendLatest()}
   await waitForTail(arrivalDuringJump);
   await page.unroute(jumpURL,holdLatest);
   assert(await atBottom());
   assert(await newMessages.isHidden());
   assert.equal(await composer.inputValue(),draft+' while jumping');
   assert(await composer.evaluate(input=>document.activeElement===input),'a delayed jump preserves focus after returning to the composer');
   await composer.fill(draft);

   state.hold=true;state.mode='failure';
   const afterOlderFailure=id(9540000+width);
   try{
    await boundary(page,'older');
    await until(()=>state.pending.length===1,'older request is pending before the arrival');
    const arrived=await watchArrival(afterOlderFailure);
    queueIncoming(9540000,'Arrival before an older page fails');
    await arrived();
    release();
    await until(async()=>await edge(page,'older').getAttribute('data-state')==='failed','older request fails after the arrival');
   }finally{release();state.mode='normal'}
   await newMessages.waitFor();
   await newMessages.focus();
   await newMessages.press('Enter');
   await waitForTail(afterOlderFailure);
   assert(await atBottom());
   assert(await newMessages.isHidden());
   assert(await timeline(page).evaluate(root=>document.activeElement===root),'keyboard recovery leaves focus at the timeline');

   await fromBottom(400);
   let releaseIncoming,heldIncoming=false,conversationRequests=0;
   const incomingGate=new Promise(resolve=>releaseIncoming=resolve);
   const holdIncoming=async route=>{
    if(new URL(route.request().url()).searchParams.get('direction')==='newer'){heldIncoming=true;await incomingGate}
    await route.continue();
   };
   page.on('request',request=>{if(request.headers()['x-oie-fragment']==='conversation')conversationRequests++});
   await page.route('**/ui/timeline?*',holdIncoming);
   const liveIncoming=queueIncoming(9400000,'Incoming before jumping to latest');
   try{
    await until(()=>heldIncoming,'incoming tail page held while reading');
    await page.locator('[data-jump-latest]').click();
    await until(async()=>await timeline(page).evaluate(root=>root.scrollHeight-root.scrollTop-root.clientHeight<3),'jump scrolls to the mounted tail before the newer page arrives');
    assert.equal(conversationRequests,0,'a pending live page must not replace the conversation pane');
   }finally{releaseIncoming()}
   await waitForTail(liveIncoming);
   await until(async()=>await timeline(page).evaluate(root=>root.scrollHeight-root.scrollTop-root.clientHeight<3),'jump follows the incoming message after its delayed response');
   assert(await page.locator('[data-jump-latest]').isHidden());
   await page.unroute('**/ui/timeline?*',holdIncoming);
   let releaseNewer,heldNewer=false;
   const newerGate=new Promise(resolve=>releaseNewer=resolve);
   await page.route('**/ui/timeline?*',async route=>{const url=new URL(route.request().url());if(url.searchParams.get('direction')==='newer'){heldNewer=true;await newerGate}await route.continue()});
   const outgoing={...messages.at(-1),id:id(9100000+width),revisionId:id(9200000+width),sender:{id:account,displayName:'Alice'},originalText:'Own send follows latest '+width,createdAt:new Date(Date.parse(messages.at(-1).createdAt)+100).toISOString(),isOwn:true,sendState:'submitted'};
   await page.route('**/ui/messages/send',async route=>{const values=new URLSearchParams(route.request().postData());assert.equal(values.get('originalText'),outgoing.originalText);positions.set(outgoing.id,messages.length);messages.push(outgoing);await route.fulfill({json:{ok:true,accepted:true,messageId:outgoing.id,nextKey:id(9300000+width)}})});
   try{
    await page.locator('#message-composer').fill(outgoing.originalText);await page.locator('[data-send-message]').click();
    await until(()=>heldNewer,'own acceptance starts bounded newer-page recovery');
    await until(async()=>await page.evaluate(()=>window.OieTimeline.hasNewer),'newer boundary temporarily active');
    // Scroll notifications may be coalesced when the accepted placeholder is
    // replaced at the same position. Completion must clear the notice itself.
    await timeline(page).evaluate(root=>{root.addEventListener('scroll',event=>event.stopImmediatePropagation(),{capture:true})});
   }finally{releaseNewer()}
   await until(async()=>await rows(page).last().getAttribute('data-message-id')===outgoing.id&&await timeline(page).getAttribute('data-timeline-busy')==='false'&&!await page.evaluate(()=>window.OieTimeline.hasNewer),'own canonical message completes newer-page recovery');
   await until(async()=>await timeline(page).evaluate(root=>root.scrollHeight-root.scrollTop-root.clientHeight<3),'own send stays at latest');
   assert.equal(await page.locator('[data-jump-latest]').isVisible(),false,'own send at latest must not leave a false new-message notice');
   assert.equal(app.documents(),1);await context.close();
   app=await open({message:outgoing.id},{width,touch:mobile,locale:mobile?'pt-BR':'en',count:25});({page,context}=app);
   await until(atBottom,'opening the newest source reaches the bottom');
   assert(await page.locator('[data-jump-latest]').isHidden(),'the newest source needs no jump at the bottom');
   assert(await rows(page).last().evaluate(row=>document.activeElement===row));
   await waitForTail(queueIncoming(9900000,'Incoming while at the newest source'));
   assert(await atBottom());
   assert(await page.locator('[data-jump-latest]').isHidden());
   assert.equal(new URL(page.url()).searchParams.get('message'),outgoing.id);
   assert.equal(app.documents(),1);await context.close();
  }
  for(const leaveLive of [false,true]){
   const sourceMessage=messages.at(leaveLive?-60:-20);
   state.edits.set(sourceMessage.id,{isOwn:true,sendState:'queued'});
   app=await open({message:sourceMessage.id},{count:leaveLive?50:44});({page,context}=app);
   await boundary(page,'newer');
   if(leaveLive){
    await until(async()=>await rows(page).last().getAttribute('data-message-id')===messages.at(-1).id,'source context loads the newest rows');
    await boundary(page,'newer');
   }
   await until(()=>page.evaluate(()=>window.OieTimeline.liveAttached),'scrolling to the end leaves the source context');
   if(leaveLive){
    for(let n=0;n<3;n++)await pageOnce(page,'older');
    assert(!await page.evaluate(()=>window.OieTimeline.liveAttached),'older paging detaches from the live tail');
   }
   const sourceRow=timeline(page).locator('[data-message-id="'+sourceMessage.id+'"]');
   assert.equal(await sourceRow.count(),1,'the old source remains mounted');
   await page.locator('#message-composer').fill(draft);
   await timeline(page).evaluate((root,leaveLive)=>{
    root.scrollTop=leaveLive?root.clientHeight+100:root.scrollHeight-root.clientHeight-1200;
    root.dispatchEvent(new Event('scroll'));
   },leaveLive);
   const originalPosition=await anchor(page),sourceURL=page.url();
   state.edits.set(sourceMessage.id,{isOwn:true,sendState:'submitted',revisionId:id(9700010),timelineAt:new Date(positionTime(messages.at(-1))+100).toISOString()});
   emit('conversation.updated');
   if(leaveLive)await sourceRow.waitFor({state:'detached'});
   else await until(async()=>await rows(page).last().getAttribute('data-message-id')===sourceMessage.id,'released source rejoins the live tail');
   assert(!app.reads.some(read=>read.mode==='context'),'an old source link does not refocus a released message');
   assert.deepEqual(await anchor(page),originalPosition);
   assert(await page.locator('#message-composer').evaluate(input=>document.activeElement===input));
   assert.equal(await page.locator('#message-composer').inputValue(),draft);
   assert.equal(page.url(),sourceURL);
   if(!leaveLive){
    state.hidden.add(sourceMessage.id);
    emit('conversation.history_pruned',{historyPruned:{conversationId:chat,messageIds:[sourceMessage.id]}});
    await page.locator('#context-notice [data-return-latest]').waitFor();
    assert.match(await page.locator('#context-notice').textContent(),/Original message unavailable/);
    assert.equal(await sourceRow.count(),0);
    assert.equal(page.url(),sourceURL);
    state.hidden.delete(sourceMessage.id);
   }
   await context.close();state.edits.delete(sourceMessage.id);
  }
  findings.push('Desktop and mobile preserve the visible row during preview refreshes, scroll events delivered after refresh, three bursts while scrolling up, and arrivals during delayed older paging. Returning manually or with the shortcut resumes following, including a burst of 55 messages across pages. Own sends follow the canonical message and clear the transient newer-page indicator.');
  app=await open({message:target.id},{locale:'pt-BR',width:390,touch:true,theme:'light'});({page,context}=app);await snapshot(page);await pageOnce(page,'older');await page.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});const axe=await page.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa']}}));assert.deepEqual(axe.violations.map(value=>({id:value.id,nodes:value.nodes.map(node=>node.target)})),[]);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await fs.mkdir(path.join(__dirname,'artifacts'),{recursive:true});await page.screenshot({path:path.join(__dirname,'artifacts','timeline-scroll-mobile.png')});await context.close();assert.equal(state.writes,0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await fs.writeFile(path.join(__dirname,'artifacts','timeline-scroll-report.json'),JSON.stringify({findings,retainedMessages:messages.length,engineReads:state.reads.length,contextReads:state.contexts.length,mediaReads:state.videoReads,pageErrors:errors,unexpectedMutations:state.writes,externalBrowserRequests:external},null,2));console.log('PASS: bounded bidirectional retained timeline, exact-ms ordering, viewport anchoring, protected media, historical SSE, source context, retries/abort and mobile accessibility');
 }catch(error){if(debugPage&&!debugPage.isClosed())console.error('Timeline failure evidence',JSON.stringify(await debugPage.evaluate(()=>({url:location.href,rows:{count:document.querySelectorAll('#message-timeline > [data-message-id]').length,edges:[...document.querySelectorAll('#message-timeline > [data-message-id]')].filter((row,index,rows)=>index<3||index>=rows.length-3).map(row=>({id:row.dataset.messageId,ms:row.dataset.createdMs}))},edges:[...document.querySelectorAll('[data-timeline-edge]')].map(edge=>({...edge.dataset,text:edge.innerText})),envelope:document.querySelector('template[data-timeline-page]')?.outerHTML,focus:document.activeElement?.outerHTML.slice(0,300)})).catch(()=>({unavailable:true}))),JSON.stringify({mode:state.mode,reads:state.reads.slice(-12),contexts:state.contexts.slice(-4),pending:state.pending.map(value=>value.cursor),aborted:state.aborted,errors}));throw error}finally{release();await browser.close();child.kill('SIGTERM');for(const stream of streams)stream.end();api.closeAllConnections();await new Promise(resolve=>api.close(resolve))}
})().catch(error=>{console.error(error);process.exitCode=1});
