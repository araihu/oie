window.OieRuntime.register('formatting', life => {
  'use strict';
  const key='oie.device.render-markdown.v1';
  let enabled=true,storageDenied=false;
  try {enabled=localStorage.getItem(key)!=='false';}catch{storageDenied=true;enabled=window.OieRuntime.memory.get(key)!==false;}
  function applyPreference(preserve=true) {
    const timeline=preserve&&document.querySelector('#message-timeline');
    const follow=timeline&&timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight<60;
    const anchor=timeline&&!follow&&[...timeline.querySelectorAll('[data-message-id]')].find(el=>el.getBoundingClientRect().bottom>=timeline.getBoundingClientRect().top);
    const top=anchor && anchor.getBoundingClientRect().top;
    document.documentElement.dataset.messageMarkdown=String(enabled);
    for(const input of window.OieRuntime.region('settings').querySelectorAll('[data-render-markdown]'))input.checked=enabled;
    if(storageDenied){const warning=window.OieRuntime.region('settings').querySelector('[data-device-preference-warning]');if(warning)warning.hidden=false;}
    if(!preserve)return;
    life.raf(()=>{if(!timeline)return;if(follow)timeline.scrollTop=timeline.scrollHeight;else if(anchor?.isConnected)timeline.scrollTop+=anchor.getBoundingClientRect().top-top;});
  }
  applyPreference(false);
  life.on(document, 'oie:settings-mounted', () => applyPreference(false));
  life.on(document,'change',event=>{
    if(!event.target.matches('[data-render-markdown]'))return;
    enabled=event.target.checked;window.OieRuntime.memory.set(key,enabled);
    try{localStorage.setItem(key,String(enabled));}catch{storageDenied=true;}
    applyPreference();
  });
  life.on(window,'storage',event=>{if(event.key===key){enabled=event.newValue!=='false';applyPreference();}});
  function copyFallback(original) {
    const previous=document.activeElement,selection=getSelection(),ranges=[];
    if(selection)for(let i=0;i<selection.rangeCount;i++)ranges.push(selection.getRangeAt(i).cloneRange());
    const field=document.createElement('textarea');field.value=original;field.readOnly=true;field.style.cssText='position:fixed;left:-10000px;top:0';
    document.body.append(field);field.focus({preventScroll:true});field.select();
    // The copy event sets a single MIME type, including on insecure HTTP origins
    // where the async Clipboard API is unavailable.
    const copy=event=>{if(event.clipboardData){event.preventDefault();event.clipboardData.setData('text/plain',original);}};
    life.on(field,'copy',copy);
    let copied=false;
    try{copied=document.execCommand('copy');}
    finally{
      field.remove();previous?.focus({preventScroll:true});
      if(selection){selection.removeAllRanges();for(const range of ranges)selection.addRange(range);}
    }
    if(!copied)throw new Error('copy_failed');
  }
  life.on(document,'click',async event=>{
    const button=event.target.closest('[data-copy-original],[id^="copy-message-"],[id^="favorite-copy-"]');if(!button)return;
    event.preventDefault();
    const id=button.id?.startsWith('copy-message-')?button.id.slice(13):button.closest('[data-message-id]')?.dataset.messageId;
    const row=button.closest('[data-favorite-source]')||(id&&document.querySelector(`[data-message-id="${CSS.escape(id)}"][data-message-source]`)),labels=document.querySelector('#oie-formatting-copy')?.dataset || {};
    const status=document.querySelector('#oie-copy-status');
    try {
      const original=JSON.parse(row.dataset.messageSource);
      if(typeof original!=='string')throw new Error('copy_source_missing');
      if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(original);if(life.signal.aborted)return;}catch{if(life.signal.aborted)return;copyFallback(original);}}
      else copyFallback(original);
      if(status)status.textContent=labels.copied || '';
      if(row.hasAttribute('data-favorite-source'))window.dispatchEvent(new CustomEvent('notify',{detail:{kind:'toast',tone:'success',message:labels.copied}}));
      button.dataset.copyState='copied';button.title=labels.copied || '';
      life.timeout(()=>{button.dataset.copyState='';button.title=labels.copy || '';},1800);
    }catch{if(!life.signal.aborted){
      if(status)status.textContent=labels.failed || '';
      if(row?.hasAttribute('data-favorite-source'))window.dispatchEvent(new CustomEvent('notify',{detail:{kind:'toast',tone:'danger',message:labels.failed}}));
    }}
  });
});
