(() => {
 'use strict';
 const modules=new Map(),scopes=new Map(),memory=new Map();let active=false,generation=0;
 async function request(input, options) {
  const response = await fetch(input, options);
  window.OieHostedSession?.observe(response);
  return response;
 }
 function responseFilename(response, fallback) {
  const disposition = response.headers.get('Content-Disposition') || '';
  let filename = fallback;
  for (const match of disposition.matchAll(/;\s*([^\s=;]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/g)) {
   const key = match[1].toLowerCase();
   if (key !== 'filename' && key !== 'filename*') continue;
   let value = match[2]?.replace(/\\(.)/g, '$1') ?? match[3].trim();
   if (key === 'filename*') {
    const encoded = /^utf-8'[^']*'(.*)$/i.exec(value);
    if (!encoded) continue;
    try { value = decodeURIComponent(encoded[1]); } catch { continue; }
   }
   if (!value || /[\x00-\x1f\x7f/\\]/.test(value) || value === '.' || value === '..') continue;
   if (key === 'filename*') return value;
   filename = value;
  }
  return filename;
 }

 // One bounded response supplies both the displayed media and the device actions.
 const fileBudget = 32 * 1024 * 1024;
 async function previewFile(response, filename, type) {
  const size = response.headers.get('Content-Length');
  if (size !== null && Number(size) > fileBudget) {
   await response.body?.cancel();
   return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let total = 0;
  try {
   for (;;) {
    const {done, value} = await reader.read();
    if (done) return new File(chunks, filename, {type});
    total += value.byteLength;
    if (total > fileBudget) {
     await reader.cancel();
     return null;
    }
    chunks.push(value);
   }
  } finally { reader.releaseLock(); }
 }

 function canShareFile(file) {
  if (!file || !navigator.share || !navigator.canShare) return false;
  try { return navigator.canShare({files:[file]}); }
  catch { return false; }
 }
 async function saveFile(path, name, opener) {
  if (window.OieDesktop?.saveFile) return window.OieDesktop.saveFile(path, name);
  const link = document.createElement('a');
  link.href = path;
  link.download = name || '';
  link.oieDownloadOpener = opener;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
  return true;
 }
 // Server-rendered attachments can receive taps before deferred scripts start.
 function iosFileLinks() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
   (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!ios) return;
  let openFile, pending;
  document.addEventListener('click', event => {
   const link = event.target.closest?.('a[download], a[id^="download-video-"]');
   if (!link || link.hasAttribute('data-file-save') || event.defaultPrevented || event.button !== 0 ||
       event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
   const url = new URL(link.href, location.href);
   if (url.origin !== location.origin || !(url.pathname === '/ui/scheduling/file' ||
       /^\/ui\/(?:omemo-attachments\/[^/]+\/\d+|shared-content\/[^/]+\/content|media\/[a-f0-9]{64})$/.test(url.pathname))) return;
   event.preventDefault();
   if (openFile) openFile(link);
   else pending = {link, opener:link.oieDownloadOpener || link, route:location.href, href:link.href};
  }, true);
  window.addEventListener('pagehide', () => { pending = null; });
  return (life, handle) => {
   openFile = handle;
   life.cleanup(() => { openFile = null; pending = null; });
   const queued = pending;
   pending = null;
   if (queued?.opener.isConnected && queued.route === location.href && queued.href === queued.link.href) {
    openFile(queued.link);
   }
  };
 }
 const onIOSFileOpen = iosFileLinks();
 function scope(){
  const controller=new AbortController(),cleanups=[],timeouts=new Set(),intervals=new Set(),frames=new Set();
  const life={signal:controller.signal,on(target,type,handler,options={}){if(!target)return;const opts=typeof options==='boolean'?{capture:options}:options;target.addEventListener(type,handler,{...opts,signal:controller.signal});},cleanup(fn){cleanups.push(fn);},raf(fn){if(controller.signal.aborted)return 0;const id=requestAnimationFrame(time=>{frames.delete(id);if(!controller.signal.aborted)fn(time)});frames.add(id);return id;},timeout(fn,ms,...args){if(controller.signal.aborted)return 0;const id=setTimeout(()=>{timeouts.delete(id);if(!controller.signal.aborted)fn(...args)},ms);timeouts.add(id);return id;},interval(fn,ms){if(controller.signal.aborted)return 0;const id=setInterval(()=>{if(!controller.signal.aborted)fn()},ms);intervals.add(id);return id;},fetch(input,options={}){if(typeof AbortSignal.any==='function')return request(input,{...options,signal:AbortSignal.any([controller.signal,...(options.signal?[options.signal]:[])])});const linked=new AbortController(),abort=()=>linked.abort();controller.signal.addEventListener('abort',abort,{once:true});options.signal?.addEventListener('abort',abort,{once:true});cleanups.push(()=>{controller.signal.removeEventListener('abort',abort);options.signal?.removeEventListener('abort',abort)});if(controller.signal.aborted||options.signal?.aborted)linked.abort();return request(input,{...options,signal:linked.signal})},dispose(){controller.abort();for(const id of timeouts)clearTimeout(id);for(const id of intervals)clearInterval(id);for(const id of frames)cancelAnimationFrame(id);for(const fn of cleanups.reverse())fn();}};
  return life;
 }
 function start(options){
  if(active)return;
  active=true;
  generation++;
  for(const name of modules.keys())activate(name,options);
  document.dispatchEvent(new CustomEvent('oie:route-ready',{detail:{generation}}));
 }
 function stop(replacing){
  active=false;
  for(const [name,life] of scopes){
   if(replacing==='conversation-pane'&&modules.get(name).shell)continue;
   life.dispose();
   scopes.delete(name);
  }
 }
 // Settings have no pane-owned state. Bind their forms only once, when
 // the drawer is mounted. A full route replacement still disposes them.
 function activate(name,options){
  const module=modules.get(name);
  if(scopes.has(name)||module.settings&&routeSlot('settings'))return;
  const life=scope();
  scopes.set(name,life);
  module.init(life,options);
 }
 function register(name,init,{shell=false,settings=false}={}){
  modules.set(name,{init,shell:shell||settings,settings});
  scopes.get(name)?.dispose();
  scopes.delete(name);
  if(active)activate(name);
 }
 // Keep the original nodes so listeners, pending room entries and device
 // preferences prepared before opening survive adoption into the document.
 function routeSlot(name){
  return document.querySelector('template[data-route-slot="'+name+'"]');
 }
 function region(name){
  return routeSlot(name)?.content||document;
 }
 function mountRegion(name){
  const slot=routeSlot(name);
  if(!slot||!slot.content.firstElementChild)return;
  const nodes=[...slot.content.children];
  const mount=()=>{
   slot.replaceWith(slot.content);
   for(const node of nodes)window.Alpine?.initTree(node);
  };
  if(window.Alpine?.mutateDom)window.Alpine.mutateDom(mount);else mount();
  if(name!=='settings')for(const node of nodes)window.htmx?.process(node);
  if(active&&slot.hasAttribute('data-panel-remote')){
   const bindings={picker:['new-conversation-picker','room-entry'],document:['documents'],search:['quick-message-search']};
   for(const key of bindings[name]||[]){
    if(!modules.has(key))continue;
    scopes.get(key)?.dispose();
    scopes.delete(key);
    activate(key);
   }
  }
  if(name==='picker')document.dispatchEvent(new Event('oie:picker-mounted'));
  if(name==='image')document.dispatchEvent(new Event('oie:image-mounted'));
  if(active&&name==='settings'){
   for(const [key,module] of modules)if(module.settings)activate(key);
   document.dispatchEvent(new Event('oie:settings-mounted'));
  }
 }
 // Component IDs, ARIA references and Alpine bindings all refer to the
 // same message. Populate only a server-rendered template and a safe DOM ID.
 function messageControls(name,id){
  const template=document.querySelector('template[data-message-template="'+name+'"]');
  if(!template||!/^[-a-zA-Z0-9_]+$/.test(id))return;
  const copy=document.createElement('template');
  copy.innerHTML=template.innerHTML.replaceAll('oie-message-placeholder',id);
  return copy.content;
 }
 // A pane owns its slots. Reuse only the locale-specific markup from the
 // workspace. A late async action must never mount into a different pane.
 function mountChatControl(slot){
  if(!slot?.isConnected)return;
  const name=slot.dataset.chatSlot;
  const source=slot.content.firstElementChild||document.querySelector('template[data-chat-control="'+name+'"]')?.content.firstElementChild;
  if(!source)return;
  const control=slot.content.firstElementChild||document.importNode(source,true);
  const mount=()=>{
   slot.replaceWith(control);
   window.Alpine?.initTree(control);
  };
  if(window.Alpine?.mutateDom)window.Alpine.mutateDom(mount);else mount();
  window.htmx?.process(control);
  return control;
 }
 // A plain paragraph already holds the exact display text. Formatted
 // projections still carry their independent, unrendered source.
 function presentationText(node){
  if(!node)return '';
  if(node.matches('p[data-rendered-message][data-original-message]'))return node.textContent;
  return JSON.parse(node.dataset.presentationVersion??'""');
 }
 function queryRows(rows,selector){
  return rows ? rows.flatMap(row=>[...row.querySelectorAll(selector)]) : document.querySelectorAll(selector);
 }
 window.OieRuntime={memory,region,mountRegion,queryRows,presentationText,messageControls,mountChatControl,onIOSFileOpen,request,saveFile,responseFilename,previewFile,canShareFile,register,start,stop,get generation(){return generation}};
})();
