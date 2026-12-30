export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

export function renderIndexHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Vouch Night-Shift Handover</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f6f8;
      --card: #ffffff;
      --border: #d8dee6;
      --text: #16202a;
      --muted: #52606d;
      --act-bg: #fdecec;
      --act-fg: #a12020;
      --act-border: #f3b8b8;
      --pending-bg: #fff6e5;
      --pending-fg: #8a5300;
      --pending-border: #f2d191;
      --fyi-bg: #eef4fb;
      --fyi-fg: #1d4f82;
      --fyi-border: #c2d6ec;
      --accent: #0f4c81;
      --accent-hover: #0b3a63;
      --warn-bg: #fff8e1;
      --warn-border: #f0cf70;
      --err-bg: #fdecec;
      --err-border: #e5a3a3;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    header {
      background: #102a43;
      color: #fff;
      padding: 16px 20px;
    }
    header h1 {
      margin: 0 0 4px;
      font-size: 1.25rem;
      letter-spacing: -0.01em;
    }
    header p {
      margin: 0;
      color: #bcccdc;
      font-size: 0.9rem;
    }
    main {
      max-width: 1200px;
      margin: 0 auto;
      padding: 16px 20px 40px;
    }
    .panel {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
      margin-bottom: 16px;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }
    .controls label {
      font-size: 0.85rem;
      font-weight: 600;
      color: var(--muted);
    }
    input[type="date"], textarea {
      font-family: inherit;
      font-size: 0.9rem;
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 10px;
      color: var(--text);
      background: #fff;
    }
    textarea {
      width: 100%;
      font-family: var(--mono);
      font-size: 0.8rem;
      min-height: 110px;
      resize: vertical;
    }
    button {
      font-family: inherit;
      font-size: 0.88rem;
      font-weight: 600;
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 7px 12px;
      background: #fff;
      color: var(--text);
      cursor: pointer;
    }
    button:hover:not(:disabled) {
      background: #eef2f6;
    }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    button.primary:hover:not(:disabled) {
      background: var(--accent-hover);
    }
    button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .editor-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 10px;
      margin-top: 10px;
    }
    .editor-field label {
      display: block;
      font-size: 0.8rem;
      font-weight: 600;
      color: var(--muted);
      margin-bottom: 4px;
    }
    details summary {
      cursor: pointer;
      font-size: 0.88rem;
      font-weight: 600;
      color: var(--accent);
      user-select: none;
    }
    .status-box {
      padding: 12px 14px;
      border-radius: 8px;
      margin-bottom: 14px;
      font-size: 0.9rem;
    }
    .status-loading {
      background: #e8f1fb;
      border: 1px solid #b6d0ec;
      color: #163e67;
    }
    .status-error {
      background: var(--err-bg);
      border: 1px solid var(--err-border);
      color: var(--act-fg);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .warnings-box {
      background: var(--warn-bg);
      border: 1px solid var(--warn-border);
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 14px;
    }
    .warnings-box h2 {
      margin: 0 0 6px;
      font-size: 0.9rem;
      color: #7c5200;
    }
    .warnings-box ul {
      margin: 0;
      padding-left: 18px;
      font-size: 0.88rem;
    }
    .layout {
      display: grid;
      grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr);
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 860px) {
      .layout {
        grid-template-columns: 1fr;
      }
      .inspector {
        position: static !important;
      }
    }
    .section-title {
      margin: 0 0 10px;
      font-size: 1rem;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
    }
    .section-meta {
      font-size: 0.8rem;
      color: var(--muted);
      font-weight: 400;
    }
    .item-card {
      border: 1px solid var(--border);
      border-left-width: 5px;
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 10px;
      background: #fff;
      cursor: pointer;
    }
    .item-card.selected {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
    .item-card.priority-act { border-left-color: #c92a2a; }
    .item-card.priority-pending { border-left-color: #d97706; }
    .item-card.priority-fyi { border-left-color: #2563eb; }
    .badge-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 6px;
      align-items: center;
    }
    .badge {
      display: inline-block;
      font-size: 0.72rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid transparent;
    }
    .badge-act { background: var(--act-bg); color: var(--act-fg); border-color: var(--act-border); }
    .badge-pending { background: var(--pending-bg); color: var(--pending-fg); border-color: var(--pending-border); }
    .badge-fyi { background: var(--fyi-bg); color: var(--fyi-fg); border-color: var(--fyi-border); }
    .badge-state { background: #edf2f7; color: #334e68; border-color: #cbd5e1; }
    .badge-flag { background: #f3e8ff; color: #6b21a8; border-color: #d8b4fe; }
    .item-text {
      margin: 0 0 8px;
      font-size: 0.94rem;
    }
    .ref-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .ref-chip {
      font-family: var(--mono);
      font-size: 0.76rem;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 5px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: var(--accent);
      cursor: pointer;
    }
    .ref-chip:hover {
      background: #e2e8f0;
    }
    .inspector {
      position: sticky;
      top: 16px;
    }
    .source-card {
      border: 1px solid var(--border);
      border-radius: 7px;
      padding: 10px 12px;
      margin-bottom: 10px;
      background: #f9fbfd;
    }
    .source-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 6px;
      font-family: var(--mono);
      font-size: 0.8rem;
      font-weight: 700;
      color: var(--accent);
    }
    .source-meta {
      font-size: 0.78rem;
      color: var(--muted);
      margin-bottom: 6px;
    }
    .source-text {
      margin: 0;
      font-family: var(--mono);
      font-size: 0.8rem;
      white-space: pre-wrap;
      word-break: break-word;
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 5px;
      padding: 8px;
    }
    .muted {
      color: var(--muted);
      font-size: 0.88rem;
    }
    .hidden {
      display: none !important;
    }
  </style>
</head>
<body>
  <header>
    <h1>Vouch Night-Shift Handover</h1>
    <p>Action-first morning briefing with verbatim source verification.</p>
  </header>

  <main>
    <section class="panel">
      <div class="controls">
        <label for="morningDate">Morning Date:</label>
        <input type="date" id="morningDate" value="2026-05-30" />
        <button type="button" id="btnMay29">29 May 2026</button>
        <button type="button" id="btnMay30">30 May 2026</button>
        <button type="button" class="primary" id="btnGenerate">Generate Handover</button>
        <button type="button" id="btnLoadSample">Load Sample</button>
        <button type="button" id="btnEmptyFeed">Empty Feed</button>
      </div>
      <p id="sampleStatus" class="muted" style="margin: 8px 0 0;"></p>
    </section>

    <section class="panel">
      <details id="payloadDetails">
        <summary>Inspect / edit raw JSON &amp; prose input payload</summary>
        <div class="controls" style="margin-top: 10px;">
          <button type="button" id="btnXssTest">Append XSS Test Event</button>
        </div>
        <div class="editor-grid">
          <div class="editor-field">
            <label for="hotelInput">hotel (JSON)</label>
            <textarea id="hotelInput" rows="3"></textarea>
          </div>
          <div class="editor-field">
            <label for="eventsInput">events (JSON array)</label>
            <textarea id="eventsInput" rows="8"></textarea>
          </div>
          <div class="editor-field">
            <label for="proseInput">proseText (free-text night log)</label>
            <textarea id="proseInput" rows="7"></textarea>
          </div>
        </div>
      </details>
    </section>

    <div id="loadingBox" class="status-box status-loading hidden" role="status">
      Generating grounded handover...
    </div>

    <div id="errorBox" class="status-box status-error hidden" role="alert">
      <span id="errorMessage"></span>
      <button type="button" id="btnRetry">Retry</button>
    </div>

    <section id="warningsBox" class="warnings-box hidden">
      <h2>Warnings &amp; Verification Notes</h2>
      <ul id="warningsList"></ul>
    </section>

    <div class="layout">
      <section class="panel">
        <h2 class="section-title">
          <span>Handover Items</span>
          <span id="itemsMeta" class="section-meta">Not generated yet</span>
        </h2>
        <div id="itemsContainer">
          <p class="muted">Select a morning date and click "Generate Handover".</p>
        </div>
      </section>

      <aside class="panel inspector">
        <h2 class="section-title">
          <span>Original Source Evidence</span>
          <span id="sourceMeta" class="section-meta"></span>
        </h2>
        <div id="sourceInspector">
          <p class="muted">Click any handover item or source ID chip to inspect the verbatim original evidence.</p>
        </div>
      </aside>
    </div>
  </main>

  <script src="/app.js" defer></script>
</body>
</html>`;
}

export const CLIENT_APP_JS = `'use strict';

(function () {
  var morningDateEl = document.getElementById('morningDate');
  var btnMay29 = document.getElementById('btnMay29');
  var btnMay30 = document.getElementById('btnMay30');
  var btnGenerate = document.getElementById('btnGenerate');
  var btnLoadSample = document.getElementById('btnLoadSample');
  var btnEmptyFeed = document.getElementById('btnEmptyFeed');
  var btnXssTest = document.getElementById('btnXssTest');
  var btnRetry = document.getElementById('btnRetry');
  var sampleStatusEl = document.getElementById('sampleStatus');
  var hotelInput = document.getElementById('hotelInput');
  var eventsInput = document.getElementById('eventsInput');
  var proseInput = document.getElementById('proseInput');
  var loadingBox = document.getElementById('loadingBox');
  var errorBox = document.getElementById('errorBox');
  var errorMessage = document.getElementById('errorMessage');
  var warningsBox = document.getElementById('warningsBox');
  var warningsList = document.getElementById('warningsList');
  var itemsMeta = document.getElementById('itemsMeta');
  var itemsContainer = document.getElementById('itemsContainer');
  var sourceMeta = document.getElementById('sourceMeta');
  var sourceInspector = document.getElementById('sourceInspector');

  var lastPayload = null;
  var inputsDirty = false;
  var currentSources = {};
  var selectedCardEl = null;

  [morningDateEl, hotelInput, eventsInput, proseInput].forEach(function (el) {
    el.addEventListener('input', function () {
      inputsDirty = true;
    });
    el.addEventListener('change', function () {
      inputsDirty = true;
    });
  });

  function makeEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function showError(msg) {
    errorMessage.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorMessage.textContent = '';
    errorBox.classList.add('hidden');
  }

  function setLoading(isLoading) {
    loadingBox.classList.toggle('hidden', !isLoading);
    btnGenerate.disabled = isLoading;
    btnMay29.disabled = isLoading;
    btnMay30.disabled = isLoading;
    btnRetry.disabled = isLoading;
  }

  function resetInspector(message) {
    sourceMeta.textContent = '';
    sourceInspector.replaceChildren(makeEl('p', 'muted', message));
  }

  function renderSources(refs, title) {
    sourceMeta.textContent = title || '';
    if (!refs || refs.length === 0) {
      resetInspector('No source references selected.');
      return;
    }

    var fragment = document.createDocumentFragment();
    for (var i = 0; i < refs.length; i++) {
      var refId = refs[i];
      var src = currentSources[refId];
      var card = makeEl('div', 'source-card');

      var header = makeEl('div', 'source-header');
      header.appendChild(makeEl('span', '', refId));
      header.appendChild(makeEl('span', '', src ? src.kind : 'missing'));
      card.appendChild(header);

      if (!src) {
        card.appendChild(makeEl('p', 'muted', 'Source record not present in response.'));
        fragment.appendChild(card);
        continue;
      }

      var metaParts = [];
      if (src.timestamp) metaParts.push('ts: ' + src.timestamp);
      if (src.type) metaParts.push('type: ' + src.type);
      if (src.status) metaParts.push('status: ' + src.status);
      if (src.room) metaParts.push('room: ' + src.room);
      if (src.guest) metaParts.push('guest: ' + src.guest);
      if (src.shiftMorningDate) metaParts.push('shiftMorning: ' + src.shiftMorningDate);
      if (src.sectionHeader) metaParts.push('section: ' + src.sectionHeader);

      if (metaParts.length > 0) {
        card.appendChild(makeEl('div', 'source-meta', metaParts.join(' | ')));
      }

      card.appendChild(makeEl('pre', 'source-text', src.text));
      fragment.appendChild(card);
    }

    sourceInspector.replaceChildren(fragment);
  }

  function renderHandover(data) {
    currentSources = data && data.sources && typeof data.sources === 'object' ? data.sources : {};
    selectedCardEl = null;

    var warnings = Array.isArray(data && data.warnings) ? data.warnings : [];
    if (warnings.length > 0) {
      var warnFrag = document.createDocumentFragment();
      for (var w = 0; w < warnings.length; w++) {
        warnFrag.appendChild(makeEl('li', '', warnings[w]));
      }
      warningsList.replaceChildren(warnFrag);
      warningsBox.classList.remove('hidden');
    } else {
      warningsList.replaceChildren();
      warningsBox.classList.add('hidden');
    }

    var items = Array.isArray(data && data.items) ? data.items : [];
    var sourceCount = Object.keys(currentSources).length;
    itemsMeta.textContent =
      (data.morningDate || '') + ' — ' + items.length + ' item(s), ' + sourceCount + ' source(s)';

    if (items.length === 0) {
      itemsContainer.replaceChildren(
        makeEl('p', 'muted', 'No handover items returned. Check warnings above before assuming all clear.'),
      );
      resetInspector('No sources returned.');
      return;
    }

    var frag = document.createDocumentFragment();
    items.forEach(function (item, idx) {
      var priority = item.priority || 'fyi';
      var card = makeEl('article', 'item-card priority-' + priority);
      card.setAttribute('tabindex', '0');

      var badgeRow = makeEl('div', 'badge-row');
      badgeRow.appendChild(makeEl('span', 'badge badge-' + priority, priority));
      badgeRow.appendChild(makeEl('span', 'badge badge-state', item.state || 'unknown'));

      var flags = Array.isArray(item.flags) ? item.flags : [];
      for (var f = 0; f < flags.length; f++) {
        badgeRow.appendChild(makeEl('span', 'badge badge-flag', flags[f]));
      }
      card.appendChild(badgeRow);

      card.appendChild(makeEl('p', 'item-text', item.text || ''));

      var refRow = makeEl('div', 'ref-row');
      refRow.appendChild(makeEl('span', 'muted', 'Sources:'));
      var refs = Array.isArray(item.refs) ? item.refs : [];
      refs.forEach(function (refId) {
        var chip = makeEl('button', 'ref-chip', refId);
        chip.setAttribute('type', 'button');
        chip.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (selectedCardEl) selectedCardEl.classList.remove('selected');
          selectedCardEl = card;
          card.classList.add('selected');
          renderSources([refId], 'Inspecting ' + refId);
        });
        refRow.appendChild(chip);
      });
      card.appendChild(refRow);

      function selectItem() {
        if (selectedCardEl) selectedCardEl.classList.remove('selected');
        selectedCardEl = card;
        card.classList.add('selected');
        renderSources(refs, 'Item #' + (idx + 1) + ' (' + refs.length + ' ref)');
      }

      card.addEventListener('click', selectItem);
      card.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectItem();
        }
      });

      frag.appendChild(card);
    });

    itemsContainer.replaceChildren(frag);
    resetInspector('Click any handover item or source ID chip to inspect the verbatim original evidence.');
  }

  function buildPayloadFromInputs() {
    var hotel;
    var events;
    try {
      hotel = JSON.parse(hotelInput.value);
    } catch (e) {
      throw new Error('Invalid JSON in hotel field: ' + e.message);
    }
    try {
      events = JSON.parse(eventsInput.value);
    } catch (e) {
      throw new Error('Invalid JSON in events field: ' + e.message);
    }
    return {
      hotel: hotel,
      events: events,
      proseText: proseInput.value,
      morningDate: morningDateEl.value,
    };
  }

  async function submitHandover(payload) {
    lastPayload = payload;
    inputsDirty = false;
    clearError();
    setLoading(true);
    try {
      var res = await fetch('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      var body = null;
      try {
        body = await res.json();
      } catch (_ignored) {
        body = null;
      }

      if (!res.ok) {
        var reqSuffix = body && body.requestId ? ' (requestId: ' + body.requestId + ')' : '';
        var errMsg;
        if (res.status >= 500) {
          if (res.status === 504 || (body && body.code === 'LLM_TIMEOUT')) {
            errMsg = 'Handover generation timed out. Please retry in a moment.';
          } else if (body && body.code === 'GROUNDING_VERIFICATION_FAILED') {
            errMsg = 'Generated handover failed grounding verification and was blocked for safety. Please retry.';
          } else if (body && body.code === 'MISSING_API_KEY') {
            errMsg = 'Handover generation service is not configured.';
          } else {
            errMsg = 'AI generation service is temporarily unavailable. Please retry in a moment.';
          }
        } else if (
          res.status === 400 &&
          body &&
          body.code === 'VALIDATION_ERROR' &&
          Array.isArray(body.details) &&
          body.details.length > 0
        ) {
          var summary = body.details
            .slice(0, 4)
            .map(function (d) {
              var path = d && d.path ? d.path : 'payload';
              var msg = d && d.message ? d.message : 'invalid value';
              return path + ' — ' + msg;
            })
            .join('; ');
          if (body.details.length > 4) {
            summary += '; +' + (body.details.length - 4) + ' more issue(s)';
          }
          errMsg = 'Invalid request payload: ' + summary;
        } else {
          errMsg = body && body.error ? body.error : 'Request failed with HTTP ' + res.status;
        }
        showError(errMsg + reqSuffix);
        return;
      }

      renderHandover(body);
    } catch (err) {
      showError('Network error: ' + (err && err.message ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  }

  async function loadSampleData() {
    clearError();
    sampleStatusEl.textContent = 'Loading sample dataset from /sample/...';
    try {
      var responses = await Promise.all([
        fetch('/sample/events.json'),
        fetch('/sample/night-logs.md'),
      ]);
      if (!responses[0].ok || !responses[1].ok) {
        throw new Error('Failed to load sample files (HTTP ' + responses[0].status + '/' + responses[1].status + ')');
      }
      var eventsJson = await responses[0].json();
      var proseText = await responses[1].text();

      hotelInput.value = JSON.stringify(eventsJson.hotel, null, 2);
      eventsInput.value = JSON.stringify(eventsJson.events, null, 2);
      proseInput.value = proseText;
      sampleStatusEl.textContent =
        'Loaded sample: ' + eventsJson.hotel.name + ' (' + eventsJson.events.length + ' events + night-logs.md).';
    } catch (err) {
      sampleStatusEl.textContent = 'Could not load sample dataset automatically; paste JSON/prose below.';
      hotelInput.value = JSON.stringify(
        { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
        null,
        2,
      );
      eventsInput.value = '[]';
      proseInput.value = '';
      showError(err && err.message ? err.message : 'Sample fetch failed');
    }
  }

  btnGenerate.addEventListener('click', function () {
    try {
      var payload = buildPayloadFromInputs();
      submitHandover(payload);
    } catch (err) {
      showError(err.message);
    }
  });

  btnMay29.addEventListener('click', function () {
    morningDateEl.value = '2026-05-29';
    try {
      submitHandover(buildPayloadFromInputs());
    } catch (err) {
      showError(err.message);
    }
  });

  btnMay30.addEventListener('click', function () {
    morningDateEl.value = '2026-05-30';
    try {
      submitHandover(buildPayloadFromInputs());
    } catch (err) {
      showError(err.message);
    }
  });

  btnLoadSample.addEventListener('click', function () {
    loadSampleData();
  });

  btnEmptyFeed.addEventListener('click', function () {
    eventsInput.value = '[]';
    proseInput.value = '';
    inputsDirty = false;
    sampleStatusEl.textContent = 'Empty feed loaded (0 events, no prose log).';
    try {
      submitHandover(buildPayloadFromInputs());
    } catch (err) {
      showError(err.message);
    }
  });

  btnXssTest.addEventListener('click', function () {
    var events;
    try {
      events = JSON.parse(eventsInput.value || '[]');
      if (!Array.isArray(events)) throw new Error('events must be an array');
    } catch (err) {
      showError('Cannot append XSS test event: ' + err.message);
      return;
    }
    var alreadyExists = events.some(function (ev) {
      return ev && ev.id === 'evt_xss_test';
    });
    if (alreadyExists) {
      sampleStatusEl.textContent = 'XSS test event (evt_xss_test) is already in the payload.';
      document.getElementById('payloadDetails').setAttribute('open', 'open');
      return;
    }
    var morning = morningDateEl.value || '2026-05-30';
    events.push({
      id: 'evt_xss_test',
      timestamp: morning + 'T02:00:00+08:00',
      type: 'guest_message',
      room: '101',
      guest: '<b>XSS Probe</b>',
      description: 'Raw HTML test: <img src=x onerror="alert(1)"><script>alert(\\'xss\\')</script><b>bold</b>',
      status: 'pending',
    });
    eventsInput.value = JSON.stringify(events, null, 2);
    inputsDirty = true;
    sampleStatusEl.textContent = 'Appended evt_xss_test. Click "Generate Handover" to verify literal escaped rendering.';
    document.getElementById('payloadDetails').setAttribute('open', 'open');
  });

  btnRetry.addEventListener('click', function () {
    if (!inputsDirty && lastPayload) {
      submitHandover(lastPayload);
      return;
    }
    try {
      submitHandover(buildPayloadFromInputs());
    } catch (err) {
      showError(err.message);
    }
  });

  loadSampleData();
})();
`;
