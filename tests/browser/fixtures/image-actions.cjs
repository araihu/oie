const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {devices} = require('playwright');

module.exports = async function checkImageActions({browser, url, scope, photo, gif, original, animated}) {
  const context = await browser.newContext({...devices['iPhone 13'], reducedMotion:'reduce'});
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('oie.device.auto-image-downloads.v1','false');
    const checked = new WeakSet();
    window.actions = {shared:[], copied:[], saved:[], shareError:'AbortError'};
    Object.defineProperties(navigator, {
      canShare:{value:({files}) => {
        if (files?.length !== 1 || !(files[0] instanceof File) || !files[0].size) return false;
        checked.add(files[0]);
        return true;
      }},
      share:{value:async ({files:[file]}) => {
        const gesture = navigator.userActivation.isActive;
        actions.shared.push({name:file.name, type:file.type, gesture, checked:checked.has(file),
          bytes:Array.from(new Uint8Array(await file.arrayBuffer()))});
        if (actions.hold) await new Promise(resolve => { actions.finish = resolve; });
        if (actions.shareError) throw new DOMException('Share failed', actions.shareError);
      }},
      clipboard:{configurable:true, value:{async write([item]) {
        if (actions.denyCopy) throw new DOMException('Copy failed', 'NotAllowedError');
        const png = await item.getType('image/png');
        actions.copied.push(Array.from(new Uint8Array(await png.arrayBuffer())));
      }}},
    });
  });
  const viewer = page.locator('#oie-image-viewer');
  const viewport = viewer.locator('gs-media-viewport');
  const menu = viewer.locator('[data-viewer-more]');
  const action = name => viewer.locator('[data-image-action="'+name+'"]');
  const status = text => viewer.locator('[data-image-action-status]').filter({hasText:text}).waitFor();
  const open = async p => {
    await scope(page,p).locator('[data-preview-expand]').first().tap();
    await menu.tap();
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await action('save').waitFor({state:'hidden'});
    assert(await viewer.isVisible());
    await viewer.locator('[data-viewer-action=close]').tap();
    await viewer.waitFor({state:'hidden'});
  };
  let release, reads = 0;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/ui/media/'+photo.fileHash+'?download=*', async route => {
    reads++;
    await gate;
    await route.continue();
  });
  try {
    await page.goto(url);
    await open(photo);
    await status('Preparing image…');
    assert(await action('save').isDisabled());
    assert(await action('copy').isDisabled());
    assert(await action('share').isHidden());
    release();
    await action('share').waitFor();
    assert.equal(await page.evaluate(() => actions.shared.length),0);
    await page.keyboard.press('Escape');
    await viewport.focus();
    await page.keyboard.press('+');
    const zoom = await viewport.evaluate(el => el.scale);
    assert(zoom > 1);
    await menu.tap();
    await action('share').tap();
    await status('Sharing cancelled.');
    assert.equal(await viewport.evaluate(el => el.scale),zoom);
    assert.deepEqual(await page.evaluate(() => actions.shared[0]), {
      name:photo.title, type:'image/png', gesture:true, checked:true, bytes:[...original],
    });
    await page.evaluate(() => { actions.shareError = 'NotAllowedError'; });
    await action('share').tap();
    await status('Could not share the image. Try saving the original.');
    await action('copy').tap();
    await viewer.getByRole('alert').filter({hasText:'Image copied.'}).waitFor();
    assert.deepEqual(await page.evaluate(() => actions.copied[0]),[...original]);
    await action('copy').waitFor({state:'hidden'});
    await menu.tap();
    await page.evaluate(() => { actions.denyCopy = true; });
    await action('copy').tap();
    await status('Could not copy the image. Try saving the original.');
    const download = page.waitForEvent('download');
    await action('save').tap();
    const file = await download;
    assert.equal(file.suggestedFilename(),photo.title);
    assert.deepEqual(await readFile(await file.path()),original);
    assert.equal(reads,1);
    assert.equal(await page.locator('dialog[open]').count(),1);
    assert.equal(await page.locator('#oie-file-viewer[open]').count(),0);
    assert.equal(await viewport.evaluate(el => el.scale),zoom);

    // A late native completion belongs only to the selection that initiated it.
    await page.evaluate(() => { actions.hold = true; actions.denyCopy = false; });
    await action('share').waitFor({state:'hidden'});
    await menu.tap();
    await action('share').tap();
    await page.waitForFunction(() => !!actions.finish);
    const oldURL = await viewport.locator('img').getAttribute('src');
    await close();
    await open(gif);
    await action('share').waitFor();
    await page.evaluate(() => { actions.hold = false; actions.finish(); });
    assert.equal(await page.evaluate(url => fetch(url).then(()=>true,()=>false),oldURL),false);
    assert.equal(await viewer.locator('[data-image-action-status]').textContent(),'');
    assert.equal(await page.evaluate(() => actions.shared.length),3);
    await page.evaluate(() => { actions.shareError = ''; });
    await action('share').tap();
    await page.waitForFunction(() => actions.shared.length === 4);
    assert.deepEqual(await page.evaluate(() => actions.shared.at(-1).bytes),[...animated]);
    await action('copy').tap();
    await viewer.getByRole('alert').filter({hasText:'Image copied.'}).waitFor();
    assert.deepEqual(await page.evaluate(() => actions.copied.at(-1).slice(0,8)),[...original.slice(0,8)]);
    await viewer.locator('[data-viewer-action=close]').tap();
    await viewer.waitFor({state:'hidden'});

    assert.deepEqual(errors,[]);
  } finally {
    release();
    await context.close();
  }

  // The desktop bridge accepts a scoped attachment path, never a blob URL.
  const desktop = await browser.newPage();
  try {
    desktop.on('pageerror', error => errors.push(error.message));
    await desktop.addInitScript(() => {
      localStorage.setItem('oie.device.auto-image-downloads.v1','false');
      window.saved = [];
      Object.defineProperties(navigator, {
        canShare:{value:() => false}, share:{value:() => { throw Error('unsupported'); }},
        clipboard:{value:undefined},
      });
      window.OieDesktop = {saveFile:async (path,name) => saved.push({path,name}) > 1};
    });
    await desktop.goto(url);
    await scope(desktop,photo).locator('[data-preview-expand]').first().click();
    const dialog = desktop.locator('#oie-image-viewer');
    await dialog.locator('[data-viewer-more]').click();
    const save = dialog.locator('[data-image-action=save]');
    await save.click();
    await dialog.getByText('Save cancelled.',{exact:true}).waitFor();
    assert(await dialog.locator('[data-image-action=share]').isHidden());
    assert(await dialog.locator('[data-image-action=copy]').isHidden());
    await save.click();
    await dialog.getByText('Image saved.',{exact:true}).waitFor();
    const expected = {path:'/ui/media/'+photo.fileHash+'?download='+encodeURIComponent(photo.title), name:photo.title};
    assert.deepEqual(await desktop.evaluate(() => saved),[expected,expected]);
    assert.deepEqual(errors,[]);
  } finally {
    await desktop.close();
  }
};
