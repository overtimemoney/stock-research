/* Mispriced Charts module: quarterly metrics, charts pack, income
 * flow. Split out of app.js 2026-12-27 (Justin's direction: one
 * module per job). Loaded before app.js; shares globals with it. */
/* ================= Quarterly metrics tool =================
 * 12 reported quarters of fundamentals (StockAnalysis statement
 * pages, which normalize SEC filings), one metric at a time as a bar
 * chart. EPS also gets analyst-consensus bars for the next few
 * quarters (Nasdaq) — the only metric with a published quarterly
 * consensus; the rest are reported quarters only. */
var QM_KEY = 'sr_qmetrics_v1';
var qmMetric = 'revenue';
var qmFreq = 'q';
var qmWin = 2;
var QM_WIN_CHOICES = [2, 3, 5, 10];
var qmStore = { ticker: null, q: null, y: null };
var qmEdgarFailedAt = 0;
function qmData() { return qmStore[qmFreq]; }
/* History window (Justin's ask, 2026-11-09): every chart shows the
 * last qmWin years by default — 2 years of annual bars, 8 quarters
 * of quarterly bars — adjustable up to 10 years via the History
 * chips. Slicing happens at render time on the finished series, so
 * Growth keeps its full-history lookback and estimates always ride
 * along after the reported window. CSV exports keep the full data. */
function qmWinCount() { return qmFreq === 'y' ? qmWin : qmWin * 4; }
function qmTail(arr, n) { return arr.length > n ? arr.slice(arr.length - n) : arr; }
function qmSegWindow(data) {
  if (!data || !data.years || data.years.length <= qmWin) return data;
  var cut = data.years.length - qmWin;
  var out = Object.assign({}, data);
  out.years = data.years.slice(cut);
  out.segments = (data.segments || []).map(function (sg) {
    var c = Object.assign({}, sg);
    if (sg.rev) c.rev = sg.rev.slice(cut);
    if (sg.op) c.op = sg.op.slice(cut);
    return c;
  });
  if (data.total) {
    var t = {};
    if (data.total.rev) t.rev = data.total.rev.slice(cut);
    if (data.total.op) t.op = data.total.op.slice(cut);
    out.total = t;
  }
  return out;
}
/* Export the statements behind the Charts tool as CSV (Justin's
 * pick from the Fiscal.ai comparison, 2026-11-03): the actuals the
 * app already fetched for this ticker and period view, raw dollars,
 * downloaded with the same Blob pattern as the backup export. */
function qmDownloadCsv(lines, suffix) {
  try {
    var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (qmStore.ticker || 'stock') + suffix;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  } catch (e) {}
}

function qmExportCsv() {
  if (qmMode === 'detail' && (qmMetric === 'segRev' || qmMetric === 'segOp')) {
    var sd = qmStore.seg;
    if (!sd || !sd.ok) return;
    var key = qmMetric === 'segRev' ? 'rev' : 'op';
    var head = ['Segment'].concat(sd.years.map(function (y) { return 'FY' + y; }));
    var lines = [head.join(',')];
    sd.segments.forEach(function (sg) {
      if (!sg[key]) return;
      lines.push(['"' + String(sg.name).replace(/"/g, '""') + '"'].concat(sg[key].map(function (v) { return isNum(v) ? String(Math.round(v)) : ''; })).join(','));
    });
    if (sd.total && sd.total[key]) {
      lines.push(['"Total"'].concat(sd.total[key].map(function (v) { return isNum(v) ? String(Math.round(v)) : ''; })).join(','));
    }
    qmDownloadCsv(lines, '_segments_' + key + '.csv');
    return;
  }
  if (qmMode === 'detail' && (qmMetric === 'peHist' || qmMetric === 'psHist' || qmMetric === 'peHistQ' || qmMetric === 'psHistQ')) {
    var isQ = qmMetric === 'peHistQ' || qmMetric === 'psHistQ';
    var isPe = qmMetric === 'peHist' || qmMetric === 'peHistQ';
    var rd = isQ ? qmStore.ratiosQ : qmStore.ratios;
    if (!rd) return;
    var series = isPe ? rd.pe : rd.ps;
    if (!series || !series.length) return;
    var rl = [(isQ ? 'Quarter' : 'Fiscal year') + ',' + (isPe ? 'P/E ratio' : 'P/S ratio')];
    series.forEach(function (p) { rl.push((isQ ? p.q : p.fy) + ',' + p.v); });
    qmDownloadCsv(rl, (isPe ? '_pe' : '_ps') + (isQ ? '_by_quarter.csv' : '_by_year.csv'));
    return;
  }
  if (qmMode === 'detail' && qmMetric === 'avEps') {
    var md = qmStore.mb;
    if (!md || !md.length) return;
    var ml = ['Quarter,Consensus estimate,Reported EPS'];
    md.forEach(function (p) { ml.push('"' + String(p.label).replace(/"/g, '""') + '",' + p.est + ',' + p.act); });
    qmDownloadCsv(ml, '_eps_vs_estimates.csv');
    return;
  }
  var d = qmData();
  if (!d || !d.periods || !d.periods.length) return;
  var cols = [['Period', 'periods'], ['Revenue', 'revenue'], ['Gross profit', 'grossProfit'],
    ['Operating income', 'operIncome'], ['Net income', 'netIncome'], ['EPS (diluted)', 'eps'],
    ['Free cash flow', 'fcf'], ['Shares outstanding', 'shares']];
  var lines = [cols.map(function (c) { return c[0]; }).join(',')];
  d.periods.forEach(function (p, i) {
    lines.push(cols.map(function (c, ci) {
      if (ci === 0) return '"' + String(p).replace(/"/g, '""') + '"';
      var v = d[c[1]] && d[c[1]][i];
      return isNum(v) ? String(Math.round(v * 10000) / 10000) : '';
    }).join(','));
  });
  try {
    var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (qmStore.ticker || 'stock') + '_' + (qmFreq === 'y' ? 'yearly' : 'quarterly') + '_financials.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  } catch (e) {}
}

function parseSAValueM(s) {
  if (s == null) return null;
  var t = String(s).replace(/[$,]/g, '').trim();
  if (!t || t === '-' || t === '\u2014') return null;
  var v = parseFloat(t);
  return isFinite(v) ? v : null;
}

function parseSAQuarterly(htmlIs, htmlCf, yearly, htmlBs) {
  var periods = null, byLabel = {};
  var head = yearly ? 'Fiscal Year' : 'Fiscal Quarter';
  [htmlIs, htmlCf, htmlBs].forEach(function (html) {
    if (!html) return;
    saTables(html).forEach(function (rows) {
      if (!rows.length || rows[0][0] !== head) return;
      if (!periods) {
        periods = rows[0].slice(1);
        if (yearly) periods = periods.filter(function (p) { return p !== 'TTM'; }).slice(0, 12);
        else periods = periods.slice(0, 44);
      }
      rows.slice(1).forEach(function (r) {
        if (byLabel[r[0]]) return;
        var vals = [];
        for (var i = 0; i < periods.length; i++) {
          var j = rows[0].indexOf(periods[i]);
          vals.push(j > 0 ? parseSAValueM(r[j]) : null);
        }
        byLabel[r[0]] = vals;
      });
    });
  });
  if (!periods) return null;
  function series(label, scale) {
    var raw = byLabel[label];
    if (!raw) return null;
    return raw.map(function (v) { return isNum(v) ? v * scale : null; }).reverse();
  }
  var M = 1e6;
  return {
    periods: periods.slice().reverse(),
    revenue: series('Revenue', M) || series('Total Revenue', M) || series('Revenue as Reported', M),
    grossProfit: series('Gross Profit', M),
    operIncome: series('Operating Income', M),
    netIncome: series('Net Income', M),
    /* The itemized lines the Income flow diagram cascades through
     * (same fetched statement -- no extra request). Keys are always
     * present (null when the filer doesn't report the line) so the
     * Charts cache check can tell a pre-flow cached dataset from a
     * current one. */
    costRev: series('Cost of Revenue', M) || series('Cost of Goods Sold', M) || series('Cost of Sales', M),
    rdExp: series('Research & Development', M),
    sgaExp: series('Selling, General & Admin', M) || series('Selling, General & Administrative', M),
    operExp: series('Operating Expenses', M),
    pretaxInc: series('Pretax Income', M),
    taxExp: series('Income Tax Expense', M),
    eps: series('EPS (Diluted)', 1) || series('Earnings Per Share', 1),
    shares: series('Shares Outstanding (Diluted)', M) || series('Shares Outstanding (Basic)', M),
    fcf: series('Free Cash Flow', M),
    /* Cash & investments includes long-term investments so the three
     * balance-sheet series tie out: cash - debt = net cash (debt),
     * exactly as StockAnalysis computes it (verified on AAPL). */
    bsCash: (function () {
      var c = series('Cash & Short-Term Investments', M) || series('Cash & Equivalents', M);
      var lt = series('Long-Term Investments', M);
      if (!c || !lt) return c;
      return c.map(function (v, i) { return (isNum(v) && isNum(lt[i])) ? v + lt[i] : v; });
    })(),
    bsDebt: series('Total Debt', M),
    bsNet: series('Net Cash (Debt)', M)
  };
}

function qmEstLabel(fiscalEnd) {
  var m = String(fiscalEnd || '').match(/^([A-Za-z]{3})[a-z]*\s+(\d{4})$/);
  return m ? m[1] + ' \u2019' + m[2].slice(2) : String(fiscalEnd || '');
}

/* Estimate bars continue the reported quarter sequence (last reported
 * Q3 2026 -> estimates Q4 2026, Q1 2027, ...), so every axis label is
 * the same short 'Qn \u2019YY' shape and 17 bars never collide. */
function qmNextQLabels(lastLabel, n) {
  var m = String(lastLabel || '').match(/Q([1-4])\s*(\d{4})/);
  if (!m) return null;
  var q = parseInt(m[1], 10), y = parseInt(m[2], 10), out = [];
  for (var i = 0; i < n; i++) { q++; if (q > 4) { q = 1; y++; } out.push('Q' + q + ' \u2019' + String(y).slice(2)); }
  return out;
}

/* Alpha Vantage fallback (2026-11-22): the relay Worker holds the AV
 * key and caches hard (its free tier is 25 calls/day across everyone),
 * so the app just asks the Worker. Returns the same shape
 * parseSAQuarterly produces, or null. */
var AV_STMT_URL = 'https://api.mispricedstocks.app/av-stmt';
async function fetchAvFallback(T, yearly) {
  try {
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var to = ctl ? setTimeout(function () { ctl.abort(); }, 25000) : null;
    var r = await fetch(AV_STMT_URL + '?t=' + encodeURIComponent(T) + '&p=' + (yearly ? 'y' : 'q'), ctl ? { signal: ctl.signal } : {});
    if (to) clearTimeout(to);
    if (!r.ok) return null;
    var j = await r.json();
    return (j && j.ok && j.data && j.data.revenue) ? j.data : null;
  } catch (e) { return null; }
}

async function fetchQMetrics(T, freq) {
  var yearly = freq === 'y';
  var cache = lsGet(QM_KEY, {});
  var day = new Date().toDateString();
  /* Statements change quarterly (2026-12-25): 30-day cache, not
   * same-day. Analyst-estimate fields inside (est) are dropped on
   * a cache hit per Justin's no-cached-estimates ruling. */
  if (cache[T] && cache[T][freq] && cache[T].ts && (Date.now() - cache[T].ts) < 30 * 864e5 &&
      'shares' in cache[T][freq] && 'bsDebt' in cache[T][freq] && 'costRev' in cache[T][freq]) {
    var qhit = cache[T][freq];
    if (qhit.est) { qhit = Object.assign({}, qhit); delete qhit.est; }
    return qhit;
  }
  var base = 'https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/';
  var suffix = yearly ? '' : '?p=quarterly';
  var needle = yearly ? 'Fiscal Year' : 'Fiscal Quarter';
  var ok = function (t) { return t.indexOf(needle) !== -1; };
  var fcUrl = 'https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/forecast/';
  async function fetchPages() {
    return Promise.all([
      relayFetch(base + 'income-statement/' + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; }),
      relayFetch(base + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; }),
      relayFetch(base + 'cash-flow-statement/' + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; }),
      yearly ? relayFetch(fcUrl, { timeout: 25000, validate: function (t) { return t.indexOf('Period Ending') !== -1; } }).catch(function () { return null; }) : Promise.resolve(null),
      relayFetch(base + 'balance-sheet/' + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; })
    ]);
  }
  var pages = await fetchPages();
  var data = parseSAQuarterly(pages[0] || pages[1], pages[2], yearly, pages[4]);
  /* Retry ladder before any fallback (2026-12-08): when every route
   * fails at once it is almost always a throttle window, and the
   * first Charts load for AXON died exactly that way while the
   * pages themselves were fine. Two retries on a short ladder
   * (1.5s, then 5s) ride out the common windows; the whole ladder
   * still lands well inside loadQm's 45s timeout. */
  for (var qmTry = 0; (!data || !data.revenue) && qmTry < 2; qmTry++) {
    await new Promise(function (r) { setTimeout(r, qmTry === 0 ? 1500 : 5000); });
    pages = await fetchPages();
    data = parseSAQuarterly(pages[0] || pages[1], pages[2], yearly, pages[4]);
  }
  /* The null check must come FIRST: when every page fails, data is
   * null and touching data.est threw the raw engine error Justin
   * screenshotted on 2026-11-15 instead of this plain message. */
  if (!data || !data.revenue) {
    /* StockAnalysis came back empty -- try the Alpha Vantage fallback
     * on the relay Worker before giving up (2026-11-22). */
    data = await fetchAvFallback(T, yearly);
    /* AXON has data -- when both sources miss, the honest message
     * is that the source didn't answer, not "No data found". */
    if (!data || !data.revenue) throw new Error('The data source didn\u2019t answer \u2014 try again');
  }
  data.est = yearly ? parseSAForecastMetrics(pages[3]) : null;
  data.estEps = [];
  try {
    var fc = await relayJSON('https://api.mispricedstocks.app/eps-path?t=' + encodeURIComponent(T));
    var q = yearly ? ((fc && fc.rows) || []) : ((fc && fc.qrows) || []);
    data.estEps = q.map(function (r) {
      return { label: qmEstLabel(r.fiscalEnd), eps: r.eps };
    }).filter(function (r) { return isNum(r.eps); });
  } catch (e) {}
  data.ticker = T;
  if (!cache[T] || !cache[T].ts || (Date.now() - cache[T].ts) >= 30 * 864e5) cache[T] = { day: day, ts: Date.now() };
  cache[T][freq] = data;
  lsSet(QM_KEY, cache);
  return data;
}

/* ---- Long history from SEC filings (EDGAR company facts) ---------
 * StockAnalysis publishes only 5 fiscal years / 20 quarters, so the
 * 10Y history window had nothing to show beyond that (Justin's
 * report, 2026-11-13: the P/E-by-year chart stopped at 2021 with 10Y
 * selected). EDGAR's company-facts feed carries the same line items
 * back a decade or more. The extracted series are merged UNDER the
 * StockAnalysis data: SA wins every period it covers, EDGAR only
 * prepends older periods. Quarterly Q4 is never filed on its own --
 * it is derived as fiscal year minus the 9-month year-to-date figure,
 * the same arithmetic every data vendor uses (validated against SA's
 * published quarters). Only the small extracted series are cached,
 * never the multi-MB raw facts file. */
var EDGAR_KEY = 'sr_edgar_v3';
var edgarCikMap = null;

var CIK_KEY = 'sr_cik_v1';
async function edgarCik(T) {
  if (!edgarCikMap) {
    /* The ticker->CIK map is a ~1MB SEC file that changes almost
     * never; keep a 30-day local copy so it stops being a fresh
     * download standing in front of every backfill. */
    var saved = lsGet(CIK_KEY, null);
    if (saved && saved.map && Date.now() - (saved.ts || 0) < 30 * 86400000) edgarCikMap = saved.map;
  }
  if (!edgarCikMap) {
    var tj = await relayJSON('https://www.sec.gov/files/company_tickers.json', 30000);
    var map = {};
    Object.keys(tj || {}).forEach(function (k) {
      var r = tj[k];
      if (r && r.ticker) map[String(r.ticker).toUpperCase()] = r.cik_str;
    });
    if (Object.keys(map).length) {
      edgarCikMap = map;
      lsSet(CIK_KEY, { ts: Date.now(), map: map });
    }
  }
  return edgarCikMap ? (edgarCikMap[T] || null) : null;
}

/* The fiscal-year label for a filing entry. EDGAR's fy field names
 * the year of the FILING a value rode in on, so a comparative column
 * in a later 10-K carries that later year. Values are taken from the
 * LATEST filing that reports a period (restated, split-adjusted --
 * the form a modern chart should show), and the min() guard keeps
 * that later filing year from labelling the period later than its
 * own end allows. */
function edgarLabelYear(e) {
  var endY = parseInt(String(e.end).slice(0, 4), 10);
  if (!isNum(endY)) return null;
  if (!e.fy) return endY;
  return Math.min(e.fy, endY);
}

/* One concept's entries -> { end: {v, label} }, latest filed wins
 * (the most recent restatement of that period).
 * mode: 'aDur' annual durations (~300-400d), 'qDur' true quarters
 * (~70-100d, Q1-Q3), 'ytd9' nine-month durations (~230-300d, for the
 * Q4 derivation), 'aInst' annual instants, 'qInst' any-quarter
 * instants (balance sheet). */
/* Mode filter shared by edgarMap and edgarEras: returns undefined
 * to reject an entry, a string label for annual modes, or null for
 * quarterly modes (their labels are assigned at assembly time from
 * the fiscal-year windows — see edgarAssemble: a Dec-ending Q1
 * belongs to the fiscal year ending the following autumn for some
 * filers and to the calendar year for others, and only the filer's
 * own FY ends can say which). */
function edgarModeLabel(e, mode) {
  var hasStart = !!e.start;
  var span = hasStart ? Math.round((Date.parse(e.end) - Date.parse(e.start)) / 86400000) : 0;
  if (mode === 'aDur') return (e.fp === 'FY' && hasStart && span >= 300 && span <= 400) ? 'FY ' + edgarLabelYear(e) : undefined;
  if (mode === 'qDur') return ((e.fp === 'Q1' || e.fp === 'Q2' || e.fp === 'Q3') && hasStart && span >= 70 && span <= 100) ? null : undefined;
  if (mode === 'ytd9') return (e.fp === 'Q3' && hasStart && span >= 230 && span <= 300) ? null : undefined;
  if (mode === 'aInst') return (e.fp === 'FY' && !hasStart) ? 'FY ' + edgarLabelYear(e) : undefined;
  if (mode === 'qInst') return (!hasStart && (e.fp === 'Q1' || e.fp === 'Q2' || e.fp === 'Q3' || e.fp === 'FY')) ? null : undefined;
  return undefined;
}

function edgarMap(facts, concepts, unitPref, mode) {
  var tax = (facts && facts['us-gaap']) || {};
  var combined = {};
  for (var ci = 0; ci < concepts.length; ci++) {
    var node = tax[concepts[ci]];
    if (!node || !node.units) continue;
    var unit = null;
    for (var ui = 0; ui < unitPref.length; ui++) if (node.units[unitPref[ui]]) { unit = unitPref[ui]; break; }
    if (!unit) continue;
    var byEnd = {};
    node.units[unit].forEach(function (e) {
      if (!e || !e.end || !isNum(e.val)) return;
      var label = edgarModeLabel(e, mode);
      if (label === undefined) return;
      var cur = byEnd[e.end];
      if (!cur || String(e.filed || '') > String(cur.filed || '')) {
        byEnd[e.end] = { v: e.val, label: label, filed: e.filed || '', fy: e.fy, end: e.end };
      }
    });
    /* Concepts are in priority order, but filers migrate between
     * them (pre/post ASC 606 revenue is the classic case), so a
     * lower-priority concept still contributes the periods the
     * higher one never reported. */
    Object.keys(byEnd).forEach(function (end) { if (!combined[end]) combined[end] = byEnd[end]; });
  }
  return combined;
}

/* Like edgarMap, but keeps every DISTINCT value a period was ever
 * filed with: end -> { vals: [{v, first, last, fy, label}] } sorted
 * by first filing. A period's value changes across filings almost
 * only when a stock split restates it — that is what makes split
 * reconstruction possible. */
function edgarEras(facts, concepts, unitPref, mode) {
  var tax = (facts && facts['us-gaap']) || {};
  var combined = {};
  for (var ci = 0; ci < concepts.length; ci++) {
    var node = tax[concepts[ci]];
    if (!node || !node.units) continue;
    var unit = null;
    for (var ui = 0; ui < unitPref.length; ui++) if (node.units[unitPref[ui]]) { unit = unitPref[ui]; break; }
    if (!unit) continue;
    var byEnd = {};
    node.units[unit].forEach(function (e) {
      if (!e || !e.end || !isNum(e.val)) return;
      var label = edgarModeLabel(e, mode);
      if (label === undefined) return;
      var vm = byEnd[e.end] || (byEnd[e.end] = {});
      var rec = vm[e.val];
      var filed = e.filed || '';
      if (!rec) vm[e.val] = { v: e.val, first: filed, last: filed, fy: e.fy, label: label };
      else {
        if (filed < rec.first) rec.first = filed;
        if (filed > rec.last) rec.last = filed;
      }
    });
    Object.keys(byEnd).forEach(function (end) {
      if (combined[end]) return;
      var vals = Object.keys(byEnd[end]).map(function (k) { return byEnd[end][k]; });
      vals.sort(function (a, b) { return a.first < b.first ? -1 : 1; });
      combined[end] = { vals: vals };
    });
  }
  return combined;
}

/* Detect stock splits from the EPS eras themselves. When a split
 * restates history, the same period shows up with a new value whose
 * ratio to the old one is the split factor (11.89 -> 2.97 across
 * Apple's 4:1). Candidates from many periods cluster into one event
 * (a lone changed value is a restatement, not a split, so an event
 * needs support from at least two distinct periods). The event's
 * date is the last day the old values were still being filed —
 * necessarily just before the split took effect, since post-split
 * filings restate every period they present. */
function edgarSplitEvents(facts) {
  var cands = [];
  [edgarEras(facts, EDGAR_CONCEPTS.eps, ['USD/shares'], 'aDur'),
   edgarEras(facts, EDGAR_CONCEPTS.eps, ['USD/shares'], 'qDur')].forEach(function (eras) {
    Object.keys(eras).forEach(function (end) {
      var vals = eras[end].vals;
      for (var i = 1; i < vals.length; i++) {
        var k = vals[i - 1].v / vals[i].v;
        if (isNum(k) && (k >= 1.4 || k <= 1 / 1.4)) cands.push({ k: k, lastOld: vals[i - 1].last, end: end });
      }
    });
  });
  cands.sort(function (a, b) { return a.lastOld < b.lastOld ? -1 : 1; });
  var clusters = [];
  cands.forEach(function (c) {
    var cl = clusters[clusters.length - 1];
    if (cl && Math.abs(Math.log(c.k / cl.k)) <= 0.05 && (Date.parse(c.lastOld) - Date.parse(cl.date)) <= 370 * 86400000) {
      cl.ends[c.end] = true;
      cl.ks.push(c.k);
      if (c.lastOld > cl.date) cl.date = c.lastOld;
      var sorted = cl.ks.slice().sort(function (a, b) { return a - b; });
      cl.k = sorted[Math.floor(sorted.length / 2)];
    } else {
      var ends0 = {}; ends0[c.end] = true;
      clusters.push({ k: c.k, ks: [c.k], date: c.lastOld, ends: ends0 });
    }
  });
  /* Events older than ~13 years are dropped: they could only
   * affect periods outside every window the app shows, and the
   * earliest EDGAR data is noisy enough to fake one (a k=0.69
   * "event" in Apple's 2009 filings). */
  var cutoff = new Date(Date.now() - 13 * 366 * 86400000).toISOString().slice(0, 10);
  return clusters.filter(function (cl) { return Object.keys(cl.ends).length >= 2 && cl.date >= cutoff; })
    .map(function (cl) { return { date: cl.date, k: cl.k }; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}

/* Per-share map (EPS, share count) with split reconstruction. Each
 * period starts from its originally-filed value and is carried
 * across every split that took effect after the period ended
 * (EPS divides by the cumulative factor, share count multiplies).
 * Where EDGAR's own latest value already reflects every split —
 * it agrees with the reconstruction, or it is a genuinely restated
 * value filed after the last applicable split — the filed value
 * itself is used, so reconstructed years sit seamlessly beside
 * restated ones. This is what lets P/E by year run the full ten
 * years even for stocks that split along the way (Justin's ask,
 * 2026-11-13). */
function edgarPerShareMap(facts, concepts, unitPref, mode, events, isShares) {
  var eras = edgarEras(facts, concepts, unitPref, mode);
  var out = {};
  Object.keys(eras).forEach(function (end) {
    var vals = eras[end].vals;
    var earliest = vals[0], latest = vals[0];
    vals.forEach(function (r) { if (r.last > latest.last) latest = r; });
    var F = 1, lastEv = null;
    (events || []).forEach(function (ev) { if (end < ev.date) { F *= ev.k; lastEv = ev.date; } });
    var v;
    if (F === 1) v = latest.v;
    else {
      var adj = isShares ? earliest.v * F : earliest.v / F;
      if (Math.abs(latest.v - adj) <= 0.03 * Math.abs(adj)) v = latest.v;
      else if (lastEv && latest.last > lastEv && Math.abs(latest.v - earliest.v) > 0.01 * Math.abs(earliest.v)) v = latest.v;
      else v = adj;
    }
    out[end] = { v: v, label: latest.label, filed: latest.last, fy: latest.fy, end: end };
  });
  return out;
}

/* Quarterly map for a flow concept: direct quarters plus Q4 derived
 * as FY minus the 9-month YTD ending ~one quarter before the FY end.
 * Per-share concepts route through the split reconstruction, and the
 * Q4 derivation then runs on adjusted values throughout. */
function edgarQuarterMap(facts, concepts, unitPref, perShare) {
  function pick(mode) {
    return perShare ? edgarPerShareMap(facts, concepts, unitPref, mode, perShare.events, perShare.isShares)
                    : edgarMap(facts, concepts, unitPref, mode);
  }
  var out = pick('qDur');
  /* Share counts are weighted averages, not flows: a fiscal Q4
   * derived as FY minus 9M leaves a small NEGATIVE residue, not a
   * share count (proved on AAPL's real facts, 2026-11-19: every
   * derived Q4 2016-2022 came out -69M to -163M against real
   * quarters of 16-22B -- the broken bars in Justin's screenshot).
   * Shares keep only real reported quarters. Flows (revenue,
   * income, cash flow) still derive: for them the subtraction is
   * the filer's own arithmetic. */
  if (perShare && perShare.isShares) return out;
  var fy = pick('aDur');
  var ytd = pick('ytd9');
  Object.keys(fy).forEach(function (fEnd) {
    if (out[fEnd]) return;
    var fT = Date.parse(fEnd);
    var best = null;
    Object.keys(ytd).forEach(function (yEnd) {
      var gap = Math.round((fT - Date.parse(yEnd)) / 86400000);
      if (gap >= 60 && gap <= 130 && (!best || yEnd > best)) best = yEnd;
    });
    if (best) out[fEnd] = { v: fy[fEnd].v - ytd[best].v, label: null, filed: fy[fEnd].filed, fy: fy[fEnd].fy, end: fEnd };
  });
  return out;
}

/* Quarterly labels from the filer's own fiscal-year windows:
 * fyWin is the annual series' [{end, year}] — a quarter takes the
 * year of the first FY end at or after it, numbered from that FY
 * end backwards (the FY-end quarter is Q4), and quarters past the
 * last filed FY end belong to the in-progress year. This reproduces
 * each filer's own convention (Apple's Dec quarter is Q1 of the
 * fiscal year ending the next autumn; JPMorgan's is Q4 of the
 * calendar year) without hardcoding any calendar. */
function edgarQuarterLabels(ends, fyWin) {
  var labels = new Array(ends.length);
  var groups = [], tail = [], wi = 0, curWi = -1;
  ends.forEach(function (end, i) {
    while (wi < fyWin.length && end > fyWin[wi].end) wi++;
    if (wi >= fyWin.length) { tail.push(i); return; }
    if (wi !== curWi) { groups.push({ year: fyWin[wi].year, idxs: [] }); curWi = wi; }
    groups[groups.length - 1].idxs.push(i);
  });
  groups.forEach(function (g) {
    var n = g.idxs.length;
    for (var k = 0; k < n; k++) {
      var fromEnd = n - 1 - k;
      labels[g.idxs[k]] = 'Q' + (4 - (fromEnd % 4)) + ' ' + (g.year - Math.floor(fromEnd / 4));
    }
  });
  var baseYear = fyWin[fyWin.length - 1].year;
  tail.forEach(function (idxPos, k) {
    labels[idxPos] = 'Q' + ((k % 4) + 1) + ' ' + (baseYear + 1 + Math.floor(k / 4));
  });
  return labels;
}

/* Assemble per-end concept maps into the qm data shape (parallel
 * arrays, oldest first, capped to the most recent `cap` periods).
 * Backbone = union of every map's period ends; a period's label
 * comes from its revenue entry when there is one (annual), or from
 * the fiscal-year windows when fyWin is given (quarterly). */
function edgarAssemble(maps, cap, fyWin) {
  var endSet = {};
  Object.keys(maps).forEach(function (k) { Object.keys(maps[k]).forEach(function (e) { endSet[e] = true; }); });
  var ends = Object.keys(endSet).sort().slice(-cap);
  if (!ends.length) return null;
  var winLabels = (fyWin && fyWin.length) ? edgarQuarterLabels(ends, fyWin) : null;
  function labelFor(end, idx) {
    if (winLabels) return winLabels[idx];
    if (maps.revenue && maps.revenue[end]) return maps.revenue[end].label;
    var ks = Object.keys(maps);
    for (var i = 0; i < ks.length; i++) if (maps[ks[i]][end]) return maps[ks[i]][end].label;
    return end;
  }
  function col(name) {
    return ends.map(function (e) { var r = maps[name] && maps[name][e]; return r ? r.v : null; });
  }
  function sumCol(names) {
    return ends.map(function (e) {
      var tot = null;
      names.forEach(function (n) { var r = maps[n] && maps[n][e]; if (r) tot = (tot === null ? 0 : tot) + r.v; });
      return tot;
    });
  }
  function diffCol(a, b) {
    return ends.map(function (e) {
      var ra = maps[a] && maps[a][e], rb = maps[b] && maps[b][e];
      return (ra && rb) ? ra.v - rb.v : null;
    });
  }
  var bsCash = ends.map(function (e) {
    var c = maps.cashEq && maps.cashEq[e];
    if (!c) return null;
    var tot = c.v;
    ['stInvest', 'ltInvest'].forEach(function (n) { var r = maps[n] && maps[n][e]; if (r) tot += r.v; });
    return tot;
  });
  var bsDebt = sumCol(['debtCur', 'debtNoncur']);
  var out = {
    periods: ends.map(function (e, i) { return labelFor(e, i); }), ends: ends,
    revenue: col('revenue'), grossProfit: col('grossProfit'), operIncome: col('operIncome'),
    netIncome: col('netIncome'), eps: col('eps'), shares: col('shares'),
    costRev: col('costRev'), rdExp: col('rdExp'), sgaExp: col('sgaExp'),
    pretaxInc: col('pretaxInc'), taxExp: col('taxExp'),
    fcf: diffCol('ocf', 'capex'), bsCash: bsCash, bsDebt: bsDebt,
    bsNet: ends.map(function (e, i) { return (isNum(bsCash[i]) && isNum(bsDebt[i])) ? bsCash[i] - bsDebt[i] : null; })
  };
  return out;
}

var EDGAR_CONCEPTS = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet', 'RevenuesNetOfInterestExpense'],
  grossProfit: ['GrossProfit'],
  operIncome: ['OperatingIncomeLoss'],
  netIncome: ['NetIncomeLoss', 'ProfitLoss'],
  costRev: ['CostOfGoodsAndServicesSold', 'CostOfGoodsSold', 'CostOfRevenue'],
  rdExp: ['ResearchAndDevelopmentExpense'],
  sgaExp: ['SellingGeneralAndAdministrativeExpense'],
  pretaxInc: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments'],
  taxExp: ['IncomeTaxExpenseBenefit'],
  eps: ['EarningsPerShareDiluted'],
  shares: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfSharesOutstandingBasic'],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  cashEq: ['CashAndCashEquivalentsAtCarryingValue'],
  stInvest: ['MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent', 'AvailableForSaleSecuritiesCurrent', 'ShortTermInvestments'],
  ltInvest: ['MarketableSecuritiesNoncurrent', 'AvailableForSaleSecuritiesNoncurrent', 'LongTermInvestments'],
  debtCur: ['DebtCurrent', 'LongTermDebtCurrent', 'ShortTermBorrowings'],
  debtNoncur: ['LongTermDebtNoncurrent', 'LongTermDebt', 'LongTermDebtAndCapitalLeaseObligationsNoncurrent']
};

async function fetchEdgarHistory(T) {
  var cache = lsGet(EDGAR_KEY, {});
  var day = new Date().toDateString();
  var ent = cache[T];
  /* A successful backfill stays good for a week: the assembled
   * history is filed fact, and the merge only ever prepends it
   * UNDER StockAnalysis data, so the recent periods the cache
   * might lag on are always covered by SA. (Was: same-day only,
   * which re-rolled the dice on a ~5MB SEC download every morning
   * — and a lost roll silently meant SA-only chart depth.) */
  if (ent && ent.data && ((ent.ts && Date.now() - ent.ts < 7 * 86400000) || (!ent.ts && ent.day === day))) return ent.data;
  if (ent && !ent.data && ent.day === day) return null; /* definitive no-CIK answer, cached for the day */
  var cik = null;
  try { cik = await edgarCik(T); } catch (e) {}
  if (!edgarCikMap) return null; /* ticker map itself failed to load: retry next open */
  if (!cik) {
    /* No CIK = not an SEC filer: a definitive answer, safe to cache
     * for the day. */
    cache[T] = { day: day, ts: Date.now(), data: null };
    lsSet(EDGAR_KEY, cache);
    return null;
  }
  /* The facts file runs ~5MB and the SEC intermittently rate-limits
   * the relays' shared egress, so this download gets a long race
   * plus one retry — the generic 10s race lost too often, and every
   * loss silently cost the charts their long history. */
  var facts = null;
  for (var attempt = 0; attempt < 2 && !facts; attempt++) {
    try {
      var raw = await relayJSON('https://data.sec.gov/api/xbrl/companyfacts/CIK' + String(cik).padStart(10, '0') + '.json', 45000);
      facts = (raw && raw.facts) || null;
    } catch (e) {}
    if (!facts && attempt === 0) await new Promise(function (r) { setTimeout(r, 3000); });
  }
  if (!facts) return null; /* transient failure: not cached, next open retries */
  var MONEY = ['USD'], SHARES = ['shares'], PER = ['USD/shares'];
  var splitEvents = [];
  try { splitEvents = edgarSplitEvents(facts); } catch (e) {}
  function mapsFor(modeDur, modeInst) {
    return {
      revenue: edgarMap(facts, EDGAR_CONCEPTS.revenue, MONEY, modeDur),
      grossProfit: edgarMap(facts, EDGAR_CONCEPTS.grossProfit, MONEY, modeDur),
      operIncome: edgarMap(facts, EDGAR_CONCEPTS.operIncome, MONEY, modeDur),
      netIncome: edgarMap(facts, EDGAR_CONCEPTS.netIncome, MONEY, modeDur),
      costRev: edgarMap(facts, EDGAR_CONCEPTS.costRev, MONEY, modeDur),
      rdExp: edgarMap(facts, EDGAR_CONCEPTS.rdExp, MONEY, modeDur),
      sgaExp: edgarMap(facts, EDGAR_CONCEPTS.sgaExp, MONEY, modeDur),
      pretaxInc: edgarMap(facts, EDGAR_CONCEPTS.pretaxInc, MONEY, modeDur),
      taxExp: edgarMap(facts, EDGAR_CONCEPTS.taxExp, MONEY, modeDur),
      eps: edgarPerShareMap(facts, EDGAR_CONCEPTS.eps, PER, 'aDur', splitEvents, false),
      shares: edgarPerShareMap(facts, EDGAR_CONCEPTS.shares, SHARES, 'aDur', splitEvents, true),
      ocf: edgarMap(facts, EDGAR_CONCEPTS.ocf, MONEY, modeDur),
      capex: edgarMap(facts, EDGAR_CONCEPTS.capex, MONEY, modeDur),
      cashEq: edgarMap(facts, EDGAR_CONCEPTS.cashEq, MONEY, modeInst),
      stInvest: edgarMap(facts, EDGAR_CONCEPTS.stInvest, MONEY, modeInst),
      ltInvest: edgarMap(facts, EDGAR_CONCEPTS.ltInvest, MONEY, modeInst),
      debtCur: edgarMap(facts, EDGAR_CONCEPTS.debtCur, MONEY, modeInst),
      debtNoncur: edgarMap(facts, EDGAR_CONCEPTS.debtNoncur, MONEY, modeInst)
    };
  }
  function qMaps() {
    var m = mapsFor('qDur', 'qInst');
    ['revenue', 'grossProfit', 'operIncome', 'netIncome', 'eps', 'shares', 'ocf', 'capex'].forEach(function (k) {
      var unit = k === 'eps' ? PER : (k === 'shares' ? SHARES : MONEY);
      var ps = (k === 'eps') ? { events: splitEvents, isShares: false }
             : (k === 'shares') ? { events: splitEvents, isShares: true } : null;
      m[k] = edgarQuarterMap(facts, EDGAR_CONCEPTS[k], unit, ps);
    });
    return m;
  }
  var annualObj = edgarAssemble(mapsFor('aDur', 'aInst'), 12);
  var fyWin = null;
  if (annualObj) {
    fyWin = annualObj.ends.map(function (e, i) {
      var m = String(annualObj.periods[i]).match(/(\d{4})/);
      return m ? { end: e, year: parseInt(m[1], 10) } : null;
    }).filter(function (w) { return !!w; });
    if (!fyWin.length) fyWin = null;
  }
  var data = { annual: annualObj, quarterly: edgarAssemble(qMaps(), 44, fyWin) };
  if (!data.annual && !data.quarterly) data = null;
  if (data) edgarSplitGuard(data);
  cache[T] = { day: day, ts: Date.now(), data: data };
  lsSet(EDGAR_KEY, cache);
  return data;
}

/* Split guard (safety net). edgarPerShareMap rebuilds per-share
 * history on today's share basis using split factors measured from
 * EDGAR's own restated values, so this guard should find nothing.
 * It stays for splits the reconstruction could not measure (no
 * restated period to learn the factor from): pre-split EPS and
 * share counts would otherwise chart as a fake cliff at the split.
 * Rather than show that, detect the split signature in the annual
 * series and blank the per-share metrics (EPS, shares) on the old
 * side of the boundary, quarters included. The signature is the
 * share count jumping by 1.8x or more in a year when revenue and
 * net income moved only smoothly -- a real business almost never
 * does that; a split (or a recap with the same comparability
 * problem) does. Money totals are split-immune and keep their full
 * history. */
function edgarSplitGuard(data) {
  var a = data.annual;
  if (!a || !a.shares) return;
  var boundaryEnd = null;
  for (var i = 1; i < a.periods.length; i++) {
    var s0 = a.shares[i - 1], s1 = a.shares[i];
    if (!isNum(s0) || !isNum(s1) || s0 <= 0 || s1 <= 0) continue;
    var shR = s1 / s0;
    if (shR < 1.8 && shR > 1 / 1.8) continue;
    /* A split multiplies the share count while the business barely
     * moves. (EPS can't testify: at the boundary it is usually
     * nominal on one side and adjusted on the other, which is the
     * very inconsistency being guarded against.) */
    var r0 = a.revenue[i - 1], r1 = a.revenue[i], n0 = a.netIncome[i - 1], n1 = a.netIncome[i];
    var revOk = (isNum(r0) && isNum(r1) && r0 > 0) ? (r1 / r0 >= 0.45 && r1 / r0 <= 2.2) : null;
    var niOk = (isNum(n0) && isNum(n1) && n0 > 0) ? (n1 / n0 >= 0.4 && n1 / n0 <= 2.5) : null;
    if (revOk === false || niOk === false) continue;
    if (revOk === null && niOk === null) continue;
    for (var j = 0; j < i; j++) { a.eps[j] = null; a.shares[j] = null; }
    boundaryEnd = a.ends[i - 1];
  }
  if (boundaryEnd && data.quarterly) {
    var q = data.quarterly;
    for (var qi = 0; qi < q.periods.length; qi++) {
      if (q.ends[qi] <= boundaryEnd) { q.eps[qi] = null; q.shares[qi] = null; }
    }
  }
}

/* Merge the EDGAR history under the loaded SA data: only periods
 * strictly older than SA's first period are prepended, so every
 * value SA publishes stays exactly as published. Idempotent per
 * data object (the _ext flag). */
function qmMergeEdgar() {
  var ext = qmStore.edgar;
  if (!ext || ext === 'loading') return;
  [['y', ext.annual, qmKeyAnnual], ['q', ext.quarterly, qmKeyQuarter]].forEach(function (cfg) {
    var d = qmStore[cfg[0]];
    if (!d || d._ext || !d.periods || !d.periods.length || !cfg[1]) return;
    d._ext = true;
    var firstKey = cfg[2](d.periods[0]);
    if (firstKey === null) return;
    var older = [];
    cfg[1].periods.forEach(function (p, i) {
      var k = cfg[2](p);
      if (k !== null && k < firstKey) older.push(i);
    });
    if (!older.length) return;
    function pre(arr, src) {
      return older.map(function (i) { return src ? src[i] : null; }).concat(arr || []);
    }
    d.periods = pre(d.periods, cfg[1].periods);
    ['revenue', 'grossProfit', 'operIncome', 'netIncome', 'eps', 'shares', 'fcf', 'bsCash', 'bsDebt', 'bsNet',
     'costRev', 'rdExp', 'sgaExp', 'operExp', 'pretaxInc', 'taxExp'].forEach(function (k) {
      d[k] = pre(d[k], cfg[1][k]);
    });
    if (qmFreq === cfg[0]) {
      var st = $('qm-status');
      if (st) st.textContent = d.ticker + ' · last ' + d.periods.length + ' reported ' + (cfg[0] === 'y' ? 'years' : 'quarters');
    }
  });
}
function qmKeyAnnual(label) {
  var m = String(label).match(/(\d{4})/);
  return m ? parseInt(m[1], 10) : null;
}
function qmKeyQuarter(label) {
  var m = String(label).match(/Q([1-4])\D+(\d{4})/);
  return m ? parseInt(m[2], 10) * 10 + parseInt(m[1], 10) : null;
}

function fmtSharesShort(v) {
  if (!isNum(v)) return '\u2014';
  var sign = v < 0 ? '-' : '', a = Math.abs(v);
  if (a >= 1e9) return sign + fmtNum(a / 1e9, 2) + 'B';
  if (a >= 1e6) return sign + fmtNum(a / 1e6, 1) + 'M';
  return sign + fmtNum(a, 0);
}
function fmtMoneyShort(v) {
  if (!isNum(v)) return '\u2014';
  var sign = v < 0 ? '-' : '';
  return sign + fmtCap(Math.abs(v));
}

function qmShortQ(label) {
  return String(label || '').replace(/(\d{4})/, function (y) { return '\u2019' + y.slice(2); });
}

function qmBarsSVG(pts, fmt, big, gline, combo) {
  /* Detail view renders BIG (Justin's ask, 2026-11-15): nearly
   * double the height and larger labels, since the popup is the
   * place you actually read values. */
  var w = 640, h = big ? 400 : 224, padT = big ? 46 : 32, padX = 6;
  var pair = combo && combo.pair ? combo.pair : null;
  var mline = combo && combo.line ? combo.line : null;
  var padR = mline ? 46 : 6;
  var allVals = pts.map(function (p) { return p.value; });
  if (pair) pair.forEach(function (v) { if (isNum(v)) allVals.push(v); });
  var max = Math.max.apply(null, allVals.concat([0]));
  var min = Math.min.apply(null, allVals.concat([0]));
  var span = (max - min) || 1;
  var vfsEarly = pts.length <= 8 ? 16.5 : pts.length <= 13 ? 14.5 : 12.5;
  if (big) vfsEarly = Math.round(vfsEarly * 1.35 * 2) / 2;
  var bw = (w - padX - padR) / pts.length;
  /* Legibility fitting (Justin's screenshots, 2026-11-01: 12 bars of
   * "$794.1M" / "108.0M" ran together into one unreadable string).
   * Measure the widest label against its bar slot; if it cannot fit,
   * first compact the labels (794.1M -> 794M, 108.0M -> 108M, 67.0% ->
   * 67%), then shrink the label font just enough, floored at 10.5.
   * Small values (EPS $3.25, $1.2B) are never compacted. */
  var labs = pts.map(function (p) { return String(fmt(p.value)); });
  function qmCompact(t) {
    return t.replace(/(\d{3,})\.(\d)([MBK])(?!\d)/, function (m, a, b, u) { return String(parseInt(a, 10) + (parseInt(b, 10) >= 5 ? 1 : 0)) + u; })
            .replace(/\.0([MBK%])/, '$1');
  }
  function widest(ls) { return ls.reduce(function (a, t) { return Math.max(a, t.length); }, 0); }
  var vfs = vfsEarly;
  if (widest(labs) * vfs * 0.64 > bw * 0.98) {
    labs = labs.map(qmCompact);
    var est = widest(labs) * vfs * 0.64;
    if (est > bw * 0.98) vfs = Math.max(big ? 14 : 10.5, Math.floor(vfs * (bw * 0.98 / est) * 2) / 2);
  }
  /* Last resort (Justin's screenshot, 2026-11-15: 20 quarterly bars
   * at the 10Y window -- even the floored 10.5px font leaves "$51.7B"
   * wider than its bar slot, so neighbours ran together). Thin the
   * labels: show every Nth one, counting back from the last bar so
   * the latest value is always labelled. */
  var labStride = 1;
  var estW = widest(labs) * vfs * 0.64;
  if (estW > bw * 0.98) labStride = Math.max(2, Math.ceil(estW / (bw * 0.98)));
  var labs2 = null, pairStride = 1, vfs2 = vfs;
  if (pair) {
    labs2 = pair.map(function (v) { return isNum(v) ? String(combo.pairFmt(v)) : ''; }).map(qmCompact);
    var estW2 = widest(labs2) * vfs2 * 0.64;
    if (estW2 > bw * 0.94) {
      vfs2 = Math.max(big ? 13 : 10.5, Math.floor(vfs * (bw * 0.94 / estW2) * 2) / 2);
      estW2 = widest(labs2) * vfs2 * 0.64;
    }
    if (estW2 > bw * 0.94) pairStride = Math.max(2, Math.ceil(estW2 / (bw * 0.94)));
  }
  /* Value labels are collected and painted LAST (after the bars and
   * the overlay lines) so a bar can never bury one -- Justin's
   * screenshot had a Net income label half-covered by the next
   * Revenue bar -- and each label's center is clamped so the first
   * and last labels never clip off the chart's edges. */
  var labTxt = '';
  function clampLabX(cx, txt, fs) {
    var hw = String(txt).length * fs * 0.64 / 2 + 2;
    var right = (mline ? w - padR : w) - hw;
    return Math.min(Math.max(cx, hw), Math.max(hw, right));
  }
  // Negative bars carry their value label BELOW the bar; reserve enough
  // bottom room that it can never land on the axis labels (TSLA FCF
  // screenshot, 2026-10-31).
  var padB = min < 0 ? Math.ceil(vfs * 1.25) + (big ? 34 : 24) : (big ? 46 : 34);
  var zeroY = padT + (max / span) * (h - padT - padB);
  /* "You are here" (Justin's ask, 2026-11-07): the current period
   * gets an outline in the theme ink (white on dark, black on
   * light). The current period is the first estimate bar when
   * estimates are shown — that quarter/year is still in progress —
   * and otherwise the latest reported bar. */
  var nowI = -1;
  pts.forEach(function (p, i) { if (nowI < 0 && p.kind === 'est') nowI = i; });
  if (nowI < 0) nowI = pts.length - 1;
  var out = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Metric chart">';
  out += '<line x1="' + padX + '" y1="' + zeroY + '" x2="' + (w - padR) + '" y2="' + zeroY + '" stroke="#3a372d" stroke-width="1"/>';
  pts.forEach(function (p, i) {
    var gx = padX + i * bw + bw * 0.03, gw = bw * 0.94;
    var paired = pair && isNum(pair[i]);
    var x = gx, bwid = paired ? gw * 0.47 : gw;
    var y = zeroY - (p.value / span) * (h - padT - padB);
    var top = Math.min(y, zeroY), bot = Math.max(y, zeroY);
    var col, fill;
    if (combo) {
      /* Combo mode (Fiscal-style, 2026-11-26): the primary series
       * goes matte gold so the pair bars and the line can each own
       * a color; negatives stay red, estimates stay faded. */
      col = p.value >= 0 ? 'var(--gold)' : 'var(--neon-dn)';
      fill = 'fill:' + col + (p.kind === 'est' ? ';opacity:.45' : '');
    } else {
      // Positive = green, negative = red, both with a soft glow
      // (Justin's ask, 2026-10-26); estimates keep their faded look.
      col = p.value >= 0 ? 'var(--neon-up)' : 'var(--neon-dn)';
      fill = p.kind === 'est'
        ? 'fill:' + col + ';opacity:.45;filter:drop-shadow(0 0 4px ' + col + ')'
        : 'fill:' + col + ';filter:drop-shadow(0 0 6px ' + col + ')';
    }
    if (i === nowI) fill += ';stroke:var(--ink);stroke-width:2.5';
    out += '<rect x="' + x.toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + bwid.toFixed(1) + '" height="' + Math.max(1.5, bot - top).toFixed(1) + '" rx="1.5" style="' + fill + '"/>';
    if ((pts.length - 1 - i) % labStride === 0) {
      var ly = p.value >= 0 ? top - 8 : bot + vfs + 3;
      labTxt += '<text x="' + clampLabX(x + bwid / 2, labs[i], vfs).toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="middle" font-size="' + vfs + '" font-weight="800" style="fill:var(--chart-val)">' + esc(labs[i]) + '</text>';
    }
    if (paired) {
      var pv = pair[i];
      var px = gx + gw * 0.53, pw = gw * 0.47;
      var py = zeroY - (pv / span) * (h - padT - padB);
      var ptop = Math.min(py, zeroY), pbot = Math.max(py, zeroY);
      var pfill = 'fill:' + (pv >= 0 ? '#6e9bf5' : '#46649e') + (p.kind === 'est' ? ';opacity:.45' : '');
      out += '<rect x="' + px.toFixed(1) + '" y="' + ptop.toFixed(1) + '" width="' + pw.toFixed(1) + '" height="' + Math.max(1.5, pbot - ptop).toFixed(1) + '" rx="1.5" style="' + pfill + '"/>';
      if ((pts.length - 1 - i) % pairStride === 0 && labs2[i]) {
        var ply = pv >= 0 ? ptop - 8 : pbot + vfs2 + 3;
        labTxt += '<text x="' + clampLabX(px + pw / 2, labs2[i], vfs2).toFixed(1) + '" y="' + ply.toFixed(1) + '" text-anchor="middle" font-size="' + vfs2 + '" font-weight="700" fill="#b9cff9">' + esc(labs2[i]) + '</text>';
      }
    }
    /* Axis labels thin like value labels (Justin's screenshot
     * 2026-12-26: 10Y quarterly P/S axis was an unreadable
     * smear). Count back from the last bar so 'Now' stays. */
    var axisFs = big ? 15 : 12;
    var axisStride = Math.max(1, Math.ceil((6 * axisFs * 0.64) / (bw * 0.98)));
    if (p.axis && (pts.length - 1 - i) % axisStride === 0) {
      var nowAxis = i === nowI;
      out += '<text x="' + (gx + gw / 2).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="' + (big ? 15 : 12) + '" font-weight="' + (nowAxis ? '800' : '700') + '" fill="' + (nowAxis ? 'var(--ink)' : '#8a8271') + '">' + esc(p.axis) + '</text>';
    }
  });
  /* Growth overlay (Justin's ask, 2026-11-24): a gold line on its
   * own scale over the value bars, detail view only. Points sit at
   * bar centers, the line breaks where a growth value is missing,
   * and the last point carries its value as a tag. */
  if (big && gline && gline.vals) {
    var gv = gline.vals.filter(function (v) { return isNum(v); });
    if (gv.length >= 2) {
      var gmax = Math.max.apply(null, gv.concat([0]));
      var gmin = Math.min.apply(null, gv.concat([0]));
      var gspan = (gmax - gmin) || 1;
      var gyOf = function (v) { return padT + (gmax - v) / gspan * (h - padT - padB); };
      out += '<g class="qm-gline">';
      if (gmin < 0) out += '<line x1="' + padX + '" y1="' + gyOf(0).toFixed(1) + '" x2="' + (w - padX) + '" y2="' + gyOf(0).toFixed(1) + '" stroke="#6b6455" stroke-width="1" stroke-dasharray="4 4"/>';
      var runs = [], run = [], lastPt = null;
      pts.forEach(function (p, i) {
        if (isNum(gline.vals[i])) run.push({ x: padX + i * bw + bw / 2, y: gyOf(gline.vals[i]), v: gline.vals[i], i: i });
        else { if (run.length) runs.push(run); run = []; }
      });
      if (run.length) runs.push(run);
      runs.forEach(function (r) {
        if (r.length > 1) out += '<polyline points="' + r.map(function (q) { return q.x.toFixed(1) + ',' + q.y.toFixed(1); }).join(' ') + '" fill="none" stroke="var(--gold)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';
        r.forEach(function (q) { out += '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="3.2" fill="var(--gold)" stroke="var(--bg)" stroke-width="1.2"/><circle class="qm-gdot-hit" data-gdot="' + q.i + '" cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="15" fill="#000" fill-opacity="0"/>'; });
        if (r.length) lastPt = r[r.length - 1];
      });
      var selPt = null;
      if (isNum(gline.sel)) runs.forEach(function (r) { r.forEach(function (q) { if (q.i === gline.sel) selPt = q; }); });
      var tagPt = selPt || lastPt;
      if (tagPt) {
        if (selPt) out += '<circle cx="' + selPt.x.toFixed(1) + '" cy="' + selPt.y.toFixed(1) + '" r="7" fill="none" stroke="var(--gold)" stroke-width="2"/>';
        var gtxt = (tagPt.v >= 0 ? '+' : '') + fmtNum(tagPt.v, 1) + (gline.isPts ? ' pts' : '%');
        var anchor = tagPt.x > w - 110 ? 'end' : (tagPt.x < 110 ? 'start' : 'middle');
        out += '<text class="qm-gline-tag" x="' + tagPt.x.toFixed(1) + '" y="' + Math.max(14, tagPt.y - 10).toFixed(1) + '" text-anchor="' + anchor + '" font-size="15" font-weight="800" fill="var(--gold)">' + esc(gtxt) + '</text>';
      }
      out += '</g>';
    }
  }
  /* Margin line (2026-11-26, Fiscal-style combo): a second series
   * as a line on its own scale, the scale printed as ticks on the
   * right edge, point labels thinned like the bar labels. The
   * line's range is the data's own (padded), not zero-based --
   * margins live in a narrow band and a zero axis would flatten
   * them into a straight line. */
  if (big && mline && mline.vals) {
    var mv = mline.vals.filter(function (v) { return isNum(v); });
    if (mv.length >= 2) {
      var mmax = Math.max.apply(null, mv), mmin = Math.min.apply(null, mv);
      var mpad = ((mmax - mmin) || 1) * 0.12;
      mmax += mpad; mmin -= mpad;
      var mspan = (mmax - mmin) || 1;
      var mTop = padT + 16;
      var myOf = function (v) { return mTop + (mmax - v) / mspan * (h - mTop - padB); };
      out += '<g class="qm-mline">';
      [mmax, (mmax + mmin) / 2, mmin].forEach(function (tv) {
        var ty = myOf(tv);
        out += '<line x1="' + padX + '" y1="' + ty.toFixed(1) + '" x2="' + (w - padR) + '" y2="' + ty.toFixed(1) + '" stroke="#2c2a24" stroke-width="1"/>';
        out += '<text x="' + (w - 3) + '" y="' + (ty + 4).toFixed(1) + '" text-anchor="end" font-size="12" font-weight="700" fill="' + mline.color + '">' + esc(mline.fmt(tv)) + '</text>';
      });
      var mruns = [], mrun = [];
      pts.forEach(function (p, i) {
        if (isNum(mline.vals[i])) mrun.push({ x: padX + i * bw + bw / 2, y: myOf(mline.vals[i]), v: mline.vals[i], i: i });
        else { if (mrun.length) mruns.push(mrun); mrun = []; }
      });
      if (mrun.length) mruns.push(mrun);
      mruns.forEach(function (r) {
        if (r.length > 1) out += '<polyline points="' + r.map(function (q) { return q.x.toFixed(1) + ',' + q.y.toFixed(1); }).join(' ') + '" fill="none" stroke="' + mline.color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';
        r.forEach(function (q) {
          out += '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="3.2" fill="' + mline.color + '" stroke="var(--bg)" stroke-width="1.2"/>';
          if ((pts.length - 1 - q.i) % labStride === 0) {
            var anchor = q.x > w - padR - 60 ? 'end' : 'middle';
            out += '<text x="' + q.x.toFixed(1) + '" y="' + Math.max(12, q.y - 9).toFixed(1) + '" text-anchor="' + anchor + '" font-size="12" font-weight="700" fill="' + mline.color + '">' + esc(mline.fmt(q.v)) + '</text>';
          }
        });
      });
      out += '</g>';
    }
  }
  return out + labTxt + '</svg>';
}

var QM_METRICS = {
  revenue: { name: 'Revenue', kind: 'money', fmt: fmtMoneyShort, get: function (d, i) { return d.revenue && d.revenue[i]; } },
  netIncome: { name: 'Net income', kind: 'money', csize: true, fmt: fmtMoneyShort, get: function (d, i) { return d.netIncome && d.netIncome[i]; } },
  eps: { name: 'EPS (diluted)', kind: 'eps', fmt: function (v) { return '$' + fmtNum(v, 2); }, get: function (d, i) { return d.eps && d.eps[i]; } },
  fcf: { name: 'Free cash flow', kind: 'money', csize: true, fmt: fmtMoneyShort, get: function (d, i) { return d.fcf && d.fcf[i]; } },
  shares: { name: 'Shares outstanding', kind: 'shares', fmt: fmtSharesShort, get: function (d, i) { return d.shares && d.shares[i]; } },
  grossMargin: { name: 'Gross margin', kind: 'pct', fmt: function (v) { return fmtNum(v, 1) + '%'; }, get: function (d, i) { return (isNum(d.grossProfit && d.grossProfit[i]) && isNum(d.revenue && d.revenue[i]) && d.revenue[i] !== 0) ? d.grossProfit[i] / d.revenue[i] * 100 : null; } },
  operMargin: { name: 'Operating margin', kind: 'pct', fmt: function (v) { return fmtNum(v, 1) + '%'; }, get: function (d, i) { return (isNum(d.operIncome && d.operIncome[i]) && isNum(d.revenue && d.revenue[i]) && d.revenue[i] !== 0) ? d.operIncome[i] / d.revenue[i] * 100 : null; } },
  netMargin: { name: 'Net margin', kind: 'pct', fmt: function (v) { return fmtNum(v, 1) + '%'; }, get: function (d, i) { return (isNum(d.netIncome && d.netIncome[i]) && isNum(d.revenue && d.revenue[i]) && d.revenue[i] !== 0) ? d.netIncome[i] / d.revenue[i] * 100 : null; } },
  bsCash: { name: 'Cash & investments', kind: 'money', fmt: fmtMoneyShort, get: function (d, i) { return d.bsCash && d.bsCash[i]; } },
  bsDebt: { name: 'Total debt', kind: 'money', fmt: fmtMoneyShort, get: function (d, i) { return d.bsDebt && d.bsDebt[i]; } },
  bsNet: { name: 'Net cash (debt)', kind: 'money', fmt: fmtMoneyShort, get: function (d, i) { return d.bsNet && d.bsNet[i]; } },
  peHist: { name: 'P/E by year', special: true, fmt: function (v) { return fmtNum(v, 1) + '\u00d7'; }, get: function () { return null; } },
  peHistQ: { name: 'P/E by quarter', special: true, fmt: function (v) { return fmtNum(v, 1) + '\u00d7'; }, get: function () { return null; } },
  psHist: { name: 'P/S by year', special: true, fmt: function (v) { return fmtNum(v, 1) + '\u00d7'; }, get: function () { return null; } },
  psHistQ: { name: 'P/S by quarter', special: true, fmt: function (v) { return fmtNum(v, 1) + '\u00d7'; }, get: function () { return null; } },
  segRev: { name: 'Segment revenue', special: true, fmt: fmtMoneyShort, get: function () { return null; } },
  segOp: { name: 'Segment operating profit', special: true, fmt: fmtMoneyShort, get: function () { return null; } },
  avEps: { name: 'EPS vs estimates', special: true, fmt: function (v) { return '$' + fmtNum(v, 2); }, get: function () { return null; } },
  flow: { name: 'Income flow', special: true, fmt: fmtMoneyShort, get: function () { return null; } }
};

/* What each metric means, in one plain line. This is the ONLY
 * text under a chart now (Justin's call, 2026-11-19): the old
 * footers mixed source credits, paywall notes and "the outlined
 * bar is..." hints, which he called random text. Empty-state
 * notes (why a chart has no data) still say their piece. */
var QM_MEANS = {
  revenue: 'All the money the company took in from selling what it sells.',
  netIncome: 'The profit left after every cost, interest, and tax is paid.',
  eps: 'Profit for each share of stock \u2014 total earnings split across all the shares.',
  fcf: 'Cash left after running the business and buying equipment \u2014 money the company can actually spend, save, or pay out.',
  shares: 'How many shares of stock exist. Shrinking usually means the company is buying its own stock back; growing means it is issuing new shares.',
  grossMargin: 'Of each dollar of sales, what is left after the direct cost of making what was sold.',
  operMargin: 'Of each dollar of sales, what is left as profit from the core business, before interest and taxes.',
  netMargin: 'Of each dollar of sales, what ends up as final profit.',
  bsCash: 'Cash and short-term investments the company has on hand.',
  bsDebt: 'The money the company owes lenders.',
  bsNet: 'Cash minus debt. Above zero means it holds more cash than it owes; below zero means it owes more than it holds.',
  peHist: 'How many dollars investors pay for $1 of yearly earnings.',
  peHistQ: 'How many dollars investors pay for $1 of earnings over the last 12 months.',
  psHist: 'How many dollars investors pay for $1 of yearly sales.',
  psHistQ: 'How many dollars investors pay for $1 of sales over the last 12 months.',
  segRev: 'How the company\u2019s sales split across its lines of business.',
  segOp: 'How much operating profit each line of business makes.',
  avEps: 'What analysts expected the company to earn per share, against what it actually earned.',
  flow: 'How each dollar of revenue flows through costs, interest, and taxes down to profit.'
};

/* ============ Charts pack (2026-11-03, from the Fiscal.ai list) ====
 * Segments (SEC 10-K segment note via the relay's /segments),
 * trailing P/E + P/S by year (StockAnalysis ratios), reported-vs-
 * estimated EPS (MarketBeat), balance-sheet metrics (in fetchQMetrics
 * above), and Values / Growth / % of revenue views for the standard
 * metrics. Special metrics load lazily into qmStore slots and render
 * through their own paths; the freq toggle does not apply to them. */
var SEGMENTS_URL = 'https://api.mispricedstocks.app/segments';
var qmView = 'values';
var qmGLine = false;
var qmGdotSel = null;   // tapped growth-line dot (pts index); its % tag replaces the end tag
var qmGdotCtx = '';     // metric/freq/view/window the selection belongs to
var qmPair = true;
var qmMLine = true;
var qmMode = 'grid';
var qmPrevMode = 'grid';

async function fetchSegmentsApp(T) {
  var cache = lsGet('sr_seg_v1', {});
  var hit = cache[T];
  if (hit && (Date.now() - hit.at) < (hit.data && hit.data.ok ? 7 * 864e5 : 864e5)) return hit.data;
  var data = null;
  try {
    /* Bounded (2026-11-19): this was the one unbounded fetch in the
     * research load — a stalled segments call held the whole slow
     * stage (and its loading state) hostage forever. 25s is generous: the
     * endpoint answers in ~1s warm and the result is cached either
     * way, so a cut-off costs nothing but the wait. */
    var segCtrl = ('AbortController' in window) ? new AbortController() : null;
    var segTimer = segCtrl ? setTimeout(function () { try { segCtrl.abort(); } catch (e) {} }, 25000) : null;
    var r = await fetch(SEGMENTS_URL + '?ticker=' + encodeURIComponent(T), segCtrl ? { signal: segCtrl.signal } : undefined);
    if (segTimer) clearTimeout(segTimer);
    data = await r.json();
  } catch (e) {}
  if (!data || typeof data !== 'object') data = { ok: false };
  cache[T] = { at: Date.now(), data: data };
  lsSet('sr_seg_v1', cache);
  return data;
}

/* Any row of the StockAnalysis ratios table by fiscal year (the PE
 * version, parseSAPeByYear, feeds the Projection Builder; this one
 * also reads PS Ratio for the Charts tool). */
/* Fiscal-year multiples plus the table's 'Current' column --
 * today's trailing multiple. The fiscal columns only cover
 * completed fiscal years, so without Current the chart's newest
 * bar is last fiscal year and this year's multiple is missing
 * (Justin's catch, 2026-12-15: Dec 2026, newest bar 2025). */
function parseSARatioByYear(html, label) {
  var out = [], current = null;
  if (!html) return { series: out, current: current };
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Year' || out.length) return;
    var row = null;
    rows.forEach(function (r) { if (r[0] === label) row = r; });
    if (!row) return;
    for (var i = 1; i < rows[0].length; i++) {
      var v = parseNum(row[i]);
      if (rows[0][i] === 'Current') {
        if (isNum(v) && v > 0 && v < 1000) current = v;
        continue;
      }
      var ym = String(rows[0][i]).match(/(\d{4})/);
      if (ym && isNum(v) && v > 0 && v < 1000) out.push({ fy: parseInt(ym[1], 10), v: v });
    }
  });
  out.sort(function (a, b) { return a.fy - b.fy; });
  return { series: out, current: current };
}

async function fetchRatiosByYear(T) {
  var cache = lsGet('sr_ratios_v3', {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) {
    var cd = cache[T].data;
    if (cd && !cd.extended) {
      var exd = null;
      try { exd = await extendRatios(T, cd); } catch (e) {}
      if (exd) { cache[T].data = exd; lsSet('sr_ratios_v3', cache); }
    }
    return cache[T].data;
  }
  var data = null;
  try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/ratios/', {
      timeout: 25000, validate: function (t) { return t.indexOf('PE Ratio') !== -1; }
    });
    var pe = parseSARatioByYear(html, 'PE Ratio'), ps = parseSARatioByYear(html, 'PS Ratio');
    if (pe.series.length || ps.series.length) data = { pe: pe.series, ps: ps.series, peCurrent: pe.current, psCurrent: ps.current };
  } catch (e) {}
  if (data) {
    var ex2 = null;
    try { ex2 = await extendRatios(T, data); } catch (e) {}
    if (ex2) data = ex2;
  }
  cache[T] = { day: day, data: data };
  lsSet('sr_ratios_v3', cache);
  return data;
}

/* Quarterly P/E and P/S (Justin's ask, 2026-11-22: per quarter on
 * top of per year). Same StockAnalysis ratios table with
 * ?p=quarterly; its columns are fiscal quarters, newest first, and
 * the multiples are trailing-twelve-month based. Points run
 * oldest-first like every other Charts series. */
function parseSARatioByQuarter(html, label) {
  var out = [], current = null;
  if (!html) return { series: out, current: current };
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Quarter' || out.length) return;
    var row = null;
    rows.forEach(function (r) { if (r[0] === label) row = r; });
    if (!row) return;
    for (var i = 1; i < rows[0].length; i++) {
      var v = parseNum(row[i]);
      if (rows[0][i] === 'Current') {
        if (isNum(v) && v > 0 && v < 1000) current = v;
        continue;
      }
      if (isNum(v) && v > 0 && v < 1000) out.push({ q: rows[0][i], v: v });
    }
  });
  out.reverse();
  return { series: out, current: current };
}

async function fetchRatiosByQuarter(T) {
  var cache = lsGet('sr_ratios_q_v2', {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) return cache[T].data;
  var data = null;
  try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/ratios/?p=quarterly', {
      timeout: 25000, validate: function (t) { return t.indexOf('PE Ratio') !== -1; }
    });
    var pe = parseSARatioByQuarter(html, 'PE Ratio'), ps = parseSARatioByQuarter(html, 'PS Ratio');
    if (pe.series.length || ps.series.length) data = { pe: pe.series, ps: ps.series, peCurrent: pe.current, psCurrent: ps.current };
  } catch (e) {}
  cache[T] = { day: day, data: data };
  lsSet('sr_ratios_q_v2', cache);
  return data;
}

/* Daily closes for 10 years (Yahoo), day-cached as two flat arrays.
 * Used to price fiscal-year ends for the long P/E and P/S history. */
async function fetchYahooDaily(T) {
  var cache = lsGet('sr_yhist_v2', {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) return cache[T].data;
  var data = null;
  try {
    /* Explicit 13-year window: a 10y range no longer reaches the
     * oldest fiscal years the SEC backfill covers, and range=max
     * makes Yahoo silently downgrade to monthly bars. */
    var p2 = Math.floor(Date.now() / 1000), p1 = p2 - 13 * 366 * 86400;
    var j = await relayJSON('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(T) + '?period1=' + p1 + '&period2=' + p2 + '&interval=1d');
    var r = j && j.chart && j.chart.result && j.chart.result[0];
    var ts = (r && r.timestamp) || [];
    var cl = r && r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].close;
    if (ts.length && cl && cl.length === ts.length) {
      var cutoff = ts[ts.length - 1] - 13 * 366 * 86400;
      var t2 = [], c2 = [];
      ts.forEach(function (t, i) { if (t >= cutoff && isNum(cl[i])) { t2.push(t); c2.push(Math.round(cl[i] * 100) / 100); } });
      if (t2.length > 100) data = { ts: t2, cl: c2 };
    }
  } catch (e) {}
  if (data) { cache[T] = { day: day, data: data }; lsSet('sr_yhist_v2', cache); }
  return data;
}

function yCloseOnOrBefore(hist, endStr) {
  if (!hist) return null;
  var endTs = Date.parse(endStr + 'T23:59:59Z') / 1000;
  var lo = 0, hi = hist.ts.length - 1, ans = -1;
  while (lo <= hi) {
    var mid = (lo + hi) >> 1;
    if (hist.ts[mid] <= endTs) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans >= 0 ? hist.cl[ans] : null;
}

/* Older P/E and P/S years computed from SEC filings: the close on
 * the fiscal-year end over that year's diluted EPS (P/E), and the
 * same close times diluted shares over revenue (P/S) -- the same
 * recipe StockAnalysis uses for the years it publishes, so the seam
 * is invisible in practice (checked against SA's own years: within
 * ~1%). SA's years always win; this only prepends older ones. */
async function extendRatios(T, data) {
  var ed = await fetchEdgarHistory(T);
  if (!ed || !ed.annual) return null;
  var hist = await fetchYahooDaily(T);
  if (!hist) return null;
  var a = ed.annual;
  function fyOf(label) { var m = String(label).match(/(\d{4})/); return m ? parseInt(m[1], 10) : null; }
  function olderThan(minFy, need) {
    var out = [];
    a.periods.forEach(function (p, i) {
      var fy = fyOf(p);
      if (fy === null || fy >= minFy) return;
      var px = yCloseOnOrBefore(hist, a.ends[i]);
      if (!isNum(px)) return;
      var v = need(i, px);
      if (isNum(v) && v > 0 && v < 1000) out.push({ fy: fy, v: Math.round(v * 10) / 10 });
    });
    return out;
  }
  var minPe = data.pe.length ? data.pe[0].fy : Infinity;
  var minPs = data.ps.length ? data.ps[0].fy : Infinity;
  var peAdd = olderThan(minPe, function (i, px) {
    var e = a.eps[i];
    return (isNum(e) && e > 0) ? px / e : null;
  });
  var psAdd = olderThan(minPs, function (i, px) {
    var s = a.shares[i], r = a.revenue[i];
    return (isNum(s) && isNum(r) && r > 0) ? px * s / r : null;
  });
  if (peAdd.length) data.pe = peAdd.concat(data.pe);
  if (psAdd.length) data.ps = psAdd.concat(data.ps);
  data.extended = true;
  return data;
}

/* Reported vs consensus EPS per quarter (MarketBeat's earnings table,
 * the same parse the scorecard's EPS record uses) — last 8 quarters,
 * oldest first. */
async function fetchMbPairs(T) {
  var cache = lsGet('sr_mbchart_v1', {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) return cache[T].data;
  var data = null;
  try {
    var segs = ['NASDAQ', 'NYSE'];
    var html = await new Promise(function (resolve, reject) {
      var pending = segs.length, done = false;
      segs.forEach(function (sg) {
        relayFetch('https://www.marketbeat.com/stocks/' + sg + '/' + encodeURIComponent(T) + '/earnings/', {
          timeout: 15000,
          validate: function (t) { return t.indexOf('Reported EPS') !== -1 && t.indexOf('Consensus Estimate') !== -1; }
        }).then(function (text) { if (!done) { done = true; resolve(text); } })
          .catch(function () { pending--; if (pending === 0 && !done) reject(new Error('no earnings history')); });
      });
    });
    var rows = parseMBEarnings(html);
    if (rows.length >= 4) data = rows.slice(0, 8).reverse().map(function (r) {
      return { label: r.quarter || r.date, est: r.consensus, act: r.reported };
    });
  } catch (e) {}
  cache[T] = { day: day, data: data };
  lsSet('sr_mbchart_v1', cache);
  return data;
}

/* Lazy slot loader for the special metrics: undefined = not tried,
 * 'loading' = in flight, null = unavailable, object = data. */
function qmEnsure(slot, loader) {
  if (qmStore[slot] !== undefined) return qmStore[slot];
  qmStore[slot] = 'loading';
  loader(qmStore.ticker).then(function (data) {
    if (qmStore[slot] === 'loading') { qmStore[slot] = data; renderQm(); }
  }).catch(function () {
    if (qmStore[slot] === 'loading') { qmStore[slot] = null; renderQm(); }
  });
  return 'loading';
}

var SEG_COLORS = ['#F8C73D', '#4da3ff', '#2fbf71', '#ff8a5c', '#b78bff', '#37c8c3', '#ff5c7a', '#a3b86b', '#e0a458', '#7d8fb3'];
function segColor(s, si) { return (s.balance || s.corporate) ? '#6b6656' : SEG_COLORS[si % SEG_COLORS.length]; }

function qmStackedSVG(data, key, mini) {
  var years = data.years;
  var segs = data.segments.filter(function (sg) { return sg[key]; });
  var w = 640, h = mini ? 190 : 400, padT = mini ? 10 : 46, padB = mini ? 34 : 46, padX = 6;
  var tops = years.map(function (y, yi) {
    var pos = 0, neg = 0;
    segs.forEach(function (sg) { var v = sg[key][yi]; if (isNum(v)) { if (v >= 0) pos += v; else neg += v; } });
    return { pos: pos, neg: neg };
  });
  var max = Math.max.apply(null, tops.map(function (t) { return t.pos; }).concat([0]));
  var min = Math.min.apply(null, tops.map(function (t) { return t.neg; }).concat([0]));
  var span = (max - min) || 1;
  var bw = (w - padX * 2) / years.length;
  var zeroY = padT + (max / span) * (h - padT - padB);
  var out = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Segment chart">';
  out += '<line x1="' + padX + '" y1="' + zeroY + '" x2="' + (w - padX) + '" y2="' + zeroY + '" stroke="#3a372d" stroke-width="1"/>';
  years.forEach(function (y, yi) {
    var x = padX + yi * bw + bw * 0.06, bwid = bw * 0.88, posAcc = 0, negAcc = 0;
    segs.forEach(function (sg, si) {
      var v = sg[key][yi];
      if (!isNum(v) || v === 0) return;
      var yTop, yBot;
      if (v >= 0) {
        var topV = posAcc + v;
        yTop = zeroY - (topV / span) * (h - padT - padB);
        yBot = zeroY - (posAcc / span) * (h - padT - padB);
        posAcc = topV;
      } else {
        var botV = negAcc + v;
        yBot = zeroY - (negAcc / span) * (h - padT - padB);
        yTop = zeroY - (botV / span) * (h - padT - padB);
        negAcc = botV;
      }
      out += '<rect x="' + x.toFixed(1) + '" y="' + yTop.toFixed(1) + '" width="' + bwid.toFixed(1) + '" height="' + Math.max(1.5, yBot - yTop).toFixed(1) + '" rx="1.5" style="fill:' + segColor(sg, si) + '"/>';
    });
    if (yi === years.length - 1 && (tops[yi].pos > 0 || tops[yi].neg < 0)) {
      var oTop = zeroY - (tops[yi].pos / span) * (h - padT - padB);
      var oBot = zeroY - (tops[yi].neg / span) * (h - padT - padB);
      out += '<rect x="' + x.toFixed(1) + '" y="' + oTop.toFixed(1) + '" width="' + bwid.toFixed(1) + '" height="' + Math.max(1.5, oBot - oTop).toFixed(1) + '" rx="1.5" style="fill:none;stroke:var(--ink);stroke-width:2.5"/>';
    }
    var tot = data.total && data.total[key] ? data.total[key][yi] : null;
    if (isNum(tot) && !mini) {
      out += '<text x="' + (x + bwid / 2).toFixed(1) + '" y="' + (zeroY - (tops[yi].pos / span) * (h - padT - padB) - 8).toFixed(1) + '" text-anchor="middle" font-size="15" font-weight="800" style="fill:var(--chart-val)">' + esc(fmtMoneyShort(tot)) + '</text>';
    }
    if (!mini || yi === 0 || yi === years.length - 1) {
      out += '<text x="' + (x + bwid / 2).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="' + (mini ? 12 : 15) + '" font-weight="700" fill="#8a8271">' + y + '</text>';
    }
  });
  return out + '</svg>';
}

function qmSegLegend(data, key) {
  var segs = data.segments.filter(function (sg) { return sg[key]; });
  var yi = data.years.length - 1;
  var tot = data.total && data.total[key] ? data.total[key][yi] : null;
  var rows = segs.map(function (sg, si) {
    var v = sg[key][yi];
    var extra = '';
    if (isNum(v)) {
      if (key === 'op' && isNum(sg.rev && sg.rev[yi]) && sg.rev[yi] > 0) extra = ' \u00b7 ' + fmtNum(v / sg.rev[yi] * 100, 0) + '% margin';
      else if (isNum(tot) && tot > 0) extra = ' \u00b7 ' + fmtNum(v / tot * 100, 0) + '%';
    }
    return '<div class="qm-leg-row"><span class="qm-dot" style="background:' + segColor(sg, si) + '"></span><span class="qm-leg-name">' + esc(sg.name) + '</span><span class="qm-leg-val">' + (isNum(v) ? fmtMoneyShort(v) + extra : '\u2014') + '</span></div>';
  });
  return '<div class="qm-legend">' + rows.join('') + '</div>';
}

function renderQmSegments(key) {
  var box = $('qm-chart'), note = $('qm-note');
  var data = qmEnsure('seg', fetchSegmentsApp);
  if (data === 'loading') {
    box.innerHTML = sklChartHtml();
    note.textContent = '';
    return;
  }
  if (!data || !data.ok) {
    box.innerHTML = '<div class="status err">No segment breakdown in ' + esc(qmStore.ticker) + '\u2019s filings.</div>';
    note.textContent = 'Segment data comes from the 10-K segment note; single-segment companies have nothing to break down.';
    return;
  }
  if (key === 'op' && !data.profit) {
    box.innerHTML = '<div class="status err">' + esc(qmStore.ticker) + ' reports segment revenue only \u2014 no profit split in its filings.</div>';
    note.textContent = 'The Segment revenue view shows the split this company does report.';
    return;
  }
  if (key === 'rev' && !data.revenue) {
    box.innerHTML = '<div class="status err">No segment revenue split in ' + esc(qmStore.ticker) + '\u2019s filings.</div>';
    note.textContent = '';
    return;
  }
  var wd = qmSegWindow(data);
  box.innerHTML = '<div class="chart-wrap">' + qmStackedSVG(wd, key) + '</div>' + qmSegLegend(wd, key);
  note.textContent = QM_MEANS[key === 'op' ? 'segOp' : 'segRev'];
}

function qmPairsSVG(pairs, mini) {
  var w = 640, h = mini ? 190 : 400, padT = mini ? 10 : 48, padB = mini ? 34 : 46, padX = 6;
  var vals = [];
  pairs.forEach(function (p) { vals.push(p.est, p.act); });
  var max = Math.max.apply(null, vals.concat([0]));
  var min = Math.min.apply(null, vals.concat([0]));
  var span = (max - min) || 1;
  var bw = (w - padX * 2) / pairs.length;
  var zeroY = padT + (max / span) * (h - padT - padB);
  var lfs = mini ? 12 : 15;
  var out = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Reported versus estimated EPS">';
  out += '<line x1="' + padX + '" y1="' + zeroY + '" x2="' + (w - padX) + '" y2="' + zeroY + '" stroke="#3a372d" stroke-width="1"/>';
  pairs.forEach(function (p, i) {
    var slotX = padX + i * bw;
    var bwPair = bw * 0.40;
    var ex = slotX + bw * 0.05, ax = ex + bwPair + bw * 0.05;
    function bar(x, v, fill, bold, now) {
      var y = zeroY - (v / span) * (h - padT - padB);
      var top = Math.min(y, zeroY), bot = Math.max(y, zeroY);
      var r = '<rect x="' + x.toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + bwPair.toFixed(1) + '" height="' + Math.max(1.5, bot - top).toFixed(1) + '" rx="1.5" style="fill:' + fill + (now ? ';stroke:var(--ink);stroke-width:2.5' : '') + '"/>';
      if (mini) return r;
      return r + '<text x="' + (x + bwPair / 2).toFixed(1) + '" y="' + (v >= 0 ? top - 6 : bot + lfs + 3).toFixed(1) + '" text-anchor="middle" font-size="' + lfs + '" font-weight="' + (bold ? '800' : '600') + '" fill="' + (bold ? 'var(--chart-val)' : '#8a8271') + '">$' + fmtNum(v, 2) + '</text>';
    }
    out += bar(ex, p.est, '#5a5546', false, false);
    out += bar(ax, p.act, p.act >= p.est ? 'var(--neon-up)' : 'var(--neon-dn)', true, i === pairs.length - 1);
    if (!mini || i === 0 || i === pairs.length - 1) {
      out += '<text x="' + (slotX + bw / 2).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="' + (mini ? 12 : 15) + '" font-weight="700" fill="#8a8271">' + esc(qmShortQ(p.label)) + '</text>';
    }
  });
  return out + '</svg>';
}

function renderQmAv() {
  var box = $('qm-chart'), note = $('qm-note');
  var data = qmEnsure('mb', fetchMbPairs);
  if (data === 'loading') {
    box.innerHTML = sklChartHtml();
    note.textContent = '';
    return;
  }
  if (!data || !data.length) {
    box.innerHTML = '<div class="status err">No earnings history found for ' + esc(qmStore.ticker) + '.</div>';
    note.textContent = 'Reported-vs-estimate history comes from MarketBeat; coverage is US-listed stocks.';
    return;
  }
  var shown = qmTail(data, qmWin * 4);
  var beats = shown.filter(function (p) { return p.act >= p.est; }).length;
  box.innerHTML = '<div class="chart-wrap">' + qmPairsSVG(shown) + '</div>' +
    '<div class="qm-legend">' +
    '<div class="qm-leg-row"><span class="qm-dot" style="background:#5a5546"></span><span class="qm-leg-name">Consensus estimate</span></div>' +
    '<div class="qm-leg-row"><span class="qm-dot" style="background:var(--neon-up)"></span><span class="qm-leg-name">Reported EPS</span></div>' +
    '</div>';
  note.textContent = QM_MEANS.avEps;
}

function renderQmRatios(key) {
  var box = $('qm-chart'), note = $('qm-note');
  var isQ = key === 'peQ' || key === 'psQ';
  var base = isQ ? (key === 'peQ' ? 'pe' : 'ps') : key;
  var mKey = key === 'pe' ? 'peHist' : key === 'ps' ? 'psHist' : key === 'peQ' ? 'peHistQ' : 'psHistQ';
  var data = qmEnsure(isQ ? 'ratiosQ' : 'ratios', isQ ? fetchRatiosByQuarter : fetchRatiosByYear);
  if (data === 'loading') {
    box.innerHTML = sklChartHtml();
    note.textContent = '';
    return;
  }
  var series = data ? data[base] : null;
  if (!series || !series.length) {
    box.innerHTML = '<div class="status err">No ' + (base === 'pe' ? 'P/E' : 'P/S') + ' history for ' + esc(qmStore.ticker) + '.</div>';
    note.textContent = (isQ ? 'Quarter-by-quarter' : 'Year-by-year') + ' multiples come from the StockAnalysis ratios table.';
    return;
  }
  var allPts = isQ
    ? series.map(function (p) { return { label: p.q, value: p.v, kind: 'actual', axis: qmShortQ(p.q) }; })
    : series.map(function (p) { return { label: 'FY ' + p.fy, value: p.v, kind: 'actual', axis: String(p.fy) }; });
  /* This year's multiple: today's trailing value as a final
   * 'Now' bar after the last completed fiscal period. */
  var cur = data[base + 'Current'];
  if (isNum(cur)) allPts.push({ label: 'Current', value: cur, kind: 'actual', axis: 'Now' });
  var pts = qmTail(allPts, isQ ? qmWin * 4 : qmWin);
  /* Average over the shown period (Justin's ask, 2026-11-24): a
   * little number above the chart, over exactly the bars on
   * screen (the window trim already ran). */
  var rVals = pts.map(function (p) { return p.value; }).filter(function (v) { return isNum(v); });
  var avgHtml = rVals.length
    ? '<div class="qm-avg">Average over this period: <b>' + fmtNum(rVals.reduce(function (s2, v) { return s2 + v; }, 0) / rVals.length, 1) + '\u00d7</b></div>'
    : '';
  box.innerHTML = avgHtml + '<div class="chart-wrap">' + qmBarsSVG(pts, QM_METRICS[mKey].fmt, true) + '</div>';
  note.textContent = QM_MEANS[mKey];
}

/* ============ Income flow (Sankey) ============
 * One diagram of the latest fiscal year: revenue cascading to net
 * income through the statement's own lines. Data is the annual
 * Charts dataset (fetchQMetrics 'y', loaded lazily into its own
 * slot so the diagram is annual even in quarterly mode) -- no new
 * data route. Every split is an identity on the reported figures
 * (gross = revenue - cost, operating income = gross - operating
 * expenses, net = operating income + interest & other (net) -
 * taxes), so the bands reconcile exactly; whatever the statement
 * doesn't itemize between the operating lines and the operating
 * total lands in an explicit "Other operating" node, never folded
 * silently into a main line. A negative child (an operating or net
 * loss) is drawn as a red marker node with no band: it is the
 * amount by which the split's outflows overran the line they flow
 * from, which is exactly the overflow the neighbouring bands show.
 * Companies whose statements lack the cascade's lines (banks and
 * insurers report no gross profit or operating income) get the
 * plain unavailable message instead of a half-diagram. */
var FLOW_GOLD = '#F8C73D', FLOW_RED = '#FE0000';
function fetchFlowAnnual(T) { return fetchQMetrics(T, 'y'); }

function qmFlowModel(d) {
  if (!d || !d.periods || !d.periods.length) return null;
  function at(arr, i) { return (arr && i >= 0 && isNum(arr[i])) ? arr[i] : null; }
  var i = d.periods.length - 1, p = i - 1;
  var rev = at(d.revenue, i), gross = at(d.grossProfit, i), oper = at(d.operIncome, i), net = at(d.netIncome, i);
  if (rev === null || gross === null || oper === null || net === null || rev <= 0 || gross <= 0) return null;
  function yy(v, pv) { return (pv === null || pv === 0) ? null : (v - pv) / Math.abs(pv) * 100; }
  var revP = at(d.revenue, p), grossP = at(d.grossProfit, p), operP = at(d.operIncome, p), netP = at(d.netIncome, p);

  /* Split 1: revenue -> cost of revenue + gross profit. Cost is
   * revenue - gross profit (the identity that defines both lines;
   * it equals the reported cost line wherever SA prints one). */
  var cost = rev - gross, costP = (revP !== null && grossP !== null) ? revP - grossP : null;

  /* Split 2: gross profit -> operating lines + operating income. */
  var totalOpex = gross - oper, totalOpexP = (grossP !== null && operP !== null) ? grossP - operP : null;
  if (totalOpex < 0) return null;
  var rd = at(d.rdExp, i), sga = at(d.sgaExp, i), rdP = at(d.rdExp, p), sgaP = at(d.sgaExp, p);
  var opex = [];
  if (rd !== null && sga !== null && rd >= 0 && sga >= 0 && totalOpex - rd - sga >= 0) {
    opex.push({ name: 'R&D', v: rd, yoy: yy(rd, rdP), color: '#7d8fb3' });
    opex.push({ name: 'SG&A', v: sga, yoy: yy(sga, sgaP), color: '#9c8a68' });
    if (totalOpex - rd - sga > 0) opex.push({ name: 'Other operating', v: totalOpex - rd - sga, yoy: yy(totalOpex - rd - sga, (totalOpexP !== null && rdP !== null && sgaP !== null) ? totalOpexP - rdP - sgaP : null), color: '#6b6656' });
  } else if (rd !== null && sga === null && rd >= 0 && totalOpex - rd >= 0) {
    opex.push({ name: 'R&D', v: rd, yoy: yy(rd, rdP), color: '#7d8fb3' });
    if (totalOpex - rd > 0) opex.push({ name: 'Other operating', v: totalOpex - rd, yoy: null, color: '#6b6656' });
  } else if (sga !== null && rd === null && sga >= 0 && totalOpex - sga >= 0) {
    opex.push({ name: 'SG&A', v: sga, yoy: yy(sga, sgaP), color: '#9c8a68' });
    if (totalOpex - sga > 0) opex.push({ name: 'Other operating', v: totalOpex - sga, yoy: null, color: '#6b6656' });
  }
  if (!opex.length) opex.push({ name: 'Operating expenses', v: totalOpex, yoy: yy(totalOpex, totalOpexP), color: '#8a8271' });

  /* Split 3: operating income -> interest & other (net), taxes,
   * net income. Interest & other (net) is pretax minus operating
   * income -- every non-operating line (interest, equity earnings,
   * gains, FX) netted, exactly as reported. A tax benefit (negative
   * tax) folds into it so the split stays an identity. */
  var pretax = at(d.pretaxInc, i), taxR = at(d.taxExp, i);
  var otherNet, tax;
  if (pretax !== null) { otherNet = pretax - oper; tax = (taxR !== null) ? taxR : pretax - net; }
  else if (taxR !== null) { tax = taxR; otherNet = net + tax - oper; }
  else { otherNet = net - oper; tax = 0; }
  if (tax < 0) { otherNet -= tax; tax = 0; }
  var otherNetP = null, taxP = null;
  var pretaxP = at(d.pretaxInc, p), taxRP = at(d.taxExp, p);
  if (operP !== null && netP !== null) {
    if (pretaxP !== null) { otherNetP = pretaxP - operP; taxP = (taxRP !== null) ? taxRP : pretaxP - netP; }
    else if (taxRP !== null) { taxP = taxRP; otherNetP = netP + taxP - operP; }
    else { otherNetP = netP - operP; taxP = 0; }
    if (taxP !== null && taxP < 0) { otherNetP -= taxP; taxP = 0; }
  }

  function nd(name, v, yoy, color, role) { return { name: name, v: v, yoy: yoy, color: color, role: role || 'sink' }; }
  var revN = nd('Revenue', rev, yy(rev, revP), '#a79b7d', 'src');
  var costN = nd('Cost of revenue', cost, yy(cost, costP), '#6b6656');
  var grossN = nd('Gross profit', gross, yy(gross, grossP), FLOW_GOLD);
  var operN = nd('Operating income', oper, yy(oper, operP), oper < 0 ? FLOW_RED : FLOW_GOLD, oper < 0 ? 'marker' : 'sink');
  var cols = [[revN], [costN, grossN], [], []];
  var links = [];
  /* Feed sinks from a stack of source nodes in order, tracking the
   * dollar offset inside each source so bands leave side by side.
   * When the sinks outrun the sources (an operating loss), the
   * last source's offsets simply run past its bottom edge -- the
   * overflow tail IS the loss, and the red marker node in the next
   * column carries its exact value. */
  function feed(sources, sinks) {
    var si = 0, sOff = 0;
    sinks.forEach(function (sk) {
      var rem = sk.v, dOff = 0;
      while (rem > 1e-6 && si < sources.length) {
        var src = sources[si], avail = src.avail - sOff;
        if (avail <= 1e-6) {
          if (src.overflow) { avail = rem; }
          else { si++; sOff = 0; continue; }
        }
        var take = Math.min(avail, rem);
        links.push({ s: src.node, sOff: sOff, d: sk.node, dOff: dOff, v: take, color: sk.node.color });
        sOff += take; dOff += take; rem -= take;
        if (!src.overflow && sOff >= src.avail - 1e-6) { si++; sOff = 0; }
      }
    });
  }
  feed([{ node: revN, avail: rev }], [{ node: costN, v: cost }, { node: grossN, v: gross }]);
  var sinks2 = opex.map(function (o) { var n = nd(o.name, o.v, o.yoy, o.color); cols[2].push(n); return { node: n, v: o.v }; });
  cols[2].push(operN);
  if (oper > 0) sinks2.push({ node: operN, v: oper });
  feed([{ node: grossN, avail: gross, overflow: oper < 0 }], sinks2);
  var stubN = null;
  if (otherNet > 0) { stubN = nd('Interest & other', otherNet, yy(otherNet, otherNetP), '#8a8271', 'stub'); cols[2].push(stubN); }
  var intN = null, taxN = null;
  if (otherNet < 0) { intN = nd('Interest & other', otherNet, yy(otherNet, otherNetP), '#8a8271'); cols[3].push(intN); }
  if (tax > 0) { taxN = nd('Taxes', tax, yy(tax, taxP), '#b08968'); cols[3].push(taxN); }
  var netN = nd('Net income', net, yy(net, netP), net < 0 ? FLOW_RED : FLOW_GOLD, net < 0 ? 'marker' : 'sink');
  cols[3].push(netN);
  var sources3 = [];
  if (oper > 0) sources3.push({ node: operN, avail: oper });
  if (stubN) sources3.push({ node: stubN, avail: otherNet });
  if (oper < 0) sources3.push({ node: operN, avail: Math.abs(oper), overflow: true });
  var sinks3 = [];
  if (intN) sinks3.push({ node: intN, v: Math.abs(otherNet) });
  if (taxN) sinks3.push({ node: taxN, v: tax });
  if (net > 0) sinks3.push({ node: netN, v: net });
  feed(sources3, sinks3);

  var takeaway = null;
  if (oper >= 0 && net >= 0) {
    takeaway = 'Out of every $1 of revenue: ' + Math.round(gross / rev * 100) + '\u00a2 gross profit, ' +
      Math.round(oper / rev * 100) + '\u00a2 operating income, ' + Math.round(net / rev * 100) + '\u00a2 kept as net income.';
  }
  return { period: d.periods[i], rev: rev, net: net, cols: cols, links: links, takeaway: takeaway };
}

/* Hand-rolled Sankey: node bars in four columns, tapering cubic
 * bands between them, widths proportional to dollars. Detail size
 * carries name / value / year-over-year labels beside every node
 * (phones have no hover); the grid mini is bands only. */
function qmFlowSVG(model, mini) {
  var W = 640, barW = mini ? 14 : 20, gap = mini ? 5 : 9, top = mini ? 4 : 12;
  var colX = [4, 166, 328, 490];
  var plotH = mini ? 148 : 440;
  var sums = model.cols.map(function (col) { return col.reduce(function (a, n) { return a + Math.abs(n.v); }, 0); });
  var scale = plotH / Math.max.apply(null, sums.concat([1]));
  var maxH = 0;
  model.cols.forEach(function (col, ci) {
    var y = top;
    col.forEach(function (n) {
      n.x = colX[ci]; n.y = y;
      n.h = Math.abs(n.v) * scale;
      if (n.v !== 0 && n.h < 1.5) n.h = 1.5;
      y += n.h + gap;
    });
    if (col.length && y - gap - top > maxH) maxH = y - gap - top;
  });
  var H = Math.ceil(top + maxH + (mini ? 6 : 16));
  function f(n) { return Math.round(n * 10) / 10; }
  function band(l) {
    var x1 = l.s.x + barW, x2 = l.d.x;
    var y1a = l.s.y + l.sOff * scale, y1b = y1a + l.v * scale;
    var y2a = l.d.y + l.dOff * scale, y2b = y2a + l.v * scale;
    var dx = (x2 - x1) * 0.45;
    return '<path d="M' + f(x1) + ',' + f(y1a) + ' C' + f(x1 + dx) + ',' + f(y1a) + ' ' + f(x2 - dx) + ',' + f(y2a) + ' ' + f(x2) + ',' + f(y2a) +
      ' L' + f(x2) + ',' + f(y2b) + ' C' + f(x2 - dx) + ',' + f(y2b) + ' ' + f(x1 + dx) + ',' + f(y1b) + ' ' + f(x1) + ',' + f(y1b) +
      ' Z" fill="' + l.color + '" fill-opacity="0.42"/>';
  }
  var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Income flow diagram">';
  model.links.forEach(function (l) { out += band(l); });
  model.cols.forEach(function (col) {
    col.forEach(function (n) {
      out += '<rect x="' + n.x + '" y="' + f(n.y) + '" width="' + barW + '" height="' + f(n.h) + '" rx="2" fill="' + n.color + '"/>';
    });
  });
  if (!mini) {
    var halo = 'paint-order:stroke;stroke:var(--field);stroke-width:3.5px;stroke-linejoin:round';
    model.cols.forEach(function (col) {
      col.forEach(function (n) {
        var lx = n.x + barW + 9;
        var val = esc(fmtMoneyShort(n.v));
        if (n.h >= 34) {
          out += '<text x="' + lx + '" y="' + f(n.y + 15) + '" font-size="15" font-weight="700" style="fill:var(--ink);' + halo + '">' + esc(n.name) + '</text>';
          out += '<text x="' + lx + '" y="' + f(n.y + 33) + '" font-size="15" font-weight="800" style="fill:var(--chart-val);' + halo + '">' + val + '</text>';
          if (isNum(n.yoy)) out += '<text x="' + lx + '" y="' + f(n.y + 49) + '" font-size="12" font-weight="700" style="fill:' + (n.yoy >= 0 ? 'var(--neon-up)' : 'var(--neon-dn)') + ';' + halo + '">' + (n.yoy >= 0 ? '+' : '\u2212') + fmtNum(Math.abs(n.yoy), 1) + '%</text>';
        } else if (n.h >= 15) {
          out += '<text x="' + lx + '" y="' + f(n.y + 13) + '" font-size="15" font-weight="700" style="fill:var(--ink);' + halo + '">' + esc(n.name) + '</text>';
          out += '<text x="' + lx + '" y="' + f(n.y + 29) + '" font-size="15" font-weight="800" style="fill:var(--chart-val);' + halo + '">' + val + '</text>';
        } else {
          out += '<text x="' + lx + '" y="' + f(n.y + 12) + '" font-size="15" font-weight="700" style="fill:var(--ink);' + halo + '">' + esc(n.name) + ' \u00b7 ' + val + '</text>';
        }
      });
    });
  }
  return out + '</svg>';
}

function renderQmFlow() {
  var box = $('qm-chart'), note = $('qm-note');
  var data = qmEnsure('flow', fetchFlowAnnual);
  if (data === 'loading') {
    box.innerHTML = sklChartHtml();
    note.textContent = '';
    return;
  }
  var model = data ? qmFlowModel(data) : null;
  if (!model) {
    box.innerHTML = '<div class="status err">Income flow isn\u2019t available for this company \u2014 its financial statements don\u2019t break out the lines this diagram needs.</div>';
    note.textContent = 'Banks, insurers and some other companies report different statement lines \u2014 no cost of revenue, gross profit or operating income \u2014 so there is no revenue-to-net-income cascade to draw. The other charts still work for them.';
    return;
  }
  box.innerHTML = '<div class="chart-wrap">' + qmFlowSVG(model, false) + '</div>' +
    (model.takeaway ? '<div class="qm-flow-take">' + esc(model.takeaway) + '</div>' : '');
  note.textContent = QM_MEANS.flow;
}

/* Mini bar chart for grid cards: shape only (the card header
 * carries the latest value), first + last period labels. */
function qmMiniBarsSVG(pts) {
  var w = 640, h = 190, padT = 12, padB = 24, padX = 4;
  var max = Math.max.apply(null, pts.map(function (p) { return p.value; }).concat([0]));
  var min = Math.min.apply(null, pts.map(function (p) { return p.value; }).concat([0]));
  var span = (max - min) || 1;
  var bw = (w - padX * 2) / pts.length;
  var zeroY = padT + (max / span) * (h - padT - padB);
  var out = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Mini chart">';
  out += '<line x1="' + padX + '" y1="' + zeroY + '" x2="' + (w - padX) + '" y2="' + zeroY + '" stroke="#3a372d" stroke-width="1"/>';
  pts.forEach(function (p, i) {
    var x = padX + i * bw + bw * 0.04, bwid = bw * 0.92;
    var y = zeroY - (p.value / span) * (h - padT - padB);
    var top = Math.min(y, zeroY), bot = Math.max(y, zeroY);
    var col = p.value >= 0 ? 'var(--neon-up)' : 'var(--neon-dn)';
    var msty = 'fill:' + col + ';opacity:.92';
    if (i === pts.length - 1) msty += ';stroke:var(--ink);stroke-width:2.5';
    out += '<rect x="' + x.toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + bwid.toFixed(1) + '" height="' + Math.max(1.5, bot - top).toFixed(1) + '" rx="1.5" style="' + msty + '"/>';
  });
  if (pts.length) {
    out += '<text x="' + padX + '" y="' + (h - 5) + '" font-size="12" font-weight="700" fill="#8a8271">' + esc(pts[0].label) + '</text>';
    out += '<text x="' + (w - padX) + '" y="' + (h - 5) + '" text-anchor="end" font-size="12" font-weight="700" fill="#8a8271">' + esc(pts[pts.length - 1].label) + '</text>';
  }
  return out + '</svg>';
}

function qmCardHtml(id, name, val, svg, wide) {
  return '<button type="button" class="qm-card' + (wide ? ' wide' : '') + '" data-qmopen="' + id + '">' +
    '<div class="qm-card-h"><span class="qm-card-name">' + esc(name) + '</span><span class="qm-card-val">' + esc(val) + '</span></div>' + svg + '</button>';
}
function qmLoadCardHtml(name) {
  return '<div class="qm-card"><div class="qm-card-h"><span class="qm-card-name">' + esc(name) + '</span></div><div class="skl skl-qmchart" aria-hidden="true"></div></div>';
}

/* The Charts grid: every metric as a small-multiples card on one
 * scrolling page; tap a card for the full chart. Standard metrics
 * read the loaded statements; the special ones (segments, ratios,
 * EPS-vs-estimates) fill in as their lazy loads land, and hide when
 * a company doesn't have them. */
/* Grid/detail tap wiring, registered exactly once. Called from
 * initApp and lazily from renderQmGrid -- whichever runs first -- so
 * the taps are live even if some other startup wiring ever fails. */
var qmWiringDone = false;
function ensureQmWiring() {
  if (qmWiringDone) return;
  qmWiringDone = true;
  document.querySelectorAll('[data-qmview]').forEach(function (b) {
    b.addEventListener('click', function () {
      qmView = b.getAttribute('data-qmview');
      renderQm();
    });
  });
  var glEl = $('qm-gline');
  if (glEl) glEl.addEventListener('click', function () {
    qmGLine = !qmGLine;
    if (qmGLine && qmMLine) { qmMLine = false; try { lsSet('sr_qmmargin', '0'); } catch (e) {} }
    try { lsSet('sr_qmgline', qmGLine ? '1' : '0'); } catch (e) {}
    renderQm();
  });
  var pairEl = $('qm-pair');
  if (pairEl) pairEl.addEventListener('click', function () {
    qmPair = !qmPair;
    try { lsSet('sr_qmpair', qmPair ? '1' : '0'); } catch (e) {}
    renderQm();
  });
  var mlEl = $('qm-mline');
  if (mlEl) mlEl.addEventListener('click', function () {
    qmMLine = !qmMLine;
    if (qmMLine && qmGLine) { qmGLine = false; try { lsSet('sr_qmgline', '0'); } catch (e) {} }
    try { lsSet('sr_qmmargin', qmMLine ? '1' : '0'); } catch (e) {}
    renderQm();
  });
  var qmGridEl = $('qm-grid');
  if (qmGridEl) qmGridEl.addEventListener('click', function (e) {
    var card = e.target && e.target.closest ? e.target.closest('[data-qmopen]') : null;
    if (!card) return;
    qmMetric = card.getAttribute('data-qmopen');
    qmMode = 'detail';
    renderQm();
  });
  var qmBackEl = $('qm-back');
  if (qmBackEl) qmBackEl.addEventListener('click', function () { qmMode = 'grid'; renderQm(); });
  var qmCloseEl = $('qm-close');
  if (qmCloseEl) qmCloseEl.addEventListener('click', function () { qmMode = 'grid'; renderQm(); });
  var qmOvEl = $('qm-overlay');
  if (qmOvEl) qmOvEl.addEventListener('click', function (e) {
    if (e.target === qmOvEl) { qmMode = 'grid'; renderQm(); }
  });
  var hBackEl = $('holders-back');
  if (hBackEl) hBackEl.addEventListener('click', closeHolders);
  var hCloseEl = $('holders-close');
  if (hCloseEl) hCloseEl.addEventListener('click', closeHolders);
  var hOvEl = $('holders-overlay');
  if (hOvEl) hOvEl.addEventListener('click', function (e) {
    if (e.target === hOvEl) closeHolders();
  });
  var txBackEl = $('tx-back');
  if (txBackEl) txBackEl.addEventListener('click', closeTx);
  var txCloseEl = $('tx-close');
  if (txCloseEl) txCloseEl.addEventListener('click', closeTx);
  var txOvEl = $('tx-overlay');
  if (txOvEl) txOvEl.addEventListener('click', function (e) {
    if (e.target === txOvEl) closeTx();
  });
  /* Back-to-top triangle for the transcript reader (Justin's ask,
   * 2026-12-01, modeled on the chat's jump-to-bottom button, in
   * gold): appears once the reader has scrolled well into the call,
   * one tap smooth-scrolls back to the top. */
  var txTopEl = $('tx-top');
  var txSheetEl = $('tx-sheet');
  if (txTopEl && txSheetEl) {
    txSheetEl.addEventListener('scroll', function () {
      txTopEl.hidden = txSheetEl.scrollTop < 600;
    }, { passive: true });
    txTopEl.addEventListener('click', function () {
      txSheetEl.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
  var stBackEl = $('stmt-back');
  if (stBackEl) stBackEl.addEventListener('click', closeStatements);
  var stCloseEl = $('stmt-close');
  if (stCloseEl) stCloseEl.addEventListener('click', closeStatements);
  var stOvEl = $('stmt-overlay');
  if (stOvEl) stOvEl.addEventListener('click', function (e) {
    if (e.target === stOvEl) closeStatements();
  });
  var proCloseEl = $('pro-close');
  if (proCloseEl) proCloseEl.addEventListener('click', closeProSheet);
  var proOvEl = $('pro-overlay');
  if (proOvEl) proOvEl.addEventListener('click', function (e) {
    if (e.target === proOvEl) closeProSheet();
  });
}

function renderQmGrid() {
  var grid = $('qm-grid');
  if (!grid) return;
  ensureQmWiring();
  var d = qmData();
  var groups = [];
  function stdCards(ids) {
    var out = [];
    if (!d) return out;
    ids.forEach(function (id) {
      var M = QM_METRICS[id], pts = [];
      d.periods.forEach(function (p, i) {
        var v = M.get(d, i);
        if (isNum(v)) pts.push({ label: qmShortQ(p), value: v });
      });
      if (pts.length) out.push(qmCardHtml(id, M.name, M.fmt(pts[pts.length - 1].value), qmMiniBarsSVG(qmTail(pts, qmWinCount())), false));
    });
    return out;
  }
  groups.push(['Money', stdCards(['revenue', 'netIncome', 'eps', 'fcf'])]);
  var flowCards = [];
  var flowD = qmEnsure('flow', fetchFlowAnnual);
  if (flowD === 'loading') { flowCards.push(qmLoadCardHtml('Income flow')); }
  else if (flowD) {
    var fm = qmFlowModel(flowD);
    if (fm) flowCards.push(qmCardHtml('flow', 'Income flow', fmtMoneyShort(fm.net), qmFlowSVG(fm, true), true));
  }
  groups.push(['Income statement', flowCards]);
  groups.push(['Margins', stdCards(['grossMargin', 'operMargin', 'netMargin'])]);
  groups.push(['Shares', stdCards(['shares'])]);
  groups.push(['Balance sheet', stdCards(['bsCash', 'bsDebt', 'bsNet'])]);
  var valCards = [];
  var ratios = qmEnsure('ratios', fetchRatiosByYear);
  if (ratios === 'loading') { valCards.push(qmLoadCardHtml('P/E by year')); }
  else if (ratios) {
    [['peHist', 'pe', 'P/E by year'], ['psHist', 'ps', 'P/S by year']].forEach(function (cfg) {
      var series = ratios[cfg[1]] || [];
      if (!series.length) return;
      var pts = series.map(function (p) { return { label: String(p.fy), value: p.v }; });
      var cur = ratios[cfg[1] + 'Current'];
      if (isNum(cur)) pts.push({ label: 'Now', value: cur });
      valCards.push(qmCardHtml(cfg[0], cfg[2], QM_METRICS[cfg[0]].fmt(isNum(cur) ? cur : series[series.length - 1].v), qmMiniBarsSVG(qmTail(pts, qmWin)), false));
    });
  }
  var ratiosQ = qmEnsure('ratiosQ', fetchRatiosByQuarter);
  if (ratiosQ === 'loading') { valCards.push(qmLoadCardHtml('P/E by quarter')); }
  else if (ratiosQ) {
    [['peHistQ', 'pe', 'P/E by quarter'], ['psHistQ', 'ps', 'P/S by quarter']].forEach(function (cfg) {
      var series = ratiosQ[cfg[1]] || [];
      if (!series.length) return;
      var pts = series.map(function (p) { return { label: p.q, value: p.v }; });
      var cur = ratiosQ[cfg[1] + 'Current'];
      if (isNum(cur)) pts.push({ label: 'Now', value: cur });
      valCards.push(qmCardHtml(cfg[0], cfg[2], QM_METRICS[cfg[0]].fmt(isNum(cur) ? cur : series[series.length - 1].v), qmMiniBarsSVG(qmTail(pts, qmWin * 4)), false));
    });
  }
  groups.push(['Valuation', valCards]);
  var segCards = [];
  var seg = qmEnsure('seg', fetchSegmentsApp);
  if (seg === 'loading') { segCards.push(qmLoadCardHtml('Segments')); }
  else if (seg && seg.ok) {
    var yi = seg.years.length - 1;
    if (seg.revenue && seg.total && seg.total.rev) segCards.push(qmCardHtml('segRev', 'Segment revenue', fmtMoneyShort(seg.total.rev[yi]), qmStackedSVG(qmSegWindow(seg), 'rev', true), true));
    if (seg.profit && seg.total && seg.total.op) segCards.push(qmCardHtml('segOp', 'Segment operating profit', fmtMoneyShort(seg.total.op[yi]), qmStackedSVG(qmSegWindow(seg), 'op', true), true));
  }
  groups.push(['Segments', segCards]);
  var estCards = [];
  var mb = qmEnsure('mb', fetchMbPairs);
  if (mb === 'loading') { estCards.push(qmLoadCardHtml('EPS vs estimates')); }
  else if (mb && mb.length) {
    estCards.push(qmCardHtml('avEps', 'EPS vs estimates', '$' + fmtNum(mb[mb.length - 1].act, 2), qmPairsSVG(qmTail(mb, qmWin * 4), true), true));
  }
  groups.push(['Estimates', estCards]);
  var html = '';
  groups.forEach(function (g) {
    if (!g[1].length) return;
    html += '<div class="qm-grid-group">' + g[0] + '</div>' + g[1].join('');
  });
  grid.innerHTML = html || '<div class="status err">No chart data for ' + esc(qmStore.ticker || '') + '.</div>';
}

/* Scroll locks for sheets that open over a tab (chart popup,
 * watchlist overview). The app's only scroller is <main> -- body
 * never scrolls -- so locking body (the chart popup's original
 * approach) changed nothing and the tab kept scrolling behind the
 * open sheet (Justin's report, 2026-11-13). Locks are keyed so the
 * two sheets can never unlock each other. */
var mainLocks = {};
function setMainLock(key, on) {
  mainLocks[key] = !!on;
  var any = Object.keys(mainLocks).some(function (k) { return mainLocks[k]; });
  var mn = document.querySelector('main');
  if (mn) mn.classList.toggle('scroll-lock', any);
}

function renderQm() {
  /* Long-history backfill: kicks off the EDGAR load on first render
   * and merges it under the SA data once it lands (qmEnsure calls
   * renderQm again when the load resolves). */
  if (qmStore.ticker) {
    /* A failed backfill used to sit in the slot as null for the
     * whole session, silently capping every chart at SA's depth.
     * Let a later render retry it once a minute has passed. */
    if (qmStore.edgar === null && qmEdgarFailedAt && Date.now() - qmEdgarFailedAt > 60000) qmStore.edgar = undefined;
    var edg = qmEnsure('edgar', fetchEdgarHistory);
    if (edg === null && !qmEdgarFailedAt) qmEdgarFailedAt = Date.now();
    if (edg && edg !== 'loading') { qmEdgarFailedAt = 0; qmMergeEdgar(); }
  }
  var ov = $('qm-overlay'), det = $('qm-detail');
  document.querySelectorAll('[data-qmfreq]').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-qmfreq') === qmFreq);
    if (qmMode === 'grid') b.disabled = false;
  });
  document.querySelectorAll('[data-qmwin]').forEach(function (b) {
    b.classList.toggle('active', parseInt(b.getAttribute('data-qmwin'), 10) === qmWin);
  });
  if (qmMode === 'grid') {
    if (ov) ov.hidden = true;
    setMainLock('qm', false);
    qmPrevMode = 'grid';
    renderQmGrid();
    return;
  }
  /* Detail opens as a popup sheet over the grid (the grid stays
   * rendered underneath), so the chart appears where the user is
   * instead of swapping the page under their scroll position. */
  if (ov) ov.hidden = false;
  setMainLock('qm', true);
  if (det && qmPrevMode !== 'detail') det.scrollTop = 0;
  qmPrevMode = 'detail';
  renderQmDetail();
  /* Pinch zoom is Income-flow-only (Justin's correction, 2026-11-15:
   * the flow's right-side labels are the ones that need it; the bar
   * and line charts read fine at fit-width). */
  if (qmMetric === 'flow') qmEnableZoom();
}

/* Pinch to zoom on the Income flow chart ONLY (Justin's ask,
 * 2026-11-15, from his Income flow screenshot: the small labels
 * crowded on the right are unreadable at fit-width -- and his
 * same-night correction: no other chart gets it). Same gestures as
 * the scorecard price chart: pinch zooms (up to 4x), drag pans once
 * zoomed, double-tap zooms in or resets. A re-render (new
 * metric/window) resets the zoom. */
function qmEnableZoom() {
  var box = $('qm-chart');
  if (!box) return;
  var wrap = box.querySelector('.chart-wrap');
  if (!wrap || wrap.dataset.zoomBound) return;
  wrap.dataset.zoomBound = '1';
  wrap.classList.add('qm-zoomer');
  var inner = document.createElement('div');
  inner.className = 'qm-zoomer-in';
  while (wrap.firstChild) inner.appendChild(wrap.firstChild);
  wrap.appendChild(inner);
  var s = 1, tx = 0, ty = 0, pts = new Map(), pinch = null, pan = null;
  var lastTap = 0, lastTapX = 0, lastTapY = 0;
  function apply(anim) {
    inner.classList.toggle('qm-zoom-anim', !!anim);
    inner.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + s + ')';
    wrap.dataset.scale = String(Math.round(s * 100) / 100);
  }
  function clampT() {
    var w = wrap.clientWidth, h = wrap.clientHeight;
    tx = Math.min(0, Math.max(w * (1 - s), tx));
    ty = Math.min(0, Math.max(h * (1 - s), ty));
  }
  function reset(anim) { s = 1; tx = 0; ty = 0; apply(anim); }
  wrap.addEventListener('pointerdown', function (e) {
    try { wrap.setPointerCapture(e.pointerId); } catch (err) { }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      var a = Array.from(pts.values());
      var r0 = wrap.getBoundingClientRect();
      var cx0 = (a[0].x + a[1].x) / 2 - r0.left, cy0 = (a[0].y + a[1].y) / 2 - r0.top;
      pinch = { d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), s: s, px: (cx0 - tx) / s, py: (cy0 - ty) / s };
      pan = null;
    } else if (pts.size === 1) {
      pan = { x: e.clientX, y: e.clientY, tx: tx, ty: ty };
      var now = Date.now();
      if (now - lastTap < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
        if (s > 1.05) reset(true);
        else {
          var r = wrap.getBoundingClientRect();
          var cx = e.clientX - r.left, cy = e.clientY - r.top;
          var ns = 2.5;
          tx = cx - (cx - tx) * (ns / s); ty = cy - (cy - ty) * (ns / s); s = ns;
          clampT(); apply(true);
        }
        lastTap = 0;
      } else { lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY; }
    }
  });
  wrap.addEventListener('pointermove', function (e) {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      var a = Array.from(pts.values());
      var d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
      if (!pinch.d) return;
      var r = wrap.getBoundingClientRect();
      var cx = (a[0].x + a[1].x) / 2 - r.left, cy = (a[0].y + a[1].y) / 2 - r.top;
      s = Math.min(4, Math.max(1, pinch.s * d / pinch.d));
      tx = cx - pinch.px * s; ty = cy - pinch.py * s;
      clampT(); apply(false);
    } else if (pan && s > 1) {
      tx = pan.tx + (e.clientX - pan.x); ty = pan.ty + (e.clientY - pan.y);
      clampT(); apply(false);
    }
  });
  function endPt(e) {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 0) { pan = null; if (s < 1.02) reset(false); }
    else if (pts.size === 1) { var a = Array.from(pts.values())[0]; pan = { x: a.x, y: a.y, tx: tx, ty: ty }; }
  }
  wrap.addEventListener('pointerup', endPt);
  wrap.addEventListener('pointercancel', endPt);
  wrap.addEventListener('wheel', function (e) {
    e.preventDefault();
    var r = wrap.getBoundingClientRect();
    var cx = e.clientX - r.left, cy = e.clientY - r.top;
    var px = (cx - tx) / s, py = (cy - ty) / s;
    s = Math.min(4, Math.max(1, s * (e.deltaY < 0 ? 1.12 : 0.89)));
    tx = cx - px * s; ty = cy - py * s;
    clampT(); apply(false);
  }, { passive: false });
}

function renderQmDetail() {
  document.querySelectorAll('[data-qm]').forEach(function (b) {
    b.classList.toggle('on', b.getAttribute('data-qm') === qmMetric);
  });
  var qmName = $('qm-metric-name'), qmActive = document.querySelector('[data-qm="' + qmMetric + '"]');
  if (qmName && qmActive) qmName.textContent = qmActive.textContent;
  var M = QM_METRICS[qmMetric];
  var special = !!M.special;
  document.querySelectorAll('[data-qmfreq]').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-qmfreq') === qmFreq);
    b.disabled = special;
  });
  if (qmView === 'csize' && !M.csize) qmView = 'values';
  var view = qmView;
  document.querySelectorAll('[data-qmview]').forEach(function (b) {
    var v = b.getAttribute('data-qmview');
    b.classList.toggle('active', v === view && !special);
    b.disabled = special || (v === 'csize' && !M.csize);
  });
  var glBtn = $('qm-gline');
  if (glBtn) {
    glBtn.classList.toggle('active', qmGLine && !special && view === 'values');
    glBtn.setAttribute('aria-pressed', qmGLine ? 'true' : 'false');
    glBtn.disabled = special || view !== 'values';
  }
  var pairBtn = $('qm-pair');
  if (pairBtn) {
    var showPair = !special && view === 'values' && qmMetric === 'revenue';
    pairBtn.style.display = showPair ? '' : 'none';
    pairBtn.classList.toggle('active', qmPair && showPair);
    pairBtn.setAttribute('aria-pressed', qmPair ? 'true' : 'false');
  }
  var mlBtn = $('qm-mline');
  if (mlBtn) {
    var showMl = !special && view === 'values' && (qmMetric === 'revenue' || qmMetric === 'netIncome');
    mlBtn.style.display = showMl ? '' : 'none';
    mlBtn.classList.toggle('active', qmMLine && showMl);
    mlBtn.setAttribute('aria-pressed', qmMLine ? 'true' : 'false');
  }
  if (qmMetric === 'flow') return renderQmFlow();
  if (qmMetric === 'segRev') return renderQmSegments('rev');
  if (qmMetric === 'segOp') return renderQmSegments('op');
  if (qmMetric === 'avEps') return renderQmAv();
  if (qmMetric === 'peHist') return renderQmRatios('pe');
  if (qmMetric === 'psHist') return renderQmRatios('ps');
  if (qmMetric === 'peHistQ') return renderQmRatios('peQ');
  if (qmMetric === 'psHistQ') return renderQmRatios('psQ');
  var d = qmData();
  if (!d) return;
  /* View transforms (Values / Growth / % of revenue) run on the raw
   * per-period series; estimates are values-view only. Growth is
   * year-over-year (4 quarters back in quarterly view) and reads as
   * percentage points for the margin metrics. */
  var raw = d.periods.map(function (p, i) { return M.get(d, i); });
  var fmt = M.fmt;
  if (view === 'growth') {
    var lb = qmFreq === 'y' ? 1 : 4;
    fmt = M.kind === 'pct'
      ? function (v) { return (v >= 0 ? '+' : '') + fmtNum(v, 1) + ' pts'; }
      : function (v) { return (v >= 0 ? '+' : '') + fmtNum(v, 1) + '%'; };
    raw = raw.map(function (v, i) {
      var prev = (i - lb >= 0) ? raw[i - lb] : null;
      if (!isNum(v) || !isNum(prev) || prev === 0) return null;
      return M.kind === 'pct' ? v - prev : (v - prev) / Math.abs(prev) * 100;
    });
  } else if (view === 'csize') {
    fmt = function (v) { return fmtNum(v, 1) + '%'; };
    raw = raw.map(function (v, i) {
      var rev = d.revenue && d.revenue[i];
      return (isNum(v) && isNum(rev) && rev !== 0) ? v / rev * 100 : null;
    });
  }
  var pts = [];
  d.periods.forEach(function (p, i) {
    if (isNum(raw[i])) pts.push({ label: qmShortQ(p), value: raw[i], kind: 'actual', gi: i });
  });
  // History window: trim the reported points to the chosen span.
  // The view transforms above already ran on the full series, so a
  // Growth bar at the window's edge still has its year-ago value;
  // axis labels are computed on the shown points below, and the
  // estimates append after them as usual.
  pts = qmTail(pts, qmWinCount());
  // Sparse axis (Justin's ask): in quarterly view, mark only the first
  // bar of each year with the year; yearly view labels every bar.
  var lastYr = null;
  pts.forEach(function (p) {
    var ym = p.label.match(/(\d{4}|’\d{2})/);
    var yr = ym ? ym[1] : p.label;
    if (qmFreq === 'y') { p.axis = p.label; lastYr = yr; }
    else if (yr !== lastYr) { p.axis = '’' + String(yr).slice(-2); lastYr = yr; }
  });
  var estList = [];
  if (view === 'values') {
    if (qmMetric === 'eps' && d.estEps && d.estEps.length) estList = d.estEps.map(function (e) { return { label: e.label, value: e.eps }; });
    else if (d.est && d.est[qmMetric] && d.est[qmMetric].length) estList = d.est[qmMetric];
  }
  if (estList.length) {
    var lastP = d.periods[d.periods.length - 1];
    var seq = qmFreq === 'y' ? qmNextYLabels(lastP, estList.length) : qmNextQLabels(lastP, estList.length);
    estList.forEach(function (e, i) {
      var pt = { label: e.plabel ? qmShortQ(e.plabel) : ((seq && seq[i]) || e.label), value: e.value, kind: 'est' };
      var ym = pt.label.match(/(\d{4}|’\d{2})/);
      var yr = ym ? ym[1] : pt.label;
      if (qmFreq === 'y') pt.axis = pt.label;
      else if (yr !== lastYr) { pt.axis = '’' + String(yr).slice(-2); lastYr = yr; }
      pts.push(pt);
    });
  }
  /* Growth overlay data (Justin's ask, 2026-11-24): the same
   * year-over-year transform as the Growth view, computed on the
   * full series and aligned to the shown bars by period index, so
   * the window's first bar still gets its line point. Reported
   * bars only -- estimates carry no growth point. */
  var gdotCtx = [d.ticker, qmMetric, qmFreq, view, qmWin].join('|');
  if (gdotCtx !== qmGdotCtx) { qmGdotCtx = gdotCtx; qmGdotSel = null; }
  var gline = null;
  if (view === 'values' && qmGLine) {
    var glb = qmFreq === 'y' ? 1 : 4;
    gline = { isPts: M.kind === 'pct', sel: qmGdotSel, vals: pts.map(function (p) {
      if (p.kind !== 'actual' || !isNum(p.gi)) return null;
      var v = raw[p.gi], pv = (p.gi - glb >= 0) ? raw[p.gi - glb] : null;
      if (!isNum(v) || !isNum(pv) || pv === 0) return null;
      return M.kind === 'pct' ? v - pv : (v - pv) / Math.abs(pv) * 100;
    }) };
  }
  /* Fiscal-style combo (Justin's ask, 2026-11-26): on the money
   * charts, pair the bars with the metric's natural companion and
   * run its margin as a line on a second axis -- Revenue gets Net
   * income bars + the Net margin line; Net income gets the line.
   * Values view only; the Growth line, when on, takes the line
   * slot instead. */
  var combo = null;
  if (view === 'values' && !special) {
    var pairVals = null, mLineObj = null;
    if (qmMetric === 'revenue' && qmPair) {
      pairVals = pts.map(function (p) { return (p.kind === 'actual' && isNum(p.gi)) ? QM_METRICS.netIncome.get(d, p.gi) : null; });
      if (!pairVals.some(function (v) { return isNum(v); })) pairVals = null;
    }
    if ((qmMetric === 'revenue' || qmMetric === 'netIncome') && qmMLine && !qmGLine) {
      var mvals = pts.map(function (p) { return (p.kind === 'actual' && isNum(p.gi)) ? QM_METRICS.netMargin.get(d, p.gi) : null; });
      if (mvals.filter(function (v) { return isNum(v); }).length >= 2) {
        mLineObj = { color: '#4cc38a', fmt: function (v) { return fmtNum(v, 1) + '%'; }, vals: mvals };
      }
    }
    if (pairVals || mLineObj) combo = { pair: pairVals, pairFmt: QM_METRICS.netIncome.fmt, line: mLineObj };
  }
  var box = $('qm-chart');
  if (!pts.length) {
    box.innerHTML = '<div class="status err">No ' + esc(M.name) + ' data in the statements for ' + esc(d.ticker) + '.</div>';
  } else {
    var legend = '';
    if (combo) {
      legend = '<div class="qm-combo-legend"><span><i class="qm-sw" style="background:var(--gold)"></i>' + esc(M.name) + '</span>' +
        (combo.pair ? '<span><i class="qm-sw" style="background:#6e9bf5"></i>Net income</span>' : '') +
        (combo.line ? '<span><i class="qm-sw qm-sw-line" style="background:#4cc38a"></i>Net margin</span>' : '') + '</div>';
    }
    box.innerHTML = legend + '<div class="chart-wrap">' + qmBarsSVG(pts, fmt, true, gline, combo) + '</div>';
  }
  var per = qmFreq === 'y' ? 'years' : 'quarters';
  var note = $('qm-note');
  note.textContent = QM_MEANS[qmMetric] || '';
  /* Growth-dot taps (Justin's ask, 2026-12-02): tapping a dot on the
   * growth line shows that point's percentage; tapping it again, or
   * tapping anywhere else on the chart, puts the tag back on the
   * last point. Delegated once on the persistent container. */
  var qc = $('qm-chart');
  if (qc && !qc.dataset.gdotBound) {
    qc.dataset.gdotBound = '1';
    qc.addEventListener('click', function (e) {
      var hit = (e.target && e.target.closest) ? e.target.closest('[data-gdot]') : null;
      if (hit) {
        var gi = parseInt(hit.getAttribute('data-gdot'), 10);
        qmGdotSel = (qmGdotSel === gi) ? null : gi;
      } else if (qmGdotSel !== null) qmGdotSel = null;
      else return;
      renderQmDetail();
    });
  }
}

/* Yearly estimate labels continue the reported fiscal years:
 * last reported 'FY 2025' -> estimates 'FY \u201926', 'FY \u201927', ... */
function qmNextYLabels(lastLabel, n) {
  var m = String(lastLabel || '').match(/(\d{4})/);
  if (!m) return null;
  var y = parseInt(m[1], 10), fy = String(lastLabel).indexOf('FY') !== -1, out = [];
  for (var i = 0; i < n; i++) { y++; out.push((fy ? 'FY ' : '') + '\u2019' + String(y).slice(2)); }
  return out;
}

/* User-facing error text: our own authored messages pass through;
 * raw engine/network text ("null is not an object...", "Failed to
 * fetch") never reaches the screen -- the caller supplies a plain
 * fallback instead. (Justin's rule: no debug strings in the UI.) */
function friendlyErr(e, fallback) {
  var m = (e && e.message) || '';
  if (!m) return fallback;
  if (/is not an object|is not a function|Cannot read propert|Cannot destructure|undefined is not|null is not|SyntaxError|TypeError|ReferenceError|RangeError|Unexpected token|Failed to fetch|NetworkError|Load failed/i.test(m)) return fallback;
  return m;
}

/* Generation guard: overlapping loads (autofill on Charts entry
 * makes them likelier) must not let a slower earlier load land
 * on top of a newer ticker. */
var qmLoadSeq = 0;
async function loadQm(knownT) {
  var seq = ++qmLoadSeq;
  var rawQ = String(($('qm-ticker').value || '')).trim();
  if (!rawQ && !knownT) return;
  /* Autofill passes an already-resolved ticker: skip the fuzzy
   * name resolution manual typing needs. */
  var T = knownT || await resolveTickerInput(rawQ);
  if (seq !== qmLoadSeq) return;
  if (T === null) { $('qm-status').innerHTML = '<span class="status err">' + esc(noMatchMsg(rawQ)) + '</span>'; shakeEl($('qm-ticker')); return; }
  if (!T) return;
  if (T !== rawQ.toUpperCase()) $('qm-ticker').value = T;
  if (qmStore.ticker !== T) { qmStore = { ticker: T, q: null, y: null }; qmMode = 'grid'; }
  var st = $('qm-status');
  var yearly = qmFreq === 'y';
  try {
    if (!qmStore[qmFreq]) {
      st.innerHTML = sklStatusHtml();
      var fetched = await withTimeout(fetchQMetrics(T, qmFreq), 45000,
        'Loading timed out for ' + T + ' — check the name or ticker and try again.');
      if (seq !== qmLoadSeq) return;
      qmStore[qmFreq] = fetched;
    }
    var d = qmData();
    st.textContent = d.ticker + ' \u00b7 last ' + d.periods.length + ' reported ' + (yearly ? 'years' : 'quarters');
    $('qm-body').hidden = false;
    renderQm();
  } catch (e) {
    if (seq !== qmLoadSeq) return;
    $('qm-body').hidden = true;
    st.innerHTML = '<span class="status err">' + esc(friendlyErr(e, 'Couldn\u2019t load charts for ' + T + ' \u2014 the data source didn\u2019t answer. Check your connection and try again.')) + '</span>';
  }
}

function runCompound() {
  var init = parseFloat($('cc-init').value) || 0;
  var monthly = parseFloat($('cc-monthly').value) || 0;
  var years = parseInt($('cc-years').value, 10) || 0;
  if (!isFinite(init)) init = 0;
  if (!isFinite(monthly)) monthly = 0;
  if (years > 200) years = 200; // the loop below runs years x 12 times: an absurd year count would hang the tab
  var rate = parseFloat($('cc-rate').value);
  var out = $('cc-result');
  if (!isNum(rate) || years < 1) { out.innerHTML = '<div class="alert warn">Enter a return rate and at least 1 year.</div>'; return; }
  var r = rate / 100 / 12, bal = init, series = [init], contributed = init;
  for (var m = 1; m <= years * 12; m++) {
    bal = bal * (1 + r) + monthly;
    contributed += monthly;
    /* Pin absurd magnitudes so the series (and therefore the
     * chart math) stays finite no matter what was typed. */
    if (Math.abs(bal) > 1e300) bal = bal < 0 ? -1e300 : 1e300;
    if (contributed > 1e300) contributed = 1e300;
    if (m % 12 === 0) series.push(bal);
  }
  var gains = bal - contributed;
  // mini area chart
  var w = 640, h = 150, max = Math.max.apply(null, series.concat([contributed])), min = 0;
  var X = function (i) { return 6 + i * (w - 12) / (series.length - 1); };
  var Y = function (v) { return 8 + (max - v) / ((max - min) || 1) * (h - 34); };
  var pts = series.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
  var area = '6,' + (h - 26) + ' ' + pts + ' ' + X(series.length - 1).toFixed(1) + ',' + (h - 26);
  var svg = '<svg viewBox="0 0 ' + w + ' ' + h + '"><polygon points="' + area + '" fill="rgba(248,199,61,.35)"/>' +
    '<polyline points="' + pts + '" fill="none" stroke="#B46A11" stroke-width="2.4"/>' +
    '<text x="6" y="' + (h - 6) + '" font-size="12" font-weight="700" fill="#77705f">today</text>' +
    '<text x="' + (w - 6) + '" y="' + (h - 6) + '" text-anchor="end" font-size="12" font-weight="700" fill="#77705f">year ' + years + '</text></svg>';
  out.innerHTML = '<div class="tool-big">Worth ' + fmtMoney(bal, 0) + ' in ' + years + ' years</div>' +
    '<p class="fineprint" style="margin:6px 0 10px">You put in ' + fmtMoney(contributed, 0) + ' · growth adds ' + fmtMoney(gains, 0) +
    ' at ' + fmtNum(rate, 1) + '%/yr with monthly compounding.</p><div class="chart-wrap">' + svg + '</div>';
}

