/*
 * Key For Cars webshop chat \u2014 the widget for the WooCommerce shops
 * (keyforcars.nl, klapsleutels.nl). One line in WordPress (WPBakery "Raw HTML"
 * or WPCode footer):
 *
 *   <script src="https://<CRM>/embed/kfc-chat.js" defer></script>
 *
 * Optional: data-color="#e30613" on the script tag. The API is the script's own
 * origin (/api/chat, /api/chat/contact). Runs in a Shadow DOM so the shop theme
 * cannot restyle it. The conversation lives in sessionStorage only: closing the
 * tab ends it. All text from the server is put in with textContent, never as
 * HTML (only **bold** is turned into <strong>, after escaping).
 */
(function () {
  if (window.__kfcChat) return;
  window.__kfcChat = true;

  var script = document.currentScript || document.querySelector('script[src*="kfc-chat.js"]');
  var API = new URL(script.src).origin;
  var COLOR = (script.getAttribute('data-color') || '#e30613').replace(/[^#0-9a-fA-F]/g, '').slice(0, 7) || '#e30613';
  var STORE = 'kfc-chat-v1';
  var MAX_TURNS = 12;

  var state = load() || { id: newId(), messages: [], extras: {} };

  function newId() {
    var u = crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return ((Math.random() * 16) | 0).toString(16); });
    return 'web-' + u.toLowerCase();
  }
  function load() {
    try {
      var s = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      return s && Array.isArray(s.messages) && typeof s.id === 'string' ? Object.assign({ extras: {} }, s) : null;
    } catch (e) { return null; }
  }
  function save() { try { sessionStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* private mode */ } }

  /* \u2500\u2500 DOM \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

  var host = document.createElement('div');
  host.setAttribute('data-kfc-chat', '');
  document.body.appendChild(host);
  var root = host.attachShadow({ mode: 'open' });

  var css = '' +
    ':host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}' +
    '.btn{position:fixed;right:20px;bottom:20px;z-index:2147483000;background:' + COLOR + ';color:#fff;border:0;border-radius:999px;padding:13px 18px;font-size:15px;font-weight:600;box-shadow:0 6px 20px rgba(0,0,0,.25);cursor:pointer;display:flex;gap:8px;align-items:center}' +
    '.panel{position:fixed;right:20px;bottom:20px;z-index:2147483001;width:380px;max-width:calc(100vw - 24px);height:600px;max-height:calc(100vh - 40px);background:#fff;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.3);display:none;flex-direction:column;overflow:hidden;color:#1a1a1a}' +
    '.panel.open{display:flex}' +
    '.head{background:' + COLOR + ';color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between}' +
    '.head b{font-size:15px}.head small{display:block;opacity:.85;font-size:12px}' +
    '.x{background:transparent;border:0;color:#fff;font-size:22px;cursor:pointer;line-height:1}' +
    '.log{flex:1;overflow-y:auto;padding:12px;background:#f6f6f7;display:flex;flex-direction:column;gap:8px}' +
    '.m{max-width:85%;padding:9px 12px;border-radius:12px;font-size:14px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}' +
    '.m.a{background:#fff;border:1px solid #e4e4e7;align-self:flex-start}.m.u{background:' + COLOR + ';color:#fff;align-self:flex-end}' +
    '.cards{display:flex;flex-direction:column;gap:6px;align-self:stretch}' +
    '.card{display:flex;gap:10px;background:#fff;border:1px solid #e4e4e7;border-radius:10px;padding:8px;text-decoration:none;color:inherit}' +
    '.card img{width:56px;height:56px;object-fit:contain;flex:none;border-radius:6px;background:#fafafa}' +
    '.card .t{font-size:13px;font-weight:600;line-height:1.3}.card .p{font-size:13px;margin-top:3px}' +
    '.fit{display:inline-block;font-size:11px;padding:1px 6px;border-radius:999px;margin-top:4px}.fit.ok{background:#e7f6ec;color:#17652f}.fit.chk{background:#fff4e0;color:#8a5300}' +
    '.alt{font-size:12px;margin-top:3px}.alt a{color:' + COLOR + '}' +
    '.box{background:#fff;border:1px solid #e4e4e7;border-radius:10px;padding:10px;font-size:13px;align-self:stretch}' +
    '.box a{color:' + COLOR + ';font-weight:600}' +
    '.box input{width:100%;padding:8px;border:1px solid #ccc;border-radius:8px;font-size:14px;margin:6px 0}' +
    '.box button,.send{background:' + COLOR + ';color:#fff;border:0;border-radius:8px;padding:8px 12px;font-size:14px;cursor:pointer}' +
    '.plate{display:flex;gap:6px;margin-top:6px}.plate input{flex:1;text-transform:uppercase;background:#ffcc00;border:2px solid #222;border-radius:6px;font-weight:700;font-size:16px;padding:6px 8px;text-align:center;letter-spacing:1px;margin:0}' +
    '.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{background:#fff;border:1px solid #d4d4d8;border-radius:999px;padding:5px 10px;font-size:12px;cursor:pointer}' +
    '.foot{border-top:1px solid #e4e4e7;padding:8px;display:flex;gap:6px;background:#fff}' +
    '.foot input{flex:1;border:1px solid #d4d4d8;border-radius:8px;padding:9px;font-size:14px}' +
    '.note{font-size:11px;color:#71717a;padding:0 10px 8px;background:#fff}' +
    '.typing{font-size:13px;color:#71717a;align-self:flex-start}';

  root.innerHTML = '<style>' + css + '</style>' +
    '<button class="btn" type="button" aria-label="Open de chat"><span>\uD83D\uDCAC</span><span>Hulp nodig?</span></button>' +
    '<div class="panel" role="dialog" aria-label="Key For Cars assistent">' +
    '<div class="head"><div><b>Key For Cars assistent</b><small>AI-assistent \u00B7 antwoordt direct</small></div><button class="x" type="button" aria-label="Sluiten">\u00D7</button></div>' +
    '<div class="log" aria-live="polite"></div>' +
    '<form class="foot"><input maxlength="500" placeholder="Stel uw vraag\u2026" aria-label="Uw vraag"><button class="send" type="submit">Stuur</button></form>' +
    '<div class="note">AI-assistent. Dit gesprek wordt bewaard om u te helpen. Deel geen betaalgegevens in de chat.</div>' +
    '</div>';

  var btn = root.querySelector('.btn');
  var panel = root.querySelector('.panel');
  var log = root.querySelector('.log');
  var form = root.querySelector('.foot');
  var input = form.querySelector('input');
  var busy = false;
  var failed = false;

  btn.addEventListener('click', function () { panel.classList.add('open'); btn.style.display = 'none'; render(); input.focus(); });
  root.querySelector('.x').addEventListener('click', function () { panel.classList.remove('open'); btn.style.display = ''; });
  form.addEventListener('submit', function (e) { e.preventDefault(); send(input.value); });

  /* \u2500\u2500 rendering \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  /** Text with **bold**, built from text nodes: nothing from the server is parsed as HTML. */
  function rich(node, text) {
    String(text).split(/(\*\*[^*]+\*\*)/g).forEach(function (part) {
      if (/^\*\*[^*]+\*\*$/.test(part)) node.appendChild(el('strong', null, part.slice(2, -2)));
      else if (part) node.appendChild(document.createTextNode(part));
    });
    return node;
  }
  /** Links only to the two shops, https only. */
  function safeUrl(u) {
    try { var x = new URL(u); return x.protocol === 'https:' && /(^|\.)(keyforcars|klapsleutels)\.nl$/.test(x.hostname) ? x.href : null; } catch (e) { return null; }
  }

  function welcome() {
    log.appendChild(el('div', 'm a', 'Hallo! Ik ben de digitale assistent (AI) van Key For Cars. Vul uw kenteken in, dan zoek ik welke sleutels en onderdelen passen.'));
    var box = el('div', 'box');
    box.appendChild(el('div', null, 'Zoek op kenteken'));
    var row = el('form', 'plate');
    var plate = el('input');
    plate.placeholder = '12-ABC-3';
    plate.maxLength = 10;
    plate.setAttribute('aria-label', 'Kenteken');
    var go = el('button', null, 'Zoek');
    go.type = 'submit';
    row.appendChild(plate);
    row.appendChild(go);
    row.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = plate.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
      if (v.replace(/-/g, '').length >= 4) send('Mijn kenteken is ' + v + '. Welke sleutel past?');
    });
    box.appendChild(row);
    log.appendChild(box);
    var chips = el('div', 'chips');
    ['Sleutel kwijt', 'Behuizing kapot', 'Reservesleutel', 'Zakelijk bestellen'].forEach(function (t) {
      var c = el('button', 'chip', t);
      c.type = 'button';
      c.addEventListener('click', function () { send(t); });
      chips.appendChild(c);
    });
    log.appendChild(chips);
  }

  function cards(list) {
    var wrap = el('div', 'cards');
    list.forEach(function (p) {
      var href = safeUrl(p.path);
      var a = el(href ? 'a' : 'div', 'card');
      if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener'; }
      if (p.image && safeUrl(p.image)) { var img = el('img'); img.src = p.image; img.alt = ''; img.loading = 'lazy'; a.appendChild(img); }
      var body = el('div');
      body.appendChild(el('div', 't', p.title));
      body.appendChild(el('div', 'p', p.price));
      body.appendChild(el('span', 'fit ' + (p.fit === 'fits' ? 'ok' : 'chk'), p.fit === 'fits' ? 'Past volgens de lijst' : 'Passing nog controleren'));
      var alt = p.consumerUrl && safeUrl(p.consumerUrl);
      if (alt) {
        var line = el('div', 'alt', 'Particulier? ');
        var l = el('a', null, 'Bestel via klapsleutels.nl');
        l.href = alt; l.target = '_blank'; l.rel = 'noopener';
        l.addEventListener('click', function (e) { e.stopPropagation(); });
        line.appendChild(l);
        body.appendChild(line);
      }
      a.appendChild(body);
      wrap.appendChild(a);
    });
    return wrap;
  }

  function handoverBox(h) {
    var box = el('div', 'box');
    box.appendChild(el('div', null, h.say || 'Een collega helpt u verder.'));
    var line = el('div');
    line.style.marginTop = '6px';
    if (h.phone) {
      var tel = el('a', null, 'Bel ' + h.phone);
      tel.href = 'tel:' + String(h.phoneTel || h.phone).replace(/[^+\d]/g, '');
      line.appendChild(tel);
    }
    if (h.email && /^[^@\s]+@[^@\s]+$/.test(h.email)) {
      line.appendChild(document.createTextNode(' \u00B7 '));
      var mail = el('a', null, h.email);
      mail.href = 'mailto:' + h.email;
      line.appendChild(mail);
    }
    box.appendChild(line);
    return box;
  }

  function leadBox(index) {
    var box = el('form', 'box');
    if (state.extras[index] && state.extras[index].sent) {
      box.appendChild(el('div', null, 'Bedankt! Een collega neemt contact met u op.'));
      return box;
    }
    box.appendChild(el('div', null, 'Laat uw telefoonnummer achter, dan belt een collega u terug.'));
    var phone = el('input');
    phone.type = 'tel'; phone.autocomplete = 'tel'; phone.placeholder = '06 12 34 56 78'; phone.maxLength = 20; phone.required = true;
    var ok = el('button', null, 'Bel mij terug');
    ok.type = 'submit';
    var err = el('div');
    err.style.color = '#b91c1c';
    box.appendChild(phone); box.appendChild(ok); box.appendChild(err);
    box.addEventListener('submit', function (e) {
      e.preventDefault();
      ok.disabled = true;
      fetch(API + '/api/chat/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: state.id, phone: phone.value }) })
        .then(function (r) {
          if (!r.ok) throw new Error(String(r.status));
          state.extras[index] = Object.assign({}, state.extras[index], { sent: true });
          save();
          render();
        })
        .catch(function () { ok.disabled = false; err.textContent = 'Controleer het nummer, of bel ons zelf: 072-5723101.'; });
    });
    return box;
  }

  function render() {
    log.textContent = '';
    welcome();
    state.messages.forEach(function (m, i) {
      log.appendChild(rich(el('div', 'm ' + (m.role === 'user' ? 'u' : 'a')), m.content));
      var x = state.extras[i];
      if (x && x.products && x.products.length) log.appendChild(cards(x.products));
      if (x && x.handover) log.appendChild(handoverBox(x.handover));
      if (x && x.lead) log.appendChild(leadBox(i));
    });
    if (failed) log.appendChild(el('div', 'm a', 'Sorry, dat lukte nu niet. Probeer het opnieuw, of bel ons op 072-5723101.'));
    if (busy) log.appendChild(el('div', 'typing', 'Typt\u2026'));
    var full = state.messages.filter(function (m) { return m.role === 'user'; }).length >= MAX_TURNS;
    input.disabled = busy || full;
    input.placeholder = full ? 'Maximum bereikt: bel ons voor verdere hulp' : 'Stel uw vraag\u2026';
    log.scrollTop = log.scrollHeight;
  }

  /* \u2500\u2500 talking to the CRM \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

  function send(text) {
    text = String(text || '').trim().slice(0, 500);
    if (!text || busy) return;
    input.value = '';
    failed = false;
    state.messages.push({ role: 'user', content: text });
    busy = true;
    save();
    render();
    fetch(API + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: state.messages, conversationId: state.id, page: location.pathname }),
    })
      .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); })
      .then(function (res) {
        if (!res.ok || !res.body || typeof res.body.reply !== 'string') throw new Error('bad');
        state.messages.push({ role: 'assistant', content: res.body.reply });
        state.extras[state.messages.length - 1] = {
          products: Array.isArray(res.body.products) ? res.body.products.slice(0, 6) : [],
          handover: res.body.handover || null,
          lead: res.body.lead || null,
        };
      })
      .catch(function () {
        // Take the unanswered question back out, so the history the server checks stays user/assistant in turn.
        state.messages.pop();
        input.value = text;
        failed = true;
      })
      .then(function () { busy = false; save(); render(); });
  }
})();
