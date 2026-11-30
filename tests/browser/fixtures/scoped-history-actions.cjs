const assert = require('node:assert/strict');

module.exports = async function scopedHistoryActions({open, pageOnce, anchor, messages, aliasTarget, state}) {
  const {context, page} = await open({message:anchor});
  const [starred, unstarred, pending] = messages;
  const previews = [
    {id:starred, initial:'queued', next:'ready', starred:true},
    {id:unstarred, initial:'ready', next:'queued', starred:false},
    {id:pending, initial:'ready', next:'ready', starred:false, pending:true},
  ];
  let release;
  const held=new Promise(resolve=>{release=resolve});
  try {
    await page.evaluate(previews=>{
      const outlet=document.createElement('div');
      for(const preview of previews){
        const item=document.createElement('div');
        item.dataset.sharedItem='';
        item.innerHTML='<div data-preview-kind="link" x-data="{}"></div><div data-shared-actions><button type="button">Refresh</button><button type="button">Star</button></div>';
        const [refresh,star]=item.querySelectorAll('button');
        const link=item.querySelector('[data-preview-kind]');
        link.dataset.previewId=preview.id;
        link.dataset.previewState=preview.initial;
        const actions=item.querySelector('[data-shared-actions]');
        actions.dataset.sharedPreview=preview.id;
        actions.dataset.sharedUrl='https://example.test';
        refresh.id='shared-refresh-'+preview.id;
        refresh.disabled=preview.initial==='queued';
        star.dataset.starMessage=preview.id;
        star.dataset.sharedStar=String(!preview.starred);
        star.setAttribute('aria-pressed',String(!preview.starred));
        // Refresh can use another mounted copy of the same preview.
        if(preview.pending)outlet.append(link.cloneNode());
        outlet.append(item);
      }
      window.Alpine.mutateDom(()=>{
        document.body.append(outlet);
        window.Alpine.initTree(outlet);
      });
      document.dispatchEvent(new CustomEvent('oie:actions-refreshed'));
    },previews);

    await page.route('**/ui/previews/refresh',async route=>{
      await held;
      await route.abort().catch(()=>{});
    });
    const requested=page.waitForRequest('**/ui/previews/refresh');
    const pendingRefresh=page.locator('#shared-refresh-'+pending);
    await pendingRefresh.evaluate(button=>button.click());
    await requested;
    assert(await pendingRefresh.isDisabled());

    const retained=page.locator('#message-timeline > [data-message-id="'+aliasTarget+'"]');
    assert.equal(await retained.getAttribute('data-starred'),'false');
    state.starred.add(starred);
    await page.route('**/ui/timeline?*',async route=>{
      const query=new URL(route.request().url()).searchParams;
      if(query.get('mode')!=='page'||query.get('direction')!=='older'||route.request().headers()['x-oie-timeline-prefetch'])return route.fallback();
      const response=await route.fetch();
      const marker='<div id="live-timeline">';
      const previewData=previews.map(preview=>'<div data-preview-id="'+preview.id+'" data-preview-state="'+preview.next+'"></div>').join('');
      // An alias proof can carry star state for a canonical row retained in place.
      const starData='<div id="oie-star-data" hidden data-known="true">';
      const aliasStar='<div data-star-state data-star-source="'+aliasTarget+'" data-starred="true"></div>';
      const body=(await response.text()).replace(marker,marker+previewData).replace(starData,starData+aliasStar);
      await route.fulfill({response,body});
    });

    const history=await pageOnce(page,'older');
    assert.equal(await retained.getAttribute('data-starred'),'true');
    for(const preview of previews){
      assert(history.ids.includes(preview.id));
      const refresh=page.locator('#shared-refresh-'+preview.id);
      const shared=page.locator('[data-shared-item]').filter({has:refresh});
      const row=page.locator('#message-timeline > [data-message-id="'+preview.id+'"]');
      assert.equal(await shared.locator('[data-preview-id]').getAttribute('data-preview-state'),preview.next);
      assert.equal(await refresh.isDisabled(),!!preview.pending||preview.next==='queued');
      assert.equal(await shared.locator('[data-shared-star]').getAttribute('aria-pressed'),String(preview.starred));
      assert.equal(await row.getAttribute('data-starred'),String(preview.starred));
    }
  } finally {
    release();
    state.starred.delete(starred);
    await context.close();
  }
};
