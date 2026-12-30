// Adversarial browser checks against an independent stateful HTTP API fixture.
// Real XMPP delivery is verified separately by engine-browser.cjs.
const assert=require('node:assert/strict');
const http=require('node:http');const path=require('node:path');const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');const {once}=require('node:events');const {chromium}=require('playwright');
const artifacts=path.join(__dirname,'artifacts');
const id=n=>'019a5df0-0000-7000-8000-'+String(n).padStart(12,'0');
const engine=id(1),account=id(2),chat=id(3);
async function checkRefreshBurst(browser, url) {
  const page = await browser.newPage();
  try {
    await page.clock.install({time: new Date('2026-01-01T00:00:00Z')});
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    await page.goto(url);
    await page.evaluate(() => {
      const fetch = window.fetch.bind(window);
      window.refreshStarts = [];
      window.fetch = (...args) => {
        if (new URL(args[0], location.href).pathname !== '/ui/refresh') return fetch(...args);
        window.refreshStarts.push(performance.now());
        // Release the slow first read only after the burst fills its trailing slot.
        const response = () => new Response('', {status: 503});
        if (window.refreshStarts.length > 1) return Promise.resolve(response());
        return new Promise(resolve => { window.releaseRefresh = () => resolve(response()); });
      };
    });
    for (let i = 0; i < 16; i++) {
      await page.evaluate(() => document.dispatchEvent(new Event('oie:refresh-request')));
      await page.clock.runFor(25);
    }
    assert.equal(await page.evaluate(() => window.refreshStarts.length), 1,
      'a continuous burst starts a refresh and keeps at most one read in flight');
    await page.evaluate(() => window.releaseRefresh());
    await page.clock.runFor(50);
    assert.equal(await page.evaluate(() => window.refreshStarts.length), 2,
      'invalidations during the slow read get one trailing refresh');
    for (let i = 0; i < 6; i++) {
      await page.evaluate(() => document.dispatchEvent(new Event('oie:refresh-request')));
      await page.clock.runFor(25);
    }
    await page.clock.runFor(300);
    const starts = await page.evaluate(() => window.refreshStarts);
    assert.equal(starts.length, 3);
    assert(starts[2] - starts[1] >= 250, 'even fast responses respect the burst rate limit');
  } finally {
    await page.close();
  }
}

(async()=>{
 const state={messages:[],operations:new Map(),effects:0,cancelEffects:0,seq:0,connection:'not_connected',error:null};const streams=new Set();
 const conversation=()=>({id:chat,revisionId:id(4),accountId:account,kind:state.showRoom?'room':'direct',address:state.showRoom?'saved@conference.localhost':'bob@localhost',title:state.showRoom?'Saved room':'Bob',lastMessage:state.messages.at(-1)?.originalText||'',updatedAt:'2026-11-07T20:00:00Z',unreadCount:0,archived:false,favorite:false});
 const accountData={id:account,revisionId:id(5),address:'alice@localhost',protocol:'xmpp',label:'Alice test',createdAt:'2026-11-07T18:00:00Z',connectionState:'not_connected'};
 const emit=(type,message)=>{state.seq++;const event={id:engine+':'+state.seq,type,occurredAt:new Date().toISOString(),message};for(const stream of streams)stream.write(`id: ${event.id}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`)};
 const api=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');const u=new URL(req.url,'http://fixture');
  const write=(code,data)=>{res.statusCode=code;res.end(JSON.stringify(data))};
  const problem=(code,type,currentMessage)=>write(code,{type:'urn:oie:problem:'+type,title:'Problem',code:type,status:code,currentMessage});
  let raw='';for await(const chunk of req)raw+=chunk;let input={};try{if(raw)input=JSON.parse(raw)}catch{return problem(400,'invalid_request')}
  if(u.pathname==='/api/v1/engine/reset'&&state.resetEnabled){res.statusCode=204;return res.end()}
  if(u.pathname==='/api/v1/engine'&&state.engineDenied){res.statusCode=401;res.setHeader('Content-Type','application/problem+json');return res.end('{')}
  if(u.pathname==='/api/v1/engine')return state.engineDown ? problem(503,'unavailable') :
   write(200,{id:engine,role:'hosted',apiVersion:'0.2.0',eventCursor:engine+':'+state.seq});
  if(u.pathname==='/api/v1/accounts')return write(200,{items:[accountData]});
  if(u.pathname==='/api/v1/accounts/'+account)return write(200,accountData);
  if(u.pathname==='/api/v1/accounts/'+account+'/history')return write(200,{accountId:account,state:state.showRoom?'partial':'syncing',retainedMessages:state.messages.length,conversations:1,updatedAt:new Date().toISOString()});
  if(u.pathname==='/api/v1/accounts/'+account+'/connection'){
   if(req.method==='PUT'){state.connection='error';state.error='authentication_failed';emit('account.connection_changed');return write(202,{accountId:account,state:'error',lastErrorCode:state.error,updatedAt:new Date().toISOString()})}
   return write(200,{accountId:account,state:state.connection,lastErrorCode:state.error||undefined,updatedAt:new Date().toISOString()});
  }
  if(u.pathname==='/api/v1/conversations')return write(200,{items:[conversation()]});
  if(u.pathname==='/api/v1/conversations/'+chat)return state.chatRemoved ? problem(404,'not_found') : write(200,conversation());
  if(u.pathname.endsWith('/context')){
   const source=state.messages.find(m=>u.pathname==='/api/v1/conversations/'+chat+'/messages/'+m.id+'/context');
   return source?write(200,{targetId:source.id,items:[source],hasOlder:false,hasNewer:false}):problem(404,'not_found');
  }
  if(u.pathname==='/api/v1/conversations/'+chat+'/messages'){
   if(req.method==='GET'){
    const cursor=state.messages.find(m=>m.id===u.searchParams.get('cursor')),newer=u.searchParams.get('direction')==='newer';
    const compare=(a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)||a.id.localeCompare(b.id);
    return write(200,{items:state.messages.filter(m=>!cursor||(newer?compare(m,cursor)>0:compare(m,cursor)<0)).sort((a,b)=>compare(b,a))});
   }
   state.posts=(state.posts||0)+1;const key=req.headers['idempotency-key'];const known=state.operations.get(key);
   if(known){const message=known.acceptedMessage;return message.originalText===input.originalText?write(200,message):problem(409,'idempotency_conflict')}
   const message={id:id(100+state.effects),revisionId:id(200+state.effects),accountId:account,conversationId:chat,sender:{id:account,displayName:'Alice'},originalText:input.originalText,createdAt:new Date().toISOString(),isOwn:true,sendState:'queued'};
   state.effects++;state.messages.push(message);state.operations.set(key,{id:key,kind:'send_message',resourceId:message.id,status:'succeeded',createdAt:message.createdAt,acceptedMessage:structuredClone(message)});emit('message.created',message);return write(202,message);
  }
  if(u.pathname.startsWith('/api/v1/operations/')){const operation=state.operations.get(u.pathname.split('/').at(-1));if(!operation)return problem(404,'not_found');const {acceptedMessage,...metadata}=operation;return write(200,u.searchParams.get('includeAcceptedMessage')==='true'?{...metadata,acceptedMessage}:metadata)}
  if(u.pathname.startsWith('/api/v1/messages/')){
   const message=state.messages.find(m=>m.id===u.pathname.split('/')[4]);if(!message)return problem(404,'not_found');
   if(req.method==='POST'){
    if(message.sendState!=='queued'||message.revisionId!==input.expectedRevisionId)return problem(409,'state_conflict',message);
    message.sendState='cancelled';state.cancelEffects++;emit('message.updated',message);return write(200,message);
   }
   return write(200,message);
  }
  if(u.pathname==='/api/v1/events'){
   res.setHeader('Content-Type','text/event-stream');res.write(': ready\n\n');streams.add(res);req.on('close',()=>streams.delete(res));return;
  }
  problem(404,'not_found');
 });
 api.listen(0,'127.0.0.1');await once(api,'listening');
 const allocation=http.createServer();allocation.listen(0,'127.0.0.1');await once(allocation,'listening');const port=allocation.address().port;await new Promise(r=>allocation.close(r));
 const child=spawn(process.env.OIE_WEB_BINARY||path.resolve(__dirname,'../../bin/oie'),['--role','bff','--listen','127.0.0.1:'+port,'--engine-url','http://127.0.0.1:'+api.address().port],{stdio:['ignore','ignore','pipe']});
 const base='http://127.0.0.1:'+port;const browser=await chromium.launch({headless:true});const findings=[];
 const until=async(fn,name)=>{for(let i=0;i<160;i++){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('Timed out: '+name)};
 try{
  for(let i=0;i<50;i++){try{if((await fetch(base)).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
  if(process.env.OIE_SEND_GEOMETRY_ONLY==='1'){
    await require('./send-geometry.cjs')({browser,base,chat,state,emit,until,id});return;
  }
  if(process.env.OIE_OFFLINE_HISTORY_ONLY==='1'){
    await require('./offline-history.cjs')({browser,base,account,chat,state,until,id});return;
  }
  const checkOfflineConcurrency=()=>require('./offline-send-concurrency.cjs')({browser,base,chat,state,until,findings});
  if(process.env.OIE_OFFLINE_CONCURRENCY_ONLY==='1'){
    await checkOfflineConcurrency();
    for(const finding of findings)console.log('PASS: '+finding);
    return;
  }
  await checkRefreshBurst(browser, base+'/?chat='+chat+'&lang=en');
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'en',timezoneId:'America/Sao_Paulo'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog', dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss());
  await page.goto(base+'/?chat='+chat+'&lang=en&theme=dark');await page.locator('#message-composer').waitFor();
  await page.locator('[data-account-switcher]:visible').click();
  const switcher=page.getByRole('dialog',{name:'Switch account',exact:true});
  const accountLink=switcher.locator('[data-switch-account="'+account+'"]');await accountLink.focus();
  for(const [value,label]of [['connecting','Connecting…'],['connected','Connected'],['error','Connection error'],['not_connected','Not connected']]){
   state.connection=value;emit('account.connection_changed');
   const dot=accountLink.locator('[data-account-status]');
   await until(async()=>await dot.getAttribute('data-connection-state')===value,'focused account status '+value);
   assert.equal(await dot.getAttribute('title'),label);assert.equal(await dot.getAttribute('aria-label'),label);
   assert(await accountLink.evaluate(el=>document.activeElement===el));
   assert.equal(await accountLink.locator('.oie-profile-identity small').count(),1);
  }
  await page.keyboard.press('Escape');
  const draft='Keep this device draft 👋';await page.locator('#message-composer').fill(draft);await page.reload();await until(async()=>await page.locator('#message-composer').inputValue()===draft,'draft reload');
  const forged=await page.evaluate(async()=>{const form=document.querySelector('#send-message-form');const values=new URLSearchParams(new FormData(form));values.set('originalText','forged');values.set('csrf','forged');return(await fetch(form.action,{method:'POST',body:values,headers:{Accept:'application/json'}})).status});assert.equal(forged,403);assert.equal(state.effects,0);
  const guards=await page.evaluate(async()=>{const form=document.querySelector('#send-message-form');const values=new URLSearchParams(new FormData(form));values.set('originalText','blocked');values.set('engineId','019a5df0-0000-7000-8000-000000009999');const rejected=await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body:values});return {engine:rejected.status,method:(await fetch(form.action)).status}});assert.equal(guards.engine,409);assert.equal(guards.method,405);assert.equal(state.effects,0);
  findings.push('Device draft survives reload; forged CSRF/engine identity and wrong method have zero API effects');
  await until(async()=>await page.locator('[data-live-status]').textContent().then(t=>t.includes('Live updates connected')),'live stream ready before transport fault');assert(await page.locator('[data-live-status]').isHidden());
  await page.route('**/ui/messages/reconcile',route=>route.abort('connectionreset'));
  let dropped=false,release,allowRetry=false,sendAttempts=0;const gate=new Promise(resolve=>release=resolve);
  await page.route('**/ui/messages/send',async route=>{sendAttempts++;if(!dropped){dropped=true;await gate;await route.abort('connectionreset')}else if(allowRetry)await route.continue();else await route.abort('connectionreset')});
  const composerBounds=()=>page.locator('.oie-composer').evaluate(node=>{const box=node.getBoundingClientRect();return {top:box.top,height:box.height,bottom:box.bottom}});
  const beforeSend=await composerBounds();
  await page.evaluate(()=>{window.pendingSendPaints={active:true,frames:[]};const sample=()=>{if(!pendingSendPaints.active)return;const row=document.querySelector('[data-pending-send]');if(row){const r=row.getBoundingClientRect(),b=row.querySelector('.oie-message-content').getBoundingClientRect(),c=document.querySelector('.oie-composer').getBoundingClientRect();pendingSendPaints.frames.push({state:row.dataset.pendingState,x:b.x,y:b.y,width:b.width,height:b.height,rowHeight:r.height,composerTop:c.top})}requestAnimationFrame(sample)};requestAnimationFrame(sample)});

  await page.locator('[data-send-message]').click();await until(async()=>await page.locator('#send-message-form').getAttribute('data-busy')==='true','in-flight submission');assert(await page.locator('[data-send-message]').isDisabled());assert.equal(await page.locator('[data-pending-send-text]').textContent(),draft);assert(await page.locator('#retry-pending-send').isDisabled());assert.equal(await page.locator('[data-pending-send] .oie-message-content').evaluate(e=>getComputedStyle(e).opacity),'0.8');assert(await page.locator('[data-pending-send-status] [data-pending-state=sending]').evaluate(e=>e.getBoundingClientRect().width<=1&&e.getBoundingClientRect().height<=1),'sending label is screen-reader only');assert.equal(await page.locator('[data-pending-send]>.oie-message-meta').count(),0,'pending send has no extra status row');assert.deepEqual(await composerBounds(),beforeSend,'in-flight send preserves composer geometry');await page.evaluate(()=>document.querySelector('#send-message-form').requestSubmit());await new Promise(r=>setTimeout(r,100));assert.equal(state.effects,0);release();await until(async()=>await page.locator('[data-pending-send][data-pending-state=uncertain]').count()===1,'visible lost-response recovery');
  assert.equal(state.effects,0);assert.equal(await page.locator('#message-composer').inputValue(),'');assert(await page.locator('#message-composer').evaluate(e=>e.readOnly));assert.equal(await page.locator('#send-message-form [data-form-feedback]').textContent(),'');assert.deepEqual(await composerBounds(),beforeSend,'uncertain send preserves composer geometry');
  const receiptCheck=page.waitForRequest(request=>new URL(request.url()).pathname==='/ui/messages/reconcile');
  await page.evaluate(()=>{window.dispatchEvent(new Event('online'));document.dispatchEvent(new Event('visibilitychange'));});
  await receiptCheck;
  assert.equal(sendAttempts,1,'returning online and to the foreground checks the receipt without submitting again');

  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const pendingPaints=await page.evaluate(()=>{pendingSendPaints.active=false;return pendingSendPaints.frames});assert(pendingPaints.some(f=>f.state==='sending')&&pendingPaints.some(f=>f.state==='uncertain'),'sample sending and uncertain painted frames');
  for(const frame of pendingPaints){assert(Math.abs(frame.rowHeight-frame.height)<1,'painted pending row has no extra status box');for(const key of ['x','y','width','height','rowHeight','composerTop'])assert(Math.abs(frame[key]-pendingPaints[0][key])<=1,JSON.stringify({key,initial:pendingPaints[0],frame}))}
  const frozenProbe=await page.evaluate(async()=>{
    const form=document.querySelector('#send-message-form'),journal=JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('oie.draft.v1'))));
    return {key:journal.key,text:journal.text};
  });
  const pending=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('oie.draft.v1')).map(k=>JSON.parse(localStorage.getItem(k))).find(v=>v.pending));assert(pending&&pending.text===draft);
  const pendingReady=()=>page.evaluate(()=>{
    const retry=document.querySelector('[data-pending-send][data-pending-state=uncertain] [data-pending-send-retry]');
    return Boolean(retry&&!retry.disabled);
  });
  for(const width of [390,1440])for(const lang of ['en','pt-BR'])for(const mode of ['light','dark'])for(const libraryTheme of ['goshtoso','minimal']){
    await page.setViewportSize({width,height:900});await page.goto(base+'/?chat='+chat+'&lang='+lang+'&theme='+mode,{waitUntil:'domcontentloaded'});
    await until(pendingReady,'matrix pending bubble');
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,libraryTheme);
    const retry=page.locator('[data-pending-send-retry]');await retry.scrollIntoViewIfNeeded();assert(await retry.isVisible());assert((await retry.getAttribute('aria-label')).includes(lang==='en'?'Retry submission':'Verificar e tentar novamente'));
    const box=await retry.boundingBox(),bubble=await page.locator('[data-pending-send] .oie-message-content').boundingBox();assert(box.x>=bubble.x&&box.x+box.width<=bubble.x+bubble.width+1&&box.y>=bubble.y&&box.y+box.height<=bubble.y+bubble.height+1,'retry icon stays inside the bubble');assert.equal((await retry.textContent()).trim(),'','recovery has no visible status label');assert.equal(await page.locator('[data-pending-send]>.oie-message-meta').count(),0,'uncertain send has no status box');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal page overflow');
    await page.evaluate(()=>Promise.all([document.fonts.ready,...document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))]));
    await page.addScriptTag({path:require.resolve('./fixtures/axe-core/axe.min.js')});
    const violations=await page.evaluate(async()=>{const result=await axe.run(document.querySelector('[data-pending-send]'),{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}});return result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({html:n.html,checks:n.any.map(c=>c.data)}))}))});assert.deepEqual(violations,[],JSON.stringify({width,lang,mode,libraryTheme,violations}));
    if(lang==='en'&&libraryTheme==='goshtoso'){await fs.mkdir(artifacts,{recursive:true});await page.screenshot({path:path.join(artifacts,`pending-send-${width}-${mode}.png`)});}
  }
  await page.goto(base+'/?chat='+chat+'&lang=en&theme=dark',{waitUntil:'domcontentloaded'});
  await page.reload({waitUntil:'domcontentloaded'});await until(pendingReady,'pending bubble restored after reload');assert.equal(await page.locator('[data-pending-send-text]').textContent(),draft);
  allowRetry=true;await page.locator('[data-pending-send-retry]').focus();await page.keyboard.press('Enter');await until(async()=>!await page.locator('#message-composer').evaluate(e=>e.readOnly),'receipt reconciliation');assert.equal(state.effects,1);assert.equal(await page.locator('#send-message-form [data-form-feedback]').textContent(),'');assert.equal(await page.locator('.oie-list-footer').count(),0);
  await until(async()=>await page.locator('[data-pending-send]').count()===0,'canonical message replaces local placeholder');
  const outgoing=page.locator('[data-message-id="'+state.messages[0].id+'"]');assert.equal(await outgoing.locator('.oie-message-content').evaluate(e=>getComputedStyle(e).opacity),'0.8');assert.equal(await outgoing.locator('.oie-message-stamp [data-message-status]').count(),1,'queued state stays in the bubble timestamp row');assert.equal((await outgoing.locator('[data-message-status]').textContent()).trim(),'','queued state has no visible progress label');
  assert.equal(await outgoing.locator('[data-cancel-message]').isVisible(),false,'queued cancellation stays in the menu without a layout row');
  assert.deepEqual(await composerBounds(),beforeSend,'accepted send preserves composer geometry');
  await page.unroute('**/ui/messages/reconcile');
  const receipts=await page.evaluate(async frozen=>{
    const form=document.querySelector('#send-message-form'),base=new URLSearchParams(new FormData(form));base.set('operationKey',frozen.key);base.set('originalText',frozen.text);
    const probe=async changes=>{const values=new URLSearchParams(base);for(const [key,value]of Object.entries(changes))values.set(key,value);const response=await fetch('/ui/messages/reconcile',{method:'POST',headers:{Accept:'application/json'},body:values});return {status:response.status,body:await response.json()}};
    return {same:await probe({}),foreign:await probe({conversationId:'019a5df0-0000-7000-8000-000000009999'}),changed:await probe({originalText:'different'}),csrf:await probe({csrf:'forged'}),absent:await probe({operationKey:form.elements.operationKey.value})};
  },frozenProbe);
  assert.equal(receipts.same.status,200);assert(receipts.same.body.accepted);assert.equal(receipts.foreign.status,409);assert.equal(receipts.changed.status,409);assert.equal(receipts.csrf.status,403);assert.equal(receipts.absent.status,404);assert.equal(state.effects,1,'receipt probes never create messages');
  findings.push('Pending bubble, in-bubble recovery icon, reload recovery and one canonical message; no extra status box or composer layout shift');
  const nativeContext=await browser.newContext({javaScriptEnabled:false}),nativePage=await nativeContext.newPage();await nativePage.goto(base+'/?chat='+chat+'&lang=en');assert(await nativePage.locator('[data-cancel-message]').isVisible(),'native queued cancellation remains available without scripting');await nativeContext.close();
  assert.equal(await page.locator('[data-cancel-message]').count(),0,'no live cancel forms before activation');
  assert.equal(await page.locator('[data-send-cancelable]').count(),1,'queued cancellation control');
  await page.route('**/ui/messages/cancel',async route=>{state.messages[0].sendState='submitted';state.messages[0].revisionId=id(999);await route.continue()});
  await outgoing.locator('[data-message-menu-trigger]').click();await outgoing.locator('[id^="cancel-message-"]').click();await page.locator('[data-toast-container]').getByText(/Cancellation was not applied/).waitFor();assert.equal(state.cancelEffects,0);
  await until(async()=>await page.locator('[data-message-id="'+state.messages[0].id+'"][data-send-state=submitted]').count()===1,'actual submitted projection');
  const sendStateRect=()=>outgoing.evaluate(row=>{const r=row.getBoundingClientRect(),b=row.querySelector('.oie-message-content').getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,rowHeight:r.height}});const beforeState=await sendStateRect();
  for(const [sendState,opacity]of [['dispatching','0.8'],['failed','1'],['unknown','1'],['submitted','1']]){
    state.messages[0].sendState=sendState;state.messages[0].revisionId=id(1100+state.seq);emit('message.updated',state.messages[0]);
    await until(async()=>await outgoing.getAttribute('data-send-state')===sendState,'send state '+sendState);
    assert.equal(await outgoing.locator('.oie-message-content').evaluate(e=>getComputedStyle(e).opacity),opacity);const rect=await sendStateRect();for(const key of Object.keys(rect))assert(Math.abs(rect[key]-beforeState[key])<=1,JSON.stringify({sendState,key,beforeState,rect}));
    assert.equal(await outgoing.locator('[data-message-status]').count(),1);
    const status=await outgoing.locator('[data-message-status]').boundingBox(),bubble=await outgoing.locator('.oie-message-content').boundingBox();assert(status.y>=bubble.y&&status.y+status.height<=bubble.y+bubble.height+1,'send state remains inside the bubble');assert.equal((await outgoing.locator('[data-message-status]').textContent()).trim(),'','send status uses only an icon');
  }
  findings.push('Pending bubbles are faded without visible progress labels; submitted bubbles return to normal, failures and uncertain outcomes remain icons inside the bubble');
  findings.push('Stale queued cancel is rejected, announces submitted state, and makes zero cancellation effects');
  state.connection='not_connected';emit('account.connection_changed');await page.locator('[data-account-switcher]:visible').click();await page.locator('[data-open-accounts]:visible').click();await page.locator('[data-manage-account="'+account+'"]').click();const connect=page.locator('[data-connect-account]');await connect.locator('[name=password]').fill('never-journal-this-secret');await connect.locator('button[type=submit]').click();
  await until(async()=>await page.getByText('Authentication failed. Check the password.',{exact:true}).count()>0,'actual authentication error');assert.equal(await connect.locator('[name=password]').inputValue(),'');
  assert(!(await page.content()).includes('never-journal-this-secret'));assert(!(await page.evaluate(()=>JSON.stringify(localStorage))).includes('never-journal-this-secret'));
  findings.push('Authentication error remains visible; passwords are cleared and absent from markup/journals');
  state.showRoom=true;await page.goto(base+'/?chat='+chat+'&account='+account+'&lang=en');
  assert(await page.locator('#message-composer').isDisabled());assert.equal(await page.locator('[data-room-readonly]').count(),0);
  assert.equal(await page.locator('#history-status').count(),0);
  const guarded=await page.evaluate(async()=>{const form=document.querySelector('#send-message-form');const values=new URLSearchParams(new FormData(form));values.set('originalText','forged room send');const response=await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body:values});return {status:response.status,body:await response.json()}});
  assert.equal(guarded.status,409);assert.equal(guarded.body.code,'read_only');assert.equal(state.effects,1);
  findings.push('Recovered room is read-only even for a forged valid-CSRF send; the inbox has no history banner');state.showRoom=false;
  const denied=await browser.newContext({viewport:{width:390,height:844},locale:'pt-BR',timezoneId:'America/Sao_Paulo'});
  await denied.addInitScript(()=>{for(const name of ['getItem','setItem','removeItem'])Object.defineProperty(Storage.prototype,name,{configurable:true,value(){throw new DOMException('Denied','SecurityError')}})});
  const mobile=await denied.newPage();mobile.on('pageerror',e=>errors.push(e.message));await mobile.goto(base+'/?chat='+chat+'&lang=pt-BR&theme=dark');await mobile.locator('#message-composer').fill('Envio com armazenamento indisponível');await mobile.locator('[data-send-message]').click();await until(async()=>!await mobile.locator('#message-composer').evaluate(e=>e.readOnly),'denied-storage send');assert.equal(state.effects,2);assert(await mobile.locator('#send-message-form .oie-storage-warning').isVisible());
  findings.push('Denied storage is an explicit warning; an accepted send still works without a script crash');
  await mobile.setViewportSize({width:1076,height:1109});await mobile.goto(base+'/?section=chats&lang=pt-BR&theme=dark');
  const circles=await mobile.locator('.oie-icon-button:visible').evaluateAll(nodes=>nodes.map(node=>{const b=node.getBoundingClientRect();return {name:node.getAttribute('aria-label'),width:b.width,height:b.height}}));assert(circles.length>0);for(const circle of circles)assert(Math.abs(circle.width-circle.height)<1,JSON.stringify(circle));
  findings.push('Circular controls have square actual bounds at the reported1076x1109 viewport');
  await page.unroute('**/ui/messages/send');await page.goto(base+'/?chat='+chat+'&lang=en&theme=dark');
  await until(async()=>await page.locator('[data-live-status]').isHidden(),'stream ready for lost-acceptance recovery');
  const postsBefore=state.posts||0;let loseAcceptance=true;
  await page.route('**/ui/messages/send',async route=>{if(loseAcceptance){loseAcceptance=false;await route.fetch();await route.abort('connectionreset')}else await route.continue()});
  await page.locator('#message-composer').fill('Recover this acceptance without another send');await page.locator('[data-send-message]').click();
  await until(async()=>state.effects===3&&!await page.locator('#message-composer').evaluate(e=>e.readOnly)&&await page.locator('[data-pending-send]').count()===0,'read-only acceptance receipt recovery');
  assert.equal(state.posts,postsBefore+1,'receipt recovery never dispatches another send');
  assert(!await page.evaluate(()=>Object.keys(localStorage).some(key=>/^oie\.send-(attempt|accepted)\.v1:/.test(key) &&
    localStorage.getItem(key)?.includes('Recover this acceptance without another send'))),
    'local submission metadata does not retain the message body after recovery');
  findings.push('A lost accepted response resolves through read-only receipt lookup before merging the canonical timeline, with exactly one send POST');

  await page.unroute('**/ui/messages/send');
  const offlineChat = base + '/?chat=' + chat + '&lang=en';
  const offlinePending = page.locator('[data-pending-send]');
  const offlineComposer = page.locator('#message-composer');
  const offlineMessage = 'Explicit send from an offline browser';
  await context.setOffline(true);
  await offlineComposer.fill(offlineMessage);
  await page.locator('[data-send-message]').click();
  const offlineIcon = offlinePending.locator('[role=img][aria-label="Waiting for connection"]');
  await offlineIcon.waitFor();
  assert(await offlineIcon.locator('path').evaluate(path=>path.getBBox().width>0),'the warning icon paints without a network request');
  assert(await offlinePending.getByText('This message will send when the connection returns.').isVisible());
  assert.equal(state.posts,postsBefore+1);
  assert(await offlineComposer.evaluate(el=>el.readOnly));
  const queuedKey = await offlinePending.getAttribute('data-operation-key');
  assert.equal(await offlinePending.locator('[data-pending-send-text]').textContent(),offlineMessage);
  await page.close();
  await context.setOffline(false);
  const inboxPage = await context.newPage();
  inboxPage.on('pageerror',e=>errors.push(e.message));
  await inboxPage.goto(base + '/?inbox=1&lang=en');
  const reopened = await context.newPage();
  reopened.on('pageerror',e=>errors.push(e.message));
  await reopened.goto(offlineChat);
  await until(()=>state.posts===postsBefore+2,'offline send resumes on app startup');
  const offlineAccepted = state.operations.get(queuedKey).acceptedMessage;
  assert.equal(offlineAccepted.originalText,offlineMessage);
  await reopened.locator('[data-message-id="'+offlineAccepted.id+'"]').waitFor();
  await until(async()=>!await reopened.locator('#message-composer').evaluate(el=>el.readOnly),'offline acceptance unlocks the composer');
  assert.equal(await reopened.locator('[data-pending-send]').count(),0);
  assert.equal(state.messages.filter(message=>message.originalText===offlineMessage).length,1);
  await inboxPage.close();
  findings.push('Explicit offline Send survives a closed window and resumes once, including from the inbox');

  const reopenedComposer = reopened.locator('#message-composer');
  const reopenedPending = reopened.locator('[data-pending-send]');
  const cancelledText = 'Keep this composition after cancelling';
  await context.setOffline(true);
  await reopenedComposer.fill(cancelledText);
  await reopened.locator('[data-send-message]').click();
  const cancelledKey = await reopenedPending.getAttribute('data-operation-key');
  const inlineCancel = reopenedPending.locator('[data-cancel-offline-send]');
  await inlineCancel.focus();
  await reopened.keyboard.press('Enter');
  await until(async()=>await reopenedPending.count()===0,'inline cancellation removes the pending message');
  assert.equal(await reopenedComposer.inputValue(),cancelledText);
  assert(await reopenedComposer.evaluate(el=>!el.readOnly&&document.activeElement===el));
  assert.notEqual(await reopened.locator('#send-message-form [name=operationKey]').inputValue(),cancelledKey);
  await reopened.locator('[data-send-message]').click();
  const menuCancelKey = await reopenedPending.getAttribute('data-operation-key');
  let releaseLookup;
  const lookupGate = new Promise(resolve=>releaseLookup=resolve);
  const probing = reopened.waitForRequest(request=>new URL(request.url()).pathname==='/ui/messages/reconcile');
  await reopened.route('**/ui/messages/reconcile',async route=>{await lookupGate;await route.continue()});
  await context.setOffline(false);
  await probing;
  await reopenedPending.locator('[data-message-menu-trigger]').click();
  await reopenedPending.getByRole('menuitem',{name:'Cancel send'}).click();
  await until(async()=>await reopenedPending.count()===0,'menu cancellation wins during the reconnect lookup');
  assert.equal(await reopenedComposer.inputValue(),cancelledText);
  const checkedAfterCancel = reopened.waitForResponse(response=>new URL(response.url()).pathname==='/ui/messages/reconcile');
  releaseLookup();
  await checkedAfterCancel;
  assert.equal(state.posts,postsBefore+2);
  assert(!state.operations.has(menuCancelKey));
  await reopened.unroute('**/ui/messages/reconcile');
  await reopened.reload();
  assert.equal(await reopenedComposer.inputValue(),cancelledText);
  findings.push('Inline and menu cancellation return the draft and prevent a delayed reconnect from sending it');

  const narrow = await browser.newContext({viewport:{width:390,height:844},locale:'pt-BR'});
  await narrow.addInitScript(()=>Object.defineProperty(Navigator.prototype,'locks',{configurable:true,get:()=>undefined}));
  const narrowPage = await narrow.newPage();
  narrowPage.on('pageerror',e=>errors.push(e.message));
  await narrowPage.goto(base+'/?chat='+chat+'&lang=pt-BR');
  const narrowComposer = narrowPage.locator('#message-composer');
  const narrowPending = narrowPage.locator('[data-pending-send]');
  const unsubmitted = 'Rascunho sem usar o botão Enviar';
  await narrow.setOffline(true);
  await narrowComposer.fill(unsubmitted);
  await narrow.setOffline(false);
  assert.equal(state.posts,postsBefore+2);
  assert.equal(await narrowComposer.inputValue(),unsubmitted);
  state.engineDown = true;
  const narrowMessage = 'Confirmo depois do almoço.';
  await narrowComposer.fill(narrowMessage);
  const narrowSend = narrowPage.locator('[data-send-message]');
  await narrowSend.focus();
  await narrowSend.press('Enter');
  const waitingIcon = narrowPending.locator('[role=img][aria-label="Aguardando conexão"]');
  await waitingIcon.waitFor();
  await narrowPage.waitForFunction(() => document.activeElement.matches('[data-pending-send]'));
  assert(await narrowPending.locator('[data-cancel-offline-send]').isVisible());
  assert.equal(state.posts,postsBefore+2);
  await fs.mkdir(artifacts,{recursive:true});
  await waitingIcon.hover();
  await narrowPage.screenshot({path:path.join(artifacts,'offline-send-pt-BR.png')});
  const rect = locator => locator.evaluate(el=>{
   const {x,y,width,height}=el.getBoundingClientRect();
   return {x,y,width,height};
  });
  const waitingBox = await rect(narrowPending.locator('.oie-message-content'));
  const composerBox = await rect(narrowPage.locator('.oie-composer'));
  await narrowPage.evaluate(()=>{
   const measure = selector => {
    const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();
    return {x,y,width,height};
   };
   window.offlineSendFrames = [];
   window.captureOfflineSend = true;
   function sample() {
    if (!window.captureOfflineSend) return;
    window.offlineSendFrames.push({
     bubble:measure('[data-pending-send] .oie-message-content'),composer:measure('.oie-composer'),
    });
    requestAnimationFrame(sample);
   }
   requestAnimationFrame(sample);
  });
  let unblock;
  const blocked = new Promise(resolve=>unblock=resolve);
  await narrowPage.route('**/ui/messages/send',async route=>{await blocked;await route.continue()});
  state.engineDown = false;
  await narrowComposer.focus();
  await narrowPage.evaluate(()=>window.dispatchEvent(new Event('online')));
  await narrowPending.locator('[data-pending-state=sending][role=img]').waitFor();
  assert(!await narrowPending.locator('[data-cancel-offline-send]').isVisible());
  assert(!await narrowPending.locator('#cancel-offline-send').isVisible());
  assert.deepEqual(await rect(narrowPending.locator('.oie-message-content')),waitingBox);
  assert.deepEqual(await rect(narrowPage.locator('.oie-composer')),composerBox);
  assert(await narrowComposer.evaluate(el=>document.activeElement===el));
  await narrowPage.waitForFunction(()=>window.offlineSendFrames.length>=4);
  const frames = await narrowPage.evaluate(()=>{
   window.captureOfflineSend = false;
   return window.offlineSendFrames;
  });
  for (const frame of frames) {
   for (const [region, baseline] of [['bubble', waitingBox], ['composer', composerBox]]) {
    for (const property of Object.keys(baseline)) {
     assert(Math.abs(frame[region][property]-baseline[property])<=1,JSON.stringify({region, frame, baseline}));
    }
   }
  }
  unblock();
  await until(()=>state.posts===postsBefore+3,'engine recovery releases a definitely unsent message');
  await until(async()=>await narrowPending.count()===0,'engine recovery shows the accepted message');
  assert.equal(await narrowComposer.inputValue(),'');
  await narrow.close();
  findings.push('A confirmed engine outage queues the message, preserves focus and geometry during the delayed retry, and a draft alone never sends');

  const ambiguous = 'Keep the key after losing the first reconnect attempt';
  await context.setOffline(true);
  await reopened.locator('#message-composer').fill(ambiguous);
  await reopened.locator('[data-send-message]').click();
  await reopened.locator('[data-pending-send][data-pending-state=waiting]').waitFor();
  let attempts = 0;
  await reopened.route('**/ui/messages/send',async route=>{
   attempts++;
   if (attempts===1) await route.abort('connectionreset');
   else await route.continue();
  });
  await context.setOffline(false);
  const uncertain = reopened.locator('[data-pending-send][data-pending-state=uncertain]');
  await uncertain.waitFor();
  const originalKey = await uncertain.getAttribute('data-operation-key');
  const checked = reopened.waitForRequest(request=>new URL(request.url()).pathname==='/ui/messages/reconcile');
  await reopened.evaluate(()=>window.dispatchEvent(new Event('online')));
  await checked;
  assert.equal(attempts,1);
  assert.equal(state.posts,postsBefore+3);
  await uncertain.locator('[data-pending-send-retry]').click();
  await until(()=>state.posts===postsBefore+4,'explicit retry of ambiguous reconnect attempt');
  assert.equal(state.operations.get(originalKey).acceptedMessage.originalText,ambiguous);
  findings.push('A missing response during reconnect preserves the send for read-only checks or explicit retry with the original key');

  await mobile.setViewportSize({width:390,height:844});
  await mobile.goto(base+'/?chat='+chat+'&lang=pt-BR');
  await denied.setOffline(true);
  const blockedText = 'Meu rascunho precisa continuar aqui';
  await mobile.locator('#message-composer').fill(blockedText);
  await mobile.locator('[data-send-message]').click();
  await mobile.getByText('Não foi possível salvar a mensagem para envio. Seu rascunho continua aberto.',{exact:true}).waitFor();
  assert.equal(await mobile.locator('#message-composer').inputValue(),blockedText);
  assert.equal(await mobile.locator('[data-pending-send]').count(),0);
  assert.equal(state.posts,postsBefore+4);
  findings.push('Offline storage failure keeps the composer editable and never claims a queued send');
  await checkOfflineConcurrency();
  assert.deepEqual(errors,[]);await fs.mkdir(artifacts,{recursive:true});await fs.writeFile(path.join(artifacts,'live-adversarial-report.json'),JSON.stringify({backend:'independent HTTP fixture; actual XMPP is a separate observer',findings,pageErrors:errors,effects:state.effects,cancelEffects:state.cancelEffects},null,2));console.log('PASS: live UI CSRF, reload drafts, lost-response reconciliation, stale cancel, password hygiene, and denied storage');
 }finally{await browser.close();child.kill('SIGTERM');api.closeAllConnections();await new Promise(r=>api.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1});
