/*
 * Key For Cars kenteken funnel: plate -> car -> service -> price -> contact
 * details -> lead in the CRM. Runs inside the panel of kfc-chat.js, which loads
 * this file from the same CRM and falls back to the chat when it cannot.
 *
 *   KfcFunnel.create({ el, root, api, site, phone, phoneTel, hours, icon, onProducts, onLeave, onSent })
 *     -> { start({ plate, service, car, message }), resume(), reset(), active() }
 *
 * API (CRM, POST JSON): /api/widget/vehicle, /api/widget/quote, /api/widget/lead.
 * A price is only shown when the CRM returns one the office confirmed.
 * What the visitor types is kept in memory; sessionStorage holds the car and
 * the choices, never a name, phone number or address.
 */
(function () {
  'use strict';
  if (window.KfcFunnel) return;

  var STORE = 'kfc-funnel-v1';
  // [id, label, does the kind of key matter]. The CRM keeps the same list (src/lib/kfcWidget/lead.ts).
  var SERVICES = [
    ['extra-sleutel', 'Extra sleutel laten maken', true],
    ['sleutels-kwijt', 'Alle sleutels kwijt', true],
    ['behuizing', 'Behuizing kapot', false],
    ['reparatie', 'Afstandsbediening repareren', false],
    ['programmeren', 'Sleutel programmeren', true],
    ['contactslot', 'Contactslot vervangen of repareren', false],
    ['anders', 'Iets anders', false],
  ];
  var KEYS = [
    ['met_afstandsbediening', 'Sleutel met knoppen', 'Openen en sluiten op afstand'],
    ['zonder_afstandsbediening', 'Sleutel zonder knoppen', 'Alleen een sleutelbaard'],
    ['keyless', 'Startknop (keyless)', 'De sleutel blijft in uw zak'],
    ['', 'Weet ik niet', 'Wij zoeken het voor u uit'],
  ];
  var PRIVACY = {
    'klapsleutels.nl': 'https://www.klapsleutels.nl/privacy-policy/',
    'keyforcars.nl': 'https://www.keyforcars.nl/privacy-verklaring/',
  };

  var CSS = [
    '.funnel{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:14px 16px 18px;display:flex;flex-direction:column;gap:14px}',
    '.funnel[hidden]{display:none}',
    '.f-top{display:flex;align-items:center;gap:10px;min-height:32px;font-size:12.5px;color:var(--muted);font-weight:600}',
    '.f-bar{flex:1;height:4px;border-radius:4px;background:var(--line);overflow:hidden}',
    '.f-bar i{display:block;height:100%;background:var(--kfc-accent);transition:width .2s ease}',
    '.f-back{border:0;background:transparent;padding:6px 4px;margin:-6px -4px;font-size:13.5px;font-weight:600;color:var(--ink);text-decoration:underline;text-underline-offset:3px}',
    '.funnel h2{margin:0 0 4px;font-size:19px;line-height:1.25;font-weight:700;outline:none}',
    '.f-hint{margin:0;color:var(--muted);font-size:14px}',
    '.f-car{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:12px;background:var(--soft)}',
    '.f-car div{flex:1;min-width:0}',
    '.f-car b{display:block;font-size:15px;overflow-wrap:anywhere}',
    '.f-car span{font-size:13px;color:var(--muted)}',
    '.f-list{display:flex;flex-direction:column;gap:8px}',
    '.f-opt{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:50px;padding:9px 12px 9px 14px;border:1px solid #cfd1d6;border-radius:12px;background:#fff;text-align:left;font-size:15px;font-weight:600;transition:border-color .12s ease}',
    '.f-opt small{display:block;font-size:13px;font-weight:400;color:var(--muted)}',
    '.f-opt:hover{border-color:var(--ink)}',
    '.f-opt[aria-pressed="true"]{border-color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink)}',
    '.f-opt svg{flex:none;color:#9ba0a8}',
    '.f-link{align-self:flex-start;border:0;background:transparent;padding:4px 0;font-size:14px;font-weight:600;color:var(--ink);text-decoration:underline;text-underline-offset:3px;text-align:left}',
    '.f-price{padding:12px 14px;border-radius:12px;background:var(--soft);border-left:4px solid var(--kfc-accent)}',
    '.f-price small{display:block;font-size:13px;color:var(--muted)}',
    '.f-price b{display:block;font-size:22px;line-height:1.3}',
    '.f-price b.f-none{font-size:16px}',
    '.f-form{display:flex;flex-direction:column;gap:12px}',
    '.f-two{display:flex;gap:10px}.f-two>*{flex:1;min-width:0}.f-two>:first-child{flex:0 0 38%}',
    '.f-field{display:flex;flex-direction:column;gap:4px}',
    '.f-field label{font-size:13.5px;font-weight:600}',
    '.f-field label i{font-style:normal;font-weight:400;color:var(--muted)}',
    '.f-field input,.f-field textarea{width:100%;min-height:46px;border:1px solid #8b9099;border-radius:10px;padding:10px 12px;font-size:16px;font-family:inherit;color:inherit;background:#fff}',
    '.f-field textarea{min-height:72px;resize:vertical}',
    '.f-field input:focus,.f-field textarea:focus{outline:2px solid var(--kfc-accent);outline-offset:1px;border-color:var(--ink)}',
    '.f-field [aria-invalid="true"]{border-color:#b42318;box-shadow:inset 0 0 0 1px #b42318}',
    '.f-err{font-size:13px;color:#b42318}',
    '.f-alert{padding:10px 12px;border-radius:10px;background:#fdecea;color:#8a1c12;font-size:14px}',
    '.f-alert a{color:inherit;font-weight:700}',
    '.f-go{min-height:50px;border:0;border-radius:12px;background:var(--kfc-accent);color:#111;font-size:16px;font-weight:700}',
    '.f-go:hover{filter:brightness(.96)}.f-go:disabled{opacity:.6;cursor:default}',
    '.f-priv{margin:0;font-size:12.5px;line-height:1.45;color:var(--muted)}.f-priv a{color:var(--ink)}',
    '.f-hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}',
    '.f-done{display:flex;align-items:center;gap:10px;color:var(--ok);font-weight:700}.f-done svg{width:22px;height:22px}',
    '.f-sum{margin:0;padding:12px 14px;border-radius:12px;background:var(--soft);font-size:14px}',
    '.f-sum div{display:flex;gap:10px;padding:2px 0}.f-sum dt{flex:0 0 84px;color:var(--muted)}.f-sum dd{margin:0;flex:1;min-width:0;overflow-wrap:anywhere}',
    '.funnel .plate button:disabled{opacity:.7}',
    '@media (max-width:640px){.funnel{padding-bottom:max(18px,env(safe-area-inset-bottom))}}',
  ].join('');

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return ((Math.random() * 16) | 0).toString(16); });
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function cleanPlate(v) { return String(v || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); }
  /** RDW writes "VOLKSWAGEN GOLF": short words (BMW, GTI) stay capitals. */
  function nice(s) {
    return String(s || '').replace(/[A-Za-z0-9]+/g, function (w) {
      return w.length <= 3 || /\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    });
  }
  function euro(cents) { return '€ ' + (cents / 100).toFixed(2).replace('.', ',').replace(',00', ',-'); }

  /** The same rules as the CRM (src/lib/kfcWidget/lead.ts), so most mistakes show before anything is sent. */
  function phoneOk(v) {
    if (/[a-z]/i.test(v)) return false;
    var d = String(v).replace(/\(0\)/, '').replace(/[^\d+]/g, '').replace(/^00/, '+');
    if (/^\+31/.test(d)) return /^\+310?[1-9]\d{8}$/.test(d);
    if (d.charAt(0) === '+') return /^\+[1-9]\d{7,14}$/.test(d);
    return /^0[1-9]\d{8}$/.test(d) || /^31[1-9]\d{8}$/.test(d);
  }
  var RULES = {
    name: [function (v) { return v.length >= 2; }, 'Vul uw naam in.'],
    phone: [phoneOk, 'Vul een geldig telefoonnummer in, bijvoorbeeld 06 12 34 56 78.'],
    email: [function (v) { return !v || /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(v); }, 'Dit e-mailadres klopt niet. U mag het ook leeg laten.'],
    street: [function (v) { return /[^\d\s]/.test(v) && /\d/.test(v); }, 'Vul uw straat en huisnummer in.'],
    postcode: [function (v) { return /^([1-9]\d{3}[a-z]{2}|\d{4,5})$/i.test(v.replace(/\s/g, '')); }, 'Vul uw postcode in, bijvoorbeeld 1234 AB.'],
    city: [function (v) { return v.length >= 2; }, 'Vul uw plaats in.'],
  };

  function create(o) {
    var box = o.el;
    var style = document.createElement('style');
    style.textContent = CSS;
    o.root.insertBefore(style, o.root.firstChild);

    var s = fresh();
    var contact = {}; // never stored
    var tried = false; // a request went out with this id and its answer is unknown
    var run = 0; // every restart or step makes answers still on their way stale

    function fresh() { return { step: 'plate', plate: '', car: null, service: null, key: null, note: '', price: null, quoted: false, before: null, id: uuid(), sent: null }; }
    function newId() { s.id = uuid(); tried = false; }
    function keep() {
      try {
        if (s.step === 'done') { sessionStorage.removeItem(STORE); return; }
        sessionStorage.setItem(STORE, JSON.stringify({ step: s.step, plate: s.plate, car: s.car, service: s.service, key: s.key }));
      } catch (e) { /* private mode */ }
    }

    function post(action, body) {
      var ctrl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, action === 'lead' ? 20000 : 10000);
      return fetch(o.api + '/api/widget/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit', signal: ctrl ? ctrl.signal : undefined,
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (b) { clearTimeout(timer); return { status: r.status, ok: r.ok, body: b || {} }; });
      }, function () { clearTimeout(timer); return { status: 0, ok: false, body: {} }; });
    }

    function find(list, id) { return list.filter(function (x) { return x[0] === id; })[0]; }
    function needsKey() { var f = find(SERVICES, s.service); return Boolean(f && f[2]); }
    function serviceLabel() { var f = find(SERVICES, s.service); return f ? f[1] : ''; }
    function keyLabel() { var f = s.key && find(KEYS, s.key); return f ? f[1] : ''; }
    function carName() { return s.car ? nice([s.car.make, s.car.model].filter(Boolean).join(' ')) : ''; }
    function toProducts() {
      o.onProducts(s.plate || [s.car.make, s.car.model, s.car.year].filter(Boolean).join(' '), Boolean(s.plate));
    }

    function go(step, quiet) { run++; s.step = step; keep(); render(quiet !== true); }
    function afterCar() {
      if (!s.service) go('service');
      else if (needsKey() && s.key == null) go('key');
      else toContact();
    }
    /** "Wijzig" on the car: "Terug" brings everything back as it was. */
    function change() {
      s.before = { step: s.step, plate: s.plate, car: s.car };
      go(s.plate ? 'plate' : 'manual');
    }
    /** Another car: the kind of key was an answer about the old one. */
    function setCar(plate, car) {
      var was = s.before ? s.before : s;
      if (JSON.stringify([was.plate, was.car]) !== JSON.stringify([plate, car])) { s.key = null; newId(); }
      s.plate = plate;
      s.car = car;
      s.before = null;
      afterCar();
    }
    function back() {
      if (s.before && (s.step === 'plate' || s.step === 'manual')) {
        var b = s.before;
        s.before = null;
        s.plate = b.plate;
        s.car = b.car;
        if (b.step === 'contact') toContact(); else go(b.step);
        return;
      }
      if (s.step === 'contact') go(needsKey() ? 'key' : 'service');
      else if (s.step === 'key') go('service');
      else if (s.step === 'service' || s.step === 'manual') go('plate');
      else o.onLeave();
    }

    function toContact(quiet) {
      s.price = null;
      s.quoted = false;
      go('contact', quiet);
      var mine = run;
      var car = s.car || {};
      post('quote', { service: s.service, keyType: s.key, make: car.make, model: car.model, year: car.year, other: car.other }).then(function (r) {
        if (mine !== run) return;
        var p = r.ok && r.body.price;
        s.price = p && p.cents > 0 ? p : null;
        s.quoted = true;
        var slot = box.querySelector('.f-price');
        // Only the price changes: the visitor may already be typing, and a screen reader hears it.
        if (slot) fillPrice(slot);
      });
    }

    /* -- steps --------------------------------------------------------- */

    function heading(title, hint) {
      var d = el('div');
      var h = el('h2', null, title);
      h.tabIndex = -1;
      d.appendChild(h);
      if (hint) d.appendChild(el('p', 'f-hint', hint));
      return d;
    }
    function link(text, fn) { var b = el('button', 'f-link', text); b.type = 'button'; b.addEventListener('click', fn); return b; }
    function alertBox(text, call) {
      var a = el('div', 'f-alert', text);
      a.setAttribute('role', 'alert');
      if (call) {
        a.appendChild(document.createTextNode(' Of bel '));
        var t = el('a', null, o.phone);
        t.href = 'tel:' + o.phoneTel;
        a.appendChild(t);
        a.appendChild(document.createTextNode('.'));
      }
      return a;
    }
    function option(label, sub, pressed, fn) {
      var b = el('button', 'f-opt');
      b.type = 'button';
      b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      var t = el('span', null, label);
      if (sub) t.appendChild(el('small', null, sub));
      b.appendChild(t);
      b.appendChild(o.icon('chevron'));
      b.addEventListener('click', fn);
      return b;
    }

    function plateStep() {
      var w = el('div', 'f-form');
      w.appendChild(heading('Wat is uw kenteken?', 'Wij zoeken uw auto op bij de RDW. Daarna kiest u wat u nodig heeft.'));
      var f = el('form', 'plate');
      f.noValidate = true;
      var eu = el('span', 'eu');
      eu.appendChild(el('i'));
      eu.appendChild(document.createTextNode('NL'));
      var input = el('input');
      input.placeholder = '12-ABC-3';
      input.maxLength = 10;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.setAttribute('autocapitalize', 'characters');
      input.setAttribute('aria-label', 'Kenteken');
      input.value = s.plate;
      var b = el('button', null, 'Verder');
      b.type = 'submit';
      f.appendChild(eu); f.appendChild(input); f.appendChild(b);
      w.appendChild(f);
      var msg = el('div', 'f-form');
      msg.setAttribute('aria-live', 'polite');
      w.appendChild(msg);
      w.appendChild(link('Ik weet mijn kenteken niet', function () { s.plate = ''; s.car = null; go('manual'); }));

      function fail(why) {
        b.disabled = input.readOnly = false;
        b.textContent = 'Verder';
        msg.textContent = '';
        if (why === 'invalid') { msg.appendChild(alertBox('Vul een geldig kenteken in, bijvoorbeeld 12-ABC-3.')); input.focus(); return; }
        msg.appendChild(alertBox(why === 'not_found'
          ? 'Dit kenteken vinden wij niet bij de RDW. Controleer het, of vul uw auto zelf in.'
          : 'Het opzoeken lukt nu niet. U kunt uw auto zelf invullen.'));
        var m = el('button', 'f-go', 'Auto zelf invullen');
        m.type = 'button';
        m.addEventListener('click', function () { s.plate = cleanPlate(input.value); s.car = null; go('manual'); });
        msg.appendChild(m);
      }
      function submit() {
        if (b.disabled) return;
        var plate = cleanPlate(input.value);
        if (plate.length < 4 || plate.length > 8) { fail('invalid'); return; }
        b.disabled = input.readOnly = true;
        b.textContent = 'Zoeken…';
        msg.textContent = '';
        msg.appendChild(el('p', 'f-hint', 'Wij zoeken uw auto op…'));
        keep();
        var mine = ++run;
        post('vehicle', { plate: plate }).then(function (r) {
          if (mine !== run) return;
          if (r.ok && r.body.make) {
            setCar(plate, { make: r.body.make, model: r.body.model || null, year: r.body.year || null, other: Boolean(r.body.other) });
            return;
          }
          fail(r.status === 404 ? 'not_found' : r.status === 400 ? 'invalid' : 'unavailable');
        });
      }
      f.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
      w.submit = submit;
      return w;
    }

    function field(name, label, attrs, optional) {
      var id = 'f-' + name;
      var d = el('div', 'f-field');
      var l = el('label', null, label);
      l.htmlFor = id;
      if (optional) l.appendChild(el('i', null, ' (optioneel)'));
      var i = el(attrs.area ? 'textarea' : 'input');
      i.id = id;
      i.name = name;
      Object.keys(attrs).forEach(function (k) { if (k !== 'area') i.setAttribute(k, attrs[k]); });
      if (!optional) i.setAttribute('aria-required', 'true');
      var er = el('div', 'f-err');
      er.id = id + '-e';
      d.appendChild(l); d.appendChild(i); d.appendChild(er);
      d.mark = function (text) {
        er.textContent = text || '';
        if (text) { i.setAttribute('aria-invalid', 'true'); i.setAttribute('aria-describedby', er.id); }
        else { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); }
      };
      d.input = i;
      return d;
    }

    function manualStep() {
      var w = el('form', 'f-form');
      w.noValidate = true;
      w.appendChild(heading('Om welke auto gaat het?', s.plate ? 'Kenteken ' + s.plate + ' sturen wij mee.' : null));
      var make = field('make', 'Merk', { maxlength: 60, placeholder: 'Volkswagen', autocomplete: 'off' });
      var model = field('model', 'Model', { maxlength: 80, placeholder: 'Golf', autocomplete: 'off' }, true);
      var year = field('year', 'Bouwjaar', { maxlength: 4, inputmode: 'numeric', placeholder: '2016', autocomplete: 'off' }, true);
      if (s.car) { make.input.value = s.car.make || ''; model.input.value = s.car.model || ''; year.input.value = s.car.year || ''; }
      [make, model, year].forEach(function (x) { w.appendChild(x); });
      var b = el('button', 'f-go', 'Verder');
      b.type = 'submit';
      w.appendChild(b);
      w.addEventListener('submit', function (e) {
        e.preventDefault();
        var m = make.input.value.trim(), y = year.input.value.trim(), n = Number(y);
        var yearBad = y && !(/^\d{4}$/.test(y) && n >= 1950 && n <= new Date().getFullYear() + 1);
        make.mark(m ? '' : 'Vul het merk van uw auto in.');
        year.mark(yearBad ? 'Vul een bouwjaar in, bijvoorbeeld 2016.' : '');
        if (!m) { make.input.focus(); return; }
        if (yearBad) { year.input.focus(); return; }
        setCar(s.plate, { make: m, model: model.input.value.trim() || null, year: y ? n : null });
      });
      return w;
    }

    function carCard() {
      var c = el('div', 'f-car');
      var d = el('div');
      d.appendChild(el('b', null, carName()));
      var sub = [s.plate, s.car.year ? 'bouwjaar ' + s.car.year : ''].filter(Boolean).join(' · ');
      if (sub) d.appendChild(el('span', null, sub));
      c.appendChild(d);
      c.appendChild(link('Wijzig', change));
      return c;
    }

    function serviceStep() {
      var w = el('div', 'f-form');
      w.appendChild(carCard());
      w.appendChild(heading('Waarmee kunnen wij u helpen?'));
      var list = el('div', 'f-list');
      SERVICES.forEach(function (x) {
        list.appendChild(option(x[1], null, s.service === x[0], function () {
          if (s.service !== x[0]) { s.service = x[0]; s.key = null; newId(); }
          if (x[2]) go('key'); else toContact();
        }));
      });
      w.appendChild(list);
      w.appendChild(link('Ik wil zelf een sleutel of onderdeel bestellen', toProducts));
      return w;
    }

    function keyStep() {
      var w = el('div', 'f-form');
      w.appendChild(heading('Wat voor sleutel heeft uw auto?', 'Hiervan hangt de prijs af.'));
      var list = el('div', 'f-list');
      KEYS.forEach(function (x) {
        list.appendChild(option(x[1], x[2], s.key === x[0], function () {
          if (s.key !== x[0]) { s.key = x[0]; newId(); }
          toContact();
        }));
      });
      w.appendChild(list);
      return w;
    }

    function priceBox() {
      var p = el('div', 'f-price');
      p.setAttribute('aria-live', 'polite');
      fillPrice(p);
      return p;
    }
    function fillPrice(p) {
      p.textContent = '';
      p.appendChild(el('small', null, [serviceLabel(), keyLabel()].filter(Boolean).join(' · ')));
      if (!s.quoted) { p.appendChild(el('b', 'f-none', 'Prijs opzoeken…')); return; }
      if (s.price) {
        p.appendChild(el('b', null, (s.price.kind === 'vanaf' ? 'vanaf ' : '') + euro(s.price.cents)));
        p.appendChild(el('small', null, 'Inclusief btw. Wij bevestigen de prijs voordat wij beginnen.'));
      } else {
        p.appendChild(el('b', 'f-none', 'De prijs hoort u telefonisch'));
        p.appendChild(el('small', null, 'Wij kijken eerst wat uw auto precies nodig heeft.'));
      }
    }

    function contactStep() {
      var w = el('form', 'f-form');
      w.noValidate = true;
      w.appendChild(carCard());
      w.appendChild(priceBox());
      w.appendChild(heading('Waar kunnen wij u bereiken?', 'Wij bellen u over uw aanvraag.'));
      var F = {
        name: field('name', 'Naam', { maxlength: 120, autocomplete: 'name' }),
        phone: field('phone', 'Telefoonnummer', { maxlength: 25, type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '06 12 34 56 78' }),
        street: field('street', 'Straat en huisnummer', { maxlength: 120, autocomplete: 'street-address' }),
        postcode: field('postcode', 'Postcode', { maxlength: 8, autocomplete: 'postal-code', placeholder: '1234 AB' }),
        city: field('city', 'Plaats', { maxlength: 80, autocomplete: 'address-level2' }),
        email: field('email', 'E-mail', { maxlength: 160, type: 'email', inputmode: 'email', autocomplete: 'email' }, true),
        message: field('message', 'Toelichting', { area: true, maxlength: 1000 }, true),
      };
      var two = el('div', 'f-two');
      two.appendChild(F.postcode); two.appendChild(F.city);
      [F.name, F.phone, F.street, two, F.email, F.message].forEach(function (x) { w.appendChild(x); });
      Object.keys(F).forEach(function (k) {
        F[k].input.value = contact[k] != null ? contact[k] : k === 'message' ? s.note : '';
        F[k].input.addEventListener('input', function () {
          contact[k] = F[k].input.value;
          // Corrected after a try whose answer never came: a new request, or the CRM would keep the old details.
          if (tried) newId();
          if (F[k].input.hasAttribute('aria-invalid')) F[k].mark('');
        });
      });
      var hp = el('div', 'f-hp');
      hp.setAttribute('aria-hidden', 'true');
      var trap = el('input');
      trap.name = 'hp'; trap.tabIndex = -1; trap.autocomplete = 'off';
      hp.appendChild(trap);
      w.appendChild(hp);
      var msg = el('div');
      w.appendChild(msg);
      var b = el('button', 'f-go', 'Aanvraag versturen');
      b.type = 'submit';
      w.appendChild(b);
      var pr = el('p', 'f-priv', 'Wij gebruiken uw gegevens alleen om deze aanvraag te behandelen en contact met u op te nemen. Lees onze ');
      var a = el('a', null, 'privacyverklaring');
      a.href = PRIVACY[o.site] || PRIVACY['klapsleutels.nl'];
      a.target = '_blank'; a.rel = 'noopener';
      pr.appendChild(a);
      pr.appendChild(document.createTextNode('.'));
      w.appendChild(pr);

      function wrong(names) {
        var first = null;
        ['name', 'phone', 'street', 'postcode', 'city', 'email'].forEach(function (k) {
          var bad = names.indexOf(k) > -1;
          F[k].mark(bad ? RULES[k][1] : '');
          if (bad && !first) first = F[k].input;
        });
        if (first) first.focus();
        return Boolean(first);
      }
      function busy(on) {
        b.disabled = on;
        b.textContent = on ? 'Versturen…' : 'Aanvraag versturen';
        Object.keys(F).forEach(function (k) { F[k].input.readOnly = on; });
      }

      w.addEventListener('submit', function (e) {
        e.preventDefault();
        if (b.disabled) return;
        msg.textContent = '';
        var v = {};
        Object.keys(F).forEach(function (k) { v[k] = F[k].input.value.trim(); contact[k] = F[k].input.value; });
        var bad = Object.keys(RULES).filter(function (k) { return !RULES[k][0](v[k]); });
        // Belgium also writes ten digits: 0470 12 34 56 would become a Dutch number.
        var abroad = /^\d{4,5}$/.test(v.postcode.replace(/\s/g, '')) && bad.indexOf('phone') < 0 && /^0[1-57-9]/.test(v.phone.replace(/\D/g, ''));
        if (abroad) bad.push('phone');
        if (wrong(bad)) { if (abroad) F.phone.mark('Zet de landcode ervoor, bijvoorbeeld +32 470 12 34 56.'); return; }
        busy(true);
        var mine = run;
        var price = s.price;
        tried = true;
        post('lead', {
          id: s.id, plate: s.plate, make: s.car.make, model: s.car.model, year: s.car.year, other: s.car.other,
          service: s.service, keyType: s.key || null, shownCents: price ? price.cents : null,
          name: v.name, phone: v.phone, email: v.email, street: v.street, postcode: v.postcode, city: v.city, message: v.message,
          hp: trap.value, page: location.pathname,
        }).then(function (r) {
          if (r.ok && r.body.ok) {
            o.onSent(v.phone);
            if (mine !== run) return;
            s.sent = { reference: r.body.reference || '', name: v.name, phone: v.phone, price: price };
            contact = {};
            go('done');
            return;
          }
          if (mine !== run) return;
          busy(false);
          if (r.status === 400 && Array.isArray(r.body.fields) && wrong(r.body.fields)) return;
          msg.appendChild(r.status === 429
            ? alertBox('U heeft al meerdere aanvragen verstuurd. Probeer het later opnieuw.', true)
            : alertBox('Versturen is niet gelukt. Wat u heeft ingevuld staat er nog. Probeer het opnieuw.', true));
          msg.scrollIntoView({ block: 'nearest' });
        });
      });
      return w;
    }

    function doneStep() {
      var w = el('div', 'f-form');
      var d = el('div', 'f-done');
      d.appendChild(o.icon('check'));
      d.appendChild(document.createTextNode('Aanvraag ontvangen'));
      w.appendChild(d);
      w.appendChild(heading('Bedankt, ' + s.sent.name + '.', 'Wij bellen u op ' + s.sent.phone + '. Wij zijn bereikbaar ' + o.hours + '.'));
      var dl = el('dl', 'f-sum');
      [
        ['Auto', [carName(), s.plate].filter(Boolean).join(' · ')],
        ['Dienst', [serviceLabel(), keyLabel()].filter(Boolean).join(' · ')],
        ['Prijs', s.sent.price ? (s.sent.price.kind === 'vanaf' ? 'vanaf ' : '') + euro(s.sent.price.cents) + ' incl. btw' : 'hoort u telefonisch'],
        ['Nummer', s.sent.reference],
      ].forEach(function (x) {
        if (!x[1]) return;
        var r = el('div');
        r.appendChild(el('dt', null, x[0])); r.appendChild(el('dd', null, x[1]));
        dl.appendChild(r);
      });
      w.appendChild(dl);
      w.appendChild(link('Passende sleutels bekijken in de webshop', toProducts));
      w.appendChild(link('Nieuwe aanvraag', function () { api.start({}); }));
      w.appendChild(link('Terug naar de chat', function () { o.onLeave(); }));
      return w;
    }

    var STEPS = { plate: plateStep, manual: manualStep, service: serviceStep, key: keyStep, contact: contactStep, done: doneStep };
    var NUMBER = { plate: 1, manual: 1, service: 2, key: 3, contact: 4 };

    function render(focus) {
      box.textContent = '';
      box.hidden = false;
      var n = NUMBER[s.step];
      if (n) {
        var top = el('div', 'f-top');
        var b = el('button', 'f-back', 'Terug');
        b.type = 'button';
        b.addEventListener('click', back);
        top.appendChild(b);
        var bar = el('div', 'f-bar');
        bar.setAttribute('aria-hidden', 'true');
        var i = el('i');
        i.style.width = n * 25 + '%';
        bar.appendChild(i);
        top.appendChild(bar);
        top.appendChild(el('span', null, 'Stap ' + n + ' van 4'));
        box.appendChild(top);
      }
      var view = STEPS[s.step]();
      box.appendChild(view);
      box.scrollTop = 0;
      if (focus) {
        var t = s.step === 'plate' ? box.querySelector('.plate input') : box.querySelector('h2');
        if (t) t.focus({ preventScroll: true });
      }
      return view;
    }

    var api = {
      /** Begin a new request with whatever is already known. */
      start: function (given) {
        given = given || {};
        run++;
        s = fresh();
        tried = false;
        s.plate = cleanPlate(given.plate).slice(0, 8);
        s.service = find(SERVICES, given.service) ? given.service : null;
        s.note = given.message || '';
        if (!s.plate && given.car && given.car.make) { s.car = given.car; afterCar(); return; }
        keep();
        var view = render(true);
        if (s.plate.length >= 4) view.submit();
      },
      /** Back where the visitor was before opening another page. True when there was something to resume. */
      resume: function () {
        var old = null;
        try { old = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch (e) { /* ignore */ }
        if (!old || !NUMBER[old.step]) return false;
        if (NUMBER[old.step] > 1 && !(old.car && old.car.make)) return false;
        if (NUMBER[old.step] > 2 && !find(SERVICES, old.service)) return false;
        s = fresh();
        ['step', 'plate', 'car', 'service', 'key'].forEach(function (k) { if (old[k] != null) s[k] = old[k]; });
        if (s.step === 'contact') toContact(true); else render(false);
        return true;
      },
      reset: function () {
        run++;
        s = fresh();
        contact = {};
        tried = false;
        box.textContent = '';
        box.hidden = true;
        try { sessionStorage.removeItem(STORE); } catch (e) { /* ignore */ }
      },
      active: function () { return !box.hidden; },
    };
    return api;
  }

  window.KfcFunnel = { create: create };
})();
