/*
 * Kenteken widget for a customer's own website (KeyForCars WooCommerce shops).
 *
 *   <div data-kenteken-widget></div>
 *   <script src="https://crm.keyforcars.nl/embed/kenteken.js" defer></script>
 *
 * The visitor types a plate, we look it up (RDW, through /api/kenteken on the
 * CRM that served this script), and offer two ways on:
 *   1. "Bekijk passende sleutels"  -> the shop's own WooCommerce search
 *   2. "Bel mij terug"             -> a lead in the CRM (POST /api/leads)
 *
 * Optional attributes on the container:
 *   data-search-url  search template, {q} = "merk model"   (default "/?s={q}&post_type=product")
 *   data-title       heading                                (default "Zoek uw autosleutel op kenteken")
 *   data-color       button colour                          (default "#e30613")
 *
 * The CRM only answers origins listed in its EMBED_ORIGINS. Plain JS in a
 * shadow root: no build step, and the theme's CSS cannot reach inside.
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var API = script && script.src ? new URL(script.src).origin : '';

  var CSS =
    ':host{all:initial;display:block;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111;font-size:15px;line-height:1.45}' +
    '*{box-sizing:border-box}' +
    '.box{max-width:520px;padding:18px;border:1px solid #e5e7eb;border-radius:12px;background:#fff}' +
    'h3{margin:0 0 12px;font-size:18px}' +
    '.row{display:flex;gap:8px}' +
    '.plate{flex:1;display:flex;border:2px solid #111;border-radius:6px;overflow:hidden;background:#f7c600}' +
    '.plate span{display:flex;align-items:flex-end;justify-content:center;width:34px;padding-bottom:6px;background:#1d4ed8;color:#fff;font-weight:700;font-size:12px}' +
    '.plate input{flex:1;min-width:0;border:0;background:transparent;padding:10px;font:700 22px/1 system-ui,sans-serif;letter-spacing:2px;text-transform:uppercase;color:#111;outline:none}' +
    'button{border:0;border-radius:6px;padding:0 16px;min-height:46px;font:600 15px system-ui,sans-serif;color:#fff;background:var(--c);cursor:pointer}' +
    'button[disabled]{opacity:.6;cursor:default}' +
    'button.ghost{background:#fff;color:var(--c);border:2px solid var(--c)}' +
    '.car{margin:14px 0 10px;padding:10px 12px;background:#f3f4f6;border-radius:8px;font-weight:600}' +
    '.actions{display:flex;flex-wrap:wrap;gap:8px}.actions>*{flex:1 1 180px}' +
    'a.btn{display:flex;align-items:center;justify-content:center;min-height:46px;border-radius:6px;background:var(--c);color:#fff;font-weight:600;text-decoration:none}' +
    'form{margin-top:12px;display:grid;gap:8px}' +
    'label{font-size:13px;color:#374151}' +
    'form input,form textarea{width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;font:15px system-ui,sans-serif}' +
    '.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}' +
    '.err{color:#b91c1c;margin-top:8px;font-size:14px}.ok{color:#047857;font-weight:600;margin-top:12px}' +
    '[hidden]{display:none!important}';

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (text) n.textContent = text;
    return n;
  }

  function mount(host) {
    if (host.shadowRoot) return;
    var root = host.attachShadow({ mode: 'open' });
    var color = host.getAttribute('data-color') || '#e30613';
    var searchTpl = host.getAttribute('data-search-url') || '/?s={q}&post_type=product';

    var style = el('style');
    style.textContent = CSS;
    var box = el('div', { class: 'box', style: '--c:' + color });
    box.appendChild(el('h3', null, host.getAttribute('data-title') || 'Zoek uw autosleutel op kenteken'));

    var row = el('div', { class: 'row' });
    var plate = el('label', { class: 'plate' });
    plate.appendChild(el('span', null, 'NL'));
    var input = el('input', { 'aria-label': 'Kenteken', placeholder: 'AB-123-C', maxlength: '10', autocomplete: 'off', inputmode: 'text' });
    plate.appendChild(input);
    var go = el('button', { type: 'button' }, 'Zoek');
    row.appendChild(plate);
    row.appendChild(go);
    box.appendChild(row);

    var err = el('div', { class: 'err', role: 'alert', hidden: '' });
    box.appendChild(err);

    var result = el('div', { hidden: '' });
    var car = el('div', { class: 'car' });
    var actions = el('div', { class: 'actions' });
    var shopLink = el('a', { class: 'btn' }, 'Bekijk passende sleutels');
    var callBtn = el('button', { type: 'button', class: 'ghost' }, 'Bel mij terug');
    actions.appendChild(shopLink);
    actions.appendChild(callBtn);
    result.appendChild(car);
    result.appendChild(actions);
    box.appendChild(result);

    var form = el('form', { hidden: '', novalidate: '' });
    form.innerHTML =
      '<label>Telefoonnummer *<input name="phone" type="tel" autocomplete="tel" required></label>' +
      '<label>Naam<input name="name" autocomplete="name"></label>' +
      '<label>Waar kunnen we mee helpen?<textarea name="note" rows="2" placeholder="Bijv. extra sleutel, alle sleutels kwijt, behuizing kapot"></textarea></label>' +
      '<div class="hp" aria-hidden="true"><input name="hp" tabindex="-1" autocomplete="off"></div>' +
      '<button type="submit">Verstuur</button>';
    box.appendChild(form);
    var done = el('div', { class: 'ok', hidden: '' }, 'Bedankt! We bellen u zo snel mogelijk terug.');
    box.appendChild(done);

    root.appendChild(style);
    root.appendChild(box);

    var vehicle = null;
    var plateValue = '';

    function showError(msg) {
      err.textContent = msg;
      err.hidden = !msg;
    }

    function searchUrl(q) {
      return searchTpl.replace('{q}', encodeURIComponent(q));
    }

    input.addEventListener('input', function () {
      input.value = input.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        lookup();
      }
    });
    go.addEventListener('click', lookup);
    callBtn.addEventListener('click', function () {
      form.hidden = false;
      form.querySelector('input[name=phone]').focus();
    });

    function lookup() {
      var q = input.value.replace(/[^A-Za-z0-9]/g, '');
      if (q.length < 4) return showError('Vul een geldig kenteken in.');
      showError('');
      go.disabled = true;
      go.textContent = '…';
      fetch(API + '/api/kenteken?q=' + encodeURIComponent(q))
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          plateValue = input.value;
          if (data && data.success && data.data) {
            vehicle = data.data;
            var name = [vehicle.merk, vehicle.model].filter(Boolean).join(' ');
            car.textContent = name + (vehicle.bouwjaar ? ' (' + vehicle.bouwjaar + ')' : '');
            shopLink.href = searchUrl(name);
            shopLink.hidden = false;
          } else {
            // Unknown plate or RDW down: the visitor can still ask us to call.
            vehicle = null;
            car.textContent = (data && data.error) || 'Voertuig niet gevonden.';
            shopLink.hidden = true;
          }
          result.hidden = false;
        })
        .catch(function () {
          showError('Kentekencheck is tijdelijk niet beschikbaar. Probeer het later opnieuw.');
        })
        .then(function () {
          go.disabled = false;
          go.textContent = 'Zoek';
        });
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = form.elements;
      var phone = f.phone.value.trim();
      if (phone.replace(/\D/g, '').length < 9) return showError('Vul een geldig telefoonnummer in.');
      showError('');
      var submit = form.querySelector('button[type=submit]');
      submit.disabled = true;
      var note = f.note.value.trim();
      fetch(API + '/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: vehicle ? vehicle.merk : null,
          model: vehicle ? vehicle.model : null,
          year: vehicle ? vehicle.bouwjaar : null,
          service: ('Kenteken ' + plateValue + (note ? ' — ' + note : '')).slice(0, 120),
          phone: phone,
          name: f.name.value.trim() || null,
          source: ('kenteken:' + location.hostname.replace(/^www\./, '')).slice(0, 40),
          hp: f.hp.value,
        }),
      })
        .then(function (r) {
          if (!r.ok) throw new Error(String(r.status));
          form.hidden = true;
          done.hidden = false;
        })
        .catch(function (e2) {
          submit.disabled = false;
          showError(
            e2 && e2.message === '429'
              ? 'Te veel aanvragen. Probeer het later opnieuw of bel ons.'
              : 'Versturen mislukt. Probeer het opnieuw of bel ons.'
          );
        });
    });
  }

  function init() {
    var hosts = document.querySelectorAll('[data-kenteken-widget]');
    for (var i = 0; i < hosts.length; i++) mount(hosts[i]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
