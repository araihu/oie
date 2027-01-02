const assert = require('node:assert/strict');

// Use the browser's touch pipeline, including pointer capture and cancellation.
module.exports = async function checkGestures({browser,url,scope,photo,thumbnail,until}) {
  const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  await ctx.addInitScript(()=>localStorage.setItem('oie.device.auto-image-downloads.v1','false'));
  const page=await ctx.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const session=await ctx.newCDPSession(page);
  const touch=(type,...points)=>session.send('Input.dispatchTouchEvent',{
    type,touchPoints:points.map(([x,y],id)=>({x,y,id})),
  });
  const doubleTap=async(x,y)=>{
    for(let i=0;i<2;i++){
      await touch('touchStart',[x,y]);
      await touch('touchEnd');
    }
  };
  const viewer=page.locator('#oie-image-viewer');
  const viewport=viewer.locator('gs-media-viewport');
  const opener=scope(page,photo).locator('[data-preview-expand]').first();
  const line=()=>viewport.evaluate(el=>{
    const view=el.getBoundingClientRect(),img=el.firstElementChild.getBoundingClientRect();
    return (view.top+view.height/2-img.top)/img.height;
  });
  const settled=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const small=thumbnail([30,60,90],300,1000);
  let large=thumbnail([32,62,92],1080,3600);
  await page.route('**/ui/media/'+photo.imageHash,route=>route.fulfill({contentType:'image/png',body:small}));
  await page.route('**/ui/media/'+photo.fileHash+'?download=*',async route=>{
    await gate;
    await route.fulfill({contentType:'image/png',body:large});
  });
  try{
    await page.goto(url);
    await opener.scrollIntoViewIfNeeded();
    await opener.tap();
    await until(()=>viewport.evaluate(el=>el.ready&&el.firstElementChild.naturalWidth===300),'tall thumbnail');
    const name=await viewport.getAttribute('aria-label');
    assert(name);
    assert.equal(await viewport.locator('img').getAttribute('aria-hidden'),'true');
    await doubleTap(190,490);
    await until(()=>viewport.evaluate(el=>el.mode==='width'),'double-tap fits width');
    const initial=await line();
    assert(initial>0.52,'read below the center of the screenshot');
    await page.setViewportSize({width:844,height:390});
    await settled();
    assert(Math.abs(await line()-initial)<0.003,'rotation preserves the reading position');
    await viewport.tap();
    await viewer.locator('gs-media-viewer[data-immersive]').waitFor();
    await viewport.tap();
    await viewer.locator('gs-media-viewer:not([data-immersive])').waitFor();
    release();
    await until(()=>viewport.evaluate(el=>el.firstElementChild.naturalWidth===1080),'tall original');
    await settled();
    assert.equal(await viewport.getAttribute('aria-label'),name);
    assert.equal(await viewport.locator('img').getAttribute('aria-hidden'),'true');
    assert(Math.abs(await line()-initial)<0.003,'controls and decode preserve the reading position');
    await doubleTap(420,195);
    await until(()=>viewport.evaluate(el=>el.scale===1),'second double-tap restores fit');
    await touch('touchStart',[360,180],[480,180]);
    await touch('touchMove',[310,180],[530,180]);
    await touch('touchCancel');
    assert(await viewport.evaluate(el=>el.scale>1),'pinch enlarged the image');
    const before=await line();
    await touch('touchStart',[420,240]);
    for(let y=230;y>=150;y-=20)await touch('touchMove',[420,y]);
    await touch('touchEnd');
    await settled();
    assert(await line()>before+0.05,'a new drag pans after a cancelled pinch');
    assert(await viewer.isVisible());
    await page.keyboard.press('Escape');
    await viewer.waitFor({state:'hidden'});
    await page.setViewportSize({width:390,height:844});
    large=thumbnail([45,75,105],3000,1000);
    await opener.tap();
    await until(()=>viewport.evaluate(el=>el.ready&&el.firstElementChild.naturalWidth===3000),'panorama');
    await doubleTap(195,420);
    await until(()=>viewport.evaluate(el=>el.mode==='height'),'panorama fits height');
    const selected=await viewer.locator('gs-media-viewer').getAttribute('data-selected');
    await touch('touchStart',[145,420],[245,420]);
    await touch('touchMove',[105,420],[285,420]);
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[{id:1,x:285,y:420}]});
    await settled();
    const left=()=>viewport.evaluate(el=>el.firstElementChild.getBoundingClientRect().left);
    const x=await left();
    for(let n=125;n<=305;n+=30)await touch('touchMove',[n,420]);
    await touch('touchEnd');
    await settled();
    assert(await left()>x+150,'one finger keeps panning after the other lifts');
    assert.equal(await viewer.locator('gs-media-viewer').getAttribute('data-selected'),selected);
    assert.deepEqual(errors,[]);
  }finally{
    release();
    await ctx.close();
  }
};
