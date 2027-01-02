(() => {
 'use strict';
 const runtime=window.OieRuntime;
 const inbox=window.OieInbox;
 let booted=false,epoch=0,currentURL=location.href,infoScrollChat,infoRequestGeneration=0,inboxScroll=0;
 let restoreFilterFocus=false,focusFirstRow=false,filterScroll=0;
 let pendingConversation, pendingShared, pendingParticipants, settling, historyRequest;
 const infoScroll=new Map();
 const sharedPageCounts=new Map();
 let sharedCountEngine;
 let earlyRestoredTimeline,dependenciesReady=false;
 const startupSwaps=new Set();
 const positions=new Map(),app=()=>document.getElementById('oie-app');
 const scrollIDs=['conversation-list','message-timeline','shared-content-scroll','favorites-scroll','details-body','accounts-body','account-detail-scroll','workspace'];
 const routeFields=['openDrawer','engineId','eventCursor','conversationId','accountId','firstUnread','focusMessage','contextNewer','contextMissing','mock'];
 const inboxID='conversation-list-default';
 const routeID='oie-route';
 const replacesWorkspace=kind=>kind==='oie-app'||kind===routeID;
 const kinds=['oie-app',routeID,'chat-info-content','conversation-pane','shared-content-scroll','shared-search-results','favorites-results','account-workspace','appearance-settings','scheduled-results','schedule-editor','message-timeline',inboxID];
 const chatQueryKeys=['message','timelineCursor','timelineDirection','chatSearch','chatQuery','chatSender','chatFromDate','chatToDate','chatIncludeHistory','chatIncludeRetracted','chatSearchRevision'];
 const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 function pageCount(value){
  return /^[0-9]{1,2}$/.test(value)&&Number(value)<=50?Number(value):undefined;
 }
 function visibleRows(viewport, container, item, boundary){
  const style=getComputedStyle(viewport),gap=parseFloat(getComputedStyle(container).rowGap)||0;
  let height=viewport.clientHeight;
  if(boundary){
   const area=viewport.getBoundingClientRect(),bounds=boundary.getBoundingClientRect();
   height=Math.min(area.bottom,bounds.bottom)-Math.max(area.top,bounds.top);
  }
  height-=parseFloat(style.paddingTop)+parseFloat(style.paddingBottom);
  const row=item.getBoundingClientRect().height;
  return row>0?Math.max(0,Math.floor((height+gap)/(row+gap))):0;
 }
 function renderPlaceholders(container, template, count, viewport=container, boundary){
  container.replaceChildren();
  if(count===0)return;
  container.append(template.content.cloneNode(true));
  const first=container.firstElementChild;
  const conversation=container.hasAttribute('data-conversation-placeholders');
  const columns=conversation?1:getComputedStyle(container).gridTemplateColumns.trim().split(/\s+/).length;
  const visible=Math.min(count,visibleRows(viewport,container,first,boundary)*columns);
  if(!visible){first.remove();return;}
  for(let index=1;index<visible;index++){
   const item=first.cloneNode(true);
   if(conversation&&(index%5===1||index%5===4))item.classList.add('oie-chat-skeleton-outgoing');
   container.append(item);
  }
 }
 function stopConversationLoading(){
  if(!pendingConversation)return;
  const {timer,overlay,covered,focus}=pendingConversation;
  pendingConversation=null;
  clearTimeout(timer);
  if(!overlay)return;
  for(const node of covered??[])node.inert=false;
  const restoreFocus=focus?.isConnected&&(document.activeElement===document.body||overlay.contains(document.activeElement));
  overlay.remove();
  if(restoreFocus)focus.focus({preventScroll:true});
 }
 function startConversationLoading(ctx){
  const pane=ctx.target;
  const pending={ctx,pane};
  pendingConversation=pending;
  pending.timer=setTimeout(()=>{
   if(!pane.isConnected||ctx.oieEpoch!==epoch)return;
   const template=document.querySelector('template[data-conversation-loading-template]');
   if(!template)return;
   const overlay=pending.overlay=template.content.firstElementChild.cloneNode(true);
   const chat=pane.querySelector('.oie-chat-pane');
   const visible=chat.getClientRects().length>0;
   const timeline=visible&&chat.querySelector('.oie-timeline-frame');
   const covered=visible?chat:document.querySelector('#workspace > .oie-list-pane');
   if(covered?.contains(document.activeElement))pending.focus=document.activeElement;
   if(timeline){
    // Keep the real header and composer in place. The skeleton must be
    // outside the inert content so its status stays available.
    timeline.append(overlay);
    pending.covered=[...chat.children].flatMap(node=>node===timeline
     ? [...timeline.children].filter(child=>child!==overlay)
     : [node]);
    for(const node of pending.covered)node.inert=true;
   }else{
    pane.append(overlay);
    if(covered){covered.inert=true;pending.covered=[covered];}
   }
   const params=new URL(ctx.request.action,location.href).searchParams;
   const row=document.querySelector(`#conversation-list [data-conversation-row="${CSS.escape(ctx.oieChat)}"]`);
   const estimate=params.get('message')||params.get('timelineCursor')?undefined:pageCount(row?.dataset.latestMessagePageCount);
   overlay.hidden=false;
   const placeholders=overlay.querySelector('[data-conversation-placeholders]');
   renderPlaceholders(placeholders,overlay.querySelector('[data-conversation-placeholder]'),estimate??5);
   overlay.querySelector('[role=status]').classList.toggle('sr-only',placeholders.childElementCount>0);
   if(!timeline&&pending.focus)overlay.querySelector('[data-cancel-conversation-loading]').focus({preventScroll:true});
  },250);
 }
 function cancelConversationLoading(){
  if(!pendingConversation)return;
  const {ctx}=pendingConversation;
  epoch++;
  stopConversationLoading();
  ctx.request.abort();
 }
 const sharedTabs=['media','links','documents'];
 function sharedTabType(type){return sharedTabs.includes(type)?type:'media';}
 function sharedPageKey(query,type,info){
  const engine=document.body.dataset.engineId;
  if(engine!==sharedCountEngine){sharedPageCounts.clear();sharedCountEngine=engine;}
  const term=[...(query.get(info?'infoQuery':'q')||'')].slice(0,200).join('');
  const locale=query.get('lang')||app()?.dataset.routeLocale;
  if(info)return JSON.stringify([engine,'details',type,document.body.dataset.accountId,
   query.get('chat')||document.body.dataset.conversationId,term,locale]);
  return JSON.stringify([engine,type,sharedAccounts(query),query.get('contentConversation')||'',term,locale]);
 }
 function rememberSharedPage(page,info=false){
  if(page?.dataset.sharedPageState!=='ready'||page.dataset.sharedPageEngine!==document.body.dataset.engineId)return;
  const query=new URLSearchParams(location.search),active=sharedTabType(query.get(info?'infoType':'contentType'));
  for(const type of sharedTabs){
   const count=pageCount(page.getAttribute('data-shared-first-page-'+type))
    ??(type===active&&!page.dataset.sharedPageCursor?pageCount(page.dataset.sharedPageCount):undefined);
   if(count===undefined)continue;
   const key=sharedPageKey(query,type,info);
   sharedPageCounts.delete(key);
   sharedPageCounts.set(key,count);
  }
  while(sharedPageCounts.size>50)sharedPageCounts.delete(sharedPageCounts.keys().next().value);
 }
 function stopSharedLoading(){
  if(!pendingShared)return;
  const {ctx,timer,info,content,overlay,covered}=pendingShared;
  pendingShared=null;
  clearTimeout(timer);
  (info?content:ctx.target).removeAttribute('aria-busy');
  if(covered)content.inert=false;
  if(overlay){overlay.hidden=true;overlay.querySelector('[data-shared-placeholders]').replaceChildren();}
 }
 function cancelInfoSharedLoading(){
  if(!pendingShared?.info)return;
  const {ctx}=pendingShared;
  ctx.oieInfoCancelled=true;
  stopSharedLoading();
  ctx.request.abort();
 }
 function stopParticipantsLoading(cancel=false){
  if(!pendingParticipants)return;
  const {ctx,overlay}=pendingParticipants;
  pendingParticipants=undefined;
  ctx.target?.removeAttribute('aria-busy');
  overlay?.remove();
  if(cancel){ctx.oieInfoCancelled=true;ctx.request.abort();}
 }
 function startParticipantsLoading(ctx){
  const overlay=ctx.target.querySelector('[data-info-participants-loading]')?.content.firstElementChild?.cloneNode(true);
  ctx.target.setAttribute('aria-busy','true');
  if(overlay)ctx.target.append(overlay);
  pendingParticipants={ctx,overlay};
 }
 function startSharedLoading(ctx,info=false){
  const catalog=document.getElementById(info?'info-shared-page-content':'shared-content-scroll');
  const content=catalog||(!info&&document.getElementById('workspace'));
  const overlay=catalog?.parentElement.querySelector(':scope > [data-shared-skeleton]')
   ||(!info&&!catalog&&document.querySelector('[data-shared-entry-skeleton]'));
  const query=new URL(ctx.request.action,location.href).searchParams;
  const type=sharedTabType(query.get(info?'infoType':'contentType'));
  const canShow=content&&overlay&&!query.get(info?'infoCursor':'contentCursor');
  if(info&&!canShow)return;
  const pending={ctx,info,content,overlay};
  pendingShared=pending;
  if(!canShow)return;
  if(info)content.setAttribute('aria-busy','true');
  pending.timer=setTimeout(()=>{
   if(pendingShared!==pending||!overlay.isConnected||!overlay.parentElement.getClientRects().length)return;
   if(ctx.oieEpoch!==undefined&&ctx.oieEpoch!==epoch)return;
   if(ctx.oieSharedFields!==undefined&&sharedFields()!==ctx.oieSharedFields)return;
   const focusInResults=content.contains(document.activeElement);
   if(catalog&&focusInResults)return;
   overlay.dataset.contentType=type;
   overlay.hidden=false;
   if(!content.inert&&!focusInResults){content.inert=true;pending.covered=true;}
   const placeholders=overlay.querySelector('[data-shared-placeholders]');
   renderPlaceholders(placeholders,overlay.querySelector('[data-shared-placeholder]'),
    sharedPageCounts.get(sharedPageKey(query,type,info))??(type==='media'?6:3),overlay,
    info?document.getElementById('details-body'):undefined);
   overlay.querySelector('[role=status]').classList.toggle('sr-only',placeholders.childElementCount>0);
  },250);
 }
 function remember(){const state={};for(const id of scrollIDs){const node=document.getElementById(id);if(node){state[id]=node.scrollTop;if(id==='conversation-list'&&node.clientHeight>0)inboxScroll=node.scrollTop}}positions.set(currentURL,state);if(positions.size>100)positions.delete(positions.keys().next().value)}
 // Read geometry only after the new pane and its Alpine controls are mounted.
 // Reading scrollTop during routeState forces layout on a half-initialized pane.
 function restoreInboxScroll(){
  const list=document.getElementById('conversation-list');
  if(list&&list.scrollTop!==inboxScroll&&list.clientHeight)list.scrollTop=inboxScroll;
 }
 function routeState(pane){
  const root=app();if(!root)return;
  if(pane){
   const open=pane.dataset.openChat==='true';
   for(const name of [...routeFields,'routeLocale','routeTheme','csrf'])root.dataset[name]=pane.dataset[name]||'';
   document.getElementById('workspace')?.classList.toggle('oie-chat-open',open);
   root.querySelector('[data-open-chat]')?.setAttribute('data-open-chat',String(open));
   const list=document.getElementById('conversation-list');
   inbox.selectConversation(list,open?pane.dataset.conversationId:'');
  }
  for(const name of routeFields)document.body.dataset[name]=root.dataset[name]||'';
  document.body.dataset.starGeneration='0';
  if(document.documentElement.lang!==root.dataset.routeLocale)document.documentElement.lang=root.dataset.routeLocale;
  if(document.documentElement.dataset.mode!==root.dataset.routeTheme)document.documentElement.dataset.mode=root.dataset.routeTheme;
  document.documentElement.classList.toggle('dark',root.dataset.routeTheme==='dark'||root.dataset.routeTheme==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.querySelector('meta[name="oie-csrf"]')?.setAttribute('content',root.dataset.csrf||'');
 }
 function updateSidebar(sidebar, incoming, accountChanged){
  const links='a[data-oie-navigation-item]';
  const destinations=new Map([...incoming.querySelectorAll(links)].map(link=>[new URL(link.href,location.href).searchParams.get('section'),link]));
  for(const link of sidebar.querySelectorAll(links)){
   const next=destinations.get(new URL(link.href,location.href).searchParams.get('section'));
   if(!next)continue;
   link.setAttribute('href',next.getAttribute('href'));
   const active=next.hasAttribute('aria-current');
   if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
   const label=link.querySelector('.sr-only');
   if(label)label.hidden=!active;
  }
  const profile=sidebar.querySelector('.oie-profile'), nextProfile=incoming.querySelector('.oie-profile');
  if(accountChanged){
   const replace=()=>{window.Alpine?.destroyTree(profile);profile.replaceWith(nextProfile);window.Alpine?.initTree(nextProfile);};
   if(window.Alpine)window.Alpine.mutateDom(replace);else replace();
   return;
  }
  for(const selector of ['[data-switch-account]','[data-open-accounts]','[data-add-account]','input[name="returnTo"]']){
   const current=profile.querySelectorAll(selector),next=nextProfile.querySelectorAll(selector);
   if(current.length!==next.length)continue;
   for(const [index,node] of current.entries()){
    if(node.dataset.switchAccount!==next[index].dataset.switchAccount)continue;
    if(node.tagName==='INPUT')node.value=next[index].value;else node.setAttribute('href',next[index].getAttribute('href'));
   }
  }
 }
 function keepMobileNavigation(ctx){
  const mobile=ctx.target.querySelector('.oie-mobile-nav'),incoming=(ctx.oieIncomingRoute||ctx.oieRouteApp).querySelector('.oie-mobile-nav');
  if(!mobile||!incoming)return;
  ctx.oieMobileNavigation=mobile;
  ctx.oieIncomingMobile=incoming;
  const focused=document.activeElement;
  const account=mobile.querySelector('[data-account-switcher]');
  ctx.oieMobileFocus=mobile.contains(focused) ? focused : null;
  if(account?.getAttribute('aria-expanded')==='true'){
   // Browser history can move focus to the document before HTMX swaps the route.
   if(focused===document.body||ctx.oieMobileFocus?.closest('[data-popover-panel]'))ctx.oieMobileFocus=account;
   account.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  }
  if(window.Alpine)window.Alpine.mutateDom(()=>mobile.remove());else mobile.remove();
 }
 const sourceRetainedRegions=['data-route-shared-copy','data-route-settings','data-route-viewers'];
 function keepSourceRegions(ctx){
  if(!ctx.oieRouteApp?.hasAttribute('data-source-route'))return;
  ctx.oieSourceRegions=sourceRetainedRegions.map(name=>ctx.target.querySelector('['+name+']')).filter(Boolean);
  const remove=()=>{for(const node of ctx.oieSourceRegions)node.remove()};
  if(window.Alpine)window.Alpine.mutateDom(remove);else remove();
 }
 function inboxFilter(params){
  const filter=params.get('filter');
  return params.get('section')!=='archived'&&['unread','favorites','groups'].includes(filter)?filter:'all';
 }
 function shellKey(url, ignored=[]){
  const q=new URLSearchParams(url.search);
  for(const key of ['chat','inbox','message','open','infoView','infoType','infoCursor','infoQuery','infoFocus','searchQuery','searchAccount','searchType','searchConversation','searchCursor','searchEngine','includeEditHistory','includeRetracted','searchMode','chatSearch','chatQuery','chatSender','chatFromDate','chatToDate','chatIncludeHistory','chatIncludeRetracted','chatSearchRevision',...ignored])q.delete(key);
  for(const key of [...q.keys()])if(!q.get(key))q.delete(key);
  q.set('section',q.get('section')||'chats');q.set('filter',inboxFilter(q));q.set('lang',q.get('lang')||document.documentElement.lang);q.set('theme',q.get('theme')||app()?.dataset.routeTheme||'system');q.sort();return q.toString();
 }
 function conversationRoute(url){return !!document.getElementById('conversation-pane')&&url.origin===location.origin&&url.pathname==='/'&&shellKey(url)===shellKey(new URL(currentURL));}
 function inboxURL(url){
  const result=new URL(url),pane=document.getElementById('conversation-pane');
  if(!result.searchParams.has('chat')&&!result.searchParams.has('inbox')&&pane?.dataset.openChat==='false'){
   if(pane.dataset.conversationId)result.searchParams.set('chat',pane.dataset.conversationId);
   result.searchParams.set('inbox','1');
  }
  return result;
 }
 function inboxRoute(url){
  if(!document.getElementById(inboxID)||url.origin!==location.origin||url.pathname!=='/')return false;
  const key=value=>{
   const q=inboxURL(value).searchParams;
   q.delete('filter'); q.delete('inboxCursor');
   for(const name of [...q.keys()])if(!q.get(name))q.delete(name);
   q.set('section',q.get('section')||'chats');
   q.set('lang',q.get('lang')||document.documentElement.lang);
   q.set('theme',q.get('theme')||app()?.dataset.routeTheme||'system');
   q.sort();
   return q.toString();
  };
  return key(url)===key(new URL(currentURL));
 }
 function syncFilterLinks(){
  const pane=document.getElementById('conversation-pane'),current=new URL(location.href);
  if(!pane)return;
  for(const link of document.querySelectorAll('#'+inboxID+' :is(a[data-filter],a[data-inbox-page-link])')){
   const url=new URL(link.href);
   if(pane.dataset.conversationId)url.searchParams.set('chat',pane.dataset.conversationId);
   else url.searchParams.delete('chat');
   if(pane.dataset.openChat==='true')url.searchParams.delete('inbox');
   else url.searchParams.set('inbox','1');
   for(const name of chatQueryKeys){
    const value=current.searchParams.get(name);
    if(value)url.searchParams.set(name,value);
    else url.searchParams.delete(name);
   }
   link.href=url.pathname+url.search;
  }
 }
 function syncInboxScope(root,previousFilter){
  const filter=root.dataset.inboxFilter, url=new URL(location.href);
  const field=document.querySelector('#conversation-filter-form input[name="filter"]');
  if(field)field.value=filter;
  const search=document.querySelector('[data-message-search-root]');
  if(search)search.dataset.inboxFilter=filter;
  for(const node of document.querySelectorAll('#conversation-pane a[href],#conversation-pane input[name="returnTo"]')){
   const link=node.tagName==='A',href=link?node.getAttribute('href'):node.value;
   if(!href?.startsWith('/'))continue;
   const target=new URL(href,location.href),params=target.searchParams;
   if(target.origin!==location.origin||target.pathname!=='/'||inboxFilter(params)!==previousFilter)continue;
   if(['section','account','q'].some(name=>(params.get(name)||'')!==(url.searchParams.get(name)||'')))continue;
   if(url.searchParams.has('inboxCursor'))params.set('inboxCursor',url.searchParams.get('inboxCursor'));else params.delete('inboxCursor');
   if(filter==='all')params.delete('filter');else params.set('filter',filter);
   if(link)node.href=target.pathname+target.search+target.hash;
   else node.value=target.pathname+target.search+target.hash;
  }
  syncFilterLinks();
 }
 function sameRoute(url, ignored) {
  const key=value=>{
   const q=new URLSearchParams(value.search);
   for(const name of ignored)q.delete(name);
   for(const name of [...q.keys()])if(name!=='contentAccount'&&!q.get(name))q.delete(name);
   q.set('section',q.get('section')||'chats');q.set('filter',inboxFilter(q));
   q.set('lang',q.get('lang')||document.documentElement.lang);
   q.set('theme',q.get('theme')||app()?.dataset.routeTheme||'system');
   q.sort();return q.toString();
  };
  return url.pathname===new URL(currentURL).pathname&&key(url)===key(new URL(currentURL));
 }
 function sharedRoute(url, ignored=[]) {
  return !!document.getElementById('shared-content-scroll')&&sameRoute(url,['contentType','contentCursor',...ignored]);
 }
 function scopedKind(url, node, latest=false) {
  const params=url.searchParams,current=new URL(currentURL).searchParams;
  const pane=document.getElementById('conversation-pane');
  const chat=params.get('chat')||(!node&&!current.has('chat')?pane?.dataset.conversationId:'');
  const sameChat=!!pane?.dataset.conversationId&&chat===pane.dataset.conversationId&&!params.has('inbox');
  if(latest&&sameChat&&document.getElementById('message-timeline'))return 'message-timeline';
  const localInfo=node?.closest('#chat-info-content');
  const detailsHistory=!node&&(params.get('open')==='details'||current.get('open')==='details')&&sameRoute(url,['open','infoView','infoType','infoQuery','infoCursor','infoFocus','chat']);
  if(sameChat&&(params.get('open')==='details'&&(localInfo||node?.hasAttribute('data-open-chat-omemo'))||detailsHistory))return 'chat-info-content';
  if(document.getElementById('account-workspace')&&(params.get('open')==='accounts'||!node&&current.get('open')==='accounts'&&!params.has('open'))&&sameRoute(url,['open','accountPage','managedAccount','accountFocus','contactCursor']))return 'account-workspace';
  if(sameChat&&document.getElementById('schedule-editor')&&params.get('editSchedule')!==current.get('editSchedule')&&sameRoute(url,['editSchedule','open']))return 'schedule-editor';
  if(document.getElementById('scheduled-results')&&params.get('section')==='scheduled'&&(!node||node.matches('[data-agenda-next]'))&&sameRoute(url,['scheduleCursor','scheduleConversation'])){
   // A live refresh may have removed an older history entry's recipient.
   const picker=document.getElementById('schedule-conversation');
   if(params.getAll('scheduleConversation').every(id=>picker?.querySelector('[data-combobox-option][data-value="'+CSS.escape(id)+'"]')))return 'scheduled-results';
   return 'oie-app';
  }
  if(document.getElementById('favorites-results')&&params.get('section')==='favorites'&&(!node||node.closest('#favorites-results'))&&sameRoute(url,['favoritesQuery','favoritesCursor']))return 'favorites-results';
  if(sharedRoute(url,['q','account','contentAccount','contentConversation'])&&(!node||node.id==='shared-content-search'||node.closest('#shared-search-results'))){
   return sharedRoute(url,node?.matches('[data-shared-tab]')?['q']:[])?'shared-content-scroll':'shared-search-results';
  }
  if(!node&&sameChat&&document.getElementById('message-timeline')&&!params.has('message')&&!params.has('timelineCursor')&&(current.has('message')||current.has('timelineCursor')||document.body.dataset.focusMessage)&&sameRoute(url,['message','timelineCursor','timelineDirection']))return 'message-timeline';
 }
 function sharedAccounts(params){
  const values=params.getAll('contentAccount').filter(Boolean),account=params.get('account');
  if(!params.has('contentAccount')&&account)values.push(account);
  return values.sort();
 }
 function syncSharedAccount(params){
  const picker=document.getElementById('shared-account');
  const form=document.getElementById('shared-content-search');
  const values=sharedAccounts(params),account=params.get('account');
  if(form){
   form.elements.account.value=account||'';
   form.querySelector('[data-shared-all-accounts]').disabled=!account||values.length>0;
  }
  picker?.dispatchEvent(new CustomEvent('combobox:load',{
   bubbles:true,detail:{id:'shared-account',values}
  }));
  picker?.dispatchEvent(new CustomEvent('oie:shared-account-restored',{bubbles:true}));
 }
 function sharedFields(){
  const form=document.getElementById('shared-content-search');if(!form)return '';
  const fields=new FormData(form);return JSON.stringify([fields.get('q'),fields.get('account'),fields.get('contentConversation'),fields.getAll('contentAccount').sort()]);
 }
 function swapFor(kind){
  if(kind==='shared-content-scroll')return 'innerHTML swap:'+(reducedMotion.matches?'0ms':'75ms')+' settle:0ms show:none';
  if(kind==='message-timeline')return 'innerHTML settle:0ms show:none';
  if(kind===routeID||kind==='conversation-pane'||kind==='schedule-editor')return 'outerHTML settle:0ms show:none';
  return 'outerHTML show:none';
 }
 function selectFor(kind){return '#'+kind+(['shared-content-scroll','message-timeline'].includes(kind)?' > *':'')}
 const fragments={
  [inboxID]:'inbox','conversation-pane':'conversation','chat-info-content':'info',
  'shared-content-scroll':'shared','shared-search-results':'shared','favorites-results':'favorites','account-workspace':'accounts',
  'appearance-settings':'appearance','scheduled-results':'scheduled','schedule-editor':'schedule-editor','message-timeline':'timeline',
 };
 function fragment(kind,source=false){
  if(source)return kind==='conversation-pane'?'source-pane':'source';
  return fragments[kind]||'app';
 }
 function applyAppearance(mode, history=false){
  const root=document.documentElement;
  root.dataset.mode=mode;
  root.classList.toggle('dark',mode==='dark'||mode==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);
  app().dataset.routeTheme=mode;
  const pane=document.getElementById('conversation-pane');
  if(pane)pane.dataset.routeTheme=mode;
  const update=value=>{
   const url=new URL(value,location.href);
   if(url.origin!==location.origin||!['/','/search'].includes(url.pathname)||!url.searchParams.has('theme'))return value;
   url.searchParams.set('theme',mode);return url.pathname+url.search+url.hash;
  };
  for(const node of app().querySelectorAll('a[href*="theme="]'))node.setAttribute('href',update(node.getAttribute('href')));
  for(const field of app().querySelectorAll('input[type=hidden][name="theme"]'))field.value=mode;
  for(const field of app().querySelectorAll('input[name="returnTo"]'))field.value=update(field.value);
  const editor=document.getElementById('schedule-editor');
  if(editor)editor.dataset.returnTo=update(editor.dataset.returnTo);
  document.dispatchEvent(new Event('oie:appearance-changed'));
  if(!history){const url=new URL(location.href);url.searchParams.set('theme',mode);url.searchParams.set('open','settings');addressSearch(url,true);}
  else currentURL=location.href;
  const open=new URL(location.href).searchParams.get('open')==='settings';
  document.dispatchEvent(new CustomEvent(open?'drawer:open':'drawer:close',{bubbles:true,detail:{id:'settings'}}));
  if(open)document.querySelector('#appearance-settings input:checked')?.focus({preventScroll:true});
 }
 function accountReady(root, previousURL) {
  const panel=root.closest('[role=dialog]');
  const previous=panel?.dataset.oieAccountPanelClass;
  const classes=root.dataset.panelClass.split(' ').filter(Boolean);
  if(previous)panel.classList.remove(...previous.split(' ').filter(Boolean));
  else panel?.classList.remove('oie-account-list-drawer','oie-account-detail-drawer','oie-capabilities-drawer');
  panel?.classList.add(...classes);
  if(panel)panel.dataset.oieAccountPanelClass=root.dataset.panelClass;
  const title=panel?.querySelector(':scope > header > h2');
  if(title&&root.dataset.panelTitle)title.textContent=root.dataset.panelTitle;
  const query=new URLSearchParams(location.search),body=document.getElementById('accounts-body');
  if(query.get('open')!=='accounts'){
   window.dispatchEvent(new CustomEvent('drawer:close',{detail:{id:'accounts'}}));
   return;
  }
  if(new URL(previousURL).searchParams.get('open')!=='accounts'||!panel?.getClientRects().length)window.dispatchEvent(new CustomEvent('drawer:open',{detail:{id:'accounts'}}));
  const focus=query.get('accountPage')==='contacts'?'[data-contact-title]':query.get('accountPage')==='capabilities'?'[data-account-capabilities-title]':query.get('accountFocus')==='capabilities'?'[data-account-capabilities]':query.get('accountPage')==='remove'?'[data-account-remove-title],[data-account-back]':query.get('accountFocus')==='remove'?'[data-account-remove]':'[data-account-back],[data-account-add]';
  const saved=positions.get(location.href);
  if(body)body.scrollTop=saved?.['accounts-body']||0;
  const detail=document.getElementById('account-detail-scroll');
  if(detail)detail.scrollTop=saved?.['account-detail-scroll']||0;
  const target=root.querySelector(focus);
  target?.focus({preventScroll:true});
  document.dispatchEvent(new CustomEvent('oie:accounts-content',{detail:{root}}));
 }
 // Keep one pristine controls template, captured before any pane controller
 // writes a draft. The server fingerprints the exact markup per account.
 let composerBase;
 function rememberControls(root){
  const marker=root?.querySelector('#send-message-form > [data-composer-key]');
  if(!marker?.dataset.composerKey||marker.hasAttribute('data-reuse-controls'))return;
  const controls=document.createDocumentFragment();
  for(let node=marker.nextSibling;node;node=node.nextSibling)controls.append(node.cloneNode(true));
  if(controls.querySelector('#message-composer'))composerBase={key:marker.dataset.composerKey,controls};
 }
 function copyAttributes(node,source){
  for(const attr of [...node.attributes])if(!source.hasAttribute(attr.name))node.removeAttribute(attr.name);
  for(const attr of source.attributes)if(node.getAttribute(attr.name)!==attr.value)node.setAttribute(attr.name,attr.value);
 }
 function prepareWorkspace(ctx,task){
  const fresh=task?.fragment.firstElementChild;
  if(!fresh||fresh.id!=='conversation-pane')return;
  task.swapSpec.style='outerSync';
  const marker=fresh.querySelector('#send-message-form > [data-reuse-controls]');
  if(!marker){rememberControls(fresh);return}
  const next=marker.parentElement;
  next.append(ctx.oieComposer.controls.cloneNode(true));
  const form=ctx.target.querySelector('#send-message-form');
  const input=form?.querySelector('#message-composer');
  const replacement=next.querySelector('#message-composer');
  // Busy forms must become disconnected so late completions can never
  // write to a different chat. The new pane still uses the prepared markup.
  if(!form||!input||!replacement||form.dataset.busy==='true'||form.hasAttribute('data-capturing-audio')||
     form.querySelector('[data-composer-key]')?.dataset.composerKey!==ctx.oieComposer.key)return;
  const transfer=()=>{
   window.Alpine?.destroyTree(form);
   copyAttributes(input,replacement);
   input.defaultValue=replacement.defaultValue;
   input.value=replacement.value;
   input.setCustomValidity('');
   input.scrollTop=0;
   replacement.replaceWith(input);
   copyAttributes(form,next);
   form.replaceChildren(...next.childNodes);
   next.replaceWith(form);
  };
  if(window.Alpine)window.Alpine.mutateDom(transfer);else transfer();
 }

 // At most one short-lived, single-use GET. Intent never swaps DOM,
 // marks read, changes the URL or starts another event stream.
 let intent,hoverTimer,restoringFocus=false;
 function restoreListFocus(node){
  // Returning to the inbox moves focus for accessibility. It is not
  // an instruction to download the conversation we just left.
  restoringFocus=true;
  try{node?.focus({preventScroll:true})}finally{restoringFocus=false}
 }
 const cursor=()=>window.OieEvents?.latest(document.body.dataset.eventCursor);
 function discardIntent(){
  clearTimeout(hoverTimer);
  if(intent){clearTimeout(intent.timer);intent.controller.abort();intent=null}
 }
 function validIntent(item,url){
  return item&&item.url===url&&item.row.isConnected&&item.row.href===url&&item.pane===document.getElementById('conversation-pane')&&
   item.scope===item.pane.dataset.conversationScope&&item.version===item.row.closest('[data-conversation-row]')?.dataset.version&&
   item.engine===document.body.dataset.engineId&&item.cursor===cursor()&&window.OieEvents?.connected&&!window.OieEvents.replaced&&
   item.base===composerBase&&performance.now()<item.expires;
 }
 function prepareConversation(link){
  const pane=document.getElementById('conversation-pane');
  if(!booted||pendingConversation||!pane||!link.isConnected||document.hidden||navigator.connection?.saveData||
    !window.OieEvents?.connected||window.OieEvents.replaced||!cursor()||link.dataset.conversationId===pane.dataset.conversationId)return;
  const url=new URL(link.href);
  if(!conversationRoute(url)||url.searchParams.get('chat')!==link.dataset.conversationId||
     [...url.searchParams.keys()].some(key=>!['chat','lang','theme','account','section','filter','q','inboxCursor'].includes(key)))return;
  if(validIntent(intent,url.href))return;
  discardIntent();
  const controller=new AbortController(),headers={'HX-Request':'true','X-Oie-Fragment':'conversation','X-Oie-Intent':'conversation'};
  if(composerBase)headers['X-Oie-Composer']=composerBase.key;
  const item=intent={row:link,pane,url:url.href,scope:pane.dataset.conversationScope,version:link.closest('[data-conversation-row]')?.dataset.version,
   engine:document.body.dataset.engineId,cursor:cursor(),base:composerBase,controller,expires:performance.now()+1800};
  item.timer=setTimeout(discardIntent,1800);
  item.result=fetch(url,{headers,signal:controller.signal,cache:'no-store',redirect:'error'}).then(async response=>{
   if(response.status!==200||!response.headers.get('Content-Type')?.startsWith('text/html'))return;
   const html=await response.text();
   if(!conversationResponse({response,text:html,oieScope:item.scope,oieChat:link.dataset.conversationId}))return;
   return new Response(html,{status:response.status,headers:response.headers});
  }).catch(()=>null);
 }
 function conversationIntent(event){
  if(restoringFocus)return;
  const link=event.target.closest?.('#conversation-list a[data-conversation-id]');
  if(!link||link.contains(event.relatedTarget)||event.metaKey||event.altKey||event.ctrlKey||event.shiftKey)return;
  clearTimeout(hoverTimer);
  if(event.type==='pointerover'){
   hoverTimer=setTimeout(()=>{if(link.matches(':hover'))prepareConversation(link)},85);
  }else if(event.type==='focusin'||event.button===0)prepareConversation(link);
 }
 for(const type of ['pointerover','focusin','pointerdown'])document.addEventListener(type,conversationIntent,true);
 for(const type of ['pagehide','offline','submit','oie:history-pruned','oie:message-updated'])window.addEventListener(type,discardIntent,true);
 document.addEventListener('visibilitychange',discardIntent);
 function useConversationIntent(ctx,url){
  if(ctx.request.headers['X-Oie-Fragment']!=='conversation'||ctx.request.method.toUpperCase()!=='GET')return;
  if(composerBase){
   ctx.oieComposer=composerBase;
   ctx.request.headers['X-Oie-Composer']=composerBase.key;
  }
  const item=intent;
  if(!validIntent(item,url.href)||ctx.oieHistory){discardIntent();return}
  clearTimeout(item.timer);intent=null;
  const send=ctx.fetch;
  ctx.fetch=async(action,options)=>{
   const abort=()=>item.controller.abort();
   options.signal?.addEventListener('abort',abort,{once:true});
   const response=await item.result;
   options.signal?.removeEventListener('abort',abort);
   if(response&&validIntent(item,url.href)&&ctx.oieEpoch===epoch)return response;
   return send(action,options);
  };
 }
 function conversationResponse(ctx){
  if(!(ctx.response?.status>=200&&ctx.response.status<300))return false;
  // Validate the fragment root before HTMX updates history. HTMX parses the
  // timeline itself when it swaps, so only read the opening tag here.
  const markup=ctx.text?.trimStart()||'',end=markup.indexOf('>');
  if(end<0)return false;
  const next=new DOMParser().parseFromString(markup.slice(0,end+1),'text/html').body.firstElementChild;
  return next?.id==='conversation-pane'&&next.dataset.conversationScope===ctx.oieScope&&next.dataset.engineId===document.body.dataset.engineId&&(ctx.oieChat?next.dataset.conversationId===ctx.oieChat:next.dataset.openChat==='false');
 }
 async function showError(ctx){
  if(ctx.oieErrorShown)return;
  ctx.oieErrorShown=true;
  const root=app(),failedEpoch=epoch;
  if(!booted)await window.goshtosoDependencies?.ready;
  if(root!==app()||failedEpoch!==epoch||!root?.dataset.routeError)return;
  window.dispatchEvent(new CustomEvent('notify',{detail:{kind:'toast',tone:'danger',message:root.dataset.routeError}}));
 }
 function offlineFallback(ctx){
  if(!['conversation-pane',routeID,'oie-app',inboxID].includes(ctx.oieKind)||ctx.request.method.toUpperCase()!=='GET')return false;
  const current=()=>ctx.oieEpoch===epoch&&document.getElementById(ctx.oieKind)===ctx.target;
  return window.OieOfflineHistory?.fallback(ctx.request.action,current,ctx.oieHistory,()=>showError(ctx))??false;
 }
 function upgrade(root=document,process=true){if(!root)return;for(const node of root.querySelectorAll('a[href],form')){
  if(node.closest('[data-quick-search]')||node.matches('[data-global-search-form],[data-message-search-filter],[data-conversation-search-close],[data-open-sender],[data-room-invitation],[data-room-entry-open],a[download],a[target]:not([target="_self"])')||node.hasAttribute('hx-get')||node.hasAttribute('hx-post'))continue;
  const form=node.tagName==='FORM';if(form&&(node.method||'get').toLowerCase()!=='get')continue;
  let url;try{url=new URL(form?node.action:node.href,location.href)}catch{continue}
  if(url.origin!==location.origin||!['/','/search'].includes(url.pathname)||(!form&&(node.getAttribute('href')||'').startsWith('#')))continue;
  const pane=!form&&node.matches('#conversation-list a[data-conversation-id],.oie-back-button')&&conversationRoute(url);
  const scoped=node.id==='favorites-search-form'?'favorites-results':node.id==='shared-content-search'?'shared-search-results':form&&node.matches('[data-info-search]')?'chat-info-content':scopedKind(url,node,node.matches('[data-return-latest]'));
  const source=!form&&node.matches('[data-shared-actions] a[id^="shared-source-"],a[id^="favorite-source-"]')&&
   url.searchParams.has('message')&&url.searchParams.has('chat');
  const sourceInPane=source&&conversationRoute(url);
  const kind=sourceInPane?'conversation-pane':node.matches('a[data-oie-navigation-item]')||source?routeID:scoped||(pane?'conversation-pane':!form&&node.matches('a[data-filter],a[data-inbox-page-link]')?inboxID:'oie-app');
  node.setAttribute('hx-boost','true');node.setAttribute('hx-target','#'+kind);node.setAttribute('hx-select',selectFor(kind));node.setAttribute('hx-swap',swapFor(kind));node.setAttribute(node.id==='favorites-search-form'?'hx-replace-url':'hx-push-url','true');node.setAttribute('hx-headers',JSON.stringify({'X-Oie-Fragment':fragment(kind,source)}));
 }if(process)window.htmx?.process(root);}
 // The list and its scroll anchor are still mounted on narrow screens. Dispose
 // chat-owned work just as a pane swap does, without fetching a hidden timeline.
 function backToInbox(link){
  const pane=document.getElementById('conversation-pane');
  const list=document.getElementById('conversation-list');
  const empty=document.getElementById('inbox-empty-chat');
  if(!booted||!pane||!list||!empty||!link.getClientRects().length||
     !conversationRoute(new URL(link.href))||settling)return false;
  const row=list.querySelector('a[data-conversation-id="'+CSS.escape(pane.dataset.conversationId)+'"]');
  epoch++;
  cancelConversationLoading();
  remember();
  closeOverlays();
  runtime.stop();
  const avatarData=pane.querySelector('#oie-avatar-data');
  const chat=pane.querySelector('.oie-chat-pane');
  chat.replaceChildren(empty.content.cloneNode(true));
  pane.replaceChildren(...[avatarData,chat].filter(Boolean));
  for(const field of ['conversationId','accountId','openDrawer','firstUnread','focusMessage','conversationRequest'])pane.dataset[field]='';
  for(const field of ['openChat','conversationRemoved','contextMissing','contextNewer'])pane.dataset[field]='false';
  history.pushState({htmx:true},'',link.href);
  currentURL=location.href;
  routeState(pane);
  syncFilterLinks();
  runtime.start();
  restoreInboxScroll();
  restoreListFocus(row||document.getElementById('conversation-search'));
  return true;
 }
 // Let the account popover release its keyboard trap before the drawer takes
 // focus. Its visible trigger is the return point when the drawer closes.
 function openFromMobileAccounts(action){
  const menu=action.closest('[data-popover-panel]');
  const trigger=action.closest('.oie-mobile-nav').querySelector('[data-account-switcher]');
  const origin=location.href;
  trigger.click();
  function afterClose(){
   if(!trigger.isConnected||!menu.isConnected||location.href!==origin||trigger.getAttribute('aria-expanded')==='true')return;
   if(menu.getClientRects().length){requestAnimationFrame(afterClose);return;}
   trigger.focus({preventScroll:true});
   if(action.hasAttribute('data-navigation-settings')){
    document.dispatchEvent(new CustomEvent('drawer:open',{bubbles:true,detail:{id:'settings'}}));
   }else{
    go(action.href,{workspace:'account-workspace'});
   }
  }
  requestAnimationFrame(afterClose);
 }
 // The dependency loader can expose HTMX before Alpine finishes loading.
 // Process the clicked navigation link before the event reaches its target,
 // without starting application scopes before the remaining dependencies.
 document.addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  const back=event.target.closest?.('.oie-back-button');
  if(back&&backToInbox(back)){event.preventDefault();event.stopImmediatePropagation();return;}
  const row=event.target.closest?.('#conversation-list a[data-conversation-id]');
  if(event.target.closest?.('[data-cancel-conversation-loading]')){
   cancelConversationLoading();return;
  }
  const activeFilter=event.target.closest?.('#'+inboxID+' a[data-filter][aria-current="true"]');
  const pane=document.getElementById('conversation-pane');
  if(activeFilter||row&&pane?.dataset.openChat==='true'&&pane.dataset.conversationId===row.dataset.conversationId){
   if(row)cancelConversationLoading();
   event.preventDefault();event.stopImmediatePropagation();return;
  }
  const accountLink=event.target.closest?.('[data-open-accounts], [data-add-account]');
  const drawerAction=accountLink||event.target.closest?.('[data-navigation-settings]');
  if(drawerAction?.closest('#mobile-accounts-panel')&&window.Alpine&&(!accountLink||booted)){
   event.preventDefault();event.stopImmediatePropagation();
   openFromMobileAccounts(drawerAction);return;
  }
  if(booted&&accountLink?.getAttribute('hx-target')==='#account-workspace'){
   accountLink.closest('[data-popover-panel]')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  }
  if(booted)return;
  const link=event.target.closest?.('a[data-oie-navigation-item][hx-boost="true"], #conversation-list a[data-conversation-id][hx-boost="true"]');
  if(!link)return;
  if(window.htmx){window.htmx.process(link);return;}
  const ready=window.goshtosoDependencies?.ready;
  if(!ready)return;
  const epochBefore=epoch;
  event.preventDefault();
  ready.then(()=>{if(link.isConnected&&epochBefore===epoch)link.click();});

 },true);
 document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||!pendingConversation?.overlay)return;
  const picker=event.target.closest('[data-combobox]');
  if(picker?.querySelector('[role="combobox"][aria-expanded="true"]'))return;
  event.preventDefault();event.stopImmediatePropagation();
  cancelConversationLoading();
 },true);
 // Capture the first open before Goshtoso handles it. A direct jump to
 // a subpage also needs the HTMX target before the request begins.
 function mountDetails(){
  const slot=document.querySelector('#conversation-pane [data-chat-slot="details"]');
  if(!slot)return;
  const control=runtime.mountChatControl(slot);
  if(!control)return;
  const root=control.querySelector('#chat-info-content');
  upgrade(root);
  document.dispatchEvent(new CustomEvent('oie:info-content',{detail:{root,generation:Number(document.body.dataset.starGeneration||0)}}));
 }
 // Only an explicit open shows a panel. Pointer or keyboard intent may
 // prepare its controls earlier, once per route. Failed reads can be retried.
 const panelReads=new WeakMap();
 let panelAction=0,panelTimer;
 function remoteSlot(name){
  return document.querySelector('template[data-panel-remote][data-route-slot="'+name+'"]');
 }
 function preparePanel(slot){
  let pending=panelReads.get(slot);
  if(pending)return pending;
  const name=slot.dataset.routeSlot,root=app(),engine=root.dataset.engineId;
  const url=new URL(location.href);
  url.searchParams.set('lang',root.dataset.routeLocale);
  url.searchParams.set('theme',root.dataset.routeTheme);
  const localCopy=['document','search','image'].includes(name);
  const chat=document.body.dataset.conversationId;
  if(name==='details'){
   url.searchParams.set('chat',chat);
   for(const key of ['infoView','infoCursor','infoType','infoQuery','infoFocus'])url.searchParams.delete(key);
  }
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10000);
  pending=runtime.request(url,{signal:controller.signal,headers:{
   'HX-Request':'true','X-Oie-Fragment':'panel-'+name,'X-Oie-Intent':'panel'
  }}).then(async response=>{
   if(!response.ok||response.redirected)return false;
   const holder=document.createElement('template');
   holder.innerHTML=await response.text();
   const panel=holder.content.firstElementChild;
   if(!slot.isConnected||root!==app()||engine!==root.dataset.engineId||
      panel?.dataset.panel!==name||!panel.content?.firstElementChild||panel.dataset.locale!==root.dataset.routeLocale||
      (!localCopy&&(panel.dataset.engineId!==engine||panel.dataset.account!==root.dataset.sharedAccount))||
      (name==='details'&&(panel.dataset.chat!==chat||chat!==document.body.dataset.conversationId)))return false;
   slot.content.replaceChildren(panel.content);
   if(name==='details')mountDetails();else runtime.mountRegion(name);
   return !slot.isConnected;
  }).catch(()=>false).finally(()=>{clearTimeout(timer);panelReads.delete(slot)});
  panelReads.set(slot,pending);
  return pending;
 }
 function openPanel(slot,show){
  const action=++panelAction,route=epoch;
  preparePanel(slot).then(ok=>{
   if(route!==epoch||action!==panelAction)return;
   if(ok)show();else if(slot.isConnected)showError({});
  });
 }
 function openRemote(name,show){
  const slot=remoteSlot(name);
  if(!slot)return false;
  openPanel(slot,show);
  return true;
 }
 const panelTargets={
  settings:'[data-navigation-settings]',picker:'[data-new-conversation],[data-room-invitation]',
  details:'.oie-chat-avatar-trigger,[data-open-chat-omemo]',document:'[data-document-open]',image:'[data-preview-expand]'
 };
 const panelSelector=Object.values(panelTargets).join(',');
 function warmPanel(event){
  const target=event.target.closest?.(panelSelector);
  if(!target||target.contains(event.relatedTarget))return;
  const slot=remoteSlot(Object.keys(panelTargets).find(name=>target.matches(panelTargets[name])));
  if(!slot)return;
  clearTimeout(panelTimer);
  if(event.type!=='pointerover')void preparePanel(slot);
  else panelTimer=setTimeout(()=>{if(slot.isConnected&&target.matches(':hover'))void preparePanel(slot)},90);
 }
 for(const type of ['focusin','pointerover','pointerdown'])document.addEventListener(type,warmPanel,true);
 document.addEventListener('keydown',event=>{if(event.key==='Escape')panelAction++},true);
 window.addEventListener('drawer:close',event=>{if(event.detail?.id==='settings')panelAction++},true);
 window.addEventListener('drawer:open',event=>{
  if(event.detail?.id==='details'){
   if(openRemote('details',()=>document.dispatchEvent(new CustomEvent('drawer:open',{bubbles:true,detail:event.detail})))){
    event.stopImmediatePropagation();return;
   }
   mountDetails();
  }
  if(['settings','about','destructive-actions','diagnostics','access-keys'].includes(event.detail?.id)){
   const slot=remoteSlot('settings');
   if(slot){
    event.stopImmediatePropagation();
    openPanel(slot,()=>document.dispatchEvent(new CustomEvent('drawer:open',{bubbles:true,detail:event.detail})));
    return;
   }
   const pending=runtime.region('settings')!==document;
   runtime.mountRegion('settings');
   // Direct window dispatch has no later bubble phase. Deliver the first
   // event to the newly installed drawer listeners, once.
   if(pending&&event.target===window){
    event.stopImmediatePropagation();
    document.dispatchEvent(new CustomEvent('drawer:open',{bubbles:true,detail:event.detail}));
   }
  }
 },true);
 document.addEventListener('click',event=>{
  const trigger=event.target.closest?.('[data-room-invitation],[data-new-conversation],[data-document-open],[data-open-chat-omemo]');
  if(!trigger||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  const name=trigger.matches('[data-document-open]')?'document':trigger.matches('[data-open-chat-omemo]')?'details':'picker';
  if(openRemote(name,()=>{if(trigger.isConnected)trigger.click()})){
   event.preventDefault();event.stopImmediatePropagation();return;
  }
  if(name==='details')mountDetails();else runtime.mountRegion(name);
 },true);
 document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.altKey||event.shiftKey||
     event.ctrlKey===event.metaKey||event.key.toLowerCase()!=='k'||event.repeat||document.querySelector('dialog[open]'))return;
  if(openRemote('search',()=>document.dispatchEvent(new Event('oie:open-quick-search')))){
   event.preventDefault();event.stopImmediatePropagation();
  }
 },true);
 function infoReady(starGeneration){
  const root=document.getElementById('chat-info-content');
  if(!root)return;
  rememberInfoSharedPage(root);
  upgrade(root);
  document.dispatchEvent(new CustomEvent('oie:info-content',{detail:{root,generation:starGeneration}}));
  const origin=new URL(location.href).searchParams.get('infoFocus');
  const view=root.dataset.infoView;
  const body=document.getElementById('details-body');
  const returning=(!view||origin)&&infoScrollChat===root.dataset.detailsConversation;
  if(body)body.scrollTop=returning?(infoScroll.get(view)||0):0;
  const entry=origin||(!view?'media':'');
  const target=entry&&root.querySelector(`[data-info-entry="${CSS.escape(entry)}"]`);
  (target||root.querySelector('[data-info-heading]'))?.focus({preventScroll:true});
 }
 function closeMediaViewers(){for(const id of ['oie-image-viewer','oie-document-viewer']){window.dispatchEvent(new CustomEvent('modal:close',{detail:{id}}));const dialog=document.getElementById(id);if(dialog?.open)dialog.close()}}
 function closeOverlays(){closeMediaViewers();document.getElementById('new-conversation-picker')?.close();for(const id of ['details','accounts','settings','diagnostics','destructive-actions','about','sender','message-history'])window.dispatchEvent(new CustomEvent('drawer:close',{detail:{id}}));}
 function workspaceResponse(ctx,nextApp,next){
  if(ctx.oieKind===routeID){
   if(!next||!nextApp||ctx.response?.status!==200)return false;
   const mounted=app().dataset,incoming=nextApp.dataset;
   if(incoming.engineId!==mounted.engineId||incoming.routeLocale!==mounted.routeLocale||incoming.mock!==mounted.mock){
    ctx.oieRetry=true;go(ctx.request.action,{history:ctx.oieHistory,workspace:'oie-app'});return false;
   }
   ctx.oieRouteApp=nextApp;
  }
  const list=next?.querySelector('#conversation-list'),entry=ctx.oieInbox;
  const matches=list&&entry&&inbox.holds(entry)&&list.dataset.inboxCacheScope===entry.list.dataset.inboxCacheScope&&nextApp?.dataset.engineId===app()?.dataset.engineId;
  ctx.oieInboxReuse=list?.hasAttribute('data-inbox-reuse');
  if(ctx.oieInboxReuse&&matches){
   const params=new URL(ctx.request.action,location.href).searchParams;
   const cursor=ctx.request.headers['X-Oie-Inbox-Cursor'];
   if(!params.get('chat')&&params.get('inbox')!=='1'&&(!inbox.current(entry.list)||window.OieEvents.latest(cursor)!==cursor)){
    ctx.oieRetry=true;go(ctx.request.action,{history:ctx.oieHistory,workspace:ctx.oieKind,noInboxReuse:true});return false;
   }
  }
  if(!matches)ctx.oieInbox=undefined;
  return !!next&&(!ctx.oieInboxReuse||!!matches);
 }
 document.addEventListener('htmx:before:request',event=>{
  const ctx=event.detail.ctx;if(!ctx)return;
  if(ctx.target?.id==='info-shared-search-results'){
   if(ctx.oieSearch&&!pendingConversation){cancelInfoSharedLoading();startSharedLoading(ctx,true);}
   return;
  }
  if(!kinds.includes(ctx.target?.id))return;
  const previousConversation=pendingConversation?.ctx;
  stopConversationLoading();
  cancelInfoSharedLoading();
  stopSharedLoading();
  stopParticipantsLoading(true);
  ctx.oieEpoch=++epoch;ctx.oieKind=ctx.target.id;ctx.oieHistory=historyRequest!==undefined&&new URL(ctx.request.action,location.href).href===historyRequest;
  if(ctx.oieHistory)historyRequest=undefined;
  if(replacesWorkspace(ctx.oieKind)||ctx.oieKind===inboxID){
   ctx.oieInboxGeneration=inbox.generation;
   if(booted&&replacesWorkspace(ctx.oieKind)&&ctx.request.method.toUpperCase()==='GET'){
    const entry=inbox.match(new URL(ctx.request.action,location.href));
    if(entry){
     ctx.oieInbox=entry;
     ctx.request.headers['X-Oie-Inbox-Scope']=entry.list.dataset.inboxCacheScope;
     if(ctx.request.headers['X-Oie-Inbox-Cursor']===undefined&&inbox.current(entry.list)&&window.OieEvents.connected){
      ctx.request.headers['X-Oie-Inbox-Cursor']=window.OieEvents.latest(entry.list.dataset.inboxCursor);
     }
     const first=entry.list.querySelector('a[data-conversation-id]')?.dataset.conversationId;
     if(first)ctx.request.headers['X-Oie-Inbox-First']=first;
    }
   }
  }
  previousConversation?.request.abort();
  if(['shared-content-scroll','shared-search-results'].includes(ctx.oieKind)){
   ctx.oieSharedFields=sharedFields();ctx.target.setAttribute('aria-busy','true');startSharedLoading(ctx);
  }else if(replacesWorkspace(ctx.oieKind)&&new URL(ctx.request.action,location.href).searchParams.get('section')==='media'){
   startSharedLoading(ctx);
  }
  if(ctx.oieKind==='favorites-results'&&ctx.sourceElement?.id==='favorites-search-form'){
   ctx.oieFavoritesQuery=ctx.sourceElement.elements.favoritesQuery.value;
  }
  if(ctx.oieKind!=='conversation-pane')discardIntent();
  ctx.oieStarGeneration=Number(document.body.dataset.starGeneration||0);
  if(ctx.oieKind==='message-timeline')ctx.oieTimelineStartedAt=performance.now();
  if(ctx.oieKind==='conversation-pane'){
   ctx.oieScope=ctx.target.dataset.conversationScope;
   const url=new URL(ctx.request.action,location.href);
   ctx.oieChat=url.searchParams.get('chat')||'';
   useConversationIntent(ctx,url);
   if(ctx.oieChat&&(ctx.oieChat!==ctx.target.dataset.conversationId||url.searchParams.has('message')||!ctx.target.getClientRects().length))startConversationLoading(ctx);
  }
  if(ctx.oieKind==='schedule-editor'&&!ctx.sourceElement?.matches('[data-conversation-schedule-edit]')){
   const snapshot={};
   document.querySelector('#send-message-form')?.dispatchEvent(new CustomEvent('oie:schedule-snapshot',{detail:snapshot}));
   if(snapshot.editBlocked!==false){event.preventDefault();showError(ctx);return;}
  }
  if(ctx.oieKind==='chat-info-content'){
   const chat=ctx.target.dataset.detailsConversation;
   if(chat!==infoScrollChat){infoScroll.clear();infoScrollChat=chat;}
   infoScroll.set(ctx.target.dataset.infoView,document.getElementById('details-body')?.scrollTop||0);
   const query=new URL(ctx.request.action,location.href).searchParams;
   if(query.get('infoView')==='shared')startSharedLoading(ctx,true);
   if(query.get('infoView')==='participants')startParticipantsLoading(ctx);
  }
 });
 document.addEventListener('htmx:after:request',event=>{
  const ctx=event.detail.ctx;if(!ctx)return;
  if(pendingShared?.ctx===ctx)clearTimeout(pendingShared.timer);
  if(ctx.oieInfoCancelled){event.preventDefault();return;}
  if(!ctx.oieKind)return;if(ctx.oieEpoch!==epoch){event.preventDefault();return}
  if(pendingConversation?.ctx===ctx)clearTimeout(pendingConversation.timer);
  if(ctx.response?.raw&&ctx.request.method.toUpperCase()==='GET')window.OieOfflineHistory?.observe(ctx.request.action,ctx.response.raw);
  if(ctx.response?.raw?.headers.get('X-Oie-Offline-History')==='unavailable'&&offlineFallback(ctx)){
   event.preventDefault();return;
  }
  if(ctx.oieKind==='conversation-pane'){
   if(!conversationResponse(ctx)){event.preventDefault();showError(ctx);}
   return;
  }
  if(ctx.oieKind===routeID&&ctx.request.headers['X-Oie-Fragment']==='source'&&ctx.response?.status===200&&
     /^<div\s+id="oie-app"\s+data-source-route(?:\s|>)/.test(ctx.text?.trimStart()||'')){
   // Validate the envelope from HTMX's parsed fragment before committing
   // history. Its default history update runs before it parses the response.
   ctx.oieCompactSource=true;
   ctx.select='#oie-app';
   ctx.push='false';
   return;
  }
  const parsed=new DOMParser().parseFromString(ctx.text||'','text/html'),next=parsed.querySelector('#'+ctx.oieKind);
  let valid=!!next;
  if(replacesWorkspace(ctx.oieKind)){
   valid=workspaceResponse(ctx,parsed.getElementById('oie-app'),next);
  }
  if(['shared-content-scroll','shared-search-results'].includes(ctx.oieKind)){
   valid=valid&&ctx.response?.status===200&&parsed.querySelector('[data-shared-fragment]')?.dataset.engineId===document.body.dataset.engineId&&sharedFields()===ctx.oieSharedFields;
   ctx.oieSharedPage=parsed;
  }
  if(ctx.oieKind==='favorites-results'){
   if(ctx.oieFavoritesQuery!==undefined&&document.getElementById('favorites-search')?.value!==ctx.oieFavoritesQuery){event.preventDefault();return;}
   valid=valid&&ctx.response?.status===200&&next.dataset.engineId===document.body.dataset.engineId;
  }
  if(['account-workspace','scheduled-results','schedule-editor','message-timeline'].includes(ctx.oieKind))valid=valid&&ctx.response?.status===200&&next.dataset.engineId===document.body.dataset.engineId;
  if(ctx.oieKind==='message-timeline'){valid=valid&&next?.dataset.conversationId===document.body.dataset.conversationId;ctx.oieTimelinePage=parsed;}
  if(ctx.oieKind==='schedule-editor'){
   const snapshot={};
   document.querySelector('#send-message-form')?.dispatchEvent(new CustomEvent('oie:schedule-snapshot',{detail:snapshot}));
   const id=new URL(ctx.request.action,location.href).searchParams.get('editSchedule');
   valid=valid&&snapshot.editBlocked===false&&next.dataset.conversationId===document.body.dataset.conversationId&&next.dataset.accountId===document.body.dataset.accountId&&(!id||next.querySelector('input[name=messageId]')?.value===id);
  }
  if(ctx.oieKind==='chat-info-content')valid=valid&&ctx.response?.status===200&&next.dataset.detailsConversation===document.body.dataset.conversationId;
  if(ctx.oieKind===inboxID){
   const url=new URL(ctx.request.action,location.href);
   valid=valid&&ctx.response?.status===200&&next.dataset.inboxScope===ctx.target.dataset.inboxScope&&next.dataset.inboxFilter===inboxFilter(url.searchParams)&&next.dataset.inboxPage===(url.searchParams.get('inboxCursor')||'');
  }
  if(!valid){event.preventDefault();ctx.target?.removeAttribute('aria-busy');if(ctx.sourceElement?.id==='shared-content-search'&&sharedFields()===ctx.oieSharedFields)syncSharedAccount(new URL(currentURL).searchParams);if(!ctx.oieRetry&&!ctx.sourceElement?.matches('[data-conversation-schedule-edit]'))showError(ctx);}
 });
 document.addEventListener('htmx:finally:request',event=>{
  if(pendingConversation?.ctx===event.detail.ctx)stopConversationLoading();
  if(pendingShared?.ctx===event.detail.ctx)stopSharedLoading();
  if(pendingParticipants?.ctx===event.detail.ctx)stopParticipantsLoading();
 });
 document.addEventListener('htmx:finally:swap',event=>{
  if(startupSwaps.delete(event.detail.ctx))startWhenReady();
 });
 document.addEventListener('htmx:before:swap',event=>{
  const ctx=event.detail.ctx;if(!ctx?.oieKind)return;
  if(ctx.oieInfoCancelled||ctx.oieEpoch!==epoch||!document.getElementById(ctx.oieKind)||ctx.oieSharedFields!==undefined&&sharedFields()!==ctx.oieSharedFields||ctx.oieFavoritesQuery!==undefined&&document.getElementById('favorites-search')?.value!==ctx.oieFavoritesQuery){
   event.preventDefault();return;
  }
  if(ctx.oieKind==='conversation-pane'){
   const pane=event.detail.tasks.find(task=>task.type==='main')?.fragment.firstElementChild;
   const reuse=pane?.querySelector('#send-message-form > [data-reuse-controls]');
   if(reuse&&(!ctx.oieComposer||reuse.dataset.composerKey!==ctx.oieComposer.key)){
    event.preventDefault();showError(ctx);return;
   }
  }
  if(ctx.oieCompactSource){
   const task=event.detail.tasks.find(task=>task.type==='main');
   const fresh=task?.fragment.firstElementChild,route=fresh?.querySelector(':scope > #oie-route');
   if(!fresh?.hasAttribute('data-source-route')||!route||!fresh.querySelector('#desktop-navigation')||
      !workspaceResponse(ctx,fresh,route)){
    event.preventDefault();if(!ctx.oieRetry)showError(ctx);return;
   }
   const url=new URL(ctx.response.raw.url||ctx.request.action,location.href);
   if(url.origin!==location.origin){event.preventDefault();showError(ctx);return;}
   ctx.oieSourceURL=url;
   task.fragment.replaceChildren(route);
   ctx.oieIncomingRoute=route;
  }
  remember();ctx.target=document.getElementById(ctx.oieKind);
  if(ctx.oieSourceURL&&window.htmx.config.history&&!ctx.oieHistory){
   const {pathname,search,hash}=ctx.oieSourceURL;
   if(!history.state)history.replaceState({htmx:true},'',location.href);
   history.pushState({htmx:true},'',pathname+search+hash);
  }
  if(ctx.oieKind===routeID)keepMobileNavigation(ctx);
  if(replacesWorkspace(ctx.oieKind)&&booted&&!ctx.oieInbox)inbox.park(new URL(currentURL),inboxScroll);
  if(ctx.oieKind===inboxID){
   const filters=ctx.target.querySelector('.oie-filters');
   restoreFilterFocus=filters.contains(document.activeElement);
   focusFirstRow=!!document.activeElement?.closest('[data-inbox-page-link]');
   filterScroll=filters.scrollLeft;
  }
  if(ctx.oieKind==='favorites-results')window.OieVideos?.release(ctx.target);
  if(ctx.oieSharedPage){closeMediaViewers();window.OieVideos?.release(ctx.target);ctx.target.dataset.sharedChanging='true';}
  settling=ctx;
  if(ctx.oieKind==='message-timeline'){
   document.dispatchEvent(new Event('oie:timeline-replacing'));
   window.OieVideos?.release(ctx.target);
  }

  if(replacesWorkspace(ctx.oieKind)||ctx.oieKind==='conversation-pane'){
   if(!booted)startupSwaps.add(ctx);
   if(ctx.oieKind!=='oie-app')closeOverlays();
   runtime.stop(ctx.oieKind);
   if(ctx.oieKind==='conversation-pane'){
    stopConversationLoading();
    prepareWorkspace(ctx,event.detail.tasks.find(task=>task.type==='main'));
   }else{
    composerBase=null;
    rememberControls(event.detail.tasks.find(task=>task.type==='main')?.fragment);
   }
   if(ctx.oieKind===routeID)keepSourceRegions(ctx);
  }else infoRequestGeneration=ctx.oieStarGeneration;
 });
 document.addEventListener('htmx:before:settle',event=>{
  const root=event.detail.task?.target,ctx=settling;
  if(!root?.isConnected||ctx?.oieKind!==root.id||(!replacesWorkspace(root.id)&&root.id!==inboxID))return;
  if(root.id===routeID){
   if(ctx.oieSourceRegions){
    const restore=()=>root.append(...ctx.oieSourceRegions);
    if(window.Alpine)window.Alpine.mutateDom(restore);else restore();
   }
   const fresh=ctx.oieRouteApp;
   if(ctx.oieSourceRegions){
    const previous=document.getElementById('desktop-navigation');
    const badges=new Map([...previous.querySelectorAll('[data-account-unread]')].map(node=>[node.dataset.accountUnread,node]));
    for(const container of [fresh,root])for(const badge of container.querySelectorAll('[data-account-unread]')){
     const saved=badges.get(badge.dataset.accountUnread);
     if(saved){badge.textContent=saved.textContent;badge.hidden=saved.hidden;badge.setAttribute('aria-label',saved.getAttribute('aria-label'));}
    }
   }
   const accountChanged=app().dataset.sharedAccount!==fresh.dataset.sharedAccount;
   updateSidebar(document.getElementById('desktop-navigation'),fresh.querySelector('#desktop-navigation'),accountChanged);
   if(ctx.oieMobileNavigation){
    const mobile=ctx.oieMobileNavigation;
    updateSidebar(mobile,ctx.oieIncomingMobile,accountChanged);
    const placeholder=root.querySelector('.oie-mobile-nav');
    if(window.Alpine)window.Alpine.mutateDom(()=>placeholder.replaceWith(mobile));else placeholder.replaceWith(mobile);
    if(ctx.oieMobileFocus){
     const focus=ctx.oieMobileFocus.getClientRects().length ? ctx.oieMobileFocus : mobile.querySelector('[data-account-switcher]');
     if(focus?.getClientRects().length)focus.focus({preventScroll:true});
    }
   }
   for(const name of [...routeFields,'routeLocale','routeTheme','routeError','sharedAccount','csrf'])app().dataset[name]=fresh.dataset[name]||'';
   app().querySelector('.oie-shell').dataset.openChat=root.dataset.openChat;
  }
  const list=root.querySelector('#conversation-list');
  if(ctx.oieInbox&&list){
   const restored=inbox.restore(ctx.oieInbox,list,app().dataset.conversationId,!ctx.oieInboxReuse);
   if(!ctx.oieInboxReuse)inbox.track(restored,ctx.oieInboxGeneration,list.dataset.inboxCursor);
   ctx.oieInboxTop=restored.clientHeight?restored.scrollTop:ctx.oieInbox.top;
  }else if(list){
   inbox.track(list,ctx.oieInboxGeneration);
  }
 });
 document.addEventListener('htmx:after:settle',event=>{
  const root=event.detail.task?.target;if(!root||!root.isConnected||root!==document.getElementById(root.id)||!kinds.includes(root.id))return;
  const ctx=settling?.oieKind===root.id?settling:null;if(ctx)settling=null;
  const previousURL=currentURL;
  currentURL=location.href;
  if(root.id===inboxID){
   const previousFilter=inboxFilter(new URL(previousURL).searchParams);
   syncInboxScope(root,previousFilter);
   upgrade(app());
   const scroll=positions.get(location.href)?.['conversation-list']||0;
   root.querySelector('#conversation-list').scrollTop=scroll;
   root.querySelector('.oie-filters').scrollLeft=filterScroll;
   if(focusFirstRow)restoreListFocus(root.querySelector('a[data-conversation-id],a[data-inbox-page-link]')||document.getElementById('conversation-search'));
   if(restoreFilterFocus)root.querySelector('a[data-filter][aria-current="true"]')?.focus({preventScroll:true});
   document.dispatchEvent(new CustomEvent('oie:inbox-filtered',{detail:{root}}));
  }
  else if(root.id==='shared-content-scroll'||root.id==='shared-search-results'){
   const page=ctx?.oieSharedPage;delete root.dataset.sharedChanging;root.removeAttribute('aria-busy');
   if(!page)return;
   window.Alpine?.initTree(root);
   const form=document.getElementById('shared-content-search'),url=new URL(location.href);
   if(ctx.oieHistory)document.getElementById('shared-search').value=url.searchParams.get('q')||'';
   form.elements.contentConversation.value=url.searchParams.get('contentConversation')||'';
   const account=page.querySelector('[data-shared-fragment]').dataset.accountFilter;
   if(ctx.oieHistory)syncSharedAccount(url.searchParams);
   if(account!==(app().dataset.sharedAccount||'')){
    app().dataset.sharedAccount=account;
    for(const link of app().querySelectorAll('a[data-oie-navigation-item]')){
     const destination=new URL(link.href,location.href);
     if(destination.searchParams.get('section')==='scheduled')continue;
     if(account)destination.searchParams.set('account',account);
     else destination.searchParams.delete('account');
     link.href=destination.pathname+destination.search;
    }
    document.dispatchEvent(new CustomEvent('oie:shared-account',{detail:{page}}));
   }
   const type=page?.querySelector('#shared-content-results')?.dataset.contentType;
   if(type)form.elements.contentType.value=type;
   if(root.id==='shared-content-scroll'){
    // The category links stay mounted when only the results are replaced.
    for(const link of document.querySelectorAll('#shared-search-results [data-shared-tab]')){
     const next=page.querySelector(`#shared-search-results [data-shared-tab="${CSS.escape(link.dataset.sharedTab)}"]`);
     if(!next)continue;
     link.className=next.className;
     if(next.hasAttribute('aria-current'))link.setAttribute('aria-current',next.getAttribute('aria-current'));
     else link.removeAttribute('aria-current');
    }
   }
   const region=document.getElementById('shared-search-results'),fresh=page?.querySelector('#shared-search-results');if(region&&fresh)region.dataset.searchQuery=fresh.dataset.searchQuery||'';
   rememberSharedPage(fresh?.querySelector('[data-shared-page]'));
   document.dispatchEvent(new CustomEvent('oie:shared-search-settled',{detail:{root:region,page}}));
   document.dispatchEvent(new CustomEvent('oie:previews-refresh',{detail:page}));document.dispatchEvent(new CustomEvent('oie:stars-refresh',{detail:{page,generation:ctx.oieStarGeneration}}));upgrade(app());
  }
  else if(root.id==='favorites-results'){
   window.Alpine?.initTree(root);
   const field=document.getElementById('favorites-search');
   if(ctx?.oieHistory&&field)field.value=root.dataset.searchQuery||'';
   upgrade(root);
   window.OieTime?.localize(root);
   document.dispatchEvent(new CustomEvent('oie:info-content',{detail:{root,generation:ctx?.oieStarGeneration}}));
   const scroll=document.getElementById('favorites-scroll');
   if(scroll)scroll.scrollTop=ctx?.oieHistory?(positions.get(location.href)?.['favorites-scroll']||0):0;
  }
  else if(root.id==='chat-info-content'){
   window.Alpine?.initTree(root);
   if(ctx?.oieHistory||ctx?.sourceElement?.hasAttribute('data-open-chat-omemo')){
    const open=new URL(location.href).searchParams.get('open')==='details';
    window.dispatchEvent(new CustomEvent(open?'drawer:open':'drawer:close',{detail:{id:'details'}}));
   }
   infoReady(infoRequestGeneration);
   const saved=ctx?.oieHistory?positions.get(location.href)?.['details-body']:undefined;
   if(saved!==undefined)document.getElementById('details-body').scrollTop=saved;
  }
  else if(root.id==='account-workspace'){window.Alpine?.initTree(root);upgrade(root);accountReady(root,previousURL);}
  else if(root.id==='appearance-settings'){applyAppearance(root.dataset.mode,ctx?.oieHistory);}
  else if(root.id==='scheduled-results'){
   upgrade(root);
   const saved=ctx?.oieHistory?positions.get(location.href)?.workspace:undefined, workspace=document.getElementById('workspace');
   if(saved!==undefined)workspace.scrollTop=saved;
   document.dispatchEvent(new CustomEvent('oie:agenda-settled',{detail:{root,source:ctx?.sourceElement}}));
  }
  else if(root.id==='schedule-editor'){
   window.dispatchEvent(new CustomEvent('drawer:close',{detail:{id:'conversation-schedules'}}));
   document.dispatchEvent(new CustomEvent('oie:schedule-editor',{detail:{root}}));
   upgrade(root);
  }
  else if(root.id==='message-timeline'){
   earlyRestoredTimeline=null;
   // The timeline itself stays mounted. Initialize its new children before
   // the live hooks read their Alpine state.
   for(const child of root.children)window.Alpine?.initTree(child);
   const next=ctx?.oieTimelinePage?.getElementById(root.id);
   if(next){
    for(const key of ['version','roomArchive','archiveTextSearch','archiveInitial','archiveComplete','archiveCovered']){
     if(next.dataset[key]===undefined)delete root.dataset[key];else root.dataset[key]=next.dataset[key];
    }
   }
   for(const node of [app(),document.body,document.getElementById('conversation-pane')])for(const key of ['firstUnread','focusMessage','contextNewer','contextMissing'])if(node)node.dataset[key]='';
   document.getElementById('context-notice')?.replaceChildren();
   document.dispatchEvent(new CustomEvent('oie:timeline-latest',{detail:{root,page:ctx?.oieTimelinePage,generation:ctx?.oieStarGeneration,startedAt:ctx?.oieTimelineStartedAt}}));
   upgrade(root);
  }
  else{
   if(pendingConversation&&!pendingConversation.pane.isConnected)stopConversationLoading();
   const pane=root.id==='conversation-pane'?root:null;
   if(!pane)inboxScroll=ctx?.oieInboxTop||0;
   routeState(pane);syncFilterLinks();
   if(ctx?.oieCompactSource)upgrade(root,false);else upgrade(pane||app());
   if(!pane)rememberSharedPage(root.querySelector('#shared-content-pagination [data-shared-page]'));
   rememberInfoSharedPage(root);
   // Alpine's HTMX hook flushes after settle. Initialize the new pane now
   // so the first scroll calculation already includes revealed previews.
   if(pane||root.id===routeID)window.Alpine?.initTree(root);
   const saved=positions.get(location.href);
   const scheduleEditor=root.querySelector('[data-editing-schedule] #message-composer');
   const savedTimelineTop=saved?.['message-timeline']??(scheduleEditor?positions.get(previousURL)?.['message-timeline']:undefined);
   const restoreTimeline=(ctx?.oieHistory||!document.body.dataset.firstUnread)&&!new URL(location.href).searchParams.has('message');
   const timelineTop=restoreTimeline?savedTimelineTop:undefined;
   if(booted)runtime.start({timelineTop,pane});
   else{
    // HTMX is ready before Alpine. Restore now so the reader can keep scrolling.
    earlyRestoredTimeline=timelineTop===undefined?null:document.getElementById('message-timeline');
    if(earlyRestoredTimeline)earlyRestoredTimeline.scrollTop=timelineTop;
   }
   // The desktop list survives the swap. Read its size with the next
   // frame's other geometry, after all synchronous pane writes.
   if(pane)requestAnimationFrame(()=>{
    if(pane.isConnected&&ctx?.oieEpoch===epoch)restoreInboxScroll();
   });
   if(scheduleEditor)scheduleEditor.focus({preventScroll:true});
   requestAnimationFrame(()=>{if(!root.isConnected||root!==document.getElementById(root.id))return;if(saved&&replacesWorkspace(root.id))for(const [id,top]of Object.entries(saved)){if(id==='message-timeline'||id==='conversation-list'&&ctx?.oieInbox)continue;const node=document.getElementById(id);if(node)node.scrollTop=top}const info=document.getElementById('chat-info-content');if(info)document.dispatchEvent(new CustomEvent('oie:info-content',{detail:{root:info,generation:Number(document.body.dataset.starGeneration||0)}}));});
  }
 });
 document.addEventListener('htmx:error',event=>{
  const ctx=event.detail.ctx;if(!ctx?.oieKind||ctx.oieInfoCancelled||ctx.oieEpoch!==epoch)return;
  ctx.target?.removeAttribute('aria-busy');
  if(!ctx.response&&event.detail.error?.name==='TypeError'&&offlineFallback(ctx))return;
  if(ctx.sourceElement?.id==='shared-content-search'&&sharedFields()===ctx.oieSharedFields)syncSharedAccount(new URL(currentURL).searchParams);
  showError(ctx);
 });
 function go(value,{history=false,latest=false,workspace,noInboxReuse=false,sourceMessage=false}={}){
  const url=new URL(value,location.href);if(url.origin!==location.origin||!['/','/search'].includes(url.pathname)||!window.htmx){location.assign(url.href);return}
  const targetSettings = url.searchParams.get('open') === 'settings';
  const leavingSettings = new URL(currentURL).searchParams.get('open') === 'settings' && !url.searchParams.has('open');
  if (history && (targetSettings || leavingSettings) && sameRoute(url, ['open', 'settingsTab'])) {
    currentURL = url.href;
    document.dispatchEvent(new CustomEvent(targetSettings ? 'drawer:open' : 'drawer:close', {bubbles:true,
      detail: {id: 'settings', page: url.searchParams.get('settingsTab') || 'general', focus: true},
    }));
    return;
  }
  const mountedInbox=document.getElementById(inboxID);
  const listChanged=mountedInbox&&(mountedInbox.dataset.inboxFilter!==inboxFilter(url.searchParams)||mountedInbox.dataset.inboxPage!==(url.searchParams.get('inboxCursor')||''));
  const themeChanged=history&&sameRoute(url,['theme','open'])&&url.searchParams.get('theme')!==document.documentElement.dataset.mode&&url.searchParams.has('theme');
  const current=new URL(currentURL),section=route=>route.searchParams.get('section')||'chats';
  const sectionChanged=url.pathname==='/'&&current.pathname==='/'&&section(url)!==section(current);
  const sourceInPane=sourceMessage&&conversationRoute(url);
  const kind=sourceMessage?(sourceInPane?'conversation-pane':routeID):workspace||(themeChanged?'appearance-settings':scopedKind(url,null,latest))||
   (listChanged&&inboxRoute(url)?inboxID:conversationRoute(url)?'conversation-pane':sectionChanged?routeID:'oie-app');
  const requestURL=kind===inboxID?inboxURL(url):new URL(url);
  if(['chat-info-content','message-timeline'].includes(kind)&&!requestURL.searchParams.has('chat'))requestURL.searchParams.set('chat',document.body.dataset.conversationId);
  if(kind==='chat-info-content'){
   if(openRemote('details',()=>go(value,{history,latest,workspace,noInboxReuse})))return;
   mountDetails();
  }
  if(kind==='appearance-settings')runtime.mountRegion('settings');
  if(history)historyRequest=requestURL.href;
  return window.htmx.ajax('GET',requestURL.pathname+requestURL.search,{source:app(),target:document.getElementById(kind),swap:swapFor(kind),select:selectFor(kind),push:history||latest&&url.href===currentURL?'false':url.pathname+url.search,headers:{'X-Oie-Fragment':fragment(kind,sourceMessage),...(noInboxReuse?{'X-Oie-Inbox-Cursor':''}:{}),...(history?{'HX-History-Restore-Request':'true'}:{})}});
 }
 // Turn an implicitly selected desktop conversation into an addressable one
 // before a command can remove its row from the current list. This is the same
 // view and history entry, so keep its mounted nodes, scroll and runtime.
 function pinConversation(id){
  const pane=document.getElementById('conversation-pane'),root=app(),url=new URL(location.href);
  if(!id||url.pathname!=='/'||!pane||pane.dataset.conversationId!==id||document.body.dataset.conversationId!==id)return false;
  const selected=url.searchParams.get('chat');
  if(selected&&selected!==id)return false;
  if(selected&&!url.searchParams.has('inbox'))return true;
  remember();const saved=positions.get(currentURL);positions.delete(currentURL);
  url.searchParams.set('chat',id);url.searchParams.delete('inbox');history.replaceState(history.state,'',url.pathname+url.search+url.hash);currentURL=location.href;if(saved)positions.set(currentURL,saved);
  pane.dataset.openChat='true';document.getElementById('workspace')?.classList.add('oie-chat-open');
  syncFilterLinks();
  inbox.selectConversation(root?.querySelector('#conversation-list'),id);
  return true;
 }
 document.addEventListener('htmx:before:history:restore',event=>{event.preventDefault();go(event.detail.path,{history:true});});
 document.addEventListener('oie:settings-navigate', event => {
  const url = new URL(location.href);
  if (url.searchParams.get('open') !== 'settings') {
   url.searchParams.set('open', 'settings');
   url.searchParams.delete('settingsTab');
   addressSearch(url, true);
  }
  if (event.detail.page === 'general') url.searchParams.delete('settingsTab');
  else url.searchParams.set('settingsTab', event.detail.page);
  addressSearch(url, true);
 });
 window.addEventListener('drawer:close-request', event => {
  if (event.detail?.id !== 'settings' || event.defaultPrevented) return;
  const url = new URL(location.href);
  if (url.searchParams.get('open') !== 'settings') return;
  url.searchParams.delete('settingsTab');
  url.searchParams.delete('open');
  addressSearch(url);
 });
 function addressSearch(url,push=false){remember();history[push?'pushState':'replaceState'](history.state,'',url.pathname+url.search+url.hash);currentURL=location.href;syncFilterLinks();}
 document.addEventListener('oie:settings-mounted',()=>upgrade(document.querySelector('[data-route-settings]')));
 window.OieNavigation={go,pinConversation,addressSearch,showError,openRemote};
 runtime.register('drawer-pickers',life=>{
  life.on(document,'combobox:change',({detail})=>{
   if(detail.id!=='settings-language')return;
   const language=document.getElementById('settings-language');
   if(!language)return;
   const value=detail.values[0],current=document.documentElement.lang;
   if(!['en','pt-BR'].includes(value)||value===current)return;
   // The fragment owns the selected language. Keep the current value if navigation fails.
   language.dispatchEvent(new CustomEvent('combobox:load',{bubbles:true,detail:{id:language.id,values:[current]}}));
   const url=new URL(location.href);
   url.searchParams.set('lang',value);
   url.searchParams.set('open','settings');
   url.searchParams.set('settingsFocus','language');
   go(url);
  });
  let dismissingDrawer;
  life.on(document,'keydown',event=>{
   if(event.key!=='Escape')return;
   const body=event.target.closest('#settings-body,#details-body');
   const picker=event.target.closest('[data-combobox],[data-select-config]');
   const trigger=picker?.querySelector('[role=combobox][aria-expanded=true]');
   if(!body||!trigger)return;
   dismissingDrawer=body.id.replace(/-body$/,'');
   life.timeout(()=>{
    dismissingDrawer=undefined;
    if(picker.hasAttribute('data-select-config'))trigger.focus({preventScroll:true});
   },0);
  });
  life.on(document,'drawer:close-request',event=>{
   if(dismissingDrawer&&event.detail?.id===dismissingDrawer)event.preventDefault();
  });
 });
 document.addEventListener('oie:navigation-upgrade',event=>{
  if(event.detail?.rows){for(const row of event.detail.rows)upgrade(row)}
  else upgrade(app());
 });
 document.addEventListener('oie:shared-search-settled',()=>{currentURL=location.href;});
 function rememberInfoSharedPage(root){
  rememberSharedPage(root.querySelector('#info-shared-pagination [data-shared-page]'),true);
 }
 document.addEventListener('oie:info-shared-search-settled',event=>{currentURL=location.href;rememberInfoSharedPage(event.detail.page);});
 runtime.register('favorites-search',life=>{
  const field=document.getElementById('favorites-search');
  if(!field)return;
  let timer;
  const search=()=>{
   clearTimeout(timer);
   timer=life.timeout(()=>{
    const results=document.getElementById('favorites-results');
    if(results&&(field.value.trim()!==results.dataset.searchQuery||new URL(location.href).searchParams.has('favoritesCursor')))field.form.requestSubmit();
   },300);
  };
  life.on(field,'input',event=>{if(!event.isComposing)search();});
  life.on(field,'compositionstart',()=>clearTimeout(timer));
  life.on(field,'compositionend',search);
  life.on(field.form,'submit',()=>clearTimeout(timer));
 });
 document.addEventListener('input',event=>{
  if(event.target.id==='shared-search'&&pendingShared&&!pendingShared.info&&sharedFields()!==pendingShared.ctx.oieSharedFields)stopSharedLoading();
  if(event.target.id==='info-shared-search'&&pendingShared?.info){
   const requested=new URL(pendingShared.ctx.request.action,location.href).searchParams.get('infoQuery')||'';
   if(event.target.value!==requested)cancelInfoSharedLoading();
  }
 });
 for(const name of ['drawer:close','drawer:close-request'])window.addEventListener(name,event=>{
  if(event.detail?.id==='details')queueMicrotask(()=>{if(!event.defaultPrevented){cancelInfoSharedLoading();stopParticipantsLoading(true);}});
 });
 document.addEventListener('oie:shared-refresh',event=>{
  const fresh=event.detail.querySelector('#live-shared-pagination [data-shared-page]');
  const mounted=document.querySelector('#shared-content-pagination [data-shared-page]');
  if(fresh&&fresh.dataset.sharedPageScope===mounted?.dataset.sharedPageScope)rememberSharedPage(fresh);
  const info=event.detail.querySelector('#live-info-content #info-shared-pagination [data-shared-page]');
  const mountedInfo=document.querySelector('#chat-info-content #info-shared-pagination [data-shared-page]');
  if(info&&info.dataset.sharedPageScope===mountedInfo?.dataset.sharedPageScope&&
     event.detail.querySelector('#oie-live-regions')?.dataset.conversationId===document.body.dataset.conversationId)rememberSharedPage(info,true);
 });
 reducedMotion.addEventListener('change',()=>upgrade(app()));
 async function ready(){
  inbox.seed(document.getElementById('conversation-list'));
  await window.goshtosoDependencies?.ready;
  dependenciesReady=true;
  startWhenReady();
 }
 function startWhenReady(){
  // A workspace swap installs its route and saved offset during settle.
  if(booted||!dependenciesReady||startupSwaps.size)return;
  booted=true;
  rememberControls(document);
  routeState();
  rememberSharedPage(document.querySelector('#shared-content-pagination [data-shared-page]'));
  rememberInfoSharedPage(document);
  syncFilterLinks();
  upgrade(app());
  const timelineTop=earlyRestoredTimeline?.isConnected?earlyRestoredTimeline.scrollTop:undefined;
  earlyRestoredTimeline=null;
  runtime.start({timelineTop});
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
})();
