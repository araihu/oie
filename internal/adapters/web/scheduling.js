window.OieRuntime.register('scheduling', life => {
  'use strict';
  const errorToast = message => window.dispatchEvent(new CustomEvent('notify', {detail: {kind: 'toast', tone: 'danger', message}}));
  const qualityKey = 'oie.device.media-quality.v1';
  function preferredQuality() {
    try {
      const value = localStorage.getItem(qualityKey);
      return value === 'HD' || value === 'OG' ? value : 'SD';
    } catch { return 'SD'; }
  }
  function syncQuality() {
    const control = window.OieRuntime.region('settings').querySelector('[data-media-default]');
    if (!control) return;
    control.value = preferredQuality();
    control.dispatchEvent(new Event('input', {bubbles: true}));
  }
  syncQuality();
  life.on(document, 'oie:settings-mounted', syncQuality);
  life.on(document, 'change', event => {
    if (!event.target.matches('[data-media-default]')) return;
    try { localStorage.setItem(qualityKey, event.target.value); } catch { /* Storage unavailable. */ }
  });
  const filter = document.querySelector('[data-schedule-filter]');
  if (filter) {
    const id = 'schedule-conversation';
    const name = 'scheduleConversation';
    const selectionKey = values => JSON.stringify([...values].sort());
    let committed = new FormData(filter).getAll(name);
    let request;
    life.cleanup(() => request?.abort());
    async function updateAgenda(url, values, form) {
      const mutation = !!form;
      const previousURL = location.href;
      const rowID = form?.closest('[data-scheduled-row]')?.dataset.scheduledRow;
      const results = document.getElementById('scheduled-results');
      request?.abort();
      if (!results || (!mutation && selectionKey(values) === selectionKey(committed))) {
        request = null;
        results?.removeAttribute('aria-busy');
        if (results) results.inert = false;
        return;
      }
      const controller = new AbortController();
      request = controller;
      results.setAttribute('aria-busy', 'true');
      results.inert = true;
      const timeout = life.timeout(() => controller.abort(), 10000);
      try {
        const response = await life.fetch(url, {cache: 'no-store', signal: controller.signal, headers:{'HX-Request':'true','X-Oie-Fragment':'scheduled'}});
        if (!response.ok) throw Error('schedule filter');
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        const next = page.getElementById('scheduled-results');
        if (request !== controller || life.signal.aborted || !results.isConnected || location.href !== previousURL) return;
        if (!next || next.dataset.engineId !== document.body.dataset.engineId) throw Error('schedule scope');
        const replacement = document.importNode(next, true);
        const workspace = document.getElementById('workspace'), top = workspace.scrollTop;
        window.OieTime.localize(replacement);
        const replace = () => {
          window.Alpine?.destroyTree(results);
          results.replaceWith(replacement);
          window.Alpine?.initTree(replacement);
        };
        if (window.Alpine?.mutateDom) window.Alpine.mutateDom(replace); else replace();
        workspace.scrollTop = top;
        if (!mutation) {
          committed = values;
          window.OieNavigation.addressSearch(url, true);
        } else if (rowID) {
          const rows = [...replacement.querySelectorAll('[data-scheduled-row]')];
          const oldRows = [...results.querySelectorAll('[data-scheduled-row]')];
          const nextRow = rows.find(row => row.dataset.scheduledRow === rowID) || rows[Math.min(rows.length - 1, oldRows.findIndex(row => row.dataset.scheduledRow === rowID))];
          (nextRow?.querySelector('[data-schedule-actions-trigger], .oie-agenda-chat') || filter.querySelector('[data-agenda-filter-control]'))?.focus({preventScroll:true});
        }
        document.dispatchEvent(new Event('oie:navigation-upgrade'));
      } catch {
        if (request !== controller || life.signal.aborted) return;
        request = null;
        if (mutation) document.dispatchEvent(new Event('oie:refresh-request'));
        if (!mutation) document.getElementById(id)?.dispatchEvent(new CustomEvent('combobox:load', {bubbles:true,detail:{id,values:committed}}));
        window.dispatchEvent(new CustomEvent('notify', {detail: {kind: 'toast', tone: 'danger', message: filter.dataset.filterUnavailable}}));
      } finally {
        clearTimeout(timeout);
        if (request === controller) request = null;
        if (!request) {
          results.removeAttribute('aria-busy');
          results.inert = false;
        }
      }
    }
    life.on(filter, 'combobox:change', ({detail}) => {
      if (detail?.id !== id) return;
      const values = [...detail.values].sort();
      const url = new URL(location.href);
      url.searchParams.delete('scheduleCursor');
      url.searchParams.delete(name);
      for (const value of values) url.searchParams.append(name, value);
      void updateAgenda(url, values);
    });
    life.on(document, 'oie:agenda-options', ({detail}) => {
      const picker = filter.querySelector('[data-combobox]');
      const options = [...detail.querySelectorAll('option')].map(node => ({value:node.value, label:node.textContent}));
      const rows = picker.querySelectorAll('[data-combobox-option]');
      if (rows.length === options.length && options.every((option, i) =>
        option.value === rows[i].dataset.value && option.label === rows[i].querySelector('[data-combobox-option-label]').textContent)) return;
      const focused = document.activeElement?.closest('[data-combobox-option]');
      const list = picker.querySelector('[role=listbox]');
      const top = list.scrollTop;
      picker.dispatchEvent(new CustomEvent('combobox:load', {bubbles:true, detail:{id, options}}));
      list.scrollTop = top;
      if (focused && !focused.isConnected) {
        (picker.querySelector('[data-combobox-option]:not([hidden])[data-value="' + CSS.escape(focused.dataset.value) + '"]') ||
          picker.querySelector('[data-combobox-search]')).focus({preventScroll:true});
      }
    });
    life.on(document,'oie:agenda-refresh',event=>void updateAgenda(new URL(location.href),committed,event.detail.form));
    life.on(document,'oie:agenda-settled',event=>{
      request?.abort();
      committed = new URLSearchParams(location.search).getAll(name);
      document.getElementById(id)?.dispatchEvent(new CustomEvent('combobox:load',{bubbles:true,detail:{id,values:committed}}));
      window.OieTime.localize(event.detail.root);
      if(event.detail.source?.matches('[data-agenda-next]')){
        const row=event.detail.root.querySelector('[data-scheduled-row] a');
        row?.focus({preventScroll:true});
        document.getElementById('workspace').scrollTop=0;
      }
    });
  }
  const drawerSlot = document.querySelector('[data-chat-slot="schedules"]');
  let drawer;
  const drawerID = 'conversation-schedules';
  let drawerEditRequest;
  // Mount during capture so the drawer can receive the same open event.
  if (drawerSlot) life.on(window, 'drawer:open', event => {
    if (drawer || event.detail?.id !== drawerID) return;
    drawer = window.OieRuntime.mountChatControl(drawerSlot)?.querySelector('[data-conversation-schedules]');
    if (drawer) bindDrawer();
  }, {capture:true});
  function bindDrawer() {
    const conversationId = drawer.dataset.conversationSchedules;
    const engineId = document.body.dataset.engineId;
    const results = drawer.querySelector('[data-conversation-schedules-results]');
    const status = drawer.querySelector('[data-conversation-schedules-status]');
    const retry = drawer.querySelector('[data-conversation-schedules-retry]');
    const more = drawer.querySelector('[data-conversation-schedules-more]');
    let request, open = false, nextCursor = '', failedCursor = '', loadedPages = 0, retryRefresh = false;
    let drawerGeneration = 0;
    const stop = () => {
      request?.abort();
      request = null;
      results.removeAttribute('aria-busy');
    };
    life.cleanup(stop);
    async function fetchConversationSchedules(cursor, signal) {
      const query = new URLSearchParams({engineId, conversationId, lang: document.documentElement.lang});
      if (cursor) query.set('cursor', cursor);
      const response = await life.fetch('/ui/scheduling/conversation?' + query, {signal});
      if (!response.ok) throw Error('conversation schedules');
      const html = new DOMParser().parseFromString(await response.text(), 'text/html');
      const page = html.querySelector('[data-conversation-schedule-page]');
      if (page?.dataset.engineId !== engineId || page.dataset.conversationId !== conversationId) throw Error('conversation scope');
      for (const link of page.querySelectorAll('[data-conversation-schedule-edit]')) {
        const url = new URL(location.href);
        url.searchParams.set('chat', conversationId);
        url.searchParams.set('editSchedule', link.dataset.conversationScheduleEdit);
        url.searchParams.delete('inbox');
        url.searchParams.delete('open');
        link.href = url.pathname + url.search;
      }
      return page;
    }
    function appendScheduleRows(list, page) {
      const nextList = page.querySelector('[data-schedule-agenda]');
      if (!list || !nextList) return;
      const seen = new Set([...list.children].map(row => row.dataset.scheduledRow));
      for (const row of [...nextList.children]) {
        if (seen.has(row.dataset.scheduledRow)) continue;
        list.append(row);
        seen.add(row.dataset.scheduledRow);
      }
    }
    async function loadConversationSchedules(cursor = '', refresh = false) {
      if (request) return;
      const controller = new AbortController();
      request = controller;
      results.setAttribute('aria-busy', 'true');
      status.textContent = drawer.dataset.loading;
      status.hidden = refresh;
      try {
        const first = await fetchConversationSchedules(cursor, controller.signal);
        const pages = [first];
        while (refresh && pages.length < loadedPages && pages.at(-1).dataset.nextCursor) {
          pages.push(await fetchConversationSchedules(pages.at(-1).dataset.nextCursor, controller.signal));
        }
        if (request !== controller || life.signal.aborted) return;
        const focused = document.activeElement;
        const focusedRow = focused?.closest('[data-scheduled-row]');
        const rowIndex = [...results.querySelectorAll('[data-scheduled-row]')].indexOf(focusedRow);
        if (cursor) {
          appendScheduleRows(results.querySelector('[data-schedule-agenda]'), first);
          loadedPages++;
        } else {
          const list = first.querySelector('[data-schedule-agenda]');
          for (const page of pages.slice(1)) appendScheduleRows(list, page);
          results.replaceChildren(...first.children);
          loadedPages = pages.length;
        }
        window.OieTime.localize(results);
        document.dispatchEvent(new Event('oie:navigation-upgrade'));
        nextCursor = pages.at(-1).dataset.nextCursor || '';
        if (rowIndex >= 0 && !focused.isConnected) {
          const rows = [...results.querySelectorAll('[data-scheduled-row]')];
          const same = rows.find(row => row.dataset.scheduledRow === focusedRow.dataset.scheduledRow);
          const nearby = rows[Math.min(rowIndex, rows.length - 1)];
          const command = focused.dataset.conversationScheduleCommand;
          const selector = command ? `[data-conversation-schedule-command="${CSS.escape(command)}"]` :
            `a[href="${CSS.escape(focused.getAttribute('href') || '')}"]`;
          (same?.querySelector(selector) || (same || nearby)?.querySelector('[data-conversation-schedule-edit]') || drawer.querySelector('a')).focus({preventScroll: true});
        } else if ((!nextCursor && document.activeElement === more) || document.activeElement === retry) {
          results.tabIndex = -1;
          results.focus({preventScroll: true});
        }
        retry.hidden = true;
        more.hidden = !nextCursor;
        status.hidden = true;
      } catch {
        if (request !== controller || life.signal.aborted) return;
        failedCursor = cursor;
        retryRefresh = refresh;
        status.textContent = drawer.dataset.unavailable;
        status.hidden = false;
        more.hidden = true;
        retry.hidden = false;
        if (document.activeElement === document.body) retry.focus({preventScroll: true});
      } finally {
        if (request === controller) stop();
      }
    }
    life.on(window, 'drawer:open', event => {
      if (event.detail?.id !== drawerID) return;
      drawerGeneration++;
      open = true;
      stop();
      drawerEditRequest?.request.abort();
      results.replaceChildren();
      loadedPages = 0;
      retry.hidden = true;
      more.hidden = true;
      loadConversationSchedules();
    });
    for (const name of ['drawer:close', 'drawer:close-request']) {
      life.on(window, name, event => {
        if (event.detail?.id !== drawerID) return;
        const closingGeneration = drawerGeneration;
        const closingRequest = request;
        const closingEdit = drawerEditRequest;
        life.raf(() => {
          if (event.defaultPrevented || closingGeneration !== drawerGeneration) return;
          open = false;
          if (request === closingRequest) stop();
          if (closingEdit && drawerEditRequest === closingEdit) closingEdit.request.abort();
        });
      });
    }
    life.on(retry, 'click', () => loadConversationSchedules(failedCursor, retryRefresh));
    life.on(more, 'click', () => { if (nextCursor) loadConversationSchedules(nextCursor); });
    life.on(drawer, 'click', event => {
      const trigger = event.target.closest('[data-conversation-schedule-command]');
      if (trigger) runScheduleAction(trigger.closest('[data-scheduled-row]'), trigger.dataset.conversationScheduleCommand, trigger);
    });
    life.on(drawer, 'oie:schedule-refresh', () => {
      if (!open) return;
      stop();
      loadConversationSchedules('', true);
    });
    life.on(document, 'htmx:before:request', event => {
      const ctx = event.detail.ctx;
      const link = ctx.sourceElement?.closest('[data-conversation-schedule-edit]');
      if (!drawer.contains(link)) return;
      const editBlocked = snapshot().editBlocked !== false;
      if (!open || request || drawerEditRequest || results.querySelector('form[data-busy="true"]') || editBlocked) {
        event.preventDefault();
        if (editBlocked) errorToast(drawer.dataset.editUnavailable);
        return;
      }
      drawerEditRequest = ctx;
      link.setAttribute('aria-busy', 'true');
    }, {capture: true});
    life.on(document, 'htmx:after:request', event => {
      const ctx = event.detail.ctx;
      if (ctx !== drawerEditRequest) return;
      if (!open) { event.preventDefault(); return; }
      const page = new DOMParser().parseFromString(ctx.text || '', 'text/html');
      const root = page.getElementById('schedule-editor');
      const editor = root?.querySelector('input[name="messageId"]');
      if (ctx.response?.status !== 200 || root?.dataset.engineId !== engineId || root.dataset.conversationId !== conversationId ||
          editor?.value !== ctx.sourceElement.dataset.conversationScheduleEdit || snapshot().editBlocked !== false) {
        event.preventDefault();
        errorToast(drawer.dataset.editUnavailable);
      }
    }, {capture: true});
    life.on(document, 'htmx:finally:request', ({detail: {ctx}}) => {
      if (ctx !== drawerEditRequest) return;
      ctx.sourceElement.removeAttribute('aria-busy');
      drawerEditRequest = null;
    }, {capture: true});
  }
  const scheduleSlot = document.querySelector('[data-chat-slot="schedule"]');
  let dialog = document.querySelector('[data-schedule-dialog]');
  if (!dialog && !scheduleSlot) return;
  const composer = document.querySelector('[data-schedule-composer]');
  const picker = composer?.querySelector('[data-attachment-picker]');
  const attachments = composer?.querySelector('[data-composer-attachments]');
  let localTime, offsets, title, error, previewText, previewTime, previewFiles, quote, submit;
  let activeForm, reviewedComposition, reviewZone, agendaReturnFocus, files = [], locked = false;
  const data = document.body.dataset;

  function wallTime(date) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: reviewZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
    const values = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day + 'T' + values.hour + ':' + values.minute;
  }

  function instants(value) {
    const utc = Date.parse(value + 'Z');
    if (!Number.isFinite(utc)) return [];
    const candidates = new Set();
    // Sample both sides of an offset transition. Round-tripping rejects gaps
    // and preserves both instants during a repeated local hour.
    for (const hours of [-36, 0, 36]) {
      const sample = utc + hours * 3600000;
      const offset = Date.parse(wallTime(new Date(sample)) + 'Z') - sample;
      const candidate = utc - offset;
      if (wallTime(new Date(candidate)) === value && candidate > Date.now()) candidates.add(candidate);
    }
    return [...candidates].sort((a, b) => a - b);
  }

  function updateTime() {
    const candidates = instants(localTime.value);
    const previous = offsets.value;
    offsets.replaceChildren();
    offsets.hidden = candidates.length < 2;
    if (!offsets.hidden) {
      offsets.add(new Option(dialog.dataset.timeAmbiguous, ''));
      for (const instant of candidates) {
        const date = new Date(instant);
        const label = window.OieTime.format(date, {hour: 'numeric', minute: 'numeric', timeZone: reviewZone, timeZoneName: 'shortOffset'});
        offsets.add(new Option(label, String(instant)));
      }
      offsets.value = candidates.includes(Number(previous)) ? previous : '';
    }
    const selected = candidates.length === 1 ? candidates[0] : Number(offsets.value);
    previewTime.textContent = selected ? window.OieTime.format(new Date(selected), {hour: 'numeric', minute: '2-digit', timeZone: reviewZone}) : '';
    return selected;
  }

  function fileURL(id, download = false) {
    const query = new URLSearchParams({engineId: data.engineId, conversationId: data.conversationId, attachmentId: id});
    if (download) query.set('download', '1');
    return '/ui/scheduling/file?' + query;
  }

  function attachmentLink(href, name, thumbnail) {
    const link = document.createElement('a');
    link.href = href;
    link.download = name;
    if (thumbnail) {
      const img = document.createElement('img');
      img.src = thumbnail;
      img.alt = name;
      img.width = 224;
      img.height = 128;
      link.append(img);
      link.setAttribute('aria-label', name);
    }
    link.append(name);
    return link;
  }

  function fileLink(file, preview) {
    return attachmentLink(fileURL(file.id, true), file.fileName, preview && raster(file.mediaType) ? fileURL(file.id) : '');
  }

  function snapshot() {
    const detail = {blocked: true};
    composer?.dispatchEvent(new CustomEvent('oie:schedule-snapshot', {detail}));
    return detail;
  }

  function newID() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    let ms = Date.now();
    for (let i = 5; i >= 0; i--) { bytes[i] = ms % 256; ms = Math.floor(ms / 256); }
    bytes[6] = (bytes[6] & 15) | 112;
    bytes[8] = (bytes[8] & 63) | 128;
    const raw = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [raw.slice(0, 8), raw.slice(8, 12), raw.slice(12, 16), raw.slice(16, 20), raw.slice(20)].join('-');
  }

  const chat = composer?.closest('.oie-chat-pane');
  const input = composer?.elements.namedItem('originalText');
  const csrf = document.querySelector('meta[name="oie-csrf"]')?.content || '';
  const available = () => composer.dataset.attachmentAllowed === 'true';
  const raster = type => ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(type);

  if (attachments) {
    const labels = attachments.dataset;
    const items = attachments.querySelector('[data-attachment-items]');
    const status = attachments.querySelector('[data-attachment-status]');
    const template = attachments.querySelector('template');
    const menu = composer.querySelector('#composer-split-menu');
    const menuTrigger = menu.querySelector('[data-popover-trigger] button');
    const scheduleAction = menu.querySelector('#composer-schedule-new');
    const attachmentActions = menu.querySelectorAll('#composer-attach-image, #composer-attach-media, #composer-attach-file');
    const qualitySlot = composer.querySelector('[data-chat-slot="quality"]');
    let mediaChoice;
    const pending = new Map();
    const videos = new Map();
    const videoSlot = attachments.querySelector('[data-chat-slot="video"]');
    let playerDialog, player, playbackError;
    const videoPreviewBudget = 20 * 1024 * 1024;
    const submittedRecordingKey = 'submitted-recording:' + data.engineId + ':' + data.conversationId;
    const runtimeMemory = window.OieRuntime.memory;
    let currentVideo, playerURL, previewing;
    const selectionOrder = new Map();
    let sequence = 0;
    let dragDepth = 0;
    let uploading = false;
    let nativeSelection = null;
    const primary = composer.querySelector('#composer-send');
    const recordIcon = primary.querySelector('[data-record-audio-icon]');
    const stopIcon = primary.querySelector('[data-stop-audio-icon]');
    const recordPanel = composer.querySelector('[data-record-audio]');
    const recordStatus = recordPanel.querySelector('[data-record-audio-status]');
    const recordWave = recordPanel.querySelector('[data-record-audio-wave]');
    let recordMedia = recordPanel.querySelector('audio');
    const recordTime = recordPanel.querySelector('time');
    const recordRemove = recordPanel.querySelector('[data-record-audio-remove]');
    const recordPlay = recordPanel.querySelector('[data-record-audio-play]');
    const recordRetry = recordPanel.querySelector('[data-record-audio-retry]');
    const qualityLabel = qualitySlot.dataset.qualityLabel;
    const recordLabel = recordPanel.dataset.recordLabel;
    const stopLabel = recordPanel.dataset.stopLabel;
    const sendLabel = document.getElementById('oie-live-copy').dataset.send;
    const audioFormats = [
      ['audio/webm;codecs=opus', 'weba'],
      ['audio/mp4', 'm4a'],
      ['audio/ogg;codecs=opus', 'ogg'],
    ];
    const audioFormat = navigator.mediaDevices?.getUserMedia &&
      audioFormats.find(([type]) => window.MediaRecorder?.isTypeSupported(type));
    let recording, audioPreview, recordingModules;
    const recordingDraft = () => [...pending.values(), ...files].find(file => file.recordedAudio);
    const initialDraft = snapshot();
    files = initialDraft.files || [];
    locked = initialDraft.locked;
    let editingSent = initialDraft.editingSent;

    function renderFiles() {
      const active = document.activeElement;
      const focused = active?.closest('[data-draft-attachment]');
      const action = ['data-file-download', 'data-draft-video-play', 'data-retry-attachment', 'data-remove-attachment']
        .find(attribute => active?.hasAttribute(attribute));
      items.replaceChildren();
      const order = file => selectionOrder.get(file.id) || 0;
      const display = [...files, ...pending.values()].filter(file => !file.recordedAudio)
        .sort((a,b) => order(a) - order(b));
      attachments.hidden = !display.length;
      renderAudio();
      for (const file of display) {
        const row = template.content.firstElementChild.cloneNode(true);
        row.dataset.draftAttachment = file.id;
        const name = row.querySelector('[data-file-name]');
        name.textContent = file.fileName;
        name.title = file.fileName;
        if (!file.file) {
          const download = row.querySelector('[data-file-download]');
          download.href = fileURL(file.id, true);
          download.download = download.textContent = file.fileName;
          download.title = file.fileName;
          download.hidden = false;
          name.hidden = true;
        }
        const thumbnail = row.querySelector('[data-draft-thumbnail]');
        const draftVideo = videos.get(file.id);
        if (draftVideo) {
          row.dataset.draftVideo = '';
          const play = row.querySelector('[data-draft-video-play]');
          play.hidden = false;
          play.setAttribute('aria-label', labels.videoPlayLabel + ' · ' + file.fileName);
          play.title = labels.videoPlayLabel;
        }
        const source = draftVideo?.poster || (file.file ? file.thumbnail : raster(file.mediaType) ? fileURL(file.id) : '');
        if (source) {
          thumbnail.src = source;
          thumbnail.hidden = false;
        }
        const state = row.querySelector('[data-file-state]');
        if (file.file) {
          state.textContent = file.failed ? labels.failed : labels.preparing;
          state.hidden = false;
        }
        const retry = row.querySelector('[data-retry-attachment]');
        retry.hidden = !file.failed;
        retry.setAttribute('aria-label', labels.retry + ' · ' + file.fileName);
        row.querySelector('[data-remove-attachment]').setAttribute('aria-label', labels.removeLabel + ' · ' + file.fileName);
        items.append(row);
      }
      if (focused && !focused.isConnected) {
        const row = items.querySelector('[data-draft-attachment="' + CSS.escape(focused.dataset.draftAttachment) + '"]');
        const target = (action && row?.querySelector('[' + action + ']:not([hidden])')) || row?.querySelector('[data-remove-attachment]') || input;
        target.focus({preventScroll:true});
      }
      syncAttachmentControls();
    }

    function canAddAttachments() {
      return available() && !locked && !recording && !nativeSelection && !recordingDraft()?.finishUpload;
    }

    function syncAttachmentControls() {
      const disabled = !canAddAttachments() || (!!window.OieDesktop?.attachFiles && pending.size > 0);
      for (const action of attachmentActions) action.disabled = disabled;
      menuTrigger.disabled = disabled && scheduleAction.disabled;
      for (const remove of items.querySelectorAll('[data-remove-attachment]')) remove.disabled = locked || !!nativeSelection;
      for (const retry of items.querySelectorAll('[data-retry-attachment]')) retry.disabled = !available() || locked;
      recordRemove.disabled = locked || !!nativeSelection;
      const voice = recordingDraft();
      recordRetry.disabled = locked || (!!voice?.failed && (!available() || !!voice.request));
      queueMicrotask(syncRecordButton);
    }

    function canRecord() {
      return !!audioFormat && available() && !locked && !nativeSelection && !pending.size &&
        !files.length && !input.value.trim() && !input.readOnly && !primary.disabled &&
        !composer.hasAttribute('data-editing-schedule') && composer.dataset.editing !== 'true';
    }

    function syncRecordButton() {
      if (life.signal.aborted) return;
      const enabled = canRecord();
      if (recording && !enabled) {
        cancelRecording();
        return;
      }
      const started = !!recording?.started;
      const mode = started ? stopLabel : enabled ? recordLabel : '';
      primary.toggleAttribute('data-record-mode', mode === recordLabel);
      primary.toggleAttribute('data-stop-recording', started);
      recordIcon.hidden = mode !== recordLabel;
      stopIcon.hidden = !started;
      if (composer.hasAttribute('data-waiting-recording-upload') ||
          (recording && (!started || recording.keep || !recording.plugin.isRecording()))) primary.setAttribute('aria-disabled', 'true');
      else primary.removeAttribute('aria-disabled');
      if (mode || [recordLabel, stopLabel].includes(primary.getAttribute('aria-label'))) {
        primary.setAttribute('aria-label', mode || sendLabel);
        primary.title = mode || sendLabel;
      }
    }

    function showAudioTime(seconds) {
      const total = Math.floor(Number.isFinite(seconds) ? seconds : 0);
      const time = Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
      if (recordTime.textContent !== time) recordTime.textContent = time;
    }

    function closeAudioPreview() {
      if (!audioPreview) return;
      const preview = audioPreview;
      audioPreview = null;
      preview.controller.abort();
      preview.wave?.destroy();
      recordMedia.pause();
      recordMedia.removeAttribute('src');
      recordMedia.removeAttribute('controls');
      recordMedia.load();
      // currentSrc can still point to the discarded clip while the element resets.
      const freshMedia = recordMedia.cloneNode(false);
      recordMedia.replaceWith(freshMedia);
      recordMedia = freshMedia;
      for (const attribute of ['role', 'tabindex', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow']) {
        recordWave.removeAttribute(attribute);
      }
      if (preview.url) URL.revokeObjectURL(preview.url);
    }

    function failAudioPreview(preview) {
      if (audioPreview !== preview || preview.failed) return;
      const focused = [recordPlay, recordMedia, recordWave].includes(document.activeElement);
      closeAudioPreview();
      audioPreview = {id: preview.id, failed: true, controller: new AbortController()};
      renderAudio();
      if (focused) recordRetry.focus({preventScroll: true});
      if (!editingSent) errorToast(recordPanel.dataset.playFailed);
    }

    function showNativeAudioPreview() {
      const focused = document.activeElement === recordPlay;
      recordMedia.controls = true;
      renderAudio();
      if (focused) recordMedia.focus({preventScroll: true});
    }

    async function audioPreviewBlob(file, preview) {
      let blob = file.file;
      if (!blob) {
        const response = await life.fetch(preview.source, {signal: preview.controller.signal});
        if (!response.ok) throw Error('audio unavailable');
        blob = new Blob([await response.blob()], {type: file.mediaType});
      }
      if (audioPreview !== preview) return;
      preview.url = URL.createObjectURL(blob);
      if (!recordMedia.hasAttribute('src')) recordMedia.src = preview.url;
      return blob;
    }

    async function loadAudioPreview(file, preview) {
      const deadline = life.timeout(() => preview.controller.abort(), 20000);
      preview.buffered = audioPreviewBlob(file, preview);
      try {
        const blob = await preview.buffered;
        if (audioPreview !== preview) return;
        const {audioDuration, audioPeaks, waveformDurationLimit} = await import('/ui/audio-duration.js');
        const duration = Number.isFinite(recordMedia.duration) && recordMedia.duration > 0
          ? recordMedia.duration : await audioDuration(blob, preview.controller.signal);
        if (audioPreview !== preview) return;
        preview.duration = duration;
        if (!Number.isFinite(duration) || duration <= 0 || duration > waveformDurationLimit) throw Error('waveform unavailable');
        const [{default: WaveSurfer}, peaks] = await Promise.all([
          import('/ui/wavesurfer/player.mjs'), audioPeaks(blob, preview.controller.signal),
        ]);
        if (audioPreview !== preview) return;
        const colors = getComputedStyle(recordWave);
        // Render from decoded peaks without replacing or restarting the playing audio.
        preview.wave = WaveSurfer.create({container: recordWave, media: document.createElement('audio'),
          waveColor: colors.color, progressColor: colors.getPropertyValue('--oie-accent').trim(),
          height: 20, normalize: true, barWidth: 2, barGap: 2, barRadius: 2, barMinHeight: 2, cursorWidth: 0});
        await preview.wave.load('', peaks, duration);
        if (audioPreview !== preview) return;
        preview.wave.setMediaElement(recordMedia);
        recordWave.setAttribute('role', 'slider');
        recordWave.tabIndex = 0;
        recordWave.setAttribute('aria-label', recordWave.dataset.positionLabel);
        recordWave.setAttribute('aria-valuemin', '0');
        recordWave.setAttribute('aria-valuemax', duration);
        recordMedia.dispatchEvent(new Event('timeupdate'));
      } catch {
        if (audioPreview !== preview) return;
        preview.wave?.destroy();
        preview.wave = null;
        preview.waveUnavailable = true;
        if (!recordMedia.paused) showNativeAudioPreview();
      } finally {
        clearTimeout(deadline);
      }
      if (audioPreview === preview) renderAudio();
    }

    async function recoverAudioPreview(preview) {
      if (audioPreview !== preview || preview.failed || preview.recovering) return;
      if (recordMedia.src === preview.source) {
        const position = recordMedia.currentTime;
        // Some WebViews fail the initial media range probe, while the full staged GET succeeds.
        preview.recovering = true;
        await preview.buffered.catch(() => {});
        if (audioPreview !== preview) return;
        preview.recovering = false;
        if (preview.url) {
          recordMedia.src = preview.url;
          if (position > 0) recordMedia.currentTime = position;
          if (preview.playRequested && !editingSent) playAudioPreview(preview);
          return;
        }
      }
      failAudioPreview(preview);
    }

    function playAudioPreview(preview) {
      preview.playRequested = true;
      updateAudioPlayer();
      if (preview.recovering) return;
      if (!recordMedia.hasAttribute('src')) recordMedia.src = preview.source;
      if (preview.waveUnavailable) showNativeAudioPreview();
      const source = recordMedia.src;
      const player = preview.wave?.getMediaElement() === recordMedia ? preview.wave : recordMedia;
      void player.play().catch(error => {
        if (audioPreview !== preview || recordMedia.src !== source || error.name === 'AbortError') return;
        if (error.name === 'NotAllowedError') {
          preview.playRequested = false;
          updateAudioPlayer();
          return;
        }
        void recoverAudioPreview(preview);
      });
    }

    function updateAudioPlayer() {
      if (!audioPreview) return;
      const playing = audioPreview.playRequested || (!recordMedia.paused && !recordMedia.ended);
      recordPlay.setAttribute('aria-label', playing ? recordPanel.dataset.pauseLabel : recordPanel.dataset.playLabel);
      recordPlay.querySelector('[data-record-play-icon]').hidden = playing;
      recordPlay.querySelector('[data-record-pause-icon]').hidden = !playing;
      const duration = audioPreview.duration || recordMedia.duration;
      const currentTime = recordMedia.currentTime;
      if (Number.isFinite(duration) && recordWave.matches('[role="slider"]')) {
        recordWave.setAttribute('aria-valuenow', Math.min(currentTime, duration));
      }
      showAudioTime(currentTime || duration);
    }

    function renderAudio() {
      const file = recordingDraft();
      recordPanel.hidden = editingSent || (!file && !recording);
      if (editingSent) {
        if (audioPreview) audioPreview.playRequested = false;
        recordMedia.pause();
        return;
      }
      const capturing = recording?.started && recording.plugin.isRecording() && !recording.keep;
      const waiting = !!recording && !capturing && !recording.keep;
      recordPanel.toggleAttribute('data-capturing', !!capturing);
      recordStatus.classList.toggle('sr-only', !waiting);
      recordTime.hidden = waiting;
      if (recording) {
        recordStatus.textContent = waiting ? recordPanel.dataset.preparing : capturing ? recordPanel.dataset.recording : '';
      }
      if (file && audioPreview?.id !== file.id) {
        closeAudioPreview();
        showAudioTime(0);
        const preview = audioPreview = {
          id: file.id, source: new URL(fileURL(file.id), location.href).href, controller: new AbortController(),
        };
        void loadAudioPreview(file, preview);
      } else if (!file) {
        closeAudioPreview();
      }
      const fallback = recordMedia.hasAttribute('controls');
      recordWave.hidden = fallback || waiting;
      recordPlay.hidden = !file || fallback;
      recordPlay.disabled = !audioPreview || !!audioPreview.failed;
      recordRetry.hidden = !file?.qualityDeferred && !file?.failed && !audioPreview?.failed;
      const retryLabel = file?.qualityDeferred ? qualityLabel : labels.retry;
      if (recordRetry.textContent !== retryLabel) recordRetry.textContent = retryLabel;
      if (file) {
        recordStatus.textContent = file.qualityDeferred ? qualityLabel : file.failed ? labels.failed : audioPreview?.failed ? recordPanel.dataset.playFailed :
          file.file ? labels.preparing : file.fileName;
        updateAudioPlayer();
      }
    }

    function finishRecording(take) {
      if (recording !== take) return;
      recording = null;
      take.controller.abort();
      clearTimeout(take.micTimeout);
      take.wave?.destroy();
      composer.removeAttribute('data-capturing-audio');
    }

    function cancelRecording() {
      if (!recording) return;
      finishRecording(recording);
      if (life.signal.aborted) return;
      syncPending();
      input.focus({preventScroll: true});
    }

    function loadRecordingModules() {
      recordingModules ??= Promise.all([
        import('/ui/wavesurfer/player.mjs'),
        import('/ui/wavesurfer/record.mjs'),
      ]).catch(error => {
        recordingModules = null;
        throw error;
      });
      return recordingModules;
    }

    function keepRecording(take) {
      take.keep = true;
      take.plugin.stopRecording();
      renderAudio();
      syncRecordButton();
    }

    async function startRecording() {
      const take = recording = {keep: false, controller: new AbortController()};
      const failRecording = (message = recordPanel.dataset.failed) => {
        if (recording !== take) return;
        cancelRecording();
        errorToast(message);
      };
      composer.setAttribute('data-capturing-audio', '');
      composer.dispatchEvent(new Event('oie:recording-requested', {bubbles: true}));
      showAudioTime(0);
      syncPending();
      try {
        const [{default: WaveSurfer}, {default: RecordPlugin}] = await loadRecordingModules();
        if (recording !== take) return;
        const [mimeType, extension] = audioFormat;
        const wave = take.wave = WaveSurfer.create({container: recordWave,
          waveColor: getComputedStyle(recordWave).color, height: 20, interact: false,
          barWidth: 2, barGap: 2, barRadius: 2, barHeight: 1.5, barMinHeight: 2, cursorWidth: 0});
        const plugin = take.plugin = wave.registerPlugin(RecordPlugin.create({
          mimeType, renderRecordedAudio: false, scrollingWaveform: true, mediaRecorderTimeslice: 1000,
        }));
        plugin.on('record-start', () => {
          take.started = true;
          renderAudio();
          syncRecordButton();
        });
        plugin.on('record-progress', milliseconds => showAudioTime(milliseconds / 1000));
        plugin.on('record-error', () => failRecording());
        plugin.on('record-ended-externally', () => {
          take.keep = true;
          renderAudio();
          syncRecordButton();
        });
        plugin.on('record-end', blob => {
          if (recording !== take) return;
          if (blob.size && canRecord()) {
            finishRecording(take);
            const file = new File([blob], recordPanel.dataset.filename + '.' + extension, {
              type: (blob.type || mimeType).split(';')[0],
            });
            addFiles([file], true);
            recordRemove.focus({preventScroll: true});
          } else {
            failRecording();
          }
        });

        const stream = await plugin.startMic();
        if (recording !== take) return;
        const track = stream.getAudioTracks()[0];
        if (!canRecord() || !track || track.readyState !== 'live') {
          failRecording();
          return;
        }
        const options = {signal: take.controller.signal};
        const startWhenReady = () => {
          if (track.muted || track.readyState !== 'live' || plugin.isActive()) return;
          clearTimeout(take.micTimeout);
          void plugin.startRecording().catch(() => failRecording());
        };
        track.addEventListener('unmute', startWhenReady, options);
        track.addEventListener('mute', () => {
          if (plugin.isRecording() && !take.keep) keepRecording(take);
        }, options);
        track.addEventListener('ended', () => {
          if (!take.started && !take.keep) failRecording();
        }, options);
        if (track.muted) take.micTimeout = setTimeout(failRecording, 5000);
        startWhenReady();
      } catch {
        failRecording();
      }
    }

    // Preload on recording intent. Keyboard activation and direct clicks
    // also await the same promise in startRecording.
    function prepareRecording() {
      if (!recording && canRecord()) void loadRecordingModules().catch(() => {});
    }
    for (const event of ['pointerenter', 'focus', 'pointerdown']) life.on(primary, event, prepareRecording);
    life.on(primary, 'click', event => {
      if (!recording && !canRecord()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!recording) {
        void startRecording();
      } else if (recording.started && recording.plugin.isRecording() && !recording.keep) {
        keepRecording(recording);
      }
    }, true);
    life.on(input, 'input', syncRecordButton);
    life.on(recordRemove, 'click', () => {
      if (recording) cancelRecording();
      else if (!locked && !nativeSelection) {
        const file = recordingDraft();
        if (pending.has(file?.id)) {
          forget(file);
          syncPending();
        } else if (file) {
          composer.dispatchEvent(new CustomEvent('oie:attachments-change', {detail: {files: files.filter(item => item.id !== file.id)}}));
        }
        input.focus({preventScroll: true});
      }
    });
    life.on(recordRetry, 'click', () => {
      const file = recordingDraft();
      if ((file?.failed || file?.qualityDeferred) && !locked && available()) {
        recordRemove.focus({preventScroll: true});
        file.failed = false;
        file.qualityDeferred = false;
        syncPending();
        stageNext();
      } else if (audioPreview?.failed) {
        recordRemove.focus({preventScroll: true});
        closeAudioPreview();
        renderAudio();
      }
    });
    life.on(recordPlay, 'click', () => {
      const preview = audioPreview;
      if (!preview || preview.failed) return;
      if (preview.playRequested || !recordMedia.paused) {
        preview.playRequested = false;
        const player = preview.wave?.getMediaElement() === recordMedia ? preview.wave : recordMedia;
        player.pause();
        updateAudioPlayer();
        return;
      }
      playAudioPreview(preview);
    });
    life.on(recordWave, 'keydown', event => {
      const wave = audioPreview?.wave;
      if (!wave) return;
      const duration = wave.getDuration();
      const next = {
        ArrowLeft: recordMedia.currentTime - 5, ArrowDown: recordMedia.currentTime - 5,
        ArrowRight: recordMedia.currentTime + 5, ArrowUp: recordMedia.currentTime + 5,
        Home: 0, End: duration,
      }[event.key];
      if (!Number.isFinite(next)) return;
      event.preventDefault();
      wave.setTime(Math.max(0, Math.min(duration, next)));
    });
    for (const event of ['timeupdate', 'durationchange', 'loadedmetadata', 'play', 'pause', 'ended']) {
      life.on(recordPanel, event, event => {
        if (event.target !== recordMedia || !audioPreview) return;
        if (event.type === 'play' && !recordMedia.paused) audioPreview.playRequested = true;
        if (event.type === 'ended' || (event.type === 'pause' && recordMedia.paused && !recordMedia.error)) {
          audioPreview.playRequested = false;
        }
        updateAudioPlayer();
      }, true);
    }
    life.on(recordPanel, 'error', event => {
      if (event.target === recordMedia && audioPreview) void recoverAudioPreview(audioPreview);
    }, true);
    life.on(composer, 'keydown', event => {
      if (event.key === 'Escape' && recording) {
        event.preventDefault();
        cancelRecording();
      }
    });
    life.on(window, 'pagehide', cancelRecording);
    life.on(window, 'oie:desktop-hide', cancelRecording);
    life.cleanup(() => {
      if (recording) finishRecording(recording);
      closeAudioPreview();
    });

    function syncPending() {
      composer.toggleAttribute('data-attachments-pending', pending.size > 0 || !!nativeSelection);
      composer.toggleAttribute('data-recording-upload', !!uploadingRecording());
      const queued = !!recordingDraft()?.finishUpload;
      composer.toggleAttribute('data-waiting-recording-upload', queued);
      if (queued) primary.setAttribute('aria-busy', 'true');
      else primary.removeAttribute('aria-busy');
      composer.dispatchEvent(new Event('oie:attachment-staging'));
      syncVideos();
      renderFiles();
    }

    function uploadingRecording() {
      if (!available() || locked || nativeSelection || pending.size !== 1 || files.length) return;
      const [file] = pending.values();
      const submitted = runtimeMemory.get(submittedRecordingKey);
      if (file.recordedAudio && !file.prepareMedia && !file.failed && (!submitted || submitted === file)) return file;
    }

    life.on(composer, 'oie:wait-for-recording-upload', ({detail}) => {
      const file = uploadingRecording();
      if (!file || file.finishUpload) return;
      runtimeMemory.set(submittedRecordingKey, file);
      const confirmLeave = event => {
        if (window.OieHostedSession?.leaving) return;
        event.preventDefault();
        event.returnValue = '';
      };
      const cancelOnReset = () => forget(file);
      window.addEventListener('beforeunload', confirmLeave);
      window.addEventListener('oie:device-reset', cancelOnReset);
      detail.ready = new Promise(resolve => {
        file.finishUpload = metadata => {
          window.removeEventListener('beforeunload', confirmLeave);
          window.removeEventListener('oie:device-reset', cancelOnReset);
          resolve(metadata);
        };
      });
      detail.abandon = () => {
        if (life.signal.aborted) return false;
        settleRecordingUpload(file);
        syncPending();
        return true;
      };
      syncPending();
    });

    function draftVideoType(file) {
      const type = file.file?.type || file.mediaType;
      if (type && type !== 'application/octet-stream') return type.startsWith('video/') ? type : '';
      const extension = file.fileName.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
      return ({mp4:'video/mp4', m4v:'video/mp4', mov:'video/quicktime', webm:'video/webm',
        ogv:'video/ogg', mkv:'video/x-matroska', avi:'video/x-msvideo'})[extension] || '';
    }

    async function videoBlob(entry, signal) {
      if (entry.file) return entry.file;
      const {boundedVideoBlob} = await import('/ui/video-frames.js');
      const response = await life.fetch(fileURL(entry.id), {signal, cache:'no-store'});
      return boundedVideoBlob(response, videoPreviewBudget, entry.type, signal);
    }

    function syncVideos() {
      const retained = new Set();
      for (const file of [...files, ...pending.values()]) {
        const type = draftVideoType(file);
        if (!type) continue;
        retained.add(file.id);
        if (!videos.has(file.id)) videos.set(file.id, {id:file.id, name:file.fileName, type, file:file.file});
      }
      for (const [id, entry] of videos) {
        if (retained.has(id)) continue;
        if (entry === currentVideo) closeVideo();
        if (previewing?.entry === entry) previewing.controller.abort();
        if (entry.poster) URL.revokeObjectURL(entry.poster);
        videos.delete(id);
      }
      previewNext();
    }

    function previewNext() {
      if (previewing || life.signal.aborted) return;
      const entry = [...videos.values()].find(item => !item.attempted);
      if (!entry) return;
      entry.attempted = true;
      const controller = new AbortController();
      previewing = {entry, controller};
      const timeout = setTimeout(() => controller.abort(), 12000);
      void (async () => {
        try {
          const {videoFrame} = await import('/ui/video-frames.js');
          const blob = await videoFrame(await videoBlob(entry, controller.signal), {signal:controller.signal, maxSide:160});
          if (controller.signal.aborted || videos.get(entry.id) !== entry) return;
          entry.poster = URL.createObjectURL(blob);
          const thumbnail = items.querySelector('[data-draft-attachment="' + CSS.escape(entry.id) + '"] [data-draft-thumbnail]');
          if (thumbnail) {
            thumbnail.src = entry.poster;
            thumbnail.hidden = false;
          }
        } catch {
          // Thumbnail generation is independent of staging and playback.
        } finally {
          clearTimeout(timeout);
          previewing = null;
          previewNext();
        }
      })();
    }

    function closeVideo(restoreFocus = true) {
      if (!currentVideo) return;
      const id = currentVideo.id;
      currentVideo = null;
      player.pause();
      player.removeAttribute('src');
      player.load();
      if (playerURL) URL.revokeObjectURL(playerURL);
      playerURL = '';
      if (playerDialog.open) playerDialog.close();
      if (restoreFocus) {
        const play = items.querySelector('[data-draft-attachment="' + CSS.escape(id) + '"] [data-draft-video-play]');
        (play || input).focus({preventScroll:true});
      }
    }

    async function playVideo(entry) {
      if (!entry || currentVideo) return;
      if (!playerDialog) {
        playerDialog = window.OieRuntime.mountChatControl(videoSlot);
        if (!playerDialog) return;
        player = playerDialog.querySelector('video');
        playbackError = playerDialog.querySelector('[data-draft-video-error]');
        life.on(playerDialog.querySelector('[data-draft-video-close]'), 'click', () => closeVideo());
        life.on(playerDialog, 'cancel', event => { event.preventDefault(); closeVideo(); });
        life.on(playerDialog, 'close', () => { if (!playerDialog.open) closeVideo(); });
        life.on(player, 'error', () => { if (currentVideo) playbackError.hidden = false; });
      }
      currentVideo = entry;
      playbackError.hidden = true;
      playerDialog.querySelector('[data-draft-video-title]').textContent = entry.name;
      playerDialog.showModal();
      playerURL = entry.file ? URL.createObjectURL(entry.file) : '';
      player.src = playerURL || fileURL(entry.id) + '&play=1';
      try {
        await player.play();
      } catch (error) {
        if (currentVideo === entry && error.name !== 'NotAllowedError' && error.name !== 'AbortError') {
          playbackError.hidden = false;
        }
      }
    }

    life.on(window, 'pagehide', () => closeVideo(false));

    function settleRecordingUpload(file, metadata) {
      const finish = file.finishUpload;
      delete file.finishUpload;
      finish?.(metadata);
    }

    function forget(file) {
      file.discarded = true;
      if (runtimeMemory.get(submittedRecordingKey) === file) runtimeMemory.delete(submittedRecordingKey);
      file.request?.abort();
      settleRecordingUpload(file);
      if (file.thumbnail) URL.revokeObjectURL(file.thumbnail);
      pending.delete(file.id);
    }

    function stageNext() {
      if (uploading || locked || !available() || life.signal.aborted) return;
      const file = [...pending.values()].find(file => !file.failed && !file.qualityDeferred && !file.request);
      if (file) void stage(file);
    }

    async function stage(file) {
      uploading = true;
      const controller = new AbortController();
      file.request = controller;
      let staged;
      try {
        if (/[\x00-\x1f\x7f]/.test(file.fileName)) throw Error('invalid filename');
        if (file.prepareMedia) {
          const {chooseMedia} = await import('/ui/media-encoder/choice.mjs');
          if (controller.signal.aborted || life.signal.aborted) return;
          if (!mediaChoice) {
            mediaChoice = window.OieRuntime.mountChatControl(qualitySlot)?.querySelector('[data-media-choice]');
            if (!mediaChoice) throw Error('media dialog unavailable');
            mediaChoice.dataset.uploadLimit = qualitySlot.dataset.uploadLimit;
          }
          const prepared = await chooseMedia(mediaChoice, file.file, controller.signal, preferredQuality(), file.recordedAudio);
          if (!prepared) {
            if (file.recordedAudio && !controller.signal.aborted) file.qualityDeferred = true;
            else forget(file);
            return;
          }
          if (controller.signal.aborted || file.discarded || !available()) throw Error('draft unavailable');
          const entry = videos.get(file.id);
          if (entry && prepared !== file.file) {
            if (previewing?.entry === entry) previewing.controller.abort();
            entry.attempted = !!entry.poster;
            entry.file = prepared;
            entry.type = prepared.type;
            entry.name = prepared.name;
          }
          file.file = prepared;
          file.fileName = prepared.name;
          file.prepareMedia = false;
          syncPending();
        }
        // Encode the multipart quoted string directly so quotes and literal %22 stay distinct.
        const boundary = 'oie-' + newID();
        const filename = file.fileName.replace(/["\\]/g, '\\$&');
        const mediaType = file.file.type || 'application/octet-stream';
        const header = '--' + boundary + '\r\n' +
          'Content-Disposition: form-data; name="file"; filename="' + filename + '"\r\n' +
          'Content-Type: ' + mediaType + '\r\n\r\n';
        const body = new Blob([header, file.file, '\r\n--' + boundary + '--\r\n']);
        const response = await window.OieRuntime.request(fileURL(file.id).replace('/file?', '/stage?'), {
          method: 'POST', headers: {'X-CSRF-Token': csrf, 'Content-Type': 'multipart/form-data; boundary=' + boundary},
          body, signal: controller.signal,
        });
        if (!response.ok) throw Error('staging');
        const metadata = await response.json();
        if (metadata?.id !== file.id || metadata.size !== file.file.size ||
          metadata.fileName !== file.fileName ||
          typeof metadata.mediaType !== 'string' || !/^[a-f0-9]{64}$/.test(metadata.sha256)) throw Error('staging');
        if (file.discarded || pending.get(file.id) !== file || (life.signal.aborted && !file.finishUpload)) return;
        if (controller.signal.aborted || (!life.signal.aborted && !available())) throw Error('staging unavailable');
        if (file.recordedAudio) metadata.recordedAudio = true;
        pending.delete(file.id);
        if (!life.signal.aborted) {
          const order = item => selectionOrder.get(item.id) || 0;
          const detail = {
            files: [...files, metadata].sort((a,b) => order(a) - order(b)), queuedRecording: !!file.finishUpload,
          };
          composer.dispatchEvent(new CustomEvent('oie:attachments-change', {detail}));
          if (!detail.applied) {
            pending.set(file.id, file);
            throw Error('draft unavailable');
          }
        }
        staged = metadata;
        if (file.thumbnail) URL.revokeObjectURL(file.thumbnail);
      } catch {
        if (file.discarded || pending.get(file.id) !== file) return;
        file.failed = true;
        if (!life.signal.aborted) status.textContent = labels.failed;
        if (file.recordedAudio) errorToast(labels.failed);
      } finally {
        delete file.request;
        const submitted = runtimeMemory.get(submittedRecordingKey) === file;
        if (submitted && staged) runtimeMemory.delete(submittedRecordingKey);
        settleRecordingUpload(file, staged);
        if (!life.signal.aborted) syncPending();
        else if (submitted) document.dispatchEvent(new CustomEvent('oie:recording-upload-settled', {detail: {key: submittedRecordingKey, file}}));
        uploading = false;
        stageNext();
      }
    }

    function addFiles(picked, recordedAudio = false, asMedia = 'auto') {
      if (!picked.length || !chat.getClientRects().length) return;
      if (!canAddAttachments() || document.querySelector('dialog[open]')) {
        errorToast(labels.unavailable);
        return;
      }
      if (files.length + pending.size + picked.length > 16) {
        errorToast(labels.limit);
        return;
      }
      const selected = picked.map(file => ({
        file, id: newID(), fileName: file.name, recordedAudio,
        prepareMedia: asMedia === true || asMedia === 'auto' && (/^(audio|video)\//.test(file.type) ||
          /\.(mkv|avi|mov|mp4|m4v|m4a|mp3|aac|flac|ogg|opus|wav|webm|weba|ogv|3gp|ts|wmv|wma)$/i.test(file.name)),
        thumbnail: raster(file.type) ? URL.createObjectURL(file) : '',
      }));
      for (const file of selected) {
        pending.set(file.id, file);
        selectionOrder.set(file.id, ++sequence);
      }
      status.textContent = labels.preparing;
      if (!recordedAudio) input.focus({preventScroll:true});
      syncPending();
      stageNext();
    }

    syncVideos();
    renderFiles();
    life.on(composer, 'oie:composer-attachments', event => {
      const changed = JSON.stringify(files) !== JSON.stringify(event.detail.files);
      files = event.detail.files;
      locked = event.detail.locked;
      const editChanged = editingSent !== event.detail.editingSent;
      editingSent = event.detail.editingSent;
      if (changed) {
        syncVideos();
        renderFiles();
      } else {
        if (editChanged) renderAudio();
        syncAttachmentControls();
      }
      stageNext();
    });
    function restoreSubmittedRecording() {
      if (pending.size || files.length || locked || editingSent || recording || input.value.trim() ||
          composer.hasAttribute('data-editing-schedule')) return;
      const file = runtimeMemory.get(submittedRecordingKey);
      if (!file) return;
      pending.set(file.id, file);
      syncPending();
    }
    life.on(document, 'oie:recording-upload-settled', ({detail: {key, file}}) => {
      if (key !== submittedRecordingKey) return;
      if (pending.get(file.id) !== file) {
        restoreSubmittedRecording();
        return;
      }
      if (runtimeMemory.get(key) !== file) pending.delete(file.id);
      syncPending();
    });
    restoreSubmittedRecording();

    function discardPending(keepQueued = false) {
      nativeSelection?.abort();
      nativeSelection = null;
      for (const file of pending.values()) {
        if (keepQueued && runtimeMemory.get(submittedRecordingKey) === file) {
          if (!file.finishUpload && file.request) {
            file.failed = true;
            file.request.abort();
          }
          continue;
        }
        forget(file);
      }
    }
    life.cleanup(() => {
      discardPending(true);
      closeVideo(false);
      previewing?.controller.abort();
      for (const entry of videos.values()) if (entry.poster) URL.revokeObjectURL(entry.poster);
      videos.clear();
    });
    life.on(composer, 'oie:attachment-draft-changing', () => {
      discardPending();
      selectionOrder.clear();
      syncPending();
    });
    async function chooseNativeFiles(desktop, mode) {
      if (pending.size) return;
      const remaining = 16 - files.length;
      if (remaining <= 0) {
        errorToast(labels.limit);
        return;
      }
      const selection = nativeSelection = new AbortController();
      syncPending();
      try {
        const result = mode === 'media'
          ? await desktop.selectMedia(remaining, selection.signal)
          : await desktop.attachFiles(data.engineId, data.conversationId, csrf, remaining, mode === 'image');
        if (nativeSelection !== selection) return;
        if (result.files?.length && mode === 'media') {
          nativeSelection = null;
          addFiles(result.files, false, true);
        } else if (result.files?.length) {
          const detail = {files: [...files, ...result.files]};
          composer.dispatchEvent(new CustomEvent('oie:attachments-change', {detail}));
          if (!detail.applied) throw Error('draft unavailable');
        }
        if (result.limit) errorToast(labels.limit);
        if (result.error) errorToast(labels.failed);
      } catch {
        if (nativeSelection === selection) errorToast(labels.failed);
      } finally {
        if (nativeSelection === selection) {
          nativeSelection = null;
          syncPending();
          if (!locked && document.activeElement === document.body) input.focus({preventScroll:true});
        }
      }
    }

    life.on(composer, 'oie:compose-add', event => {
      if (!['image', 'media', 'file'].includes(event.detail) || !canAddAttachments()) return;
      const desktop = window.OieDesktop;
      const imagesOnly = event.detail === 'image';
      if (event.detail === 'media' ? desktop?.selectMedia : desktop?.attachFiles) {
        void chooseNativeFiles(desktop, event.detail);
        return;
      }
      picker.dataset.asMedia = String(event.detail === 'media');
      picker.accept = imagesOnly ? 'image/*' : event.detail === 'media' ? 'audio/*,video/*,.mkv,.flac,.opus,.weba' : '';
      picker.click();
    });
    life.on(picker, 'change', () => {
      const picked = [...picker.files];
      picker.value = '';
      addFiles(picked, false, picker.dataset.asMedia === 'true');
    });
    life.on(chat, 'paste', event => {
      if (event.target !== input || !event.clipboardData?.files.length) return;
      event.preventDefault();
      addFiles([...event.clipboardData.files]);
    });
    const fileDrag = event => Array.from(event.dataTransfer?.types || []).includes('Files');
    life.on(chat, 'dragenter', event => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      dragDepth++;
      chat.toggleAttribute('data-file-drag', canAddAttachments());
    });
    life.on(chat, 'dragover', event => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      const allowed = canAddAttachments();
      chat.toggleAttribute('data-file-drag', allowed);
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    });
    life.on(chat, 'dragleave', event => {
      if (!fileDrag(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth || (event.relatedTarget && !chat.contains(event.relatedTarget))) {
        dragDepth = 0;
        chat.removeAttribute('data-file-drag');
      }
    });
    life.on(chat, 'drop', event => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      dragDepth = 0;
      chat.removeAttribute('data-file-drag');
      addFiles([...event.dataTransfer.files]);
    });
    life.on(items, 'click', event => {
      const button = event.target.closest('button');
      const id = button?.closest('[data-draft-attachment]')?.dataset.draftAttachment;
      if (!id) return;
      if (button.hasAttribute('data-draft-video-play')) {
        void playVideo(videos.get(id));
        return;
      }
      if (locked || nativeSelection) return;
      const file = pending.get(id);
      if (button.hasAttribute('data-retry-attachment')) {
        if (!file?.failed || !available()) return;
        file.failed = false;
        status.textContent = labels.preparing;
        renderFiles();
        stageNext();
      } else if (file) {
        selectionOrder.delete(id);
        forget(file);
        syncPending();
      } else {
        const detail = {files: files.filter(file => file.id !== id)};
        composer.dispatchEvent(new CustomEvent('oie:attachments-change', {detail}));
        if (detail.applied) selectionOrder.delete(id);
      }
    });
  }

  function open(form, initial, text, reply, links, reschedule) {
    if (!dialog) {
      dialog = window.OieRuntime.mountChatControl(scheduleSlot);
      if (!dialog) return;
      bindDialog();
    }
    activeForm = form;
    reviewZone = window.OieTime.timeZone();
    title.textContent = submit.textContent = reschedule ? dialog.dataset.update : dialog.dataset.create;
    error.hidden = true;
    offsets.value = '';
    previewText.replaceChildren();
    for (const fragment of text.split(/(https?:\/\/[^\s<>()]+)/gi)) {
      if (/^https?:\/\//i.test(fragment)) {
        const link = document.createElement('a');
        link.href = fragment;
        link.textContent = fragment;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        previewText.append(link);
      } else {
        previewText.append(fragment);
      }
    }
    quote.hidden = !reply;
    quote.textContent = reply ? [reply.senderName, reply.excerpt].filter(Boolean).join(' · ') : '';
    previewFiles.replaceChildren(...links);
    const requested = Date.parse(initial);
    localTime.value = wallTime(new Date(requested > Date.now() + 60000 ? requested : Date.now() + 3600000));
    dialog.querySelector('[data-schedule-zone]').textContent = reviewZone.replaceAll('_', ' ');
    updateTime();
    dialog.showModal();
    localTime.focus();
  }

  life.on(document, 'oie:schedule-compose', () => {
    const current = snapshot();
    if (current.blocked || (!current.text.trim() && !current.files.length)) return;
    reviewedComposition = current.review;
    const editing = composer.hasAttribute('data-editing-schedule');
    const original = document.getElementById('schedule-edit-data');
    open(composer, original ? JSON.parse(original.textContent).scheduledAt : '', current.text, current.reply, current.files.map(file => fileLink(file, true)), editing);
  });
  function runScheduleAction(row, command, trigger) {
    if (!row.isConnected || dialog?.open) return;
    const drawerResults = row.closest('[data-conversation-schedules-results]');
    const results = drawerResults || row.closest('#scheduled-results');
    if (results?.getAttribute('aria-busy') === 'true' || (drawerResults || row).querySelector('form[data-busy="true"]') || drawerEditRequest) return;
    const form = row.querySelector(`form[data-schedule-command="${CSS.escape(command)}"]`);
    if (!form) return;
    trigger.focus({preventScroll: true});
    if (command !== 'reschedule') {
      form.requestSubmit();
      return;
    }
    agendaReturnFocus = trigger;
    const source = row.querySelector('[data-scheduled-quote]');
    const reply = source ? {senderName: source.dataset.sender, excerpt: source.content.textContent} : null;
    const scheduledAt = row.querySelector('[data-scheduled-date]').dateTime;
    const links = Array.from(row.querySelectorAll('[data-message-attachments] a'), link => attachmentLink(link.href, link.download, link.querySelector('img')?.src));
    open(form, form.elements.namedItem('scheduledAt').value || scheduledAt, row.querySelector('[data-scheduled-text]')?.textContent || '', reply, links, true);
  }
  life.on(document, 'oie:schedule-action', ({target, detail: command}) => {
    const row = target.closest('[data-scheduled-row]');
    const trigger = row?.querySelector('[data-schedule-actions-trigger]');
    if (!trigger) return;
    const run = () => life.raf(() => runScheduleAction(row, command, trigger));
    const menu = target.closest('[role="menu"]');
    // Let the menu release keyboard focus before the modal claims it.
    if (typeof menu?.hidePopover === 'function' && menu.matches(':popover-open')) {
      life.on(menu, 'toggle', run, {once: true});
      trigger.click();
    } else {
      if (trigger.getAttribute('aria-expanded') === 'true') trigger.click();
      run();
    }
  });
  if (dialog) bindDialog();
  function bindDialog() {
    localTime = dialog.querySelector('#schedule-local-time');
    offsets = dialog.querySelector('[data-schedule-offset]');
    title = dialog.querySelector('h2');
    error = dialog.querySelector('[data-schedule-error]');
    previewText = dialog.querySelector('[data-schedule-preview-text]');
    previewTime = dialog.querySelector('[data-schedule-preview-time]');
    previewFiles = dialog.querySelector('[data-schedule-preview-files]');
    quote = dialog.querySelector('[data-schedule-quote]');
    submit = dialog.querySelector('[data-schedule-submit]');
    life.on(dialog, 'keydown', event => {
      if (event.key !== 'Escape' || !drawer?.contains(agendaReturnFocus)) return;
      event.stopPropagation();
    });
    life.on(dialog, 'close', () => {
      agendaReturnFocus?.focus({preventScroll: true});
      agendaReturnFocus = null;
    });
    life.on(dialog.querySelector('[data-schedule-close]'), 'click', () => dialog.close());
    life.on(localTime, 'input', () => { error.hidden = true; updateTime(); });
    life.on(offsets, 'change', () => { error.hidden = true; updateTime(); });
    life.on(dialog.querySelector('[data-schedule-confirm]'), 'submit', event => {
      event.preventDefault();
      if (!activeForm?.isConnected) {
        dialog.close();
        errorToast(dialog.dataset.unavailable);
        return;
      }
      const instant = updateTime();
      if (!instant) {
        error.textContent = offsets.hidden ? dialog.dataset.timeInvalid : dialog.dataset.timeAmbiguous;
        error.hidden = false;
        return;
      }
      if (activeForm === composer) {
        const current = snapshot();
        if (current.blocked) return;
        if (current.review !== reviewedComposition) {
          dialog.close();
          errorToast(dialog.dataset.reviewChanged);
          return;
        }
      }
      const input = activeForm.elements.namedItem('scheduledAt');
      input.value = new Date(instant).toISOString();
      dialog.close();
      activeForm.requestSubmit();
      if (activeForm === composer) input.value = '';
    });
  }
  window.OieTime.localize(document);
  life.on(document, 'oie:time-zone', () => window.OieTime.localize(document));
});
