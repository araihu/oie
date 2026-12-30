window.OieRuntime.register('timeline',(life,route)=>{
 'use strict';
 const root=document.getElementById('message-timeline');if(!root)return;
 const uuid=value=>/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value||''),tuple=(a,b)=>a.ms===b.ms?(a.id>b.id?1:a.id<b.id?-1:0):a.ms>b.ms?1:-1;
 const rows=()=>[...root.querySelectorAll(':scope>[data-message-id][data-message-source]')];
 const identity={engine:document.body.dataset.engineId,account:document.body.dataset.accountId,conversation:document.body.dataset.conversationId};
 const jump=document.querySelector('[data-jump-latest]');
 const unreadBadge=jump?.querySelector('[data-jump-latest-badge]');
 let disposed=false,busy=false,epoch=0,controller,observer,resizer,anchor,follow=false,failed='',retryDirection='',refreshAgain=false,refreshPage,refreshStartedAt=0,liveAttached=false,older=false,newer=false,retryMode='page',retryTarget='',focusEpoch=0,focusPending=false;
 let unseenLiveMessages=false;
 let sourceSelected=!!document.body.dataset.focusMessage;
 // A fresh pane starts at zero. Reading scrollTop here forces layout before
 // timestamps, day dividers and the restored position have been applied.
 let measuredScrollTop=route?.pane?0:root.scrollTop;
 let lastTop=measuredScrollTop;
 let correctedScrollTop;
 let exhaustedArchiveEdge='';
 let latestSnapshot=null;
 let bufferedPage;
 let historyVersion=0;
 let observedRows=new Set();
 let replyRefreshPending=false,replyRefreshRetried=false,replyRefreshTimer=0,nextReplyRefresh=0;
 const hiddenChecks=new Set(),hiddenRevisions=new Map(),expired=new Set();
 function rememberHidden(id,revision){
  hiddenRevisions.set(id,revision);
  if(hiddenRevisions.size>200)hiddenRevisions.delete(hiddenRevisions.keys().next().value);
 }
 const remoteOlder=()=>{
  if(window.OieRoomArchive?.older()!==true)return false;
  const first=root.querySelector(':scope>[data-message-id][data-message-source]')?.dataset.messageId;
  return !!first&&first!==exhaustedArchiveEdge;
 };
 const edge=direction=>root.querySelector(`[data-timeline-edge="${direction}"]`);
 // scrollTop can be fractional while scrollHeight and clientHeight are rounded.
 const atBottom=()=>root.scrollHeight-root.scrollTop-root.clientHeight<=1;
 function parse(scope,limit=200){
  const envelope=scope.querySelector('template[data-timeline-page]');if(!envelope)return null;const data=envelope.dataset;
  for(const key of ['engine','account','conversation','mode','direction','cursor','canonicalCursor','requestOldest','requestNewest','oldest','newest','oldestMs','newestMs','hasOlder','hasNewer','complete','state'])if(!Object.hasOwn(data,key))throw Error('envelope');
  if(data.engine!==identity.engine||data.account!==identity.account||data.conversation!==identity.conversation||data.state!=='ready'||!['true','false'].includes(data.hasOlder)||!['true','false'].includes(data.hasNewer)||!['true','false'].includes(data.complete))throw Error('scope');
  const entries=[],seen=new Set();for(const node of scope.querySelectorAll('[data-message-id][data-message-source]')){const id=node.dataset.messageId,ms=Number(node.dataset.createdMs);if(!uuid(id)||!uuid(node.dataset.messageRevision)||node.dataset.messageAccount!==identity.account||node.dataset.messageConversation!==identity.conversation||!/^[-]?\d+$/.test(node.dataset.createdMs||'')||!Number.isSafeInteger(ms)||seen.has(id)||!node.dataset.messageVersion)throw Error('row');const item={id,ms,node,version:node.dataset.messageVersion};if(entries.length&&tuple(entries.at(-1),item)>=0)throw Error('order');seen.add(id);entries.push(item)}
  if(entries.length>limit||entries.length&&(data.oldest!==entries[0].id||data.newest!==entries.at(-1).id||data.oldestMs!==String(entries[0].ms)||data.newestMs!==String(entries.at(-1).ms))||!entries.length&&(data.oldest||data.newest))throw Error('bounds');
  return {data,entries,scope};
 }
 function current(){return rows().map(node=>({id:node.dataset.messageId,ms:Number(node.dataset.createdMs),version:node.dataset.messageVersion,node}))}
 function rememberLatest({data},id=data.newest){
  if(data.hasNewer==='false'&&uuid(id)&&uuid(data.conversationRevision)){
   latestSnapshot={id,revision:data.conversationRevision,unread:Number(data.unread),scope:data.appendScope};
  }
 }
 function latestReadTarget(){
  if(busy||focusPending||newer||!(latestSnapshot?.unread>0))return null;
  if(root.scrollHeight-root.scrollTop-root.clientHeight>2||rows().at(-1)?.dataset.messageId!==latestSnapshot.id)return null;
  return latestSnapshot;
 }
 function avatarGroups(){
  const entries=rows();for(let i=0;i<entries.length;i++){const node=entries[i],next=entries[i+1];
   const continues=next&&node.dataset.messageGroupable==='true'&&next.dataset.messageGroupable==='true'&&['messageAccount','messageConversation','messageSender','messageSenderName'].every(key=>node.dataset[key]===next.dataset[key])&&node.classList.contains('oie-message-own')===next.classList.contains('oie-message-own');
   node.classList.toggle('oie-message-group-end',!continues);
  }
 }
 function interactionProtected(node){const selection=getSelection(),active=document.activeElement;return active!==node&&!active?.matches('[data-form-feedback]')&&node.contains(active)||!!node.querySelector('[aria-expanded="true"]')||[...node.querySelectorAll('video,audio')].some(media=>!media.paused&&!media.ended)||!!selection&&!selection.isCollapsed&&(node.contains(selection.anchorNode)||node.contains(selection.focusNode))}
 // A loaded video's reconciler preserves matching native players and releases
 // removed source references. That inner refresh is distinct from row eviction.
 function canReconcileVideo(node){const active=document.activeElement,selection=getSelection();return !!window.OieVideos&&!!node.querySelector('video[data-video-player][src]')&&!(active!==node&&node.contains(active)&&!active.matches('[data-form-feedback],video[data-video-player]'))&&!node.querySelector('[aria-expanded="true"]')&&![...node.querySelectorAll('audio')].some(media=>!media.paused&&!media.ended)&&!(selection&&!selection.isCollapsed&&(node.contains(selection.anchorNode)||node.contains(selection.focusNode)))}
 function protectedRow(node){const viewport=root.getBoundingClientRect(),box=node.getBoundingClientRect();return box.bottom>viewport.top&&box.top<viewport.bottom||node.contains(document.activeElement)||interactionProtected(node)}
 function capacity(direction,count=50){const existing=current(),need=Math.max(0,existing.length+count-200),candidates=direction==='older'?existing.slice(-need).reverse():existing.slice(0,need);return !need||candidates.every(item=>!protectedRow(item.node))}
 function setFeedback(direction,state=''){
  const control=edge(direction);
  if(!control)return;
  control.dataset.state=state;
  const status=control.querySelector('[data-timeline-status]'),button=control.querySelector('[data-timeline-load]');
  status.textContent=state==='loading'?control.dataset.loading:state==='failed'?control.dataset.failed:state==='paused'?control.dataset.paused:'';
  status.setAttribute('role',state==='failed'?'alert':'status');
  button.hidden=!(direction==='older'?older||remoteOlder():newer)&&!state;
  button.setAttribute('aria-disabled',String(busy));
  const boundary=direction==='older'?root.querySelector(':scope>[data-message-id][data-message-source]'):rows().at(-1);
  if(boundary){
   const href=new URL(button.href,location.href);
   if(href.origin===location.origin&&href.pathname==='/'){
    href.searchParams.set('timelineCursor',boundary.dataset.messageId);
    href.searchParams.set('timelineDirection',direction);
    button.href=href.pathname+href.search;
   }
  }
  if(state==='failed'||state==='paused')button.textContent=control.dataset.retry;
 }
 function renderControls(){
  setFeedback('older',failed&&retryDirection==='older'?failed:busy&&retryDirection==='older'?'loading':'');
  setFeedback('newer',failed&&retryDirection==='newer'?failed:busy&&retryDirection==='newer'?'loading':'');
  root.dataset.timelineBusy=String(busy);
  root.dataset.timelineOlder=String(older);
  root.dataset.timelineNewer=String(newer);
 }
 function controls(){capture();renderControls();correct()}
 function capture(){
  measuredScrollTop=root.scrollTop;
  follow=liveAttached&&atBottom();
  if(follow){anchor=null;return}
  // Rows are in visual order even when replies or media make their heights differ.
  const viewportTop=root.getBoundingClientRect().top;
  const entries=root.querySelectorAll(':scope>[data-message-id][data-message-source]');
  let start=0,end=entries.length;
  while(start<end){
   const middle=Math.floor((start+end)/2);
   if(entries[middle].getBoundingClientRect().bottom<=viewportTop)start=middle+1;
   else end=middle;
  }
  const item=entries[start];
  anchor=item?{id:item.dataset.messageId,top:item.getBoundingClientRect().top}:null;
 }
 const needsLatestPage=()=>!liveAttached||newer&&!!failed;
 const activeSource=()=>sourceSelected?document.body.dataset.focusMessage:'';
 function setSource(id){
  sourceSelected=!!id;
  document.body.dataset.focusMessage=id;
 }
 function syncJump(){
  const bottom=atBottom();
  if(bottom&&!newer){
   unseenLiveMessages=false;
   if(!liveAttached&&!focusPending&&root.clientHeight>0&&document.body.dataset.contextMissing!=='true'){
    liveAttached=true;
    sourceSelected=false;
    follow=true;
    document.dispatchEvent(new Event('oie:refresh-request'));
   }
  }
  if(!jump)return;
  const unreadAnchor=!!document.body.dataset.firstUnread;
  jump.hidden=needsLatestPage()?bottom&&!newer:bottom||!unseenLiveMessages&&!unreadAnchor;
 }
 function updateJumpUnread({data}){
  if(!unreadBadge)return;
  const count=Number(data.unread);
  if(!Number.isSafeInteger(count)||count<0)return;
  unreadBadge.hidden=count===0;
  unreadBadge.textContent=count>99?'+99':String(count);
  if(count>0)jump.setAttribute('aria-description',jump.dataset.unreadLabel+': '+count);
  else jump.removeAttribute('aria-description');
 }
 function scrollLatest(){if(!newer)delete document.body.dataset.firstUnread;root.scrollTop=root.scrollHeight;capture();syncJump()}
 function correct(){
  if(disposed||!root.isConnected)return;
  const previousTop=root.scrollTop;
  if(follow){
   if(!atBottom())root.scrollTop=root.scrollHeight;
  }else if(anchor){
   const node=root.querySelector(`:scope>[data-message-id="${CSS.escape(anchor.id)}"][data-message-source]`);
   if(node){
    const offset=node.getBoundingClientRect().top-anchor.top;
    if(offset!==0)root.scrollTop=previousTop+offset;
   }
  }
  measuredScrollTop=root.scrollTop;
  if(measuredScrollTop!==previousTop){
   correctedScrollTop=measuredScrollTop;
   lastTop=measuredScrollTop;
  }
  syncJump();
 }
 function correctAfterLayout(){
  // A scroll can reach the viewport before its event. Layout can also clamp
  // the previous position when the available scroll range shrinks.
  const expectedTop=Math.min(measuredScrollTop,Math.max(0,root.scrollHeight-root.clientHeight));
  if(Math.abs(root.scrollTop-expectedTop)>1)capture();
  correct();
 }
 function hooks(page,generation,startedAt,changedRows){
  const detail={page,generation,startedAt,rows:changedRows};
  document.dispatchEvent(new CustomEvent('oie:timeline-content',{detail}));
  document.dispatchEvent(new CustomEvent('oie:stars-refresh',{detail}));
  document.dispatchEvent(changedRows?new CustomEvent('oie:timeline-previews',{detail}):new CustomEvent('oie:previews-refresh',{detail:page}));
  document.dispatchEvent(new CustomEvent('oie:navigation-upgrade',{detail}));
  document.dispatchEvent(new CustomEvent('oie:actions-refreshed',{detail}));
 }
 function movedRelease(previous,item){
  return previous.ms!==item.ms&&item.node.hasAttribute('data-timeline-release')&&previous.node.classList.contains('oie-message-own')&&
   ['queued','dispatching'].includes(previous.node.dataset.sendState)&&previous.node.dataset.messageRevision!==item.node.dataset.messageRevision;
 }
 function reconcileRow(node,item){
  const withdrawal='[data-message-retracted],[data-message-moderated]';
  const newlyWithdrawn=item.node.querySelector(withdrawal)&&!node.querySelector(withdrawal);
  const protectedUpdate=!newlyWithdrawn&&interactionProtected(node);
  if(protectedUpdate&&!canReconcileVideo(node))return;
  if(!newlyWithdrawn&&item.node.dataset.messagePreviewsKnown!=='true'&&node.dataset.messageRevision===item.node.dataset.messageRevision)return;
  const active=node.contains(document.activeElement)?document.activeElement:null,activeID=active?.id;
  if(newlyWithdrawn)window.OieVideos?.release(node);
  const swapped=!newlyWithdrawn&&window.OieVideos?.swap(node,item.node.innerHTML);
  if(!swapped){
   if(protectedUpdate)return;
   for(const child of node.children)window.Alpine?.destroyTree(child);
   node.innerHTML=item.node.innerHTML;
   for(const child of node.children)window.Alpine?.initTree(child);
  }
  for(const attribute of item.node.attributes)node.setAttribute(attribute.name,attribute.value);
  if(active&&!active.isConnected)(activeID&&node.querySelector('#'+CSS.escape(activeID))||node).focus({preventScroll:true});
 }
 function merge(page,{direction='update',authoritative=false,starGeneration=Number(document.body.dataset.starGeneration||0),aliases=[],reset=false,retired=new Set(),deferCorrection=false}={}){
  const old=current(),logical=normalizedRows(old,aliases);for(const plan of aliases){const original=old.find(item=>item.id===plan.previous);if(original&&interactionProtected(original.node)){failed='paused';retryDirection=direction==='older'?'older':'newer';controls();return false}}
  const entries=page.entries.filter(item=>!expired.has(item.id)&&hiddenRevisions.get(item.id)!==item.node.dataset.messageRevision);
  const relocated=new Set();
  for(const item of entries){
   const previous=logical.find(value=>value.id===item.id);
   if(!previous||previous.ms===item.ms)continue;
   if(!movedRelease(previous,item))throw Error('timestamp_drift');
   if(interactionProtected(previous.node)){failed='paused';retryDirection=direction==='older'?'older':'newer';controls();return false}
   relocated.add(item.id);
  }
  const items=new Map((reset?[]:logical).map(item=>[item.id,item]));
  if(authoritative){
   const returned=new Set(page.entries.map(item=>item.id)),low=page.entries[0];
   for(const item of logical)if((page.data.complete==='true'||low&&tuple(item,low)>=0)&&!returned.has(item.id)&&!interactionProtected(item.node))items.delete(item.id);
  }
  for(const item of entries)items.set(item.id,item);
  for(const id of retired)items.delete(id);
  let ordered=[...items.values()].sort(tuple),trimmed=[];
  while(ordered.length>200){const index=direction==='older'?ordered.length-1:0,item=ordered[index];if(item.node.isConnected&&protectedRow(item.node)){failed='paused';retryDirection=direction==='older'?'older':'newer';controls();return false}trimmed.push(item);ordered.splice(index,1)}
  // Use the position at commit time, since the reader can scroll during a fetch.
  capture();const keep=new Set(ordered.map(item=>item.id)),existing=new Map(old.map(item=>[item.id,item.node]));
  const replacement=anchor&&aliases.find(plan=>plan.previous===anchor.id&&keep.has(plan.record.id));
  if(anchor&&(!keep.has(anchor.id)&&!replacement||relocated.has(anchor.id))){
   const survivor=old.slice(old.findIndex(item=>item.id===anchor.id)+1).find(item=>keep.has(item.id)&&!relocated.has(item.id));
   anchor=survivor?{id:survivor.id,top:survivor.node.getBoundingClientRect().top}:null;
  }
  const changedRows=[];
  const apply=()=>{
   for(const item of old)if(!keep.has(item.id)||relocated.has(item.id)){window.OieVideos?.release(item.node);window.Alpine?.destroyTree(item.node);item.node.remove()}
   // Build each contiguous run of new rows off the DOM, then insert it once.
   let next=edge('newer'),pending=[];
   function insertPending(){
    if(!pending.length)return;
    const fragment=document.createDocumentFragment();
    pending.reverse();
    for(const node of pending)fragment.appendChild(node);
    root.insertBefore(fragment,next);
    for(const node of pending){window.Alpine?.initTree(node);changedRows.push(node)}
    pending=[];
   }
   for(let index=ordered.length-1;index>=0;index--){
    const item=ordered[index],node=existing.get(item.id);
    if(node?.isConnected){
     insertPending();
     if(node.dataset.messageVersion!==item.version){
      reconcileRow(node,item);
      changedRows.push(node);
     }
     next=node;
    }else pending.push(item.node.cloneNode(true));
   }
   insertPending();
  };
  if(window.Alpine?.mutateDom)window.Alpine.mutateDom(apply);else apply();avatarGroups();
  if(trimmed.length){if(direction==='older'){newer=true;liveAttached=false}else older=true}
  for(const plan of aliases){if(anchor?.id===plan.previous)anchor.id=plan.record.id;if(document.body.dataset.focusMessage===plan.previous)document.body.dataset.focusMessage=plan.record.id;document.dispatchEvent(new CustomEvent('oie:timeline-alias',{detail:{requested:plan.previous,canonical:plan.record.id}}))}
  hooks(page.scope,starGeneration,page.startedAt,deferCorrection?changedRows:undefined);
  if(!deferCorrection){correct();life.raf(correctAfterLayout);observe()}
  return true;
 }
 function observe(){
  observer?.disconnect();
  if(resizer){
   // The composer and keyboard can resize the timeline while all rows keep their size.
   resizer.observe(root);
   const mounted=new Set(rows());
   for(const row of observedRows)if(!mounted.has(row))resizer.unobserve(row);
   for(const row of mounted)if(!observedRows.has(row))resizer.observe(row);
   observedRows=mounted;
  }
  if(failed||busy||disposed||focusPending)return;
  if(observer){if(older)observer.observe(edge('older'));if(newer)observer.observe(edge('newer'))}
 }
 function aliasPlans(pageDocument,requested){
  const plans=[],seen=new Set();for(const template of pageDocument.querySelectorAll('template[data-timeline-alias],template[data-timeline-release-boundary]')){const previous=template.dataset.timelineAlias||template.dataset.timelineReleaseBoundary,id=template.dataset.canonical,node=template.content.firstElementChild,ms=Number(node?.dataset.createdMs),release=template.hasAttribute('data-timeline-release-boundary');if(!requested.includes(previous)||seen.has(previous)||!uuid(id)||release!==(id===previous)||!node||release&&!node.hasAttribute('data-timeline-release')||node.dataset.messageId!==id||node.dataset.messageAccount!==identity.account||node.dataset.messageConversation!==identity.conversation||!uuid(node.dataset.messageRevision)||!/^[-]?\d+$/.test(node.dataset.createdMs||'')||!Number.isSafeInteger(ms)||!node.dataset.messageVersion)throw Error('alias');seen.add(previous);plans.push({previous,release,record:{id,ms,node,version:node.dataset.messageVersion}})}return plans;
 }
 function normalizedRows(before,plans){const items=new Map(before.map(item=>[item.id,item]));for(const plan of plans){if(!items.has(plan.previous))continue;items.delete(plan.previous);const existing=items.get(plan.record.id);if(existing&&existing.ms!==plan.record.ms)throw Error('alias_timestamp');if(!existing)items.set(plan.record.id,plan.record)}return [...items.values()].sort(tuple)}
 function endpoint(mode,direction='',cursor='',bounds){const url=new URL('/ui/timeline',location.origin);for(const [key,value]of Object.entries({engineId:identity.engine,accountId:identity.account,conversationId:identity.conversation,mode,direction,cursor,lang:document.documentElement.lang,theme:document.documentElement.dataset.mode||'system',...(bounds||{})}))if(value)url.searchParams.set(key,value);return url}
 function discardBuffer(){
  bufferedPage?.controller.abort();
  bufferedPage=undefined;
 }
 function invalidateHistory(){
  historyVersion++;
  discardBuffer();
 }
 function needsArchive(direction,bound){
  const covered=Number(root.dataset.archiveCovered||0);
  return direction==='older'&&remoteOlder()&&(!older||covered>0&&bound.ms<=covered);
 }
 async function readPage(url,signal,prefetch=false){
  const startedAt=performance.now();
  const options={credentials:'same-origin',cache:'no-store',redirect:'error',signal};
  if(prefetch)options.headers={'X-Oie-Timeline-Prefetch':'1'};
  const response=await life.fetch(url,options);
  if(!response.ok||!response.headers.get('Content-Type')?.startsWith('text/html'))throw Error('response');
  const html=await response.text();
  if(html.length>12*1024*1024)throw Error('large');
  signal.throwIfAborted();
  const scope=new DOMParser().parseFromString(html,'text/html');
  const page=parse(scope,url.searchParams.get('mode')==='window'?200:50);
  if(!page)throw Error('request');
  page.startedAt=startedAt;
  return page;
 }
 const eventCursor=()=>window.OieEvents?.latest(document.body.dataset.eventCursor);
 function currentBuffer(buffer,url){
  return window.OieEvents?.connected&&buffer.url===url.href&&buffer.version===historyVersion&&buffer.eventCursor===eventCursor()&&performance.now()-buffer.startedAt<30000;
 }
 function prefetchNext(direction){
  // While disconnected, the cursor cannot tell us that a buffered response is stale.
  if(!window.OieEvents?.connected||!(direction==='older'?older:newer))return;
  const row=direction==='older'?root.querySelector(':scope>[data-message-source]'):rows().at(-1);
  if(!row||needsArchive(direction,{ms:Number(row.dataset.createdMs)}))return;
  const url=endpoint('page',direction,row.dataset.messageId);
  if(bufferedPage&&currentBuffer(bufferedPage,url))return;
  discardBuffer();
  const controller=new AbortController(),timeout=life.timeout(()=>controller.abort(),12000);
  const buffer={
   controller,url:url.href,version:historyVersion,eventCursor:eventCursor(),startedAt:performance.now(),
   starGeneration:Number(document.body.dataset.starGeneration||0)
  };
  buffer.read=readPage(url,controller.signal,true).catch(()=>null).finally(()=>clearTimeout(timeout));
  bufferedPage=buffer;
 }
 function beforePaint(signal){
  if(document.hidden||signal.aborted)return;
  return new Promise(resolve=>{
   function ready(){
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange',ready);
    signal.removeEventListener('abort',ready);
    resolve();
   }
   const frame=requestAnimationFrame(ready);
   document.addEventListener('visibilitychange',ready);
   signal.addEventListener('abort',ready,{once:true});
  });
 }
 async function request(mode,direction,manual=false,target='',options={}){let nextRequest,pageMerged=false;
  if(disposed||busy||!manual&&failed)return;if(mode==='page'&&!(direction==='older'?older||remoteOlder():newer))return;
  retryMode=mode;
  if(mode==='page'&&!capacity(direction)){
   if(!options.early){failed='paused';retryDirection=direction;controls();observe()}
   return;
  }
  const before=current(),replyCheck=options.pendingReplies===true;
  const range=replyCheck?before.filter(item=>item.node.querySelector('[data-reply-unavailable]')):before;
  if(!range.length&&mode!=='context')return false;
  const bound=direction==='older'?before[0]:before.at(-1),bounds={oldest:range[0]?.id||'',newest:range.at(-1)?.id||''},url=mode==='window'?endpoint(mode,'','',bounds):mode==='context'?endpoint(mode,'',target):endpoint(mode,direction,bound.id),generation=++epoch;
  let starGeneration=Number(document.body.dataset.starGeneration||0);
  busy=true;retryDirection=replyCheck?'':direction;retryMode=mode;retryTarget=target;failed='';
  // Loading feedback sits in a reserved edge slot and leaves the rows in place.
  if(mode==='page')renderControls();else controls();
  observe();controller=new AbortController();
  const loadArchive=mode==='page'&&needsArchive(direction,bound);
  const prefetched=mode==='page'&&!loadArchive&&bufferedPage&&currentBuffer(bufferedPage,url)?bufferedPage:null;
  if(!prefetched)discardBuffer();
  const timer=life.timeout(()=>controller.abort(),loadArchive?65000:12000);
  try{
   if(loadArchive){
    const result=await window.OieRoomArchive.request(life,{action:'older',messageId:bound.id},controller.signal);
    if(disposed||generation!==epoch)return;
    if(!older&&result?.outcome==='unavailable')throw Error('archive');
    if(result?.outcome==='complete')exhaustedArchiveEdge=bound.id;
   }
   let page;
   if(prefetched){
    const abort=()=>prefetched.controller.abort();
    controller.signal.addEventListener('abort',abort,{once:true});
    page=await prefetched.read;
    controller.signal.removeEventListener('abort',abort);
    if(bufferedPage===prefetched)bufferedPage=undefined;
    // The buffer can become stale while the response or animation frame is pending.
    if(page&&generation===epoch&&!disposed&&!controller.signal.aborted)await beforePaint(controller.signal);
    if(!page||!currentBuffer(prefetched,url))page=null;
    else starGeneration=prefetched.starGeneration;
   }
   if(disposed||generation!==epoch||life.signal.aborted)return;
   if(!page){
    page=await readPage(url,controller.signal);
    if(mode==='page')await beforePaint(controller.signal);
   }
   if(disposed||generation!==epoch||life.signal.aborted)return;
   controller.signal.throwIfAborted();
   const pageDocument=page.scope;
   if(page.data.mode!==mode||(mode==='page'||mode==='context')&&page.data.cursor!==(mode==='context'?target:bound.id)||mode==='page'&&page.data.direction!==direction||mode==='window'&&(page.data.requestOldest!==bounds.oldest||page.data.requestNewest!==bounds.newest))throw Error('request');
   if(replyCheck){
    const pending=new Set(range.map(item=>item.id));
    const resolved=page.entries.filter(item=>pending.has(item.id)&&item.node.querySelector('[data-reply-target]'));
    if(resolved.length)merge({...page,entries:resolved},{starGeneration});
    return;
   }
   const proofs=aliasPlans(pageDocument,mode==='page'?[bound.id]:mode==='context'?[target]:[bounds.oldest,bounds.newest]);
   const aliases=proofs.filter(plan=>!plan.release),normalized=normalizedRows(current(),aliases),lower=normalized[0],upper=normalized.at(-1),canonicalBound=mode==='page'?normalized.find(item=>item.id===(page.data.canonicalCursor||bound.id)):null;
   if((mode==='page'||mode==='context')&&(!uuid(page.data.canonicalCursor)||page.data.canonicalCursor!==(mode==='context'?target:bound.id)&&!aliases.some(plan=>plan.previous===(mode==='context'?target:bound.id)&&plan.record.id===page.data.canonicalCursor)))throw Error('cursor_proof');
   const relocated=proofs.filter(plan=>plan.release).map(plan=>plan.record).filter(item=>{
    const previous=normalized.find(value=>value.id===item.id);
    return previous&&movedRelease(previous,item);
   });
   if(relocated.length){
    const focused=relocated.find(item=>activeSource()===item.id||before.find(previous=>previous.id===item.id)?.node.contains(document.activeElement));
    if(focused||before.length===relocated.length){nextRequest={mode:'context',direction,target:(focused||relocated[0]).id};return}
    if(before.some(item=>relocated.some(next=>next.id===item.id)&&interactionProtected(item.node))){failed='paused';return}
    const retired=new Set(relocated.filter(item=>tuple(item,lower)<0||tuple(item,upper)>0).map(item=>item.id));
    if(merge({...page,entries:relocated.filter(item=>!retired.has(item.id))},{retired,starGeneration})){
     older||=relocated.some(item=>tuple(item,lower)<0);
     newer||=relocated.some(item=>tuple(item,upper)>0);
     nextRequest={mode,direction};
    }
    return;
   }
   if(mode==='page'&&page.entries.some(item=>direction==='older'?tuple(item,canonicalBound||bound)>=0:tuple(item,canonicalBound||bound)<=0))throw Error('boundary');
   if(mode==='window'&&page.entries.some(item=>tuple(item,lower)<0||tuple(item,upper)>0))throw Error('window');
   for(const item of page.entries){const existing=normalized.find(value=>value.id===item.id);if(existing&&existing.ms!==item.ms&&!movedRelease(existing,item))throw Error('timestamp_drift')}
   if(mode==='context'){
    if(!page.entries.some(item=>item.id===page.data.canonicalCursor))throw Error('context_target');
    const selection=getSelection(),locked=rows().some(row=>!!row.querySelector('[aria-expanded="true"]')||[...row.querySelectorAll('video,audio')].some(media=>!media.paused&&!media.ended)||selection&&!selection.isCollapsed&&(row.contains(selection.anchorNode)||row.contains(selection.focusNode)));if(locked){failed='paused';return}
    if(merge(page,{direction:'context',reset:true,starGeneration})){older=page.data.hasOlder==='true';newer=page.data.hasNewer==='true';rememberLatest(page);liveAttached=false;setSource(page.data.canonicalCursor);document.dispatchEvent(new CustomEvent('oie:timeline-focus',{detail:{id:page.data.canonicalCursor,focus:options.focus!==false}}));capture();return true}return false;
   }
   const far=aliases.filter(plan=>!before.some(item=>item.id===plan.record.id)&&(tuple(plan.record,before[0])<0||tuple(plan.record,before.at(-1))>0));
   if(far.length){
    const focused=far.find(plan=>activeSource()===plan.previous||before.find(item=>item.id===plan.previous)?.node.contains(document.activeElement));
    if(focused||before.length===far.length){nextRequest={mode:'context',direction, target:(focused||far[0]).previous};return}
    if(far.some(plan=>{const item=before.find(value=>value.id===plan.previous);return item&&interactionProtected(item.node)})){failed='paused';return}
    capture();const retired=new Set(far.map(plan=>plan.previous));if(anchor&&retired.has(anchor.id)){const survivor=before.find(item=>!retired.has(item.id));anchor=survivor?{id:survivor.id,top:survivor.node.getBoundingClientRect().top}:null}
    const apply=()=>{for(const item of before)if(retired.has(item.id)){window.OieVideos?.release(item.node);window.Alpine?.destroyTree(item.node);item.node.remove()}};if(window.Alpine?.mutateDom)window.Alpine.mutateDom(apply);else apply();avatarGroups();
    const removedOldest=retired.has(before[0].id);if(removedOldest)older=true;else{newer=true;liveAttached=false}correct();nextRequest={mode:'page',direction:removedOldest?'older':'newer'};return;
   }
   const retired=new Set();
   if(mode==='window'){
    for(const [key,id] of [['hiddenOldest',bounds.oldest],['hiddenNewest',bounds.newest]])if(page.data[key]==='true'){
     if(page.entries.some(item=>item.id===id))throw Error('hidden_boundary');
     retired.add(id);
    }
    if(retired.has(document.body.dataset.focusMessage))setSource('');
   }
   const active=document.activeElement,focusInTimeline=before.some(item=>item.node.contains(active));
   if(merge(page,{direction:mode==='page'?direction:'update',authoritative:mode==='window',starGeneration,aliases,retired,deferCorrection:mode==='page'})){
    pageMerged=mode==='page';
    if(pageMerged){if(direction==='older')older=page.data.hasOlder==='true';else{newer=page.data.hasNewer==='true';rememberLatest(page,page.data.newest||page.data.canonicalCursor)}}
    for(const item of before)if(retired.has(item.id))rememberHidden(item.id,item.node.dataset.messageRevision);
    const focused=document.body.dataset.focusMessage;
    if(mode==='window'&&page.data.complete==='true'&&before.some(item=>item.id===focused)&&!current().some(item=>item.id===focused))setSource('');
    if(focusInTimeline&&!active.isConnected&&!root.contains(document.activeElement))root.focus({preventScroll:true});
    if(retired.size){
     if(!current().length){liveAttached=true;document.dispatchEvent(new Event('oie:refresh-request'))}
     else if(!page.entries.length&&page.data.complete!=='true')nextRequest={mode:'window',direction:'older'};
    }
   }
  }catch(error){
   if(!disposed&&!life.signal.aborted&&generation===epoch){
    if(replyCheck){
     if(!replyRefreshRetried){replyRefreshRetried=true;replyRefreshPending=true}
    }else{failed='failed';retryDirection=direction||'older'}
   }
  }
  finally{
   clearTimeout(timer);
   if(!disposed){
    busy=false;
    if(pageMerged){
     // The merge captured the reader immediately before changing the rows.
     renderControls();correct();life.raf(correctAfterLayout);
     prefetchNext(direction);
    }else controls();
    observe();
    if(nextRequest&&!focusPending)life.timeout(()=>request(nextRequest.mode,nextRequest.direction,true,nextRequest.target||''),0);
    else retryRefresh();
   }
  }
 }
 function retryRefresh(){
  if(refreshAgain&&!focusPending){refreshAgain=false;life.timeout(()=>refresh(refreshPage,refreshStartedAt),100)}
  if(replyRefreshPending)scheduleReplyRefresh(false);
 }
 // An already mounted immediate send can be scheduled or cancelled by a second
 // client. Check the current read model before removing it for an SSE update.
 async function hideScheduled(id){
  const row=rows().find(node=>node.dataset.messageId===id);
  if(disposed||!uuid(id)||!row||hiddenChecks.has(id))return;
  const revision=row.dataset.messageRevision;
  hiddenChecks.add(id);
  try{
   const response=await life.fetch(endpoint('context','',id),{cache:'no-store',redirect:'error'});
   if(disposed||response.status!==404||!row.isConnected||row.dataset.messageRevision!==revision)return;
   invalidateHistory();
   rememberHidden(id,revision);
   if(busy){epoch++;controller?.abort()}
   const focused=row.contains(document.activeElement);
   if(document.body.dataset.focusMessage===id)setSource('');
   merge({entries:[],scope:document},{retired:new Set([id])});
   if(!current().length)liveAttached=true;
   if(focused)root.focus({preventScroll:true});
   document.dispatchEvent(new Event('oie:refresh-request'));
  }catch{}finally{hiddenChecks.delete(id)}
 }
 function expire(ids){
  if(disposed||!Array.isArray(ids)||!ids.length)return;
  const retired=new Set(ids.filter(uuid));
  if(!retired.size)return;
  invalidateHistory();
  for(const id of retired)expired.add(id);
  while(expired.size>1000)expired.delete(expired.values().next().value);
  if(busy){epoch++;controller?.abort()}
  refreshAgain=false;
  if(retired.has(document.body.dataset.focusMessage))setSource('');
  const before=current();
  if(!before.some(item=>retired.has(item.id)))return;
  const focused=before.some(item=>retired.has(item.id)&&item.node.contains(document.activeElement));
  merge({entries:[],scope:document},{retired});
  if(!current().length)liveAttached=true;
  if(focused)root.focus({preventScroll:true});
  controls();
 }
 function appendEdge(){
  if(disposed||busy||failed||focusPending||!root.clientHeight||!liveAttached||newer||!atBottom()||!latestSnapshot?.scope)return null;
  const tail=edge('newer')?.previousElementSibling;
  return tail?.dataset.messageId===latestSnapshot.id?latestSnapshot:null;
 }
 // A new original can resolve an older mounted card. Keep ordinary live appends
 // small and coalesce window reads if an original stays missing in a busy chat.
 function scheduleReplyRefresh(newActivity=true){
  if(newActivity)replyRefreshRetried=false;
  if(replyRefreshTimer)return;
  replyRefreshPending=!disposed&&!failed&&!!root.querySelector('[data-reply-unavailable]');
  if(!replyRefreshPending||busy||focusPending)return;
  replyRefreshTimer=life.timeout(()=>{
   replyRefreshTimer=0;
   if(busy||focusPending)return; // retryRefresh resumes the check when the current read settles.
   replyRefreshPending=false;
   if(disposed||failed)return;
   nextReplyRefresh=performance.now()+5000;
   void request('window','older',false,'',{pendingReplies:true});
  },Math.max(0,nextReplyRefresh-performance.now()));
 }
 function appendMessage(region,after,id,startedAt,starGeneration){
  const last=appendEdge();
  if(!last||last.id!==after||region.dataset.after!==after||expired.has(id)||hiddenRevisions.has(id)||
     root.querySelector('[data-message-id="'+CSS.escape(id)+'"]'))return false;
  let page;
  try{page=parse(region,1)}catch{return false}
  if(page?.entries.length!==1||page.entries[0].id!==id||page.data.appendScope!==last.scope||
     tuple(page.entries[0],current().at(-1))<=0||page.data.hasNewer!=='false')return false;
  page.startedAt=startedAt;
  if(!merge(page,{direction:'newer',starGeneration}))return false;
  rememberLatest(page);
  scheduleReplyRefresh();
  updateJumpUnread(page);
  controls();
  return true;
 }
 function refresh(page,startedAt=performance.now()){
  if(disposed)return;let snapshot;try{snapshot=parse(page.querySelector('#live-timeline')||page)}catch{return}if(!snapshot)return;
  updateJumpUnread(snapshot);
  snapshot.startedAt=startedAt;refreshPage=page;refreshStartedAt=startedAt;if(busy){refreshAgain=true;return}
  rememberLatest(snapshot);
  const before=current();if(!before.length){if(snapshot.entries.length){older=snapshot.data.hasOlder==='true';newer=snapshot.data.hasNewer==='true';merge(snapshot,{direction:'newer'});controls()}return}
  // A snapshot may update overlapping rows, but never bridge a historical gap.
  const mounted=new Map(before.map(item=>[item.id,item])),overlap=snapshot.entries.filter(item=>mounted.has(item.id));
  // A moved release beyond this window must enter by ordinary pagination so
  // it cannot skip intervening messages or bridge an anchored history window.
  const retired=new Set(overlap.filter(item=>movedRelease(mounted.get(item.id),item)&&(tuple(item,before[0])<0||tuple(item,before.at(-1))>0)).map(item=>item.id));
  const focused=before.find(item=>retired.has(item.id)&&(activeSource()===item.id||item.node.contains(document.activeElement)));
  if(focused||!liveAttached&&retired.size===before.length){request('context','',true,(focused||before[0]).id);return}
  if(overlap.length)merge({...snapshot,entries:overlap.filter(item=>!retired.has(item.id))},{direction:'update',retired});
  if(liveAttached&&!current().length&&snapshot.entries.length){older=snapshot.data.hasOlder==='true';newer=snapshot.data.hasNewer==='true';merge(snapshot,{direction:'newer'});controls();return}
  const snapshotIDs=new Set(snapshot.entries.map(item=>item.id));
  const completeCoverage=before.every(item=>snapshotIDs.has(item.id));
  if(liveAttached){
   const newest=snapshot.entries.at(-1);
   if(newest&&tuple(newest,before.at(-1))>0){
    unseenLiveMessages=true;
    newer=true;
    if(failed)controls();else{
     void request('page','newer');
     // The latest snapshot excludes older mounted rows when the tail grows.
     if(!completeCoverage&&before.some(item=>!snapshotIDs.has(item.id)&&item.node.querySelector('[data-reply-unavailable]')))scheduleReplyRefresh();
    }
    return;
   }
  }
  if(!completeCoverage&&!failed)request('window','older');controls();
 }
 let initial;try{initial=parse(root,50)}catch{return}if(!initial)return;older=initial.data.hasOlder==='true';newer=initial.data.hasNewer==='true';liveAttached=!newer&&!document.body.dataset.focusMessage;
 rememberLatest(initial);updateJumpUnread(initial);
 // Search uses the same bounded context parser/merge path as reply navigation.
 // A newer target invalidates an unfinished request before it can mount rows.
 function cancelFocus(){focusEpoch++;if(focusPending){epoch++;controller?.abort()}focusPending=false}
 async function focus(id,options={}){
  invalidateHistory();
  const generation=++focusEpoch;focusPending=true;
  if(disposed||!uuid(id)||document.body.dataset.engineId!==identity.engine||document.body.dataset.accountId!==identity.account||document.body.dataset.conversationId!==identity.conversation){focusPending=false;return false}
  if(busy){epoch++;controller?.abort()}
  while(busy&&!disposed&&generation===focusEpoch)await new Promise(resolve=>setTimeout(resolve,16));
  if(disposed||generation!==focusEpoch)return false;
  const row=rows().find(item=>item.dataset.messageId===id);
  let found=false;
  if(row){setSource(id);liveAttached=false;document.dispatchEvent(new CustomEvent('oie:timeline-focus',{detail:{id,focus:options.focus!==false}}));controls();found=true}
  else found=await request('context','',true,id,options)===true;
  if(generation!==focusEpoch||disposed)return false;
  focusPending=false;controls();observe();retryRefresh();return found;
 }
 const api={refresh,appendEdge,appendMessage,focus,cancelFocus,atBottom,scrollLatest,syncJump,hideScheduled,expire,latestReadTarget,needsLatestPage,get hasNewer(){return newer},get liveAttached(){return liveAttached},get size(){return rows().length}};window.OieTimeline=api;
 if(typeof IntersectionObserver==='function')observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const direction=entry.target.dataset.timelineEdge;if(direction==='older'&&older||direction==='newer'&&newer){request('page',direction);break}}},{root,rootMargin:'70px 0px'});
 if(typeof ResizeObserver==='function')resizer=new ResizeObserver(correctAfterLayout);
 life.on(document,'click',event=>{const button=event.target.closest('[data-timeline-load]');if(button&&root.contains(button)&&!event.defaultPrevented&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();event.stopPropagation();request(failed?retryMode:'page',button.dataset.timelineLoad,true,failed?retryTarget:'')}},true);
 function loadArchiveAtTop(){
  if(root.scrollTop<=70&&!older&&remoteOlder()&&current().length)request('page','older');
 }
 function loadApproachingPage(top,movedUp){
  if(busy||failed||focusPending||!(movedUp?older:newer))return;
  const height=root.clientHeight;
  const range=root.scrollHeight-height;
  // Read one viewport ahead, with disjoint trigger zones in a short timeline.
  const lead=Math.min(height,range/3);
  const distance=movedUp?top:range-top;
  const direction=movedUp?'older':'newer';
  if(distance<=lead)request('page',direction,false,'',{early:true});
  // Start the first read on scroll intent, without fetching history for
  // every chat visited. Reuse the same scoped buffer as subsequent pages.
  else if(movedUp&&liveAttached&&!newer&&distance<=2*height&&!bufferedPage&&
    root.querySelectorAll(':scope>[data-message-source]').length<50)prefetchNext(direction);
 }
 life.on(root,'scroll',()=>{
  const top=root.scrollTop,delta=top-lastTop;
  const corrected=top===correctedScrollTop;
  lastTop=top;
  correctedScrollTop=undefined;
  if(!corrected){
   capture();
   if(delta!==0)loadApproachingPage(top,delta<0);
   if(delta<0)loadArchiveAtTop();
  }
  if(!newer&&atBottom())delete document.body.dataset.firstUnread;
  syncJump();
 });
 life.on(root,'wheel',event=>{if(event.deltaY<0)loadArchiveAtTop()},{passive:true});
 life.on(root,'touchend',loadArchiveAtTop,{passive:true});
 life.on(root,'keydown',event=>{if(event.target===root&&['ArrowUp','PageUp','Home'].includes(event.key))loadArchiveAtTop()});
 life.on(document,'oie:timeline-replacing',()=>{
  invalidateHistory();cancelFocus();epoch++;controller?.abort();observer?.disconnect();resizer?.disconnect();
  observedRows.clear();
 });
 life.on(document,'oie:timeline-latest',event=>{
  const page=parse(root,50);if(!page)return;
  anchor=null;failed='';refreshAgain=false;refreshPage=null;
  older=page.data.hasOlder==='true';newer=page.data.hasNewer==='true';liveAttached=true;
  sourceSelected=false;
  latestSnapshot=null;rememberLatest(page);updateJumpUnread(page);
  hooks(event.detail.page||document,event.detail.generation,event.detail.startedAt??performance.now());
  scrollLatest();controls();observe();
  // Arrivals can outpace the latest fragment while it is in flight.
  document.dispatchEvent(new Event('oie:refresh-request'));
 });
 for(const name of ['open','error','engine-changed'])life.on(window.OieEvents?.target,name,invalidateHistory);
 life.on(document,'oie:timeline-snapshot',event=>refresh(event.detail.page,event.detail.startedAt));
 life.on(document,'oie:actions-refreshed',()=>{if(!busy&&!failed)observe()});
 life.on(document,'keydown',event=>{if(event.key==='Escape'&&failed==='paused')life.timeout(()=>{failed='';controls();observe()},200)});
 life.cleanup(()=>{discardBuffer();disposed=true;focusEpoch++;epoch++;controller?.abort();observer?.disconnect();resizer?.disconnect();if(window.OieTimeline===api)delete window.OieTimeline});
 avatarGroups();renderControls();life.raf(()=>{capture();observe()});
});
