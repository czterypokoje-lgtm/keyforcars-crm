/*
 * Key For Cars webshop chat - the widget for the WooCommerce shops
 * (keyforcars.nl, klapsleutels.nl). One line in WordPress (WPCode footer):
 *
 *   <script src="https://keyforcars-crm.vercel.app/embed/kfc-chat.js" defer></script>
 *
 * Optional on the script tag:
 *   data-accent="#F48C19"  the shop's orange (default)
 *   data-home="SELECTOR"   put a kenteken block after that element, on the home page only
 * The API is the script's own origin (/api/chat, /api/chat/contact, /api/widget/*).
 *
 * A kenteken starts the request funnel (kfc-funnel.js, loaded from the same
 * origin): car, service, price, contact details, and a lead in the CRM. When
 * that file does not load, the kenteken goes to the chat as before. The shop's
 * own kenteken block (.kc-kenteken on klapsleutels.nl) gets a button to the funnel.
 *
 * Looks like the shop it sits on: the page's own font (Exo), the black header
 * and orange accent of both shops. The launcher stacks above the WhatsApp
 * button (WP WhatsApp Chat, .qlwapp__button) instead of covering it. Phones get
 * a full-screen sheet with 16px inputs (no iOS zoom) and safe-area padding.
 *
 * Shadow DOM, so the theme cannot restyle it. The conversation lives in
 * sessionStorage only. Text from the server is set with textContent, never as
 * HTML; only **bold** becomes <strong>. Links only to the two shops.
 */
(function () {
  if (window.__kfcChat) return;
  window.__kfcChat = true;

  var script = document.currentScript || document.querySelector('script[src*="kfc-chat.js"]');
  var API = new URL(script.src).origin;
  var ACCENT = /^#[0-9a-fA-F]{6}$/.test(script.getAttribute('data-accent') || '') ? script.getAttribute('data-accent') : '#F48C19';
  var STORE = 'kfc-chat-v2';
  var MAX_TURNS = 12;
  var PHONE = '072-5723101';
  var PHONE_TEL = '+31725723101';
  var HOURS = 'ma 10:00\u201318:00, di t/m vr 09:00\u201318:00 en za 09:00\u201317:00';
  var SITE = /(^|\.)keyforcars\.nl$/.test(location.hostname) ? 'keyforcars.nl' : 'klapsleutels.nl';

  var state = load() || fresh();
  var busy = false;
  var failed = false;
  var expanded = {};

  function fresh() { return { id: newId(), messages: [], extras: {} }; }
  function newId() {
    var u = window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return ((Math.random() * 16) | 0).toString(16); });
    return 'web-' + u.toLowerCase();
  }
  function load() {
    try {
      var s = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      return s && Array.isArray(s.messages) && typeof s.id === 'string' ? { id: s.id, messages: s.messages, extras: s.extras || {} } : null;
    } catch (e) { return null; }
  }
  function save() { try { sessionStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* private mode */ } }

  /* \u2500\u2500 icons (inline SVG, stroke = currentColor) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

  var I = {
    chat: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
    key: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 20 3m-3 3 2 2m-5 1 2 2"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    reset: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
    help: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M9.2 9a3 3 0 1 1 4.3 2.7c-.9.4-1.5 1.1-1.5 2.1V15"/><path d="M12 18.5v.01"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
    phone: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
    mail: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>',
  };

  /* \u2500\u2500 host and styles \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

  var host = document.createElement('div');
  host.setAttribute('data-kfc-chat', '');
  var pageFont = '';
  try { pageFont = getComputedStyle(document.body).fontFamily || ''; } catch (e) { /* ignore */ }
  host.style.setProperty('--kfc-font', pageFont ? pageFont + ', system-ui, sans-serif' : 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif');
  host.style.setProperty('--kfc-accent', ACCENT);
  document.body.appendChild(host);
  var root = host.attachShadow({ mode: 'open' });

  var css = [
    ':host{all:initial;--ink:#111214;--ink-2:#3f434a;--muted:#6b7079;--line:#e6e7ea;--soft:#f5f5f6;--ok:#1f7a3a;--ok-bg:#e8f5ec;--warn:#8a5200;--warn-bg:#fff3e0;--lift:24px}',
    '*,*::before,*::after{box-sizing:border-box}',
    '.root{font-family:var(--kfc-font);color:var(--ink);font-size:15px;line-height:1.45;-webkit-font-smoothing:antialiased}',
    'button,input{font:inherit;color:inherit}',
    'button{cursor:pointer}',
    ':focus-visible{outline:2px solid var(--kfc-accent);outline-offset:2px}',

    /* launcher */
    '.launch{position:fixed;right:20px;bottom:var(--lift);z-index:2147483000;display:flex;align-items:center;gap:10px;height:48px;padding:0 18px 0 14px;border:0;border-radius:999px;background:var(--ink);color:#fff;font-weight:600;font-size:15px;letter-spacing:.1px;box-shadow:0 8px 24px rgba(17,18,20,.28),0 2px 6px rgba(17,18,20,.18);transition:transform .15s ease,box-shadow .15s ease}',
    '.launch:hover{transform:translateY(-1px);box-shadow:0 12px 28px rgba(17,18,20,.32),0 2px 6px rgba(17,18,20,.2)}',
    '.launch .dot{display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--kfc-accent);color:#111}',
    '.launch[hidden]{display:none}',
    '.launch .m{display:none;place-items:center}.launch .m svg{width:26px;height:26px}',

    /* panel */
    '.panel{position:fixed;right:20px;bottom:20px;z-index:2147483001;width:392px;height:min(640px,calc(100vh - 40px));display:flex;flex-direction:column;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 64px rgba(17,18,20,.28),0 4px 12px rgba(17,18,20,.12);opacity:0;transform:translateY(12px) scale(.98);transform-origin:bottom right;pointer-events:none;transition:opacity .18s ease,transform .18s ease}',
    '.panel.open{opacity:1;transform:none;pointer-events:auto}',
    '.head{display:flex;align-items:center;gap:12px;padding:14px 12px 14px 16px;background:var(--ink);color:#fff}',
    '.avatar{flex:none;display:grid;place-items:center;width:38px;height:38px;border-radius:50%;background:var(--kfc-accent);color:#111}',
    '.who{flex:1;min-width:0}',
    '.who b{display:block;font-size:15.5px;font-weight:700;letter-spacing:.1px}',
    '.who span{display:flex;align-items:center;gap:6px;font-size:12.5px;color:rgba(255,255,255,.72);white-space:nowrap}',
    '.who span::before{content:"";width:7px;height:7px;border-radius:50%;background:#3ccf6e;box-shadow:0 0 0 3px rgba(60,207,110,.18)}',
    '.icon{display:grid;place-items:center;width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:rgba(255,255,255,.8)}',
    '.icon:hover{background:rgba(255,255,255,.1);color:#fff}',

    '.log{position:relative;flex:1;overflow-y:auto;overscroll-behavior:contain;padding:18px 16px 8px;display:flex;flex-direction:column;gap:10px;scroll-behavior:smooth}',
    '.msg{max-width:88%;padding:10px 13px;border-radius:14px;font-size:14.5px;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.msg.bot{align-self:flex-start;background:var(--soft);color:var(--ink);border-bottom-left-radius:4px}',
    '.msg.me{align-self:flex-end;background:var(--ink);color:#fff;border-bottom-right-radius:4px}',
    '.msg strong{font-weight:700}',

    /* empty state */
    '.hero{padding:6px 2px 4px}',
    '.hero h2{margin:0 0 4px;font-size:19px;line-height:1.25;font-weight:700;letter-spacing:-.1px}',
    '.hero p{margin:0 0 14px;color:var(--muted);font-size:14px}',
    '.plate{display:flex;align-items:stretch;height:52px;border:2px solid var(--ink);border-radius:8px;overflow:hidden;background:#f7c600;box-shadow:0 1px 0 rgba(0,0,0,.04)}',
    '.plate:focus-within{box-shadow:0 0 0 3px color-mix(in srgb,var(--kfc-accent) 45%,transparent)}',
    '.eu{flex:none;width:34px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding-bottom:6px;background:#1f4aa8;color:#fff;font-size:12px;font-weight:700;letter-spacing:.5px}',
    '.eu i{display:block;width:14px;height:14px;margin-bottom:5px;border-radius:50%;border:1.5px dotted #f7c600}',
    '.plate input{flex:1;min-width:0;border:0;background:transparent;padding:0 10px;font-size:22px;font-weight:800;letter-spacing:2px;text-transform:uppercase;text-align:center;color:#111;font-family:"Kenteken","Arial Narrow",Arial,sans-serif;outline:none}',
    '.plate input::placeholder{color:rgba(17,17,17,.35)}',
    '.plate button{flex:none;border:0;padding:0 16px;background:var(--ink);color:#fff;font-weight:600;font-size:14.5px}',
    '.plate button:hover{background:#000}',
    '.or{margin:16px 0 8px;font-size:12.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px;font-weight:600}',
    '.chips{display:flex;flex-wrap:wrap;gap:8px}',
    '.chip{border:1px solid var(--line);background:#fff;border-radius:999px;padding:7px 12px;font-size:13.5px;color:var(--ink-2);transition:border-color .12s ease,color .12s ease}',
    '.chip:hover{border-color:var(--kfc-accent);color:var(--ink)}',

    /* product cards */
    '.cards{display:flex;flex-direction:column;gap:8px;align-self:stretch}',
    '.card{display:flex;align-items:center;gap:12px;padding:10px;border:1px solid var(--line);border-radius:12px;background:#fff;color:inherit;text-decoration:none;transition:border-color .12s ease,box-shadow .12s ease}',
    'a.card:hover{border-color:#cfd1d6;box-shadow:0 4px 14px rgba(17,18,20,.07)}',
    '.thumb{flex:none;width:60px;height:60px;border-radius:8px;background:var(--soft);display:grid;place-items:center;overflow:hidden;color:#b4b7bd}',
    '.thumb img{width:100%;height:100%;object-fit:contain;mix-blend-mode:multiply}',
    '.info{flex:1;min-width:0}',
    '.title{font-size:13.5px;font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    '.meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin-top:6px}',
    '.price{font-size:15px;font-weight:700}',
    '.price.hidden{font-size:12.5px;font-weight:600;color:var(--muted)}',
    '.fit{display:inline-flex;align-items:center;gap:4px;padding:2px 8px 2px 6px;border-radius:999px;font-size:11.5px;font-weight:600}',
    '.fit.ok{background:var(--ok-bg);color:var(--ok)}.fit.chk{background:var(--warn-bg);color:var(--warn)}',
    '.go{flex:none;color:#9ba0a8}',
    '.alt{margin-top:5px;font-size:12px;color:var(--muted)}.alt a{color:var(--ink);font-weight:600;text-decoration:underline;text-underline-offset:2px}',
    '.more{align-self:flex-start;border:0;background:transparent;padding:2px 2px;font-size:13px;font-weight:600;color:var(--ink-2);text-decoration:underline;text-underline-offset:3px}',

    /* contact boxes */
    '.box{align-self:stretch;border:1px solid var(--line);border-radius:12px;padding:12px;background:#fff;font-size:14px}',
    '.box p{margin:0 0 10px;color:var(--ink-2)}',
    '.row{display:flex;gap:8px;flex-wrap:wrap}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:40px;padding:0 14px;border-radius:10px;border:1px solid var(--ink);background:var(--ink);color:#fff;font-size:14px;font-weight:600;text-decoration:none}',
    '.btn.ghost{background:#fff;color:var(--ink);border-color:var(--line)}',
    '.btn:disabled{opacity:.55;cursor:default}',
    '.field{flex:1;min-width:160px;height:40px;border:1px solid #cfd1d6;border-radius:10px;padding:0 12px;font-size:16px;background:#fff}',
    '.field:focus{border-color:var(--ink);outline:none}',
    '.err{margin-top:8px;font-size:13px;color:#b42318}',
    '.done{display:flex;align-items:center;gap:8px;color:var(--ok);font-weight:600}',

    /* typing */
    '.typing{align-self:flex-start;display:flex;gap:4px;padding:12px 14px;background:var(--soft);border-radius:14px;border-bottom-left-radius:4px}',
    '.typing i{width:7px;height:7px;border-radius:50%;background:#9ba0a8;animation:b 1s infinite ease-in-out}',
    '.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}',
    '@keyframes b{0%,80%,100%{transform:translateY(0);opacity:.5}40%{transform:translateY(-4px);opacity:1}}',

    /* composer */
    '.foot{padding:10px 12px 8px;border-top:1px solid var(--line);background:#fff}',
    '.compose{display:flex;align-items:center;gap:8px;padding:4px 4px 4px 14px;border:1px solid #cfd1d6;border-radius:14px;background:#fff}',
    '.compose:focus-within{border-color:var(--ink)}',
    '.compose input{flex:1;min-width:0;border:0;outline:none;background:transparent;height:38px;font-size:16px}',
    '.compose input::placeholder{color:#9ba0a8}',
    '.compose button{flex:none;display:grid;place-items:center;width:38px;height:38px;border:0;border-radius:10px;background:var(--kfc-accent);color:#111}',
    '.compose button:disabled{background:var(--soft);color:#b4b7bd;cursor:default}',
    '.note{margin:7px 2px 0;font-size:11.5px;color:var(--muted);line-height:1.35}',

    '.panel.asking .log,.panel.asking .foot{display:none}',

    /* phones: full-screen sheet, icon-only launcher */
    '@media (max-width:640px){',
    '.launch{right:14px;width:54px;height:54px;padding:0;justify-content:center}',
    '.launch{background:var(--kfc-accent);color:#111;box-shadow:0 8px 22px rgba(17,18,20,.3)}.launch .label,.launch .dot{display:none}.launch .m{display:grid}',
    '.panel{inset:0;right:0;bottom:0;width:100%;height:100%;height:100dvh;border-radius:0;transform:translateY(24px)}',
    '.head{padding-top:max(14px,env(safe-area-inset-top))}',
    '.foot{padding-bottom:max(10px,env(safe-area-inset-bottom))}',
    '.msg{max-width:92%}',
    '}',
    '@media (prefers-reduced-motion:reduce){.panel,.launch,.card{transition:none}.typing i{animation:none}}',
  ].join('');

  root.innerHTML =
    '<style>' + css + '</style>' +
    '<div class="root">' +
    '<button class="launch" type="button" aria-haspopup="dialog" aria-label="Open de chat: welke sleutel past?"><span class="dot">' + I.key + '</span><span class="label">Welke sleutel past?</span><span class="m">' + I.chat + '</span></button>' +
    '<section class="panel" role="dialog" aria-modal="false" aria-label="Key For Cars assistent" aria-hidden="true">' +
    '<header class="head"><div class="avatar">' + I.key + '</div><div class="who"><b>Key For Cars</b><span>Assistent \u00B7 reageert direct</span></div>' +
    '<button class="icon reset" type="button" aria-label="Nieuw gesprek" title="Nieuw gesprek">' + I.reset + '</button>' +
    '<button class="icon x" type="button" aria-label="Sluiten" title="Sluiten">' + I.close + '</button></header>' +
    '<div class="funnel" hidden></div>' +
    '<div class="log" aria-live="polite"></div>' +
    '<form class="foot"><div class="compose"><input maxlength="500" placeholder="Stel uw vraag\u2026" aria-label="Uw vraag" autocomplete="off" enterkeyhint="send"><button type="submit" aria-label="Versturen">' + I.send + '</button></div>' +
    '<p class="note">AI-assistent: controleer belangrijke informatie. Dit gesprek wordt bewaard om u te helpen; deel geen betaalgegevens.</p></form>' +
    '</section></div>';

  var launch = root.querySelector('.launch');
  var panel = root.querySelector('.panel');
  var log = root.querySelector('.log');
  var form = root.querySelector('.foot');
  var input = form.querySelector('input');
  var sendBtn = form.querySelector('button');
  var mobile = window.matchMedia('(max-width: 640px)');
  var savedOverflow = null;

  function open(quiet) {
    if (panel.classList.contains('open')) return;
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    launch.hidden = true;
    if (mobile.matches) { savedOverflow = document.documentElement.style.overflow; document.documentElement.style.overflow = 'hidden'; }
    render();
    if (quiet === true) return; // the funnel takes the focus itself
    if (funnel && !funnel.active() && funnel.resume()) showFunnel();
    if (asking()) return;
    setTimeout(function () { if (!asking()) (state.messages.length ? input : root.querySelector('.plate input') || input).focus({ preventScroll: true }); }, 60);
  }
  function close() {
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    launch.hidden = false;
    if (savedOverflow !== null) { document.documentElement.style.overflow = savedOverflow; savedOverflow = null; }
    launch.focus({ preventScroll: true });
  }
  launch.addEventListener('click', function () { open(); });
  root.querySelector('.x').addEventListener('click', close);
  root.querySelector('.reset').addEventListener('click', function () {
    if (busy) return;
    if (funnel) funnel.reset();
    hideFunnel();
    state = fresh(); failed = false; expanded = {}; save(); render();
  });
  root.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel.classList.contains('open')) close(); });
  form.addEventListener('submit', function (e) { e.preventDefault(); send(input.value); });
  input.addEventListener('input', function () { sendBtn.disabled = busy || !input.value.trim(); });

  /*
   * Stack above any floating button already in the bottom-right corner, such as
   * WhatsApp: keyforcars.nl uses WP WhatsApp Chat (.qlwapp__button),
   * klapsleutels.nl its own a.whatsappbtn. Only visible, fixed elements near the
   * right edge in the lower half of the screen count.
   */
  var FLOATERS = '.qlwapp__button, .whatsappbtn, a[href*="wa.me"], a[href*="api.whatsapp.com"], [class*="whatsapp"], [id*="whatsapp"]';
  function fixedish(e) {
    for (var n = e; n && n !== document.body; n = n.parentElement) {
      var pos = getComputedStyle(n).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    }
    return false;
  }
  function placeLauncher() {
    var lift = 24;
    var vw = window.innerWidth, vh = window.innerHeight;
    var list = document.querySelectorAll(FLOATERS);
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (host.contains(e)) continue;
      var r = e.getBoundingClientRect();
      if (!r.width || !r.height || r.right < vw - 160 || r.top < vh / 2 || r.top > vh) continue;
      if (!fixedish(e)) continue;
      lift = Math.max(lift, Math.round(vh - r.top + 12));
    }
    launch.style.bottom = lift + 'px';
  }
  placeLauncher();
  window.addEventListener('resize', placeLauncher);
  var tries = 0;
  var t = setInterval(function () { placeLauncher(); if (++tries > 20) clearInterval(t); }, 500);
  window.addEventListener('scroll', function () { if (tries > 20) placeLauncher(); }, { passive: true });

  /* -- the request funnel (kfc-funnel.js) ------------------------------- */

  var funnel = null;
  var funnelLoad = new Promise(function (resolve) {
    var tag = document.createElement('script');
    tag.src = API + '/embed/kfc-funnel.js';
    tag.async = true;
    tag.onload = function () {
      try {
        funnel = window.KfcFunnel.create({
          el: root.querySelector('.funnel'), root: root, api: API, site: SITE, phone: PHONE, phoneTel: PHONE_TEL, hours: HOURS,
          icon: function (name) { return svg(I[name]); },
          onLeave: function () { funnel.reset(); hideFunnel(); render(); },
          onProducts: function (car, isPlate) {
            funnel.reset();
            hideFunnel();
            if (full()) state = fresh();
            send(isPlate ? 'Mijn kenteken is ' + car + '. Welke sleutel past?' : 'Mijn auto is een ' + car + '. Welke sleutel past?');
          },
          onSent: function (phone) {
            if (!state.messages.length) return;
            Object.keys(state.extras).forEach(function (k) { if (state.extras[k].lead) state.extras[k].sent = true; });
            save();
            // The lead is in the CRM already; this puts the number on the conversation next to it.
            fetch(API + '/api/chat/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: state.id, phone: phone }) }).catch(function () { /* the lead has it */ });
          },
        });
      } catch (e) { funnel = null; }
      resolve();
      if (!funnel || busy || !panel.classList.contains('open')) return;
      if (!asking() && funnel.resume()) showFunnel();
      else if (state.messages.length) render(true); // the buttons that lead to the funnel
    };
    tag.onerror = function () { resolve(); };
    document.head.appendChild(tag);
  });
  function asking() { return panel.classList.contains('asking'); }
  function showFunnel() { panel.classList.add('asking'); }
  function hideFunnel() { panel.classList.remove('asking'); }
  function full() { return state.messages.filter(function (m) { return m.role === 'user'; }).length >= MAX_TURNS; }

  /** Open the panel on the funnel. Without the funnel the question goes to the chat, as it always did. */
  function ask(given, question) {
    open(true);
    Promise.race([funnelLoad, new Promise(function (r) { setTimeout(r, 4000); })]).then(function () {
      if (funnel) { showFunnel(); funnel.start(given); } else if (question) send(question);
    });
  }
  function askPlate(plate) { ask({ plate: plate }, 'Mijn kenteken is ' + plate + '. Welke sleutel past?'); }

  /* \u2500\u2500 rendering \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svg(markup) { var s = document.createElement('span'); s.innerHTML = markup; return s.firstChild; }
  function rich(node, text) {
    String(text).split(/(\*\*[^*]+\*\*)/g).forEach(function (part) {
      if (/^\*\*[^*]+\*\*$/.test(part)) node.appendChild(el('strong', null, part.slice(2, -2)));
      else if (part) node.appendChild(document.createTextNode(part));
    });
    return node;
  }
  function safeUrl(u) {
    try { var x = new URL(u); return x.protocol === 'https:' && /(^|\.)(keyforcars|klapsleutels)\.nl$/.test(x.hostname) ? x.href : null; } catch (e) { return null; }
  }

  function hero() {
    var wrap = el('div', 'hero');
    wrap.appendChild(el('h2', null, 'Welke sleutel past op uw auto?'));
    wrap.appendChild(el('p', null, 'Vul uw kenteken in en kies wat u nodig heeft. Daarna ziet u de prijs, of wij bellen u erover.'));
    var f = el('form', 'plate');
    var eu = el('span', 'eu');
    eu.appendChild(el('i'));
    eu.appendChild(document.createTextNode('NL'));
    var plate = el('input');
    plate.placeholder = '12-ABC-3';
    plate.maxLength = 10;
    plate.autocomplete = 'off';
    plate.setAttribute('autocapitalize', 'characters');
    plate.setAttribute('enterkeyhint', 'search');
    plate.setAttribute('aria-label', 'Kenteken');
    var go = el('button', null, 'Zoek');
    go.type = 'submit';
    f.appendChild(eu); f.appendChild(plate); f.appendChild(go);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = plate.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
      if (v.replace(/-/g, '').length >= 4) askPlate(v);
      else plate.focus();
    });
    wrap.appendChild(f);
    wrap.appendChild(el('div', 'or', 'Of kies een onderwerp'));
    var chips = el('div', 'chips');
    [['Sleutel kwijt', 'Ik ben mijn autosleutel kwijt.', 'sleutels-kwijt'], ['Behuizing kapot', 'De behuizing van mijn sleutel is kapot.', 'behuizing'], ['Extra sleutel laten maken', 'Ik wil een extra sleutel laten maken.', 'extra-sleutel'], ['Zakelijk bestellen', 'Ik heb een autobedrijf en wil zakelijk bestellen.']].forEach(function (c) {
      var b = el('button', 'chip', c[0]);
      b.type = 'button';
      b.addEventListener('click', function () { if (c[2]) ask({ service: c[2] }, c[1]); else send(c[1]); });
      chips.appendChild(b);
    });
    wrap.appendChild(chips);
    return wrap;
  }

  function card(p) {
    var href = safeUrl(p.path);
    var a = el(href ? 'a' : 'div', 'card');
    if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener'; }
    var th = el('div', 'thumb');
    if (p.image && safeUrl(p.image)) { var img = el('img'); img.src = p.image; img.alt = ''; img.loading = 'lazy'; th.appendChild(img); }
    else th.appendChild(svg(I.key));
    a.appendChild(th);
    var info = el('div', 'info');
    info.appendChild(el('div', 'title', p.title));
    var meta = el('div', 'meta');
    var hiddenPrice = p.priceEur == null;
    meta.appendChild(el('span', 'price' + (hiddenPrice ? ' hidden' : ''), hiddenPrice ? 'Prijs na inloggen' : p.price));
    var ok = p.fit === 'fits';
    var badge = el('span', 'fit ' + (ok ? 'ok' : 'chk'));
    badge.appendChild(svg(ok ? I.check : I.help));
    badge.appendChild(document.createTextNode(ok ? 'Past volgens lijst' : 'Passing controleren'));
    meta.appendChild(badge);
    info.appendChild(meta);
    var alt = p.consumerUrl && safeUrl(p.consumerUrl);
    if (alt) {
      var line = el('div', 'alt', 'Particulier? ');
      var l = el('a', null, 'Bestel via klapsleutels.nl');
      l.href = alt; l.target = '_blank'; l.rel = 'noopener';
      l.addEventListener('click', function (e) { e.stopPropagation(); });
      line.appendChild(l);
      info.appendChild(line);
    }
    a.appendChild(info);
    if (href) { var go = el('span', 'go'); go.appendChild(svg(I.chevron)); a.appendChild(go); }
    return a;
  }

  function cards(list, index) {
    var wrap = el('div', 'cards');
    var show = expanded[index] ? list : list.slice(0, 3);
    show.forEach(function (p) { wrap.appendChild(card(p)); });
    if (list.length > show.length) {
      var more = el('button', 'more', 'Toon nog ' + (list.length - show.length));
      more.type = 'button';
      more.addEventListener('click', function () { expanded[index] = true; render(true); });
      wrap.appendChild(more);
    }
    return wrap;
  }

  function contactBox(h) {
    var box = el('div', 'box');
    box.appendChild(el('p', null, 'Een collega helpt u graag verder' + (h && h.hours ? ' (' + h.hours + ').' : '.')));
    var row = el('div', 'row');
    var tel = el('a', 'btn');
    tel.href = 'tel:' + String((h && h.phoneTel) || PHONE_TEL).replace(/[^+\d]/g, '');
    tel.appendChild(svg(I.phone));
    tel.appendChild(document.createTextNode('Bel ' + ((h && h.phone) || PHONE)));
    row.appendChild(tel);
    if (h && h.email && /^[^@\s]+@[^@\s]+$/.test(h.email)) {
      var mail = el('a', 'btn ghost');
      mail.href = 'mailto:' + h.email;
      mail.appendChild(svg(I.mail));
      mail.appendChild(document.createTextNode('Mail ons'));
      row.appendChild(mail);
    }
    box.appendChild(row);
    return box;
  }

  /** Under the products: the same car, made or programmed by the workshop. */
  function helpBox(index) {
    var box = el('div', 'box');
    box.appendChild(el('p', null, 'Liever door ons laten maken, of twijfelt u of het past?'));
    var b = el('button', 'btn', 'Vraag uw prijs aan');
    b.type = 'button';
    b.addEventListener('click', function () {
      // The last kenteken typed before these products, if there was one.
      var plate = '';
      for (var i = index; i >= 0 && !plate; i--) {
        var m = state.messages[i].role === 'user' && /kenteken is ([A-Z0-9-]{4,10})/i.exec(state.messages[i].content);
        if (m) plate = m[1];
      }
      ask({ plate: plate });
    });
    box.appendChild(b);
    return box;
  }

  function leadBox(index) {
    var box = el('form', 'box');
    if (state.extras[index] && state.extras[index].sent) {
      var d = el('div', 'done');
      d.appendChild(svg(I.check));
      d.appendChild(document.createTextNode('Bedankt, een collega belt u terug.'));
      box.appendChild(d);
      return box;
    }
    if (funnel) {
      var d2 = state.extras[index].lead;
      box.appendChild(el('p', null, 'Laat uw gegevens achter, dan belt een collega u terug.'));
      var start = el('button', 'btn', 'Gegevens achterlaten');
      start.type = 'button';
      start.addEventListener('click', function () {
        ask({ plate: d2.plate, car: d2.brand ? { make: d2.brand, model: d2.model || null, year: Number(d2.year) || null } : null, message: d2.problem });
      });
      box.appendChild(start);
      return box;
    }
    box.appendChild(el('p', null, 'Laat uw nummer achter, dan belt een collega u terug.'));
    var row = el('div', 'row');
    var phone = el('input', 'field');
    phone.type = 'tel'; phone.autocomplete = 'tel'; phone.inputMode = 'tel'; phone.placeholder = '06 12 34 56 78'; phone.maxLength = 20; phone.required = true;
    phone.setAttribute('aria-label', 'Telefoonnummer');
    var ok = el('button', 'btn', 'Bel mij terug');
    ok.type = 'submit';
    row.appendChild(phone); row.appendChild(ok);
    box.appendChild(row);
    var err = el('div', 'err');
    box.appendChild(err);
    box.addEventListener('submit', function (e) {
      e.preventDefault();
      ok.disabled = true;
      err.textContent = '';
      fetch(API + '/api/chat/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: state.id, phone: phone.value }) })
        .then(function (r) {
          if (!r.ok) throw new Error(String(r.status));
          state.extras[index] = Object.assign({}, state.extras[index], { sent: true });
          save();
          render(true);
        })
        .catch(function () { ok.disabled = false; err.textContent = 'Dit nummer lukt niet. Controleer het, of bel ons: ' + PHONE + '.'; });
    });
    return box;
  }

  function render(keepScroll) {
    var top = log.scrollTop;
    log.textContent = '';
    if (!state.messages.length) log.appendChild(hero());
    state.messages.forEach(function (m, i) {
      log.appendChild(rich(el('div', 'msg ' + (m.role === 'user' ? 'me' : 'bot')), m.content));
      var x = state.extras[i];
      if (x && x.products && x.products.length) { log.appendChild(cards(x.products, i)); if (funnel && !x.lead) log.appendChild(helpBox(i)); }
      if (x && x.handover) log.appendChild(contactBox(x.handover));
      if (x && x.lead) log.appendChild(leadBox(i));
    });
    if (failed) log.appendChild(el('div', 'msg bot', 'Dat lukte nu niet. Probeer het opnieuw, of bel ons op ' + PHONE + '.'));
    if (busy) { var ty = el('div', 'typing'); ty.setAttribute('aria-label', 'Assistent typt'); ty.appendChild(el('i')); ty.appendChild(el('i')); ty.appendChild(el('i')); log.appendChild(ty); }
    input.disabled = busy || full();
    input.placeholder = full() ? 'Bel ons voor verdere hulp: ' + PHONE : 'Stel uw vraag\u2026';
    sendBtn.disabled = busy || full() || !input.value.trim();
    if (keepScroll) log.scrollTop = top;
    else if (!busy && state.messages.length && state.messages[state.messages.length - 1].role === 'assistant') {
      // A new answer: show it from its first line (the question just above it), not scrolled past to the last card.
      var mine = log.querySelectorAll('.msg.me');
      var q = mine[mine.length - 1];
      log.scrollTop = q ? q.offsetTop - 12 : log.scrollHeight;
    } else log.scrollTop = log.scrollHeight;
  }

  /* \u2500\u2500 talking to the CRM \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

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
        // Take the unanswered question back out, so the history stays user/assistant in turn.
        state.messages.pop();
        input.value = text;
        failed = true;
      })
      .then(function () {
        busy = false;
        save();
        render();
        if (!mobile.matches && !asking()) input.focus({ preventScroll: true });
      });
  }

  /* -- on the page itself ----------------------------------------------- */

  var BLOCK_CSS = ':host{all:initial;display:block}*{box-sizing:border-box}' +
    '.b{font-family:var(--kfc-font);color:#fff;background:#232b45;border-radius:8px;text-align:left}' +
    '.b h2{margin:0 0 6px;font-size:24px;line-height:1.25;font-weight:700}.b p{margin:0;font-size:16px;line-height:1.45;color:#e5e8f0}' +
    'button,input{font:inherit}button{min-height:50px;padding:0 22px;border:0;border-radius:6px;background:var(--kfc-accent);color:#111;font-size:17px;font-weight:700;cursor:pointer}' +
    'button:hover{filter:brightness(.96)}:focus-visible{outline:3px solid #fff;outline-offset:2px}' +
    '.home{width:calc(100% - 30px);max-width:1240px;margin:24px auto;padding:28px 32px}.home form{display:flex;gap:14px;margin-top:18px}' +
    '.pl{flex:1;display:flex;height:60px;border-radius:6px;overflow:hidden;background:#f5c800}.pl:focus-within{outline:3px solid #fff;outline-offset:2px}' +
    '.pl span{flex:0 0 46px;display:grid;place-items:center;background:#2a43a0;font:700 15px/1 Arial,sans-serif}' +
    '.pl input{flex:1;min-width:0;border:0;outline:0;background:transparent;text-align:center;font:700 28px/1 Arial,sans-serif;letter-spacing:3px;text-transform:uppercase;color:#222}.pl input::placeholder{color:#7a6410;opacity:1}' +
    '.home button{flex:1;height:60px}.home .e{margin-top:10px;font-size:15px;color:#ffd9d4}.home .e:empty{display:none}' +
    '.cta{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:14px;padding:16px 20px;border:1px solid rgba(255,255,255,.28)}.cta b{display:block;font-size:18px;line-height:1.3}.cta button{flex:none}' +
    '@media (max-width:767px){.home{width:auto;margin:16px 12px;padding:22px 18px}.home form,.cta{flex-direction:column;align-items:stretch}.pl,.home button{flex:none}}';

  function block(markup) {
    var h = document.createElement('div');
    h.setAttribute('data-kfc-block', '');
    h.style.setProperty('--kfc-font', host.style.getPropertyValue('--kfc-font'));
    h.style.setProperty('--kfc-accent', ACCENT);
    h.attachShadow({ mode: 'open' }).innerHTML = '<style>' + BLOCK_CSS + '</style>' + markup;
    return h;
  }

  /** The kenteken block of a shop that has none of its own, after the element named in data-home. */
  function homeBlock() {
    var sel = script.getAttribute('data-home');
    var after = null;
    if (!sel || location.pathname !== '/') return;
    try { after = document.querySelector(sel); } catch (e) { return; }
    if (!after) return;
    var h = block('<section class="b home" aria-label="Aanvraag met kenteken"><h2>Autosleutel nodig? Begin met uw kenteken</h2>' +
      '<p>Extra sleutel, alle sleutels kwijt of een reparatie: kies wat u nodig heeft en wij bellen u.</p>' +
      '<form novalidate><label class="pl"><span>NL</span><input placeholder="12-ABC-3" maxlength="10" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Kenteken"></label>' +
      '<button type="submit">Verder</button></form><div class="e" role="alert"></div></section>');
    var r = h.shadowRoot, plate = r.querySelector('input'), err = r.querySelector('.e');
    r.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var v = plate.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      var ok = v.length >= 4 && v.length <= 8;
      err.textContent = ok ? '' : 'Vul een geldig kenteken in, bijvoorbeeld 12-ABC-3.';
      if (ok) askPlate(v); else plate.focus();
    });
    after.parentNode.insertBefore(h, after.nextSibling);
  }

  /** The shop's own kenteken block shows products; this adds the way to a request under its answer. */
  function joinShopBlock(kc) {
    var out = kc.querySelector('.kc-result'), plate = kc.querySelector('.kc-input');
    if (!out || !plate || !window.MutationObserver) return;
    var h = block('<div class="b cta"><div><b></b><p></p></div><button type="button">Vraag uw prijs aan</button></div>');
    h.style.display = 'none';
    var asked = '';
    h.shadowRoot.querySelector('button').addEventListener('click', function () { askPlate(asked); });
    out.parentNode.insertBefore(h, out.nextSibling);
    new MutationObserver(function () {
      var v = plate.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      var car = out.querySelector('.kc-car');
      var show = v.length >= 4 && v.length <= 8 && (car || out.classList.contains('kc-error'));
      h.style.display = show ? 'block' : 'none';
      if (!show) return;
      asked = v;
      h.shadowRoot.querySelector('b').textContent = car ? 'Liever door ons laten maken?' : 'Wij helpen u ook zonder dit resultaat';
      h.shadowRoot.querySelector('p').textContent = 'Kies wat u nodig heeft en laat uw gegevens achter. Wij bellen u.';
    }).observe(out, { childList: true, attributes: true, attributeFilter: ['class'] });
  }

  function joinPage() {
    homeBlock();
    Array.prototype.forEach.call(document.querySelectorAll('.kc-kenteken'), joinShopBlock);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', joinPage); else joinPage();

  // Stay open across page views on a desktop; on a phone the full-screen sheet would hide the page the customer just opened.
  if (!mobile.matches && sessionStorage.getItem(STORE + ':open') === '1') open();
  panel.addEventListener('transitionend', function () { try { sessionStorage.setItem(STORE + ':open', panel.classList.contains('open') ? '1' : '0'); } catch (e) { /* ignore */ } });
})();
