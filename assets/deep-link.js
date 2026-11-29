/*!
 * I Am The Casino — advantage-plays deep-link / share / proof-card layer.
 *
 * Allowlisted, bounded URL state for:
 *   #options-house  (theta & probability simulator)
 *   #kelly-engine   (Kelly criterion & risk of ruin)
 *   #comp-ev-bridge (comp-adjusted EV)
 *
 * Cruise interoperability keys:
 *   compCoinIn    — USD coin-in
 *   compHouseEdge — percentage points (2.5 means 2.5%)
 *   compValue     — USD retail comp value
 *
 * No PII is read or written. Unknown params are ignored by hydration and
 * dropped by serialization. A high coin-in is preserved; negative money
 * values are clamped to 0 with an explicit warning; an out-of-range house
 * edge is preserved and warned about rather than silently clamped.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.IATCDeepLink = api;
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { api.initAll(); });
      } else {
        api.initAll();
      }
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SPECS = {
    'options-house': {
      params: {
        ohDelta:   { input: 'opt-delta',   type: 'number', min: 5,    max: 35,        integer: true },
        ohDte:     { input: 'opt-dte',     type: 'number', min: 14,   max: 90,        integer: true },
        ohCapital: { input: 'opt-capital', type: 'number', min: 1000, max: 10000000 },
        ohIv:      { input: 'opt-iv',      type: 'number', min: 10,   max: 60,        integer: true }
      }
    },
    'kelly-engine': {
      params: {
        kBankroll: { input: 'kelly-bankroll', type: 'number', min: 100, max: 100000000 },
        kProb:     { input: 'kelly-prob',     type: 'number', min: 1,   max: 99 },
        kOdds:     { input: 'kelly-odds',     type: 'number', min: 0.1, max: 100 },
        kActual:   { input: 'kelly-actual',   type: 'number', min: 0,   max: 100000000 }
      }
    },
    'comp-ev-bridge': {
      params: {
        compCoinIn:    { input: 'comp-coinin', type: 'number', min: 0, max: null },
        compHouseEdge: { input: 'comp-game',   type: 'edge',   min: 0, max: 100, noClamp: true },
        compValue:     { input: 'comp-value',  type: 'number', min: 0, max: null }
      }
    }
  };

  var EDGE_LABELS = {
    '0.37': 'Craps Pass + 3-4-5x Odds',
    '0.46': '9/6 Jacks or Better',
    '0.5': '3:2 Blackjack, basic strategy',
    '1.06': 'Baccarat Banker',
    '2.7': 'Roulette, European',
    '8': 'Slots (typical)'
  };

  function getDoc(doc) {
    if (doc) return doc;
    return typeof document !== 'undefined' ? document : null;
  }

  function getWin(win, doc) {
    if (win) return win;
    if (typeof window !== 'undefined') return window;
    return doc && doc.defaultView ? doc.defaultView : null;
  }

  function formatNumber(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    return String(Number(n.toFixed(6)));
  }

  function validate(key, raw, spec) {
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      return { ok: false, warning: key + ' is empty; ignored.' };
    }
    var n = Number(raw);
    if (!isFinite(n)) {
      return { ok: false, warning: key + '="' + raw + '" is not a number; ignored.' };
    }
    var warning = '';
    if (spec.integer && !Number.isInteger(n)) {
      var rounded = Math.round(n);
      warning = key + '=' + raw + ' rounded to ' + rounded + '.';
      n = rounded;
    }
    if (spec.min !== null && spec.min !== undefined && n < spec.min) {
      if (spec.noClamp) {
        warning = (warning ? warning + ' ' : '') + key + '=' + raw + ' is below the normal minimum ' + spec.min + '; preserved as entered.';
      } else {
        warning = (warning ? warning + ' ' : '') + key + '=' + raw + ' clamped to minimum ' + spec.min + '.';
        n = spec.min;
      }
    }
    if (spec.max !== null && spec.max !== undefined && n > spec.max) {
      if (spec.noClamp) {
        warning = (warning ? warning + ' ' : '') + key + '=' + raw + ' is above the normal maximum ' + spec.max + '; preserved as entered.';
      } else {
        warning = (warning ? warning + ' ' : '') + key + '=' + raw + ' clamped to maximum ' + spec.max + '.';
        n = spec.max;
      }
    }
    return { ok: true, value: n, warning: warning };
  }

  function parseQuery(search) {
    var usp = new URLSearchParams(search || '');
    var state = {};
    var warnings = [];
    Object.keys(SPECS).forEach(function (sectionId) {
      var params = SPECS[sectionId].params;
      Object.keys(params).forEach(function (key) {
        if (!usp.has(key)) return;
        var res = validate(key, usp.get(key), params[key]);
        if (res.warning) warnings.push(res.warning);
        if (res.ok) state[key] = res.value;
      });
    });
    return { state: state, warnings: warnings };
  }

  function serializeState(state, sectionId) {
    var usp = new URLSearchParams();
    var sections = sectionId ? [sectionId] : Object.keys(SPECS);
    sections.forEach(function (id) {
      var params = SPECS[id].params;
      Object.keys(params).forEach(function (key) {
        if (!state || !Object.prototype.hasOwnProperty.call(state, key)) return;
        var n = Number(state[key]);
        if (!isFinite(n)) return;
        usp.set(key, formatNumber(n));
      });
    });
    return usp.toString();
  }

  function buildShareUrl(href, state, sectionId) {
    var u = new URL(href);
    u.search = serializeState(state);
    if (sectionId) u.hash = sectionId;
    return u.toString();
  }

  function readState(sectionId, doc) {
    var d = getDoc(doc);
    var spec = SPECS[sectionId];
    if (!d || !spec) return {};
    var out = {};
    Object.keys(spec.params).forEach(function (key) {
      var p = spec.params[key];
      var el = d.getElementById(p.input);
      if (!el) return;
      var raw = el.value;
      if (raw === '' || raw === null || raw === undefined) return;
      var n = parseFloat(raw);
      if (isFinite(n)) out[key] = n;
    });
    return out;
  }

  function readAll(doc) {
    var d = getDoc(doc);
    var out = {};
    Object.keys(SPECS).forEach(function (id) {
      var part = readState(id, d);
      Object.keys(part).forEach(function (k) { out[k] = part[k]; });
    });
    return out;
  }

  function edgeMatch(select, edge) {
    for (var i = 0; i < select.options.length; i++) {
      var v = parseFloat(select.options[i].value);
      if (isFinite(v) && Math.abs(v - edge) < 1e-9) return select.options[i];
    }
    return null;
  }

  function applyState(sectionId, state, doc) {
    var d = getDoc(doc);
    var spec = SPECS[sectionId];
    if (!d || !spec) return [];
    var warnings = [];
    Object.keys(spec.params).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(state, key)) return;
      var p = spec.params[key];
      var el = d.getElementById(p.input);
      if (!el) return;
      var n = Number(state[key]);
      if (!isFinite(n)) return;
      if (p.type === 'edge') {
        var match = edgeMatch(el, n);
        if (!match) {
          match = d.createElement('option');
          match.value = String(n);
          match.textContent = 'Custom \u2014 ' + formatNumber(n) + '%';
          el.appendChild(match);
        }
        el.value = match.value;
      } else {
        el.value = String(n);
      }
    });
    return warnings;
  }

  function money(n) {
    var neg = n < 0;
    var s = Math.abs(Math.round(n)).toLocaleString('en-US');
    return (neg ? '-$' : '$') + s;
  }

  function signedMoney(n) {
    return (n >= 0 ? '+' : '-') + '$' + Math.abs(Math.round(n)).toLocaleString('en-US');
  }

  function signedPct(n) {
    return (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  function edgeLabel(edge) {
    var key = String(Number(edge.toFixed(6)));
    if (EDGE_LABELS[key]) return EDGE_LABELS[key];
    return 'Custom game edge';
  }

  function buildProofData(state) {
    state = state || {};
    var coinIn = Number(state.compCoinIn) || 0;
    var edge = Number(state.compHouseEdge) || 0;
    var comp = Number(state.compValue) || 0;
    var loss = coinIn * edge / 100;
    var net = comp - loss;
    var eff = coinIn > 0 ? (net / coinIn) * 100 : 0;
    return {
      title: 'COMP-ADJUSTED EV \u2014 PROOF CARD',
      subtitle: 'iamthecasino.com \u00B7 Comp-EV Bridge',
      gameLabel: edgeLabel(edge),
      coinIn: money(coinIn),
      houseEdge: edge.toFixed(2) + '%',
      theoreticalLoss: money(-loss),
      compValue: money(comp),
      net: signedMoney(net),
      effectiveEdge: signedPct(eff),
      verdict: net >= 0
        ? 'Comp exceeds theoretical loss \u2014 player edge is positive.'
        : 'Comp does not cover theoretical loss \u2014 tighten the game or raise the offer.',
      disclaimer: 'ESTIMATES \u2014 illustrative math, not a quote. Verify offer terms, variance, and eligibility.',
      watermark: 'iamthecasino.com',
      section: 'comp-ev-bridge'
    };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    ctx.lineTo(x + w, y + h - r);
    ctx.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    ctx.lineTo(x + r, y + h);
    ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    ctx.lineTo(x, y + r);
    ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    ctx.closePath();
  }

  function drawProofCard(ctx, data, opts) {
    opts = opts || {};
    var w = opts.width || 1200;
    var h = opts.height || 675;
    var font = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

    var bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#0b0e14');
    bg.addColorStop(1, '#111a2e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#f5b942';
    ctx.fillRect(0, 0, w, 8);

    // Faint diagonal watermark.
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.fillStyle = '#f5b942';
    ctx.font = 'bold 96px ' + font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 9);
    ctx.fillText(data.watermark, 0, 0);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#eef1f6';
    ctx.font = 'bold 40px ' + font;
    ctx.fillText(data.title, 64, 108);

    ctx.fillStyle = '#98a2b6';
    ctx.font = '20px ' + font;
    ctx.fillText(data.subtitle, 64, 148);

    // ESTIMATES badge.
    ctx.fillStyle = 'rgba(245,185,66,0.14)';
    roundRectPath(ctx, w - 260, 62, 196, 46, 10);
    ctx.fill();
    ctx.strokeStyle = '#f5b942';
    ctx.lineWidth = 2;
    roundRectPath(ctx, w - 260, 62, 196, 46, 10);
    ctx.stroke();
    ctx.fillStyle = '#f5b942';
    ctx.font = 'bold 20px ' + font;
    ctx.textAlign = 'center';
    ctx.fillText('ESTIMATES', w - 162, 93);
    ctx.textAlign = 'left';

    ctx.strokeStyle = '#232c40';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(64, 190);
    ctx.lineTo(w - 64, 190);
    ctx.stroke();

    ctx.fillStyle = '#98a2b6';
    ctx.font = '22px ' + font;
    ctx.fillText(data.gameLabel, 64, 234);

    var stats = [
      ['Coin-In', data.coinIn, false],
      ['House Edge', data.houseEdge, false],
      ['Theoretical Loss', data.theoreticalLoss, false],
      ['Comp Value', data.compValue, false],
      ['Net Arbitrage', data.net, data.net.charAt(0) === '-'],
      ['Effective Player Edge', data.effectiveEdge, data.effectiveEdge.charAt(0) === '-']
    ];
    var gap = 24;
    var cardW = (w - 128 - gap * 2) / 3;
    var cardH = 120;
    var y0 = 268;
    for (var i = 0; i < stats.length; i++) {
      var col = i % 3;
      var row = Math.floor(i / 3);
      var x = 64 + col * (cardW + gap);
      var y = y0 + row * (cardH + 20);
      ctx.fillStyle = '#121824';
      roundRectPath(ctx, x, y, cardW, cardH, 12);
      ctx.fill();
      ctx.strokeStyle = '#232c40';
      ctx.lineWidth = 1;
      roundRectPath(ctx, x, y, cardW, cardH, 12);
      ctx.stroke();
      ctx.fillStyle = '#98a2b6';
      ctx.font = '16px ' + font;
      ctx.fillText(stats[i][0], x + 20, y + 36);
      ctx.fillStyle = stats[i][2] ? '#ef4444' : '#eef1f6';
      ctx.font = 'bold 30px ' + font;
      ctx.fillText(stats[i][1], x + 20, y + 84);
    }

    ctx.fillStyle = data.net.charAt(0) === '-' ? '#ef4444' : '#3ddc84';
    ctx.font = 'bold 22px ' + font;
    ctx.fillText(data.verdict, 64, 574);

    ctx.fillStyle = '#98a2b6';
    ctx.font = '16px ' + font;
    ctx.fillText(data.disclaimer, 64, 612);

    ctx.save();
    ctx.globalAlpha = 0.62;
    ctx.fillStyle = '#f5b942';
    ctx.font = 'bold 16px ' + font;
    ctx.textAlign = 'right';
    ctx.fillText(data.watermark, w - 64, 650);
    ctx.restore();
    ctx.textAlign = 'left';
  }

  function updateUrl(sectionId, doc, win) {
    var d = getDoc(doc);
    var w = getWin(win, d);
    if (!w || !w.location || !w.history) return;
    try {
      var u = new URL(w.location.href);
      u.search = serializeState(readAll(d));
      u.hash = sectionId;
      w.history.replaceState(null, '', u.toString());
    } catch (e) { /* ignore */ }
  }

  function strings(doc) {
    var d = getDoc(doc);
    var lang = d && d.documentElement ? (d.documentElement.lang || '') : '';
    if (/^zh/i.test(lang)) {
      return {
        copy: '\u8907\u88FD\u5206\u4EAB\u9023\u7D50',
        proof: '\u4E0B\u8F09 PNG \u8B49\u660E\u5361',
        copied: '\u5206\u4EAB\u9023\u7D50\u5DF2\u8907\u88FD\u2014\u2014\u6703\u9084\u539F\u9019\u4E9B\u8F38\u5165\u503C\u3002',
        adjusted: '\u5206\u4EAB\u9023\u7D50\u5DF2\u8ABF\u6574\uFF1A',
        downloaded: 'PNG \u8B49\u660E\u5361\u5DF2\u4E0B\u8F09\u2014\u20141200\u00D7675\u3002',
        unsupported: '\u6B64\u700F\u89BD\u5668\u4E0D\u652F\u63F4 PNG \u532F\u51FA\u3002',
        failed: '\u7121\u6CD5\u5EFA\u7ACB PNG \u8B49\u660E\u5361\u3002'
      };
    }
    return {
      copy: 'Copy share link',
      proof: 'Download PNG proof card',
      copied: 'Share link copied \u2014 restores these inputs.',
      adjusted: 'Shared link adjusted: ',
      downloaded: 'PNG proof card downloaded \u2014 1200\u00D7675.',
      unsupported: 'PNG export is not supported in this browser.',
      failed: 'Could not build the PNG proof card.'
    };
  }

  function copyText(text, status, doc, win) {
    var d = getDoc(doc);
    var w = getWin(win, d);
    var L = strings(d);
    function done() {
      if (!status) return;
      status.textContent = L.copied;
      status.style.color = 'var(--green, #3ddc84)';
      status.dataset.copied = '1';
    }
    function fallback() {
      try {
        var ta = d.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        d.body.appendChild(ta);
        ta.select();
        d.execCommand('copy');
        d.body.removeChild(ta);
      } catch (e) { /* ignore */ }
      done();
    }
    if (w && w.navigator && w.navigator.clipboard && w.navigator.clipboard.writeText) {
      w.navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function copyShareLink(sectionId, status, doc, win) {
    var d = getDoc(doc);
    var w = getWin(win, d);
    var href = w && w.location ? w.location.href : 'https://iamthecasino.com/articles/casino/advantage-plays.html';
    var url = buildShareUrl(href, readAll(d), sectionId);
    copyText(url, status, d, w);
  }

  function downloadProofCard(sectionId, status, doc, win) {
    var d = getDoc(doc);
    var w = getWin(win, d);
    var state = readState(sectionId, d);
    var data = buildProofData(state);
    var canvas = d.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 675;
    var ctx = canvas.getContext('2d');
    drawProofCard(ctx, data, { width: 1200, height: 675 });
    if (!canvas.toBlob) {
      if (status) status.textContent = strings(d).unsupported;
      return;
    }
    canvas.toBlob(function (blob) {
      try {
        var U = (w && w.URL) || URL;
        var a = d.createElement('a');
        a.href = U.createObjectURL(blob);
        a.download = 'comp-ev-proof-' + Math.round(Number(state.compCoinIn) || 0) + '.png';
        d.body.appendChild(a);
        a.click();
        d.body.removeChild(a);
        setTimeout(function () { U.revokeObjectURL(a.href); }, 1000);
        if (status) {
          status.textContent = strings(d).downloaded;
          status.style.color = 'var(--green, #3ddc84)';
        }
      } catch (e) {
        if (status) status.textContent = strings(d).failed;
      }
    }, 'image/png');
  }

  function initAll(doc, win) {
    var d = getDoc(doc);
    var w = getWin(win, d);
    if (!d) return;
    var search = w && w.location ? w.location.search : '';
    var parsed = parseQuery(search);

    Object.keys(SPECS).forEach(function (sectionId) {
      var sec = d.getElementById(sectionId);
      if (!sec) return;
      if (sec.dataset && sec.dataset.deepLinkInit === '1') return;
      if (sec.dataset) sec.dataset.deepLinkInit = '1';

      var keys = Object.keys(SPECS[sectionId].params);
      var sectionState = {};
      keys.forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(parsed.state, k)) sectionState[k] = parsed.state[k];
      });
      applyState(sectionId, sectionState, d);

      // Push hydrated values through the page's existing update listeners so
      // the visible outputs and axes recalculate immediately.
      Array.prototype.forEach.call(sec.querySelectorAll('input, select'), function (el) {
        try {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (e) { /* older browsers */ }
      });

      var bar = d.createElement('div');
      bar.className = 'deep-link-bar';
      bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:16px;';

      var btn = d.createElement('button');
      btn.type = 'button';
      btn.className = 'deep-link-share';
      var L = strings(d);
      btn.textContent = L.copy;
      btn.style.cssText = 'background:var(--gold,#f5b942);color:#1a1206;border:0;border-radius:8px;padding:10px 16px;font-weight:700;font-size:.88rem;cursor:pointer;';
      bar.appendChild(btn);

      if (sectionId === 'comp-ev-bridge') {
        var proof = d.createElement('button');
        proof.type = 'button';
        proof.className = 'deep-link-proof';
        proof.textContent = L.proof;
        proof.style.cssText = 'background:transparent;color:var(--gold,#f5b942);border:1px solid var(--gold,#f5b942);border-radius:8px;padding:10px 16px;font-weight:700;font-size:.88rem;cursor:pointer;';
        bar.appendChild(proof);
        proof.addEventListener('click', function () { downloadProofCard(sectionId, status, d, w); });
      }

      var status = d.createElement('span');
      status.className = 'deep-link-status';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      status.style.cssText = 'font-size:.82rem;color:var(--muted,#98a2b6);';
      bar.appendChild(status);

      var myWarnings = parsed.warnings.filter(function (msg) {
        return keys.some(function (k) { return msg.indexOf(k) === 0; });
      });
      if (myWarnings.length) {
        status.textContent = L.adjusted + myWarnings.join(' ');
        status.style.color = 'var(--gold, #f5b942)';
        status.dataset.warning = '1';
      }

      sec.appendChild(bar);

      btn.addEventListener('click', function () { copyShareLink(sectionId, status, d, w); });

      Array.prototype.forEach.call(sec.querySelectorAll('input, select'), function (el) {
        el.addEventListener('input', function () { updateUrl(sectionId, d, w); });
        el.addEventListener('change', function () { updateUrl(sectionId, d, w); });
      });
    });
  }

  return {
    SPECS: SPECS,
    parseQuery: parseQuery,
    serializeState: serializeState,
    buildShareUrl: buildShareUrl,
    validate: validate,
    readState: readState,
    readAll: readAll,
    applyState: applyState,
    buildProofData: buildProofData,
    drawProofCard: drawProofCard,
    initAll: initAll,
    formatNumber: formatNumber
  };
});
