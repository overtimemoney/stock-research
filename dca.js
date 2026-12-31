/* DCA zones module (Justin 2026-12-30, modeled on DCAoptimizer's
 * functionality): one zone per stock per timeframe saying how much
 * of your usual monthly buy conditions support: 1X normal, 2X/3X/4X
 * buy zones on deeper dips, Light/Strong Trim near highs. Zone =
 * drawdown from the timeframe's trailing high (monthly closes):
 * 20-35% below = 2X, 35-50% = 3X, 50%+ = 4X; within 2% of high and
 * extended = trim. Includes baseline $ translation, zone-colored
 * monthly chart, months-in-zone, intramonth touch, and a backtest
 * of zone-timed buys vs plain monthly DCA. Educational only. */
var DCA_ZONES = [
  { key: '4x', mult: 4, name: '4X Extreme Buy Zone', color: '#a855f7' },
  { key: '3x', mult: 3, name: '3X Strong Buy Zone', color: '#3b82f6' },
  { key: '2x', mult: 2, name: '2X Buy Zone', color: '#22c55e' },
  { key: '1x', mult: 1, name: '1X Add / Hold Zone', color: '#eab308' },
  { key: 'lt', mult: 0, name: 'Light Trim', color: '#f97316' },
  { key: 'st', mult: 0, name: 'Strong Trim', color: '#ef4444' }
];
var DCA_SENS = { conservative: 8, standard: 0, aggressive: -8 };
function dcaZoneFor(ddPct, extPct) {
  var s = DCA_SENS[dcaState.sens] || 0;
  if (ddPct >= 50 + s) return DCA_ZONES[0];
  if (ddPct >= 35 + s) return DCA_ZONES[1];
  if (ddPct >= 20 + s) return DCA_ZONES[2];
  if (ddPct <= 2 && extPct >= 25) return DCA_ZONES[5];
  if (ddPct <= 5 && extPct >= 15) return DCA_ZONES[4];
  return DCA_ZONES[3];
}
var dcaState = { ticker: 'SPY', base: 500, rows: null, name: '', sens: 'standard' };
async function dcaFetch(T) {
  var j = await relayJSON('https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(T) + '?range=max&interval=1mo');
  var r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r || !r.timestamp) return null;
  var q = r.indicators.quote[0], adj = r.indicators.adjclose && r.indicators.adjclose[0].adjclose;
  var rows = [];
  for (var i = 0; i < r.timestamp.length; i++) {
    var c = adj && isNum(adj[i]) ? adj[i] : q.close[i];
    if (!isNum(c) || c <= 0) continue;
    rows.push({ t: r.timestamp[i] * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: c });
  }
  dcaState.name = (r.meta && (r.meta.longName || r.meta.shortName)) || '';
  return rows.length > 13 ? rows : null;
}
function dcaZoneAt(rows, i, lookback) {
  var hi = 0, s = Math.max(0, i - lookback + 1);
  for (var k = s; k <= i; k++) hi = Math.max(hi, rows[k].h || rows[k].c);
  var dd = hi > 0 ? (1 - rows[i].c / hi) * 100 : 0;
  var avg = 0, n = 0;
  for (var m = Math.max(0, i - 9); m <= i; m++) { avg += rows[m].c; n++; }
  var ext = n ? (rows[i].c / (avg / n) - 1) * 100 : 0;
  return { zone: dcaZoneFor(dd, ext), dd: dd, hi: hi };
}
function dcaBacktest(rows, base) {
  var start = Math.max(60, rows.length - 240);
  var shZ = 0, shP = 0, inZ = 0, inP = 0, zFlows = [], pFlows = [];
  for (var i = start; i < rows.length; i++) {
    var z = dcaZoneAt(rows, i, 60).zone;
    var amt = z.mult * base;
    if (amt > 0) { shZ += amt / rows[i].c; inZ += amt; }
    zFlows.push(amt); pFlows.push(base);
    shP += base / rows[i].c; inP += base;
  }
  var last = rows[rows.length - 1].c;
  function irr(flows, endVal) {
    var lo = -0.9, hi = 50;
    function npv(r) {
      var s = endVal / Math.pow(1 + r, flows.length / 12);
      for (var i = 0; i < flows.length; i++) s -= flows[i] / Math.pow(1 + r, i / 12);
      return s;
    }
    if (npv(lo) < 0 || npv(hi) > 0) return null;
    for (var it = 0; it < 80; it++) {
      var mid = (lo + hi) / 2;
      if (npv(mid) > 0) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2 * 100;
  }
  return { months: rows.length - start, zVal: shZ * last, zIn: inZ, pVal: shP * last, pIn: inP,
    zAvg: shZ ? inZ / shZ : 0, pAvg: shP ? inP / shP : 0,
    zIrr: irr(zFlows, shZ * last), pIrr: irr(pFlows, shP * last) };
}
function dcaChart(rows) {
  var view = rows.slice(-(dcaState.range || 120)), W = 340, H = 150, pad = 4;
  var hi = Math.max.apply(null, view.map(function (r) { return r.h || r.c; }));
  var lo = Math.min.apply(null, view.map(function (r) { return r.l || r.c; }));
  var bw = (W - pad * 2) / view.length;
  var bars = view.map(function (r, i) {
    var idx = rows.length - view.length + i;
    var z = dcaZoneAt(rows, idx, 60).zone;
    var y1 = pad + (hi - (r.h || r.c)) / (hi - lo || 1) * (H - pad * 2);
    var y2 = pad + (hi - (r.l || r.c)) / (hi - lo || 1) * (H - pad * 2);
    var yc = pad + (hi - r.c) / (hi - lo || 1) * (H - pad * 2);
    var x = pad + i * bw;
    return '<rect x="' + x.toFixed(1) + '" y="' + y1.toFixed(1) + '" width="' + Math.max(1, bw - 0.6).toFixed(1) +
      '" height="' + Math.max(1.5, y2 - y1).toFixed(1) + '" fill="' + z.color + '" opacity="0.45"/>' +
      '<rect x="' + x.toFixed(1) + '" y="' + (yc - 1).toFixed(1) + '" width="' + Math.max(1, bw - 0.6).toFixed(1) +
      '" height="2" fill="' + z.color + '"/>';
  }).join('');
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;display:block">' + bars + '</svg>';
}

function dcaExtras(rows, cur, base) {
  var last = rows[rows.length - 1];
  var badges = [];
  var seenDeep = false;
  for (var i = Math.max(0, rows.length - 25); i < rows.length - 1; i++) {
    if (dcaZoneAt(rows, i, 60).zone.mult >= 3) seenDeep = true;
  }
  if (cur.zone.mult >= 3 && !seenDeep) badges.push('Rare Dip');
  var avg10 = 0; for (var m = rows.length - 10; m < rows.length; m++) avg10 += rows[m].c;
  avg10 /= 10;
  if (last.c < avg10 && last.c < rows[rows.length - 2].c) badges.push('Still falling');
  if (last.c > avg10 && cur.zone.mult >= 2) badges.push('Turning up');
  var ladder = [[4, 50], [3, 35], [2, 20]].map(function (z) {
    var px = cur.hi * (1 - (z[1] + (DCA_SENS[dcaState.sens] || 0)) / 100);
    return '<div class="dca-ladder-row"><span style="color:' + DCA_ZONES[4 - z[0]].color + ';font-weight:800">' +
      z[0] + 'X</span><span>at or below $' + fmtNum(px, 2) + '</span><span class="fineprint">' +
      dcaMoney(z[0] * base) + '/mo</span></div>';
  }).join('');
  var opp = '';
  for (var k = rows.length - 2; k >= 0; k--) {
    var zk = dcaZoneAt(rows, k, 60).zone;
    if ((cur.zone.mult >= 2 && zk.mult === 0) || (cur.zone.mult <= 1 && zk.mult >= 3)) {
      var d = new Date(rows[k].t);
      opp = '<p class="fineprint">Last opposite signal: ' + zk.name + ' at $' + fmtNum(rows[k].c, 2) +
        ' (' + d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) + '), ' +
        (last.c >= rows[k].c ? '+' : '') + fmtNum((last.c / rows[k].c - 1) * 100, 1) + '% since.</p>';
      break;
    }
  }
  return (badges.length ? '<div class="dca-verdicts">' + badges.map(function (b) {
      return '<span class="dca-verdict" style="border-color:var(--gold);color:var(--gold)">' + b + ' \u2713</span>';
    }).join('') + '</div>' : '') + opp +
    '<h3 style="margin:14px 0 6px">Zone ladder</h3>' + ladder +
    '<p class="fineprint">Sensitivity: ' + dcaState.sens + '. Badges add context, they never change the verdict.</p>';
}
function dcaMoney(v) { return '$' + Math.round(v).toLocaleString('en-US'); }
async function dcaRender() {
  var box = document.getElementById('dca-box');
  if (!box) return;
  var T = dcaState.ticker, base = dcaState.base;
  box.innerHTML = '<div class="card"><p class="fineprint">Checking ' + esc(T) + ' zones…</p></div>';
  var rows = await dcaFetch(T).catch(function () { return null; });
  if (!rows) {
    box.innerHTML = '<div class="card"><p class="fineprint">Could not load price history for ' + esc(T) +
      '. Check the ticker and try again.</p></div>';
    return;
  }
  dcaState.rows = rows;
  var last = rows[rows.length - 1], prev = rows[rows.length - 2];
  var frames = [['W', 3], ['M', 60], ['Q', 120], ['Y', 100000]];
  var verdicts = frames.map(function (f) {
    var z = dcaZoneAt(rows, rows.length - 1, f[1]).zone;
    return '<span class="dca-verdict" style="border-color:' + z.color + ';color:' + z.color + '">' +
      f[0] + ' ' + (z.mult ? z.mult + 'X DCA' : 'TRIM') + '</span>';
  }).join('');
  var cur = dcaZoneAt(rows, rows.length - 1, 60);
  var monthsIn = 0;
  for (var i = rows.length - 1; i >= 0; i--) {
    if (dcaZoneAt(rows, i, 60).zone.key === cur.zone.key) monthsIn++; else break;
  }
  var touch = '';
  var lowZone = dcaZoneFor((1 - (last.l || last.c) / cur.hi) * 100, 0);
  if (lowZone.mult > cur.zone.mult) {
    touch = '<p class="fineprint">Intramonth touch: dipped into ' + lowZone.name + ' at $' +
      fmtNum(last.l, 2) + ' this month.</p>';
  }
  var valNote = '';
  try {
    var peH = await relayJSON('https://api.mispricedstocks.app/pe-history?t=' + encodeURIComponent(T), 15000).catch(function () { return null; });
    var dsD = (typeof getScanData === 'function') ? getScanData() : null;
    var recD = dsD && dsD.recs ? dsD.recs[T] : null;
    var fpe = recD && isNum(recD.forwardPE) ? recD.forwardPE : null;
    if (peH && isNum(peH.avg) && peH.avg > 0 && isNum(fpe) && fpe > 0) {
      var ratio = fpe / peH.avg;
      var idx = DCA_ZONES.indexOf(cur.zone);
      if (ratio <= 0.75 && idx > 0) { cur = { zone: DCA_ZONES[idx - 1], dd: cur.dd, hi: cur.hi }; valNote = 'Valuation tilt: forward P/E ' + fmtNum(fpe, 1) + ' vs its 5-year average ' + fmtNum(peH.avg, 1) + ', cheap for itself, zone bumped up one.'; }
      else if (ratio >= 1.35 && idx < DCA_ZONES.length - 1) { cur = { zone: DCA_ZONES[idx + 1], dd: cur.dd, hi: cur.hi }; valNote = 'Valuation tilt: forward P/E ' + fmtNum(fpe, 1) + ' vs its 5-year average ' + fmtNum(peH.avg, 1) + ', expensive for itself, zone pulled down one.'; }
      else valNote = 'Valuation check: forward P/E ' + fmtNum(fpe, 1) + ' vs its 5-year average ' + fmtNum(peH.avg, 1) + ', no tilt.';
    }
  } catch (e) {}
  var bt = dcaBacktest(rows, base);
  var amt = cur.zone.mult * base;
  box.innerHTML =
    '<div class="card">' +
    '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">' +
    '<strong style="font-size:20px">' + esc(T) + '</strong><span class="fineprint">' + esc(dcaState.name) + '</span></div>' +
    '<div style="font-size:26px;font-weight:800">$' + fmtNum(last.c, 2) +
    ' <span style="font-size:14px;color:' + (last.c >= prev.c ? '#22c55e' : '#ef4444') + '">' +
    (last.c >= prev.c ? '+' : '') + fmtNum((last.c / prev.c - 1) * 100, 1) + '% month</span></div>' +
    '<div class="dca-verdicts">' + verdicts + '</div>' +
    '<div class="dca-zone" style="background:' + cur.zone.color + '22;border:1.5px solid ' + cur.zone.color + '">' +
    '<div style="font-size:13px" class="fineprint">This month</div>' +
    '<div style="font-size:22px;font-weight:800;color:' + cur.zone.color + '">' + cur.zone.name + '</div>' +
    '<div class="fineprint">' + monthsIn + (monthsIn === 1 ? ' month' : ' months') + ' in zone · ' +
    fmtNum(cur.dd, 1) + '% below its 5-year high</div>' +
    (amt > 0 ? '<div style="margin-top:6px;font-size:17px"><strong>' + dcaMoney(amt) + '</strong> ' +
      '<span class="fineprint">' + cur.zone.mult + ' × ' + dcaMoney(base) + ' usual</span></div>'
      : '<div style="margin-top:6px" class="fineprint">Pause buying and review. Not a buy multiple.</div>') +
    '</div>' + (valNote ? '<p class="fineprint">' + valNote + '</p>' : '') + touch +
    '<div class="dca-chips" id="dca-range">' + [[12,'1Y'],[36,'3Y'],[60,'5Y'],[120,'10Y'],[100000,'All']].map(function (r) {
      return '<button type="button" class="btn-mini' + ((dcaState.range || 120) === r[0] ? ' on' : '') +
        '" data-dca-range="' + r[0] + '">' + r[1] + '</button>';
    }).join('') + '</div><div id="dca-chart">' + dcaChart(rows) + '</div>' +
    '<div class="dca-legend">' + DCA_ZONES.map(function (z) {
      return '<span><i style="background:' + z.color + '"></i>' + (z.mult ? z.mult + 'X' : z.name) + '</span>';
    }).join('') + '</div>' +
    dcaExtras(rows, cur, base) +
    '<h3 style="margin:14px 0 6px">Backtest: timed buys vs plain monthly</h3>' +
    '<p class="fineprint">Last ' + bt.months + ' months, ' + dcaMoney(base) + '/mo baseline. Zone months buy the multiple, trim months pause. Time-adjusted return is the yearly rate your actual dollars earned, counting when each buy went in. Hypothetical, no fees or taxes. Past results do not predict future returns.</p>' +
    '<div class="dca-bt"><div><span class="fineprint">Zone-timed</span><strong>' + dcaMoney(bt.zVal) + '</strong>' +
    '<span class="fineprint">put in ' + dcaMoney(bt.zIn) + ' · avg cost $' + fmtNum(bt.zAvg, 2) + '</span>' +
    (isNum(bt.zIrr) ? '<span class="fineprint gold-text">' + fmtNum(bt.zIrr, 1) + '%/yr time-adjusted</span>' : '') + '</div>' +
    '<div><span class="fineprint">Plain monthly</span><strong>' + dcaMoney(bt.pVal) + '</strong>' +
    '<span class="fineprint">put in ' + dcaMoney(bt.pIn) + ' · avg cost $' + fmtNum(bt.pAvg, 2) + '</span>' +
    (isNum(bt.pIrr) ? '<span class="fineprint gold-text">' + fmtNum(bt.pIrr, 1) + '%/yr time-adjusted</span>' : '') + '</div></div>' +
    '<p class="fineprint" style="margin-top:10px">Zones read how far price sits below its trailing high. Decision support, not automated trading. Educational only, not financial advice. You make every decision.</p>' +
    '</div>';
}
function dcaInit() {
  var go = document.getElementById('dca-go');
  if (!go || go.dataset.wired) return;
  go.dataset.wired = '1';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem('dcaPrefs') || '{}'); } catch (e) {}
  if (saved.ticker) dcaState.ticker = saved.ticker;
  if (isNum(saved.base) && saved.base > 0) dcaState.base = saved.base;
  var tIn = document.getElementById('dca-ticker'), bIn = document.getElementById('dca-base');
  tIn.value = dcaState.ticker; bIn.value = dcaState.base;
  function run() {
    var t = (tIn.value || '').trim().toUpperCase();
    var b = parseFloat(bIn.value);
    if (t) dcaState.ticker = t;
    if (isNum(b) && b > 0) dcaState.base = b;
    var sensEl = document.getElementById('dca-sens');
    if (sensEl) dcaState.sens = sensEl.value;
    try { localStorage.setItem('dcaPrefs', JSON.stringify({ ticker: dcaState.ticker, base: dcaState.base })); } catch (e) {}
    dcaRender();
  }
  if (typeof attachAutocomplete === 'function') attachAutocomplete(tIn, function () { run(); });
  go.addEventListener('click', run);
  tIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
  document.querySelectorAll('[data-dca-chip]').forEach(function (c) {
    c.addEventListener('click', function () { tIn.value = c.getAttribute('data-dca-chip'); run(); });
  });
  var pager = document.getElementById('mkt-pager');
  var dots = document.querySelectorAll('[data-mkt-dot]');
  if (pager) {
    pager.addEventListener('scroll', function () {
      var i = Math.max(0, Math.min(1, Math.round(pager.scrollLeft / (pager.clientWidth || 1))));
      dots.forEach(function (d, j) { d.classList.toggle('on', j === i); });
    }, { passive: true });
    dots.forEach(function (d) {
      d.addEventListener('click', function () {
        pager.scrollTo({ left: parseInt(d.getAttribute('data-mkt-dot'), 10) * pager.clientWidth, behavior: 'smooth' });
      });
    });
  }
  dcaRender();
}
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-dca-range]');
  if (!b || !dcaState.rows) return;
  dcaState.range = parseInt(b.getAttribute('data-dca-range'), 10);
  document.querySelectorAll('[data-dca-range]').forEach(function (x) {
    x.classList.toggle('on', x === b);
  });
  var c = document.getElementById('dca-chart');
  if (c) c.innerHTML = dcaChart(dcaState.rows);
});
document.addEventListener('DOMContentLoaded', dcaInit);
