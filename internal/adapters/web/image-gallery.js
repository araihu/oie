// One session belongs to the originating conversation, even for a global opener.
// Goshtoso owns gestures, keyboard navigation, edge retries and the thumbnail strip.
export function openGallery({life, media, source, signal, select, refresh, removed, placeholder}) {
  const {previewAccount:accountId,previewConversation:conversationId}=source.dataset;
  const engineId=document.body.dataset.engineId;
  const error=media.querySelector('[data-gallery-error]');
  let windowItems=[],older=false,newer=false,partial=false,request,timer,edge;
  let delay=800;
  const current=()=>!signal.aborted&&engineId===document.body.dataset.engineId;
  const key=node=>node.dataset.previewId;
  const item=node=>{
    const p=node.dataset;
    const thumb=p.previewImage;
    return {key:key(node),src:thumb||placeholder,thumbnail:thumb,
      alt:p.previewTitle||p.previewName||media.getAttribute('aria-label'),caption:p.caption};
  };
  function schedule(ms){
    clearTimeout(timer);
    timer=setTimeout(reload,ms);
  }
  async function read(direction,previewId,abort){
    const params=new URLSearchParams({engineId,accountId,conversationId,previewId,direction,
      lang:document.documentElement.lang,theme:document.documentElement.dataset.mode||''});
    const bounded=AbortSignal.any([abort,AbortSignal.timeout(15000)]);
    const response=await life.fetch('/ui/image-context?'+params,{signal:bounded,cache:'no-store',redirect:'error'});
    if(response.status===410)return null;
    if(!response.ok)throw Error('gallery_unavailable');
    const template=document.createElement('template');
    template.innerHTML=await response.text();
    const page=template.content.querySelector('[data-image-window]');
    if(!page)throw Error('invalid_gallery');
    return {nodes:[...page.children],older:page.hasAttribute('data-older'),
      newer:page.hasAttribute('data-newer'),partial:page.dataset.indexing==='pending'};
  }
  function render(){
    media.toggleAttribute('data-gallery',windowItems.length>1);
    media.toggleAttribute('data-partial',partial);
    media.setItems(windowItems.map(item),{hasPrevious:older,hasNext:newer});
  }
  async function reload(){
    if(!current()||!media.gallery)return;
    if(edge&&!edge.aborted){schedule(500);return;}
    request?.abort();
    const controller=request=new AbortController();
    const selected=media.selectedKey;
    const active=()=>current()&&request===controller&&!controller.signal.aborted&&selected===media.selectedKey;
    error.hidden=true;
    try{
      const page=await read('around',selected,controller.signal);
      if(!active())return;
      if(!page){removed();return;}
      partial=page.partial;
      media.toggleAttribute('data-partial',partial);
      if(partial){
        schedule(delay);
        delay=Math.min(10000,delay*2);
        if(!page.nodes.length)return;
      }
      const anchor=page.nodes.find(node=>key(node)===selected);
      if(!anchor)throw Error('missing_selection');
      windowItems=page.nodes;
      older=page.older;
      newer=page.newer;
      render();
      refresh(anchor);
    }catch{
      if(active())error.hidden=false;
    }
  }
  async function extend({direction,key:cursor,signal:abort}){
    request?.abort();
    edge=abort;
    const before=direction==='previous';
    try{
      const page=await read(before?'older':'newer',cursor,abort);
      if(!current()||abort.aborted||cursor!==media.selectedKey)throw Error('stale_page');
      if(!page){removed();throw Error('removed');}
      const keys=new Set(windowItems.map(key));
      if(page.nodes.some(node=>keys.has(key(node))))throw Error('overlapping_page');
      if(before){
        older=page.older;
        windowItems=[...page.nodes,...windowItems];
      }else{
        newer=page.newer;
        windowItems.push(...page.nodes);
      }
      partial=partial||page.partial;
      if(partial){media.setAttribute('data-partial','');schedule(delay);}
      return {items:page.nodes.map(item),hasMore:before?older:newer};
    }finally{if(edge===abort)edge=null;}
  }
  media.addEventListener('gs-media-request',event=>event.detail.respondWith(extend(event.detail)),{signal});
  media.addEventListener('gs-media-select',event=>{
    const index=windowItems.findIndex(node=>key(node)===event.detail.key);
    if(index<0||!current())return;
    request?.abort();
    // Drop the far edge after a page turn. Dropped items remain reachable
    // through the same scoped cursor, with no ever-growing list of images.
    if(windowItems.length>25){
      const start=Math.min(Math.max(0,index-12),windowItems.length-25);
      older=older||start>0;
      newer=newer||start+25<windowItems.length;
      windowItems=windowItems.slice(start,start+25);
      render();
    }
    select(windowItems.find(node=>key(node)===event.detail.key));
  },{signal});
  error.querySelector('button').addEventListener('click',reload,{signal});
  const events=window.OieEvents?.target;
  for(const type of ['message.created','message.updated','message.preview_changed','conversation.history_pruned',
    'conversation.updated','account.removed','account.history_changed','open','history-gap']){
    events?.addEventListener(type,()=>schedule(150),{signal});
  }
  events?.addEventListener('engine-changed',removed,{signal});
  signal.addEventListener('abort',()=>{
    clearTimeout(timer);
    request?.abort();
    media.gallery?.cancel();
    error.hidden=true;
    windowItems=[];
  },{once:true});
  reload();
}
