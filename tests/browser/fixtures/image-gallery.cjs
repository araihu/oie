const assert = require('node:assert/strict');

// Most neighbors exist only in the engine, outside both the timeline and the
// filtered global catalog. The two central images share their source message.
module.exports = async function checkGallery({browser, base, engine, items, state, id, hash, image, tile, preference, until, emit}) {
  const origin = items[0], owner = origin.message;
  const rows = Array.from({length:45}, (_, n) => {
    const value = structuredClone(n===22 ? origin : n===23 ? items[1] : items[2]);
    if (n!==22 && n!==23 && n!==21) {
      value.id = id(5000+n);
      value.message.id = value.preview.messageId = id(6000+n);
      value.preview.id = id(7000+n);
      value.url = value.preview.url = 'https://files.example.test/gallery-'+n+'.png';
      value.fileName = 'gallery-'+n+'.png';
      value.message.originalText = 'Caption '+n+'\n'+value.url;
      value.message.sender.displayName = 'Sender '+n;
    }
    Object.assign(value.preview,{downloadState:'ready',title:value.fileName,imageHash:hash,fileHash:hash,
      fileMimeType:'image/png',fileSize:image.length});
    return value;
  });
  let pending = true, fail = 'around', removed = '', foreign = false, hold;
  const reads = [], downloads = [], originals = [], errors = [];
  state.galleryItems=rows;
  state.gallery = async (u,send) => {
    const q = Object.fromEntries(u.searchParams);
    const at = rows.findIndex(row=>row.preview.id===q.previewId), limit=Number(q.limit);
    reads.push(q);
    const indexing=hold||pending?'pending':'complete';
    if (hold) await hold;
    if (fail===q.direction) { fail=''; return send(503,{status:503}); }
    if (at<0 || q.previewId===removed) return send(404,{status:404,title:'Not found',code:'not_found'});
    const lo=q.direction==='newer'?at+1:Math.max(0,at-limit);
    const hi=q.direction==='older'?at:at+limit+1;
    const page=rows.slice(lo,hi).filter(row=>row.preview.id!==removed);
    // A photo outside the loaded timeline only has a thumbnail until chosen.
    const neighbor=page.indexOf(rows[13]);
    if (neighbor>=0&&!downloads.includes(rows[13].preview.id)) {
      page[neighbor]=structuredClone(rows[13]);
      Object.assign(page[neighbor].preview,{downloadState:'not_downloaded',fileHash:null,fileMimeType:null,fileSize:null});
    }
    if (foreign) page[0]=items[3];
    return send(200,{items:page,hasOlder:lo>0&&q.direction!=='newer',hasNewer:hi<rows.length&&q.direction!=='older',
      indexing:{state:indexing,indexedMessages:indexing==='pending'?50:60,totalMessages:60}});
  };
  const ctx = await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
  await ctx.addInitScript(key=>localStorage.setItem(key,'false'),preference);
  const page=await ctx.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',r=>{
    const u=new URL(r.url());
    if (u.pathname.startsWith('/ui/media/')&&u.searchParams.has('download')) originals.push(u.searchParams.get('download'));
    if (u.pathname==='/ui/previews/download') downloads.push(new URLSearchParams(r.postData()).get('previewId'));
  });
  const viewer=page.locator('#oie-image-viewer');
  const media=viewer.locator('gs-media-viewer');
  const viewport=media.locator('gs-media-viewport');
  const selected=async row=>until(async()=>await media.getAttribute('data-selected')===row.preview.id,'selected '+row.fileName);
  const button=name=>media.locator('[data-viewer-action='+name+']');
  const thumb=row=>media.locator('[data-viewer-key="'+row.preview.id+'"]');
  const opener=tile(page,0).locator('[data-preview-expand]').first();
  const signal=()=>page.evaluate(()=>window.OieEvents.target.dispatchEvent(new CustomEvent('history-gap')));
  try {
    const url=base+'/?section=media&lang=en&theme=dark';
    await page.goto(url);
    await opener.waitFor();
    assert.equal(reads.length,0);
    await opener.tap();
    await viewer.locator('[data-gallery-retry]').tap();
    await thumb(origin).waitFor();
    await selected(origin);
    assert.equal(await media.locator('[data-viewer-key]').count(),17);
    assert.equal(await media.locator('[data-viewer-position]').isVisible(),false);
    await until(()=>originals.length>0,'original request');
    assert.deepEqual(downloads,[origin.preview.id]);
    assert.equal(originals.length,1);
    const originalThumb=await thumb(origin).elementHandle();
    pending=false;
    await until(()=>media.evaluate(el=>!el.hasAttribute("data-partial")),"index complete");
    assert(await originalThumb.evaluate(el=>el.isConnected),'index status alone keeps the strip');
    const before=reads.length;
    await page.evaluate(({accountId,conversationId})=>{
      const send=(type,value)=>window.OieEvents.target.dispatchEvent(
        new CustomEvent(type,{detail:{data:JSON.stringify(value)}}));
      send('message.preview_changed',{preview:{accountId,conversationId}});
      send('conversation.history_pruned',{historyPruned:{conversationId}});
      send('account.history_changed',{history:{accountId:conversationId}});
    },{accountId:owner.accountId,conversationId:items[3].message.conversationId});
    await page.waitForTimeout(350);
    assert.equal(reads.length,before,'other accounts and conversations do not refresh this gallery');

    // One in-flight read and one catch-up read for a burst of live events.
    let release;
    hold=new Promise(resolve=>{release=resolve});
    await signal();
    await until(()=>reads.length===before+1,'started revalidation');
    await signal();
    await signal();
    await page.waitForTimeout(350);
    assert.equal(reads.length,before+1,'no parallel or superseded reads');
    hold=null;
    release();
    await until(()=>reads.length===before+2,'caught up after pending read');
    await until(()=>media.evaluate(el=>!el.hasAttribute('data-partial')),'catch-up read finished');
    assert(await originalThumb.evaluate(el=>el.isConnected),'stable keys retain thumbnail nodes');
    await viewport.focus();
    await page.keyboard.press('ArrowRight');
    await selected(rows[23]);
    await page.keyboard.press('ArrowLeft');
    await selected(origin);
    await thumb(rows[14]).tap();
    await selected(rows[14]);
    await until(()=>viewport.locator('img').evaluate(img=>img.src.startsWith('blob:')),'selected original');
    fail='older';
    await button('previous').tap();
    await button('retry').waitFor();
    await selected(rows[14]);
    await button('retry').tap();
    await selected(rows[13]);
    await until(()=>viewport.locator('img').evaluate(img=>img.src.startsWith('blob:')),'offscreen original');
    assert.equal(downloads.filter(id=>id===rows[13].preview.id).length,1);
    assert.equal(await media.locator('.oie-viewer-sender strong').textContent(),'Sender 13');
    assert.equal(await media.locator('[data-viewer-caption]').textContent(),'Caption 13');
    assert.equal(await viewport.getAttribute('aria-label'),rows[13].fileName);
    assert.equal(await viewport.locator('img').getAttribute('aria-hidden'),'true');
    await thumb(rows[30]).tap();
    await selected(rows[30]);
    await until(()=>viewport.locator('img').evaluate(img=>img.src.startsWith('blob:')),'opposite edge original');
    fail='newer';
    await button('next').tap();
    await button('retry').tap();
    await selected(rows[31]);
    assert(await media.locator('[data-viewer-key]').count()<=25);
    assert.deepEqual(reads.slice(-4).map(q=>q.direction),['older','older','newer','newer']);
    assert(reads.every(q=>q.engineId===engine&&q.conversationId===owner.conversationId&&q.accountId===owner.accountId&&q.limit==='8'));
    await button('close').tap();
    await until(()=>opener.evaluate(el=>document.activeElement===el),'restore original gallery trigger');
    assert.equal(page.url(),url);
    await opener.tap();
    await thumb(origin).waitFor();
    await thumb(rows[21]).tap();
    await selected(rows[21]);
    await media.locator('[data-viewer-more]').tap();
    await viewer.locator('[data-image-action=source]').tap();
    await page.waitForURL(u=>u.searchParams.get('message')===rows[21].message.id);
    await page.goto(url);
    await opener.tap();
    await thumb(origin).waitFor();
    const active=rows[20];
    await thumb(active).tap();
    await selected(active);
    const arrival=structuredClone(rows[0]);
    arrival.id=id(9900);
    arrival.message.id=arrival.preview.messageId=id(9901);
    arrival.preview.id=id(9902);
    arrival.url=arrival.preview.url='https://files.example.test/new.png';
    rows.splice(21,0,arrival);
    await viewport.focus();
    await page.keyboard.press('+');
    const scale=await viewport.evaluate(el=>el.scale);
    assert(scale>1);
    emit('message.created',{message:arrival.message});
    await thumb(arrival).waitFor();
    assert.equal(await viewport.evaluate(el=>el.scale),scale,'arrival preserves zoom');
    await selected(active);
    // Removal of an opener or other neighbor must not dismiss the active image.
    removed=origin.preview.id;
    await signal();
    await thumb(origin).waitFor({state:'detached'});
    await selected(active);
    foreign=true;
    await signal();
    await viewer.locator('[data-gallery-retry]').waitFor();
    assert.equal(await thumb(items[3]).count(),0);
    foreign=false;
    removed=active.preview.id;
    await signal();
    await viewer.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
  } finally {
    delete state.gallery;
    delete state.galleryItems;
    await ctx.close();
  }
};
