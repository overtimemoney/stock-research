var APP_BUILD = 'stock-research-20261206205311';
/* Stock Research PWA — personal stock research with live data.
 * Data sources (public, no key): Finviz (fundamentals), Nasdaq API
 * (quote, summary, EPS forecasts), Yahoo Finance chart (1y history).
 * None of them send CORS headers, so every request goes through a chain
 * of public CORS relays; the first that answers wins. Quotes are cached
 * 15 minutes in localStorage. Missing fields stay missing — never faked. */
'use strict';

/* ============================== utilities ============================== */
function $(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function isNum(n) { return typeof n === 'number' && isFinite(n); }
/* Inline icons (2026-11-17, Justin's call: no emojis anywhere in
 * the UI -- every symbol is a drawn SVG in the app's icon style). */
function ico(paths, cls) {
  return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + paths + '</svg>';
}
var ICO_SPARK = '<path d="M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3z"/>';
var ICO_ALERT = '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>';
var ICO_OKCIRCLE = '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>';
var ICO_STAR = '<path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>';
/* Compact form for huge finite values (2026-11-07): toLocaleString
 * on something like 5.3e39 prints all 40 digits and blows out the
 * layout (Justin's compound-calculator screenshot: a 1,000,000%
 * return typed in by hand). The compact branches only engage at a
 * trillion or beyond — past any per-share price, portfolio total
 * or return the app legitimately shows — so real data is untouched. */
function fmtHugeAbs(a) {
  if (a >= 1e18) {
    var e = Math.floor(Math.log10(a));
    return (a / Math.pow(10, e)).toFixed(2) + 'e' + e;
  }
  if (a >= 1e15) return (a / 1e15).toFixed(2) + 'Q';
  return (a / 1e12).toFixed(2) + 'T';
}

function fmtMoney(n, dec) {
  if (!isNum(n)) return '—';
  if (Math.abs(n) >= 1e12) return '$' + (n < 0 ? '-' : '') + fmtHugeAbs(Math.abs(n));
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: dec == null ? 2 : dec, maximumFractionDigits: dec == null ? 2 : dec });
}
function fmtNum(n, dec) {
  if (!isNum(n)) return '—';
  if (Math.abs(n) >= 1e12) return (n < 0 ? '-' : '') + fmtHugeAbs(Math.abs(n));
  return n.toLocaleString('en-US', { minimumFractionDigits: dec == null ? 2 : dec, maximumFractionDigits: dec == null ? 2 : dec });
}
function fmtPct(n, dec) {
  if (!isNum(n)) return '—';
  var a = Math.abs(n);
  if (a >= 1e12) return (n > 0 ? '+' : '-') + fmtHugeAbs(a) + '%';
  if (a >= 1e6) return (n > 0 ? '+' : '-') + (a / 1e6).toFixed(2) + 'M%';
  return (n > 0 ? '+' : '') + n.toFixed(dec == null ? 1 : dec) + '%';
}
function fmtCap(n) { // dollars -> $969.1B
  if (!isNum(n)) return '—';
  if (n >= 1e15) return '$' + fmtHugeAbs(n);
  if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  return fmtMoney(n, 0);
}
function parseNum(s) {
  if (s == null) return null;
  if (typeof s === 'number') return isFinite(s) ? s : null;
  var t = String(s).replace(/[$,%]/g, '').replace(/,/g, '').trim();
  if (!t || t === '-' || t === '—' || /^n\/?a$/i.test(t) || /^none$/i.test(t)) return null;
  var n = parseFloat(t);
  return isNaN(n) ? null : n;
}
function parseCapStr(s) { // "969.05B" / "12.3M" / "1.2T"
  if (s == null) return null;
  var m = String(s).trim().match(/^([\d.,]+)\s*([BMT])?$/i);
  if (!m) return parseNum(s);
  var n = parseFloat(m[1].replace(/,/g, ''));
  if (isNaN(n)) return null;
  var u = (m[2] || '').toUpperCase();
  if (u === 'T') return n * 1e12;
  if (u === 'B') return n * 1e9;
  if (u === 'M') return n * 1e6;
  return n;
}
function lsGet(key, fallback) {
  try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch (e) { return fallback; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
}

/* ============================== relay fetch ============================== */
var RELAYS = [
  // The user's own Cloudflare Worker relay (deployed 2026-10-24) — first
  // route: fast and reliable. The free public relays below stay as backup.
  function (u) { return 'https://api.mispricedstocks.app/?url=' + encodeURIComponent(u); },
  // Same Worker on its workers.dev hostname — kept in the race as a
  // fallback in case the custom domain ever has a DNS/cert hiccup.
  function (u) { return 'https://stock-research-relay.supplessayings-6e6.workers.dev/?url=' + encodeURIComponent(u); },
  function (u) { return 'https://api.cors.lol/?url=' + encodeURIComponent(u); }
  /* codetabs and corsproxy.io were dropped 2026-11-10: codetabs
   * returned origin-error 522s after ~20 s on every probe, and
   * corsproxy.io sits behind a 401 auth wall -- both were dead weight
   * in the race, stretching every failure out to the full timeout.
   * allorigins joined them 2026-11-19: it still answers, but only
   * after a 12+ s hang ending in a 520. In a first-success race a
   * slow-dead route costs nothing on a good attempt and turns every
   * bad attempt into a 10-30 s stall (Justin's call, 2026-11-19). */
];
function fetchWithTimeout(url, ms) {
  if (typeof AbortController === 'undefined') return fetch(url);
  var ctl = new AbortController();
  var to = setTimeout(function () { ctl.abort(); }, ms);
  return fetch(url, { signal: ctl.signal }).finally(function () { clearTimeout(to); });
}
/* Race every route at once (direct + all relays); the first response that
 * validates wins. Sequential relay fallback could stack 4 timeouts per
 * source and look like a perpetual loading state, so everything runs parallel. */
/* Which route served the first successful fetch of a lookup: 'your relay'
 * (the user's Cloudflare Worker), 'public relay' (a backup) or 'direct'.
 * Shown on the scorecard so the user can see what actually carried data. */
var FIRST_ROUTE = null;
function relayFetch(url, opts) {
  opts = opts || {};
  var timeout = opts.timeout || 10000;
  var attempts = [url];
  for (var i = 0; i < RELAYS.length; i++) attempts.push(RELAYS[i](url));
  return new Promise(function (resolve, reject) {
    var done = false, pending = attempts.length, lastErr = null;
    var killer = setTimeout(function () {
      if (!done) { done = true; reject(lastErr || new Error('data sources timed out')); }
    }, timeout);
    attempts.forEach(function (u, ai) {
      fetchWithTimeout(u, timeout).then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.text();
      }).then(function (text) {
        if (!text || text.length < 8) throw new Error('empty response');
        if (/error code: 5\d\d|Rate limit exceeded/i.test(text) && text.length < 200) {
          throw new Error('relay busy');
        }
        if (opts.validate && !opts.validate(text)) throw new Error('unexpected content');
        if (!done) {
          done = true; clearTimeout(killer);
          if (!FIRST_ROUTE) FIRST_ROUTE = ai === 0 ? 'direct' : (ai === 1 ? 'your relay' : 'public relay');
          resolve(text);
        }
      }).catch(function (e) {
        lastErr = e; pending--;
        if (!done && pending === 0) { done = true; clearTimeout(killer); reject(lastErr || new Error('all relays failed')); }
      });
    });
  });
}
async function relayJSON(url, timeout) {
  var text = await relayFetch(url, { timeout: timeout || 10000, validate: function (t) { return t.trim().charAt(0) === '{'; } });
  return JSON.parse(text);
}

/* ============================== source parsers ============================== */
/* Finviz stock page: label/content pairs live inside the same <tr>.
 * Regex-based (not DOMParser) so the exact shipped code is testable. */
function stripTags(s) { return String(s).replace(/<[^>]+>/g, '').trim(); }
function parseFinviz(html) {
  var pairs = {};
  var trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi, trM;
  while ((trM = trRe.exec(html)) !== null) {
    var block = trM[1];
    var labs = [], cons = [], m;
    var labRe = /class="snapshot-td-label">(?:<a[^>]*>)?([^<]+)/g;
    while ((m = labRe.exec(block)) !== null) labs.push(m[1].trim());
    var conRe = /class="snapshot-td-content">([\s\S]*?)<\/div>/g;
    while ((m = conRe.exec(block)) !== null) cons.push(stripTags(m[1]));
    labs.forEach(function (key, i) {
      if (key && !(key in pairs)) pairs[key] = cons[i] || '';
    });
  }
  return pairs;
}
/* "$63.34B" / "$890M" style strings to plain numbers. */
function parseRevStr(s) {
  if (!s) return null;
  var m = String(s).replace(/[$,]/g, '').trim().match(/^([\d.]+)\s*([BMK])?$/i);
  if (!m) return null;
  var v = parseFloat(m[1]);
  if (!isNum(v)) return null;
  var u = (m[2] || '').toUpperCase();
  return u === 'B' ? v * 1e9 : u === 'M' ? v * 1e6 : u === 'K' ? v * 1e3 : v;
}

/* MarketBeat earnings page: the history table with Consensus Estimate vs
 * Reported EPS per quarter (newest first). Their free table carries the
 * last ~8-9 quarters — the deepest EPS-surprise history fetchable without
 * a paid API key (Nasdaq/Zacks publish only 4). */
function parseMBEarnings(html) {
  var tables = String(html).match(/<table[\s\S]*?<\/table>/g) || [];
  for (var ti = 0; ti < tables.length; ti++) {
    var t = tables[ti];
    if (t.indexOf('Consensus Estimate') === -1 || t.indexOf('Reported EPS') === -1) continue;
    var rows = [], trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi, trM;
    while ((trM = trRe.exec(t)) !== null) {
      var cells = [], tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi, tdM;
      while ((tdM = tdRe.exec(trM[1])) !== null) cells.push(stripTags(tdM[1]));
      if (cells.length >= 4) {
        var consensus = parseNum(cells[2]);
        var reported = parseNum(cells[3]);
        if (isNum(consensus) && isNum(reported)) {
          rows.push({
            date: cells[0], quarter: cells[1], consensus: consensus, reported: reported,
            rev: cells.length >= 8 ? parseRevStr(cells[7]) : null
          });
        }
      }
    }
    if (rows.length) return rows.slice(0, 20);
  }
  return [];
}
/* Miss = reported EPS below the consensus estimate; within a tenth of a
 * cent counts as in line. Returns counts plus miss/beat percentages. */
function epsRecordStats(rows) {
  var n = rows.length, misses = 0, beats = 0, meets = 0;
  rows.forEach(function (r) {
    var diff = r.reported - r.consensus;
    if (diff < -0.001) misses++; else if (diff > 0.001) beats++; else meets++;
  });
  return {
    n: n, misses: misses, beats: beats, meets: meets,
    missPct: n ? Math.round(misses / n * 100) : null,
    beatPct: n ? Math.round(beats / n * 100) : null
  };
}

/* ============================== data assembly ============================== */
var CACHE_KEY = 'sr_qcache_v1';
var CACHE_TTL = 15 * 60 * 1000;

/* Fill a stock object from a parsed Finviz snapshot. Shared by the
 * full scorecard fetch and the watchlist's light valuation pass. */
/* Next-earnings date from the Finviz snapshot's Earnings cell
 * ("Nov 02 AMC" / "Jan 29 BMO"): month + day + timing, no year. Year =
 * this year, rolling to next when the date is over a week past (a
 * just-reported date inside the week stays, so the UI can say so). */
var EARN_MONS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
function earnIso(dt) {
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}
function earnAddMonths(dt, n) {
  var target = new Date(dt.getFullYear(), dt.getMonth() + n, 1);
  var last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(dt.getDate(), last));
}
/* The Finviz Earnings cell ("Oct 15 BMO") carries no year, and right
 * after a report it often still shows the quarter just reported.
 * Companies report every quarter, so (Justin's ruling, 2026-11-07):
 * a cell date in the future — or within the past week, i.e. the
 * report that just landed — is the real date (est=false). A cell
 * date further past is stale: roll it forward one quarter at a
 * time until it is upcoming and mark it estimated (est=true). The
 * old code rolled a full YEAR, which put SCHW's next earnings at
 * Oct 15, 2027 instead of the January 2027 quarter. */
function earnDateFromFinviz(str, now) {
  if (!str) return null;
  var m = String(str).match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:\s+(AMC|BMO))?/);
  if (!m || !(m[1] in EARN_MONS)) return null;
  now = now || new Date();
  var day = parseInt(m[2], 10);
  var dt = new Date(now.getFullYear(), EARN_MONS[m[1]], day);
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if ((dt - today) / 864e5 >= -7) return { iso: earnIso(dt), timing: m[3] || null, est: false };
  var guard = 0;
  while (dt < today && guard++ < 8) dt = earnAddMonths(dt, 3);
  /* 1-3 quarter-rolls = we projected the cadence past a stale cell
   * (estimated). 4 rolls lands exactly on next year's same date:
   * that is the cell pointing at next year's quarter — the normal
   * forward state for e.g. a January reporter read in November —
   * so the date is the source's own, not our estimate. */
  return { iso: earnIso(dt), timing: m[3] || null, est: guard < 4 };
}
/* The "next earnings" line for the stock pages (Apple-Stocks style):
 * gold and explicit when the report lands today. */
/* Recompute the earnings date from the raw Finviz cell on every
 * render (2026-11-07): records cached by older builds carry the old
 * +1-year roll (SCHW sat at Oct 15, 2027 with no est flag, so the
 * line printed both inside More and outside it, looking doubled).
 * Recomputing from the cell — or, for legacy records, from the
 * stored date's own month/day — repairs them in place. Idempotent. */
var EARN_MON_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function earnRefresh(d) {
  if (!d) return;
  var str = d.earnCell || null;
  if (!str && d.earnNext) {
    var p = String(d.earnNext).split('-');
    if (p.length === 3) str = EARN_MON_NAMES[parseInt(p[1], 10) - 1] + ' ' + parseInt(p[2], 10) + (d.earnTiming ? ' ' + d.earnTiming : '');
  }
  if (!str) return;
  var e = earnDateFromFinviz(str);
  if (e) { d.earnNext = e.iso; d.earnTiming = e.timing; d.earnEst = e.est; }
}
function earnLineHtml(d) {
  earnRefresh(d);
  if (!d.earnNext) return '';
  var dt = new Date(d.earnNext + 'T12:00:00');
  if (isNaN(dt)) return '';
  var now = new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var diff = Math.round((new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()) - today) / 864e5);
  var MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var md = MONS[dt.getMonth()] + ' ' + dt.getDate();
  var full = DAYS[dt.getDay()] + ', ' + md + ', ' + dt.getFullYear();
  var tim = d.earnTiming === 'AMC' ? ' \u00b7 after close' : d.earnTiming === 'BMO' ? ' \u00b7 before the open' : '';
  var txt, cls = 'earn-line';
  if (d.earnEst) {
    if (diff === 0) txt = 'Earnings expected today \u00b7 ' + md + tim;
    else if (diff === 1) txt = 'Earnings expected tomorrow \u00b7 ' + md + tim;
    else txt = 'Next earnings (est.) \u00b7 ' + full + (diff <= 21 ? ' \u00b7 in ' + diff + ' days' : '') + tim;
  }
  else if (diff === 0) { txt = 'Earnings today \u00b7 ' + md + tim; cls += ' today'; }
  else if (diff === 1) txt = 'Earnings tomorrow \u00b7 ' + md + tim;
  else if (diff > 1) txt = 'Next earnings \u00b7 ' + full + (diff <= 21 ? ' \u00b7 in ' + diff + ' days' : '') + tim;
  else if (diff === -1) txt = 'Earnings yesterday \u00b7 ' + md + tim;
  else txt = 'Last earnings \u00b7 ' + full;
  return '<div class="' + cls + '">' + esc(txt) + '</div>';
}
function fillFromFinviz(d, fvHtml) {
  var p = parseFinviz(fvHtml);
  if (!p['Price'] && !p['Market Cap']) throw new Error('no snapshot');
  d.sourceFinviz = p;
  d.name = d.name || null;
  d.price = parseNum(p['Price']);
  d.marketCap = parseCapStr(p['Market Cap']);
  d.pe = parseNum(p['P/E']);
  /* Finviz's published Forward P/E rides in its own field: when a
   * Nasdaq forecast path exists, deriveValues recomputes forward
   * P/E from that path instead (Justin's source-consistency call,
   * 2026-11-29 -- Finviz's cell implied $7.30 of next-year EPS for
   * MRVL against Nasdaq's $6.08 for the same year, a 20% gap that
   * also flipped the displayed multiple mid-load). Finviz's number
   * stays the fallback for stocks with no Nasdaq path. */
  d.forwardPEFv = parseNum(p['Forward P/E']);
  if (isNum(d.forwardPEFv) && !isNum(d.forwardPE)) { d.forwardPE = d.forwardPEFv; d.forwardPECalc = false; }
  d.peg = parseNum(p['PEG']);
  if (isNum(d.peg)) d.pegCalc = false;
  d.ps = parseNum(p['P/S']);
  d.pb = parseNum(p['P/B']);
  d.pfcf = parseNum(p['P/FCF']);
  d.epsTTM = parseNum(p['EPS (ttm)']);
  d.epsNextY = parseNum(p['EPS next Y']);
  d.epsThisY = parseNum(p['EPS this Y']);
  var g5 = p['EPS next 5Y'] || '';
  d.epsGrowth5Y = parseNum(g5);
  d.epsGrowthTTM = parseNum(p['EPS Y/Y TTM']);
  d.salesGrowthTTM = parseNum(p['Sales Y/Y TTM']);
  d.grossMargin = parseNum(p['Gross Margin']);
  d.operMargin = parseNum(p['Oper. Margin']);
  d.profitMargin = parseNum(p['Profit Margin']);
  d.debtEq = parseNum(p['Debt/Eq']);
  d.beta = parseNum(p['Beta']);
  d.currentRatio = parseNum(p['Current Ratio']);
  d.roe = parseNum(p['ROE']);
  // Finviz renamed "Dividend %" away: the yield now rides in parens in
  // "Dividend TTM" / "Dividend Est." — e.g. "2.10 (2.27%)". "-" when the
  // stock pays no dividend.
  var divRaw = p['Dividend TTM'] || p['Dividend Est.'] || '';
  var divM = divRaw.match(/\(([\d.]+)%\)/);
  if (divM) d.divYield = parseFloat(divM[1]);
  else if (isNum(parseNum(p['Dividend %']))) d.divYield = parseNum(p['Dividend %']);
  // The number before the parens in "Dividend TTM"/"Dividend Est." is
  // the annual cash dividend per share ("1.06 (0.31%)" -> $1.06).
  var divCashM = divRaw.match(/([\d.]+)\s*\(/);
  if (divCashM) d.divCash = parseFloat(divCashM[1]);
  // Ownership, payout and analyst target ride the same snapshot table
  // (keys verified against a live AAPL page, 2026-10-30).
  d.insiderOwn = parseNum(p['Insider Own']);
  d.instOwn = parseNum(p['Inst Own']);
  d.payout = parseNum(p['Payout']);
  d.targetPrice = parseNum(p['Target Price']);
  var exDiv = p['Dividend Ex-Date'];
  d.exDivDate = (exDiv && exDiv !== '-') ? exDiv : null;
  var earn = earnDateFromFinviz(p['Earnings']);
  if (p['Earnings']) d.earnCell = p['Earnings'];
  if (earn) { d.earnNext = earn.iso; d.earnTiming = earn.timing; d.earnEst = earn.est; }
  // Insider transactions table: rows classed fv-insider-row follow the
  // "Insider Trading" heading; 9 cells per row (name, relationship,
  // date, transaction, cost, #shares, value $, #shares total, SEC).
  try {
    var itIdx = fvHtml.indexOf('Insider Trading');
    if (itIdx !== -1) {
      var itSeg = fvHtml.slice(itIdx, itIdx + 40000);
      var itRows = [], itRe = /<tr class="fv-insider-row[^"]*"[^>]*>([\s\S]*?)<\/tr>/g, itM;
      while ((itM = itRe.exec(itSeg)) !== null && itRows.length < 8) {
        var itCells = [], tdRe2 = /<td[^>]*>([\s\S]*?)<\/td>/g, tdM2;
        while ((tdM2 = tdRe2.exec(itM[1])) !== null) itCells.push(stripTags(tdM2[1]));
        if (itCells.length >= 7 && itCells[0]) {
          itRows.push({ name: itCells[0], rel: itCells[1], date: itCells[2], type: itCells[3],
            shares: parseNum(itCells[5]), value: parseNum(itCells[6]) });
        }
      }
      if (itRows.length) d.insiderTx = itRows;
    }
  } catch (e) { /* insider table is a bonus — never break the snapshot */ }
  var hiParts = (p['52W High'] || '').split(/\s+/);
  var loParts = (p['52W Low'] || '').split(/\s+/);
  d.high52 = parseNum(hiParts[0]);
  d.low52 = parseNum(loParts[0]);
  var pctM = (p['52W High'] || '').match(/(-?[\d.]+)%/);
  if (pctM) d.pctBelowHigh = Math.abs(parseFloat(pctM[1]));
  d.companyName = null; // finviz quote page title handled by Nasdaq below
  var titleM = fvHtml.match(/<title>([^<]+)<\/title>/i);
  if (titleM) {
    var nm = titleM[1].replace(/\s+Stock Price.*$/i, '').replace(/\s+Quote.*$/i, '').trim();
    // Finviz titles look like "MU - Micron Technology Inc Stock Price and Quote"
    var dashParts = nm.split(' - ');
    if (dashParts.length > 1) d.companyName = dashParts.slice(1).join(' - ').trim();
  }
  d.sources.push('Finviz');
}

async function fetchStock(ticker, opts) {
  opts = opts || {};
  var T = String(ticker || '').trim().toUpperCase();
  if (!T) throw new Error('Enter a ticker symbol.');
  var cache = lsGet(CACHE_KEY, {});
  var hit = cache[T];
  if (!opts.fresh && hit && (Date.now() - hit.ts) < CACHE_TTL && hit.data) {
    hit.data.fromCache = true;
    return hit.data;
  }
  var d = { ticker: T, sources: [], errors: [] };
  FIRST_ROUTE = null;
  var stepDone = function (id) { if (opts.onStep) { try { opts.onStep(id); } catch (e) {} } };

  // --- Finviz: fundamentals workhorse ---
  var srcFinviz = async function () { try {
    var fvHtml = await relayFetch('https://finviz.com/stock?t=' + encodeURIComponent(T), {
      validate: function (t) { return t.indexOf('snapshot-td-label') !== -1; }
    });
    fillFromFinviz(d, fvHtml);
  } catch (e) { d.errors.push('Finviz: ' + e.message); } };

  // --- Nasdaq: quote + summary + EPS forecasts ---
  var srcNasdaqInfo = async function () { try {
    var info = await relayJSON('https://api.nasdaq.com/api/quote/' + encodeURIComponent(T) + '/info?assetclass=stocks');
    var id = (info && info.data) || {};
    if (id.companyName) d.companyName = String(id.companyName).replace(/\s+(Common Stock|Class A.*|Common Shares)$/i, '').trim();
    if (id.exchange) d.exchange = id.exchange;
    var pd = id.primaryData || {};
    var nqPrice = parseNum(pd.lastSalePrice);
    if (isNum(nqPrice)) { if (!isNum(d.price)) d.price = nqPrice; d.nasdaqPrice = nqPrice; }
    d.dayChangePct = parseNum(pd.percentageChange);
    var ks = (id.keyStats || {}).fiftyTwoWeekHighLow || {};
    var rangeM = String(ks.value || '').match(/([\d.,]+)\s*-\s*([\d.,]+)/);
    if (rangeM) {
      if (!isNum(d.low52)) d.low52 = parseNum(rangeM[1]);
      if (!isNum(d.high52)) d.high52 = parseNum(rangeM[2]);
    }
    d.sources.push('Nasdaq');
  } catch (e) { d.errors.push('Nasdaq quote: ' + e.message); } };

  var srcNasdaqSummary = async function () { try {
    var sum = await relayJSON('https://api.nasdaq.com/api/quote/' + encodeURIComponent(T) + '/summary?assetclass=stocks');
    var sd = (sum && sum.data && sum.data.summaryData) || {};
    var mc = sd.MarketCap ? parseNum(sd.MarketCap.value) : null;
    if (isNum(mc) && !isNum(d.marketCap)) d.marketCap = mc;
    if (sd.Sector) d.sector = sd.Sector.value;
    if (sd.Industry) d.industry = sd.Industry.value;
    if (sd.OneYrTarget) d.target1Y = parseNum(sd.OneYrTarget.value);
    if (sd.Yield && !isNum(d.divYield)) d.divYield = parseNum(sd.Yield.value);
    if (sd.PreviousClose) d.prevClose = parseNum(sd.PreviousClose.value);
  } catch (e) { d.errors.push('Nasdaq summary: ' + e.message); } };

  var srcNasdaqForecast = async function () { try {
    var fc = await relayJSON('https://api.nasdaq.com/api/analyst/' + encodeURIComponent(T) + '/earnings-forecast?assetclass=stocks');
    var rows = (fc && fc.data && fc.data.yearlyForecast && fc.data.yearlyForecast.rows) || [];
    d.epsForecasts = rows.map(function (r) {
      return {
        fiscalEnd: r.fiscalEnd,
        eps: typeof r.consensusEPSForecast === 'number' ? r.consensusEPSForecast : parseNum(r.consensusEPSForecast),
        high: parseNum(r.highEPSForecast),
        low: parseNum(r.lowEPSForecast),
        n: parseNum(r.noOfEstimates)
      };
    }).filter(function (r) { return isNum(r.eps); });
    if (d.epsForecasts.length) d.sources.push('Nasdaq estimates');
  } catch (e) { d.errors.push('Nasdaq forecasts: ' + e.message); d.epsForecasts = []; } };

  // --- MarketBeat: EPS surprise history (consensus vs reported) ---
  // --- StockAnalysis forecast page: annual revenue, actual + estimated,
  // --- by fiscal year. Feeds the boom-bust risk factor. ---
  var srcRevPath = async function () { try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/forecast/', {
      timeout: 20000,
      validate: function (t) { return t.indexOf('Fiscal Year') !== -1 && t.indexOf('Revenue') !== -1; }
    });
    var rp = parseSAForecast(html);
    if (rp.length >= 3) { d.revPath = rp; d.sources.push('StockAnalysis'); }
  } catch (e) { d.errors.push('Revenue path: ' + e.message); } };

  // --- StockAnalysis annual statements: yearly EPS + margins for
  // --- the cyclical severity overlay (day-cached via cycLoadYearly,
  // --- shared with the scan enrichment and the watchlist).
  /* --- Business model: 10-K segment revenue split + the Worker's
   * plain-English one-liner (shared KV cache there, 7-day local
   * cache here). --- */
  var srcBiz = async function () { try {
    var seg = await fetchSegmentsApp(T);
    if (seg) d.bizSegs = segShares(seg);
    var cache = lsGet(BIZ_KEY, {});
    var hit = cache[T];
    if (hit && hit.line && (Date.now() - hit.ts) < 7 * 864e5) { d.bizLine = hit.line; return; }
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 60000) : null;
    var resp = await fetch(BIZ_URL, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()),
      body: JSON.stringify({
        ticker: T,
        name: d.companyName || T,
        industry: d.industry || '',
        about: d.about || '',
        gm: isNum(d.grossMargin) ? d.grossMargin : null,
        pm: isNum(d.profitMargin) ? d.profitMargin : null,
        segments: (d.bizSegs || []).map(function (sg) { return { name: sg.name, pct: sg.pct }; })
      }),
      signal: ctrl ? ctrl.signal : undefined
    });
    if (timer) clearTimeout(timer);
    var data = await resp.json();
    if (resp.ok && data && data.line) {
      d.bizLine = data.line;
      cache[T] = { line: data.line, ts: Date.now() };
      lsSet(BIZ_KEY, cache);
    }
  } catch (e) { d.errors.push('Biz: ' + e.message); } };

  /* --- Moat + TAM (2026-11-15): the Worker's grounded AI reads for
   * the research tab's new dropdowns. Same shape as srcBiz -- 7-day
   * local cache in front of a shared-KV Worker endpoint. The TAM
   * request carries the company's REAL latest-year revenue (from the
   * shared yearly cache) so the Worker can reject a market estimate
   * smaller than the company's own sales. --- */
  var srcMoatTam = async function () { try {
    var seg = null;
    try { var sg = await fetchSegmentsApp(T); if (sg) seg = segShares(sg); } catch (e) {}
    var revD = null;
    try {
      var cy = await cycLoadYearly(T);
      if (cy && cy.yearly && cy.yearly.length) {
        if (!d.yearly) d.yearly = cy.yearly;
        var lastRev = cy.yearly[cy.yearly.length - 1].rev;
        if (isNum(lastRev)) revD = lastRev * 1e6;
      }
    } catch (e) {}
    var base = { ticker: T, name: d.companyName || T, industry: d.industry || '', about: d.about || '', segments: (seg || []).map(function (s) { return { name: s.name, pct: s.pct }; }) };
    var post = async function (url, payload) {
      var ctrl = ('AbortController' in window) ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 60000) : null;
      try {
        var resp = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()), body: JSON.stringify(payload), signal: ctrl ? ctrl.signal : undefined });
        if (timer) clearTimeout(timer);
        if (!resp.ok) return null;
        return await resp.json();
      } catch (e) { if (timer) clearTimeout(timer); return null; }
    };
    var mCache = lsGet(MOAT_KEY, {});
    var mHit = mCache[T];
    if (mHit && (Date.now() - mHit.ts) < 7 * 864e5) d.moat = { types: mHit.types || [], text: mHit.text || '' };
    else {
      var md = await post(MOAT_URL, base);
      if (md && (md.types || md.text)) { d.moat = { types: md.types || [], text: md.text || '' }; mCache[T] = { types: d.moat.types, text: d.moat.text, ts: Date.now() }; lsSet(MOAT_KEY, mCache); }
    }
    var tCache = lsGet(TAM_KEY, {});
    var tHit = tCache[T];
    if (tHit && (Date.now() - tHit.ts) < 7 * 864e5) d.tam = { lo: tHit.lo, hi: tHit.hi, market: tHit.market || '', basis: tHit.basis || '' };
    else {
      var tp = Object.assign({}, base, { revenue: revD });
      var td = await post(TAM_URL, tp);
      if (td && isNum(td.lo) && isNum(td.hi)) { d.tam = { lo: td.lo, hi: td.hi, market: td.market || '', basis: td.basis || '' }; tCache[T] = { lo: td.lo, hi: td.hi, market: d.tam.market, basis: d.tam.basis, ts: Date.now() }; lsSet(TAM_KEY, tCache); }
    }
    /* Competitors classification (2026-11-16): the same-industry
     * candidate pool goes to the Worker's /comp filter, which keeps
     * only true product rivals. d.compKeep stays unset when the
     * filter can't run, and the section hides rather than guess. */
    var cands = compCandidates(d);
    if (cands.length >= 2) {
      var cCache = lsGet(COMP_KEY, {});
      var cHit = cCache[T];
      if (cHit && Array.isArray(cHit.keep) && (Date.now() - cHit.ts) < 7 * 864e5) d.compKeep = cHit.keep;
      else {
        var cp = Object.assign({}, base, { candidates: cands.slice(0, 12).map(function (c) { return { t: c.t, name: c.name }; }) });
        var cd = await post(COMP_URL, cp);
        if (cd && Array.isArray(cd.keep)) {
          var candSet = {};
          cands.forEach(function (c) { candSet[c.t] = 1; });
          d.compKeep = cd.keep.filter(function (t) { return candSet[t]; });
          cCache[T] = { keep: d.compKeep, ts: Date.now() }; lsSet(COMP_KEY, cCache);
        }
      }
    } else d.compKeep = [];
  } catch (e) { d.errors.push('Moat/TAM: ' + e.message); } };

  var srcYearly = async function () { try {
    var cycData = await cycLoadYearly(T);
    if (cycData) {
      d.yearly = cycData.yearly;
      if (!d.revPath && cycData.revPath) d.revPath = cycData.revPath;
      if (cycData.bs) {
        d.bsCash = cycData.bs.cash;
        d.bsDebt = cycData.bs.debt;
        d.bsNet = cycData.bs.net;
        d.bsPeriod = cycData.bs.period;
      }
      d.sources.push('StockAnalysis');
    }
    /* Industry medians (P/E for the exit-P/E fallback, gross margin
     * for the numbers SWOT) ride along with the yearly load so both
     * are on the record by the time the scorecard renders; the
     * lookup is day-cached after its first fetch. */
    try { await pjEnsurePeMed(d); } catch (e) {}
  } catch (e) { d.errors.push('Yearly statements: ' + e.message); } };

  // --- StockAnalysis main page: the "About" company description ---
  var srcAbout = async function () { try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/', {
      timeout: 20000,
      validate: function (t) { return t.indexOf('About ' + T + '</h2>') !== -1; }
    });
    var about = parseSAAbout(html);
    if (about) { d.about = about; d.sources.push('StockAnalysis'); }
  } catch (e) { d.errors.push('About: ' + e.message); } };

  // --- StockAnalysis company profile + Wikipedia: CEO, tenure, background ---
  var srcCeo = async function () { try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/company/', {
      timeout: 20000,
      validate: function (t) { return t.indexOf('>CEO</td>') !== -1 || t.indexOf('Chief Executive Officer') !== -1; }
    });
    var name = parseSACeo(html);
    if (!name) return;
    d.ceo = name;
    var fmatch = String(html).match(/>Founded<\/td>\s*<td[^>]*>(\d{4})</);
    var foundedYear = fmatch ? parseInt(fmatch[1], 10) : null;
    var key = T + '|' + name;

    /* The full tenure hunt: Wikipedia lead (name-matched article),
     * then the company's Wikidata statement, then a strict-pattern
     * pass over the article body. Co-CEO pages ("A & B") have no
     * single person to look up, so their names stand alone. */
    var gatherFacts = async function () {
      var facts = { since: null, founder: false, bio: '', prevRole: null, prevGrowth: null, edu: [], roles: [], born: null };
      if (name.indexOf(' & ') !== -1) return facts;
      var queries = ceoWikiQueries(name, d.companyName || T);
      var pickedPage = null;
      for (var qi = 0; qi < queries.length; qi++) {
        try {
          var wurl = 'https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=3&prop=extracts&explaintext=1&exintro=1&redirects=1&gsrsearch=' + encodeURIComponent(queries[qi]);
          var wj = await relayFetch(wurl, { timeout: 20000, validate: function (t) { return t.indexOf('"extract"') !== -1; } });
          pickedPage = ceoPickPage(((JSON.parse(wj).query || {}).pages) || {}, name);
          if (pickedPage && pickedPage.extract) { facts = ceoFacts(pickedPage.extract, foundedYear); break; }
          pickedPage = null;
        } catch (e) { d.errors.push('CEO bio: ' + e.message); }
      }
      if (!facts.since) {
        var wd = await ceoSinceFromWikidata(d.companyName || T, name);
        if (wd) facts.since = wd;
      }
      /* The article body serves two hunts: the strict tenure pass
       * (only when the lead gave no date — some leads never date the
       * tenure while the body does; strict patterns only, every one
       * anchored to the CEO role) and the previous-experience
       * extraction, whose facts live in the career sections further
       * down. A pre-IPO start year is fine: the start-bar label
       * falls back to the first traded month. */
      var bodyExtract = '';
      if (pickedPage && pickedPage.title) {
        try {
          /* No exchars: with it set, this API returns the intro
           * only (verified live 2026-11-07 — the old exchars=6000
           * deep pass was silently re-reading the lead). Fetch the
           * full article and trim here instead. */
          var burl = 'https://en.wikipedia.org/w/api.php?action=query&format=json&prop=extracts&explaintext=1&redirects=1&titles=' + encodeURIComponent(pickedPage.title);
          var bj = await relayFetch(burl, { timeout: 25000, validate: function (t) { return t.indexOf('"extract"') !== -1; } });
          var bpages = ((JSON.parse(bj).query || {}).pages) || {};
          Object.keys(bpages).forEach(function (k) { if (bpages[k].extract) bodyExtract = bpages[k].extract.slice(0, 12000); });
          if (bodyExtract && !facts.since) {
            var bodyClean = ceoCleanLead(bodyExtract);
            var bs = ceoSinceFrom(bodyClean, true);
            if (bs) facts.since = bs;
            else if (foundedYear && ceoBodyFounder(bodyClean, name)) { facts.founder = true; facts.since = { y: foundedYear, m: null }; }
          }
        } catch (e) { d.errors.push('CEO deep: ' + e.message); }
      }
      var prevText = bodyExtract || (pickedPage && pickedPage.extract) || '';
      if (prevText) {
        var pv = await ceoPrevFor(name, d.companyName || T, prevText);
        if (pv) { facts.prevRole = pv.pr; facts.prevGrowth = pv.pg; }
      }
      /* Our own CEO background database (2026-11-27) is the
       * primary source for the structured background -- it
       * replaced the LinkedIn out-link. It backstops the bio
       * and tenure too when the live hunts came up empty. */
      var dbRec = await ceoDbFetch(T);
      if (dbRec) {
        facts.edu = dbRec.education || []; facts.roles = dbRec.roles || []; facts.born = dbRec.born || null;
        if (!facts.bio && dbRec.bio) facts.bio = dbRec.bio;
        if (!facts.since && dbRec.since) facts.since = dbRec.since;
        if (dbRec.founder) facts.founder = true;
      }
      return facts;
    };
    var applyBundle = function (b) {
      d.ceoSince = b.since; d.ceoFounder = b.founder; d.ceoBio = b.bio;
      d.ceoStartClose = b.sc; d.ceoStartLabel = b.sl; d.ceoStartTs = b.st;
      d.ceoPrevRole = b.pr; d.ceoPrevGrowth = b.pg;
      d.ceoEducation = b.edu || []; d.ceoRoles = b.roles || []; d.ceoBorn = b.born || null;
    };

    var hit = ceoCacheGet(key);
    if (hit) {
      /* A bundle cached without its performance numbers (the price
       * fetch failed that day) refills them now instead of riding
       * the 30-day cache empty. */
      if (hit.since && (!isNum(hit.sc) || !isNum(hit.st))) {
        var refill = await ceoPerfFor(T, hit.since);
        if (refill) { hit.sc = refill.sc; hit.sl = refill.sl; hit.st = refill.st; ceoCacheSet(key, hit); }
      }
      /* A bundle with no start date at all (a brand-new CEO whose
       * sources had not caught up) re-runs the hunt every few days,
       * so the performance line appears once the date is published
       * anywhere — no 30-day wait. */
      if ((!hit.since || (hit.pr === undefined) || (hit.edu === undefined)) && Date.now() - (hit.ts || 0) > 3 * 86400000) {
        var facts2 = await gatherFacts();
        hit.ts = Date.now();
        if (facts2.edu) { hit.edu = facts2.edu; hit.roles = facts2.roles; hit.born = facts2.born; }
        if (facts2.prevRole || facts2.prevGrowth) { hit.pr = facts2.prevRole; hit.pg = facts2.prevGrowth; }
        if (facts2.since) {
          hit.since = facts2.since; hit.founder = facts2.founder;
          if (facts2.bio) hit.bio = facts2.bio;
          var perf2 = await ceoPerfFor(T, facts2.since);
          if (perf2) { hit.sc = perf2.sc; hit.sl = perf2.sl; hit.st = perf2.st; }
        }
        ceoCacheSet(key, hit);
      }
      applyBundle(hit);
      return;
    }
    var facts = await gatherFacts();
    var perf = facts.since ? await ceoPerfFor(T, facts.since) : null;
    var bundle = { since: facts.since, founder: facts.founder, bio: facts.bio, sc: perf ? perf.sc : null, sl: perf ? perf.sl : '', st: perf ? perf.st : null, pr: facts.prevRole, pg: facts.prevGrowth, edu: facts.edu, roles: facts.roles, born: facts.born, ts: Date.now() };
    applyBundle(bundle);
    /* Cache only a bundle that actually found something. Caching an
     * empty result (a failed lookup) used to stick for the whole
     * 30-day TTL — that is what kept NVDA's CEO block empty. */
    if (bundle.since || bundle.bio || bundle.sc || bundle.pr || (bundle.edu && bundle.edu.length)) ceoCacheSet(key, bundle);
  } catch (e) { d.errors.push('CEO: ' + e.message); } };

  var srcSurprise = async function () { try {
    var ex = String(d.exchange || '').toUpperCase();
    var segs = [];
    if (['NASDAQ', 'NYSE', 'AMEX'].indexOf(ex) !== -1) segs.push(ex);
    ['NASDAQ', 'NYSE'].forEach(function (s) { if (segs.indexOf(s) === -1) segs.push(s); });
    var urls = segs.slice(0, 2).map(function (s) {
      return 'https://www.marketbeat.com/stocks/' + s + '/' + encodeURIComponent(T) + '/earnings/';
    });
    var html = await new Promise(function (resolve, reject) {
      var pending = urls.length, done = false;
      urls.forEach(function (u) {
        relayFetch(u, { timeout: 8000, validate: function (t) { return t.indexOf('Reported EPS') !== -1 && t.indexOf('Consensus Estimate') !== -1; } })
          .then(function (text) { if (!done) { done = true; resolve(text); } })
          .catch(function (e) { pending--; if (pending === 0 && !done) reject(e || new Error('no earnings history')); });
      });
    });
    var rows = parseMBEarnings(html);
    if (rows.length >= 4) {
      d.epsRecord = epsRecordStats(rows);
      d.epsHistQ = rows;
      d.sources.push('MarketBeat');
    }
    // Latest quarter's revenue growth: newest quarter vs the same
    // quarter a year earlier (4 rows back in the newest-first table).
    if (rows.length >= 5 && isNum(rows[0].rev) && isNum(rows[4].rev) && rows[4].rev > 0) {
      d.revGrowthQtr = (rows[0].rev / rows[4].rev - 1) * 100;
    }
  } catch (e) { d.errors.push('EPS history: ' + e.message); } };

  // --- Yahoo chart: 1y weekly price history ---
  var srcYahoo = async function () { try {
    /* Bar pairs from a Yahoo chart payload, with one guard: Yahoo
     * pads the weeks before a new listing with the CURRENT price
     * (ANT, listed Thu 2026-11-19, arrived with a phantom bar dated
     * Mon 2026-11-16 at today's price), so a bar stamped before the
     * first trade is not history and is dropped. */
    var chartPairs = function (res) {
      var rawCloses = (res.indicators && res.indicators.quote && res.indicators.quote[0].close) || [];
      var rawTs = res.timestamp || [];
      var ft = (res.meta && isNum(res.meta.firstTradeDate)) ? res.meta.firstTradeDate : null;
      var closes = [], tsArr = [];
      rawCloses.forEach(function (c, i) {
        var t = rawTs[i];
        if (!isNum(c) || !isNum(t)) return;
        if (ft && t < ft - 86400) return;
        closes.push(c); tsArr.push(t);
      });
      return { closes: closes, ts: tsArr };
    };
    var ch = await relayJSON('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(T) + '?range=1y&interval=1wk');
    var res = ch && ch.chart && ch.chart.result && ch.chart.result[0];
    if (res) {
      var wk = chartPairs(res);
      var closes = wk.closes, tsArr = wk.ts;
      if (closes.length < 2) {
        /* Too new for two weekly bars (ANT had one real bar two days
         * after its IPO): the daily bars are the history there is --
         * use them instead of declaring the chart unavailable. */
        try {
          var chD = await relayJSON('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(T) + '?range=1y&interval=1d');
          var resD = chD && chD.chart && chD.chart.result && chD.chart.result[0];
          if (resD) {
            var dy = chartPairs(resD);
            if (dy.closes.length > closes.length) { closes = dy.closes; tsArr = dy.ts; }
          }
        } catch (e) { /* keep whatever the weekly fetch gave */ }
      }
      d.history = closes;
      d.historyTs = tsArr;
      var meta = res.meta || {};
      if (!isNum(d.price) && isNum(meta.regularMarketPrice)) d.price = meta.regularMarketPrice;
      if (!isNum(d.high52) && isNum(meta.fiftyTwoWeekHigh)) d.high52 = meta.fiftyTwoWeekHigh;
      if (!isNum(d.low52) && isNum(meta.fiftyTwoWeekLow)) d.low52 = meta.fiftyTwoWeekLow;
      if (!d.companyName && meta.longName) d.companyName = meta.longName;
      d.sources.push('Yahoo');
    }
  } catch (e) { d.errors.push('Yahoo chart: ' + e.message); } };

  // Fast stage: the four small JSON sources in parallel. Finviz (a huge
  // HTML page through a relay) runs after, so price/chart/EPS render
  // immediately and valuation details fill in when they land.
  var pPrice = Promise.all([srcNasdaqInfo(), srcYahoo()]).then(function () { stepDone('price'); });
  var pFcst = srcNasdaqForecast().then(function () { stepDone('forecasts'); });
  await Promise.all([pPrice, srcNasdaqSummary(), pFcst]);
  deriveValues(d);
  if (opts.onStage && (isNum(d.price) || isNum(d.marketCap))) {
    d.partial = true;
    d.route = FIRST_ROUTE;
    d.fetchedAt = Date.now();
    try { opts.onStage(d); } catch (e) {}
  }
  // Slow stage: Finviz fundamentals + MarketBeat EPS-surprise history in
  // parallel — both are big HTML pages through the relays.
  // Settle caps (2026-11-19): the stage used to wait for EVERY source,
  // so one slow enrichment hunt (a thin-Wikipedia CEO, a cold AI
  // dropdown) kept the "valuation details still coming" note up for
  // minutes after the page itself was complete. Each source now has a
  // budget and the stage itself caps at 60s. A cut-off source keeps
  // running in the background and still fills its own cache, so the
  // next visit shows its block instantly — the load just stops
  // blocking on it.
  var settleWithin = function (p, ms) {
    return Promise.race([p, new Promise(function (resolve) { setTimeout(resolve, ms); })]);
  };
  var pFin = Promise.all([
    settleWithin(srcFinviz(), 30000), settleWithin(srcSurprise(), 15000),
    settleWithin(srcYearly(), 35000)
  ]).then(function () { stepDone('financials'); });
  var pBiz = Promise.all([
    settleWithin(srcRevPath(), 30000), settleWithin(srcAbout(), 30000),
    settleWithin(srcCeo(), 50000),
    settleWithin(srcBiz(), 70000), settleWithin(srcMoatTam(), 70000)
  ]).then(function () { stepDone('business'); });
  await settleWithin(Promise.all([pFin, pBiz]), 60000);
  deriveValues(d);
  d.partial = false;

  // --- derived values (transparent arithmetic on sourced numbers) ---
  function deriveValues(d) {
  if (!isNum(d.pctBelowHigh) && isNum(d.price) && isNum(d.high52) && d.high52 > 0) {
    d.pctBelowHigh = Math.max(0, (1 - d.price / d.high52) * 100);
  }
  if (!isNum(d.dayChangePct) && isNum(d.price) && isNum(d.prevClose) && d.prevClose > 0) {
    d.dayChangePct = (d.price / d.prevClose - 1) * 100;
  }
  // EPS growth: next fiscal year vs this fiscal year (consensus,
  // fiscal-year over fiscal-year). Deliberately NOT vs trailing TTM:
  // a trailing window straddling weak reported quarters distorts the
  // base and inflates the figure (Justin's call, 2026-10-25).
  var nextFY = (d.epsForecasts && d.epsForecasts[0]) || null;
  var f1 = (d.epsForecasts && d.epsForecasts[1]) || null;
  if (nextFY && f1 && isNum(nextFY.eps) && isNum(f1.eps) && nextFY.eps > 0) {
    d.epsGrowthNextY = (f1.eps / nextFY.eps - 1) * 100;
  } else if (isNum(d.epsNextY) && isNum(d.epsThisY) && d.epsThisY > 0) {
    d.epsGrowthNextY = (d.epsNextY / d.epsThisY - 1) * 100;
  } else {
    d.epsGrowthNextY = null;
  }
  // Forward P/E (precedence set 2026-11-29): when a Nasdaq forecast
  // path exists, forward P/E is ALWAYS price / the path's next full
  // fiscal year (labelled calc.) -- the same source as the EPS
  // growth factor above and the Projection Builder, so every
  // forward number in the app ties out. Finviz's published cell
  // (d.forwardPEFv) is the fallback when there is no path; its own
  // EPS-next-Y figure is the last resort.
  if (isNum(d.price)) {
    var pathEps = (f1 && isNum(f1.eps)) ? f1.eps : (nextFY && isNum(nextFY.eps) ? nextFY.eps : null);
    if (isNum(pathEps) && pathEps > 0) { d.forwardPE = d.price / pathEps; d.forwardPECalc = true; }
    else if (!isNum(d.forwardPE) && isNum(d.forwardPEFv)) { d.forwardPE = d.forwardPEFv; d.forwardPECalc = false; }
    else if (!isNum(d.forwardPE) && isNum(d.epsNextY) && d.epsNextY > 0) { d.forwardPE = d.price / d.epsNextY; d.forwardPECalc = true; }
  }
  // PEG fallback: forward P/E / next-year EPS growth % (labelled calc.)
  if (!isNum(d.peg) && isNum(d.forwardPE) && isNum(d.epsGrowthNextY) && d.epsGrowthNextY > 0) {
    d.peg = d.forwardPE / d.epsGrowthNextY; d.pegCalc = true;
  }
  }
  d.fetchedAt = Date.now();
  d.route = FIRST_ROUTE;
  d.fromCache = false;
  if (!isNum(d.price) && !isNum(d.marketCap)) {
    throw new Error('Could not load data for "' + T + '" — the data routes may be busy. Check the ticker and try again in a moment.');
  }
  cache[T] = { ts: Date.now(), data: d };
  lsSet(CACHE_KEY, cache);
  stepDone('scoring');
  return d;
}

/* ============================== scoring ============================== */
/* Transparent rubric — every factor's points are shown to the user. */
/* The cheap-P/E trap, shared by the valuation score and the value
 * screen (so the page can never contradict itself): a single-digit
 * forward P/E on earnings that just exploded is usually peak
 * earnings, not a bargain. */
function cheapPeTrap(d) {
  return isNum(d.forwardPE) && d.forwardPE > 0 && d.forwardPE < 8 && isNum(d.epsGrowthTTM) && d.epsGrowthTTM > 200;
}

/* ====================== scoring weights ======================
 * The bands inside each factor never change — they are the
 * measuring stick. How much each factor COUNTS is the user's call:
 * scoreStock / riskScore take an optional weights argument. Omit it
 * for the user's weights; pass STD_W for the standard rubric (the
 * daily scans, the SWOT generators — anything shared or comparable
 * across users). Scores always renormalize over the weights of the
 * factors that have data, so any weight set still reads 0-100. */
var SCORE_WEIGHTS_KEY = 'sr_weights_v1';
var VAL_FACTOR_DEFS = [
  { name: 'Forward P/E', def: 25 },
  { name: 'PEG ratio', def: 20 },
  { name: 'Below 52-wk high', def: 15 },
  { name: 'Future EPS growth', def: 15 },
  { name: 'Profit margin', def: 10 },
  { name: 'Gross margin', def: 5 },
  { name: 'Debt / Equity', def: 10 }
];
var RISK_FACTOR_DEFS = [
  { name: 'Beta (volatility)', def: 10 },
  { name: 'Debt / Equity', def: 25 },
  { name: 'Profit margin', def: 20 },
  { name: 'Company size', def: 15 },
  { name: 'EPS trend, next yr', def: 20 },
  { name: 'Current ratio', def: 10 }
];
function stdWeights() {
  var v = {}, r = {};
  VAL_FACTOR_DEFS.forEach(function (f) { v[f.name] = f.def; });
  RISK_FACTOR_DEFS.forEach(function (f) { r[f.name] = f.def; });
  return { val: v, risk: r };
}
var STD_W = stdWeights();
var SCORE_PRESETS = {
  balanced: stdWeights(),
  deepvalue: {
    val: { 'Forward P/E': 35, 'PEG ratio': 25, 'Below 52-wk high': 20, 'Future EPS growth': 5, 'Profit margin': 5, 'Gross margin': 5, 'Debt / Equity': 5 },
    risk: { 'Beta (volatility)': 5, 'Debt / Equity': 30, 'Profit margin': 20, 'Company size': 10, 'EPS trend, next yr': 20, 'Current ratio': 15 }
  },
  safety: {
    val: { 'Forward P/E': 15, 'PEG ratio': 10, 'Below 52-wk high': 10, 'Future EPS growth': 10, 'Profit margin': 20, 'Gross margin': 10, 'Debt / Equity': 25 },
    risk: { 'Beta (volatility)': 15, 'Debt / Equity': 35, 'Profit margin': 20, 'Company size': 10, 'EPS trend, next yr': 5, 'Current ratio': 15 }
  },
  growth: {
    val: { 'Forward P/E': 10, 'PEG ratio': 20, 'Below 52-wk high': 10, 'Future EPS growth': 35, 'Profit margin': 10, 'Gross margin': 10, 'Debt / Equity': 5 },
    risk: { 'Beta (volatility)': 15, 'Debt / Equity': 10, 'Profit margin': 15, 'Company size': 5, 'EPS trend, next yr': 40, 'Current ratio': 15 }
  },
  /* Beta and company size switched off entirely: risk is judged
   * only on the balance sheet, profitability, earnings trend and
   * bill-paying ability (Justin's requirement, 2026-11-08). */
  fundamentals: {
    val: { 'Forward P/E': 20, 'PEG ratio': 15, 'Below 52-wk high': 10, 'Future EPS growth': 15, 'Profit margin': 20, 'Gross margin': 10, 'Debt / Equity': 10 },
    risk: { 'Beta (volatility)': 0, 'Debt / Equity': 40, 'Profit margin': 25, 'Company size': 0, 'EPS trend, next yr': 20, 'Current ratio': 15 }
  }
};
var SCORE_PRESET_LABELS = { balanced: 'Balanced', deepvalue: 'Deep Value', safety: 'Safety First', growth: 'Growth', fundamentals: 'Fundamentals Only' };
function getScoreWeights() {
  var stored = lsGet(SCORE_WEIGHTS_KEY, null);
  var out = stdWeights();
  if (stored) {
    ['val', 'risk'].forEach(function (side) {
      var defs = side === 'val' ? VAL_FACTOR_DEFS : RISK_FACTOR_DEFS;
      defs.forEach(function (f) {
        var v = stored[side] && stored[side][f.name];
        /* The growth factor was renamed ('EPS growth, next yr' ->
         * 'Future EPS growth', 2026-11-19): a weight saved under
         * the old name still applies. */
        if (!isNum(v) && side === 'val' && f.name === 'Future EPS growth') v = stored.val && stored.val['EPS growth, next yr'];
        if (isNum(v)) out[side][f.name] = Math.max(0, Math.min(60, v));
      });
    });
  }
  return out;
}
function setScoreWeights(w) { lsSet(SCORE_WEIGHTS_KEY, w); }
function weightsAreCustom() {
  return JSON.stringify(getScoreWeights()) !== JSON.stringify(STD_W);
}
function resolveWeights(w) { return w || getScoreWeights(); }
/* Rescale built factors from the standard rubric to the given
 * weights: each factor keeps the FRACTION of its max that it
 * earned, applied to the user's max for that factor. A weight of 0
 * switches the factor off — it stays visible, counts for nothing. */
function applyWeights(factors, map) {
  if (!map) return;
  factors.forEach(function (f) {
    var w = map[f.name];
    if (w == null || w === f.max) return;
    var frac = f.max > 0 ? f.pts / f.max : 0;
    f.pts = Math.round(frac * w * 10) / 10;
    f.math += w === 0
      ? ' \u2192 switched off by your scoring weights, so it counts for nothing'
      : ' \u2192 your weights count this factor as ' + f.pts + ' of ' + w + ' pts';
    f.max = w;
  });
}

/* Future EPS growth: the annualized EPS growth from today's
 * trailing EPS to the LAST analyst forecast year (Justin's call,
 * 2026-11-19). The old factor graded one step -- next fiscal year
 * vs this one -- which let a collapsed base year fake growth
 * (HNST: FY27 +100% off FY26's $0.06, while the path ran $0.70 ->
 * $0.20). Guards: needs trailing EPS > 0 and at least 2 forecast
 * years; a path ending in losses returns -100. Null when it can't
 * be computed -- the factor then falls back to next-year growth. */
function epsPathGrowth(d) {
  if (!d || !isNum(d.epsTTM) || d.epsTTM <= 0) return null;
  var fc = (d.epsForecasts || []).filter(function (f) { return f && isNum(f.eps); }).slice(0, 4);
  if (fc.length < 2) return null;
  var last = fc[fc.length - 1].eps;
  if (!(last > 0)) return -100;
  return (Math.pow(last / d.epsTTM, 1 / fc.length) - 1) * 100;
}

function scoreStock(d, w) {
  var factors = [];
  /* pick(): first matching band wins. 'le' tables ascend (v <= limit);
   * 'ge' tables descend (v >= limit, or v > limit on a 'gt' row).
   * Returns the points AND which band matched, so the UI can show
   * the exact math behind every factor's points. mathFor() renders
   * that band as a sentence from the same table -- the words can
   * never drift from the numbers. */
  function pick(v, bands, ge) {
    for (var i = 0; i < bands.length; i++) {
      var hit = bands[i][2] === 'gt' ? v > bands[i][0] : (ge ? v >= bands[i][0] : v <= bands[i][0]);
      if (hit) return { pts: bands[i][1], idx: i };
    }
    return { pts: bands[bands.length - 1][1], idx: bands.length - 1 };
  }
  function limFmt(x) { return String(Math.round(x * 100) / 100); }
  function rangeFor(bands, idx, ge, fmtL) {
    fmtL = fmtL || limFmt;
    var L = bands[idx][0], P = idx > 0 ? bands[idx - 1][0] : null, range;
    /* Plain words, no jargon (Justin's call, 2026-11-01): users do
     * not know what a "band" is, so the math reads as a sentence. */
    if (!ge) {
      if (idx === 0) range = fmtL(L) + ' or less';
      else if (!isFinite(L)) range = 'more than ' + fmtL(P);
      else range = 'more than ' + fmtL(P) + ', up to ' + fmtL(L);
    } else {
      var excl = bands[idx][2] === 'gt', pExcl = idx > 0 && bands[idx - 1][2] === 'gt';
      if (idx === 0) range = excl ? 'more than ' + fmtL(L) : fmtL(L) + ' or more';
      else if (!isFinite(L)) range = pExcl ? fmtL(P) + ' or less' : 'under ' + fmtL(P);
      else range = (excl ? 'more than ' + fmtL(L) : fmtL(L) + ' or more') + (pExcl ? ', up to ' : ', under ') + fmtL(P);
    }
    return range;
  }
  function mathFor(display, bands, idx, ge, max, fmtL) {
    return display + ' \u2192 ' + rangeFor(bands, idx, ge, fmtL) + ' \u2192 ' + bands[idx][1] + ' of ' + max + ' pts';
  }
  function add(name, value, display, max, pk, note, bands, ge, fmtL) {
    /* sMath is the same sentence in safety points (max - pts): the
     * UI shows Safety since 2026-11-20, so the factor table's math
     * has to speak safety too. */
    factors.push({ name: name, value: value, display: display, max: max, pts: pk.pts, note: note || '', math: mathFor(display, bands, pk.idx, ge, max, fmtL), sMath: display + ' \u2192 ' + rangeFor(bands, pk.idx, ge, fmtL) + ' \u2192 ' + (max - pk.pts) + ' of ' + max + ' safety pts' });
  }
  function pctL(x) { return limFmt(x) + '%'; }
  if (isNum(d.forwardPE) && d.forwardPE > 0) {
    var bFpe = [[6, 25], [8, 22], [10, 19], [13, 15], [18, 11], [25, 7], [35, 3], [Infinity, 0]];
    add('Forward P/E', d.forwardPE, fmtNum(d.forwardPE, 2) + (d.forwardPECalc ? ' (calc.)' : ''), 25,
      pick(d.forwardPE, bFpe, false), 'Cheaper earnings = more points', bFpe, false);
  }
  if (isNum(d.peg) && d.peg > 0) {
    var bPeg = [[0.3, 20], [0.5, 18], [0.75, 15], [1, 12], [1.5, 8], [2, 4], [Infinity, 0]];
    add('PEG ratio', d.peg, fmtNum(d.peg, 2) + (d.pegCalc ? ' (calc.)' : ''), 20,
      pick(d.peg, bPeg, false), 'Price vs growth \u2014 under 0.75 is rare air', bPeg, false);
  }
  if (isNum(d.pctBelowHigh)) {
    var bBh = [[40, 15], [30, 13], [25, 11], [15, 8], [5, 4], [-Infinity, 1]];
    add('Below 52-wk high', d.pctBelowHigh, fmtNum(d.pctBelowHigh, 1) + '%', 15,
      pick(d.pctBelowHigh, bBh, true), 'Bigger discount to the high = more points', bBh, true, pctL);
  }
  var pathG = epsPathGrowth(d);
  var grVal = isNum(pathG) ? pathG : d.epsGrowthNextY;
  if (isNum(grVal)) {
    var bGr = [[50, 15], [25, 13], [15, 10], [8, 7], [0, 3], [-Infinity, 0]];
    add('Future EPS growth', grVal, fmtPct(grVal), 15,
      pick(grVal, bGr, true), isNum(pathG)
        ? 'EPS growth per year, trailing EPS to the last forecast year'
        : 'Consensus EPS, next fiscal year vs this fiscal year', bGr, true, pctL);
  }
  if (isNum(d.profitMargin)) {
    var bPm = [[25, 10], [15, 8], [10, 6], [5, 4], [0, 2, 'gt'], [-Infinity, 0]];
    add('Profit margin', d.profitMargin, fmtNum(d.profitMargin, 1) + '%', 10,
      pick(d.profitMargin, bPm, true), 'Net margin, trailing', bPm, true, pctL);
  }
  if (isNum(d.grossMargin)) {
    var bGm = [[60, 5], [45, 4], [30, 3], [15, 1], [-Infinity, 0]];
    add('Gross margin', d.grossMargin, fmtNum(d.grossMargin, 1) + '%', 5,
      pick(d.grossMargin, bGm, true), 'Pricing power proxy', bGm, true, pctL);
  }
  if (isNum(d.debtEq)) {
    var bDe = [[0.1, 10], [0.4, 8], [0.8, 6], [1.5, 3], [3, 1], [Infinity, 0]];
    add('Debt / Equity', d.debtEq, fmtNum(d.debtEq, 2), 10,
      pick(d.debtEq, bDe, false), 'Lower leverage = more points', bDe, false);
  }
  // Cyclical overlays (Justin's spec, 2026-11-01). Cheap-P/E trap:
  // Forward P/E under 8 with TTM EPS growth over 200% means the
  // multiple is printed on peak earnings, so the Forward P/E and PEG
  // factors earn at most half their max. The trap stands on its own
  // two conditions (it is also the scan's cheap rule, applied to
  // every scanned stock); the verdict cap below stays gated on
  // severity >= 0.5.
  var cyc = cyclicalSeverity(d);
  var trap = cheapPeTrap(d);
  if (trap) {
    factors.forEach(function (f) {
      if (f.name === 'Forward P/E' || f.name === 'PEG ratio') {
        var capPts = f.max / 2;
        if (f.pts > capPts) { f.pts = capPts; f.note += ' \u2014 capped at half: cheap-P/E trap (peak earnings)'; f.math += ' \u2192 capped at half by the cheap-P/E trap (forward P/E under 8, EPS up over 200% in a year) \u2192 ' + capPts + ' pts'; }
      }
    });
  }
  applyWeights(factors, resolveWeights(w).val);
  var got = factors.reduce(function (s, f) { return s + f.pts; }, 0);
  var maxAvailable = factors.reduce(function (s, f) { return s + f.max; }, 0);
  var score = maxAvailable > 0 ? Math.round(got / maxAvailable * 100) : null;
  var verdict = null;
  if (score != null) verdict = score >= 70 ? 'Undervalued' : score >= 45 ? 'Fairly valued' : 'Overpriced';
  var rawScore = score, cycCapped = false;
  if (score != null && cyc.severity >= 0.5 && score > 70) {
    score = 70; verdict = 'Value (cyclical peak risk)'; cycCapped = true;
  }
  return { factors: factors, got: got, maxAvailable: maxAvailable, score: score, verdict: verdict, rawScore: rawScore, cycCapped: cycCapped, trap: trap, severity: cyc.severity };
}

/* Risk score: the mirror image of the valuation score. Same 0-100
 * scale and same normalize-over-available-factors rule, but the points
 * measure danger, not cheapness — higher = riskier. Factors: how hard
 * the stock swings (beta), how much debt it carries (debt/equity),
 * whether it earns money (profit margin), how big it is (market cap),
 * whether earnings are heading down (next-year EPS trend), and whether
 * it can pay its near-term bills (current ratio). */
/* Parse the StockAnalysis forecast page's annual table into a revenue
 * path: [{label:'FY2027', rev:<dollars>, est:<bool>}] ascending by year.
 * Values there use B/M suffixes ('20.25B'); 'Upgrade' cells are the
 * site's paywall and are skipped. A year counts as estimated when its
 * period-end date is still in the future. */
function parseBMV(s) {
  if (s == null) return null;
  var t = String(s).replace(/[$,]/g, '').trim();
  var m = t.match(/^(-?[\d.]+)\s*([BMTK])?$/i);
  if (!m) return null;
  var v = parseFloat(m[1]);
  if (!isFinite(v)) return null;
  var suf = (m[2] || '').toUpperCase();
  if (suf === 'B') v *= 1e9; else if (suf === 'M') v *= 1e6;
  else if (suf === 'T') v *= 1e12; else if (suf === 'K') v *= 1e3;
  return v;
}

function saTables(html) {
  var tables = [];
  var tRe = /<table[\s\S]*?<\/table>/gi, tm;
  while ((tm = tRe.exec(html))) {
    var rows = [];
    var rRe = /<tr[\s\S]*?<\/tr>/gi, rm;
    while ((rm = rRe.exec(tm[0]))) {
      var cells = [];
      var cRe = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi, cm;
      while ((cm = cRe.exec(rm[0]))) cells.push(cm[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim());
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

function parseSAForecast(html) {
  var out = [];
  saTables(html).forEach(function (rows) {
    var fyRow = null, revRow = null, endRow = null;
    rows.forEach(function (r) {
      if (r[0] === 'Fiscal Year') fyRow = r;
      else if (r[0] === 'Revenue' && !revRow) revRow = r;
      else if (r[0] === 'Period Ending') endRow = r;
    });
    if (!fyRow || !revRow) return;
    var now = Date.now();
    for (var i = 1; i < fyRow.length; i++) {
      var rev = parseBMV(revRow[i]);
      if (!isNum(rev) || rev <= 0) continue;
      var end = endRow ? Date.parse(endRow[i]) : NaN;
      out.push({ label: fyRow[i].replace(/\s+/g, ' '), rev: rev, est: isNum(end) ? end > now : false });
    }
  });
  out.sort(function (a, b) { return a.label.localeCompare(b.label); });
  return out;
}

/* Company description: the "About" paragraph on the StockAnalysis main
 * page, trimmed to what a reader needs (Justin's rule, 2026-10-30):
 * sentence 1 always (it carries the business), sentence 2 only when
 * the pair stays under ~320 chars. Abbreviations are protected so the
 * splitter never cuts inside "Inc." or "U.S.". */
var ABOUT_ABBR = ['Inc.', 'Corp.', 'Co.', 'Ltd.', 'U.S.', 'No.', 'St.', 'e.g.', 'i.e.', 'Dr.'];
function aboutGuard(t, un) {
  ABOUT_ABBR.forEach(function (a, i) {
    var g = a.slice(0, -1) + '\u0001' + i + '\u0002';
    t = un ? t.split(g).join(a) : t.split(a).join(g);
  });
  return t;
}
function aboutTrim(text) {
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  var parts = aboutGuard(t, false).split(/(?<=[.!?])\s+(?=[A-Z0-9"\u201c])/).map(function (p) {
    return aboutGuard(p, true);
  }).filter(Boolean);
  if (!parts.length) return '';
  var s1 = parts[0];
  if (parts.length > 1 && (s1 + ' ' + parts[1]).length <= 320) return s1 + ' ' + parts[1];
  if (s1.length > 340) {
    var cut = s1.slice(0, 340);
    var at = Math.max(cut.lastIndexOf('; '), cut.lastIndexOf(', '));
    if (at > 120) return cut.slice(0, at) + ' \u2026';
    return cut.slice(0, cut.lastIndexOf(' ')) + '\u2026';
  }
  return s1;
}
function parseSACeo(html) {
  if (!html) return '';
  var text = String(html);
  var m = text.match(/>CEO<\/td>\s*<td[^>]*>([^<]+)</);
  if (m) return m[1].replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").trim();
  /* Some pages (Netflix) have no profile CEO row; their executives
   * table pairs a name cell with a title cell instead. Collect every
   * top-level chief-executive title (co-CEOs included), skipping
   * divisional "Chief Executive Officer of ..." rows. */
  var names = [];
  var re = /<td[^>]*>([^<]+)<\/td>\s*<td[^>]*>([^<]+)<\/td>/g, mm;
  while ((mm = re.exec(text)) !== null) {
    var title = mm[2].replace(/\s+/g, ' ').trim();
    if (/^(Co-)?Chief Executive Officer\b/.test(title) && title.indexOf(' Officer of ') === -1) {
      var nm = mm[1].replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
      if (nm && names.indexOf(nm) === -1) names.push(nm);
    }
  }
  return names.slice(0, 2).join(' & ');
}
var CEO_MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
var CEO_MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function ceoCleanLead(lead) {
  return String(lead || '')
    .replace(/\((?:[^()]*?(?:born|pronunciation)[^()]*?)\)/gi, '')
    .replace(/\s+([,.;])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
function ceoSinceFrom(clean, strict) {
  var M = '(January|February|March|April|May|June|July|August|September|October|November|December)';
  var pats = [
    new RegExp('succeeding [^.;]+? in (?:' + M + ' (?:\\d{1,2}, )?)?(\\d{4}) as (?:CEO|chief executive)', 'i'),
    new RegExp('(?:became|appointed|named) [^.;]{0,70}?(?:CEO|chief executive)[^.;]{0,40}? in (?:' + M + ' (?:\\d{1,2}, )?)?(\\d{4})', 'i'),
    new RegExp('(?:CEO|chief executive)[^.;]{0,70}? since (?:' + M + ' (?:\\d{1,2}, )?)?(\\d{4})', 'i'),
    new RegExp('has been [^.;]{0,60}? since (?:' + M + ' (?:\\d{1,2}, )?)?(\\d{4})', 'i'),
    new RegExp('since (?:' + M + ' (?:\\d{1,2}, )?)?(\\d{4})', 'i')
  ];
  var use = strict ? pats.slice(0, 3) : pats;
  for (var i = 0; i < use.length; i++) {
    var m = clean.match(use[i]);
    if (m) {
      var y = parseInt(m[2], 10);
      if (y >= 1950 && y <= new Date().getFullYear()) {
        return { y: y, m: (m[1] && CEO_MONTHS[m[1].toLowerCase()] !== undefined) ? CEO_MONTHS[m[1].toLowerCase()] : null };
      }
    }
  }
  return null;
}
function ceoBioFromLead(clean) {
  var guarded = aboutGuard(clean, false).replace(/(\b[A-Z])\./g, '$1\u0003');
  var parts = guarded.split(/(?<=[.!?])\s+(?=[A-Z0-9\u201c"])/).map(function (p) {
    return aboutGuard(p.split('\u0003').join('.'), true);
  }).filter(Boolean);
  var KEYS = ['joined', 'co-found', 'founded', 'became', 'appoint', 'succeed', 'previous', 'served', 'oversaw', 'credited', 'senior vice', 'executive vice', 'president', 'chairman', 'worked', 'engineer', 'led the', 'ran the'];
  var picked = [];
  for (var i = 0; i < parts.length && picked.length < 2; i++) {
    var low = ' ' + parts[i].toLowerCase() + ' ';
    var score = 0;
    KEYS.forEach(function (k) { if (low.indexOf(k) !== -1) score++; });
    if (score >= 1 && (picked.join(' ') + ' ' + parts[i]).length <= 340) picked.push(parts[i]);
  }
  if (!picked.length) return aboutTrim(clean);
  var bio = picked.join(' ');
  if (bio.length > 340) {
    var cut = bio.slice(0, 340);
    var at = Math.max(cut.lastIndexOf('; '), cut.lastIndexOf(', '));
    bio = (at > 120 ? cut.slice(0, at) : cut.slice(0, cut.lastIndexOf(' '))) + ' \u2026';
  }
  return bio;
}
/* Wikipedia lookups for the CEO bio. Two traps, both hit live
 * (2026-11-07, NVDA): (1) the company-qualified search can rank
 * the COMPANY's own article first — "Jen-Hsun Huang NVIDIA Corp"
 * returns the Nvidia article, whose lead fails the CEO check —
 * so fall back to the bare CEO name; (2) trusting a single search
 * hit is fragile, so scan the top few results for a lead that
 * actually talks about a CEO. */
function ceoWikiQueries(name, company) {
  var qs = [];
  if (company && name) qs.push(name + ' ' + company);
  if (name) qs.push(name);
  return qs;
}
function ceoNameScore(page, name) {
  if (!page) return 0;
  var parts = String(name || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return 0;
  var first = parts[0], last = parts[parts.length - 1];
  var title = String(page.title || '').toLowerCase();
  var lead = String(page.extract || '').toLowerCase();
  if (title === parts.join(' ')) return 4;
  var head = lead.slice(0, 300);
  if (head.indexOf(last) !== -1 && head.indexOf(first) !== -1) return 3;
  if (title.indexOf(last) !== -1) return 2;
  if (lead.slice(0, 600).indexOf(last) !== -1) return 1;
  return 0;
}
function ceoPickPage(pages, name) {
  var arr = Object.keys(pages || {}).map(function (k) { return pages[k]; });
  arr.sort(function (a, b) { return (a.index || 99) - (b.index || 99); });
  var passing = [];
  for (var i = 0; i < arr.length; i++) {
    var ex = arr[i].extract || '';
    if (/chief executive|\bCEO\b/.test(ex.slice(0, 600))) passing.push(arr[i]);
  }
  if (!passing.length) return null;
  /* A search for the new CEO also surfaces the predecessor's article
   * (Tim Cook outranks John Ternus) — prefer the hit that is actually
   * about this person whenever one clearly is. */
  var best = null, bestScore = -1;
  passing.forEach(function (p) { var sc = ceoNameScore(p, name); if (sc > bestScore) { bestScore = sc; best = p; } });
  if (bestScore >= 2) return best;
  return passing[0];
}
function ceoPickLead(pages, name) {
  var p = ceoPickPage(pages, name);
  return p ? (p.extract || '') : '';
}

/* Body-text founder test for the deep pass: the person's surname
 * tied to a founding verb inside one sentence ("Foroughi
 * co-founded AppLovin"). */
function ceoBodyFounder(clean, name) {
  var parts = String(name || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return false;
  var surname = parts[parts.length - 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(surname + '[^.;]{0,60}?(co-)?found', 'i').test(clean) ||
    new RegExp('(co-)?found[a-z]*[^.;]{0,40}?' + surname, 'i').test(clean);
}
function ceoFacts(lead, foundedYear) {
  var clean = ceoCleanLead(lead);
  var founder = /co-?found/i.test(clean) || /founded (?:the |a )?company/i.test(clean);
  var since = ceoSinceFrom(clean);
  if (!since && founder && foundedYear) since = { y: foundedYear, m: null };
  return { since: since, founder: founder, bio: ceoBioFromLead(clean) };
}
function ceoStartFromBars(bars, since) {
  var target = Date.UTC(since.y, since.m || 0, 1) / 1000;
  var pick = null;
  for (var i = 0; i < bars.length; i++) { if (bars[i].ts + 32 * 86400 > target) { pick = bars[i]; break; } }
  if (!pick) return null;
  var label;
  if (pick.ts > target + 32 * 86400) {
    var bd = new Date(pick.ts * 1000);
    label = CEO_MON_SHORT[bd.getUTCMonth()] + ' ' + bd.getUTCFullYear();
  } else if (since.m != null) label = CEO_MON_SHORT[since.m] + ' ' + since.y;
  else label = String(since.y);
  return { close: pick.c, label: label, ts: pick.ts };
}

/* Yahoo monthly bars -> the CEO-era start close/label/date. */
async function ceoPerfFor(T, since) {
  try {
    var cj = await relayFetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(T) + '?range=max&interval=1mo', {
      timeout: 20000,
      validate: function (t) { return t.indexOf('"chart"') !== -1; }
    });
    var res = JSON.parse(cj).chart.result[0];
    var tsArr = res.timestamp || [];
    var closes = (((res.indicators || {}).quote || [])[0] || {}).close || [];
    var bars = [];
    for (var bi = 0; bi < tsArr.length; bi++) { if (isNum(closes[bi]) && closes[bi] > 0) bars.push({ ts: tsArr[bi], c: closes[bi] }); }
    var sb = ceoStartFromBars(bars, since);
    return sb ? { sc: sb.close, sl: sb.label, st: sb.ts } : null;
  } catch (e) { return null; }
}

/* Tenure fallback when the Wikipedia lead never states a start date
 * (John Furner, Mark Widmar): the company's Wikidata item carries a
 * chief-executive (P169) statement whose start-time qualifier is the
 * appointment date. The statement's person label must match the
 * CEO's surname, so a stale item naming the predecessor is ignored. */
async function ceoSinceFromWikidata(companyName, ceoName) {
  try {
    if (!companyName || !ceoName) return null;
    var wurl = 'https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=1&prop=pageprops&ppprop=wikibase_item&gsrsearch=' + encodeURIComponent(companyName);
    var wj = await relayFetch(wurl, { timeout: 20000, validate: function (t) { return t.indexOf('wikibase_item') !== -1; } });
    var pages = ((JSON.parse(wj).query || {}).pages) || {};
    var qid = null;
    Object.keys(pages).forEach(function (k) { if (pages[k].pageprops && pages[k].pageprops.wikibase_item) qid = pages[k].pageprops.wikibase_item; });
    if (!qid) return null;
    var curl = 'https://www.wikidata.org/w/api.php?action=wbgetclaims&format=json&entity=' + qid + '&property=P169';
    var cj = await relayFetch(curl, { timeout: 20000, validate: function (t) { return t.indexOf('P169') !== -1; } });
    var claims = ((JSON.parse(cj).claims || {}).P169) || [];
    var cands = [];
    claims.forEach(function (cl) {
      var snak = cl.mainsnak;
      if (!snak || !snak.datavalue || !snak.datavalue.value || !snak.datavalue.value.id) return;
      var quals = cl.qualifiers || {};
      function qTime(prop) {
        var q = quals[prop] && quals[prop][0];
        return (q && q.datavalue && q.datavalue.value && q.datavalue.value.time) || null;
      }
      cands.push({ pid: snak.datavalue.value.id, start: qTime('P580'), ended: !!qTime('P582') });
    });
    if (!cands.length) return null;
    var ids = cands.map(function (c) { return c.pid; }).join('|');
    var ej = await relayFetch('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels&languages=en&ids=' + ids, { timeout: 20000, validate: function (t) { return t.indexOf('"labels"') !== -1; } });
    var ents = (JSON.parse(ej).entities) || {};
    var surname = String(ceoName).toLowerCase().split(/\s+/).pop();
    var mine = cands.filter(function (c) {
      var e = ents[c.pid];
      var lab = e && e.labels && e.labels.en && e.labels.en.value;
      return lab && lab.toLowerCase().indexOf(surname) !== -1 && c.start;
    });
    if (!mine.length) return null;
    var active = mine.filter(function (c) { return !c.ended; });
    var pool = active.length ? active : mine;
    pool.sort(function (a, b) { return a.start < b.start ? 1 : -1; });
    var mm = /^\+(\d{4})-(\d{2})/.exec(pool[0].start);
    if (!mm) return null;
    var mon = parseInt(mm[2], 10);
    return { y: parseInt(mm[1], 10), m: (mon >= 1 && mon <= 12) ? mon - 1 : null };
  } catch (e) { return null; }
}
var CEO_DB_URL = 'https://api.mispricedstocks.app/ceo-db';
async function ceoDbFetch(T) {
  try {
    var r = await fetch(CEO_DB_URL + '?t=' + encodeURIComponent(T));
    var jj = await r.json();
    return (jj && jj.ok && jj.rec) ? jj.rec : null;
  } catch (e) { return null; }
}
function ceoCacheGet(key) {
  try {
    var all = JSON.parse(localStorage.getItem('sr_ceo_v4') || '{}');
    var e = all[key];
    /* An all-empty entry is a cached failure from the old build —
     * treat it as a miss so the lookup retries instead of waiting
     * out the TTL. */
    if (e && (Date.now() - e.ts) < 30 * 864e5 && (e.since || e.bio || e.sc || e.pr || (e.edu && e.edu.length))) return e;
  } catch (err) {}
  return null;
}
function ceoCacheSet(key, e) {
  try {
    var all = JSON.parse(localStorage.getItem('sr_ceo_v4') || '{}');
    all[key] = e;
    localStorage.setItem('sr_ceo_v4', JSON.stringify(all));
  } catch (err) {}
}
/* Latest-year revenue share per business segment, from the 10-K
 * segment data (fetchSegmentsApp). Accounting leftover rows
 * (Corporate & other / balance rows) are not businesses, so they
 * are skipped; whatever they held lands in "Everything else". */
function segShares(seg) {
  if (!seg || !seg.ok || !seg.revenue || !seg.years || !seg.years.length) return [];
  var li = seg.years.length - 1;
  var total = seg.total && seg.total.rev ? seg.total.rev[li] : null;
  if (!isNum(total) || total <= 0) return [];
  var rows = [];
  (seg.segments || []).forEach(function (sg) {
    if (sg.balance || sg.corporate || /corporate/i.test(sg.name || '')) return;
    var v = sg.rev ? sg.rev[li] : null;
    if (!isNum(v) || v <= 0) return;
    var pct = v / total * 100;
    if (pct < 2) return;
    var row = { name: sg.name, pct: pct };
    /* Depth from the same filings (2026-11-07): the segment's own
     * profit margin where the 10-K splits profit, and how its share
     * of revenue has shifted vs ~3 years earlier. */
    var op = sg.op ? sg.op[li] : null;
    if (isNum(op)) row.margin = op / v * 100;
    var ei = li >= 3 ? li - 3 : 0;
    var totPrev = seg.total && seg.total.rev ? seg.total.rev[ei] : null;
    var vPrev = sg.rev ? sg.rev[ei] : null;
    if (ei !== li && isNum(totPrev) && totPrev > 0 && isNum(vPrev)) {
      var pctPrev = vPrev / totPrev * 100;
      if (Math.abs(pct - pctPrev) >= 3) { row.pctPrev = pctPrev; row.yearPrev = seg.years[ei]; }
    }
    rows.push(row);
  });
  rows.sort(function (a, b) { return b.pct - a.pct; });
  rows = rows.slice(0, 5);
  if (rows.length < 2) return [];
  var sum = rows.reduce(function (a, r) { return a + r.pct; }, 0);
  if (sum < 97) rows.push({ name: 'Everything else', pct: 100 - sum });
  return rows;
}

/* "How it makes money" (Justin's ask, 2026-11-07): one plain-English
 * sentence (AI-written from the company's public description and
 * filings, numbers-free by construction) over the real revenue
 * split from its 10-K segments. Renders only when at least one of
 * the two exists — never a guessed split. */
function bizInnerHtml(d) {
  if (!d) return '';
  var segs = d.bizSegs || [];
  if (!d.bizLine && segs.length < 2) return '';
  var inner = '';
  if (d.bizLine) inner += '<p class="biz-line">' + esc(d.bizLine) + '</p>';
  if (segs.length >= 2) {
    inner += segs.map(function (sg) {
      var mgn = (isNum(sg.margin) && sg.margin >= -50 && sg.margin <= 100)
        ? '<span class="biz-mgn"> \u00b7 ' + fmtNum(sg.margin, 0) + '% margin</span>' : '';
      return '<div class="biz-row"><div class="biz-row-top"><span>' + esc(sg.name) + '</span><span><span class="gold-text">' + fmtNum(sg.pct, 0) + '%</span>' + mgn + '</span></div>' +
        '<div class="biz-bar"><div style="width:' + Math.max(2, Math.min(100, sg.pct)).toFixed(0) + '%"></div></div></div>';
    }).join('');
    var top = segs[0];
    if (top && isNum(top.pctPrev)) {
      inner += '<p class="fineprint">' + esc(top.name) + ' was ' + fmtNum(top.pctPrev, 0) + '% of revenue in ' + top.yearPrev + ' \u2014 now ' + fmtNum(top.pct, 0) + '%.</p>';
    }
    inner += '<p class="fineprint">Share of revenue, latest fiscal year (company filings).</p>';
  }
  return inner;
}
/* Moat verdict from the app's own numbers (2026-11-15; floors made
 * ABSOLUTE 2026-11-16 at Justin's correction): the old rule measured
 * the worst year against the average, so NVDA (68% average, 57%
 * floor) read its floor as a crack and landed on Narrow. A floor is
 * judged against a fixed bar instead: a company whose WEAKEST recent
 * year still held a 40%+ gross margin has pricing power whatever its
 * average does. The AI names the moat's source; this checks whether
 * the numbers back one up. Needs 3+ years of gross margins, else no
 * verdict (the section then shows the AI read alone, or nothing). */
function moatVerdict(d) {
  var yrs = (d.yearly || []).filter(function (y) { return isNum(y.gm); });
  if (yrs.length < 3) return null;
  var last = yrs.slice(-5);
  var gmAvg = last.reduce(function (a, y) { return a + y.gm; }, 0) / last.length;
  var gmMin = Math.min.apply(null, last.map(function (y) { return y.gm; }));
  var roe = isNum(d.roe) ? d.roe : null;
  var label;
  if (gmAvg >= 45 && gmMin >= 40 && (roe === null || roe >= 15)) label = 'Wide moat';
  else if (gmAvg >= 30 && gmMin >= 25 && (roe === null || roe >= 10)) label = 'Narrow moat';
  else label = 'No clear moat';
  var lines = [];
  var gmLine = 'Gross margin averaged ' + fmtNum(gmAvg, 0) + '% over the last ' + last.length + ' years';
  if (gmMin >= 40) gmLine += ', and even the weakest year held ' + fmtNum(gmMin, 0) + '%';
  else if (gmMin >= gmAvg - 10) gmLine += ', never dropping below ' + fmtNum(gmMin, 0) + '%';
  else gmLine += ', but fell as low as ' + fmtNum(gmMin, 0) + '%';
  lines.push(gmLine);
  if (roe !== null) lines.push('Return on equity ' + fmtNum(roe, 0) + '% over the last 12 months');
  var revs = (d.yearly || []).filter(function (y) { return isNum(y.rev); }).slice(-6);
  if (revs.length >= 3) {
    var up = 0;
    for (var i = 1; i < revs.length; i++) if (revs[i].rev > revs[i - 1].rev) up++;
    lines.push('Revenue grew in ' + up + ' of the last ' + (revs.length - 1) + ' years');
  }
  return { label: label, lines: lines };
}
function moatBlockHtml(d) {
  var v = moatVerdict(d);
  var ai = d.moat || null;
  if (!v && !ai) return '';
  var inner = '';
  if (ai && ai.types && ai.types.length) {
    inner += '<div class="moat-chips">' + ai.types.map(function (t) { return '<span class="moat-chip">' + esc(t) + '</span>'; }).join('') + '</div>';
  }
  if (ai && ai.text) inner += '<p class="biz-line">' + esc(ai.text) + '</p>';
  if (v) {
    inner += '<p class="moat-verdict">What the numbers say: <b>' + esc(v.label) + '</b></p>';
    inner += v.lines.map(function (l) { return '<p class="moat-line">' + esc(l) + '</p>'; }).join('');
  }
  if (!inner) return '';
  return '<button type="button" class="ceo-toggle" data-moattoggle aria-expanded="false"><span class="earn-line ceo-line">Moat</span><span class="ceo-chev">▾</span></button>' +
    '<div class="ceo-body moat-body" hidden>' + inner + '</div>';
}
/* Competitors (2026-11-15; classification corrected 2026-11-16):
 * the scan universe's same-industry names are only a CANDIDATE pool
 * -- the bucket mixes in suppliers, licensors and adjacent product
 * categories (NVDA's raw list carried its foundry, its memory
 * suppliers and an IP licensor). The Worker's /comp filter keeps
 * only companies that sell the same type of product; its verdict
 * rides on d.compKeep, and without it the section stays hidden
 * rather than show a wrong list. Biggest first by market cap; sizes
 * are as of the last scan. */
function compCandidates(d) {
  var ds = null;
  try { ds = getScanData(); } catch (e) {}
  if (!ds || !ds.recs) return [];
  var self = ds.recs[d.ticker];
  if (!self || !self.industry) return [];
  var out = [];
  Object.keys(ds.recs).forEach(function (t) {
    var r = ds.recs[t];
    if (t !== d.ticker && r && r.industry === self.industry && isNum(r.marketCap)) {
      out.push({ t: t, name: r.name || t, marketCap: r.marketCap, forwardPE: r.forwardPE });
    }
  });
  out.sort(function (a, b) { return b.marketCap - a.marketCap; });
  return out;
}
function compPeers(d) {
  if (!Array.isArray(d.compKeep) || !d.compKeep.length) return [];
  var keep = {};
  d.compKeep.forEach(function (t) { keep[t] = 1; });
  return compCandidates(d).filter(function (p) { return keep[p.t]; }).slice(0, 10);
}
function compBlockHtml(d) {
  var peers = compPeers(d);
  if (peers.length < 2) return '';
  var rows = peers.map(function (p) {
    return '<button type="button" class="comp-row" data-comp="' + esc(p.t) + '">' + logoTile(p.t, 'sm') +
      '<span class="comp-name">' + esc(p.name) + ' <span class="comp-tick">' + esc(p.t) + '</span></span>' +
      '<span class="comp-nums">' + fmtCap(p.marketCap) + (isNum(p.forwardPE) && p.forwardPE > 0 ? ' · P/E ' + fmtNum(p.forwardPE, 1) : '') + '</span>' +
      '<span class="comp-chev">›</span></button>';
  }).join('');
  return '<button type="button" class="ceo-toggle" data-comptoggle aria-expanded="false"><span class="earn-line ceo-line">Competitors</span><span class="ceo-chev">▾</span></button>' +
    '<div class="ceo-body comp-body" hidden>' + rows +
    '<p class="fineprint">Companies that sell competing products — suppliers and partners are left out. Biggest first; sizes as of the last scan.</p></div>';
}
/* Similar stocks (Justin's ask, 2026-11-21, modelled on Robinhood's
 * "People also own" tiles): five tiles at the very bottom of the
 * scorecard, one per rival from the same compPeers list the
 * Competitors section uses. Each tile carries the stock's Overall
 * score instead of a price move. Scores resolve in layers so the
 * page never waits: the daily scan's checked map first (instant),
 * then this feature's own day-cache, then a quiet background score
 * (one stock at a time) that fills the tile when it lands and is
 * kept for the rest of the day. */
var SIM_SCORE_KEY = 'sr_simscore_v1';
function simScoreCache() { return lsGet(SIM_SCORE_KEY, {}); }
function simScoreKnown(T) {
  var chk = null;
  try { chk = scanCheckedScoreMap()[T]; } catch (e) {}
  if (chk && isNum(chk.score)) return chk.score;
  var c = simScoreCache()[T];
  if (c && c.day === scanTodayKey() && isNum(c.score)) return c.score;
  return null;
}
var simScorePending = {};
function simScoreCompute(T) {
  if (simScorePending[T]) return simScorePending[T];
  var p = (async function () {
    try {
      var d2 = await fetchStock(T);
      if (!d2) return null;
      var cg = overallCachedCagr(T, d2.price);
      var cagr = (cg && isNum(cg.cagr)) ? cg.cagr : null;
      /* No second fetch for the CAGR: d2 is already the full load,
       * and wlProjectCagr is the same pure math fetchWlProjCagr
       * runs after fetching the stock itself. */
      if (cagr === null) { try { cagr = wlProjectCagr(d2); } catch (e) {} }
      var sc = overallScore(d2, cagr);
      if (isNum(sc)) {
        var all = simScoreCache();
        all[T] = { score: sc, day: scanTodayKey() };
        lsSet(SIM_SCORE_KEY, all);
      }
      return sc;
    } catch (e) { return null; }
    finally { delete simScorePending[T]; }
  })();
  simScorePending[T] = p;
  return p;
}
function simScoreHtml(T, score) {
  if (isNum(score)) {
    var c = scoreRgb(score);
    return '<span class="sim-score" data-simscore="' + esc(T) + '"' + (c ? ' style="color:rgb(' + c.join(',') + ')"' : '') + '>' + score + '</span>';
  }
  return '<span class="sim-score sim-score-wait" data-simscore="' + esc(T) + '">\u2014</span>';
}
function similarTileHtml(p, score) {
  return '<button type="button" class="sim-tile" data-comp="' + esc(p.t) + '">' +
    '<span class="sim-name">' + esc(p.name) + '</span>' +
    '<span class="sim-bot"><span class="sim-tick">' + esc(p.t) + '</span>' +
    '<span class="sim-score-line">' + simScoreHtml(p.t, score) + '<span class="sim-score-lab">OVERALL</span></span></span></button>';
}
function similarSectionHtml(T) {
  return '<div data-similar="' + esc(T) + '"><div class="section-h">Similar <span class="gold-text">stocks</span></div>' +
    '<div class="status">Finding similar stocks\u2026</div></div>';
}
function paintSimScore(ownerT, T, score) {
  var box = document.querySelector('[data-similar="' + ownerT + '"]');
  if (!box || !lastStock || lastStock.ticker !== ownerT) return;
  var el = box.querySelector('[data-simscore="' + T + '"]');
  if (!el) return;
  var wrap = document.createElement('span');
  wrap.innerHTML = simScoreHtml(T, score);
  el.replaceWith(wrap.firstChild);
}
function loadSimilarStocks(d) {
  var box = document.querySelector('[data-similar="' + d.ticker + '"]');
  if (!box) return;
  /* compKeep is set by the fetch's slow stage; the fast-stage render
   * leaves the placeholder and the slow re-render calls us again. */
  if (!Array.isArray(d.compKeep)) return;
  var peers = compPeers(d).slice(0, 10);
  if (peers.length < 3) { box.style.display = 'none'; return; }
  var missing = [];
  var tiles = peers.map(function (p) {
    var sc = simScoreKnown(p.t);
    if (!isNum(sc)) missing.push(p.t);
    return similarTileHtml(p, sc);
  }).join('');
  box.innerHTML = '<div class="section-h">Similar <span class="gold-text">stocks</span></div>' +
    '<div class="sim-row">' + tiles + '</div>' +
    '<p class="fineprint">Overall scores \u2014 the daily checked ones where available; the rest are scored in the background and kept for the day.</p>';
  /* One at a time, so ten unscored rivals never pile onto the
   * relays at once; each tile fills as its score lands. */
  var ownerT = d.ticker;
  missing.reduce(function (chain, t) {
    return chain.then(function () {
      return simScoreCompute(t).then(function (sc) { if (isNum(sc)) paintSimScore(ownerT, t, sc); });
    });
  }, Promise.resolve());
}
/* TAM (2026-11-15): the Worker's AI market-size estimate paired
 * with the company's REAL revenue, so the headroom reads honestly.
 * The estimate is labeled as one everywhere it shows. */
function tamBlockHtml(d) {
  if (!d.tam || !isNum(d.tam.lo) || !isNum(d.tam.hi)) return '';
  var loD = d.tam.lo * 1e9, hiD = d.tam.hi * 1e9, mid = (loD + hiD) / 2;
  var inner = '<p class="tam-big">~' + fmtCap(loD) + ' – ' + fmtCap(hiD) + ' <span class="tam-per">a year</span></p>';
  if (d.tam.market) inner += '<p class="tam-market">' + esc(d.tam.market.charAt(0).toUpperCase() + d.tam.market.slice(1)) + '</p>';
  var yrs = (d.yearly || []).filter(function (y) { return isNum(y.rev); });
  if (yrs.length) {
    var revD = yrs[yrs.length - 1].rev * 1e6;
    var pct = revD / mid * 100;
    inner += '<p class="moat-line">Company revenue (last full year): ' + fmtCap(revD) + '</p>';
    if (pct >= 100) inner += '<p class="moat-line">That is already more than this market estimate covers — the estimate counts only part of what the company sells.</p>';
    else inner += '<p class="moat-line">About ' + (pct < 1 ? '<1' : fmtNum(pct, pct < 10 ? 1 : 0)) + '% of the middle of that range — the rest is room to grow into, or for rivals to take.</p>';
  }
  if (d.tam.basis) inner += '<p class="fineprint">' + esc(d.tam.basis) + '</p>';
  inner += '<p class="fineprint">Market size is an AI estimate, not a filed figure. Revenue is the company\'s actual reported sales.</p>';
  return '<button type="button" class="ceo-toggle" data-tamtoggle aria-expanded="false"><span class="earn-line ceo-line">Market size (TAM)</span><span class="ceo-chev">▾</span></button>' +
    '<div class="ceo-body tam-body" hidden>' + inner + '</div>';
}
function ceoHeadHtml(d) { return 'CEO · <b>' + esc(d.ceo) + '</b>'; }
function ceoInnerHtml(d) {
  var inner = '';
  var meta = [];
  if (d.ceoSince) meta.push('Since ' + (d.ceoSince.m != null ? CEO_MON_SHORT[d.ceoSince.m] + ' ' : '') + d.ceoSince.y);
  if (d.ceoFounder) meta.push('<span class="gold-text">Founder</span>');
  if (meta.length) inner += '<p class="ceo-meta">' + meta.join(' \u00b7 ') + '</p>';
  if (d.ceoBio) inner += '<p class="ceo-bio">' + esc(d.ceoBio) + '</p>';
  if (d.ceoEducation && d.ceoEducation.length) inner += '<p class="ceo-prev">Education \u00b7 ' + d.ceoEducation.map(function (x) { return esc(x); }).join(' \u00b7 ') + '</p>';
  if (d.ceoRoles && d.ceoRoles.length) inner += '<p class="ceo-prev">Career \u00b7 ' + d.ceoRoles.slice(0, 4).map(function (r) { return esc(r.org) + (r.from ? ' (' + r.from + '\u2013' + (r.to || '') + ')' : ''); }).join(' \u00b7 ') + '</p>';
  if (isNum(d.ceoStartClose) && d.ceoStartClose > 0 && isNum(d.price) && d.ceoStartLabel) {
    var pct = (d.price / d.ceoStartClose - 1) * 100;
    var ptxt = (pct >= 0 ? '+' : '') + (Math.abs(pct) >= 100 ? fmtNum(pct, 0) : fmtNum(pct, 1)) + '%';
    var cagrTxt = '';
    if (isNum(d.ceoStartTs)) {
      var yrs = (Date.now() / 1000 - d.ceoStartTs) / 31557600;
      if (yrs >= 1) {
        var cagr = (Math.pow(d.price / d.ceoStartClose, 1 / yrs) - 1) * 100;
        if (isFinite(cagr)) cagrTxt = ' \u00b7 ' + fmtPct(cagr) + ' CAGR';
      }
    }
    inner += '<p class="ceo-perf">Stock <span class="' + (pct >= 0 ? 'up' : 'down') + '">' + ptxt + '</span> since ' + esc(d.ceoStartLabel) + cagrTxt + '</p>';
  }
  if (d.ceoPrevRole) inner += '<p class="ceo-prev">Previously \u00b7 ' + esc(d.ceoPrevRole) + '</p>';
  if (d.ceoPrevGrowth) inner += '<p class="ceo-prev">Track record \u00b7 ' + esc(d.ceoPrevGrowth) + '</p>';
  return inner;
}
function ceoBlockHtml(d) {
  if (!d || !d.ceo) return '';
  var inner = ceoInnerHtml(d);
  if (!inner) return '<p class="earn-line ceo-line">' + ceoHeadHtml(d) + '</p>';
  return '<button type="button" class="ceo-toggle" data-ceotoggle aria-expanded="false"><span class="earn-line ceo-line">' + ceoHeadHtml(d) + '</span><span class="ceo-chev">\u25be</span></button>' +
    '<div class="ceo-body" hidden>' + inner + '</div>';
}

/* "More" (Justin's ask, 2026-11-07): on the scorecard, the CEO block,
 * How it makes money, and the next-earnings line live under ONE
 * dropdown named More, contents always expanded inside it. The
 * earnings line additionally appears OUTSIDE the dropdown when its
 * date is known for sure (earnEst false) — see renderScorecard. */
function moreLockHtml() {
  return '<div class="more-lock">' +
    '<div class="pro-lock-top"><span class="earn-line ceo-line">More</span><span class="pro-pill">PRO</span></div>' +
    '<p class="fineprint">CEO background, how it makes money, moat, competitors and market size \u2014 the full company picture.</p>' +
    '<button type="button" class="btn-ghost pro-unlock">Unlock with Pro</button></div>';
}
function moreBlockHtml(d) {
  if (!d) return '';
  /* More is a Pro feature (Justin's call, 2026-11-28): the CEO
   * background, How it makes money, Moat, Competitors and Market
   * size sit behind the same entitlement as the Deep Dive. Beta
   * members are regular tier (his call later that day) -- Pro is
   * by grant only, so most accounts see the lock. */
  if (!srPro()) return moreLockHtml();
  var secs = '';
  var earnSec = earnLineHtml(d);
  if (earnSec) secs += '<div class="more-sec">' + earnSec + '</div>';
  if (d.ceo) secs += '<div class="more-sec"><p class="earn-line ceo-line">' + ceoHeadHtml(d) + '</p>' + ceoInnerHtml(d) + '</div>';
  var bi = bizInnerHtml(d);
  if (bi) secs += '<div class="more-sec"><p class="earn-line ceo-line">How it makes money</p>' + bi + '</div>';
  /* The earnings line lives INSIDE More now (Justin's call,
   * 2026-12-06 -- it sat standalone under this block since
   * 2026-11-19). It is the first section of the More body. */
  /* Moat / Competitors / Market size live UNDER More now
   * (Justin's call, 2026-11-19): the scorecard had two "More"
   * labels and a stack of sibling dropdowns. Their own toggles
   * keep working inside the More body (delegated handlers). */
  secs += moatBlockHtml(d);
  secs += compBlockHtml(d);
  secs += tamBlockHtml(d);
  if (!secs) return '';
  return '<button type="button" class="ceo-toggle more-toggle" data-moretoggle aria-expanded="false"><span class="earn-line ceo-line">More</span><span class="ceo-chev">\u25be</span></button>' +
    '<div class="ceo-body more-body" hidden>' + secs + '</div>';
}
function parseSAAbout(html) {
  if (!html) return '';
  var m = String(html).match(/About\s+[A-Z][A-Z.\-]*<\/h2>\s*<p>([\s\S]*?)<\/p>/);
  if (!m) return '';
  var text = m[1].replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
  return aboutTrim(text);
}

/* Estimate columns of the StockAnalysis forecast table (annual):
 * every metric the Quarterly Metrics tool charts gets the current
 * fiscal year's consensus where the free page exposes it (later
 * years are paywalled). Margins come straight off the page or are
 * derived from the same columns' $ rows. */
function parseSAForecastMetrics(html) {
  var est = {};
  if (!html) return est;
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Year') return;
    var byLabel = {};
    rows.forEach(function (r) { if (r[0] && byLabel[r[0]] === undefined) byLabel[r[0]] = r; });
    var endRow = byLabel['Period Ending'], hdr = rows[0];
    if (!endRow) return;
    var now = Date.now(), cols = [];
    for (var i = 1; i < hdr.length; i++) {
      var end = Date.parse(endRow[i]);
      if (isNum(end) && end > now) cols.push(i);
    }
    if (!cols.length) return;
    function valAt(rowLabel, i) {
      var r = byLabel[rowLabel];
      return r ? parseBMV(r[i]) : null;
    }
    cols.forEach(function (i) {
      var rev = valAt('Revenue', i);
      if (!isNum(rev)) rev = valAt('Total Revenue', i);
      if (!isNum(rev)) rev = valAt('Revenue as Reported', i);
      function push(key, v) { if (isNum(v)) (est[key] = est[key] || []).push({ plabel: hdr[i], value: v }); }
      push('revenue', rev);
      push('netIncome', valAt('Net Income', i));
      push('fcf', valAt('Free Cash Flow', i));
      var gmRow = byLabel['Gross Margin'];
      var gm = gmRow ? parseNum(gmRow[i]) : null;
      if (!isNum(gm)) { var gp = valAt('Gross Profit', i); gm = (isNum(gp) && isNum(rev) && rev !== 0) ? gp / rev * 100 : null; }
      push('grossMargin', gm);
      var oi = valAt('Operating Income', i);
      push('operMargin', (isNum(oi) && isNum(rev) && rev !== 0) ? oi / rev * 100 : null);
      var ni = valAt('Net Income', i);
      push('netMargin', (isNum(ni) && isNum(rev) && rev !== 0) ? ni / rev * 100 : null);
    });
  });
  var rs = parseSARevSummary(html);
  if (rs) est.revFcst = rs;
  return est;
}

/* The forecast page's summary sentences carry the two growth rates
 * the exit-P/E growth factor is keyed to -- "Revenue This Year XB
 * from YB Increased by Z%" and the same for Next Year. The table
 * itself only exposes one forecast year for free, so the pair has
 * to come from the text. Returns signed growth percentages. */
function parseSARevSummary(html) {
  if (!html) return null;
  var txt = String(html).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  function grab(which) {
    var m = txt.match(new RegExp('Revenue ' + which + ' Year\\s+[\\d.,]+[BM]\\s+from\\s+[\\d.,]+[BM]\\s+(Increased|Decreased) by\\s+([\\d.]+)%'));
    if (!m) return null;
    var v = parseFloat(m[2]);
    return m[1] === 'Decreased' ? -v : v;
  }
  var gT = grab('This'), gN = grab('Next');
  return (isNum(gT) && isNum(gN)) ? { gThis: gT, gNext: gN } : null;
}

/* The StockAnalysis ratios page carries a 'PE Ratio' row across the
 * last five fiscal years (plus a Current column). Its average is the
 * Projection Builder's exit-P/E anchor (Justin's ask, 2026-10-26):
 * what the market has actually paid for this stock's earnings over a
 * full cycle, instead of today's possibly-stretched multiple. */
function parseSAPeHistory(html) {
  var vals = [];
  if (!html) return null;
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Year' || vals.length) return;
    var peRow = null;
    rows.forEach(function (r) { if (r[0] === 'PE Ratio') peRow = r; });
    if (!peRow) return;
    for (var i = 1; i < rows[0].length && vals.length < 5; i++) {
      if (rows[0][i] === 'Current') continue;
      var v = parseNum(peRow[i]);
      if (isNum(v) && v > 0 && v < 1000) vals.push(v);
    }
  });
  if (vals.length < 3) return null;
  var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
  return { avg: avg, years: vals.length };
}

/* Same ratios table, but keeps each fiscal year's P/E: the raw
 * material for the EPS-matched exit P/E (pair each year's P/E with
 * that year's EPS). */
function parseSAPeByYear(html) {
  var out = [];
  if (!html) return out;
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Year' || out.length) return;
    var peRow = null;
    rows.forEach(function (r) { if (r[0] === 'PE Ratio') peRow = r; });
    if (!peRow) return;
    for (var i = 1; i < rows[0].length; i++) {
      if (rows[0][i] === 'Current') continue;
      var ym = String(rows[0][i]).match(/(\d{4})/);
      var v = parseNum(peRow[i]);
      if (ym && isNum(v) && v > 0 && v < 1000) out.push({ fy: parseInt(ym[1], 10), pe: v });
    }
  });
  out.sort(function (a, b) { return a.fy - b.fy; });
  return out;
}

var PE5Y_KEY = 'sr_pe5y_v2';
async function fetchPe5yAvg(T) {
  var cache = lsGet(PE5Y_KEY, {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) return cache[T].data;
  var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/ratios/', {
    timeout: 25000,
    validate: function (t) { return t.indexOf('PE Ratio') !== -1; }
  });
  var byYear = parseSAPeByYear(html);
  var data = null;
  if (byYear.length >= 3) {
    var recent = byYear.slice(-5);
    data = { avg: recent.reduce(function (a, p) { return a + p.pe; }, 0) / recent.length, years: recent.length, byYear: byYear };
  }
  cache[T] = { day: day, data: data };
  lsSet(PE5Y_KEY, cache);
  return data;
}

/* Attach the 5Y average to a stock record (best-effort: any failure
 * leaves the record untouched and the builder falls back to the
 * current P/E). */
async function pjEnsurePe5y(d) {
  if (!d || !d.ticker || isNum(d.pe5yAvg)) return d;
  try {
    var pe = await fetchPe5yAvg(d.ticker);
    if (pe) { d.pe5yAvg = pe.avg; d.pe5yYears = pe.years; d.peByYear = pe.byYear; }
  } catch (e) {}
  return d;
}

/* Revenue-growth inputs to the exit multiple, shared by the
 * exit P/E and the exit P/S (extracted verbatim from pjComputeExitPe,
 * 2026-12-06): forecast revenue deceleration plus the quarterly
 * revenue acceleration read. The EPS-fall penalty stays in the
 * P/E caller -- it is an earnings signal, not a sales one. */
function pjExitGrowthBase(d) {
  var decel = 0, accelPts = 0;
  var rp = (d.revPath || []).filter(function (r) { return r && isNum(r.rev) && r.rev > 0; });
  if (d.revFcst && isNum(d.revFcst.gThis) && isNum(d.revFcst.gNext)) decel = (d.revFcst.gNext - d.revFcst.gThis) * 0.004;
  var estIdx = [];
  rp.forEach(function (r, i) { if (r.est) estIdx.push(i); });
  function rpGrowth(k) { return (k >= 1 && rp[k - 1].rev > 0) ? (rp[k].rev / rp[k - 1].rev - 1) * 100 : null; }
  if (!d.revFcst && estIdx.length >= 2) {
    var gF = rpGrowth(estIdx[0]), gL = rpGrowth(estIdx[estIdx.length - 1]);
    if (isNum(gF) && isNum(gL)) decel = (gL - gF) * 0.004;
  } else if (!d.revFcst && estIdx.length === 1 && estIdx[0] >= 2) {
    var gP = rpGrowth(estIdx[0] - 1), gO = rpGrowth(estIdx[0]);
    if (isNum(gP) && isNum(gO)) decel = (gO - gP) * 0.004;
  }
  var rq = d.revQ || [], yoy = [];
  for (var qi = 4; qi < rq.length; qi++) {
    if (isNum(rq[qi]) && isNum(rq[qi - 4]) && rq[qi - 4] > 0) yoy.push((rq[qi] / rq[qi - 4] - 1) * 100);
  }
  if (yoy.length >= 4) {
    var l2 = (yoy[yoy.length - 1] + yoy[yoy.length - 2]) / 2;
    var p2 = (yoy[yoy.length - 3] + yoy[yoy.length - 4]) / 2;
    accelPts = Math.max(-20, Math.min(20, l2 - p2));
  }
  return { decel: decel, accelPts: accelPts };
}

/* ---- Exit P/E v2 (Justin's spec, locked 2026-11-10; replaces the
 * 2026-11-01 EPS-matched rule) ----
 * Exit P/E = base x growth factor x margin factor.
 * BASE: exponential-weighted average of the earnings yield (1 / P/E)
 * over the current P/E (age 0) and each fiscal year's P/E, half-life
 * 1.5 years, inverted back to a P/E -- recent years count most, like
 * a 50-day moving average next to a 200-day. Two caps keep broken
 * years out: a healthy year's P/E counts at most 1.5x the stock's own
 * median P/E, and a DEPRESSED year -- EPS fell vs the year before, or
 * a first small profit after a loss when earnings once ran at 2x+
 * that level -- counts at most the median of the healthy years.
 * GROWTH factor (0.65-1.15): forecast revenue deceleration dominates
 * -- (next-year revenue growth - this-year growth) x 0.004 from the
 * forecast page's summary pair, falling back to the revenue path's
 * forecast years (last reported year's growth standing in when only
 * one forecast year exists); recent quarterly revenue acceleration
 * adds a small bonus (point change clamped to +/-20, x 0.0015); if
 * consensus EPS falls in any forecast year, x 0.85. The 0.65-1.15
 * bound is applied, then re-applied after the 0.85.
 * MARGIN factor (0.85-1.10): direction = average point change in
 * gross + operating margin, expected next year vs the latest reported
 * year, x 0.01. Peak rule: when the expected gross margin sits in the
 * stock's peak zone (>= 95% of its own 5-yr max), a positive direction
 * earns nothing and a normalization haircut applies instead -- -0.01
 * per point the expected margin sits above its own 5-yr average,
 * capped at -0.10; a ratio penalty (0 at <=1.5x the average, up to
 * -0.20 at >=2.5x) takes the larger of the two, never stacked. Net
 * margin is excluded (tax / deal noise). Missing data leaves a
 * factor at 1 rather than guessing.
 * EXIT SLOWDOWN trim (added 2026-11-14, Justin's call): when EPS
 * growth decelerates hard by the final projected year versus the
 * path's peak pace, the finished multiple is trimmed -- no trim
 * while the final year still runs at half the peak pace or better,
 * down to x0.50 when it has faded to a tenth of it. Only applies
 * when the peak pace exceeded 20%/yr and at least two growth steps
 * exist on the path (TTM + consensus years, positive-to-positive). */
var pjExitDetail = null;
function pjMedian(vals) {
  var s = vals.slice().sort(function (a, b) { return a - b; });
  var n = s.length;
  if (!n) return null;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
/* Confirmation factor for the growth-slowing trim (Justin's
 * call, 2026-12-06): the raw trim fires off the final year's
 * pace alone, but a fade only counts in proportion to how much
 * of the post-peak path actually faded. Count the steps after
 * the peak pace: the share of them running under half the peak
 * scales the trim -- adjusted = 1 - (1 - raw) x share. AMD's
 * fade (+131 -> +56 -> +13) is confirmed at every step, so its
 * x0.50 stands; TSM's drop lives in a single final year after
 * growth re-accelerated (+32 -> +24 -> -12), so only half of
 * its trim counts (x0.75). Applied to every use of the slowdown
 * curve: the exit P/E trim, the extrapolation fade and the
 * revenue-mode P/S trim. */
function pjSlowConfirm(paces, raw) {
  if (!paces || paces.length < 2 || !(raw < 1)) return raw;
  var peak = Math.max.apply(null, paces);
  var post = paces.slice(paces.indexOf(peak) + 1);
  if (!post.length) return raw;
  var faded = 0;
  for (var i = 0; i < post.length; i++) if (post[i] < peak * 0.5) faded++;
  return 1 - (1 - raw) * (faded / post.length);
}
function pjComputeExitPe(d) {
  if (!d) return null;
  var pts = [];
  if (isNum(d.pe) && d.pe > 0 && d.pe < 1000) pts.push({ pe: d.pe, fy: null, cur: true });
  (d.peByYear || []).filter(function (p) { return p && isNum(p.pe) && p.pe > 0 && p.pe < 1000; })
    .slice().sort(function (a, b) { return b.fy - a.fy; })
    .forEach(function (p) { pts.push({ pe: p.pe, fy: p.fy, cur: false }); });
  /* Sector-median fallback (Justin's call, 2026-11-13): the exit
   * P/E must always calculate. d.peMed is the median trailing P/E of
   * the stock's industry across the whole market, resolved by the
   * caller (scan finalize on the server, pjEnsurePeMed in the app).
   * The base is the LOWER of the stock's own multiple and the
   * industry median whenever history is thin (Justin's refinement,
   * 2026-11-13): no P/E points at all -> the median is the base; a
   * thin blend (today plus fewer than 3 past years) above the median
   * is pulled down to it, and one below it stays -- a short, rich
   * history does not earn an above-market exit multiple, and a cheap
   * one is never lifted to the median. The stock's own growth and
   * margin factors still apply on top either way. */
  var peMed = isNum(d.peMed) && d.peMed > 0 && d.peMed < 1000 ? d.peMed : null;
  var peSrc = 'history';
  if (pts.length === 0) {
    if (!peMed) return null;
    peSrc = 'sector';
  }
  var medAll = pts.length ? pjMedian(pts.map(function (p) { return p.pe; })) : peMed;
  var epsMap = d.epsByYear || {};
  function epsAt(fy) { var v = epsMap[fy]; return isNum(v) ? v : null; }
  pts.forEach(function (p) {
    p.depressed = false;
    if (p.cur) {
      /* Today's P/E is depressed only on a clear earnings fall:
       * TTM EPS well under the last fiscal year's EPS. */
      var fys = Object.keys(epsMap).map(function (k) { return parseInt(k, 10); }).filter(isNum).sort(function (a, b) { return a - b; });
      var lastEps = fys.length ? epsAt(fys[fys.length - 1]) : null;
      if (isNum(d.epsTTM) && isNum(lastEps) && lastEps > 0 && d.epsTTM < 0.85 * lastEps) p.depressed = true;
    } else {
      var e = epsAt(p.fy), prev = epsAt(p.fy - 1);
      if (isNum(e) && e > 0 && isNum(prev)) {
        if (prev > 0 && e < prev) p.depressed = true;
        else if (prev <= 0) {
          var maxBefore = null;
          Object.keys(epsMap).forEach(function (k) {
            var fy2 = parseInt(k, 10), v = epsMap[k];
            if (isNum(fy2) && fy2 < p.fy && isNum(v) && v > 0 && (maxBefore === null || v > maxBefore)) maxBefore = v;
          });
          if (isNum(maxBefore) && maxBefore >= 2 * e) p.depressed = true;
        }
      }
    }
  });
  var healthy = pts.filter(function (p) { return !p.depressed; });
  var medClean = healthy.length >= 2 ? pjMedian(healthy.map(function (p) { return p.pe; })) : medAll;
  var capRel = 1.5 * medAll;
  var wSum = 0, ySum = 0;
  pts.forEach(function (p, i) {
    var capped = p.depressed ? Math.min(p.pe, medClean) : Math.min(p.pe, capRel);
    var w = Math.pow(0.5, i / 1.5);
    wSum += w; ySum += w / capped;
  });
  var base = peSrc === 'sector' ? peMed : wSum / ySum;
  if (peSrc === 'history' && pts.length < 4 && peMed && base > peMed) { base = peMed; peSrc = 'capped'; }
  /* --- growth factor --- */
  var gf = pjExitGrowthBase(d);
  var decel = gf.decel, accelPts = gf.accelPts;
  var fcEps = (d.epsForecasts || []).filter(function (r) { return r && isNum(r.eps); }).map(function (r) {
    var m = String(r.fiscalEnd || '').match(/(\d{4})/);
    return { y: m ? parseInt(m[1], 10) : 0, eps: r.eps };
  }).sort(function (a, b) { return a.y - b.y; }).map(function (r) { return r.eps; });
  var epsFall = false;
  for (var fi = 1; fi < fcEps.length; fi++) { if (fcEps[fi] < fcEps[fi - 1]) { epsFall = true; break; } }
  var growth = Math.max(0.65, Math.min(1.15, 1 + decel + accelPts * 0.0015));
  if (epsFall) growth = Math.max(0.65, Math.min(1.15, growth * 0.85));
  /* --- margin factor --- */
  var margin = 1;
  var yrs = (d.yearly || []).filter(function (y) { return y && isNum(y.gm); });
  var lastY = (d.yearly && d.yearly.length) ? d.yearly[d.yearly.length - 1] : null;
  if (isNum(d.estGmExp) && yrs.length >= 3 && lastY && isNum(lastY.gm)) {
    var win = yrs.slice(-5);
    var avgGm = win.reduce(function (a, y) { return a + y.gm; }, 0) / win.length;
    var maxGm = Math.max.apply(null, win.map(function (y) { return y.gm; }));
    var deltas = [d.estGmExp - lastY.gm];
    if (isNum(d.estOmExp) && isNum(lastY.om)) deltas.push(d.estOmExp - lastY.om);
    var dir = (deltas.reduce(function (a, b) { return a + b; }, 0) / deltas.length) * 0.01;
    var inPeak = d.estGmExp >= 0.95 * maxGm;
    var ratioPen = avgGm > 0 ? Math.max(0, Math.min(0.20, (d.estGmExp / avgGm - 1.5) * 0.20)) : 0;
    var ptsPen = inPeak ? Math.min(0.10, Math.max(0, d.estGmExp - avgGm) * 0.01) : 0;
    var pen = Math.max(ratioPen, ptsPen);
    var dirApplied = (dir > 0 && inPeak) ? 0 : dir;
    margin = Math.max(0.85, Math.min(1.10, 1 + dirApplied - pen));
  }
  /* --- exit slowdown trim (Justin's call, 2026-11-14): if EPS
   * growth decelerates hard by the FINAL projected year versus the
   * path's peak pace, the exit multiple comes down -- a stock whose
   * growth is fading at the exit should not be priced at the
   * multiple its fastest years earned. Steps are measured
   * positive-to-positive along the path the projection consumes
   * (TTM first, then each consensus year). Only bites when the peak
   * pace was real (>20%/yr) and at least two steps exist: no trim
   * while the final year still runs at half the peak pace or
   * better, down to x0.50 when it has faded to a tenth of it. */
  var exitSlow = 1;
  var pathEps = [];
  if (isNum(d.epsTTM)) pathEps.push(d.epsTTM);
  fcEps.forEach(function (e) { pathEps.push(e); });
  var stepG = [];
  var maxEps = Math.max.apply(null, pathEps.filter(function (e) { return isNum(e) && e > 0; }).concat([0]));
  for (var si = 1; si < pathEps.length; si++) {
    /* Near-zero bases don't count (Justin's rule, 2026-12-06): a
     * growth step that starts from EPS dust -- under 15% of the
     * path's largest EPS -- is a rounding artifact, not a peak
     * pace, so it never enters the slowdown math. NET's $0.05 ->
     * $0.39 (+680%) was the case. */
    if (pathEps[si - 1] > 0 && pathEps[si] > 0 && pathEps[si - 1] >= maxEps * 0.15) stepG.push((pathEps[si] / pathEps[si - 1] - 1) * 100);
  }
  if (stepG.length >= 2) {
    var gPeak = Math.max.apply(null, stepG);
    var gLast = stepG[stepG.length - 1];
    if (gPeak > 20 && gLast < gPeak * 0.5) {
      var ratio = Math.max(0, gLast / gPeak);
      exitSlow = ratio <= 0.1 ? 0.5 : 0.5 + (ratio - 0.1) * 1.25;
    }
  }
  exitSlow = pjSlowConfirm(stepG, exitSlow);
  var mult = base * growth * margin * exitSlow;
  if (!isNum(mult) || mult <= 0) return null;
  return { mult: mult, base: base, growth: growth, margin: margin, exitSlow: exitSlow, src: peSrc, peMed: peMed };
}
/* Industry-median P/E for the exit-P/E fallback: the Worker computes
 * the median trailing P/E of every StockAnalysis industry from the
 * Total Market scan (GET /sector-pe; ?t= resolves one ticker's
 * industry). Day-cached on device. Sets d.peMed (and d.peMedInd), or
 * d.peMedTried when the ticker's industry has no usable median, so
 * thin-history names still get an exit P/E and rich thin bases get
 * capped -- see pjComputeExitPe. */
var PEMED_KEY = 'sr_pemed_v1';
async function pjEnsurePeMed(d) {
  if (!d) return;
  if ((isNum(d.peMed) || d.peMedTried) && (isNum(d.gmMed) || d.gmMedTried)) return;
  var today = new Date().toDateString();
  var c = lsGet(PEMED_KEY, null);
  if (!c || typeof c !== 'object' || c.day !== today) c = { day: today, map: null, gmMap: null, byT: {} };
  if (!c.byT) c.byT = {};
  var T = d.ticker ? String(d.ticker).toUpperCase() : '';
  function save() { try { lsSet(PEMED_KEY, c); } catch (e) {} }
  function apply(indName, med, gmMed) {
    if (isNum(med)) { d.peMed = med; d.peMedInd = indName || ''; }
    if (isNum(gmMed)) { d.gmMed = gmMed; d.gmMedInd = indName || ''; }
  }
  if (d.industry && c.map && isNum(c.map[d.industry])) apply(d.industry, c.map[d.industry], c.gmMap ? c.gmMap[d.industry] : null);
  if (isNum(d.peMed) && isNum(d.gmMed)) return;
  if (T && c.byT[T] && c.byT[T].gmMed !== undefined) {
    var e0 = c.byT[T];
    apply(e0.ind, e0.med, e0.gmMed);
    if (!isNum(d.peMed)) d.peMedTried = true;
    if (!isNum(d.gmMed)) d.gmMedTried = true;
    return;
  }
  if (!c.map || !c.gmMap) {
    try {
      var r = await fetch('https://api.mispricedstocks.app/sector-pe');
      if (r && r.ok) { var j = await r.json(); if (j) { if (j.ind) c.map = j.ind; if (j.gmInd) c.gmMap = j.gmInd; save(); } }
    } catch (e) {}
    if (d.industry && c.map && isNum(c.map[d.industry])) apply(d.industry, c.map[d.industry], c.gmMap ? c.gmMap[d.industry] : null);
    if (isNum(d.peMed) && isNum(d.gmMed)) return;
  }
  if (T) {
    try {
      var r2 = await fetch('https://api.mispricedstocks.app/sector-pe?t=' + encodeURIComponent(T));
      if (r2 && r2.ok) {
        var j2 = await r2.json();
        var bt = j2 && j2.byTicker ? j2.byTicker[T] : null;
        if (bt) {
          c.byT[T] = { ind: bt.ind || '', med: isNum(bt.med) ? bt.med : null, gmMed: isNum(bt.gmMed) ? bt.gmMed : null };
          apply(bt.ind, bt.med, bt.gmMed);
          if (!isNum(d.peMed)) d.peMedTried = true;
          if (!isNum(d.gmMed)) d.gmMedTried = true;
        }
        save();
        return;
      }
    } catch (e) {}
  }
  /* Lookup failed (offline / medians not ready): leave unset and
   * un-tried so a later load can retry; the older fallbacks in
   * pjApplyAuto / wlProjectCagr still apply in the meantime. */
}
function pjExitNote(res) {
  var baseTxt = res.src === 'sector'
    ? 'industry median ' + fmtNum(res.base, 1) + '\u00d7 (not enough P/E history of its own)'
    : res.src === 'capped'
      ? 'industry median ' + fmtNum(res.base, 1) + '\u00d7 caps it (thin P/E history)'
      : 'recent-weighted avg ' + fmtNum(res.base, 1) + '\u00d7';
  return 'exit P/E = ' + fmtNum(res.mult, 1) + '\u00d7 \u2014 ' + baseTxt + ' \u00d7 growth ' + fmtNum(res.growth, 2) + ' \u00d7 margins ' + fmtNum(res.margin, 2) + (res.exitSlow && res.exitSlow < 1 ? ' \u00d7 growth slowing ' + fmtNum(res.exitSlow, 2) : '');
}
/* ---- The revenue model (Justin's direction, 2026-12-06): a
 * company that isn't profitable yet can't be projected on EPS --
 * the builder switches to revenue per share x an exit P/S, with
 * the operating-margin outlook setting the margin factor. Engages
 * whenever TTM EPS is not positive; profitable companies keep the
 * EPS model untouched. */
var pjMode = 'eps';
function pjModeFor(d) {
  return (d && isNum(d.epsTTM) && d.epsTTM > 0) ? 'eps' : 'rev';
}
/* Revenue/share points from the StockAnalysis revenue path:
 * the last actual year is the base (the TTM stand-in), then the
 * analyst estimate years. Shares = market cap / price. */
function pjRevRows(d) {
  if (!d || !isNum(d.marketCap) || !isNum(d.price) || d.price <= 0 || d.marketCap <= 0) return null;
  var sh = d.marketCap / d.price;
  var rp = (d.revPath || []).filter(function (r) { return r && isNum(r.rev) && r.rev > 0; });
  if (rp.length < 3) return null;
  var actuals = rp.filter(function (r) { return !r.est; });
  var ests = rp.filter(function (r) { return r.est; });
  if (!actuals.length || !ests.length) return null;
  var lastA = actuals[actuals.length - 1];
  var prevA = actuals.length > 1 ? actuals[actuals.length - 2] : null;
  return {
    base: +(lastA.rev / sh).toFixed(4),
    ttmGrowth: (prevA && prevA.rev > 0) ? (lastA.rev / prevA.rev - 1) * 100 : null,
    rows: ests.slice(0, 5).map(function (r) { return { label: r.label, eps: +(r.rev / sh).toFixed(4), extrapolated: false }; })
  };
}
/* Margin factor for the exit P/S, from operating margins (Justin's
 * ask, 2026-12-06): the level of the latest operating margin plus
 * its trend, on the same 0.85-1.10 band as the P/E margin factor.
 * A company already earning real operating margins -- or climbing
 * toward them -- holds a richer sales multiple at the exit. */
function pjPsMarginFactor(d) {
  var ys = (d.yearly || []).filter(function (y) { return y && isNum(y.om); }).slice().sort(function (a, b) { return (a.year || 0) - (b.year || 0); });
  if (!ys.length) return 1;
  var omNow = ys[ys.length - 1].om;
  var back = ys.length >= 3 ? ys[ys.length - 3] : ys[0];
  var span = Math.max(1, (ys[ys.length - 1].year || 0) - (back.year || 0));
  var trend = (omNow - back.om) / span;
  var f = 1 + Math.max(-40, Math.min(40, omNow)) * 0.0015 + Math.max(-5, Math.min(5, trend)) * 0.01;
  return Math.max(0.85, Math.min(1.10, f));
}
/* The exit P/S growth-slowing trim: the same curve as the exit
 * P/E's, read off the revenue path -- revenue bases are real
 * dollars, so no near-zero guard is needed here. */
function pjRevSlowdown(d) {
  var rp = (d.revPath || []).filter(function (r) { return r && isNum(r.rev) && r.rev > 0; });
  if (rp.length < 3) return 1;
  var g = [];
  for (var i = 1; i < rp.length; i++) g.push((rp[i].rev / rp[i - 1].rev - 1) * 100);
  if (g.length < 2) return 1;
  var peak = Math.max.apply(null, g), last = g[g.length - 1];
  if (peak > 20 && last < peak * 0.5) {
    var ratio = Math.max(0, last / peak);
    return pjSlowConfirm(g, ratio <= 0.1 ? 0.5 : 0.5 + (ratio - 0.1) * 1.25);
  }
  return 1;
}
/* Exit P/S = current P/S x growth factor x operating-margin
 * factor x revenue-growth slowing trim. */
function pjComputeExitPs(d) {
  if (!d || !isNum(d.ps) || d.ps <= 0 || d.ps >= 1000) return null;
  var gf = pjExitGrowthBase(d);
  var growth = Math.max(0.65, Math.min(1.15, 1 + gf.decel + gf.accelPts * 0.0015));
  var margin = pjPsMarginFactor(d);
  var exitSlow = pjRevSlowdown(d);
  var mult = d.ps * growth * margin * exitSlow;
  if (!isNum(mult) || mult <= 0) return null;
  return { mult: mult, base: d.ps, growth: growth, margin: margin, exitSlow: exitSlow, src: 'ps' };
}
function pjExitPsNote(res) {
  return 'exit P/S = ' + fmtNum(res.mult, 1) + '\u00d7 \u2014 current P/S ' + fmtNum(res.base, 1) + '\u00d7 \u00d7 growth ' + fmtNum(res.growth, 2) + ' \u00d7 operating margins ' + fmtNum(res.margin, 2) + (res.exitSlow && res.exitSlow < 1 ? ' \u00d7 growth slowing ' + fmtNum(res.exitSlow, 2) : '');
}
/* Mode labels on the builder: EPS base / Exit P/E in EPS mode,
 * Revenue/share base / Exit P/S in revenue mode. */
var PJ_INFO_EPS = null, PJ_INFO_MULT = null;
function pjSyncModeLabels() {
  var rev = pjMode === 'rev';
  var el = $('pj-eps-lab'); if (el) el.textContent = rev ? 'Revenue/share base $' : 'EPS base $';
  var ml = $('pj-mult-lab'); if (ml) ml.textContent = rev ? 'Exit P/S' : 'Exit P/E';
  var ie = document.querySelector('[data-info-text="pjeps"]');
  var im = document.querySelector('[data-info-text="pjmult"]');
  if (ie && ie.childNodes.length) {
    if (!PJ_INFO_EPS) PJ_INFO_EPS = ie.childNodes[0].textContent;
    ie.childNodes[0].textContent = rev ? 'Revenue per share \u2014 the sales a company makes for each share of stock. This box is last year\u2019s revenue per share, and the projection grows it year by year from the analysts\u2019 revenue estimates. It carries the projection when a company isn\u2019t profitable yet, so earnings can\u2019t. ' : PJ_INFO_EPS;
  }
  if (im && im.childNodes.length) {
    if (!PJ_INFO_MULT) PJ_INFO_MULT = im.childNodes[0].textContent;
    im.childNodes[0].textContent = rev ? 'P/S is the price investors pay for $1 of yearly sales (a P/S of 20 = $20 per $1 of revenue). This is the P/S you assume when the projection ends. It auto-fills from this stock\u2019s current P/S, adjusted for revenue growth, operating margins, and whether growth is slowing down. You can change it after the autofill: lower is more cautious, higher is more optimistic. ' : PJ_INFO_MULT;
  }
}

/* Set the exit-P/E box from the v2 math, falling back to the plain
 * 5-yr average, then today's P/E, when history is too thin. Always
 * refreshes pjMultAuto / pjPeNote / pjExitDetail together. */
function pjApplyAuto(d) {
  if (pjMode === 'rev') {
    var resPs = pjComputeExitPs(d);
    if (resPs) {
      $('pj-mult').value = Math.round(resPs.mult * 10) / 10;
      pjMultAuto = $('pj-mult').value;
      pjExitDetail = resPs;
      pjPeNote = pjExitPsNote(resPs);
      return true;
    }
    pjExitDetail = null;
    if (isNum(d.ps) && d.ps > 0) {
      $('pj-mult').value = Math.round(d.ps * 10) / 10;
      pjMultAuto = $('pj-mult').value;
      pjPeNote = 'exit P/S = current P/S ' + fmtNum(d.ps, 1) + '\u00d7';
      return true;
    }
    return false;
  }
  var res = pjComputeExitPe(d);
  if (res) {
    $('pj-mult').value = Math.round(res.mult * 10) / 10;
    pjMultAuto = $('pj-mult').value;
    pjExitDetail = res;
    pjPeNote = pjExitNote(res);
    return true;
  }
  pjExitDetail = null;
  if (isNum(d.pe5yAvg) && d.pe5yAvg > 0) {
    $('pj-mult').value = Math.round(d.pe5yAvg * 10) / 10;
    pjMultAuto = $('pj-mult').value;
    pjPeNote = 'exit P/E = ' + (d.pe5yYears >= 5 ? '5-yr' : d.pe5yYears + '-yr') + ' avg P/E ' + fmtNum(d.pe5yAvg, 1) + '\u00d7';
    return true;
  }
  if (isNum(d.pe) && d.pe > 0) {
    $('pj-mult').value = Math.round(d.pe * 10) / 10;
    pjMultAuto = $('pj-mult').value;
    pjPeNote = 'exit P/E = current P/E ' + fmtNum(d.pe, 1) + '\u00d7 (no 5-yr history)';
    return true;
  }
  return false;
}

/* The stock record behind the builder, kept so the auto exit P/E can
 * be recomputed when fresher inputs land. Null for saved-projection
 * restores: those keep their exact saved assumptions. */
var pjLoaded = null;

/* Recompute the auto exit P/E from the loaded record. Only ever
 * touches the box while it still holds the auto value -- a manual
 * override is his and stays. */
function pjRefreshAutoMult() {
  if (!pjLoaded) return;
  var T = ($('pj-ticker').value || '').trim().toUpperCase();
  if (!T || pjLoaded.ticker !== T) return;
  if (String($('pj-mult').value) !== String(pjMultAuto)) return;
  var before = pjPeNote;
  if (!pjApplyAuto(pjLoaded)) return;
  if (pjPeNote && pjPeNote !== before) {
    if (pjStatusBits && pjStatusBits.length) { pjStatusBits[0] = pjPeNote; pjRenderLoadedStatus(); }
    else pjSetLoadedStatus('Loaded ' + T + ' \u2014 ' + pjPeNote + '.');
  }
}


/* Attach yearly revenue + EPS, the expected next-year margins and
 * (from the same annual statements) the yearly margin history to a
 * stock record, best-effort. EPS feeds the depressed-year test in
 * the exit-P/E math; the margins feed its margin factor. */
async function pjEnsureRevByYear(d) {
  if (!d || !d.ticker || d.pjQmDone) return d;
  try {
    var qm = await fetchQMetrics(d.ticker, 'y');
    if (qm && qm.revenue) {
      var map = {};
      qm.periods.forEach(function (p, i) {
        var m = String(p).match(/(\d{4})/);
        if (m && isNum(qm.revenue[i])) map[parseInt(m[1], 10)] = qm.revenue[i];
      });
      if (Object.keys(map).length) d.revByYear = map;
    }
    if (qm && qm.eps) {
      var emap = {};
      qm.periods.forEach(function (p, i) {
        var m = String(p).match(/(\d{4})/);
        if (m && isNum(qm.eps[i])) emap[parseInt(m[1], 10)] = qm.eps[i];
      });
      if (Object.keys(emap).length) d.epsByYear = emap;
    }
    if (qm && qm.est) {
      if (!isNum(d.estGmExp) && qm.est.grossMargin && qm.est.grossMargin.length) d.estGmExp = qm.est.grossMargin[0].value;
      if (!isNum(d.estOmExp) && qm.est.operMargin && qm.est.operMargin.length) d.estOmExp = qm.est.operMargin[0].value;
      if (!d.revFcst && qm.est.revFcst) d.revFcst = qm.est.revFcst;
    }
    if (qm && !d.yearly) buildYearly(d, qm);
    d.pjQmDone = true;
  } catch (e) {}
  return d;
}

/* Everything the exit-P/E v2 math reads, attached best-effort:
 * P/E by year, EPS by year, expected margins, yearly margins and
 * quarterly revenue (for the acceleration bonus). */
async function pjEnsureExitData(d) {
  if (!d || !d.ticker) return d;
  await pjEnsurePe5y(d);
  await pjEnsureRevByYear(d);
  if (!d.yearly) {
    try { var cy = await cycLoadYearly(d.ticker); if (cy && cy.yearly) d.yearly = cy.yearly; } catch (e) {}
  }
  if (!d.revQ) {
    try { var qq = await fetchQMetrics(d.ticker, 'q'); if (qq && qq.revenue) d.revQ = qq.revenue.slice(); } catch (e) {}
  }
  await pjEnsurePeMed(d);
  return d;
}

/* The EPS peak-cliff, same detection as the trajectory chart: a later
 * consensus year falls 10%+ below the running peak. */
function epsCliffInfo(d) {
  var pts = epsTrajectory(d).points;
  var peak = -Infinity, peakLabel = '';
  for (var i = 0; i < pts.length; i++) {
    // Justin's rule (2026-10-30): a cliff must be in the FUTURE. The
    // peak has to be a forecast year -- a fall from TTM into the first
    // estimate is a down year already in motion, not a cliff, so the
    // TTM point can never be the peak (and drops only count after a
    // forecast peak exists).
    if (pts[i].kind !== 'est') continue;
    if (pts[i].eps > peak) { peak = pts[i].eps; peakLabel = pts[i].label; }
    else if (peak > 0 && pts[i].eps < peak * 0.90) {
      return { peakLabel: peakLabel, dropLabel: pts[i].label, dropPct: (pts[i].eps / peak - 1) * 100 };
    }
  }
  return null;
}

/* The EPS points alone (TTM actual + up to 4 consensus years, with a
 * next-year fallback), split out of epsTrajectory so other checks can
 * use the points without re-running the warning logic. */
function epsPoints(d) {
  var pts = [];
  if (isNum(d.epsTTM)) pts.push({ label: 'TTM', eps: d.epsTTM, kind: 'actual' });
  (d.epsForecasts || []).slice(0, 4).forEach(function (f) {
    var yr = String(f.fiscalEnd || '').replace(/^[A-Za-z]+\s+/, '');
    pts.push({ label: 'FY' + yr, eps: f.eps, kind: 'est', n: f.n, hi: f.high, lo: f.low });
  });
  if (pts.length < 2 && isNum(d.epsNextY)) {
    pts.push({ label: 'Next yr est', eps: d.epsNextY, kind: 'est' });
  }
  return pts;
}

/* EPS levels 1-2 years ago, rebuilt from the quarterly reported EPS
 * (MarketBeat, newest first): the TTM that ended 4 quarters back
 * (needs 8 quarters of history) and the one that ended 8 quarters
 * back (needs 12). Non-positive or unbuildable bases drop out. */
function epsHistBases(d) {
  var rows = d.epsHistQ || [], out = [];
  function ttmEndingAt(idx) {
    var sum = 0;
    for (var i = idx; i < idx + 4; i++) {
      if (!rows[i] || !isNum(rows[i].reported)) return null;
      sum += rows[i].reported;
    }
    return sum;
  }
  var b2 = rows.length >= 12 ? ttmEndingAt(8) : null;
  if (isNum(b2) && b2 > 0) out.push({ base: b2, label: '2 yrs ago' });
  var b1 = rows.length >= 8 ? ttmEndingAt(4) : null;
  if (isNum(b1) && b1 > 0) out.push({ base: b1, label: '1 yr ago' });
  return out;
}

/* Possible cliff (Justin's rule, 2026-10-27; lookback added
 * 2026-11-01): with ONLY 2 projected years, an explosive run-up
 * followed by a hard growth deceleration is the classic pre-cliff
 * shape — the peak likely sits just past the forecast window, so it
 * counts as a cliff even though no fall is visible inside the
 * window. Fires only when ALL hold: exactly 2 projected years beyond
 * TTM; TTM EPS > 0; FY2 growth rate <= half the FY1 growth rate; and
 * an explosion of >= +75% measured EITHER as FY1 growth vs TTM or as
 * TTM growth vs the TTM of up to 2 years ago (the explosion may
 * already have happened into the current TTM). */
function epsPossibleCliff(d) {
  var pts = epsPoints(d);
  if (pts.length !== 3) return null;
  if (pts[0].kind !== 'actual' || pts[1].kind !== 'est' || pts[2].kind !== 'est') return null;
  var ttm = pts[0].eps, f1 = pts[1].eps, f2 = pts[2].eps;
  if (!isNum(ttm) || !isNum(f1) || !isNum(f2) || ttm <= 0 || f1 <= 0) return null;
  var g1 = (f1 / ttm - 1) * 100;
  var g2 = (f2 / f1 - 1) * 100;
  if (g2 > g1 * 0.5) return null;
  if (g1 >= 75) return { fy1Label: pts[1].label, fy2Label: pts[2].label, g1: g1, g2: g2 };
  var bases = epsHistBases(d);
  for (var bi = 0; bi < bases.length; bi++) {
    var gB = (ttm / bases[bi].base - 1) * 100;
    if (gB >= 75) return { fy1Label: pts[1].label, fy2Label: pts[2].label, g1: g1, g2: g2, lookback: bases[bi].label, gB: gB };
  }
  return null;
}

/* No-profit warning (Justin's rule, 2026-10-27): a company losing money
 * today (TTM EPS <= 0) that analysts don't project to turn profitable
 * for at least 4 more years gets a warning on the scorecard. Reads the
 * FULL consensus path (d.epsForecasts, up to 5 years), not the 4-year
 * slice the trajectory chart draws; fiscal labels come from the data.
 * EPS of exactly 0 counts as not profitable. Fires when the first
 * profitable projected year is the 5th or later, or when no projected
 * year is profitable in any available forecast path containing at
 * least one projected year — including paths covering under 4 years.
 * No forecast data stays silent, and an already-profitable company
 * never fires (a later dip is the cliff check's job). Display only —
 * no score reads this. */
function epsProfitWarning(d) {
  if (!isNum(d.epsTTM) || d.epsTTM > 0) return null;
  var fc = (d.epsForecasts || []).filter(function (f) { return f && isNum(f.eps); });
  var label = function (f) { return 'FY' + String(f.fiscalEnd || '').replace(/^[A-Za-z]+\s+/, ''); };
  var firstProfit = -1;
  for (var i = 0; i < fc.length; i++) { if (fc[i].eps > 0) { firstProfit = i; break; } }
  if (firstProfit >= 4) {
    return 'Not projected to be profitable for at least 4 more years — consensus EPS stays negative through ' +
      label(fc[firstProfit - 1]) + '; first profit projected ' + label(fc[firstProfit]) + '.';
  }
  if (firstProfit === -1 && fc.length >= 1) {
    return 'Not projected to be profitable in any year analysts cover — consensus EPS stays negative through ' +
      label(fc[fc.length - 1]) + ', the last year forecast.';
  }
  return null;
}

/* Yearly fundamentals on the record, from the Charts tool's annual
 * statements (day-cached): one entry per fiscal year, ascending, with
 * EPS and gross/operating margin derived from the statements. Feeds
 * the cyclical severity overlay. */
/* Charts-statement values arrive in MIXED units: StockAnalysis
 * reports millions, the EDGAR backfill reports raw dollars, and
 * a merged series can hold both. Anything downstream that
 * assumes one unit breaks — Marvell's $8.2B revenue rendered as
 * $8.20Q in the TAM block (2026-11-19). Normalize to millions
 * where yearly data is built: a single year's figure above 1e6
 * "millions" would mean over $1T, which no company reaches, so
 * the threshold is safe. */
function qmToMillions(v) { return (isNum(v) && Math.abs(v) > 1e6) ? v / 1e6 : v; }
function buildYearly(d, qm) {
  if (!qm || !qm.periods) return;
  var byYear = {};
  qm.periods.forEach(function (p, i) {
    var m = String(p).match(/(\d{4})/);
    if (!m) return;
    var rev = qm.revenue ? qmToMillions(qm.revenue[i]) : null;
    var yr = parseInt(m[1], 10);
    byYear[yr] = {
      year: yr, rev: rev,
      eps: qm.eps ? qm.eps[i] : null,
      gm: (qm.grossProfit && isNum(qm.grossProfit[i]) && isNum(rev) && rev > 0) ? qmToMillions(qm.grossProfit[i]) / rev * 100 : null,
      om: (qm.operIncome && isNum(qm.operIncome[i]) && isNum(rev) && rev > 0) ? qmToMillions(qm.operIncome[i]) / rev * 100 : null
    };
  });
  var yrs = Object.keys(byYear).map(function (k) { return byYear[k]; }).sort(function (a, b) { return a.year - b.year; });
  if (yrs.length) d.yearly = yrs;
}

/* Cyclical-overlay data cache (2026-11-01): yearly statements are
 * the one expensive input to the severity overlay, so each ticker's
 * built yearly series + revenue path is cached for the day and
 * shared by the scorecard, the watchlist and the scan enrichment.
 * fetchQMetrics has its own day cache underneath; this layer caches
 * the BUILT shapes so repeat readers skip the network entirely. */
var CYC_KEY = 'sr_cyc_v2';
/* Revenue path from the annual-statements payload: reported years
 * from the statements plus StockAnalysis' forecast years, shaped
 * like parseSAForecast's output ({label, rev, est}); a reported
 * year wins over a forecast for the same label. */
function revPathFromQm(qm) {
  if (!qm || !qm.periods) return null;
  var byLabel = {};
  qm.periods.forEach(function (p, i) {
    var m = String(p).match(/(\d{4})/);
    if (!m) return;
    var rev = qm.revenue ? qmToMillions(qm.revenue[i]) : null;
    if (isNum(rev) && rev > 0) byLabel['FY' + m[1]] = { label: 'FY' + m[1], rev: rev, est: false };
  });
  var est = (qm.est && qm.est.revenue) || [];
  est.forEach(function (e) {
    var m = String(e.plabel || '').match(/(\d{4})/);
    if (!m) return;
    var label = 'FY' + m[1];
    if (!byLabel[label] && isNum(e.value) && e.value > 0) byLabel[label] = { label: label, rev: qmToMillions(e.value), est: true };
  });
  var out = Object.keys(byLabel).map(function (k) { return byLabel[k]; });
  out.sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
  return out.length >= 3 ? out : null;
}
function cycCachePeek(T) {
  var all = lsGet(CYC_KEY, {});
  var hit = all && all[T];
  if (hit && hit.day === new Date().toDateString() && hit.yearly) return hit;
  return null;
}
/* Latest balance-sheet snapshot from a yearly metrics pull: cash &
 * investments, total debt and net cash (debt) at the most recent
 * reported period, for the scorecard's Cash & debt section. Net
 * falls back to cash - debt when StockAnalysis' own net row is
 * missing at that period. */
function bsLatestFromQm(qm) {
  if (!qm || !qm.periods) return null;
  for (var i = qm.periods.length - 1; i >= 0; i--) {
    var cash = qm.bsCash ? qm.bsCash[i] : null;
    var debt = qm.bsDebt ? qm.bsDebt[i] : null;
    if (!isNum(cash) && !isNum(debt)) continue;
    var net = qm.bsNet ? qm.bsNet[i] : null;
    if (!isNum(net) && isNum(cash) && isNum(debt)) net = cash - debt;
    return { cash: isNum(cash) ? cash : null, debt: isNum(debt) ? debt : null,
      net: isNum(net) ? net : null, period: qm.periods[i] || '' };
  }
  return null;
}

async function cycLoadYearly(T) {
  var hit = cycCachePeek(T);
  if (hit && hit.bs) return { yearly: hit.yearly, revPath: hit.revPath || null, bs: hit.bs };
  try {
    var qm = await fetchQMetrics(T, 'y');
    if (!qm) return null;
    var tmp = {};
    buildYearly(tmp, qm);
    if (!tmp.yearly) return null;
    var rp = revPathFromQm(qm);
    var bs = bsLatestFromQm(qm);
    var all = lsGet(CYC_KEY, {});
    all[T] = { day: new Date().toDateString(), yearly: tmp.yearly, revPath: rp, bs: bs };
    lsSet(CYC_KEY, all);
    return { yearly: tmp.yearly, revPath: rp, bs: bs };
  } catch (e) { return null; }
}

/* True trailing EPS growth (the Finviz stock page's 'EPS Y/Y TTM')
 * for the scan's top-25 enrichment (Justin's call, 2026-11-01): the
 * screener's epsYoY is current-fiscal-year growth -- a different,
 * much smaller number -- while the severity growth signal and the
 * cheap-P/E trap are calibrated to the TTM figure the scorecard
 * uses. Fetching it for the 25 finalists makes the list and the
 * scorecard agree. Day-cached in the same sr_cyc_v1 entry. */
async function cycLoadTtmGrowth(T) {
  var all0 = lsGet(CYC_KEY, {});
  var hit = all0 && all0[T];
  if (hit && hit.day === new Date().toDateString() && isNum(hit.epsG)) return hit.epsG;
  try {
    var html = await relayFetch('https://finviz.com/stock?t=' + encodeURIComponent(T), {
      timeout: 20000,
      validate: function (t) { return t.indexOf('snapshot-td-label') !== -1; }
    });
    var g = parseNum(parseFinviz(html)['EPS Y/Y TTM']);
    if (!isNum(g)) return null;
    var all = lsGet(CYC_KEY, {});
    var cur = all[T] || { day: new Date().toDateString() };
    cur.epsG = g;
    all[T] = cur;
    lsSet(CYC_KEY, all);
    return g;
  } catch (e) { return null; }
}

/* Fresh EPS growth outlook for a scan finalist (2026-11-07, Justin's
 * ask after the Allstate miss): the same Nasdaq consensus FY pair the
 * scorecard uses (next fiscal year vs this fiscal year). The morning
 * re-rank re-scores the stored dataset, whose screener growth figure
 * can be days old; an earnings print in between flips it (Allstate's
 * went from strongly positive to -24% after its Nov 4 report), and
 * because the figure feeds BOTH scores (15 pts of Value, 20 pts of
 * Risk), one stale input swung its list score by 18 points. Day-
 * cached in the same sr_cyc_v1 entry as the TTM growth. */
/* The StockAnalysis forecast page's summary sentences carry an EPS
 * pair -- "EPS This Year 0.22 from 5.66 ..." / "EPS Next Year 3.75
 * from 0.22 ..." -- the same fiscal-year-over-fiscal-year definition
 * as the Nasdaq pair. Fallback outlook source when Nasdaq publishes
 * no yearly forecast (added 2026-11-10). */
function parseSAEpsSummary(html) {
  if (!html) return null;
  var txt = String(html).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  function grab(which) {
    var m = txt.match(new RegExp('EPS ' + which + ' Year\\s+(-?[\\d.]+)\\s+from\\s+-?[\\d.]+'));
    return m ? parseFloat(m[1]) : null;
  }
  var cur = grab('This'), nxt = grab('Next');
  return (isNum(cur) && isNum(nxt) && cur > 0) ? { cur: cur, nxt: nxt } : null;
}

async function cycLoadGrowthOutlook(T) {
  var all0 = lsGet(CYC_KEY, {});
  var hit = all0 && all0[T];
  if (hit && hit.epsNDay === new Date().toDateString() && isNum(hit.epsN)) return hit.epsN;
  try {
    var fc = await relayJSON('https://api.nasdaq.com/api/analyst/' + encodeURIComponent(T) + '/earnings-forecast?assetclass=stocks');
    var rows = ((fc && fc.data && fc.data.yearlyForecast && fc.data.yearlyForecast.rows) || [])
      .map(function (r) {
        return typeof r.consensusEPSForecast === 'number' ? r.consensusEPSForecast : parseNum(r.consensusEPSForecast);
      }).filter(function (v) { return isNum(v); });
    if (rows.length >= 2 && rows[0] > 0) {
      var g = (rows[1] / rows[0] - 1) * 100;
      var all = lsGet(CYC_KEY, {});
      var cur = all[T] || { day: new Date().toDateString() };
      cur.epsN = g;
      cur.epsNDay = new Date().toDateString();
      all[T] = cur;
      lsSet(CYC_KEY, all);
      return g;
    }
  } catch (e) { /* fall through to the StockAnalysis pair */ }
  try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/forecast/');
    var pair = parseSAEpsSummary(html);
    if (pair) {
      var g2 = (pair.nxt / pair.cur - 1) * 100;
      var all2 = lsGet(CYC_KEY, {});
      var cur2 = all2[T] || { day: new Date().toDateString() };
      cur2.epsN = g2;
      cur2.epsNDay = new Date().toDateString();
      all2[T] = cur2;
      lsSet(CYC_KEY, all2);
      return g2;
    }
  } catch (e) {}
  return null;
}

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

/* Cyclical severity overlay (Justin's spec, 2026-11-01): how
 * peak-cycle the current numbers look versus the company's own
 * history. Four 0-1 signals, averaged over those with data:
 * (a) current gross (or operating) margin vs its 5-10yr average --
 *     0 at <=1.5x, 1 at >=2.5x;
 * (b) worst peak-to-trough annual EPS drawdown -- 0 at none, 1 at
 *     >=50% (down-year count kept for display);
 * (c) trailing EPS growth -- 0 at <=100%, 1 at >=300%;
 * (d) revenue surge -- path top vs 2 years before it, 0 at <=1.5x,
 *     1 at >=2x (replaces the old boom-bust revenue test).
 * GATE: severity counts only when at least two signals are >= 0.25.
 * A cyclical-sector industry (memory, semicap, energy, materials,
 * shipping, autos) multiplies a gated severity by 1.15 (cap 1); the
 * sector flag alone never creates severity. Under 5 years of EPS
 * history drops signals (a) and (b) and flags limited history. */
var CYC_SECTOR_RE = /memory|semiconductor equipment|oil|petroleum|energy|coal|shipping|marine|automotive|auto manufacturers|auto parts|steel|metals|metal|mining|chemical|materials|aluminum|copper|gold|silver/;
function cyclicalSeverity(d) {
  var yrs = d.yearly || [];
  var epsYrs = yrs.filter(function (y) { return isNum(y.eps); });
  var limited = epsYrs.length < 5;
  var sig = { margin: null, epsDD: null, epsGrowth: null, revSurge: null };
  var det = { limitedHistory: limited, histYears: epsYrs.length };
  if (!limited) {
    var gmS = yrs.filter(function (y) { return isNum(y.gm); }).map(function (y) { return y.gm; });
    var cur = isNum(d.grossMargin) ? d.grossMargin : (gmS.length ? gmS[gmS.length - 1] : null);
    var series = gmS, kind = 'gross';
    if (series.length < 3 || !isNum(cur)) {
      var omS = yrs.filter(function (y) { return isNum(y.om); }).map(function (y) { return y.om; });
      if (omS.length >= 3) { series = omS; cur = omS[omS.length - 1]; kind = 'operating'; }
    }
    if (series.length >= 3 && isNum(cur)) {
      var win = series.slice(-10);
      var avg = win.reduce(function (a, b) { return a + b; }, 0) / win.length;
      if (avg > 0) {
        det.marginRatio = cur / avg; det.marginCur = cur; det.marginAvg = avg; det.marginKind = kind;
        sig.margin = clamp01((det.marginRatio - 1.5) / 1.0);
      }
    }
    if (epsYrs.length >= 3) {
      var peak = -Infinity, worst = 0, down = 0;
      epsYrs.forEach(function (y, i) {
        if (i > 0 && y.eps < epsYrs[i - 1].eps) down++;
        if (y.eps > peak) peak = y.eps;
        else if (peak > 0) worst = Math.max(worst, (peak - y.eps) / peak);
      });
      det.ddPct = worst * 100; det.downYears = down;
      sig.epsDD = clamp01(worst / 0.5);
    }
  }
  if (isNum(d.epsGrowthTTM)) { det.epsG = d.epsGrowthTTM; sig.epsGrowth = clamp01((d.epsGrowthTTM - 100) / 200); }
  var rp = d.revPath || [];
  if (rp.length >= 3) {
    var top = 0;
    for (var ti = 1; ti < rp.length; ti++) { if (rp[ti].rev > rp[top].rev) top = ti; }
    if (top >= 2 && rp[top - 2].rev > 0) {
      det.revRatio = rp[top].rev / rp[top - 2].rev;
      sig.revSurge = clamp01((det.revRatio - 1.5) / 0.5);
    }
  }
  var avail = [sig.margin, sig.epsDD, sig.epsGrowth, sig.revSurge].filter(isNum);
  var out = { signals: sig, detail: det, severity: 0, raw: null, gatePassed: false, sectorBoost: false, limitedHistory: limited, sigCount: 0, capped: false };
  if (!avail.length) return out;
  out.raw = avail.reduce(function (a, b) { return a + b; }, 0) / avail.length;
  if (avail.filter(function (v) { return v >= 0.25; }).length < 2) return out;
  out.gatePassed = true;
  var sev = out.raw;
  var txt = ((d.industry || '') + ' ' + (d.sector || '')).toLowerCase();
  if (CYC_SECTOR_RE.test(txt)) { sev = Math.min(1, sev * 1.15); out.sectorBoost = true; }
  /* Thin evidence caps confidence (Justin's call, 2026-11-01): with
   * fewer than three signals carrying data, severity cannot max out
   * -- it caps at 0.80. Two screaming signals on a short history
   * (SNDK: +786% growth and a revenue surge, with no margin or
   * drawdown record) still flag and cap the verdict, just not at a
   * perfect 1.00. */
  out.sigCount = avail.length;
  if (avail.length < 3 && sev > 0.8) { sev = 0.8; out.capped = true; }
  out.severity = sev;
  return out;
}

/* Forward earnings cliff (Justin's ask, 2026-11-15): the risk the
 * backward-looking checks miss -- earnings fall hard LATER in the
 * forecast, not in the next year (the EPS-trend factor's step). The
 * peak must be a forecast year; severity is the worst fall from
 * that peak to any later forecast year: no fall up to 10% = 0,
 * scaling to 1 at a 75% fall (a fall into losses always lands
 * there). Falls back to a stored severity (scan records carry
 * cliffSev) when the stock itself has no forecast path loaded. */
function fwdCliff(d) {
  var out = { severity: 0, known: false, stamped: false, peak: null, peakLabel: '', worst: null, worstLabel: '', drop: null };
  var pts = epsPoints(d).filter(function (p) { return p.kind === 'est' && isNum(p.eps); });
  if (pts.length < 2) {
    if (isNum(d.cliffSev)) { out.severity = Math.max(0, Math.min(1, d.cliffSev)); out.known = true; out.stamped = true; }
    return out;
  }
  out.known = true;
  var pi = 0;
  for (var i = 1; i < pts.length; i++) if (pts[i].eps > pts[pi].eps) pi = i;
  out.peak = pts[pi].eps; out.peakLabel = pts[pi].label;
  if (!(out.peak > 0) || pi >= pts.length - 1) return out;
  var w = Infinity, wl = '';
  for (var j = pi + 1; j < pts.length; j++) if (pts[j].eps < w) { w = pts[j].eps; wl = pts[j].label; }
  out.worst = w; out.worstLabel = wl;
  out.drop = (out.peak - w) / out.peak;
  if (out.drop <= 0.10) return out;
  out.severity = out.drop >= 0.75 ? 1 : (out.drop - 0.10) / 0.65;
  return out;
}

function riskScore(d, w) {
  var factors = [];
  /* pick(): first matching band wins. 'le' tables ascend (v <= limit);
   * 'ge' tables descend (v >= limit, or v > limit on a 'gt' row).
   * Returns the points AND which band matched, so the UI can show
   * the exact math behind every factor's points. mathFor() renders
   * that band as a sentence from the same table -- the words can
   * never drift from the numbers. */
  function pick(v, bands, ge) {
    for (var i = 0; i < bands.length; i++) {
      var hit = bands[i][2] === 'gt' ? v > bands[i][0] : (ge ? v >= bands[i][0] : v <= bands[i][0]);
      if (hit) return { pts: bands[i][1], idx: i };
    }
    return { pts: bands[bands.length - 1][1], idx: bands.length - 1 };
  }
  function limFmt(x) { return String(Math.round(x * 100) / 100); }
  function mathFor(display, bands, idx, ge, max, fmtL) {
    fmtL = fmtL || limFmt;
    var L = bands[idx][0], P = idx > 0 ? bands[idx - 1][0] : null, range;
    /* Plain words, no jargon (Justin's call, 2026-11-01): users do
     * not know what a "band" is, so the math reads as a sentence. */
    if (!ge) {
      if (idx === 0) range = fmtL(L) + ' or less';
      else if (!isFinite(L)) range = 'more than ' + fmtL(P);
      else range = 'more than ' + fmtL(P) + ', up to ' + fmtL(L);
    } else {
      var excl = bands[idx][2] === 'gt', pExcl = idx > 0 && bands[idx - 1][2] === 'gt';
      if (idx === 0) range = excl ? 'more than ' + fmtL(L) : fmtL(L) + ' or more';
      else if (!isFinite(L)) range = pExcl ? fmtL(P) + ' or less' : 'under ' + fmtL(P);
      else range = (excl ? 'more than ' + fmtL(L) : fmtL(L) + ' or more') + (pExcl ? ', up to ' : ', under ') + fmtL(P);
    }
    return display + ' \u2192 ' + range + ' \u2192 ' + bands[idx][1] + ' of ' + max + ' pts';
  }
  function rangeFor(bands, idx, ge, fmtL) {
    fmtL = fmtL || limFmt;
    var L = bands[idx][0], P = idx > 0 ? bands[idx - 1][0] : null, range;
    if (!ge) {
      if (idx === 0) range = fmtL(L) + ' or less';
      else if (!isFinite(L)) range = 'more than ' + fmtL(P);
      else range = 'more than ' + fmtL(P) + ', up to ' + fmtL(L);
    } else {
      var excl = bands[idx][2] === 'gt', pExcl = idx > 0 && bands[idx - 1][2] === 'gt';
      if (idx === 0) range = excl ? 'more than ' + fmtL(L) : fmtL(L) + ' or more';
      else if (!isFinite(L)) range = pExcl ? fmtL(P) + ' or less' : 'under ' + fmtL(P);
      else range = (excl ? 'more than ' + fmtL(L) : fmtL(L) + ' or more') + (pExcl ? ', up to ' : ', under ') + fmtL(P);
    }
    return range;
  }
  function add(name, value, display, max, pk, note, bands, ge, fmtL) {
    /* sMath is the same sentence in safety points (max - pts): the
     * UI shows Safety since 2026-11-20, so the factor table's math
     * has to speak safety too. */
    factors.push({ name: name, value: value, display: display, max: max, pts: pk.pts, note: note || '', math: mathFor(display, bands, pk.idx, ge, max, fmtL), sMath: display + ' \u2192 ' + rangeFor(bands, pk.idx, ge, fmtL) + ' \u2192 ' + (max - pk.pts) + ' of ' + max + ' safety pts' });
  }
  function pctL(x) { return limFmt(x) + '%'; }
  if (isNum(d.beta) && d.beta > 0) {
    var bBeta = [[0.5, 1], [0.8, 3], [1, 4], [1.3, 6], [1.6, 8], [2, 9], [Infinity, 10]];
    add('Beta (volatility)', d.beta, fmtNum(d.beta, 2), 10,
      pick(d.beta, bBeta, false), 'How hard the stock swings vs the market', bBeta, false);
  }
  if (isNum(d.debtEq) && d.debtEq >= 0) {
    var bDe = [[0.1, 0], [0.4, 5], [0.8, 10], [1.5, 15], [3, 19], [Infinity, 25]];
    add('Debt / Equity', d.debtEq, fmtNum(d.debtEq, 2), 25,
      pick(d.debtEq, bDe, false), 'More debt = less room when things go wrong', bDe, false);
  }
  if (isNum(d.profitMargin)) {
    var bPm = [[-10, 20], [0, 17], [5, 13], [10, 9], [15, 4], [25, 3], [Infinity, 0]];
    add('Profit margin', d.profitMargin, fmtNum(d.profitMargin, 1) + '%', 20,
      pick(d.profitMargin, bPm, false), 'Loss-making means no cushion', bPm, false, pctL);
  }
  if (isNum(d.marketCap) && d.marketCap > 0) {
    var bSize = [[2e9, 15], [1e10, 12], [5e10, 8], [2e11, 3], [Infinity, 0]];
    add('Company size', d.marketCap, fmtCap(d.marketCap), 15,
      pick(d.marketCap, bSize, false), 'Small companies fail more often than giants', bSize, false, fmtCap);
  }
  if (isNum(d.epsGrowthNextY)) {
    var bEps = [[-25, 20], [-10, 16], [0, 11], [10, 4], [25, 1], [Infinity, 0]];
    add('EPS trend, next yr', d.epsGrowthNextY, fmtPct(d.epsGrowthNextY), 20,
      pick(d.epsGrowthNextY, bEps, false), 'Falling earnings are where the danger starts', bEps, false, pctL);
  }
  if (isNum(d.currentRatio) && d.currentRatio > 0) {
    var bCr = [[0.8, 10], [1, 8], [1.5, 5], [2, 3], [Infinity, 0]];
    add('Current ratio', d.currentRatio, fmtNum(d.currentRatio, 2), 10,
      pick(d.currentRatio, bCr, false), 'Can it pay its near-term bills?', bCr, false);
  }
  applyWeights(factors, resolveWeights(w).risk);
  var got = factors.reduce(function (s, f) { return s + f.pts; }, 0);
  var maxAvailable = factors.reduce(function (s, f) { return s + f.max; }, 0);
  // The six factors' weights sum to a true 100 (Justin's call,
  // 2026-11-01, superseding the morning's keep-the-dead-20 choice):
  // Beta 10, Debt/Equity 25, Profit margin 20, Company size 15,
  // EPS trend 20, Current ratio 10. The denominator is simply the
  // points available from the factors that have data.
  var base = maxAvailable > 0 ? Math.round(got / maxAvailable * 100) : null;
  // Cyclical overlay (2026-11-01): final = base + (100 - base) x
  // severity x 0.6. Severity 0 leaves the base untouched, exactly.
  var cyc = cyclicalSeverity(d);
  var afterCyc = base;
  if (base != null && cyc.severity > 0) afterCyc = Math.round(base + (100 - base) * cyc.severity * 0.6);
  // Forward-cliff overlay (2026-11-15): the same treatment for a
  // cliff visible in the forecast instead of in history -- it
  // stacks on whatever the cyclical overlay left.
  var cliff = fwdCliff(d);
  var score = afterCyc;
  if (afterCyc != null && cliff.severity > 0) score = Math.round(afterCyc + (100 - afterCyc) * cliff.severity * 0.6);
  var verdict = null;
  if (score != null) verdict = score <= 25 ? 'Low risk' : score <= 45 ? 'Moderate risk' : score <= 65 ? 'Elevated risk' : 'High risk';
  return { factors: factors, got: got, maxAvailable: maxAvailable, base: base, score: score, verdict: verdict, cyc: cyc, cycAdj: base != null ? afterCyc - base : null, cliff: cliff, cliffAdj: afterCyc != null ? score - afterCyc : null };
}

/* Display flip (Justin's call, 2026-11-20): everywhere a person
 * reads the number it is SAFETY = 100 - risk, so higher is better,
 * same as Value and Overall. riskScore() itself, the shared scan,
 * the R/R ratio and every internal formula keep the risk
 * direction -- only the presentation flips. The verdict words
 * still name the risk level (a low safety score IS elevated
 * risk), and safetyClass picks the same banner colors the risk
 * bands always produced. */
function safetyOf(rk) { return rk && isNum(rk.score) ? 100 - rk.score : null; }
function safetyClass(s) { return s >= 75 ? 'risk-low' : s >= 55 ? 'risk-mod' : s >= 35 ? 'risk-elev' : 'risk-high'; }

function valueScreen(d) {
  return [
    { label: 'Market cap over $5B', test: isNum(d.marketCap) ? (d.marketCap > 5e9) : null, value: fmtCap(d.marketCap) },
    { label: 'Forward P/E under 10', test: isNum(d.forwardPE) ? (d.forwardPE < 10) : null, value: isNum(d.forwardPE) ? fmtNum(d.forwardPE, 2) : '—' },
    { label: 'PEG under 0.75', test: isNum(d.peg) ? (d.peg < 0.75) : null, value: isNum(d.peg) ? fmtNum(d.peg, 2) : '—' },
    { label: '25%+ below 52-wk high', test: isNum(d.pctBelowHigh) ? (d.pctBelowHigh >= 25) : null, value: isNum(d.pctBelowHigh) ? fmtNum(d.pctBelowHigh, 1) + '% below' : '—' },
    { label: 'Not a cheap-P/E trap', test: (isNum(d.forwardPE) && isNum(d.epsGrowthTTM)) ? !cheapPeTrap(d) : null, value: cheapPeTrap(d) ? 'Fwd P/E ' + fmtNum(d.forwardPE, 1) + ' \u00b7 EPS +' + fmtNum(d.epsGrowthTTM, 0) + '% \u2014 peak earnings?' : ((isNum(d.forwardPE) && isNum(d.epsGrowthTTM)) ? 'No trap pattern' : '—') }
  ];
}

/* Risk screen: the mirror of the value screen — binary safety checks
 * where a pass means the check is CLEAR. Same chip treatment; unknown
 * data shows '?' and never guesses. (Justin's ask, 2026-10-26.) */
function riskScreen(d) {
  var cyc = cyclicalSeverity(d);
  var cycTestable = !!(cyc && cyc.raw !== null && cyc.raw !== undefined);
  var cliff = fwdCliff(d);
  return [
    { label: 'Debt / Equity at or under 1', test: isNum(d.debtEq) ? (d.debtEq <= 1) : null, value: isNum(d.debtEq) ? fmtNum(d.debtEq, 2) : '\u2014' },
    { label: 'Profitable (margin above 0)', test: isNum(d.profitMargin) ? (d.profitMargin > 0) : null, value: isNum(d.profitMargin) ? fmtNum(d.profitMargin, 1) + '%' : '\u2014' },
    { label: 'Current ratio at or above 1', test: isNum(d.currentRatio) ? (d.currentRatio >= 1) : null, value: isNum(d.currentRatio) ? fmtNum(d.currentRatio, 2) : '\u2014' },
    { label: 'Beta at or under 1.5', test: isNum(d.beta) ? (d.beta <= 1.5) : null, value: isNum(d.beta) ? fmtNum(d.beta, 2) : '\u2014' },
    { label: 'EPS growing next year', test: isNum(d.epsGrowthNextY) ? (d.epsGrowthNextY >= 0) : null, value: isNum(d.epsGrowthNextY) ? fmtPct(d.epsGrowthNextY) : '\u2014' },
    { label: 'No cyclical earnings peak', test: cycTestable ? (cyc.severity < 0.5) : null, value: cycTestable ? 'Severity ' + fmtNum(cyc.severity, 2) + ' of 1' : '\u2014' },
    { label: 'No earnings cliff in the forecast', test: cliff.known ? (cliff.severity < 0.5) : null, value: cliff.known ? 'Severity ' + fmtNum(cliff.severity, 2) + ' of 1' : '\u2014' }
  ];
}

/* Flags (2026-11-19, Justin's call): the value screen is cut and the
 * risk screen's factor restatements went with it. What survives is
 * the guardrails — three warnings that are NOT score factors, shown
 * only when they fire. No flags = no section; the absence is the
 * all-clear. (valueScreen/riskScreen above stay exported for the
 * test harnesses but are no longer rendered anywhere.) */
function flagsFor(d) {
  var flags = [];
  if (isNum(d.forwardPE) && isNum(d.epsGrowthTTM) && cheapPeTrap(d)) {
    flags.push({ name: 'Cheap-P/E trap', why: 'Forward P/E ' + fmtNum(d.forwardPE, 1) + ' with EPS up ' + fmtNum(d.epsGrowthTTM, 0) + '% in a year — the cheap price is riding peak earnings.' });
  }
  var cyc = cyclicalSeverity(d);
  if (cyc && cyc.raw !== null && cyc.raw !== undefined && cyc.severity >= 0.5) {
    flags.push({ name: 'Cyclical earnings peak', why: 'Earnings look like a cycle high vs its own history (severity ' + fmtNum(cyc.severity, 2) + ' of 1) — margins and EPS usually fall back from here.' });
  }
  var cliff = fwdCliff(d);
  if (cliff.known && cliff.severity >= 0.5) {
    flags.push({ name: 'Earnings cliff ahead', why: (isNum(cliff.peak) && isNum(cliff.worst))
      ? 'Forecast EPS peaks at ' + fmtNum(cliff.peak) + ' (' + cliff.peakLabel + '), then falls to ' + fmtNum(cliff.worst) + ' by ' + cliff.worstLabel + '.'
      : 'Forecast EPS falls hard after its peak (severity ' + fmtNum(cliff.severity, 2) + ' of 1).' });
  }
  return flags;
}
function flagsHtml(d) {
  var flags = flagsFor(d);
  if (!flags.length) return '';
  var html = '<div class="section-h">Flags</div><div class="flag-list">';
  flags.forEach(function (f) {
    html += '<div class="flag-row">' + ico(ICO_ALERT, 'ico-sm') + '<span><strong>' + esc(f.name) + '</strong><br><span class="factor-note">' + esc(f.why) + '</span></span></div>';
  });
  return html + '</div>';
}

/* EPS trajectory: TTM actual + consensus forecasts; cliff = a later year
 * falls 10%+ below the running peak, or next year drops vs TTM. */
function epsTrajectory(d) {
  var pts = epsPoints(d);
  var warning = null;
  if (pts.length >= 2) {
    var peak = -Infinity, peakLabel = '';
    for (var i = 0; i < pts.length; i++) {
      if (pts[i].kind !== 'est') continue; // future peaks only -- see epsCliffInfo
      if (pts[i].eps > peak) { peak = pts[i].eps; peakLabel = pts[i].label; }
      else if (peak > 0 && pts[i].eps < peak * 0.90) {
        warning = 'Earnings cliff in consensus: EPS peaks at ' + fmtNum(peak) + ' (' + peakLabel +
          ') then falls to ' + fmtNum(pts[i].eps) + ' by ' + pts[i].label + ' (' +
          fmtPct((pts[i].eps / peak - 1) * 100) + '). Cheap multiples on peak earnings are how value traps happen — check whether the peak is cyclical.';
        break;
      }
    }
    if (!warning) {
      var pc = epsPossibleCliff(d);
      if (pc) {
        warning = pc.lookback
          ? 'Possible cliff — only 2 years of estimates. EPS already exploded ' + fmtPct(pc.gB, 0) + ' vs ' + pc.lookback + ', and growth inside the window is fading (' + fmtPct(pc.g1, 0) + ' next year, then ' + fmtPct(pc.g2, 0) + '). The peak may sit just past the forecast window, so this counts as a cliff.'
          : 'Possible cliff — only 2 years of estimates. EPS explodes ' + fmtPct(pc.g1, 0) + ' next year (' + pc.fy1Label +
            '), then growth slows to ' + fmtPct(pc.g2, 0) + ' (' + pc.fy2Label + '). The peak may sit just past the forecast window, so this counts as a cliff.';
      }
    }
    if (!warning && pts[1].eps < pts[0].eps) {
      warning = 'Consensus has earnings falling next year (' + fmtNum(pts[0].eps) + ' → ' + fmtNum(pts[1].eps) +
        '). A low forward multiple on shrinking earnings is not the same as cheap.';
    }
  }
  return { points: pts, warning: warning };
}

/* ============================== SVG charts ============================== */
function barChartSVG(pts, w, h) {
  w = w || 640; h = h || 190;
  if (!pts.length) return '';
  var padB = 26, padT = 22, padX = 8;
  var max = Math.max.apply(null, pts.map(function (p) { return p.eps; }).concat([0]));
  var min = Math.min.apply(null, pts.map(function (p) { return p.eps; }).concat([0]));
  var span = (max - min) || 1;
  if (min < 0) padB = 38;
  var bw = (w - padX * 2) / pts.length;
  var zeroY = padT + (max / span) * (h - padT - padB);
  // The TTM (actual) bar and the value labels use CSS variables
  // (--chart-actual / --chart-val) rather than baked-in hex: variables
  // follow the live theme, so switching dark/light after the chart is
  // drawn can never strand pale-on-white (or dark-on-black) paint. 
  var out = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="EPS trajectory chart">';
  out += '<line x1="' + padX + '" y1="' + zeroY + '" x2="' + (w - padX) + '" y2="' + zeroY + '" stroke="#d8c98f" stroke-width="1"/>';
  pts.forEach(function (p, i) {
    var bh = Math.abs(p.eps) / span * (h - padT - padB);
    var x = padX + i * bw + bw * 0.16, bwid = bw * 0.68;
    var y = p.eps >= 0 ? zeroY - bh : zeroY;
    var fillAttr = p.kind === 'actual' ? 'style="fill:var(--chart-actual)"' : 'fill="url(#goldGrad)"';
    out += '<rect class="eps-bar" data-i="' + i + '" x="' + x + '" y="' + y + '" width="' + bwid + '" height="' + Math.max(bh, 1.5) + '" rx="4" ' + fillAttr + '/>';
    var vy = p.eps >= 0 ? y - 5 : y + bh + 13;
    out += '<text x="' + (x + bwid / 2) + '" y="' + vy + '" text-anchor="middle" font-size="12" font-weight="800" style="fill:var(--chart-val)">' + fmtNum(p.eps, Math.abs(p.eps) >= 100 ? 0 : 2) + '</text>';
    out += '<text x="' + (x + bwid / 2) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="12" font-weight="700" fill="#77705f">' + esc(p.label) + (p.kind === 'est' ? ' est' : '') + '</text>';
  });
  /* Full-column tap targets over the bars (Justin's ask,
   * 2026-11-28): tapping a forecast bar shows how many analysts'
   * estimates it rests on in the readout under the chart. */
  pts.forEach(function (p, i) {
    out += '<rect class="eps-hit" data-i="' + i + '" x="' + (padX + i * bw) + '" y="0" width="' + bw + '" height="' + h + '" fill="transparent"/>';
  });
  out += '<defs><linearGradient id="goldGrad" x1="0" y1="0" x2="1" y2="0">' +
    '<stop offset="0%" stop-color="#B46A11"/><stop offset="33%" stop-color="#D68D15"/>' +
    '<stop offset="68%" stop-color="#E7AC18"/><stop offset="99%" stop-color="#F8C73D"/></linearGradient></defs>';
  out += '</svg>';
  return out;
}
/* ================= price chart: pinch-zoom time window =================
 * Justin's ask (2026-11-07): pinch to zoom in and out on TIME and get
 * rid of the static 1Y / 5Y / 10Y / ALL buttons. The chart now shows a
 * time window over a ladder of series -- daily bars for the last year,
 * weekly for 5 years, monthly for all time. The finest tier covering
 * the window draws it; a coarser tier stands in until a finer one has
 * loaded. One finger still scrubs; two fingers pinch (and drag) the
 * window; the mouse wheel zooms on desktop; double-tap resets to the
 * default 1-year view. The window never extends past the data that
 * has actually loaded -- the ladder fetches run in the background, so
 * zooming out unlocks as the longer history lands. */
var PX_MIN_SPAN = 10 * 86400; // seconds: never zoom past ~10 days
var PX_TIERS = [ // finest first; wantSpan = the widest window this tier should draw
  { key: 'hist1d', tsKey: 'hist1dTs', range: '1d', interval: '5m', wantSpan: 2 * 86400, tight: true },
  { key: 'histD', tsKey: 'histDTs', range: '1y', interval: '1d', wantSpan: 370 * 86400 },
  { key: 'history', tsKey: 'historyTs', range: null, interval: null, wantSpan: 370 * 86400 },
  { key: 'hist5w', tsKey: 'hist5wTs', range: '5y', interval: '1wk', wantSpan: 5 * 366 * 86400 },
  { key: 'histMax', tsKey: 'histMaxTs', range: 'max', interval: '1mo', wantSpan: Infinity }
];
var PX_MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var scWin = null;       // {start, end} epoch seconds; null = default window
var scWinTicker = null; // the ticker scWin belongs to

function pxTierSeries(d, tier) {
  var closes = d[tier.key], ts = d[tier.tsKey];
  if (!closes || !ts || closes.length < 2 || ts.length !== closes.length) return null;
  return { tier: tier, closes: closes, ts: ts };
}
function pxDesiredTier(span) {
  for (var i = 0; i < PX_TIERS.length; i++) { if (span <= PX_TIERS[i].wantSpan) return PX_TIERS[i]; }
  return PX_TIERS[PX_TIERS.length - 1];
}
function pxBounds(d) {
  var start = null, end = null;
  PX_TIERS.forEach(function (tier) {
    var s = pxTierSeries(d, tier);
    if (!s) return;
    if (start == null || s.ts[0] < start) start = s.ts[0];
    if (end == null || s.ts[s.ts.length - 1] > end) end = s.ts[s.ts.length - 1];
  });
  return start == null ? null : { start: start, end: end };
}
function pxPickSeries(d, win) {
  var longest = null;
  for (var i = 0; i < PX_TIERS.length; i++) {
    var s = pxTierSeries(d, PX_TIERS[i]);
    if (!s) continue;
    var span = s.ts[s.ts.length - 1] - s.ts[0];
    if (!longest || span > longest.span) longest = { s: s, span: span };
    var tol = PX_TIERS[i].tight ? 900 : 172800;
    if (s.ts[0] <= win.start + tol && s.ts[s.ts.length - 1] >= win.end - tol) return s;
  }
  return longest ? longest.s : null;
}
function pxDefaultWin(d) {
  var b = pxBounds(d);
  if (!b) return null;
  return { start: Math.max(b.start, b.end - 365 * 86400), end: b.end };
}
/* Range snap presets (Justin's ask, 2026-11-28): a small dropdown
 * on the price chart jumps the window to a fixed horizon. 1D is the
 * last trading session on the intraday tier; the rest count back
 * from the latest data point and clamp to whatever history exists. */
var PX_RANGES = [
  { key: '1D', days: 0 },
  { key: '1W', days: 7 },
  { key: '1M', days: 30 },
  { key: '1Y', days: 365 },
  { key: '5Y', days: 1826 },
  { key: '10Y', days: 3652 }
];
var scRangePreset = '1Y';
function pxSyncRangeLabel(d) {
  var label = $('sc-range-label');
  if (label) label.textContent = scRangePreset || (scWin ? pxSpanLabel(scWin, d) : '1Y');
  var menu = $('sc-range-menu');
  if (menu) menu.querySelectorAll('[data-range]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-range') === scRangePreset); });
}
async function pxSnapRange(d, key) {
  var b = pxBounds(d);
  if (!b) return;
  if (key === '1D') {
    var tier = PX_TIERS[0];
    var s = pxTierSeries(d, tier);
    if (s) {
      /* A series from a previous day is stale on a trading day:
       * drop it and refetch (weekends keep Friday's session). */
      var gd = new Date().getDay();
      if (new Date(s.ts[s.ts.length - 1] * 1000).toDateString() !== new Date().toDateString() && gd !== 0 && gd !== 6) { delete d[tier.key]; delete d[tier.tsKey]; s = null; }
    }
    if (!s) { await pxEnsureTier(d, tier); s = pxTierSeries(d, tier); }
    if (!s) return; // no intraday data: leave the chart where it is
    scRangePreset = '1D';
    scWin = pxClampWin(d, { start: s.ts[0], end: s.ts[s.ts.length - 1] });
  } else {
    var days = 365;
    PX_RANGES.forEach(function (r) { if (r.key === key) days = r.days; });
    scRangePreset = key;
    scWin = pxClampWin(d, { start: b.end - days * 86400, end: b.end });
    if (days * 86400 < PX_MIN_SPAN) scWin = { start: Math.max(b.start, b.end - days * 86400), end: b.end };
  }
  renderScChart(d);
}
var _pxRangeDoc = null;
function bindPxRange(d) {
  var btn = $('sc-range-btn'), menu = $('sc-range-menu');
  if (!btn || !menu || btn._pxBound) return;
  btn._pxBound = true;
  function setOpen(open) {
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    ddAnimBody(menu, open);
    if (open) pxSyncRangeLabel(d);
  }
  btn.addEventListener('click', function () {
    pkOpen({
      title: 'Price range',
      options: PX_RANGES.map(function (r) { return { v: r.key, label: r.key }; }),
      value: scRangePreset,
      onPick: function (v) { pxSnapRange(d, v); }
    });
  });
  menu.querySelectorAll('[data-range]').forEach(function (opt) {
    opt.addEventListener('click', function () { setOpen(false); pxSnapRange(d, opt.getAttribute('data-range')); });
  });
  if (_pxRangeDoc) document.removeEventListener('pointerdown', _pxRangeDoc, true);
  _pxRangeDoc = function (e) {
    if (!menu.hidden && !e.target.closest('.px-range-wrap')) setOpen(false);
  };
  document.addEventListener('pointerdown', _pxRangeDoc, true);
  menu.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
}
function pxClampWin(d, win) {
  var b = pxBounds(d);
  if (!b || !win) return win;
  var maxSpan = Math.max(b.end - b.start, PX_MIN_SPAN);
  var minSpan = PX_MIN_SPAN;
  /* A window sitting on the intraday session may be as short as
   * the session itself (the 1D range snap). */
  var iday0 = PX_TIERS[0].tight ? pxTierSeries(d, PX_TIERS[0]) : null;
  if (iday0 && win.start >= iday0.ts[0] - 900 && win.end <= iday0.ts[iday0.ts.length - 1] + 900) {
    minSpan = Math.min(minSpan, Math.max(1800, iday0.ts[iday0.ts.length - 1] - iday0.ts[0]));
  }
  if (scWin && scWin.end - scWin.start > 0 && scWin.end - scWin.start < minSpan) minSpan = scWin.end - scWin.start;
  var span = Math.min(Math.max(win.end - win.start, minSpan), maxSpan);
  var start = win.start, end = start + span;
  if (start < b.start) { start = b.start; end = start + span; }
  if (end > b.end) { end = b.end; start = end - span; }
  if (start < b.start) start = b.start;
  return { start: start, end: end };
}
function pxSpanLabel(win, d) {
  var span = win.end - win.start;
  /* "All time" only when the window covers the full-history series
   * itself -- with just the 1-year series loaded, the plain bounds
   * would mislabel the default view as all time. */
  var full = pxTierSeries(d, PX_TIERS[PX_TIERS.length - 1]);
  if (full && win.start <= full.ts[0] + 172800 && win.end >= full.ts[full.ts.length - 1] - 172800) return 'All time';
  var days = span / 86400;
  if (days >= 350 && days <= 380) return '1 year';
  if (days >= 730) { var yrs = Math.round(days / 365.25 * 10) / 10; return (yrs % 1 === 0 ? String(Math.round(yrs)) : String(yrs)) + ' years'; }
  if (days >= 60) return Math.round(days / 30.44) + ' months';
  if (days >= 14) return Math.round(days / 7) + ' weeks';
  return Math.max(1, Math.round(days)) + ' days';
}
function pxDateLabel(ts, spanDays) {
  var dt = new Date(ts * 1000);
  if (spanDays > 400) return PX_MONS[dt.getMonth()] + ' ' + dt.getFullYear();
  return PX_MONS[dt.getMonth()] + ' ' + dt.getDate() + ', ' + dt.getFullYear();
}
/* Slice the picked series to the window, keeping one point just
 * outside each edge so the line always spans the full width. */
/* Smooth the drawn line (Justin's ask, 2026-11-28, from X's stock
 * charts): raw closes joined by straight segments read jagged, so
 * the slice points are densified with a Catmull-Rom pass -- the
 * curve runs through every real close (scrub readouts at a data
 * point stay exact), and each sample is clamped to its segment's
 * endpoint range so the curve can never overshoot the data. The
 * scrub and pinch geometry consume these same points, so the dot
 * rides the visible line. */
function pxSmoothPts(pts) {
  if (!pts || pts.length < 3) return pts;
  var n = pts.length;
  var sub = Math.max(1, Math.min(16, Math.round(720 / (n - 1))));
  if (sub < 2) return pts;
  var out = [pts[0]];
  for (var i = 0; i < n - 1; i++) {
    var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    var lo = Math.min(p1.c, p2.c), hi = Math.max(p1.c, p2.c);
    for (var k = 1; k < sub; k++) {
      var t = k / sub, t2 = t * t, t3 = t2 * t;
      var c = 0.5 * ((2 * p1.c) + (-p0.c + p2.c) * t + (2 * p0.c - 5 * p1.c + 4 * p2.c - p3.c) * t2 + (-p0.c + 3 * p1.c - 3 * p2.c + p3.c) * t3);
      if (c < lo) c = lo; else if (c > hi) c = hi;
      out.push({ ts: p1.ts + (p2.ts - p1.ts) * t, c: c });
    }
    out.push(p2);
  }
  return out;
}
function pxSlice(d, win) {
  var s = pxPickSeries(d, win);
  if (!s) return null;
  var before = null, after = null, inside = [];
  for (var i = 0; i < s.closes.length; i++) {
    var ts = s.ts[i];
    if (ts < win.start) { before = { ts: ts, c: s.closes[i] }; continue; }
    if (ts > win.end) { after = { ts: ts, c: s.closes[i] }; break; }
    inside.push({ ts: ts, c: s.closes[i] });
  }
  var pts = (before ? [before] : []).concat(inside, after ? [after] : []);
  return { tier: s.tier, pts: pxSmoothPts(pts), inside: inside, series: s };
}
/* Fetch one ladder tier from Yahoo (mirrors the old ensureRangeHist:
 * stored on the record and written through to the quote cache).
 * Concurrent calls share one flight; a settled flight clears its key
 * so a failure can be retried by the next gesture. */
function pxEnsureTier(d, tier) {
  if (!tier.range) return Promise.resolve(!!pxTierSeries(d, tier));
  if (pxTierSeries(d, tier)) return Promise.resolve(true);
  d._pxLoad = d._pxLoad || {};
  if (d._pxLoad[tier.key]) return d._pxLoad[tier.key];
  var p = (async function () {
    try {
      var ch = await relayJSON('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(d.ticker) + '?range=' + tier.range + '&interval=' + tier.interval);
      var res = ch && ch.chart && ch.chart.result && ch.chart.result[0];
      if (!res) return false;
      var rawCloses = (res.indicators && res.indicators.quote && res.indicators.quote[0].close) || [];
      var rawTs = res.timestamp || [];
      var ft = (res.meta && isNum(res.meta.firstTradeDate)) ? res.meta.firstTradeDate : null;
      var closes = [], tsArr = [];
      rawCloses.forEach(function (c, i) {
        var t = rawTs[i];
        if (!isNum(c) || !isNum(t)) return;
        if (ft && t < ft - 86400) return; // pre-listing padded bar (see srcYahoo)
        closes.push(c); tsArr.push(t);
      });
      if (closes.length < 2) return false;
      d[tier.key] = closes;
      d[tier.tsKey] = tsArr;
      try {
        var cache = lsGet(CACHE_KEY, {});
        if (cache[d.ticker] && cache[d.ticker].data) {
          cache[d.ticker].data[tier.key] = closes;
          cache[d.ticker].data[tier.tsKey] = tsArr;
          lsSet(CACHE_KEY, cache);
        }
      } catch (e) {}
      return true;
    } catch (e) { return false; }
  })();
  d._pxLoad[tier.key] = p;
  p.then(function () { if (d._pxLoad) delete d._pxLoad[tier.key]; });
  return p;
}
function pxRightLabel(d, win, slice) {
  var b = pxBounds(d);
  var spanDays = (win.end - win.start) / 86400;
  var lastPt = slice.pts[slice.pts.length - 1];
  if (b && win.end >= b.end - 3600) {
    var sc = slice.series.closes;
    return 'now \u00b7 ' + fmtNum(sc[sc.length - 1]);
  }
  var near = slice.inside.length ? slice.inside[slice.inside.length - 1] : lastPt;
  return pxDateLabel(win.end, spanDays) + (near ? ' \u00b7 ' + fmtNum(near.c) : '');
}
function pxChartSVG(d, win, slice) {
  var W = 640, H = 343, padT = 16, padB = 20, padX = 6; // 30% taller (2026-11-07: 264 -> 343)
  var pts = slice.pts;
  var max = -Infinity, min = Infinity;
  pts.forEach(function (p) { if (p.c > max) max = p.c; if (p.c < min) min = p.c; });
  var spanY = (max - min) || 1;
  var X = function (ts) { return padX + (ts - win.start) / (win.end - win.start) * (W - padX * 2); };
  var Y = function (v) { return padT + (max - v) / spanY * (H - padT - padB); };
  var line = pts.map(function (p) { return X(p.ts).toFixed(1) + ',' + Y(p.c).toFixed(1); }).join(' ');
  var area = line + ' ' + X(pts[pts.length - 1].ts).toFixed(1) + ',' + (H - padB) + ' ' + X(pts[0].ts).toFixed(1) + ',' + (H - padB);
  var spanDays = (win.end - win.start) / 86400;
  var out = '<svg class="px-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Price chart">';
  /* Gold gradient under the line (Justin's ask, 2026-11-28 -- X's
   * charts fill green; ours is gold). */
  out += '<defs><linearGradient id="px-goldfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F8C73D" stop-opacity=".34"/><stop offset="1" stop-color="#F8C73D" stop-opacity="0"/></linearGradient></defs>';
  out += '<polygon class="px-area" points="' + area + '" fill="url(#px-goldfill)"/>';
  if (isNum(d.high52) && spanDays <= 400) {
    var hy = Y(Math.min(d.high52, max));
    out += '<g class="px-hi52"><line class="px-hi-line" x1="' + padX + '" y1="' + hy + '" x2="' + (W - padX) + '" y2="' + hy + '" stroke="#B46A11" stroke-width="1.4" stroke-dasharray="5 4"/>' +
      '<text class="px-hi-lab" x="' + (W - padX) + '" y="' + (hy - 4) + '" text-anchor="end" font-size="12" font-weight="800" fill="#B46A11">52-wk high ' + fmtMoney(d.high52) + '</text></g>';
  }
  out += '<polyline class="px-line" points="' + line + '" fill="none" style="stroke:var(--chart-line)" stroke-width="2.2" stroke-linejoin="round"/>';
  out += '<text class="px-lab-l" x="' + padX + '" y="' + (H - 5) + '" font-size="12" font-weight="700" fill="#77705f">' + pxDateLabel(win.start, spanDays) + '</text>' +
    '<text class="px-lab-r" x="' + (W - padX) + '" y="' + (H - 5) + '" text-anchor="end" font-size="12" font-weight="700" fill="#77705f">' + pxRightLabel(d, win, slice) + '</text>';
  out += '<g class="px-scrub" style="display:none"><line class="px-scrub-line" y1="' + padT + '" y2="' + (H - padB) + '" stroke-width="1" stroke-dasharray="4 4" style="stroke:var(--muted)"/>' +
    '<circle class="px-scrub-halo" r="11" style="fill:var(--chart-line)" opacity=".18"/><circle class="px-scrub-dot" r="5.6" style="fill:var(--chart-line)" stroke="#0d0d0f" stroke-width="1.6"/></g>' +
    '<rect class="px-scrub-zone" x="0" y="0" width="' + W + '" height="' + (H - padB + 4) + '" fill="transparent" style="touch-action:none"/>';
  out += '</svg>';
  return out;
}

function renderScChart(d) {
  var box = $('sc-chart-box');
  if (!box) return;
  if (scWinTicker !== d.ticker) { scWin = null; scRangePreset = '1Y'; scWinTicker = d.ticker; }
  if (!d.history || d.history.length < 2) {
    box.innerHTML = '<div class="status">Price history is not available for this one.</div>';
    return;
  }
  if (!scWin) scWin = pxDefaultWin(d);
  scWin = pxClampWin(d, scWin);
  pxSyncRangeLabel(d);
  var slice = pxSlice(d, scWin);
  if (!slice || slice.pts.length < 2) {
    box.innerHTML = '<div class="status">No prices in this window.</div>';
    return;
  }
  box.innerHTML = '<div id="sc-chart-read" class="pf-bench-read"></div>' +
    '<div class="chart-wrap">' + pxChartSVG(d, scWin, slice) + '</div>';
  bindPriceChart(d);
  bindPxRange(d);
  // Ladder upkeep: fetch the tier this span wants, and the full
  // history (it sets the zoom-out limit), in the background. If a
  // finer tier lands for the current window, redraw with it.
  var drawnTier = slice.tier;
  [pxDesiredTier(scWin.end - scWin.start), PX_TIERS[PX_TIERS.length - 1]].forEach(function (tier) {
    if (!tier.range || pxTierSeries(d, tier)) return;
    pxEnsureTier(d, tier).then(function (ok) {
      if (!ok || lastStock !== d) return;
      scWin = pxClampWin(d, scWin);
      var now = pxPickSeries(d, scWin);
      if (now && now.tier !== drawnTier) renderScChart(d);
    });
  });
}

/* Gestures for the scorecard price chart: one finger scrubs (dashed
 * crosshair + readout), two fingers pinch the time window (spread =
 * zoom in on a shorter span, together = zoom out; the window follows
 * the pinch center, so a two-finger drag pans through time too).
 * During a pinch the existing SVG is updated in place -- rebuilding
 * it would destroy the element holding the pointer capture. A full
 * re-render happens once, when the gesture ends, if a finer data
 * tier is needed. Double-tap resets to the 1-year default. */
/* Haptic feedback for chart gestures. A web app cannot ring the
 * Taptic Engine directly: Android honours navigator.vibrate, while
 * on iOS the only web route is toggling a native switch control,
 * which makes the system emit its selection tick — so a hidden
 * switch input is kept around for that. Best-effort and
 * rate-limited; unsupported platforms simply stay silent. */
var _hapticSw = null, _hapticLast = 0;
function hapticTick() {
  var now = Date.now();
  if (now - _hapticLast < 25) return;
  _hapticLast = now;
  try {
    if (navigator.vibrate) { navigator.vibrate(8); return; }
    if (typeof document === 'undefined' || !document.createElement || !document.body) return;
    if (!_hapticSw) {
      var sw = document.createElement('input');
      sw.type = 'checkbox';
      sw.setAttribute('switch', '');
      sw.setAttribute('aria-hidden', 'true');
      sw.tabIndex = -1;
      sw.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;';
      document.body.appendChild(sw);
      _hapticSw = sw;
    }
    _hapticSw.click();
  } catch (e) {}
}
function bindEpsChart(d) {
  var wrap = $('score-result');
  if (!wrap) return;
  var read = $('eps-read');
  if (!read || read.dataset.bound) return;
  read.dataset.bound = '1';
  var pts = epsPoints(d);
  var openI = -1;
  function clearEps() {
    openI = -1;
    wrap.querySelectorAll('.eps-bar.on').forEach(function (b) { b.classList.remove('on'); });
    read.hidden = true;
    read.innerHTML = '';
  }
  wrap.querySelectorAll('.eps-hit').forEach(function (hit) {
    hit.addEventListener('click', function () {
      var i = +hit.getAttribute('data-i');
      if (i === openI) { clearEps(); return; }
      var p = pts[i];
      if (!p) return;
      openI = i;
      wrap.querySelectorAll('.eps-bar.on').forEach(function (b) { b.classList.remove('on'); });
      var bar = wrap.querySelector('.eps-bar[data-i="' + i + '"]');
      if (bar) bar.classList.add('on');
      var txt;
      if (p.kind === 'actual') {
        txt = '<b>' + esc(p.label) + '</b> \u00b7 EPS $' + fmtNum(p.eps, 2) + ' \u2014 reported results, not an estimate';
      } else if (isNum(p.n) && p.n > 0) {
        txt = '<b>' + esc(p.label) + ' est</b> \u00b7 EPS $' + fmtNum(p.eps, 2) + ' \u2014 based on ' + (p.n === 1 ? '<b>just 1 analyst</b>' : '<b>' + Math.round(p.n) + ' analysts</b>');
        if (isNum(p.hi) && isNum(p.lo) && p.hi > p.lo) txt += ' (estimates range $' + fmtNum(p.lo, 2) + ' to $' + fmtNum(p.hi, 2) + ')';
      } else {
        txt = '<b>' + esc(p.label) + ' est</b> \u00b7 EPS $' + fmtNum(p.eps, 2) + ' \u2014 no analyst count reported for this one';
      }
      read.innerHTML = txt;
      read.hidden = false;
    });
  });
  var epsSec = read.parentElement;
  if (epsSec) epsSec.addEventListener('click', function (e) {
    if (openI < 0) return;
    if (e.target && e.target.closest && e.target.closest('.eps-hit')) return;
    clearEps();
  });
}
function bindPriceChart(d) {
  var wrap = $('score-result');
  if (!wrap) return;
  var svg = wrap.querySelector('.px-chart');
  if (!svg) return;
  var zone = svg.querySelector('.px-scrub-zone');
  var grp = svg.querySelector('.px-scrub');
  var read = $('sc-chart-read');
  if (!zone || !grp || !read) return;
  var poly = svg.querySelector('.px-line');
  var areaEl = svg.querySelector('.px-area');
  var labL = svg.querySelector('.px-lab-l'), labR = svg.querySelector('.px-lab-r');
  var hiG = svg.querySelector('.px-hi52'), hiLine = svg.querySelector('.px-hi-line'), hiLab = svg.querySelector('.px-hi-lab');
  var line = grp.querySelector('.px-scrub-line'), dot = grp.querySelector('.px-scrub-dot'), halo = grp.querySelector('.px-scrub-halo');
  var W = 640, H = 343, padT = 16, padB = 20, padX = 6; // 30% taller (2026-11-07: 264 -> 343)
  var HINT = '';
  var slice = pxSlice(d, scWin);
  if (!slice) return;
  var pointers = new Map();
  var mode = 'idle'; // 'pending' (holding) | 'scrub' | 'pinch'
  var holdTimer = null;
  var HOLD_MS = 250; // hold a split second before scrubbing (Justin's ask, 2026-11-24)
  var pinch0 = null, downInfo = null, lastTap = 0, wheelTimer = null;
  var pinched = false; // a pinch happened during this touch sequence
  var lastScrubTs = null, lastScrubTick = 0; // haptic ratchet state

  function geom(sl) {
    var max = -Infinity, min = Infinity;
    sl.pts.forEach(function (p) { if (p.c > max) max = p.c; if (p.c < min) min = p.c; });
    var spanY = (max - min) || 1;
    return {
      X: function (ts) { return padX + (ts - scWin.start) / (scWin.end - scWin.start) * (W - padX * 2); },
      Y: function (v) { return padT + (max - v) / spanY * (H - padT - padB); },
      max: max, min: min
    };
  }
  function spanDays() { return (scWin.end - scWin.start) / 86400; }
  function redraw() {
    if (!slice) return;
    var g = geom(slice);
    var linePts = slice.pts.map(function (p) { return g.X(p.ts).toFixed(1) + ',' + g.Y(p.c).toFixed(1); }).join(' ');
    poly.setAttribute('points', linePts);
    if (areaEl && slice.pts.length) areaEl.setAttribute('points', linePts + ' ' + g.X(slice.pts[slice.pts.length - 1].ts).toFixed(1) + ',' + (H - padB) + ' ' + g.X(slice.pts[0].ts).toFixed(1) + ',' + (H - padB));
    if (labL) labL.textContent = pxDateLabel(scWin.start, spanDays());
    if (labR) labR.textContent = pxRightLabel(d, scWin, slice);
    if (hiG && hiLine && hiLab) {
      if (isNum(d.high52) && spanDays() <= 400) {
        var hy = g.Y(Math.min(d.high52, g.max));
        hiG.style.display = '';
        hiLine.setAttribute('y1', hy); hiLine.setAttribute('y2', hy);
        hiLab.setAttribute('y', hy - 4);
      } else hiG.style.display = 'none';
    }
    pxSyncRangeLabel(d);
  }
  function applyWin(win) {
    scRangePreset = null; // a hand-zoomed window is no preset
    scWin = pxClampWin(d, win);
    slice = pxSlice(d, scWin);
    redraw();
  }
  function pinchRead() {
    if (!slice || !slice.inside.length) return;
    var first = slice.inside[0], last = slice.inside[slice.inside.length - 1];
    var chg = first.c > 0 ? (last.c / first.c - 1) * 100 : 0;
    read.innerHTML = '<b class="pf-read-date">' + pxDateLabel(scWin.start, spanDays()) + ' \u2013 ' + pxDateLabel(scWin.end, spanDays()) + '</b> \u00b7 <b class="' + (chg >= 0 ? 'up' : 'down') + '">' + fmtPct(chg) + '</b> across the window';
  }
  function finishGesture(fromPinch) {
    if (fromPinch) hapticTick(); // one settle tick when a pinch lands
    pinchRead(); // settle on the window summary, start to end
    var want = pxDesiredTier(scWin.end - scWin.start);
    if (want.range && !pxTierSeries(d, want)) {
      pxEnsureTier(d, want).then(function (ok) { if (ok && lastStock === d) renderScChart(d); });
    }
  }
  function dateFor(pt) {
    var dt = new Date(pt.ts * 1000);
    return PX_MONS[dt.getMonth()] + ' ' + dt.getDate() + ', ' + dt.getFullYear();
  }
  function scrubTo(clientX) {
    var rect = svg.getBoundingClientRect();
    if (!rect.width || !slice) return;
    var sx = (clientX - rect.left) / rect.width * W;
    var tsAt = scWin.start + (sx - padX) / (W - padX * 2) * (scWin.end - scWin.start);
    var best = null, bd = Infinity;
    slice.pts.forEach(function (p) { var dd = Math.abs(p.ts - tsAt); if (dd < bd) { bd = dd; best = p; } });
    if (!best) return;
    /* Ratchet haptic: one light tick per new point under the finger,
     * spaced out so a fast swipe rattles gently instead of buzzing. */
    if (best.ts !== lastScrubTs) {
      lastScrubTs = best.ts;
      var stNow = Date.now();
      if (stNow - lastScrubTick >= 45) { lastScrubTick = stNow; hapticTick(); }
    }
    var g = geom(slice);
    var x = g.X(best.ts), y = g.Y(best.c);
    grp.style.display = '';
    line.setAttribute('x1', x); line.setAttribute('x2', x);
    dot.setAttribute('cx', x); dot.setAttribute('cy', y);
    if (halo) { halo.setAttribute('cx', x); halo.setAttribute('cy', y); }
    var base = slice.inside.length ? slice.inside[0] : slice.pts[0];
    var chg = base && base.c > 0 ? (best.c / base.c - 1) * 100 : 0;
    read.innerHTML = '<b class="pf-read-date">' + dateFor(best) + '</b> \u00b7 <b>' + fmtMoney(best.c) + '</b> \u00b7 <b class="' + (chg >= 0 ? 'up' : 'down') + '">' + fmtPct(chg) + '</b> since start';
  }
  function centerFrac(ps) {
    var rect = svg.getBoundingClientRect();
    if (!rect.width) return 0.5;
    var cx = ((ps[0].clientX + ps[1].clientX) / 2 - rect.left) / rect.width * W;
    var f = (cx - padX) / (W - padX * 2);
    return f < 0 ? 0 : (f > 1 ? 1 : f);
  }
  pinchRead(); // the readout starts on the window summary too
  zone.addEventListener('pointerdown', function (e) {
    pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    try { zone.setPointerCapture(e.pointerId); } catch (err) {}
    if (pointers.size === 1) {
      /* Hold-to-scrub: the first split second is a direction vote
       * (see the pointermove handler): a vertical-dominant drag
       * scrolls the page — by hand, because the zone is
       * touch-action: none (below) — while a still or sideways
       * finger becomes a scrub when the timer lands, at wherever
       * the finger is then. touch-action stays none for the whole
       * gesture on purpose: the browser decides scrolling from the
       * value at gesture start, so the old pan-y-until-engaged
       * setup let any downward drift hand the gesture to the page
       * scroller, which fired pointercancel and killed the scrub
       * mid-drag (Justin's reports, 2026-11-27 and 2026-12-01). */
      mode = 'pending';
      downInfo = { t: Date.now(), x: e.clientX, y: e.clientY, lastY: e.clientY, moved: false, scroller: (svg.closest && svg.closest('main')) || document.querySelector('main') };
      lastScrubTs = null; // a fresh grab ticks on its first point
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = setTimeout(function () {
        holdTimer = null;
        if (mode !== 'pending' || pointers.size !== 1) return;
        mode = 'scrub';
        /* The gesture is ours: the zone has been touch-action:
         * none since the finger landed, so no scroll takeover can
         * steal it now, however far the finger drifts up or down. */
        zone.style.touchAction = 'none';
        hapticTick();
        var p = Array.from(pointers.values())[0];
        if (p) scrubTo(p.clientX);
      }, HOLD_MS);
    } else if (pointers.size === 2) {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      mode = 'pinch';
      zone.style.touchAction = 'none';
      pinched = true;
      grp.style.display = 'none';
      var ps = Array.from(pointers.values());
      var frac = centerFrac(ps);
      pinch0 = {
        dist: Math.hypot(ps[0].clientX - ps[1].clientX, ps[0].clientY - ps[1].clientY) || 1,
        span: scWin.end - scWin.start,
        anchorTs: scWin.start + frac * (scWin.end - scWin.start)
      };
    }
    e.preventDefault();
  });
  zone.addEventListener('pointermove', function (e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (mode === 'pending' && pointers.size === 1) {
      if (downInfo && Math.abs(e.clientX - downInfo.x) > 6) downInfo.moved = true;
      if (downInfo) {
        var dxT = e.clientX - downInfo.x, dyT = e.clientY - downInfo.y;
        if (Math.abs(dyT) > 10 && Math.abs(dyT) > Math.abs(dxT) * 1.2) {
          /* The vote went vertical: this is a page scroll, not a
           * scrub. The browser will not scroll for us (touch-action:
           * none), so mirror the finger by hand until it lifts. */
          mode = 'scroll';
          if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
          downInfo.moved = true;
          downInfo.lastY = e.clientY;
        }
      }
    } else if (mode === 'scroll' && pointers.size === 1) {
      if (downInfo && downInfo.scroller) downInfo.scroller.scrollTop -= (e.clientY - downInfo.lastY);
      if (downInfo) downInfo.lastY = e.clientY;
      e.preventDefault();
    } else if (mode === 'scrub' && pointers.size === 1) {
      if (downInfo && Math.abs(e.clientX - downInfo.x) > 6) downInfo.moved = true;
      scrubTo(e.clientX);
    } else if (mode === 'pinch' && pointers.size === 2 && pinch0) {
      var ps = Array.from(pointers.values());
      var dist = Math.hypot(ps[0].clientX - ps[1].clientX, ps[0].clientY - ps[1].clientY);
      if (dist < 4) return;
      var span = pinch0.span * (pinch0.dist / dist);
      var start = pinch0.anchorTs - centerFrac(ps) * span;
      applyWin({ start: start, end: start + span });
      pinchRead();
      e.preventDefault();
    }
  });
  function endPtr(e) {
    var wasPinch = mode === 'pinch';
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    pointers.delete(e.pointerId);
    if (e.type === 'pointercancel') {
      /* The browser took the gesture (a page scroll): just clean
       * up -- never read it as a tap or a finished scrub. */
      if (pointers.size === 0) { mode = 'idle'; grp.style.display = 'none'; downInfo = null; pinch0 = null; zone.style.touchAction = 'none'; }
      return;
    }
    if (pointers.size === 0) {
      mode = 'idle';
      zone.style.touchAction = 'none';
      grp.style.display = 'none';
      /* finishGesture runs when the LAST finger lifts: lifting one
       * finger first drops into scrub mode, and the pinch's tier
       * fetch + readout reset must still happen at the end. */
      if (pinched) { pinched = false; finishGesture(true); }
      else if (downInfo && !downInfo.moved && Date.now() - downInfo.t < 300) {
        var now = Date.now();
        if (now - lastTap < 320) {
          lastTap = 0;
          hapticTick();
          scRangePreset = '1Y';
          scWin = pxDefaultWin(d);
          renderScChart(d);
          return;
        }
        lastTap = now;
        pinchRead();
      } else if (downInfo) {
        /* A real drag-scrub (or a slow press): the readout snaps back
         * to the whole window, start to end, instead of staying where
         * the finger left it (Justin's ask, 2026-11-18). */
        pinchRead();
      }
      downInfo = null;
      pinch0 = null;
    } else if (pointers.size === 1 && wasPinch) {
      mode = 'scrub';
      var p = Array.from(pointers.values())[0];
      downInfo = { t: Date.now(), x: p.clientX, moved: true };
      lastScrubTs = null;
      scrubTo(p.clientX);
    }
  }
  zone.addEventListener('pointerup', endPtr);
  zone.addEventListener('pointercancel', endPtr);
  zone.addEventListener('wheel', function (e) {
    e.preventDefault();
    var rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    var frac = ((e.clientX - rect.left) / rect.width * W - padX) / (W - padX * 2);
    frac = frac < 0 ? 0 : (frac > 1 ? 1 : frac);
    var anchorTs = scWin.start + frac * (scWin.end - scWin.start);
    var span = (scWin.end - scWin.start) * Math.exp(e.deltaY * 0.0016);
    var start = anchorTs - frac * span;
    applyWin({ start: start, end: start + span });
    pinchRead();
    if (wheelTimer) clearTimeout(wheelTimer);
    wheelTimer = setTimeout(finishGesture, 200);
  }, { passive: false });
}

/* ============================== scorecard UI ============================== */
var lastStock = null;
/* Beginner info dots (Justin's ask, 2026-10-29): tap the small i
 * next to a label and a plain-English explainer smoothly unfolds
 * under it. One delegated listener handles every dot. */
var INFO_TEXT = {
  mktcape: 'Prices the whole S&P 500 against ten years of real, inflation-adjusted profits. Smoothing out booms and recessions shows whether stocks are priced high or low against what companies actually earn over a full cycle.',
  mktpe: 'What investors pay for one dollar of the S&P 500\u2019s yearly profit. Higher means the market is pricing in strong future growth \u2014 or getting ahead of itself.',
  mktfg: 'CNN\u2019s 0-to-100 gauge of investor mood, built from seven market signals. Low readings mean fear is running the market; high readings mean greed is. Extremes in either direction often show up near turning points.',
  mktvix: 'The options market\u2019s fear gauge \u2014 how much traders pay to insure against a drop. Under 15 is calm, over 30 is panic. It spikes when stocks fall hard.',
  mktaaii: 'A weekly survey of individual investors: bullish, bearish, or neutral on the next six months? The tick on each bar is the long-run average. When one side gets this lopsided, the crowd has often been more emotional than right \u2014 but it can stay lopsided for weeks.',
  mktmich: 'The University of Michigan\u2019s monthly survey of how consumers feel about their finances and the economy, running since 1952. It tracks whether households feel like spending \u2014 and household spending is most of the economy.',
  mkteyx: 'Earnings yield is the flip side of the P/E: profit per dollar of price. Lined up against the 10-year Treasury, it shows what stocks pay you versus what a safe government bond pays you.',
  mkttnx: 'The interest rate on the government\u2019s 10-year bond \u2014 the benchmark that mortgages, car loans, and company borrowing all price off. When it climbs, borrowing gets more expensive everywhere.',
  mktcurve: 'The gap between the 10-year rate and the 3-month rate. Normally long-term rates are higher, so the gap is positive. When it goes negative \u2014 inverted \u2014 it has preceded every recession since 1970.',
  mktcpi: 'How much consumer prices rose over the past year. The Fed targets 2%; while inflation runs above that, pressure stays on interest rates to remain high.',
  mkthflev: 'How much hedge funds are net betting on stocks going up: their long positions minus their short positions, as a percent of fund money, adjusted for how much each stock usually swings (its beta). Goldman Sachs\u2019 prime brokerage desk reports it from the positions it actually holds for funds. When the reading falls this low, funds have cut risk hard \u2014 a washout that has often landed near market bottoms.',
  cycsev: 'Severity runs 0 to 1: how peak-cycle today\'s numbers look vs the company\'s own history \u2014 margin vs its long-run average, worst EPS drawdown, trailing EPS growth, revenue surge. 0 = nothing unusual; 1 = textbook cycle peak. Needs 2 strong signals to count; then it pulls the safety score down toward 0. With fewer than 3 signals carrying data, severity caps at 0.8.',
  cliffsev: 'Severity runs 0 to 1: how hard earnings fall later in the analyst forecast, after their peak year. A fall of 10% or less counts as nothing; the scale tops out at a 75% fall, and falling into losses always counts as a full 1. It pulls the safety score down the same way the cyclical check does \u2014 the danger is the same, it just shows up in the forecast instead of in history. A fall into next year is scored separately, by the EPS trend factor.',
  fwpe: 'Forward P/E = today\'s price divided by next year\'s expected earnings per share. It prices the stock against where earnings are heading, not where they have been. Rough guide: under 15 is cheap for most stocks, over 30 is expensive.',
  pe: 'P/E (trailing) = today\'s price divided by the last twelve months\' actual earnings per share. Higher means investors pay more for each $1 of profit the company already makes.',
  peg: 'PEG = the forward P/E divided by the expected earnings growth rate. It checks whether the price is fair for the growth you are getting. Under 1 is the classic \u201cgrowth at a reasonable price\u201d zone; under 0.75 is rare.',
  epsttm: 'Earnings per share over the last twelve months (TTM = trailing twelve months) \u2014 the profit already reported, per share.',
  epsgrowth: 'How much analysts expect earnings per share to grow next fiscal year versus this one. Growing earnings are what ultimately pull a stock\'s price upward.',
  futuregrowth: 'How fast analysts expect earnings per share to grow each year across the whole forecast, from trailing EPS today to the last forecast year. Grading the full path keeps one rebound year from faking growth.',
  epstrend: 'Whether analysts expect earnings per share to grow or shrink next year. Shrinking earnings are a risk because prices tend to follow earnings down.',
  epsmiss: 'In how many of the last few quarters the company reported EPS below what analysts expected. Frequent misses can mean a business that is hard to predict.',
  epsbeat: 'In how many of the last few quarters reported EPS beat what analysts expected. Companies that regularly beat tend to be conservatively forecast \u2014 or genuinely executing well.',
  revttm: 'How fast total sales grew over the last twelve months versus the year before. Revenue growth is the engine behind future earnings growth.',
  revqtr: 'Sales growth in the most recent reported quarter versus the same quarter a year earlier \u2014 the freshest read on whether growth is speeding up or slowing down.',
  gmargin: 'Gross margin = what is left of each $1 of sales after the direct cost of the product or service, as a %. High margins (50%+) suggest pricing power; thin ones leave little cushion.',
  omargin: 'Operating margin = profit from the core business (before interest and taxes) per $1 of sales, as a %. It shows how well the day-to-day business itself earns, ignoring financing.',
  pmargin: 'Profit margin = the share of each $1 of sales the company actually keeps as profit, as a %. Higher and steadier is healthier; negative means it is losing money.',
  debteq: 'Debt / Equity compares everything the company owes to what belongs to shareholders. Under 1 is comfortable. At 3 or more, interest bills eat a big share of earnings and trouble comes faster in a downturn. (Some industries, like banks, normally run high.)',
  roe: 'ROE = return on equity: profit earned per $1 of shareholders\' money, as a %. Above ~15% suggests an efficient business; very high ROE can also just mean lots of debt, so read it together with Debt / Equity.',
  beta: 'Beta measures how jumpy the stock is versus the whole market. 1.0 moves with the market, 2.0 swings about twice as much, 0.5 about half. High beta = bigger ups AND bigger downs.',
  range52: 'The lowest and highest prices of the last 52 weeks (one year) \u2014 the range the stock has actually traded in recently.',
  belowhigh: 'How far below its one-year high the price sits, as a %. A big gap can be a bargain \u2014 or a warning that something is wrong. It is a starting clue, never proof.',
  divyield: 'Dividend yield = the yearly dividend per share as a % of the price. 2% on a $100 stock means about $2 a year in cash payments while you hold it. 0% means no dividend.',
  divgrowth: 'Dividend growth (1Y) = how much the yearly dividend per share grew over the last year, as StockAnalysis totals it from the payment history. A payer that keeps raising its dividend is sharing growing profits; a cut is usually a distress signal.',
  divyears: 'Years of growth = how many years in a row the company has raised its dividend at least once. Long streaks (10+ years) mark companies that prioritise the payout through good years and bad.',
  scorehist: 'The daily scan re-scores this stock with the standard weights and keeps the history. This line compares today\u2019s standard-weight score with the reading from about a month ago, so you can see whether the stock is getting cheaper/safer or richer/riskier over time \u2014 not just where it stands today.',
  payout: 'Payout ratio = the % of earnings paid out as dividends. Under about 60% leaves a comfortable cushion \u2014 the dividend is covered even in a bad year. 60\u201385% uses most of earnings, and above 100% means paying out more than the company earns, which rarely lasts.',
  cashinv: 'Cash & investments = the cash in the bank plus short- and long-term investments the company could sell -- everything it could turn into money to pay its debts.',
  totdebt: 'Total debt = all the money the company owes lenders, short-term and long-term, as StockAnalysis totals it from the balance sheet.',
  netcash: 'Net cash = cash & investments minus total debt. Positive means the company could pay off every debt today and still have cash left over. Negative (net debt) means it owes more than it holds.',
  pricebook: 'Price / Book = the share price divided by book value per share -- what the company would be worth on paper if it sold everything and paid every debt. Near 1 means you pay about what the assets say; high numbers (5, 10+) mean the market is paying for future earnings, not assets. Banks and insurers usually trade near 1-2; asset-light tech runs far higher. It reads blank when book value is negative (buybacks can push it below zero), where the ratio stops meaning anything.',
  instown: 'Institutional ownership = the % of the company\u2019s shares held by big professional investors \u2014 mutual funds, pension funds, hedge funds. High means the pros have committed real money after doing their own homework; very high can also mean a crowded trade if they all head for the exit at once.',
  target: 'Analysts who cover this stock each publish a 12-month price target \u2014 where they think the price is headed. The bar shows the average of those targets: the white dot is today\u2019s price, the gold dot is the average target, and the % is the gap between them. Treat it as a sentiment check, not a promise \u2014 targets are opinions, they are often wrong, and they tend to chase the price after it moves rather than predict it.',
  mktcap: 'Market cap = share price \u00d7 total shares \u2014 what the whole company is worth at today\'s price. Big (over $200B) usually means steadier; small (under $2B) usually means swingier.',
  size: 'Company size by market cap (price \u00d7 shares). Smaller companies tend to swing harder, get less analyst coverage, and can be harder to sell in a panic \u2014 so small size adds risk points here.',
  currentratio: 'Current ratio = short-term assets \u00f7 short-term bills. Above 1 means the company can cover what it owes within the year. Below 1 can mean cash stress if business dips.',
  boombust: 'Some businesses boom then bust in cycles (memory chips are the classic case). This flags it when the forecast shows a big earnings peak followed by a cliff, after revenue roughly doubled into the peak \u2014 peak earnings make a stock look deceptively cheap.',
  scanscore: '<strong>Two scores</strong><br>Every stock in the index gets a Value score and a Safety score, both 0\u2013100. Value grades cheapness \u2014 forward P/E, PEG, distance below its 52-week high, earnings growth, margins, low debt. Safety grades how safe it is \u2014 debt, volatility, size, earnings trend, boom-bust pattern; higher is safer.<br><br><strong>How the Score is built</strong><br>It starts at 60% Value + 40% Safety.<br><br><strong>The deep check</strong><br>Before the list is final, each top stock is deep-checked, and its Score becomes 70% of that value-and-safety score plus 30% growth points from its projected 4-year CAGR \u2014 the yearly return its forecast earnings path works out to, the same number as the estimated return on the stock\u2019s page (\u221220%/yr earns 0 points, +40%/yr earns 100). A stock with no analyst forecast keeps its value-and-safety score.<br><br><strong>Who can appear</strong><br>Only stocks with enough data to score fairly \u2014 the Top 10 for each index.<br><br><strong>When it updates</strong><br>The list is computed once a day on the server, so every phone shows the same scores. A fresh list lands on its own each trading day \u2014 there is nothing to tap. The scores use the standard weights, so your custom weights don\u2019t change this list.',
  radar: 'Five 0\u2013100 measures drawn as a snowflake: Value (the valuation score), Future (forecast EPS growth), Past (recent revenue growth), Health (debt, liquidity, margins) and Dividend (the yield). The further a point reaches, the stronger that measure \u2014 a big, even snowflake is strong all round. If the Future point is red, the cliff check fired \u2014 earnings are forecast to fall off a peak.',
};
var FACTOR_INFO = {
  'Forward P/E': 'fwpe', 'PEG ratio': 'peg', 'Below 52-wk high': 'belowhigh',
  'Future EPS growth': 'futuregrowth', 'Profit margin': 'pmargin', 'Gross margin': 'gmargin',
  'Debt / Equity': 'debteq', 'Beta (volatility)': 'beta', 'Company size': 'size',
  'EPS trend, next yr': 'epstrend', 'Current ratio': 'currentratio', 'Boom-bust pattern': 'boombust'
};
function infoDot(key) {
  return INFO_TEXT[key] ? ' <button type="button" class="info-dot" data-info="' + key + '" aria-label="What does this mean?">i</button>' : '';
}
var INFO_GLOSS = {
  fwpe: 'Forward P/E', pe: 'P/E ratio', peg: 'PEG ratio',
  epsttm: 'EPS (earnings per share)', epsgrowth: 'YoY (year over year)',
  epstrend: 'YoY (year over year)', epsmiss: 'Earnings surprise', epsbeat: 'Earnings surprise',
  revttm: 'TTM (trailing twelve months)', gmargin: 'Gross margin', omargin: 'Operating margin',
  pmargin: 'Profit margin', debteq: 'Debt / Equity', roe: 'ROE (return on equity)',
  beta: 'Beta', range52: '52-week high', belowhigh: '52-week high',
  divyield: 'Dividend yield', target: 'Analyst target', mktcap: 'Market cap', size: 'Market cap',
  boombust: 'Earnings cliff'
};
function infoText(key) {
  if (!INFO_TEXT[key]) return '';
  var link = INFO_GLOSS[key] ? ' <button type="button" class="info-gloss-link" data-gloss="' + INFO_GLOSS[key] + '">See in Glossary \u2192</button>' : '';
  return '<span class="info-text" data-info-text="' + key + '">' + INFO_TEXT[key] + link + '</span>';
}
/* Toggle an explainer as ONE motion (Justin's report, 2026-11-08: the
 * close used to fade the text out first, then slide the empty box up).
 * The stylesheet animates max-height against a tall cap (460px, 900px
 * in factor tables), so for a short explainer most of the transition
 * shrank an invisible region while opacity ran on its own clock.
 * Pinning the real height inline before transitioning did NOT fix it
 * either — frame-by-frame measurement in a real browser (2026-11-08)
 * showed the close curve unchanged, the text still fading ahead of
 * the box. So the height is now driven by the Web Animations API with
 * the same duration and easing as the opacity transition, which the
 * compositor runs as one motion. After an open, the inline height is
 * handed back to the stylesheet so the explainer reflows on rotation. */
/* Dropdown kit (2026-11-21, Justin's five dropdown rules): every
 * collapsible panel in the app opens and closes through this one
 * helper -- a ~150ms height animation, fast enough to feel instant,
 * slow enough to feel smooth. (The \u24d8 explainers run the same
 * 150ms through setInfoOpen just below.) Reduced-motion users get
 * the instant flip instead. */
function ddAnimBody(body, open) {
  if (!body) return;
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  if (body._ddAnim) { try { body._ddAnim.cancel(); } catch (e) {} body._ddAnim = null; }
  if (reduced || typeof body.animate !== 'function') { body.hidden = !open; body.style.overflow = ''; return; }
  if (open) {
    body.hidden = false;
    var h = body.scrollHeight;
    if (!h) return;
    body.style.overflow = 'hidden';
    var a = body.animate(
      [{ height: '0px', opacity: 0.5 }, { height: h + 'px', opacity: 1 }],
      { duration: 150, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    body._ddAnim = a;
    a.onfinish = function () { if (body._ddAnim === a) { body._ddAnim = null; body.style.overflow = ''; } };
  } else {
    var h2 = body.scrollHeight;
    if (!h2) { body.hidden = true; return; }
    body.style.overflow = 'hidden';
    var a2 = body.animate(
      [{ height: h2 + 'px', opacity: 1 }, { height: '0px', opacity: 0.5 }],
      { duration: 150, easing: 'ease-in' });
    body._ddAnim = a2;
    a2.onfinish = function () { if (body._ddAnim === a2) { body._ddAnim = null; body.style.overflow = ''; body.hidden = true; } };
  }
}
function setInfoOpen(txt, open) {
  if (!txt) return;
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  if (txt._infoAnim) { try { txt._infoAnim.cancel(); } catch (e) {} txt._infoAnim = null; }
  var h = txt.scrollHeight;
  if (open) txt.classList.add('open'); else txt.classList.remove('open');
  txt.style.maxHeight = open ? h + 'px' : '0px';
  if (reduced || !h || typeof txt.animate !== 'function') return;
  var anim = txt.animate(
    open ? [{ maxHeight: '0px' }, { maxHeight: h + 'px' }] : [{ maxHeight: h + 'px' }, { maxHeight: '0px' }],
    { duration: 150, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
  txt._infoAnim = anim;
  setTimeout(function () {
    if (txt._infoAnim !== anim) return;
    txt._infoAnim = null;
    if (txt.classList.contains('open')) txt.style.maxHeight = ''; // hand back to the stylesheet so it reflows on rotation
  }, 220);
}
var glossReturn = 'portfolio';
var glossReturnState = null; /* {tab, scroll, ov} captured at the 'See in Glossary' tap */
function openGlossaryTerm(term) {
  if (!term) return;
  var active = document.querySelector('.tabbar button.active');
  var from = active ? active.getAttribute('data-tab') : '';
  if (from) glossReturn = from;
  var mn0 = document.querySelector('main');
  glossReturnState = { tab: from || glossReturn, scroll: mn0 ? mn0.scrollTop : 0, ov: ovTicker || null };
  glossStack = [];
  closeOverview();
  var gs = $('gloss-search');
  if (gs) gs.value = '';
  renderGlossary('', term);
  switchTab('glossary');
  var item = document.querySelector('#gloss-list .g-item');
  if (item) item.classList.add('flash');
}

/* Glossary cross-links (Justin's ask, 2026-10-30): any mention of another
 * glossary term inside a definition renders as an underlined link; tapping
 * it jumps to that term, and a stack powers the glossary Back button so
 * the reader can return to the term they came from. */
var GLOSS_ALIASES = {
  'P/E ratio': ['P/E'],
  'PEG ratio': ['PEG'],
  'EPS (earnings per share)': ['EPS', 'earnings per share'],
  'Outstanding shares': ['shares outstanding'],
  'Debt / Equity': ['Debt/Equity', 'debt/equity ratio', 'debt-to-equity'],
  'ROE (return on equity)': ['ROE', 'return on equity'],
  'TTM (trailing twelve months)': ['TTM'],
  'YoY (year over year)': ['YoY'],
  'Consensus estimate': ['consensus'],
  'SWOT analysis': ['SWOT'],
  'Exit P/E (exit multiple)': ['exit P/E', 'exit multiple'],
  'Bear / Base / Bull case': ['bear case', 'base case', 'bull case'],
  'Adjusted (non-GAAP) EPS': ['adjusted EPS', 'non-GAAP'],
  'Buyback': ['buybacks'],
  'Free cash flow': ['FCF']
};
var GLOSS_LINK_RE = null, GLOSS_LINK_MAP = null;
function glossLinkerBuild() {
  if (GLOSS_LINK_RE) return;
  var pairs = [];
  GLOSSARY.forEach(function (g) {
    pairs.push([g[0], g[0]]);
    (GLOSS_ALIASES[g[0]] || []).forEach(function (a) { pairs.push([a, g[0]]); });
  });
  pairs.sort(function (a, b) { return b[0].length - a[0].length; });
  GLOSS_LINK_MAP = {};
  var parts = pairs.map(function (p) {
    GLOSS_LINK_MAP[p[0].toLowerCase()] = p[1];
    return p[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  GLOSS_LINK_RE = new RegExp('(?<![A-Za-z0-9])(' + parts.join('|') + ')(?![A-Za-z0-9])', 'gi');
}
function glossLinkify(def, selfTerm) {
  glossLinkerBuild();
  return esc(def).replace(GLOSS_LINK_RE, function (m) {
    var t = GLOSS_LINK_MAP[m.toLowerCase()];
    if (!t || t === selfTerm) return m;
    return '<button type="button" class="g-link" data-gterm="' + esc(t) + '">' + m + '</button>';
  });
}
var glossStack = [];
function glossSyncBack() {
  var b = $('gl-back');
  if (!b) return;
  var top = glossStack[glossStack.length - 1];
  b.textContent = top ? '\u2190 Back to ' + top : '\u2190 Back';
}
function glossShowTerm(term) {
  var gs = $('gloss-search');
  if (gs) gs.value = '';
  renderGlossary('', term);
  var mn = document.querySelector('main');
  if (mn) mn.scrollTop = 0;
  var item = document.querySelector('#gloss-list .g-item');
  if (item) item.classList.add('flash');
  glossSyncBack();
}
function glossJumpTo(term, fromTerm) {
  if (fromTerm && fromTerm !== term) glossStack.push(fromTerm);
  glossShowTerm(term);
}
function kvItem(k, v, ik) {
  return '<div class="kv-item"><div class="k">' + esc(k) + (ik ? infoDot(ik) : '') + '</div><div class="v">' + esc(v) + '</div>' + (ik ? infoText(ik) : '') + '</div>';
}

/* ============================== SWOT (auto) ============================== */
/* A SWOT built from the numbers already on the scorecard — every bullet
 * cites the metric behind it. It reads figures, not news: company-specific
 * events (lawsuits, new rivals, regulation) can't appear here. */
function buildSwot(d) {
  var S = [], W = [], O = [], T = [];
  var sc = scoreStock(d, STD_W);
  var traj = epsTrajectory(d);
  var pts = traj.points;
  // Implied growth between consecutive EPS points (TTM -> forecasts).
  var gs = [];
  for (var i = 1; i < pts.length; i++) {
    if (isNum(pts[i - 1].eps) && isNum(pts[i].eps) && pts[i - 1].eps > 0) {
      gs.push((pts[i].eps / pts[i - 1].eps - 1) * 100);
    }
  }
  // Margin vs its own history (Justin's ask, 2026-12-01): a margin at
  // its peak with the climb slowing is a threat — rich margins invite
  // rivals to compete on price, and from the top they have more room
  // to fall than to rise. A margin near its lows is the mirror image:
  // recovery toward its own average lifts earnings with no extra
  // sales needed. Operating margin first; gross margin is the
  // fallback when the operating series is too short.
  var marginHist = (function () {
    var yrs = (d.yearly || []);
    var pick = function (key) {
      var s = [];
      yrs.forEach(function (y) { if (y && isNum(y[key])) s.push(y[key]); });
      return s.length >= 4 ? s : null;
    };
    var s = pick('om'), label = 'Operating';
    if (!s) { s = pick('gm'); label = 'Gross'; }
    if (!s) return null;
    var n = s.length, cur = s[n - 1];
    var hi = Math.max.apply(null, s), lo = Math.min.apply(null, s);
    var avg = s.reduce(function (a, b) { return a + b; }, 0) / n;
    var chg1 = cur - s[n - 2], chg2 = s[n - 2] - s[n - 3];
    var stalling = chg1 <= 0.5 || chg1 < chg2;
    if (cur >= hi - 1 && cur >= 25 && cur - avg >= 5 && stalling) return { kind: 'peak', label: label, cur: cur, n: n };
    if (cur <= lo + 1 && avg - cur >= 5 && cur > -10) return { kind: 'trough', label: label, cur: cur, avg: avg, n: n };
    return null;
  })();
  // Strengths
  if (isNum(d.grossMargin) && isNum(d.gmMed) && d.grossMargin - d.gmMed >= 10) S.push('Gross margin ' + fmtNum(d.grossMargin, 1) + '% vs an industry median of ' + fmtNum(d.gmMed, 1) + '% — pricing power well above the typical peer.');
  else if (isNum(d.grossMargin) && d.grossMargin >= 50) S.push('Gross margin ' + fmtNum(d.grossMargin, 1) + '% — real pricing power; customers aren\'t buying on price alone.');
  if (isNum(d.roe) && d.roe >= 20) S.push('ROE ' + fmtNum(d.roe, 1) + '% — owners\' capital is working hard.');
  if (isNum(d.operMargin) && d.operMargin >= 20) S.push('Operating margin ' + fmtNum(d.operMargin, 1) + '% — the core business is solidly profitable.');
  var bestRev = Math.max(isNum(d.salesGrowthTTM) ? d.salesGrowthTTM : -Infinity, isNum(d.revGrowthQtr) ? d.revGrowthQtr : -Infinity);
  if (bestRev >= 15) S.push('Revenue growing ' + fmtPct(bestRev) + ' — demand is expanding, not just prices rising.');
  if (d.epsRecord && d.epsRecord.n >= 6 && d.epsRecord.beatPct >= 75) S.push('Beats EPS estimates ' + d.epsRecord.beatPct + '% of the time (last ' + d.epsRecord.n + ' quarters) — management tends to deliver.');
  if (isNum(d.debtEq) && d.debtEq <= 0.5) S.push('Light debt load (Debt/Equity ' + fmtNum(d.debtEq, 2) + ') — room to weather a downturn.');
  if (isNum(d.divYield) && d.divYield >= 2) S.push('Pays a ' + fmtNum(d.divYield, 2) + '% dividend — cash back while you wait.');
  if (isNum(d.marketCap) && d.marketCap >= 1e11) S.push('Large, established company (' + fmtCap(d.marketCap) + ' market cap) — liquid and widely followed.');
  // Weaknesses
  if (isNum(d.profitMargin) && d.profitMargin < 0) W.push('Currently unprofitable — net margin ' + fmtNum(d.profitMargin, 1) + '%.');
  if (isNum(d.debtEq) && d.debtEq >= 2) W.push('Heavy debt load (Debt/Equity ' + fmtNum(d.debtEq, 2) + ') — interest eats flexibility, and refinancing risk is real if rates stay high.');
  if (isNum(d.grossMargin) && isNum(d.gmMed) && d.gmMed - d.grossMargin >= 10) W.push('Gross margin ' + fmtNum(d.grossMargin, 1) + '% vs an industry median of ' + fmtNum(d.gmMed, 1) + '% — less pricing power than the typical peer, so cost rises bite harder.');
  else if (isNum(d.grossMargin) && d.grossMargin < 20) W.push('Thin gross margin ' + fmtNum(d.grossMargin, 1) + '% — little pricing power; cost rises land straight on profit.');
  if (isNum(d.epsGrowthTTM) && d.epsGrowthTTM < 0) W.push('EPS shrank ' + fmtPct(d.epsGrowthTTM) + ' over the last year.');
  if (isNum(d.revGrowthQtr) && d.revGrowthQtr < 0) W.push('Revenue fell ' + fmtPct(d.revGrowthQtr) + ' in the latest quarter vs a year earlier.');
  else if (isNum(d.salesGrowthTTM) && d.salesGrowthTTM < 3) W.push('Revenue barely growing — ' + fmtPct(d.salesGrowthTTM) + ' over the last year.');
  if (d.epsRecord && d.epsRecord.n >= 4 && d.epsRecord.missPct >= 40) W.push('Misses EPS estimates ' + d.epsRecord.missPct + '% of the time (last ' + d.epsRecord.n + ' quarters) — forecasts here are unreliable.');
  if (isNum(d.beta) && d.beta >= 1.8) W.push('Beta ' + fmtNum(d.beta, 2) + ' — swings roughly ' + fmtNum(d.beta, 1) + '× the market, both ways. Position size matters.');
  // Opportunities
  if (isNum(d.pctBelowHigh) && d.pctBelowHigh >= 25 && sc.score != null && sc.score >= 55) O.push(fmtNum(d.pctBelowHigh, 1) + '% below its 52-week high while the scorecard still rates it ' + sc.score + '/100 — a possible price dislocation.');
  if (isNum(d.target1Y) && isNum(d.price) && d.price > 0 && d.target1Y > d.price * 1.1) O.push('Analysts\' 1-yr target (' + fmtMoney(d.target1Y) + ') implies ' + fmtPct((d.target1Y / d.price - 1) * 100) + ' upside from here.');
  if (gs.length >= 2) {
    var avgG = gs.reduce(function (a, b) { return a + b; }, 0) / gs.length;
    if (avgG >= 15) O.push('Consensus sees EPS compounding ~' + fmtNum(avgG, 0) + '%/yr (' + pts[0].label + ' ' + fmtNum(pts[0].eps) + ' → ' + pts[pts.length - 1].label + ' ' + fmtNum(pts[pts.length - 1].eps) + ').');
  }
  if (isNum(d.peg) && d.peg < 1 && isNum(d.epsGrowth5Y) && d.epsGrowth5Y >= 10) O.push('PEG ' + fmtNum(d.peg, 2) + ' — the market isn\'t fully pricing the expected ~' + fmtNum(d.epsGrowth5Y, 0) + '%/yr growth.');
  if (isNum(d.revGrowthQtr) && isNum(d.salesGrowthTTM) && d.revGrowthQtr > d.salesGrowthTTM + 3) O.push('Revenue growth is accelerating — latest quarter ' + fmtPct(d.revGrowthQtr) + ' vs ' + fmtPct(d.salesGrowthTTM) + ' trailing.');
  if (marginHist && marginHist.kind === 'trough') O.push(marginHist.label + ' margin sits near its ' + marginHist.n + '-year low (' + fmtNum(marginHist.cur, 1) + '% vs a ' + fmtNum(marginHist.avg, 1) + '% average) — even a recovery back toward its own average would lift earnings without any extra sales.');
  // Threats
  var peak = -Infinity, peakLabel = '', cliff = null;
  for (var j = 0; j < pts.length; j++) {
    if (isNum(pts[j].eps) && pts[j].eps > peak) { peak = pts[j].eps; peakLabel = pts[j].label; }
    else if (peak > 0 && isNum(pts[j].eps) && pts[j].eps < peak * 0.90) { cliff = pts[j]; break; }
  }
  if (cliff) T.push('Earnings cliff in consensus — EPS peaks at ' + fmtNum(peak) + ' (' + peakLabel + '), then falls to ' + fmtNum(cliff.eps) + ' by ' + cliff.label + '.');
  else if (epsPossibleCliff(d)) { var pcT = epsPossibleCliff(d); T.push('Possible earnings cliff — only 2 years of estimates: EPS explodes ' + fmtPct(pcT.g1, 0) + ' in ' + pcT.fy1Label + ', then growth slows to ' + fmtPct(pcT.g2, 0) + ' in ' + pcT.fy2Label + '. The peak may sit just past the forecast window, so this counts as a cliff.'); }
  else if (pts.length >= 2 && isNum(pts[1].eps) && isNum(pts[0].eps) && pts[1].eps < pts[0].eps) T.push('Consensus expects EPS to fall next year (' + fmtNum(pts[0].eps) + ' → ' + fmtNum(pts[1].eps) + ').');
  if (isNum(d.revGrowthQtr) && isNum(d.salesGrowthTTM) && d.revGrowthQtr < d.salesGrowthTTM - 3) T.push('Revenue growth is decelerating — latest quarter ' + fmtPct(d.revGrowthQtr) + ' vs ' + fmtPct(d.salesGrowthTTM) + ' trailing.');
  if (isNum(d.epsGrowthTTM) && d.epsGrowthTTM >= 60 && isNum(d.forwardPE) && d.forwardPE <= 12) T.push('Earnings look cyclically hot — EPS up ' + fmtPct(d.epsGrowthTTM) + ' in a year rarely lasts, and peak earnings make the P/E look deceptively cheap.');
  if (marginHist && marginHist.kind === 'peak') T.push(marginHist.label + ' margin is at its highest in ' + marginHist.n + ' years (' + fmtNum(marginHist.cur, 1) + '%) and the climb is slowing — margins this rich invite rivals to compete on price, and from here they have more room to fall than to rise.');
  if (isNum(d.forwardPE) && d.forwardPE >= 35) T.push('Rich valuation (forward P/E ' + fmtNum(d.forwardPE, 1) + ') — priced for perfection; any miss hurts.');
  if (isNum(d.peg) && d.peg >= 2) T.push('PEG ' + fmtNum(d.peg, 2) + ' — paying a lot for the growth that\'s expected.');
  if (isNum(d.pctBelowHigh) && d.pctBelowHigh >= 45) T.push('Down ' + fmtNum(d.pctBelowHigh, 1) + '% from its 52-week high — a fall that deep can signal structural problems, not just a sale.');
  var cap4 = function (a) { return a.slice(0, 4); };
  return { S: cap4(S), W: cap4(W), O: cap4(O), T: cap4(T) };
}
function swotBox(letter, title, items, cls) {
  var lis = items.length
    ? items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('')
    : '<li>Nothing stands out in the data.</li>';
  return '<div class="swot-box ' + cls + '"><h5><span class="swot-badge">' + letter + '</span>' + esc(title) + '</h5><ul>' + lis + '</ul></div>';
}

/* ====================== SWOT Deep Dive + Pro ====================== */
/* The Deep Dive is the written SWOT: one canonical copy per ticker,
 * generated on the first view (the Worker adds recent headlines and
 * 10-K risks to the live metrics sent from here), shared by everyone,
 * never regenerated. Viewing it is a Pro entitlement -- the Worker
 * returns the text only to Pro accounts, so this side only ever
 * renders what it was given. Pro state is asked of the Worker
 * (/pro-check) at sign-in and cached on-device (sr_pro_v1). */
var AI_SWOT_URL = 'https://api.mispricedstocks.app/swot';
var BIZ_URL = 'https://api.mispricedstocks.app/bizmodel';
var TX_URL = 'https://api.mispricedstocks.app/av-transcript';
var TXSUM_URL = 'https://api.mispricedstocks.app/tx-summary';
var FILSUM_URL = 'https://api.mispricedstocks.app/filing-summary';
var BRIEF_URL = 'https://api.mispricedstocks.app/briefing';
var PRO_CHECK_URL = 'https://api.mispricedstocks.app/pro-check';
var PRO_KEY = 'sr_pro_v1';
function srPro() { var p = lsGet(PRO_KEY, null); return !!(p && p.pro); }
/* Sign-in gate (2026-12-02): the Worker's AI-generation and
 * accumulated-data routes (Deep Dive, the More-section reads, call
 * and filing summaries, score history, alerts) now require the
 * account token, so a copied front end cannot run on this Worker.
 * Signed in: send the session token with those calls. Signed out:
 * send nothing -- the route's refusal lands exactly where a network
 * failure lands today, and the section keeps its lock or stays
 * quietly empty, same as before the gate existed. */
async function srAuthHeaders() {
  try {
    var t = (typeof window.srSyncAccessToken === 'function') ? await window.srSyncAccessToken() : null;
    return t ? { 'Authorization': 'Bearer ' + t } : {};
  } catch (e) { return {}; }
}
async function refreshProStatus() {
  try {
    var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
    if (!uid) { lsSet(PRO_KEY, { pro: false, ts: Date.now() }); return; }
    var r = await fetch(PRO_CHECK_URL + '?u=' + encodeURIComponent(uid));
    var j = await r.json();
    lsSet(PRO_KEY, { pro: !!(j && j.pro), ts: Date.now() });
  } catch (e) { /* keep the cached answer */ }
}
function proLockHtml(title, line) {
  return '<div class="card pro-lock"><div class="pro-lock-top"><span class="pro-pill">PRO</span><span class="pro-lock-title">' + esc(title) + '</span></div>' +
    '<p class="fineprint">' + esc(line) + '</p>' +
    '<button type="button" class="btn-ghost pro-unlock">Unlock with Pro</button></div>';
}
function bindProLock(scope) {
  if (!scope) return;
  var b = scope.querySelector('.pro-unlock');
  if (b) b.addEventListener('click', function () { openProSheet(); });
}
function openProSheet() {
  var ov = $('pro-overlay'), body = $('pro-body');
  if (!ov || !body) return;
  body.innerHTML = proSheetHtml();
  var si = $('pro-signin'), ck = $('pro-check-btn');
  if (si) si.addEventListener('click', function () { closeProSheet(); showSigninSheet(); });
  if (ck) ck.addEventListener('click', async function () {
    ck.disabled = true; ck.textContent = 'Checking\u2026';
    await refreshProStatus();
    window.__proCheckNote = srPro() ? '' : 'Checked just now \u2014 no Pro on this account yet.';
    openProSheet();
  });
  ov.hidden = false;
  setMainLock('pro', true);
}
function closeProSheet() {
  var ov = $('pro-overlay');
  if (ov) ov.hidden = true;
  setMainLock('pro', false);
}
function proSheetHtml() {
  var inc = '<div class="pro-inc">' +
    '<div class="pro-inc-row"><div class="pro-inc-t">SWOT Deep Dive</div><p class="fineprint">A full written SWOT for any stock — strengths, weaknesses, opportunities and threats, from the live numbers, headlines and 10-K risks.</p></div>' +
    '<div class="pro-inc-row"><div class="pro-inc-t">Call summaries</div><p class="fineprint">The key points from the latest earnings call — what happened, the guidance, and what to watch — without reading the whole transcript.</p></div>' +
    '<div class="pro-inc-row"><div class="pro-inc-t">The full company picture</div><p class="fineprint">The More section on every stock — CEO background, how it makes money, moat, competitors and market size.</p></div></div>';
  if (srPro()) {
    return inc + '<div class="alert ok">Pro is active on your account.</div>';
  }
  var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
  if (uid) {
    return inc + '<p class="fineprint">Pro is rolling out to beta accounts now. If your account has been granted access it switches on by itself — no code, no checkout yet.</p>' +
      '<button type="button" class="btn-gold" id="pro-check-btn">Check again</button>' +
      (window.__proCheckNote ? '<p class="fineprint" id="pro-check-note">' + esc(window.__proCheckNote) + '</p>' : '');
  }
  return inc + '<p class="fineprint">Pro follows your account, not this device — sign in to use it.</p>' +
    '<button type="button" class="btn-gold" id="pro-signin">Sign in</button>';
}
var MOAT_URL = 'https://api.mispricedstocks.app/moat';
var TAM_URL = 'https://api.mispricedstocks.app/tam';
var COMP_URL = 'https://api.mispricedstocks.app/comp';
var MOAT_KEY = 'sr_moat_v2';
var COMP_KEY = 'sr_comp_v1';
var TAM_KEY = 'sr_tam_v1';
var CEOPREV_URL = 'https://api.mispricedstocks.app/ceoprev';
/* Previous-experience extraction lives in the Worker (grounded in
 * the Wikipedia article text the CEO hunt already fetched; shared
 * 30-day cache there). Returns {pr, pg} or null. */
async function ceoPrevFor(name, company, extract) {
  try {
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 60000) : null;
    var resp = await fetch(CEOPREV_URL, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()),
      body: JSON.stringify({ name: name, company: company || '', extract: String(extract || '').slice(0, 12000) }),
      signal: ctrl ? ctrl.signal : undefined
    });
    if (timer) clearTimeout(timer);
    if (!resp.ok) return null;
    var data = await resp.json();
    if (data && (data.prevRole || data.prevGrowth)) return { pr: data.prevRole || null, pg: data.prevGrowth || null };
  } catch (e) {}
  return null;
}
var BIZ_KEY = 'sr_biz_v4';
var SCAN_SHARED_URL = 'https://api.mispricedstocks.app/scan';
var AI_SWOT_CACHE_URL = 'https://api.mispricedstocks.app/swot-cache';
var AI_SWOT_KEY = 'sr_aiswot_v1';

function aiMetricsText(d) {
  var sc = scoreStock(d, STD_W);
  var parts = [];
  /* No price metrics in this block (Justin's rule, 2026-12-01): the
   * Deep Dive judges the business, never the stock, so market cap,
   * P/E, forward P/E, PEG, beta and dividend yield are never sent --
   * what the model never sees, it cannot cite as a weakness. */
  if (isNum(d.grossMargin)) parts.push('gross margin ' + fmtNum(d.grossMargin, 1) + '%');
  if (isNum(d.operMargin)) parts.push('operating margin ' + fmtNum(d.operMargin, 1) + '%');
  if (isNum(d.profitMargin)) parts.push('profit margin ' + fmtNum(d.profitMargin, 1) + '%');
  if (isNum(d.roe)) parts.push('ROE ' + fmtNum(d.roe, 1) + '%');
  if (isNum(d.debtEq)) parts.push('debt/equity ' + fmtNum(d.debtEq, 2));
  if (isNum(d.salesGrowthTTM)) parts.push('revenue growth (TTM) ' + fmtPct(d.salesGrowthTTM));
  if (isNum(d.revGrowthQtr)) parts.push('revenue growth latest quarter ' + fmtPct(d.revGrowthQtr));
  if (isNum(d.epsGrowthTTM)) parts.push('EPS growth (TTM) ' + fmtPct(d.epsGrowthTTM));
  var traj = epsTrajectory(d);
  if (traj.points.length >= 2) {
    parts.push('consensus EPS path: ' + traj.points.map(function (p) { return p.label + ' ' + fmtNum(p.eps); }).join(' -> '));
  }
  if (traj.warning) parts.push('note: ' + traj.warning);
  if (d.epsRecord && d.epsRecord.n >= 4) {
    parts.push('EPS beat rate ' + d.epsRecord.beatPct + '% / miss rate ' + d.epsRecord.missPct + '% over last ' + d.epsRecord.n + ' quarters');
  }
  if (isNum(d.insiderOwn)) parts.push('insider ownership ' + fmtNum(d.insiderOwn, 2) + '%');
  if (isNum(d.instOwn)) parts.push('institutional ownership ' + fmtNum(d.instOwn, 1) + '%');
  var itx = d.insiderTx || [];
  if (itx.length) {
    var ib = 0, isl = 0;
    itx.forEach(function (t) { if (t.type === 'Buy') ib++; else if (t.type === 'Sale') isl++; });
    var ip = 'recent insider trades: ' + ib + ' open-market buys, ' + isl + ' sales';
    var lastTx = itx[0];
    if (lastTx) ip += ' (latest: ' + lastTx.type + (isNum(lastTx.shares) ? ' of ' + Math.round(lastTx.shares).toLocaleString('en-US') + ' shares' : '') + ', ' + lastTx.date + ')';
    parts.push(ip);
  }
  return parts.join('; ') + '.';
}
function showSigninSheet() {
  var sh = $('signin-sheet');
  if (sh) sh.hidden = false;
}
/* The one road to the sign-in form (2026-11-29): Settings -> Cloud
 * sync panel, scrolled to the form with the email field focused.
 * Every Sign in button lands here -- before this, the sheet and the
 * Account panel bounced the user back to the Account page, which
 * has no form: an endless loop (Justin's report). The onboarding
 * module's openSignIn walks the same road for its own prompt. */
function goToSignInForm() {
  switchTab('settings');
  if (typeof window.setOpenPanel === 'function') window.setOpenPanel('panel-sync');
  setTimeout(function () {
    try {
      var sec = document.getElementById('sync-section');
      if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {}
    setTimeout(function () {
      try { var em = document.getElementById('sync-email'); if (em) em.focus(); } catch (e) {}
    }, 400);
  }, 80);
}
function swotPayload(d) {
  var payload = {
    ticker: d.ticker,
    name: d.companyName || d.ticker,
    sector: d.sector || '',
    industry: d.industry || '',
    metrics: aiMetricsText(d)
  };
  var suid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
  if (suid) payload.uid = 'u:' + suid;
  return payload;
}
async function swotFetch(d) {
  var ctrl = ('AbortController' in window) ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 90000) : null;
  try {
    var resp = await fetch(AI_SWOT_URL, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()),
      body: JSON.stringify(swotPayload(d)),
      signal: ctrl ? ctrl.signal : undefined
    });
    if (timer) clearTimeout(timer);
    return await resp.json();
  } catch (e) {
    if (timer) clearTimeout(timer);
    return null;
  }
}
function deepSwotGridHtml(data) {
  var sw = data.swot;
  var day = data.generatedAt ? String(data.generatedAt).slice(0, 10) : (data.asOf || '');
  return '<div class="swot-grid">' +
    swotBox('S', 'Strengths', sw.S, 'sw-s') + swotBox('W', 'Weaknesses', sw.W, 'sw-w') +
    swotBox('O', 'Opportunities', sw.O, 'sw-o') + swotBox('T', 'Threats', sw.T, 'sw-t') + '</div>' +
    '<p class="fineprint">Written from the live numbers on this page, recent headlines and the company\'s 10-K risks' +
    (day ? ' \u00b7 ' + esc(day) : '') + '. One analysis per stock, the same for everyone.</p>';
}
function deepSwotLockHtml() {
  return proLockHtml('SWOT Deep Dive', 'A full written SWOT for this stock — strengths, weaknesses, opportunities and threats, from the live numbers, headlines and 10-K risks.');
}
/* The Deep Dive zone: Pro accounts get the written SWOT; everyone
 * else gets the lock. A first view by ANYONE asks the Worker for it,
 * which is what gets it written (the Worker caps the daily spend);
 * when the budget is spent it simply is not written, and Pro members
 * see a plain not-available line instead of an error. */
async function loadDeepSwot(d) {
  var zone = $('ai-swot-zone');
  if (!zone) return;
  var cached = lsGet(PRO_KEY, null);
  if (!cached) { await refreshProStatus(); }
  else if (Date.now() - (cached.ts || 0) > 6 * 3600 * 1000) { refreshProStatus(); }
  zone = $('ai-swot-zone');
  if (!zone) return;
  if (!srPro()) {
    zone.innerHTML = deepSwotLockHtml();
    bindProLock(zone);
    swotFetch(d); /* fire-and-forget: gets the shared copy written */
    return;
  }
  zone.innerHTML = workNoteHtml('Writing the deep dive', 'Reading the latest annual report and checking the numbers first. The first write can take up to a minute — after that it opens instantly for everyone.') + sklSwotHtml();
  var data = await swotFetch(d);
  var z = $('ai-swot-zone');
  if (!z) return;
  if (data && data.swot) { z.innerHTML = deepSwotGridHtml(data); return; }
  if (data && data.locked) {
    lsSet(PRO_KEY, { pro: false, ts: Date.now() });
    z.innerHTML = deepSwotLockHtml();
    bindProLock(z);
    return;
  }
  z.innerHTML = '<p class="fineprint">The Deep Dive is not available for this one right now — try again later.</p>';
}

/* Score history (2026-11-28): the Worker scan records the
 * standard-weight Value / Safety scores daily; this fills the
 * "was" lines under the score bars with the reading closest to a
 * month old (never younger than ~3 weeks). No qualifying reading
 * -> the lines stay hidden. No placeholder, no invented history. */
async function loadScoreHistory(d) {
  if (!$('sc-hist-v') && !$('sc-hist-s')) return;
  var data = null;
  try {
    var resp = await fetch('https://api.mispricedstocks.app/score-history?ticker=' + encodeURIComponent(d.ticker), { headers: await srAuthHeaders() });
    if (resp && resp.ok) data = await resp.json();
  } catch (e) {}
  if (!data || !Array.isArray(data.series) || !data.series.length) return;
  if (!lastStock || lastStock.ticker !== d.ticker) return;
  var now = Date.now();
  var best = null, bestDist = Infinity;
  data.series.forEach(function (e) {
    if (!e || !e.d) return;
    var age = (now - new Date(e.d + 'T12:00:00').getTime()) / 86400000;
    if (!(age >= 21)) return;
    var dist = Math.abs(age - 30);
    if (dist < bestDist) { bestDist = dist; best = { e: e, age: age }; }
  });
  if (!best) return;
  var ageTxt = best.age < 45 ? 'about a month ago' : 'about ' + Math.round(best.age / 30) + ' months ago';
  var dateTxt = new Date(best.e.d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  function fill(el, was) {
    if (!el || !isNum(was)) return;
    el.innerHTML = 'Was <strong>' + was + '</strong> ' + ageTxt + ' \u00b7 ' + esc(dateTxt) + infoDot('scorehist') + infoText('scorehist');
    el.hidden = false;
  }
  fill($('sc-hist-v'), best.e.v);
  fill($('sc-hist-s'), best.e.s);
}

/* Dividend growth (2026-11-28): StockAnalysis's dividend page
 * totals the payment history into a 1-year growth rate and a
 * consecutive-growth-years count. Fetched lazily, only for payers,
 * and only the figures the page actually carries are shown. */
async function loadDivGrowth(d) {
  if (!$('sc-div-extra')) return;
  var html = null;
  try {
    html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(d.ticker) + '/dividend/', {
      timeout: 15000,
      validate: function (t) { return t.indexOf('infoTable') !== -1; }
    });
  } catch (e) {}
  if (!html) return;
  var m = html.match(/infoTable:\{([\s\S]*?)\}/);
  if (!m) return;
  var g = m[1].match(/growth:"([\d.]+)%"/);
  var y = m[1].match(/years:"(\d+)"/);
  var el = $('sc-div-extra');
  if (!el || !lastStock || lastStock.ticker !== d.ticker) return;
  var out = '';
  if (g) out += kvItem('Dividend growth (1Y)', g[1] + '%', 'divgrowth');
  if (y) out += kvItem('Years of growth', y[1], 'divyears');
  if (out) el.innerHTML = out;
}

/* Analyst target used across the card: Nasdaq's 1-yr target when it
 * landed, else the Finviz snapshot target (same value the key stat
 * shows when Nasdaq answered). */
function analystTarget(d) {
  if (isNum(d.target1Y)) return d.target1Y;
  if (isNum(d.targetPrice)) return d.targetPrice;
  return null;
}

/* Dividend check-up: yield, payout, ex-date and the cash per share.
 * The cash figure is Finviz's annual dividend when present, else
 * price x yield as an approximation. Facts only — no advice. */
function dividendHtml(d) {
  if (!(isNum(d.divYield) && d.divYield > 0)) return '';
  var cash = isNum(d.divCash) ? d.divCash : (isNum(d.price) ? d.price * d.divYield / 100 : null);
  var html = '<div class="section-h">Dividend</div><div class="kv-grid">';
  html += kvItem('Dividend yield', fmtNum(d.divYield, 2) + '%', 'divyield');
  if (isNum(d.payout)) html += kvItem('Payout ratio', fmtNum(d.payout, 1) + '%', 'payout');
  if (d.exDivDate) html += kvItem('Ex-dividend date', d.exDivDate);
  if (isNum(cash)) html += kvItem('Cash per share / yr', fmtMoney(cash));
  html += '<span id="sc-div-extra" style="display:contents"></span>';
  html += '</div>';
  if (isNum(d.payout)) {
    html += '<p class="fineprint">' + (d.payout < 60 ? 'Payout uses under 60% of earnings' : d.payout <= 85 ? 'Payout uses most of earnings' : 'Payout is above 85% of earnings \u2014 thin cushion') + '</p>';
  }
  return html;
}

/* Analyst-target bar: today's price vs the 1-yr analyst target on
 * one track — white dot is the price, gold dot is the target. */
function fvBarHtml(d) {
  var tgt = analystTarget(d);
  if (!isNum(tgt) || tgt <= 0 || !isNum(d.price) || d.price <= 0) return '';
  var lo = Math.min(d.price, tgt) * 0.9, hi = Math.max(d.price, tgt) * 1.05;
  var pxPos = (d.price - lo) / (hi - lo) * 100;
  var tgPos = (tgt - lo) / (hi - lo) * 100;
  var diff = (tgt / d.price - 1) * 100;
  var gapL = Math.min(pxPos, tgPos), gapW = Math.abs(tgPos - pxPos);
  function labCls(p) { return p < 16 ? 'fv-lab l' : p > 72 ? 'fv-lab r' : 'fv-lab'; }
  return '<div class="fv-wrap">' +
    '<div class="fv-head">Analyst price target' + infoDot('target') + '</div>' + infoText('target') +
    '<div class="fv-labs"><span class="' + labCls(pxPos) + ' now" style="left:' + pxPos.toFixed(1) + '%">Now ' + fmtMoney(d.price) + '</span></div>' +
    '<div class="fv-track">' +
    (gapW > 0.5 ? '<div class="fv-gap' + (diff < 0 ? ' dn' : '') + '" style="left:' + gapL.toFixed(1) + '%;width:' + gapW.toFixed(1) + '%"></div>' : '') +
    '<span class="fv-dot target" style="left:' + tgPos.toFixed(1) + '%"></span>' +
    '<span class="fv-dot price" style="left:' + pxPos.toFixed(1) + '%"></span></div>' +
    '<div class="fv-labs"><span class="' + labCls(tgPos) + ' tgt" style="left:' + tgPos.toFixed(1) + '%">Target ' + fmtMoney(tgt) + ' \u00b7 ' + fmtPct(diff) + '</span></div></div>';
}

/* "At a glance" measures: five 0-100 axes mapped piecewise-linearly
 * from figures already on the card, drawn as a snowflake radar (see
 * radarSvg). Presentation only — no score reads these. */
var RADAR_FUT = [[-20, 0], [-5, 15], [0, 30], [8, 50], [15, 65], [25, 80], [40, 92], [60, 100]];
var RADAR_PAST = [[-20, 0], [0, 35], [5, 55], [10, 70], [20, 85], [35, 100]];
var RADAR_DE = [[0.1, 100], [0.5, 85], [1, 65], [2, 40], [3, 20], [4, 5]];
var RADAR_CR = [[0.8, 10], [1, 45], [1.5, 75], [2, 95]];
var RADAR_PM = [[-10, 5], [0, 40], [5, 60], [10, 75], [20, 90], [30, 100]];
var RADAR_DIV = [[0, 0], [0.5, 25], [1, 45], [2, 65], [3, 80], [5, 100]];
function radarMap(v, anchors) {
  if (!isNum(v)) return null;
  if (v <= anchors[0][0]) return anchors[0][1];
  for (var i = 1; i < anchors.length; i++) {
    if (v <= anchors[i][0]) {
      var x0 = anchors[i - 1][0], y0 = anchors[i - 1][1], x1 = anchors[i][0], y1 = anchors[i][1];
      return y0 + (y1 - y0) * (v - x0) / (x1 - x0);
    }
  }
  return anchors[anchors.length - 1][1];
}
function radarAxes(d) {
  var axes = [];
  axes.push({ label: 'Value', score: scoreStock(d).score });
  var g1 = isNum(d.epsGrowthNextY) ? radarMap(d.epsGrowthNextY, RADAR_FUT) : null;
  var fc = (d.epsForecasts || []).filter(function (f) { return f && isNum(f.eps); });
  var fut = g1;
  if (fc.length >= 2 && fc[0].eps > 0 && fc[1].eps > 0) {
    var g2 = radarMap((fc[1].eps / fc[0].eps - 1) * 100, RADAR_FUT);
    fut = isNum(g1) ? (g1 + g2) / 2 : g2;
  }
  axes.push({ label: 'Future', score: isNum(fut) ? Math.round(fut) : null });
  var pastParts = [];
  if (isNum(d.salesGrowthTTM)) pastParts.push(radarMap(d.salesGrowthTTM, RADAR_PAST));
  if (isNum(d.revGrowthQtr)) pastParts.push(radarMap(d.revGrowthQtr, RADAR_PAST));
  var past = null;
  if (pastParts.length) past = Math.round(pastParts.reduce(function (s, x) { return s + x; }, 0) / pastParts.length);
  else if (isNum(d.epsGrowthTTM)) past = Math.round(radarMap(d.epsGrowthTTM, RADAR_PAST));
  axes.push({ label: 'Past', score: past });
  var hParts = [];
  if (isNum(d.debtEq) && d.debtEq >= 0) hParts.push(radarMap(d.debtEq, RADAR_DE));
  if (isNum(d.currentRatio) && d.currentRatio > 0) hParts.push(radarMap(d.currentRatio, RADAR_CR));
  if (isNum(d.profitMargin)) hParts.push(radarMap(d.profitMargin, RADAR_PM));
  axes.push({ label: 'Health', score: hParts.length ? Math.round(hParts.reduce(function (s, x) { return s + x; }, 0) / hParts.length) : null });
  axes.push({ label: 'Dividend', score: isNum(d.divYield) ? Math.round(radarMap(Math.max(0, d.divYield), RADAR_DIV)) : null });
  return axes;
}
function radarSvg(axes, size, cliff) {
  var cx = size / 2, cy = size / 2, R = size / 2 - 6;
  function pt(i, frac) {
    var a = -Math.PI / 2 + i * (2 * Math.PI / 5);
    return [cx + R * frac * Math.cos(a), cy + R * frac * Math.sin(a)];
  }
  function ptsStr(fracFn) {
    return axes.map(function (a, i) { var p = pt(i, fracFn(a)); return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ');
  }
  var out = '<svg viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" class="radar-svg" role="img" aria-label="At a glance snowflake">';
  [0.25, 0.5, 0.75, 1].forEach(function (f) {
    out += '<polygon points="' + ptsStr(function () { return f; }) + '" class="radar-grid"/>';
  });
  axes.forEach(function (a, i) {
    var p = pt(i, 1);
    out += '<line x1="' + cx + '" y1="' + cy + '" x2="' + p[0].toFixed(1) + '" y2="' + p[1].toFixed(1) + '" class="radar-grid"/>';
  });
  out += '<polygon points="' + ptsStr(function (a) { return isNum(a.score) ? a.score / 100 : 0; }) + '" class="radar-poly"/>';
  axes.forEach(function (a, i) {
    var p = pt(i, isNum(a.score) ? a.score / 100 : 0);
    out += '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.2" class="radar-dot' + (cliff && i === 1 ? ' cliff' : '') + '"/>';
  });
  return out + '</svg>';
}
function cliffFlag(d) {
  try { return !!(epsCliffInfo(d) || epsPossibleCliff(d)); } catch (e) { return false; }
}
function radarLegendHtml(axes, cliff) {
  return axes.map(function (a, i) {
    return '<div class="radar-leg-row"><span class="radar-leg-name">' + a.label +
      (cliff && i === 1 ? ' <span class="radar-cliff-tag">cliff</span>' : '') +
      '</span><span class="radar-leg-num">' + (isNum(a.score) ? a.score : '\u2014') + '</span></div>';
  }).join('');
}
function radarFlexHtml(axes, cliff, mini) {
  return '<div class="radar-flex' + (mini ? ' mini' : '') + '">' + radarSvg(axes, mini ? 118 : 190, cliff) +
    '<div class="radar-leg">' + radarLegendHtml(axes, cliff) + '</div></div>';
}
function radarCount(axes) { return axes.filter(function (a) { return isNum(a.score); }).length; }
function radarCardHtml(d) {
  var axes = radarAxes(d);
  if (radarCount(axes) < 3) return '';
  return '<div class="section-h">At a glance' + infoDot('radar') + '</div>' + infoText('radar') +
    radarFlexHtml(axes, cliffFlag(d), false);
}

/* Cash & debt section (Justin's ask, 2026-11-10): how much cash the
 * company holds, how much debt it carries, and in one line how
 * easily it could pay that debt off. Figures are the latest reported
 * balance sheet from StockAnalysis (via cycLoadYearly's bs snapshot).
 * Renders nothing when no balance sheet came back. */
function cashDebtVerdict(cash, debt) {
  if (!isNum(cash) || !isNum(debt)) return null;
  if (debt <= 0) return { cls: 'ok', text: 'No debt on the balance sheet \u2014 nothing to pay off.' };
  if (cash >= debt) {
    return { cls: 'ok', text: 'Cash covers every dollar of debt ' + (cash / debt).toFixed(1) + '\u00d7 over \u2014 it could pay off all its debt today and still have cash left.' };
  }
  return { cls: 'warn', text: 'Cash covers ' + Math.round(cash / debt * 100) + '% of the debt \u2014 the rest would have to come from earnings or new borrowing.' };
}

function cashDebtHtml(d) {
  if (!isNum(d.bsCash) && !isNum(d.bsDebt)) return '';
  var html = '<div class="section-h">Cash & <span class="gold-text">debt</span></div><div class="kv-grid">';
  html += kvItem('Cash & investments', isNum(d.bsCash) ? fmtCap(d.bsCash) : '—', 'cashinv');
  html += kvItem('Total debt', isNum(d.bsDebt) ? fmtCap(d.bsDebt) : '—', 'totdebt');
  if (isNum(d.bsNet)) {
    html += kvItem(d.bsNet >= 0 ? 'Net cash' : 'Net debt', fmtCap(Math.abs(d.bsNet)), 'netcash');
  }
  html += kvItem('Price / Book', isNum(d.pb) ? fmtNum(d.pb, 2) : '\u2014', 'pricebook');
  html += '</div>';
  var v = cashDebtVerdict(d.bsCash, d.bsDebt);
  if (v) html += '<div class="alert ' + v.cls + '">' + (v.cls === 'ok' ? ico(ICO_OKCIRCLE, 'ico-sm') : ico(ICO_ALERT, 'ico-sm')) + esc(v.text) + '</div>';
  if (d.bsPeriod) html += '<p class="fineprint">Latest balance sheet \u00b7 ' + esc(d.bsPeriod) + ' \u00b7 StockAnalysis</p>';
  return html;
}

/* Estimated-return strip (Justin's call, 2026-11-13 evening): the
 * projected 4-yr CAGR sits at the TOP of the page a tap opens -- the
 * full scorecard and the watchlist overview both -- as an
 * "Estimated return" number. (Scan thumbnails also carry it again,
 * as their own third line, per his follow-up the same evening.)
 * A saved projection's CAGR
 * wins, then the day-cached auto value; the fill below refreshes it
 * and hides the strip when no forecast path exists. The fill guards
 * on the strip's own ticker attribute, so a slow answer for a stock
 * the user has already tapped away from never lands. */
function projValueHtml(ticker, curPrice) {
  var saved = pjSavedCagr(ticker, curPrice);
  var freshEnt = wlProjEntry(ticker);
  var staleEnt = freshEnt ? null : wlProjStale(ticker);
  var cached = isNum(saved) ? saved : (freshEnt ? freshEnt.cagr : (staleEnt ? staleEnt.cagr : null));
  return isNum(cached)
    ? '<span class="sc-proj-v ' + (cached >= 0 ? 'up' : 'down') + (staleEnt && !isNum(saved) ? ' sc-proj-stale' : '') + '">' + (cached >= 0 ? '+' : '') + fmtNum(cached, 1) + '%/yr</span>'
    : '<span class="sc-proj-v sc-proj-wait">Estimating\u2026</span>';
}
function projStripHtml(id, ticker, curPrice) {
  var v = projValueHtml(ticker, curPrice);
  return '<button type="button" class="sc-proj" id="' + id + '" data-proj-ticker="' + esc(ticker) + '" aria-label="Open the projection for ' + esc(ticker) + '"><span class="sc-proj-l"><b>Estimated return</b></span><span class="sc-proj-r">' + v + '<span class="sc-proj-chev">\u203a</span></span></button>';
}
/* The Research header's inline form (Justin's ask, 2026-12-06):
 * the estimated return leaves its full-width strip and sits in
 * the price row instead, at the far right -- value over a small
 * label, mirroring the price block beside it. Still the same
 * button: tapping it opens the projection, and projStripFill
 * fills (or hides) it exactly like the strip. */
function projInlineHtml(id, ticker, curPrice) {
  return '<button type="button" class="sc-est" id="' + id + '" data-proj-ticker="' + esc(ticker) + '" aria-label="Open the projection for ' + esc(ticker) + '">' + projValueHtml(ticker, curPrice) + '<span class="sc-est-l">Est. return</span></button>';
}
function projStripFill(id, ticker) {
  if (isNum(pjSavedCagr(ticker))) return;
  fetchWlProjCagr(ticker).then(function (cg) {
    var el = $(id);
    if (!el || el.getAttribute('data-proj-ticker') !== ticker) return;
    if (!isNum(cg)) { el.style.display = 'none'; return; }
    var v = el.querySelector('.sc-proj-v');
    if (!v) return;
    v.className = 'sc-proj-v ' + (cg >= 0 ? 'up' : 'down');
    v.textContent = (cg >= 0 ? '+' : '') + fmtNum(cg, 1) + '%/yr';
  }).catch(function () {});
}

/* Overall score (2026-11-17, Justin's ask): a researched stock gets
 * the same single score the daily Top 10 shows -- standard weights,
 * 60% valuation + 40% safety, then the scan's own growth blend
 * (70% that score + 30% growth points from the projected 4-yr CAGR;
 * the weight was 25% until Justin raised it to 30% on 2026-11-28)
 * when a forecast path exists; no path, no blend, same as the scan. */
function overallScore(d, cagr) {
  var s = scoreStock(d, STD_W);
  if (!s || !isNum(s.score)) return null;
  var rk = riskScore(d, STD_W);
  if (!rk || !isNum(rk.score)) return null;
  var combined = Math.round(0.6 * s.score + 0.4 * (100 - rk.score));
  if (isNum(cagr)) {
    var cpts = Math.max(0, Math.min(100, (cagr + 20) / 60 * 100));
    return Math.round(0.70 * combined + 0.30 * cpts);
  }
  return combined;
}
function overallCachedCagr(ticker, curPrice) {
  var saved = pjSavedCagr(ticker, curPrice);
  if (isNum(saved)) return { cagr: saved, stale: false };
  var fresh = wlProjEntry(ticker);
  if (fresh && isNum(fresh.cagr)) return { cagr: fresh.cagr, stale: false };
  var stale = wlProjStale(ticker);
  if (stale && isNum(stale.cagr)) return { cagr: stale.cagr, stale: true };
  return { cagr: null, stale: false };
}
function overallHtml(id, d) {
  var cc = overallCachedCagr(d.ticker, d.price);
  var v = overallScore(d, cc.cagr);
  if (v === null) return '';
  return '<div class="sc-overall"><span class="sc-proj-l"><b>Overall score</b></span>' +
    '<span class="sc-overall-v' + (cc.stale ? ' sc-proj-stale' : '') + '" id="' + id + '"' + scanScoreStyle(v) + '>' + v + '</span></div>';
}
function overallFill(id, d) {
  var saved = pjSavedCagr(d.ticker, d.price);
  function done(cg) {
    var el = $(id);
    if (!el) return;
    var v = overallScore(d, isNum(cg) ? cg : (isNum(saved) ? saved : null));
    if (v === null) return;
    el.textContent = v;
    var m = scanScoreStyle(v).match(/color:(rgb\([^)]*\))/);
    if (m) el.style.color = m[1];
    el.classList.remove('sc-proj-stale');
  }
  if (isNum(saved)) { done(saved); return; }
  fetchWlProjCagr(d.ticker).then(done).catch(function () {});
}

/* Verdict headline fit (2026-12-06, Justin: "Make the value line one
 * line"): the verdict word never wraps. Measured fit — step down from
 * the 28px display size until the word fits the card's inner width,
 * floor 14px. Short verdicts measure in under the limit and keep 28px
 * untouched. Covers BOTH verdict cards (Valuation verdict + Safety
 * score — same component, same wrap risk) in both surfaces that render
 * them (scorecard + watchlist overview). */
function fitVerdictWords(root) {
  if (!root || !root.querySelectorAll) return;
  var words = root.querySelectorAll('.verdict .v-word');
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    var card = w.closest ? w.closest('.verdict') : null;
    if (!card) continue;
    w.style.fontSize = '';
    var avail = card.clientWidth - 32; /* .verdict padding: 16px a side */
    if (avail <= 0) continue;
    var size = 28;
    while (size > 14 && w.scrollWidth > avail) {
      size -= 1;
      w.style.fontSize = size + 'px';
    }
  }
}

function renderScorecard(d) {
  lastStock = d;
  var sc = scoreStock(d);
  var traj = epsTrajectory(d);
  var vClass = sc.verdict === 'Undervalued' ? 'undervalued' : (sc.verdict === 'Fairly valued' || sc.verdict === 'Value (cyclical peak risk)') ? 'fair' : 'overpriced';
  var chgCls = isNum(d.dayChangePct) ? (d.dayChangePct >= 0 ? 'up' : 'down') : '';
  var html = '<div class="card">';
  html += '<div class="sc-head"><div class="sc-head-l">' + logoTile(d.ticker, 'lg') + '<div><div class="sc-name">' + esc(d.companyName || d.ticker) + '</div>' +
    '<div class="sc-sub">' + esc([d.ticker, d.exchange, d.sector, d.industry].filter(Boolean).join(' · ')) + '</div></div></div>' +
    '<div class="sc-head-r"><div class="sc-price"><div class="p">' + fmtMoney(d.price) + '</div>' +
    '<div class="chg ' + chgCls + '">' + (isNum(d.dayChangePct) ? fmtPct(d.dayChangePct) + ' today' : '') + '</div></div>' +
    projInlineHtml('sc-proj', d.ticker, d.price) + '</div></div>';
  html += overallHtml('sc-overall-v', d);
  if (d.about) {
    var abLong = d.about.length > 240;
    html += '<div class="sc-about' + (abLong ? ' clamp' : '') + '" id="sc-about">' + esc(d.about) + '</div>';
    if (abLong) html += '<button type="button" class="sc-about-btn" data-about-toggle aria-expanded="false">Read more</button>';
  }
  html += '<div id="sc-brief-zone"></div>';
  html += moreBlockHtml(d);

  if (d.history && d.history.length >= 2) {
    html += '<div class="section-h px-range-h">Price' +
      '<span class="px-range-wrap"><button type="button" class="px-range-btn" id="sc-range-btn" aria-haspopup="true" aria-expanded="false"><span id="sc-range-label">1Y</span> <span class="px-range-chev">\u25be</span></button>' +
      '<div class="px-range-menu" id="sc-range-menu" hidden>' +
      PX_RANGES.map(function (r) { return '<button type="button" class="px-range-opt' + (r.key === '1Y' ? ' on' : '') + '" data-range="' + r.key + '">' + r.key + '</button>'; }).join('') +
      '</div></span></div>' +
      '<div id="sc-chart-box"></div>';
  }
  html += fvBarHtml(d);

  if (sc.score != null) {
    html += '<div class="verdict ' + vClass + '"><div><div class="v-label">Valuation verdict</div>' +
      '<div class="v-word">' + esc(sc.verdict) + '</div></div>' +
      '<button type="button" class="v-score pts-btn" data-mathbtn data-mathtarget="math-vscore" aria-expanded="false">' + sc.score + '<small> / 100</small></button></div>';
    html += '<div class="score-bar"><div style="width:' + sc.score + '%;' + scoreBarBg(sc.score) + '"></div></div>';
    html += '<p class="fineprint sc-hist" id="sc-hist-v" hidden></p>';
    if (weightsAreCustom()) {
      var scStd = scoreStock(d, STD_W);
      if (scStd.score != null && scStd.rawScore !== sc.rawScore) html += '<p class="fineprint">Your scoring weights \u00b7 with the standard weights this scores ' + scStd.rawScore + '.</p>';
    }
    var scMath = 'Score = ' + sc.got + ' pts earned \u00f7 ' + sc.maxAvailable + ' pts available \u00d7 100 = ' + sc.rawScore + '.';
    if (sc.cycCapped) scMath += ' Capped at 70: cyclical severity ' + fmtNum(sc.severity, 2) + ' is 0.5 or higher (peak-earnings risk).';
    html += '<div class="math-box banner-math" id="math-vscore" hidden>' + esc(scMath) + '</div>';
    html += '<table class="factors"><tr><th>Factor</th><th>Value</th><th class="num">Points</th></tr>';
    sc.factors.forEach(function (f, fi) {
      var ik = FACTOR_INFO[f.name];
      html += '<tr><td><strong>' + esc(f.name) + '</strong>' + (ik ? infoDot(ik) : '') + '<div class="factor-note">' + esc(f.note) + '</div></td><td>' + esc(f.display) + '</td><td class="num"><button type="button" class="pts-btn" data-mathbtn data-mathtarget="math-v' + fi + '" aria-expanded="false">' + (f.max === 0 ? '<strong>off</strong>' : '<strong>' + f.pts + '</strong> / ' + f.max) + '</button></td></tr>';
      if (ik) html += '<tr class="info-row"><td colspan="3">' + infoText(ik) + '</td></tr>';
      html += '<tr class="math-row" id="math-v' + fi + '" hidden><td colspan="3"><div class="math-box">' + esc(f.math) + '</div></td></tr>';
    });
    html += '</table>';
    if (sc.maxAvailable < 100) {
      html += '<p class="fineprint">Scaled to 100 over factors with data (' + sc.maxAvailable + ' pts). Missing data is never guessed.</p>';
    }
  } else {
    html += '<div class="alert warn">Not enough data came back to score this stock. The key stats below show what was found.</div>';
  }

  var rk = riskScore(d);
  if (rk.score != null) {
    var sf = safetyOf(rk);
    var rClass = safetyClass(sf);
    html += '<div class="verdict ' + rClass + '"><div><div class="v-label">Safety score</div>' +
      '<div class="v-word">' + esc(rk.verdict) + '</div></div>' +
      '<button type="button" class="v-score pts-btn" data-mathbtn data-mathtarget="math-rscore" aria-expanded="false">' + sf + '<small> / 100</small></button></div>';
    html += '<div class="score-bar risk-bar"><div style="width:' + sf + '%;' + scoreBarBg(sf) + '"></div></div>';
    html += '<p class="fineprint sc-hist" id="sc-hist-s" hidden></p>';
    if (weightsAreCustom()) {
      var rkStd = riskScore(d, STD_W);
      if (rkStd.score != null && rkStd.score !== rk.score) html += '<p class="fineprint">Your scoring weights \u00b7 with the standard weights the safety score is ' + (100 - rkStd.score) + '.</p>';
    }
    var rkMath = 'Base safety = 100 \u2212 base risk ' + rk.base + ' (from ' + rk.got + ' risk pts \u00f7 ' + rk.maxAvailable + ' pts available \u00d7 100) = ' + (100 - rk.base) + '.';
    if (rk.cyc && rk.cyc.severity > 0) rkMath += ' Cyclical overlay: ' + (100 - rk.base) + ' \u2212 (100 \u2212 ' + rk.base + ') \u00d7 ' + fmtNum(rk.cyc.severity, 2) + ' \u00d7 0.6 = ' + (100 - rk.base - rk.cycAdj) + '.';
    if (rk.cliff && rk.cliff.severity > 0) rkMath += ' Cliff overlay: ' + (100 - rk.base - rk.cycAdj) + ' \u2212 (100 \u2212 ' + (rk.base + rk.cycAdj) + ') \u00d7 ' + fmtNum(rk.cliff.severity, 2) + ' \u00d7 0.6 = ' + sf + '.';
    html += '<div class="math-box banner-math" id="math-rscore" hidden>' + esc(rkMath) + '</div>';
    html += '<table class="factors"><tr><th>Safety factor</th><th>Value</th><th class="num">Safety pts</th></tr>';
    rk.factors.forEach(function (f, fi) {
      var ik = FACTOR_INFO[f.name];
      html += '<tr><td><strong>' + esc(f.name) + '</strong>' + (ik ? infoDot(ik) : '') + '<div class="factor-note">' + esc(f.note) + '</div></td><td>' + esc(f.display) + '</td><td class="num"><button type="button" class="pts-btn" data-mathbtn data-mathtarget="math-r' + fi + '" aria-expanded="false">' + (f.max === 0 ? '<strong>off</strong>' : '<strong>' + (f.max - f.pts) + '</strong> / ' + f.max) + '</button></td></tr>';
      if (ik) html += '<tr class="info-row"><td colspan="3">' + infoText(ik) + '</td></tr>';
      html += '<tr class="math-row" id="math-r' + fi + '" hidden><td colspan="3"><div class="math-box">' + esc(f.sMath || f.math) + '</div></td></tr>';
    });
    var cycSig = rk.cyc ? [rk.cyc.signals.margin, rk.cyc.signals.epsDD, rk.cyc.signals.epsGrowth, rk.cyc.signals.revSurge].filter(isNum) : [];
    if (rk.cyc && cycSig.length) {
      var cd = rk.cyc.detail, cParts = [];
      if (isNum(rk.cyc.signals.margin)) cParts.push('Margin ' + fmtNum(cd.marginRatio, 1) + '\u00d7 its long-run average');
      if (isNum(rk.cyc.signals.epsDD)) cParts.push('worst EPS drawdown \u2212' + fmtNum(cd.ddPct, 0) + '% (' + cd.downYears + ' down yrs)');
      if (isNum(rk.cyc.signals.epsGrowth)) cParts.push('EPS ' + fmtPct(cd.epsG, 0) + ' in a year');
      if (isNum(rk.cyc.signals.revSurge)) cParts.push('revenue ' + fmtNum(cd.revRatio, 1) + '\u00d7 in 2 yrs');
      if (rk.cyc.sectorBoost) cParts.push('cyclical sector \u00d71.15');
      if (rk.cyc.capped) cParts.push('capped at 0.80 \u2014 only ' + rk.cyc.sigCount + ' signals have data');
      if (rk.cyc.limitedHistory) cParts.push('limited history (<5 yrs) \u2014 margin & drawdown signals skipped');
      // Short one-line note on the row; the full signal breakdown
      // lives behind the (i), with the explainer (Justin's ask,
      // 2026-11-01: the blurb was too long out in the open).
      var cNote = 'Peak-cycle check vs its own history';
      if (!rk.cyc.gatePassed) cNote += ' \u00b7 gate not met, no adjustment';
      else if (rk.cyc.limitedHistory) cNote += ' \u00b7 limited history';
      var cDetail = INFO_TEXT.cycsev + (cParts.length ? '<br><br>This stock: ' + esc(cParts.join(' \u00b7 ')) + '.' : '');
      html += '<tr><td><strong>Cyclical earnings risk</strong>' + infoDot('cycsev') + '<div class="factor-note">' + esc(cNote) + '</div></td><td>Severity ' + fmtNum(rk.cyc.severity, 2) + '</td><td class="num"><button type="button" class="pts-btn" data-mathbtn data-mathtarget="math-cyc" aria-expanded="false"><strong>\u2212' + rk.cycAdj + '</strong></button></td></tr>';
      html += '<tr class="info-row"><td colspan="3"><span class="info-text" data-info-text="cycsev">' + cDetail + '</span></td></tr>';
      var cycMath = 'Safety lost = (100 \u2212 base risk ' + rk.base + ') \u00d7 severity ' + fmtNum(rk.cyc.severity, 2) + ' \u00d7 0.6 = \u2212' + rk.cycAdj + ' \u2192 safety ' + (100 - rk.base - rk.cycAdj) + '.';
      if (cParts.length) cycMath = 'Severity ' + fmtNum(rk.cyc.severity, 2) + ': ' + cParts.join(' \u00b7 ') + '.<br>' + cycMath;
      html += '<tr class="math-row" id="math-cyc" hidden><td colspan="3"><div class="math-box">' + cycMath + '</div></td></tr>';
    }
    if (rk.cliff && rk.cliff.known) {
      var fNote = rk.cliff.severity > 0 ? 'Earnings peak inside the forecast, then fall' : 'No fall after the forecast peak';
      if (rk.cliff.stamped) fNote = 'From the stored scan check';
      var fDetail = INFO_TEXT.cliffsev;
      if (rk.cliff.severity > 0 && isNum(rk.cliff.peak) && isNum(rk.cliff.worst)) fDetail += '<br><br>This stock: EPS peaks at ' + fmtNum(rk.cliff.peak) + ' (' + esc(rk.cliff.peakLabel) + '), then falls to ' + fmtNum(rk.cliff.worst) + ' by ' + esc(rk.cliff.worstLabel) + ' \u2014 a ' + fmtNum(Math.abs(rk.cliff.drop) * 100, 0) + '% fall.';
      html += '<tr><td><strong>Earnings cliff ahead</strong>' + infoDot('cliffsev') + '<div class="factor-note">' + esc(fNote) + '</div></td><td>Severity ' + fmtNum(rk.cliff.severity, 2) + '</td><td class="num"><button type="button" class="pts-btn" data-mathbtn data-mathtarget="math-cliff" aria-expanded="false"><strong>\u2212' + rk.cliffAdj + '</strong></button></td></tr>';
      html += '<tr class="info-row"><td colspan="3"><span class="info-text" data-info-text="cliffsev">' + fDetail + '</span></td></tr>';
      var cliffMath = 'Safety lost = (100 \u2212 ' + (rk.base + rk.cycAdj) + ') \u00d7 severity ' + fmtNum(rk.cliff.severity, 2) + ' \u00d7 0.6 = \u2212' + rk.cliffAdj + ' \u2192 final safety ' + sf + '.';
      html += '<tr class="math-row" id="math-cliff" hidden><td colspan="3"><div class="math-box">' + cliffMath + '</div></td></tr>';
    }
    html += '</table>';
    if ((rk.cyc && cycSig.length) || (rk.cliff && rk.cliff.known)) {
      html += '<p class="fineprint">Base safety ' + (100 - rk.base) + ' \u00b7 cyclical \u2212' + rk.cycAdj + ' \u00b7 cliff \u2212' + rk.cliffAdj + ' \u00b7 final ' + sf + '. Higher = safer \u00b7 base scaled to 100 over factors with data (' + rk.maxAvailable + ' pts).</p>';
    } else {
      html += '<p class="fineprint">Higher = safer \u00b7 scaled to 100 over factors with data (' + rk.maxAvailable + ' pts).</p>';
    }
  }

  html += radarCardHtml(d);

  /* Flags replaced both screens here (2026-11-19). */
  html += flagsHtml(d);

  html += '<div class="section-h">Key <span class="gold-text">stats</span></div><div class="kv-grid">';
  html += kvItem('Market cap', fmtCap(d.marketCap), 'mktcap');
  html += kvItem('Forward P/E', isNum(d.forwardPE) ? fmtNum(d.forwardPE, 2) + (d.forwardPECalc ? ' (calc.)' : '') : '—', 'fwpe');
  html += kvItem('P/E (trailing)', isNum(d.pe) ? fmtNum(d.pe, 2) : '—', 'pe');
  html += kvItem('PEG', isNum(d.peg) ? fmtNum(d.peg, 2) + (d.pegCalc ? ' (calc.)' : '') : '—', 'peg');
  html += kvItem('EPS (trailing)', isNum(d.epsTTM) ? fmtNum(d.epsTTM) : '—', 'epsttm');
  html += kvItem('EPS growth next yr', isNum(d.epsGrowthNextY) ? fmtPct(d.epsGrowthNextY) : '—', 'epsgrowth');
  if (d.epsRecord && d.epsRecord.n >= 4) {
    html += kvItem('EPS miss rate · last ' + d.epsRecord.n + ' qtrs', d.epsRecord.missPct + '%', 'epsmiss');
    html += kvItem('EPS beat rate · last ' + d.epsRecord.n + ' qtrs', d.epsRecord.beatPct + '%', 'epsbeat');
  }
  html += kvItem('Revenue growth (TTM)', isNum(d.salesGrowthTTM) ? fmtPct(d.salesGrowthTTM) : '—', 'revttm');
  if (isNum(d.revGrowthQtr)) {
    html += kvItem('Revenue growth (latest qtr)', fmtPct(d.revGrowthQtr), 'revqtr');
  }
  html += kvItem('Gross margin', isNum(d.grossMargin) ? fmtNum(d.grossMargin, 1) + '%' : '—', 'gmargin');
  html += kvItem('Operating margin', isNum(d.operMargin) ? fmtNum(d.operMargin, 1) + '%' : '—', 'omargin');
  html += kvItem('Profit margin', isNum(d.profitMargin) ? fmtNum(d.profitMargin, 1) + '%' : '—', 'pmargin');
  html += kvItem('Debt / Equity', isNum(d.debtEq) ? fmtNum(d.debtEq, 2) : '—', 'debteq');
  html += kvItem('ROE', isNum(d.roe) ? fmtNum(d.roe, 1) + '%' : '—', 'roe');
  html += kvItem('Beta', isNum(d.beta) ? fmtNum(d.beta, 2) : '—', 'beta');
  html += kvItem('52-wk range', (isNum(d.low52) ? fmtMoney(d.low52) : '—') + ' – ' + (isNum(d.high52) ? fmtMoney(d.high52) : '—'), 'range52');
  html += kvItem('Below 52-wk high', isNum(d.pctBelowHigh) ? fmtNum(d.pctBelowHigh, 1) + '%' : '—', 'belowhigh');
  html += kvItem('Analyst 1-yr target', isNum(d.target1Y) ? fmtMoney(d.target1Y) : '—', 'target');
  if (isNum(d.instOwn)) html += kvItem('Institutional ownership', fmtNum(d.instOwn, 1) + '%', 'instown');
  html += '</div>';

  html += cashDebtHtml(d);

  html += dividendHtml(d);

  var profitWarn = epsProfitWarning(d);
  if (profitWarn) html += '<div class="alert warn">' + ico(ICO_ALERT, 'ico-sm') + esc(profitWarn) + '</div>';

  html += '<div class="section-h">EPS trajectory — <span class="gold-text">cliff check</span></div>';
  if (traj.points.length >= 2) {
    html += '<div class="chart-wrap">' + barChartSVG(traj.points) + '</div><div id="eps-read" class="eps-read" hidden></div>';
    if (traj.warning) html += '<div class="alert warn">' + ico(ICO_ALERT, 'ico-sm') + esc(traj.warning) + '</div>';
    else html += '<div class="alert ok">' + ico(ICO_OKCIRCLE, 'ico-sm') + 'No cliff in the consensus path — estimates don\'t fall off a peak inside the forecast window. That doesn\'t make it safe; it means the cheapness isn\'t obviously a peak-earnings illusion.</div>';
  } else {
    html += '<p class="fineprint">Not enough EPS data came back to run the cliff check for this ticker.</p>';
  }

  var proCached = lsGet(PRO_KEY, null);
  html += '<div class="section-h">SWOT — <span class="gold-text">Deep Dive</span></div><div id="ai-swot-zone">' +
    ((proCached && !proCached.pro) ? deepSwotLockHtml() : sklSwotHtml()) + '</div>';

  var swot = buildSwot(d);
  html += '<div class="section-h">SWOT — <span class="gold-text">from the numbers</span></div>';
  html += '<div class="swot-grid">' +
    swotBox('S', 'Strengths', swot.S, 'sw-s') + swotBox('W', 'Weaknesses', swot.W, 'sw-w') +
    swotBox('O', 'Opportunities', swot.O, 'sw-o') + swotBox('T', 'Threats', swot.T, 'sw-t') + '</div>';
  html += '<p class="fineprint">Auto-generated from the figures on this page — numbers only, no news.</p>';

  /* Action list (Justin's ask, 2026-11-15): the pill buttons became
   * a clean row list -- one action per line, arrow at the right,
   * tap takes you there. Reads like a settings/brokerage list. */
  var wlItem = null;
  getWatchlist().forEach(function (x) { if (x.ticker === d.ticker) wlItem = x; });
  html += '<div class="sc-actions">' +
    (wlItem
      ? '<button class="sc-act" id="sc-edit-target" type="button"><span>Edit target' + (isNum(wlItem.target) ? ' \u00b7 ' + fmtMoney(wlItem.target) : '') + '</span><span class="sc-act-arrow">›</span></button>' +
        '<button class="sc-act" id="sc-remove-watch" type="button"><span>Remove from watchlist</span><span class="sc-act-arrow">›</span></button>'
      : '<button class="sc-act" id="sc-watch" type="button"><span>Add to watchlist</span><span class="sc-act-arrow">›</span></button>') +
    '<button class="sc-act" id="sc-journal" type="button"><span>Journal this stock</span><span class="sc-act-arrow">›</span></button>' +
    '<button class="sc-act" id="sc-project" type="button"><span>Project it</span><span class="sc-act-arrow">›</span></button>' +
    '<button class="sc-act" id="sc-charts" type="button"><span>Charts</span><span class="sc-act-arrow">›</span></button>' +
    '<button class="sc-act" id="sc-holders" type="button"><span>Holders</span><span class="sc-act-arrow">›</span></button>' +
    '<button class="sc-act" id="sc-refresh" type="button"><span>Refresh data</span><span class="sc-act-arrow">›</span></button>' +
    '<button class="sc-act" id="sc-sec" type="button"><span>SEC filings</span><span class="sc-act-arrow">›</span></button>' +
    /* The YouTube Earnings call row lived only on the watchlist
     * overview; when watchlist taps moved to the Research tab
     * (2026-11-26) the overview became unreachable and the row
     * effectively vanished -- Justin caught it the same night.
     * It belongs here too, next to SEC filings. */
    '<a class="sc-act sc-ext" href="https://www.youtube.com/results?search_query=' + encodeURIComponent(d.ticker + ' earnings call') + '" target="_blank" rel="noopener"><span>Earnings call</span><span class="sc-act-arrow">↗</span></a></div>';

  html += stockNewsSectionHtml('sc', d.ticker);
  html += txSectionHtml(d.ticker);
  html += similarSectionHtml(d.ticker);

  var when = d.fetchedAt ? new Date(d.fetchedAt).toLocaleString() : '';
  if (d.partial) html += (scSteps && scSteps.T === d.ticker)
    ? '<div class="alert warn ws-banner" data-ws-host="banner">' + scStepsBannerHtml() + '</div>'
    : '<div class="alert warn">Fast data is in — still pulling valuation details (forward P/E, PEG, margins)… the score updates when they land.</div>';
  html += '<p class="src-line">Sources: ' + esc(d.sources.join(', ') || '—') + ' · Fetched ' + esc(when) + (d.fromCache ? ' (cached, ≤15 min old)' : '') +
    (d.route ? ' · Route: ' + esc(d.route === 'public relay' ? 'public relay (backup)' : d.route) : '') +
    '. Figures can differ slightly between sources and from your broker. Research tool, not financial advice.</p>';
  html += '</div>';
  $('score-result').innerHTML = html;
  fitVerdictWords($('score-result'));
  $('score-empty').style.display = 'none';
  projStripFill('sc-proj', d.ticker);
  overallFill('sc-overall-v', d);
  loadBriefing(d);
  if (!d.about) loadAboutLate(d.ticker);
  loadStockNews('sc', d.ticker);
  bindEpsChart(d);
  loadTxSection(d);
  loadSimilarStocks(d);

  loadDeepSwot(d);
  loadScoreHistory(d);
  loadDivGrowth(d);
  var moreUnlockBtn = document.querySelector('#score-result .more-lock .pro-unlock');
  if (moreUnlockBtn) moreUnlockBtn.addEventListener('click', function () { openProSheet(); });
  document.querySelectorAll('[data-stoggle]').forEach(function (b) {
    b.addEventListener('click', function () {
      var body = document.querySelector('[data-sbody="' + b.getAttribute('data-stoggle') + '"]');
      if (!body) return;
      var open = body.hidden;
      ddAnimBody(body, open);
      b.classList.toggle('open', open);
    });
  });
  renderScChart(d);
  var scWatchBtn = $('sc-watch');
  if (scWatchBtn) scWatchBtn.addEventListener('click', function () {
    navPush();
    addToWatchlist(d.ticker, isNum(d.price) ? d.price : null);
    switchTab('watchlist');
  });
  /* Edit target + Remove moved here from the old watchlist
   * overview (2026-11-26, when the watchlist tap started landing
   * on this card instead). Same behavior as there: prompt for the
   * target; removal offers Undo. Both re-render this card so the
   * action rows reflect the new state. */
  var scEditT = $('sc-edit-target');
  if (scEditT) scEditT.addEventListener('click', function () {
    var cur = getWatchlist().filter(function (x) { return x.ticker === d.ticker; })[0];
    var v = window.prompt('Target buy price for ' + d.ticker + ' ($):', cur && isNum(cur.target) ? cur.target : '');
    if (v === null) return;
    var n = parseFloat(v);
    var wl2 = getWatchlist();
    wl2.forEach(function (x) { if (x.ticker === d.ticker) x.target = isNum(n) ? n : null; });
    setWatchlist(wl2);
    renderWatchlist(false);
    renderScorecard(d);
  });
  var scRmW = $('sc-remove-watch');
  if (scRmW) scRmW.addEventListener('click', function () {
    var wlNow = getWatchlist();
    var rmIdx = -1, rmItem = null;
    wlNow.forEach(function (x, i) { if (x.ticker === d.ticker) { rmIdx = i; rmItem = x; } });
    setWatchlist(wlNow.filter(function (x) { return x.ticker !== d.ticker; }));
    renderWatchlist(false);
    renderScorecard(d);
    if (rmItem) showUndoToast(d.ticker + ' removed from your watchlist.', function () {
      var wl3 = getWatchlist();
      wl3.splice(Math.min(rmIdx, wl3.length), 0, rmItem);
      setWatchlist(wl3);
      renderWatchlist(false);
      renderScorecard(d);
    });
  });
  $('sc-journal').addEventListener('click', function () {
    navPush();
    jrReturnTab = 'scorecard';
    switchTab('journal');
    startJournalEdit(d.ticker);
  });
  /* The Estimated return strip opens the same projection as the
   * Project it button (Justin's ask, 2026-11-13: tapping the return
   * brings you to the company's projection). */
  var scOpenProjection = function () {
    navPush();
    switchTab('tools');
    setTool('pj');
    $('pj-ticker').value = d.ticker;
    fillProjection(d);
    runProjection();
    pjEnsureExitData(d).then(function () {
      if (String($('pj-mult').value) !== String(pjMultAuto) || ($('pj-ticker').value || '').trim().toUpperCase() !== d.ticker) return;
      if (!pjApplyAuto(d)) return;
      pjSetLoadedStatusParts('Loaded ' + d.ticker + ' from the scorecard', [pjPeNote]);
      runProjection();
    });
  };
  $('sc-project').addEventListener('click', scOpenProjection);
  $('sc-proj').addEventListener('click', scOpenProjection);
  $('sc-charts').addEventListener('click', function () {
    navPush();
    switchTab('tools');
    setTool('charts');
    $('qm-ticker').value = d.ticker;
    loadQm();
  });
  $('sc-refresh').addEventListener('click', function () { runSearch(d.ticker, true); });
  $('sc-holders').addEventListener('click', function () { openHolders(d); });
  $('sc-sec').addEventListener('click', function () { openStatements(d); });
}

/* Holders screen (Justin's ask, 2026-11-21): the "Holders" action
 * row on the scorecard and the watchlist overview opens a sheet of
 * the top institutional holders -- Nasdaq's 13F data, the same
 * filings behind the FinFab screen he shared. Per holder: % of the
 * company (shares held / shares outstanding), the filing's report
 * date, and how the position changed. Named insiders aren't in this
 * source (Yahoo's insider list is crumb-walled), so the summary
 * carries the insider ownership % from Finviz instead. Day-cached:
 * 13F data only moves quarterly. */
var HOLDERS_KEY = 'sr_holders_v1';
function holdersNum(v) {
  if (isNum(v)) return v;
  if (v == null) return null;
  var n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return isNum(n) ? n : null;
}
function holdersDate(s) {
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  if (!m) return s || '';
  var MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return MN[+m[1] - 1] + ' ' + (+m[2]) + ', ' + m[3];
}
async function fetchHolders(T) {
  var all = lsGet(HOLDERS_KEY, {});
  var hit = all[T];
  if (hit && hit.day === new Date().toDateString() && hit.list && hit.list.length) return hit;
  try {
    var j = await relayJSON('https://api.nasdaq.com/api/company/' + encodeURIComponent(T) + '/institutional-holdings?assetclass=stocks', 20000);
    var data = j && j.data;
    if (!data) return null;
    var sum = data.ownershipSummary || {};
    var sharesOutM = holdersNum((sum.ShareoutstandingTotal || {}).value); // millions
    var rows = (((data.holdingsTransactions || {}).table || {}).rows) || [];
    var list = rows.map(function (r) {
      var shares = holdersNum(r.sharesHeld);
      return { name: r.ownerName || '', date: r.date || '', shares: shares,
        pct: (isNum(shares) && sharesOutM) ? shares / (sharesOutM * 1e6) * 100 : null,
        chg: holdersNum(r.sharesChangePCT) };
    }).filter(function (h) { return h.name && isNum(h.shares); });
    list.sort(function (a, b) { return b.shares - a.shares; });
    list = list.slice(0, 15);
    if (!list.length) return null;
    var out = { day: new Date().toDateString(), instPct: (sum.SharesOutstandingPCT || {}).value || '',
      count: holdersNum((data.holdingsTransactions || {}).institutionalHolders), list: list };
    all[T] = out;
    lsSet(HOLDERS_KEY, all);
    return out;
  } catch (e) { return null; }
}
function holdersChgHtml(chg) {
  if (!isNum(chg) || chg === 0) return '<div class="hld-chg mut">—</div>';
  var up = chg > 0;
  return '<div class="hld-chg ' + (up ? 'up' : 'down') + '">' + (up ? '▲ ' : '▼ ') + Math.abs(Math.round(chg)) + '%</div>';
}
function openHolders(d) {
  var ov = $('holders-overlay'), body = $('holders-body');
  if (!ov || !body) return;
  var head = '<div class="hld-title">Holders</div><div class="hld-sub">' + esc(d.name || d.ticker) + ' · ' + esc(d.ticker) + '</div>';
  ov.hidden = false;
  setMainLock('holders', true);
  body.innerHTML = head + sklHoldersHtml();
  fetchHolders(d.ticker).then(function (h) {
    if (ov.hidden) return;
    if (!h) {
      body.innerHTML = head + '<div class="status">No institutional holdings data for ' + esc(d.ticker) + ' — some funds, ADRs and very small companies aren\'t covered.</div>';
      return;
    }
    var html = head + '<div class="hld-sum">';
    if (h.instPct) html += '<span class="hld-chip">Institutions own ' + esc(h.instPct) + '</span>';
    if (isNum(d.insiderOwn)) html += '<span class="hld-chip">Insiders own ' + fmtNum(d.insiderOwn, 1) + '%</span>';
    if (isNum(h.count)) html += '<span class="hld-chip">' + Math.round(h.count).toLocaleString('en-US') + ' institutional holders</span>';
    html += '</div>';
    h.list.forEach(function (x) {
      html += '<div class="hld-row"><div class="hld-name-wrap"><div class="hld-name">' + esc(x.name) + '</div>' +
        '<div class="hld-date">' + esc(holdersDate(x.date)) + '</div>' +
        '<div class="hld-shares">' + fmtSharesShort(x.shares) + ' shares</div></div>' +
        '<div class="hld-right"><div class="hld-pct">' + (isNum(x.pct) ? fmtNum(x.pct, 2) + '%' : '—') + '</div>' + holdersChgHtml(x.chg) + '</div></div>';
    });
    html += '<p class="fineprint">Top institutional holders from 13F filings (via Nasdaq). Dates are each filing\'s report date, so they can lag by up to a quarter. % of company = shares held ÷ shares outstanding.</p>';
    body.innerHTML = html;
  });
}
function closeHolders() {
  var ov = $('holders-overlay');
  if (ov) ov.hidden = true;
  setMainLock('holders', false);
}

/* Financial statements (Justin's ask, 2026-11-27): the SEC filings
 * action row opens a sheet with the three statements -- Income,
 * Balance sheet, Cash flow -- rendered as tables from the same
 * StockAnalysis pages Charts reads (they compile the company's
 * SEC filings), with a Yearly/Quarterly switch and the old
 * SEC.gov filings list kept as a link at the bottom. */
var STMT_DEFS = {
  inc: { label: 'Income', path: 'income-statement/' },
  bs: { label: 'Balance sheet', path: 'balance-sheet/' },
  cf: { label: 'Cash flow', path: 'cash-flow-statement/' }
};
var STMT_KEY = 'sr_stmt_v1';
var stmtState = { T: null, name: '', kind: 'inc', freq: 'y' };
function stmtCleanLabel(l) {
  l = String(l || '').replace(/\s+/g, ' ').trim();
  if (/ \(YoY\)$/.test(l)) l = l.slice(0, -6);
  if (!/ Growth$/.test(l)) return l;
  var base = l.slice(0, -7);
  var m = base.match(/^(.+?) \1$/);
  if (m) return m[1];
  if (/ EPS$/.test(base)) return base.slice(0, -4);
  return base;
}
function parseSAStatement(html, yearly) {
  if (!html) return null;
  var head = yearly ? 'Fiscal Year' : 'Fiscal Quarter';
  var chunks = String(html).match(/<table\b[^>]*>[\s\S]*?<\/table>/g) || [];
  var mainChunks = chunks.filter(function (c) {
    var tag = c.slice(0, c.indexOf('>') + 1);
    return tag.indexOf('financials-table') !== -1 && tag.indexOf('main-table-') !== -1 && tag.indexOf('main-table-additional-metrics') === -1;
  });
  var tables = saTables(mainChunks.length ? mainChunks.join('\n') : html);
  var periods = null, rows = [], seen = {};
  tables.forEach(function (t) {
    if (!t.length || t[0][0] !== head) return;
    if (!mainChunks.length && periods) return; /* older markup: the first table is the statement */
    if (!periods) periods = t[0].slice(1, 13);
    t.slice(1).forEach(function (r) {
      if (!r[0]) return;
      var vals = r.slice(1, 1 + periods.length);
      if (/Growth/.test(r[0]) && vals.every(function (v) { return v === '' || v === '-' || /^-?[\d.,]+%$/.test(v); })) return;
      var label = stmtCleanLabel(r[0]);
      if (label === 'Period Ending') {
        if (!seen.__pe) { seen.__pe = 1; rows.push({ label: label, vals: vals, dates: true }); }
        return;
      }
      if (seen[label]) return;
      seen[label] = 1;
      rows.push({ label: label, vals: vals, total: /^Total\b/.test(label) || label === 'Net Income' || label === 'Gross Profit' || label === 'Operating Income' || label === 'Free Cash Flow' });
    });
  });
  if (!periods || !rows.length) return null;
  return { periods: periods, rows: rows };
}
async function fetchStatement(T, kind, freq) {
  var key = T + '|' + kind + '|' + freq;
  var cache = lsGet(STMT_KEY, {});
  var e = cache[key];
  if (e && Date.now() - e.at < 86400000 && e.data) return e.data;
  var url = 'https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/' + STMT_DEFS[kind].path + (freq === 'q' ? '?p=quarterly' : '');
  var needle = freq === 'q' ? 'Fiscal Quarter' : 'Fiscal Year';
  var html = await relayFetch(url, { timeout: 25000, validate: function (t) { return t.indexOf(needle) !== -1; } }).catch(function () { return null; });
  var data = parseSAStatement(html, freq !== 'q');
  if (data) { cache[key] = { at: Date.now(), data: data }; lsSet(STMT_KEY, cache); }
  return data;
}
function stmtNumInfo(v) {
  if (v == null) return null;
  var s = String(v).trim();
  if (!s || s === '-' || s === '\u2014') return null;
  var pct = /%$/.test(s);
  var neg = /^\(.*\)$/.test(s);
  s = s.replace(/[(),$%\s]/g, '');
  if (!/^-?[\d.]+$/.test(s)) return null;
  var n = parseFloat(s);
  if (!isFinite(n)) return null;
  return { n: neg ? -Math.abs(n) : n, pct: pct };
}
function stmtTableHtml(data) {
  var h = '<div class="stmt-scroll"><table class="stmt-table"><thead><tr><th></th>';
  data.periods.forEach(function (p) { h += '<th>' + esc(p) + '</th>'; });
  h += '</tr></thead><tbody>';
  data.rows.forEach(function (r, ri) {
    h += '<tr' + (r.total ? ' class="stmt-total"' : '') + (r.dates ? ' class="stmt-dates"' : '') + '><td>' + esc(r.label) + '</td>';
    r.vals.forEach(function (v, ci) {
      /* Every number carries the research tab's dotted underline
       * (Justin's ask, 2026-11-27): tapping it shows the growth
       * from the period before in the readout line. Dates and
       * blanks stay plain text. */
      h += (!r.dates && stmtNumInfo(v))
        ? '<td><button type="button" class="stmt-num" data-r="' + ri + '" data-c="' + ci + '">' + esc(v) + '</button></td>'
        : '<td>' + esc(v || '-') + '</td>';
    });
    h += '</tr>';
  });
  return h + '</tbody></table></div><p class="fineprint">Figures in millions of dollars, except per-share figures. Compiled from the company\'s SEC filings.</p>';
}
function stmtWireNums(zone, data) {
  zone.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('.stmt-num') : null;
    if (!b) return;
    var ri = +b.getAttribute('data-r'), ci = +b.getAttribute('data-c');
    var row = data.rows[ri];
    var cur = row && stmtNumInfo(row.vals[ci]);
    if (!row || !cur) return;
    zone.querySelectorAll('.stmt-num.on').forEach(function (x) { x.classList.remove('on'); });
    b.classList.add('on');
    var read = $('stmt-read');
    if (!read) return;
    /* Columns run newest first, so the period before is the
     * next column over. */
    var per = data.periods[ci] || '';
    var prevPer = data.periods[ci + 1];
    var unit = stmtState.freq === 'q' ? 'quarter' : 'year';
    var txt;
    if (prevPer === undefined) {
      txt = esc(row.label) + ' \u00b7 ' + esc(per) + ': no earlier ' + unit + ' in this table';
    } else {
      var prev = stmtNumInfo(row.vals[ci + 1]);
      if (!prev) {
        txt = esc(row.label) + ' \u00b7 ' + esc(per) + ': no comparison \u2014 the ' + unit + ' before was not reported';
      } else if (prev.n === 0) {
        txt = esc(row.label) + ' \u00b7 ' + esc(per) + ': no comparison \u2014 the ' + unit + ' before was 0';
      } else if (cur.pct || prev.pct) {
        var dp = cur.n - prev.n;
        txt = esc(row.label) + ' \u00b7 ' + esc(per) + ': <b class="' + (dp >= 0 ? 'up' : 'down') + '">' + (dp >= 0 ? '+' : '\u2212') + Math.abs(dp).toFixed(1) + ' pts</b> vs ' + esc(prevPer);
      } else {
        var g = (cur.n - prev.n) / Math.abs(prev.n) * 100;
        txt = esc(row.label) + ' \u00b7 ' + esc(per) + ': <b class="' + (g >= 0 ? 'up' : 'down') + '">' + fmtPct(g) + '</b> vs ' + esc(prevPer);
      }
    }
    read.innerHTML = txt;
    read.hidden = false;
  });
}
function renderStatement() {
  var body = $('stmt-body');
  if (!body) return;
  var st = stmtState;
  var head = '<div class="hld-title">Financial statements</div><div class="hld-sub">' + esc(st.name && st.name !== st.T ? st.name + ' \u00b7 ' + st.T : st.T) + '</div>';
  var seg = '<div class="stmt-seg">' + Object.keys(STMT_DEFS).map(function (k) {
    return '<button type="button" data-stmtkind="' + k + '"' + (st.kind === k ? ' class="on"' : '') + '>' + STMT_DEFS[k].label + '</button>';
  }).join('') + '</div>';
  var per = '<div class="stmt-seg stmt-per">' + [['y', 'Yearly'], ['q', 'Quarterly']].map(function (pf) {
    return '<button type="button" data-stmtfreq="' + pf[0] + '"' + (st.freq === pf[0] ? ' class="on"' : '') + '>' + pf[1] + '</button>';
  }).join('') + '</div>';
  var ext = '<p class="stmt-ext"><a href="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=' + encodeURIComponent(st.T) + '&type=&dateb=&owner=include&count=10" target="_blank" rel="noopener">All filings on SEC.gov \u2197</a></p>';
  body.innerHTML = head + '<div id="fil-sum-zone"></div>' + seg + per + '<div id="stmt-read" class="stmt-read" hidden></div><div id="stmt-zone"><div class="skl-wrap" aria-hidden="true"><div class="skl skl-strip"></div><div class="skl skl-strip"></div><div class="skl skl-strip"></div><div class="skl skl-strip"></div></div></div>' + ext;
  body.querySelectorAll('[data-stmtkind]').forEach(function (b) {
    b.addEventListener('click', function () { stmtState.kind = b.getAttribute('data-stmtkind'); renderStatement(); });
  });
  body.querySelectorAll('[data-stmtfreq]').forEach(function (b) {
    b.addEventListener('click', function () { stmtState.freq = b.getAttribute('data-stmtfreq'); renderStatement(); });
  });
  var fz = $('fil-sum-zone');
  if (fz) {
    if (filSumSession.T === st.T && filSumSession.html !== null) {
      fz.innerHTML = filSumSession.html;
      wireFilListen(fz);
      bindProLock(fz);
    } else {
      loadFilSummary(st.T);
    }
  }
  var zone = $('stmt-zone');
  fetchStatement(st.T, st.kind, st.freq).then(function (data) {
    if (!zone || !document.body.contains(zone)) return;
    zone.innerHTML = data ? stmtTableHtml(data) : '<div class="status">No data found</div>';
    if (data) stmtWireNums(zone, data);
  });
}
function openStatements(d) {
  var ov = $('stmt-overlay');
  if (!ov) return;
  stmtState = { T: d.ticker, name: d.name || '', kind: 'inc', freq: 'y' };
  filSumSession = { T: d.ticker, html: null, speech: '' };
  filStopSpeak();
  ov.hidden = false;
  setMainLock('stmt', true);
  renderStatement();
}
function closeStatements() {
  filStopSpeak();
  var ov = $('stmt-overlay');
  if (ov) ov.hidden = true;
  setMainLock('stmt', false);
}

/* Skeleton loaders (2026-11-19): content-shaped shimmer blocks shown
 * while a cold load is in flight, instead of a blank screen under a
 * loader. renderScorecard / renderMarket overwrite them wholesale
 * when the real content lands. */
function scSkeletonHtml() {
  return '<div class="skl-wrap" aria-hidden="true">' +
    '<div class="skl skl-name"></div><div class="skl skl-sub"></div>' +
    '<div class="skl skl-price"></div>' +
    '<div class="skl skl-strip"></div><div class="skl skl-strip"></div>' +
    '<div class="skl skl-chart"></div>' +
    '<div class="skl skl-banner"></div><div class="skl skl-banner"></div></div>';
}
function mktSkeletonHtml() {
  var p = '<div class="ws-mktcap">Pulling the latest market numbers — prices, interest rates, and investor sentiment.</div><div class="skl-wrap" aria-hidden="true">';
  for (var i = 0; i < 3; i++) {
    p += '<div class="skl skl-mktname"></div><div class="skl skl-mktval"></div><div class="skl skl-mktchart"></div>';
  }
  return p + '</div>';
}
/* No-spinners pass (2026-11-22, Justin's rule): every loading state
 * in the app is a skeleton shaped like what it stands in for -- the
 * helpers below cover the small and mid-size spots; scSkeletonHtml
 * and mktSkeletonHtml above cover the two full-page ones. */
function sklStatusHtml() {
  return '<div class="skl skl-status" aria-hidden="true"></div>';
}
function sklLinesHtml(n) {
  var p = '<div class="skl-wrap" aria-hidden="true">';
  for (var i = 0; i < (n || 3); i++) p += '<div class="skl skl-newsline"></div><div class="skl skl-newssub"></div>';
  return p + '</div>';
}
function sklChartHtml() {
  return '<div class="skl-wrap" aria-hidden="true"><div class="skl skl-chart"></div></div>';
}
function sklScanRowsHtml() {
  return '<div class="skl-wrap" aria-hidden="true"><div class="skl skl-scanrow"></div><div class="skl skl-scanrow"></div><div class="skl skl-scanrow"></div></div>';
}
function sklSwotHtml() {
  return '<div class="skl-swotwrap" aria-hidden="true"><div class="skl skl-swotbox"></div><div class="skl skl-swotbox"></div><div class="skl skl-swotbox"></div><div class="skl skl-swotbox"></div></div>';
}
function sklHoldersHtml() {
  var p = '<div class="skl-wrap" aria-hidden="true">';
  for (var i = 0; i < 5; i++) p += '<div class="skl skl-holdrow"></div>';
  return p + '</div>';
}

/* Labor-illusion pass (2026-11-29, Justin's direction from the
 * Harvard labor-illusion breakdown): where a wait has real stages,
 * show the work -- named steps in plain words, ticked off in order
 * as each stage actually finishes -- instead of a mute skeleton.
 * The steps are driven by the real source promises in fetchStock;
 * a step never ticks before its work settles (the display only
 * buffers ticks into reading order). Where the wait is a single
 * server-side job (a written summary being generated), a work note
 * names the job in plain words rather than faking a sequence. */
var SC_STEP_DEFS = [
  { id: 'price', label: 'Getting the latest price', short: 'Price' },
  { id: 'forecasts', label: 'Reading analyst forecasts', short: 'Forecasts' },
  { id: 'financials', label: 'Checking the financials', short: 'Financials' },
  { id: 'business', label: 'Looking into the business and its rivals', short: 'The business' },
  { id: 'scoring', label: 'Scoring value and safety', short: 'Scoring' }
];
var scSteps = null;
function scStepsStart(T) { scSteps = { T: T, settled: {} }; }
function scStepsReset() { if (scSteps) { scSteps.settled = {}; paintScSteps(); } }
function scStepsEnd() { scSteps = null; }
function scStepDone(id) { if (!scSteps || scSteps.settled[id]) return; scSteps.settled[id] = true; paintScSteps(); }
function scStepStates() {
  var out = [], seenActive = false;
  for (var i = 0; i < SC_STEP_DEFS.length; i++) {
    var done = true;
    for (var j = 0; j <= i; j++) { if (!scSteps.settled[SC_STEP_DEFS[j].id]) { done = false; break; } }
    var active = !done && !seenActive;
    if (active) seenActive = true;
    out.push({ id: SC_STEP_DEFS[i].id, label: SC_STEP_DEFS[i].label, short: SC_STEP_DEFS[i].short, done: done, active: active });
  }
  return out;
}
var WS_CHECK_SVG = '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2 6.4 4.7 9 10 3.2" fill="none" stroke="#141414" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function scStepsPanelHtml() {
  if (!scSteps) return '';
  var rows = scStepStates().map(function (st) {
    return '<div class="ws-step' + (st.done ? ' done' : st.active ? ' active' : '') + '">' +
      '<span class="ws-ic">' + (st.done ? WS_CHECK_SVG : '') + '</span>' +
      '<span class="ws-lb">' + st.label + '</span></div>';
  }).join('');
  return '<div class="ws-panel" data-ws-host="panel"><div class="ws-title">Checking ' + esc(scSteps.T) + '</div>' + rows + '</div>';
}
function scStepsBannerHtml() {
  if (!scSteps) return '';
  return scStepStates().map(function (st) {
    return '<span class="ws-b' + (st.done ? ' done' : st.active ? ' active' : '') + '">' + (st.done ? '✓ ' : '') + st.short + '</span>';
  }).join('<span class="ws-sep"> · </span>');
}
function paintScSteps() {
  if (!scSteps) return;
  var panels = document.querySelectorAll('[data-ws-host="panel"]');
  for (var i = 0; i < panels.length; i++) panels[i].outerHTML = scStepsPanelHtml();
  var banners = document.querySelectorAll('[data-ws-host="banner"]');
  for (var j = 0; j < banners.length; j++) banners[j].innerHTML = scStepsBannerHtml();
}
function workNoteHtml(title, sub) {
  return '<div class="ws-note"><span class="ws-pulse"></span><div><div class="ws-note-t">' + title + '</div>' +
    (sub ? '<div class="ws-note-s">' + sub + '</div>' : '') + '</div></div>';
}

async function runSearch(ticker, fresh) {
  var rawQ = String(ticker || '').trim();
  if (!rawQ) return;
  var stEl = $('score-status');
  if (stEl) { stEl.className = 'status'; stEl.innerHTML = sklStatusHtml(); }
  var T = await resolveTickerInput(rawQ);
  if (T === null) {
    if (stEl) { stEl.className = 'status err'; stEl.textContent = noMatchMsg(rawQ); }
    shakeEl($('search-input'));
    return;
  }
  if (!T) return;
  if (T !== rawQ.toUpperCase()) { var siEl = $('search-input'); if (siEl) siEl.value = T; }
  scWin = null;
  scWinTicker = null;
  var status = $('score-status');
  status.className = 'status';
  status.innerHTML = sklStatusHtml();
  // Instant paint: if this ticker was looked up before, show the saved
  // data right away (even if stale) and refresh over the top — repeat
  // lookups feel instant instead of staring at a loading screen in a relay wave.
  var staleHit = lsGet(CACHE_KEY, {})[T];
  var showedStale = false;
  if (staleHit && staleHit.data) {
    staleHit.data.fromCache = true;
    try { renderScorecard(staleHit.data); showedStale = true; } catch (e) {}
    if (showedStale) {
      status.innerHTML = sklStatusHtml();
    }
  }
  /* Cold lookup (nothing saved to paint): a skeleton shaped like the
   * scorecard fills the space while the fast stage loads, instead of
   * a blank screen under a loader. The first real render — interim
   * or final — replaces it. */
  if (!showedStale) {
    try {
      var srEl = $('score-result');
      if (srEl) {
        scStepsStart(T);
        srEl.innerHTML = scStepsPanelHtml();
        var seEl = $('score-empty');
        if (seEl) seEl.style.display = 'none';
      }
    } catch (e) {}
  }
  // The free relays fail in waves (rate limits, brief outages). Rather
  // than erroring on the first bad wave, retry the whole lookup a few
  // times with pauses — most waves clear within a minute.
  for (var attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) scStepsReset();
    try {
      var d = await fetchStock(T, { fresh: !!fresh, onStep: function (id) { scStepDone(id); }, onStage: function (interim) {
        status.innerHTML = sklStatusHtml();
        renderScorecard(interim);
      } });
      status.textContent = '';
      renderScorecard(d);
      scStepsEnd();
      return;
    } catch (e) {
      if (attempt >= 3) {
        scStepsEnd();
        status.className = 'status err';
        /* If the skeleton is still up (nothing ever painted), put the
         * empty state back so the tab is not left showing ghosts. */
        if (!showedStale) {
          try {
            var srEl2 = $('score-result');
            if (srEl2 && srEl2.querySelector('.skl-wrap')) {
              srEl2.innerHTML = '';
              var seEl2 = $('score-empty');
              if (seEl2) seEl2.style.display = '';
            }
          } catch (e2) {}
        }
        status.textContent = showedStale
          ? 'Couldn\'t refresh ' + T + ' — the data routes are having a bad stretch. You\'re still seeing your last saved data above; try Refresh again in a minute.'
          : (navigator.onLine === false
            ? 'You\'re offline — a new stock needs a connection to load. Your saved lists and stocks still work.'
            : friendlyErr(e, 'Something went wrong fetching that ticker.') + ' (Tried 3 times — the data routes are having a bad stretch. Give it a minute and tap Research again.)');
        return;
      }
      status.innerHTML = sklStatusHtml();
      await new Promise(function (res) { setTimeout(res, attempt * 1500); });
    }
  }
}

/* ============================== compare ============================== */
async function runCompare() {
  var tickers = [$('cmp-1').value, $('cmp-2').value, $('cmp-3').value]
    .map(function (v) { return v.trim().toUpperCase(); }).filter(Boolean);
  var status = $('compare-status');
  if (tickers.length < 2) { status.className = 'status err'; status.textContent = 'Enter at least two tickers to compare.'; return; }
  status.className = 'status';
  status.innerHTML = sklLinesHtml(3);
  var results = [];
  for (var i = 0; i < tickers.length; i++) {
    try { results.push(await fetchStock(tickers[i])); }
    catch (e) { results.push({ ticker: tickers[i], error: e.message }); }
  }
  status.textContent = '';
  var ok = results.filter(function (r) { return !r.error; });
  if (!ok.length) { $('compare-result').innerHTML = '<div class="alert warn">None of those tickers loaded — the data routes may be busy. Try again in a moment.</div>'; return; }
  var rows = [
    { label: 'Price', get: function (d) { return d.price; }, fmt: function (v) { return fmtMoney(v); }, best: null },
    { label: 'Market cap', get: function (d) { return d.marketCap; }, fmt: fmtCap, best: 'max' },
    { label: 'Forward P/E ↓', get: function (d) { return d.forwardPE; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'P/E (trailing) ↓', get: function (d) { return d.pe; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'PEG ↓', get: function (d) { return d.peg; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'P/S ↓', get: function (d) { return d.ps; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'P/B ↓', get: function (d) { return d.pb; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'P/FCF ↓', get: function (d) { return d.pfcf; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'Below 52-wk high', get: function (d) { return d.pctBelowHigh; }, fmt: function (v) { return fmtNum(v, 1) + '%'; }, best: 'max' },
    { label: 'EPS growth next yr', get: function (d) { return d.epsGrowthNextY; }, fmt: function (v) { return fmtPct(v); }, best: 'max' },
    { label: 'EPS growth past yr', get: function (d) { return d.epsGrowthTTM; }, fmt: function (v) { return fmtPct(v); }, best: 'max' },
    { label: 'EPS growth 5-yr', get: function (d) { return d.epsGrowth5Y; }, fmt: function (v) { return fmtPct(v); }, best: 'max' },
    { label: 'Revenue growth (TTM)', get: function (d) { return d.salesGrowthTTM; }, fmt: function (v) { return fmtPct(v); }, best: 'max' },
    { label: 'Profit margin', get: function (d) { return d.profitMargin; }, fmt: function (v) { return fmtNum(v, 1) + '%'; }, best: 'max' },
    { label: 'Gross margin', get: function (d) { return d.grossMargin; }, fmt: function (v) { return isNum(v) ? fmtNum(v, 1) + '%' : '\u2014'; }, best: 'max' },
    { label: 'Operating margin', get: function (d) { return d.operMargin; }, fmt: function (v) { return isNum(v) ? fmtNum(v, 1) + '%' : '\u2014'; }, best: 'max' },
    { label: 'ROE', get: function (d) { return d.roe; }, fmt: function (v) { return isNum(v) ? fmtNum(v, 1) + '%' : '\u2014'; }, best: 'max' },
    { label: 'Debt / Equity ↓', get: function (d) { return d.debtEq; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'Current ratio', get: function (d) { return d.currentRatio; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'max' },
    { label: 'Beta ↓', get: function (d) { return d.beta; }, fmt: function (v) { return fmtNum(v, 2); }, best: 'min' },
    { label: 'Dividend yield', get: function (d) { return d.divYield; }, fmt: function (v) { return isNum(v) ? fmtNum(v, 2) + '%' : '\u2014'; }, best: 'max' },
    { label: 'Score', get: function (d) { return scoreStock(d).score; }, fmt: function (v) { return isNum(v) ? v + ' / 100' : '—'; }, best: 'max' },
    { label: 'Safety score \u2191', get: function (d) { var rk = riskScore(d); return rk && isNum(rk.score) ? 100 - rk.score : null; }, fmt: function (v) { return isNum(v) ? v + ' / 100' : '—'; }, best: 'max' },
  ];
  var html = '<div class="card"><table class="cmp"><tr><th></th>';
  ok.forEach(function (d) { html += '<th class="num"><span class="cmp-th">' + logoTile(d.ticker, 'sm') + esc(d.ticker) + '</span></th>'; });
  html += '</tr>';
  rows.forEach(function (row) {
    var vals = ok.map(row.get);
    var bestIdx = -1;
    if (row.best) {
      var bestVal = row.best === 'min' ? Infinity : -Infinity;
      vals.forEach(function (v, i2) {
        if (isNum(v) && (row.best === 'min' ? v < bestVal : v > bestVal)) { bestVal = v; bestIdx = i2; }
      });
    }
    html += '<tr><td class="rowh">' + esc(row.label) + '</td>';
    vals.forEach(function (v, i2) {
      var isBest = i2 === bestIdx;
      html += '<td class="num' + (isBest ? ' best' : '') + '">' + (isBest ? '<span class="star">' + ico(ICO_STAR, 'ico-fill ico-xs') + '</span> ' : '') + esc(row.fmt(v)) + '</td>';
    });
    html += '</tr>';
  });
  html += '</table><p class="fineprint">' + ico(ICO_STAR, 'ico-fill ico-xs') + ' = strongest value on that row. Lower is better where marked ↓. Same scoring rubric as the Scorecard tab.</p></div>';
  var failed = results.filter(function (r) { return r.error; }).map(function (r) { return r.ticker; });
  if (failed.length) html += '<div class="alert warn">Couldn\'t load ' + esc(failed.join(', ')) + ' — check the ticker, or try again in a moment.</div>';
  $('compare-result').innerHTML = html;
}

/* ============================== tools ============================== */
/* Populate the Projection Builder from a fetched stock record:
 * current price, current (TTM) EPS, and the analysts' year-by-year EPS
 * forecast path (up to 5 years). Every year renders an editable EPS box
 * and an editable growth-% box; the two stay in sync — edit an EPS and
 * its growth recomputes, edit a growth % and that year's EPS recomputes. */
var pjPath = [];            // [{label:'FY2026', eps:1.42, extrapolated:bool}]
var pjPathFromForecast = false;
var pjDivYield = null, pjDivYieldTicker = null; /* dividend yield (%) captured for the builder's ticker at load/restore */
var pjCurPe = null, pjCurPeTicker = null; /* current trailing P/E captured the same way, for the bear-case rule */
var PJ_KEY = 'sr_projections_v1';
function getProjections() { return lsGet(PJ_KEY, {}); }
function setProjections(p) { lsSet(PJ_KEY, p); }
/* The implied Base-case price of a saved projection, recomputed from its
 * stored EPS path (base case = the path as-is at the saved exit P/E). */
function pjSavedBase(T) {
  var s = getProjections()[T];
  if (!s || !isNum(s.baseEps) || !isNum(s.mult) || !Array.isArray(s.path)) return null;
  var off = (s.path.length && s.path[0].ttm) ? 1 : 0;
  var feps = pjCaseEps(s.baseEps, s.path.slice(0, (s.years || 3) + off), 1);
  return isNum(feps) ? Math.max(0, feps * s.mult) : null;
}
/* Base-case CAGR of a saved projection: implied end price vs the
 * CURRENT price when the caller has one (the end price itself --
 * final EPS x exit P/E -- never depended on the entry price), so
 * the return always reads from here, not from the day the
 * projection was saved. Without a current price it falls back to
 * the save-time price. (2026-11-26: FSLR saved at ~$205 kept
 * showing +12.3%/yr at $147.88 while the builder, recomputing
 * live, said +21.8% -- same projection, two answers.) */
function pjSavedCagr(T, curPrice) {
  var s = getProjections()[T];
  var fp = pjSavedBase(T);
  if (!s || !isNum(fp) || !isNum(s.years) || s.years < 1 || fp <= 0) return null;
  var px = (isNum(curPrice) && curPrice > 0) ? curPrice : (isNum(s.price) && s.price > 0 ? s.price : null);
  if (!isNum(px)) return null;
  var divF = isNum(s.divYield) && s.divYield > 0 ? Math.pow(1 + s.divYield / 100, s.years) : 1;
  return (Math.pow(fp / px * divF, 1 / s.years) - 1) * 100;
}
/* Headless base-case projection for the watchlist (Justin's ask,
 * 2026-11-10): the SAME math as the Projection Builder -- consensus
 * EPS path extended to 4 years at the trend growth rate, the auto
 * exit P/E (pjComputeExitPe), dividends reinvested at today's yield
 * -- but computed without touching the builder's UI state, so a
 * watchlist row can show the 4-year CAGR. Returns %/yr or null when
 * the stock has no analyst EPS path or no usable exit multiple. */
var WL_PROJ_YEARS = 4;
function wlProjectCagr(d) {
  if (pjModeFor(d) === 'rev') return wlProjectCagrRev(d);
  if (!d || !isNum(d.price) || d.price <= 0) return null;
  var base = isNum(d.epsTTM) ? d.epsTTM : (isNum(d.epsNextY) ? d.epsNextY :
    (d.epsForecasts && d.epsForecasts[0] ? d.epsForecasts[0].eps : null));
  if (!isNum(base)) return null;
  var years = WL_PROJ_YEARS;
  var rows = [];
  if (isNum(d.epsTTM)) rows.push({ label: 'TTM', eps: d.epsTTM, growth: isNum(d.epsGrowthTTM) ? d.epsGrowthTTM : null, ttm: true, extrapolated: false });
  var fc = (d.epsForecasts || []).filter(function (r) { return r && isNum(r.eps); }).slice(0, 5);
  if (!fc.length) return null;
  fc.forEach(function (r, i) {
    var ym = String(r.fiscalEnd || '').match(/(\d{4})/);
    rows.push({ label: ym ? 'FY' + ym[1] : 'Year ' + (i + 1), eps: r.eps, extrapolated: false });
  });
  // Extend to `years` forecast rows at the trend rate, exactly like
  // pjEnsureYears: fit on the real forecast growths only, clamp to
  // that window's range, floor at -99.
  var target = years + (rows[0].ttm ? 1 : 0);
  var gAll = pjGrowths(base, rows), series = [], prevEps = base;
  var maxE = Math.max.apply(null, [base].concat(rows.map(function (r) { return r.eps; })).filter(function (e) { return isNum(e) && e > 0; }).concat([0]));
  rows.forEach(function (r, i) {
    if (!r.ttm && !r.extrapolated && isNum(gAll[i]) && isNum(prevEps) && prevEps > 0 && prevEps >= maxE * 0.15 && isNum(r.eps) && r.eps > 0) series.push(gAll[i]);
    if (isNum(r.eps)) prevEps = r.eps;
  });
  var added = 0, guard = 0;
  while (rows.length < target && guard++ < 5) {
    var prev = rows.length ? rows[rows.length - 1].eps : base;
    var g = pjTrendGrowthAt(series, added);
    if (!isNum(g)) g = series.length ? series[series.length - 1] : (isNum(d.epsGrowthNextY) ? d.epsGrowthNextY : null);
    if (!isNum(g) || !isNum(prev)) return null;
    g = Math.max(g, -99);
    added++;
    rows.push({ label: 'Year ' + rows.length, eps: +(prev * (1 + g / 100)).toFixed(4), extrapolated: true });
  }
  var feps = pjCaseEps(base, rows.slice(0, target), 1);
  if (!isNum(feps)) return null;
  var res = pjComputeExitPe(d);
  var mult = res ? res.mult : (isNum(d.pe5yAvg) ? d.pe5yAvg : (isNum(d.pe) ? d.pe : null));
  if (!isNum(mult)) return null;
  var fp = feps * mult;
  if (fp < 0) fp = 0;
  var divF = isNum(d.divYield) && d.divYield > 0 ? Math.pow(1 + d.divYield / 100, years) : 1;
  var tot = fp > 0 ? (fp / d.price) * divF : fp / d.price;
  var cagr = fp > 0 ? (Math.pow(tot, 1 / years) - 1) * 100 : -100;
  return cagr < -100 ? -100 : cagr;
}

/* Headless revenue-model CAGR: the watchlist/portfolio twin of
 * the builder's revenue mode -- analyst revenue/share path
 * extended to 4 years at the faded trend, times the auto exit
 * P/S. Null when the revenue data can't carry it. */
function wlProjectCagrRev(d) {
  if (!d || !isNum(d.price) || d.price <= 0) return null;
  var rr = pjRevRows(d);
  if (!rr) return null;
  var base = rr.base, years = WL_PROJ_YEARS;
  var rows = [{ label: 'TTM', eps: base, growth: rr.ttmGrowth, ttm: true, extrapolated: false }].concat(rr.rows);
  var target = years + 1;
  var gAll = pjGrowths(base, rows), series = [], prevEps = base;
  rows.forEach(function (r, i) {
    if (!r.ttm && isNum(gAll[i]) && isNum(prevEps) && prevEps > 0 && isNum(r.eps) && r.eps > 0) series.push(gAll[i]);
    if (isNum(r.eps)) prevEps = r.eps;
  });
  var added = 0, guard = 0;
  while (rows.length < target && guard++ < 5) {
    var prev = rows[rows.length - 1].eps;
    var g = pjTrendGrowthAt(series, added);
    if (!isNum(g)) g = series.length ? series[series.length - 1] : null;
    if (!isNum(g) || !isNum(prev)) return null;
    g = Math.max(g, -99);
    added++;
    rows.push({ label: 'Year ' + rows.length, eps: +(prev * (1 + g / 100)).toFixed(4), extrapolated: true });
  }
  var feps = pjCaseEps(base, rows.slice(0, target), 1);
  if (!isNum(feps)) return null;
  var res = pjComputeExitPs(d);
  var mult = res ? res.mult : (isNum(d.ps) ? d.ps : null);
  if (!isNum(mult)) return null;
  var fp = feps * mult;
  if (fp < 0) fp = 0;
  var divF = isNum(d.divYield) && d.divYield > 0 ? Math.pow(1 + d.divYield / 100, years) : 1;
  var tot = fp > 0 ? (fp / d.price) * divF : fp / d.price;
  var cagr = fp > 0 ? (Math.pow(tot, 1 / years) - 1) * 100 : -100;
  return cagr < -100 ? -100 : cagr;
}

function pjSaveCurrent() {
  var T = ($('pj-ticker').value || '').trim().toUpperCase();
  if (!T) { window.alert('Load a stock first -- a saved projection needs a ticker.'); return; }
  if (!isNum(parseFloat($('pj-price').value)) || !isNum(pjBaseEps()) || !isNum(parseFloat($('pj-mult').value))) {
    window.alert('Fill in price, EPS base and exit P/E before saving.'); return;
  }
  var all = getProjections();
  all[T] = {
    savedAt: new Date().toISOString(),
    price: parseFloat($('pj-price').value), baseEps: pjBaseEps(),
    flatGrowth: pjFlatGrowth(), years: pjYearsWanted(),
    mult: parseFloat($('pj-mult').value), mode: pjMode,
    divYield: (T === pjDivYieldTicker && isNum(pjDivYield)) ? pjDivYield : null,
    curPe: (T === pjCurPeTicker && isNum(pjCurPe)) ? pjCurPe : null,
    path: JSON.parse(JSON.stringify(pjPath)), fromForecast: pjPathFromForecast
  };
  setProjections(all);
  renderPjSaved();
  runProjection();
}
/* A restored projection's stored P/E is as of its save date (or
 * missing entirely on saves from before the bear-P/E rule). Refresh
 * it in the background so the rule always runs on TODAY'S P/E;
 * re-runs the build only if the value actually changed. */
async function pjRefreshCurPe(T) {
  try {
    var html = await relayFetch('https://finviz.com/stock?t=' + encodeURIComponent(T));
    if (!html || html.indexOf('snapshot-td-label') === -1) return;
    var v = parseNum(parseFinviz(html)['P/E']);
    if (isNum(v) && v > 0 && pjCurPeTicker === T && pjCurPe !== v) { pjCurPe = v; runProjection(); }
  } catch (e) {}
}
function pjRestore(T) {
  var s = getProjections()[T];
  if (!s) return;
  pjLoaded = null;
  pjMultAuto = null;
  pjExitDetail = null;
  pjDivYieldTicker = T; pjDivYield = isNum(s.divYield) ? s.divYield : null;
  pjCurPeTicker = T; pjCurPe = (isNum(s.curPe) && s.curPe > 0) ? s.curPe : null;
  $('pj-ticker').value = T;
  pjMode = s.mode === 'rev' ? 'rev' : 'eps';
  pjSyncModeLabels();
  if (isNum(s.price)) $('pj-price').value = s.price;
  if (isNum(s.baseEps)) $('pj-eps').value = s.baseEps;
  if (isNum(s.flatGrowth)) $('pj-growth').value = s.flatGrowth;
  if (isNum(s.years)) $('pj-years').value = s.years;
  if (isNum(s.mult)) $('pj-mult').value = s.mult;
  pjPath = JSON.parse(JSON.stringify(s.path || []));
  pjPathFromForecast = !!s.fromForecast;
  renderPjPath();
  pjSyncGrowthField();
  runProjection();
  pjRefreshCurPe(T);
  var st = $('pj-status');
  pjStatusBits = null;
  st.className = 'status';
  st.textContent = 'Showing your saved projection for ' + T + '. Price and ' + (s.mode === 'rev' ? 'revenue/share' : 'EPS') + ' are as saved -- load the ticker again any time for live numbers.';
}
function renderPjSaved() {
  var box = $('pj-saved');
  if (!box) return;
  var all = getProjections();
  var ts = Object.keys(all).sort();
  if (!ts.length) { box.innerHTML = '<p class="fineprint">No saved projections yet — build one above and tap "Save projection" to keep it here.</p>'; return; }
  // Collapsible (Justin's call, 2026-10-25): the list only grows, and
  // restoring is occasional — collapsed by default, state remembered.
  var open = !!lsGet('sr_pjsaved_open', false);
  box.innerHTML = '<button type="button" class="pj-saved-head" id="pj-saved-toggle"><span>Saved projections \u00b7 ' + ts.length + '</span><span class="pj-saved-chev">' + (open ? '\u25b4' : '\u25be') + '</span></button>' +
    (open ? ts.map(function (T) {
      /* Ticker only (Justin's declutter, 2026-11-19): no saved
       * date, no base figure, no exposed delete -- deletion lives
       * in the builder's save row once the projection is loaded. */
      return '<div class="pf-buy-row"><button class="pf-buy-txt" data-pj-open="' + esc(T) + '"><span>' + esc(T) + '</span></button></div>';
    }).join('') : '');
  var tg = $('pj-saved-toggle');
  if (tg) tg.addEventListener('click', function () { lsSet('sr_pjsaved_open', !open); renderPjSaved(); });
  box.querySelectorAll('[data-pj-open]').forEach(function (b) {
    b.addEventListener('click', function () { pjRestore(b.getAttribute('data-pj-open')); });
  });
}

function pjBaseEps() { var v = parseFloat($('pj-eps').value); return isNum(v) ? v : null; }
function pjYearsWanted() {
  var y = parseInt($('pj-years').value, 10);
  return isNum(y) ? Math.max(1, Math.min(10, y)) : 4;
}
function pjFlatGrowth() {
  var g = parseFloat($('pj-growth').value);
  return isNum(g) ? g : 15;
}
/* Extrapolated years fade from the last known growth toward the long-run
 * rate (the flat-growth box), closing half the remaining gap per year --
 * so a one-year spike like +84.6% cools off instead of repeating forever. */
function pjTrendGrowthAt(series, stepsAhead) {
  if (!series || !series.length) return null;
  /* Extrapolated years start from the LAST real forecast year's
   * growth rate, then fade it by the same growth-slowing trim the
   * exit P/E uses (Justin's direction, 2026-11-15: match an
   * equation similar to the exit P/E equation). The trim reads the
   * analyst path's own deceleration -- peak pace vs final pace over
   * the positive-to-positive steps (the series is built that way).
   * When the final year still runs at half the peak pace or better,
   * the deep curve stays out of it -- but any end-of-path slowdown
   * still fades proportionally (Justin's rule, 2026-11-29: last
   * year slower than the year before -> the invented years keep
   * slowing at that same proportion), so the rate holds flat only
   * when the path ends steady. When the path decelerates hard, the fade slides
   * toward the same 0.50 floor at the same 1.25 slope as the exit
   * P/E's slowdown factor, and it compounds: each added year
   * multiplies the rate by the fade again, so a fading grower keeps
   * easing off instead of locking onto its last rate forever.
   * The jump fade below runs alongside it (the smaller of the two
   * wins): a path that ends ACCELERATING -- INTC's +146.6% after
   * +26.0% was the case Justin flagged, 2026-11-21 -- has no
   * deceleration to read, so the deceleration fade alone repeated
   * the final pace verbatim into every invented year. His rule
   * compares the last analyst pace to the year before it instead:
   * more than doubled -> the invented years halve it; 50-100%
   * more -> they cut it by a quarter. It compounds per added year
   * like the deceleration fade. */
  var gLast = series[series.length - 1];
  var fade = Math.min(pjExtrapFade(series), pjJumpFade(series));
  return gLast * Math.pow(fade, (stepsAhead || 0) + 1);
}
/* The exit P/E growth-slowing trim as a standalone factor:
 * trigger and curve identical to pjExitSlow inside pjComputeExitPe
 * (at least 2 steps, peak pace above 20%/yr, final pace under half
 * the peak, 0.50 floor, 1.25 slope). If the floor or slope ever
 * moves, move it in both places. The proportional-slowdown term
 * inside is extrapolation-only (2026-11-29) and has no pjExitSlow
 * twin. */
function pjExtrapFade(series) {
  if (!series || series.length < 2) return 1;
  var peak = Math.max.apply(null, series);
  var gLast = series[series.length - 1];
  var fade = 1;
  if (peak > 20 && gLast < peak / 2) {
    var ratio = Math.max(0, gLast / peak);
    fade = ratio <= 0.1 ? 0.5 : 0.5 + (ratio - 0.1) * 1.25;
  }
  fade = pjSlowConfirm(series, fade);
  /* Any end-of-path slowdown fades too (Justin's rule, 2026-11-29):
   * when the last analyst year grew slower than the year before it,
   * the invented years keep slowing at that same proportion
   * (gLast / gPrev) -- MRVL's 100% -> 85.5% was the case: the deep
   * curve above never fired, so 85.5% repeated verbatim into the
   * invented year. Needs both paces positive; from a zero or
   * negative base the proportion has no meaning. The smaller
   * factor wins, like the jump fade alongside it. */
  var gPrev = series[series.length - 2];
  if (isNum(gPrev) && isNum(gLast) && gPrev > 0 && gLast > 0 && gLast < gPrev) {
    fade = Math.min(fade, gLast / gPrev);
  }
  return fade;
}

/* Jump fade (Justin's rule, 2026-11-21, replacing the same-day
 * static 50% cap at his direction): when the analyst path's LAST
 * growth pace jumped hard against the year before it, an invented
 * year does not repeat that pace at face value -- more than
 * doubled (ratio > 2) -> halved (x0.50); 50-100% more (ratio
 * >= 1.5) -> cut by a quarter (x0.75); anything less -> no cut.
 * Needs a positive previous pace for the ratio: from a negative
 * or zero base "doubled" has no meaning, so the leap is judged
 * on its own size instead (amended 2026-12-03, Justin's call --
 * the HMY case below). Applies ONLY to extrapolated years (this function and
 * wlProjectCagr/scanProjectCagr through it) -- the exit P/E's own
 * slowdown trim is a separate, locked spec and does not use this. */
function pjJumpFade(series) {
  if (!series || series.length < 2) return 1;
  var gPrev = series[series.length - 2];
  var gLast = series[series.length - 1];
  if (!isNum(gPrev) || !isNum(gLast)) return 1;
  if (gPrev <= 0) {
    /* Dip-then-jump (Justin's call, 2026-12-03, the HMY case): the
     * path dipped, then leapt +75.2% in its last analyst year, and
     * every fade stood aside -- the deceleration fades need a
     * slowdown, and the ratio below needs a positive base. A leap
     * off a dip is still a leap: +50%/yr or more -> halved (x0.50);
     * +30 to +50 -> cut by a quarter (x0.75); under +30 is an
     * ordinary recovery bounce and passes at face value. */
    if (gLast >= 50) return 0.5;
    if (gLast >= 30) return 0.75;
    return 1;
  }
  var r = gLast / gPrev;
  if (r > 2) return 0.5;
  if (r >= 1.5) return 0.75;
  return 1;
}
/* Growth % of each path year vs the prior year's EPS (year 1 vs base). */
function pjGrowths(base, path) {
  var out = [], prev = base;
  for (var i = 0; i < path.length; i++) {
    if (path[i].ttm) {
      // The TTM row IS the current position: its growth is the actual
      // trailing-twelve-month growth, a reported figure, not a step.
      out.push(isNum(path[i].growth) ? path[i].growth : null);
      prev = path[i].eps;
      continue;
    }
    /* Growth % is always shown, measured against |prev| so the sign
     * tells the truth even when EPS is negative (Justin's call,
     * 2026-11-01): the change divided by the SIZE of last year's EPS.
     * A shrinking loss (-4.97 -> -3.38) is +32%, a deepening one
     * (-3.66 -> -4.97) is -35.8%, turning profitable (-1.48 -> +5.20)
     * is +451%. For positive pairs this is the ordinary formula.
     * pjCaseEps and the growth edit box use the matching construction
     * (prev + |prev| x g), so displayed values chain back exactly. */
    out.push(isNum(prev) && prev !== 0 && isNum(path[i].eps) ? ((path[i].eps - prev) / Math.abs(prev)) * 100 : null);
    prev = path[i].eps;
  }
  return out;
}
function pjTtmOffset() { return (pjPath.length && pjPath[0].ttm) ? 1 : 0; }
/* Pure case math: chain the EPS path with every year's growth scaled by
 * factor (1 = Base, 0.8 = Bear, 1.2 = Bull) and return the exit-year EPS.
 * Exported for testing. */
function pjCaseEps(base, path, factor) {
  var growths = pjGrowths(base, path);
  var eps = base, pPrev = base;
  for (var i = 0; i < path.length; i++) {
    if (path[i].ttm) { if (isNum(path[i].eps)) { eps = path[i].eps; pPrev = path[i].eps; } continue; }
    var g = growths[i];
    if (!isNum(g) || !isNum(eps) || !isNum(path[i].eps)) { eps = path[i].eps; }
    else if (pPrev <= 0 || eps <= 0 || Math.abs(g) > 200) {
      /* While EPS is at or below zero a % cannot compound (and scaling
       * a negative growth rate inverts Bear/Bull -- Bull came out below
       * Base on CoreWeave). Scale the year's DOLLAR step instead: the
       * recovery (or slide) shrinks in Bear, stretches in Bull, and the
       * cases stay ordered. Once EPS is positive, growth scaling (the
       * documented rule) takes over. A DOWNWARD step flips the factor
       * (2 - factor): shrinking a slide would make Bear the optimistic
       * case, the same inversion in the other branch. Amended
       * 2026-12-05 (Justin's call, the ANT case): this branch also
       * takes over when the CASE's own EPS has crossed zero -- the
       * % branch keys its condition off the path's pPrev but
       * multiplies the case's eps, so once their signs diverge the
       * % invents money -- and when the year's growth % is a
       * tiny-base artifact (|g| > 200: ANT's $0.11 -> $1.00 read as
       * +809%, and Bear compounded it off a negative base to a
       * $21.35 EPS against a $2.72 Base). At factor 1 both branches
       * reproduce the path exactly, so base-case CAGRs never move. */
      var step = path[i].eps - pPrev;
      eps = eps + step * (step < 0 ? (2 - factor) : factor);
    } else {
      /* A negative growth rate flips the factor the same way
       * (Justin's HNST screenshot, 2026-11-15): the base path fell
       * -91% in year one, so Bear's x0.8 softened the drop (Bear EPS
       * $0.52) and Bull's x1.2 deepened it (Bull $0.02) -- the cases
       * came out backwards. Down years: Bear deepens the fall
       * (x1.2), Bull softens it (x0.8). Up years are untouched. */
      eps = eps + Math.abs(eps) * ((g * (g < 0 ? (2 - factor) : factor)) / 100);
    }
    if (isNum(path[i].eps)) pPrev = path[i].eps;
  }
  return eps;
}
/* Grow the path to at least n years, extrapolating past the last known
 * year at that year's growth (or the flat fallback rate). */
/* The growth series the trend extrapolation fits: real forecast
 * years only -- extrapolated rows never feed the fit. */
function pjTrendSeries() {
  var base = pjBaseEps(), gAll = pjGrowths(base, pjPath), series = [], prevEps = base;
  var maxE = Math.max.apply(null, [base].concat(pjPath.map(function (r) { return r.eps; })).filter(function (e) { return isNum(e) && e > 0; }).concat([0]));
  pjPath.forEach(function (r, i) {
    if (!r.ttm && !r.extrapolated && isNum(gAll[i]) && isNum(prevEps) && prevEps > 0 && prevEps >= maxE * 0.15 && isNum(r.eps) && r.eps > 0) series.push(gAll[i]);
    if (isNum(r.eps)) prevEps = r.eps;
  });
  return series;
}
/* Flat growth only drives the path when there is no analyst
 * forecast to run on (pjSynthPath), or when the forecast path has
 * no usable trend step for the extension years (pjEnsureYears
 * falls back to it). With a real forecast path and a usable trend
 * loaded, the box cannot change any number -- hide it outright
 * (Justin's call, 2026-11-24: gone, not greyed). */
function pjSyncGrowthField() {
  var inp = $('pj-growth');
  if (!inp) return;
  var inert = !!pjPathFromForecast && pjTrendSeries().length > 0;
  inp.disabled = inert;
  var lab = inp.closest ? inp.closest('label') : null;
  if (lab) lab.classList.toggle('pj-gone', inert);
}
function pjEnsureYears(n) {
  var base = pjBaseEps(), guard = 0;
  var series = pjTrendSeries();
  var added = 0;
  while (pjPath.length < n && guard++ < 5) {
    var prevEps = pjPath.length ? pjPath[pjPath.length - 1].eps : base;
    var g = pjTrendGrowthAt(series, added);
    if (!isNum(g)) g = pjFlatGrowth();
    g = Math.max(g, -99);
    added++;
    var yr = null;
    if (pjPath.length) {
      var m = String(pjPath[pjPath.length - 1].label).match(/(\d{4})/);
      if (m) yr = parseInt(m[1], 10) + 1;
    }
    pjPath.push({
      label: yr ? 'FY' + yr : 'Year ' + (pjPath.length + 1),
      eps: isNum(prevEps) ? +(prevEps * (1 + g / 100)).toFixed(4) : null,
      extrapolated: true
    });
  }
}
/* No analyst path available: synthesize the rows from the flat rate. */
function pjSynthPath(ttmRow) {
  pjPath = ttmRow ? [ttmRow] : [];
  pjPathFromForecast = false;
  var base = pjBaseEps(), g = pjFlatGrowth(), n = pjYearsWanted();
  var eps = base;
  for (var i = 0; i < n; i++) {
    eps = isNum(eps) ? eps * (1 + g / 100) : null;
    pjPath.push({ label: 'Year ' + (i + 1), eps: isNum(eps) ? +eps.toFixed(4) : null, extrapolated: false });
  }
}
function renderPjPath() {
  var box = $('pj-path');
  if (!box) return;
  var base = pjBaseEps();
  var n = pjYearsWanted() + pjTtmOffset();
  pjEnsureYears(n);
  var growths = pjGrowths(base, pjPath);
  var html = '';
  for (var i = 0; i < n; i++) {
    var row = pjPath[i];
    html += '<div class="pj-yrow"><div class="pj-ylab">' + esc(row.label) + (row.extrapolated && isNum(row.eps) ? ' *' : '') + '</div>' +
      '<label>' + (pjMode === 'rev' ? 'Rev/sh $' : 'EPS $') + '<input data-pjeps="' + i + '" type="number" step="any" value="' + (isNum(row.eps) ? fmtNum(row.eps, 2) : '') + '"></label>' +
      '<label>Growth %<input data-pjg="' + i + '" type="number" step="any" value="' + (isNum(growths[i]) ? fmtNum(growths[i], 1) : '') + '"></label></div>';
  }
  box.innerHTML = html;
}
function onPjPathEdit(e) {
  var t = e.target;
  if (!t || !t.hasAttribute) return;
  var base = pjBaseEps();
  if (t.hasAttribute('data-pjeps')) {
    var i = parseInt(t.getAttribute('data-pjeps'), 10);
    var v = parseFloat(t.value);
    if (isNum(v) && pjPath[i]) {
      pjPath[i].eps = v; pjPath[i].extrapolated = false;
      if (pjPath[i].ttm) $('pj-eps').value = v;
      renderPjPath();
    }
  } else if (t.hasAttribute('data-pjg')) {
    var j = parseInt(t.getAttribute('data-pjg'), 10);
    var gv = parseFloat(t.value);
    if (pjPath[j] && pjPath[j].ttm) {
      if (isNum(gv)) { pjPath[j].growth = gv; renderPjPath(); }
      return;
    }
    var prev = j === 0 ? base : (pjPath[j - 1] ? pjPath[j - 1].eps : null);
    if (isNum(gv) && isNum(prev) && pjPath[j]) {
      pjPath[j].eps = +(prev + Math.abs(prev) * (gv / 100)).toFixed(4);
      pjPath[j].extrapolated = false;
      renderPjPath();
    }
  }
}
var pjPeNote = '', pjMultAuto = null;
function fillProjection(d) {
  pjLoaded = d;
  if (isNum(d.price)) $('pj-price').value = d.price;
  pjMode = pjModeFor(d);
  var rr = pjMode === 'rev' ? pjRevRows(d) : null;
  if (pjMode === 'rev' && !rr) pjMode = 'eps';
  pjSyncModeLabels();
  if (rr) {
    $('pj-eps').value = rr.base;
    if (isNum(rr.ttmGrowth)) $('pj-growth').value = Math.max(-20, Math.min(60, Math.round(rr.ttmGrowth)));
    pjPeNote = '';
    pjExitDetail = null;
    pjPathFromForecast = true;
    pjPath = [{ label: 'TTM', eps: rr.base, growth: rr.ttmGrowth, ttm: true, extrapolated: false }].concat(rr.rows);
  } else {
  var base = isNum(d.epsTTM) ? d.epsTTM : (isNum(d.epsNextY) ? d.epsNextY :
    (d.epsForecasts && d.epsForecasts[0] ? d.epsForecasts[0].eps : null));
  if (isNum(base)) $('pj-eps').value = base;
  if (isNum(d.epsGrowth5Y)) $('pj-growth').value = Math.max(-20, Math.min(60, Math.round(d.epsGrowth5Y)));
  else if (isNum(d.epsGrowthNextY)) $('pj-growth').value = Math.round(Math.max(-20, Math.min(60, d.epsGrowthNextY)));
  pjPeNote = '';
  pjExitDetail = null;
  // Year-by-year path: the first row is the current TTM position (EPS and
  // its actual TTM growth), then the analysts' forecast years, up to 5.
  var ttmRow = isNum(d.epsTTM) ? {
    label: 'TTM', eps: d.epsTTM,
    growth: isNum(d.epsGrowthTTM) ? d.epsGrowthTTM : null,
    ttm: true, extrapolated: false
  } : null;
  var fc = (d.epsForecasts || []).filter(function (r) { return r && isNum(r.eps); }).slice(0, 5);
  if (fc.length) {
    pjPathFromForecast = true;
    pjPath = (ttmRow ? [ttmRow] : []).concat(fc.map(function (r, i) {
      var ym = String(r.fiscalEnd || '').match(/(\d{4})/);
      return { label: ym ? 'FY' + ym[1] : 'Year ' + (i + 1), eps: r.eps, extrapolated: false };
    }));
  } else {
    pjSynthPath(ttmRow);
  }
  }
  renderPjPath();
  // Exit P/E (Justin's trend-and-factors rule, locked 2026-11-10):
  // recent-weighted average P/E x growth factor x margin factor --
  // see pjComputeExitPe. Fallbacks live in pjApplyAuto (plain 5-yr
  // average P/E, then today's P/E). Always editable.
  pjApplyAuto(d);
  renderPjPath();
  pjSyncGrowthField();
  pjSyncResearchRow();
}
/* Bottom-of-page link back to the stock's research (scorecard)
 * tab (Justin's ask, 2026-11-15). Label follows the ticker in the
 * box -- the same value Save uses -- falling back to the loaded
 * stock; hidden until there is a ticker to point at. */
function pjSyncResearchRow() {
  var wrap = $('pj-research-wrap'), lab = $('pj-research-label');
  if (!wrap || !lab) return;
  var typed = ($('pj-ticker').value || '').trim().toUpperCase();
  var T = /^[A-Z]{1,5}([\.\-][A-Z])?$/.test(typed) ? typed : (pjLoaded && pjLoaded.ticker) || '';
  wrap.hidden = !T;
  if (T) lab.textContent = 'Research ' + T;
}
/* The loaded blurb: one visible line, everything else (what was
 * loaded, where the exit P/E came from) behind a More info dropdown. */
function pjSetLoadedStatus(details) {
  var status = $('pj-status');
  status.className = 'status';
  status.innerHTML = 'Adjust the assumptions below, then build.' +
    '<br><button type="button" class="pj-math-toggle" data-pjmore aria-expanded="false">More info <span class="pj-math-chev">\u25be</span></button>' +
    '<div class="pj-math"><p>' + esc(details) + '</p></div>';
}
var pjStatusHead = '', pjStatusBits = null;
function pjRenderLoadedStatus() {
  pjSetLoadedStatus(pjStatusHead + (pjStatusBits && pjStatusBits.length ? ' \u2014 ' + pjStatusBits.join(' \u00b7 ') : '') + '.');
}
function pjSetLoadedStatusParts(head, bits) {
  pjStatusHead = head;
  pjStatusBits = bits && bits.length ? bits.slice() : null;
  pjRenderLoadedStatus();
}
async function loadProjectionTicker() {
  var rawQ = ($('pj-ticker').value || '').trim();
  var T = await resolveTickerInput(rawQ);
  if (T && T !== rawQ.toUpperCase()) $('pj-ticker').value = T;
  var status = $('pj-status');
  if (T === null) { status.className = 'status err'; status.textContent = noMatchMsg(rawQ); shakeEl($('pj-ticker')); return; }
  if (!T) { status.className = 'status err'; status.textContent = 'Type a ticker first.'; return; }
  status.className = 'status';
  status.innerHTML = sklStatusHtml();
  try {
    var peP = fetchPe5yAvg(T).catch(function () { return null; });
    var qmP = fetchQMetrics(T, 'y').catch(function () { return null; });
    var qmQP = fetchQMetrics(T, 'q').catch(function () { return null; });
    var d = await fetchStock(T);
    var pe5 = await peP;
    if (pe5) { d.pe5yAvg = pe5.avg; d.pe5yYears = pe5.years; d.peByYear = pe5.byYear; }
    var qm = await qmP;
    if (qm && qm.revenue) {
      var rmap = {};
      qm.periods.forEach(function (p, i) {
        var m = String(p).match(/(\d{4})/);
        if (m && isNum(qm.revenue[i])) rmap[parseInt(m[1], 10)] = qm.revenue[i];
      });
      if (Object.keys(rmap).length) d.revByYear = rmap;
      if (qm.eps) {
        var emap = {};
        qm.periods.forEach(function (p, i) {
          var m = String(p).match(/(\d{4})/);
          if (m && isNum(qm.eps[i])) emap[parseInt(m[1], 10)] = qm.eps[i];
        });
        if (Object.keys(emap).length) d.epsByYear = emap;
      }
    }
    if (qm && qm.est) {
      if (qm.est.grossMargin && qm.est.grossMargin.length) d.estGmExp = qm.est.grossMargin[0].value;
      if (qm.est.operMargin && qm.est.operMargin.length) d.estOmExp = qm.est.operMargin[0].value;
      if (qm.est.revFcst) d.revFcst = qm.est.revFcst;
    }
    if (qm && !d.yearly) buildYearly(d, qm);
    var qmQ = await qmQP;
    if (qmQ && qmQ.revenue) d.revQ = qmQ.revenue.slice();
    fillProjection(d);
    var bits = [];
    if (pjPeNote) bits.push(pjPeNote);
    if (isNum(d.price)) bits.push('price ' + fmtMoney(d.price));
    if (isNum(d.epsTTM)) bits.push('EPS (TTM) ' + fmtMoney(d.epsTTM));
    var fcBits = (d.epsForecasts || []).filter(function (r) { return r && isNum(r.eps); }).slice(0, 5);
    if (fcBits.length) bits.push('analyst EPS path ' + fcBits.map(function (r) { return fmtMoney(r.eps); }).join(' → '));
    if (isNum(d.epsGrowth5Y)) bits.push('analyst 5-yr EPS growth ' + fmtNum(d.epsGrowth5Y, 1) + '%/yr');
    else if (isNum(d.epsGrowthNextY)) bits.push('next-yr EPS growth ' + fmtNum(d.epsGrowthNextY, 1) + '%');
    pjDivYieldTicker = T; pjDivYield = isNum(d.divYield) ? d.divYield : null;
    pjCurPeTicker = T; pjCurPe = (isNum(d.pe) && d.pe > 0) ? d.pe : null;
    pjSetLoadedStatusParts('Loaded ' + T, bits);
    runProjection();
  } catch (e) {
    status.className = 'status err';
    status.textContent = friendlyErr(e, 'Could not load that ticker.');
  }
}
function pjScenClass(maxLen) {
  return 'factors scen' + (maxLen >= 11 ? ' micro' : maxLen >= 9 ? ' tight' : '');
}
function runProjection() {
  pjSyncGrowthField();
  var price = parseFloat($('pj-price').value);
  var base = pjBaseEps();
  var years = pjYearsWanted();
  var out = $('pj-result');
  if (!pjPath.length) pjSynthPath();
  pjEnsureYears(years + pjTtmOffset());
  pjRefreshAutoMult();
  var mult = parseFloat($('pj-mult').value);
  if (!isNum(price) || !isNum(base) || !isNum(mult)) {
    out.innerHTML = '<div class="alert warn">Fill in price, ' + (pjMode === 'rev' ? 'revenue/share base and exit P/S' : 'EPS base and exit P/E') + ' to build the projection.</div>'; return;
  }
  renderPjPath();
  var path = pjPath.slice(0, years + pjTtmOffset());
  var pjT = ($('pj-ticker').value || '').trim().toUpperCase();
  /* Bear exit P/E rule (Justin's call, 2026-11-03): if the stock's
   * CURRENT trailing P/E is lower than the calculated bear multiple
   * (base x 0.8), the bear case uses today's P/E instead -- the
   * market already prices the stock cheaper than the bear scenario
   * assumes. Only for the ticker whose P/E was captured at load. */
  var bearMult = mult * 0.8, bearPeUsed = false;
  if (pjMode === 'eps' && pjT && pjT === pjCurPeTicker && isNum(pjCurPe) && pjCurPe > 0 && pjCurPe < bearMult) { bearMult = pjCurPe; bearPeUsed = true; }
  var scen = [
    { name: 'Bear', f: 0.8, m: bearMult },
    { name: 'Base', f: 1, m: mult },
    { name: 'Bull', f: 1.2, m: mult * 1.2 }
  ];
  var divY = (pjT && pjT === pjDivYieldTicker && isNum(pjDivYield) && pjDivYield > 0) ? pjDivYield : 0;
  var divF = divY > 0 ? Math.pow(1 + divY / 100, years) : 1;
  var rows = '', maxLen = 0, baseFp = null;
  scen.forEach(function (s) {
    var feps = pjCaseEps(base, path, s.f);
    if (!isNum(feps)) {
      rows += '<tr><td><strong>' + s.name + '</strong></td><td>—</td><td>' + fmtNum(s.m, 1) + '×</td><td class="num">—</td><td class="num">—</td><td class="num">—</td></tr>';
      return;
    }
    var fp = feps * s.m;
    if (fp < 0) fp = 0; // a share price cannot be negative
    if (s.name === 'Base') baseFp = fp;
    var tot = fp > 0 ? (fp / price) * divF : fp / price;
    var ret = (tot - 1) * 100;
    if (ret < -100) ret = -100; // a return cannot be worse than -100%
    var cagr = fp > 0 ? (Math.pow(tot, 1 / years) - 1) * 100 : -100;
    var eTxt = fmtMoney(feps), pTxt = fmtMoney(fp), rTxt = fmtPct(ret), cTxt = fmtPct(cagr), mTxt = fmtNum(s.m, 1) + '×';
    [eTxt, pTxt, rTxt, cTxt, mTxt].forEach(function (t) { if (t.length > maxLen) maxLen = t.length; });
    rows += '<tr><td><strong>' + s.name + '</strong></td><td>' + eTxt + '</td><td>' + mTxt + '</td>' +
      '<td class="num"><strong>' + pTxt + '</strong></td><td class="num ' + (ret >= 0 ? 'up' : 'down') + '">' + rTxt + '</td><td class="num">' + cTxt + '</td></tr>';
  });
  var html = '<table class="' + pjScenClass(maxLen) + '"><tr><th>Case</th><th>' + (pjMode === 'rev' ? 'Rev/sh in ' : 'EPS in ') + years + 'y</th><th>Exit ' + (pjMode === 'rev' ? 'P/S' : 'P/E') + '</th><th class="num">Implied price</th><th class="num">Return</th><th class="num">CAGR</th></tr>' + rows;
  var curT = ($('pj-ticker').value || '').trim().toUpperCase();
  var savedPj = curT ? getProjections()[curT] : null;
  html += '</table>';
  /* Glanceable headline (Justin's ask, 2026-11-02): the base case in
   * one big line under the Bear/Base/Bull table — "NFLX \u2192 $222
   * by 2030" (arrow wording, Justin's pick 2026-11-02) — so the
   * expected outcome reads at a glance. Base implied
   * price matches the table ($222.66 there, cents dropped here);
   * the year is the path's final fiscal year. Only with a ticker
   * loaded and a real base price. */
  if (pjT && isNum(baseFp) && baseFp > 0) {
    var lastLbl = '';
    for (var li = path.length - 1; li >= 0; li--) { if (!path[li].ttm && path[li].label) { lastLbl = path[li].label; break; } }
    var ym = String(lastLbl).match(/(\d{4})/);
    var hpTxt = baseFp >= 1e12 ? fmtMoney(baseFp, 0) : (baseFp >= 10 ? '$' + Math.floor(baseFp).toLocaleString('en-US') : fmtMoney(baseFp));
    var hlTxt = pjT + ' \u2192 ' + hpTxt + (ym ? ' by ' + ym[1] : '');
    html += '<div class="pj-headline' + (hlTxt.length > 22 ? ' sm' : '') + '">' + esc(pjT) + ' \u2192 <span class="pj-hl-price">' + esc(hpTxt) + '</span>' + (ym ? ' by ' + ym[1] : '') + '</div>';
  }
  /* Disclaimer under the projected price (Justin's ask, 2026-11-28). */
  html += '<p class="fineprint">Not financial advice \u2014 the projected price is an estimate built from the assumptions above, not a prediction or a recommendation.</p>';
  var growths = pjGrowths(base, path), exLine = '', gPrev = base, hasNeg = isNum(base) && base <= 0;
  for (var gi = 0; gi < path.length; gi++) {
    if (isNum(path[gi].eps) && path[gi].eps <= 0 && !path[gi].ttm) hasNeg = true;
    if (!exLine && !path[gi].ttm && isNum(growths[gi]) && isNum(gPrev) && gPrev > 0) {
      exLine = ' ' + esc(path[gi].label || '') + ': ' + fmtNum(growths[gi], 1) + '% \u2192 Bear ' + fmtNum(growths[gi] * 0.8, 1) + '% \u00b7 Bull ' + fmtNum(growths[gi] * 1.2, 1) + '%.';
    }
    if (isNum(path[gi].eps)) gPrev = path[gi].eps;
  }
  if (hasNeg) exLine += ' Years at or below $0 EPS can\u2019t compound a %, so Bear/Bull scale those years\u2019 dollar step by the same \u00d7 0.8 / \u00d7 1.2.';
  html += '<div class="pj-math-wrap"><button type="button" class="pj-math-toggle" data-pjmath aria-expanded="false">Show math <span class="pj-math-chev">\u25be</span></button>' +
    '<div class="pj-math">' +
    '<p><strong>Growth:</strong> each year\u2019s growth is scaled \u2014 Bear \u00d7 0.8, Base as entered, Bull \u00d7 1.2.' + exLine + '</p>' +
    '<p><strong>Exit ' + (pjMode === 'rev' ? 'P/S' : 'P/E') + ':</strong> your ' + fmtNum(mult, 1) + '\u00d7, scaled \u2014 Bear ' + fmtNum(bearMult, 1) + '\u00d7' + (bearPeUsed ? ' (today\u2019s P/E \u2014 lower than the scaled ' + fmtNum(mult * 0.8, 1) + '\u00d7, so the bear case uses it)' : ' (\u00d7 0.8)') + ' \u00b7 Bull ' + fmtNum(mult * 1.2, 1) + '\u00d7 (\u00d7 1.2).</p>' +
    (pjExitDetail && String($('pj-mult').value) === String(pjMultAuto) ? (pjExitDetail.src === 'ps'
      ? '<p><strong>Where the auto exit P/S came from:</strong> current P/S ' + fmtNum(pjExitDetail.base, 1) + '\u00d7 \u00d7 growth factor ' + fmtNum(pjExitDetail.growth, 2) + ' \u00d7 operating-margin factor ' + fmtNum(pjExitDetail.margin, 2) + (pjExitDetail.exitSlow && pjExitDetail.exitSlow < 1 ? ' \u00d7 growth slowing ' + fmtNum(pjExitDetail.exitSlow, 2) : '') + ' = ' + fmtNum(pjExitDetail.mult, 1) + '\u00d7. The growth factor fades the multiple when forecast revenue growth is slowing; the margin factor rewards operating margins that are high or climbing toward positive.</p>'
      : '<p><strong>Where the auto exit P/E came from:</strong> recent-weighted average P/E ' + fmtNum(pjExitDetail.base, 1) + '\u00d7 \u00d7 growth factor ' + fmtNum(pjExitDetail.growth, 2) + ' \u00d7 margin factor ' + fmtNum(pjExitDetail.margin, 2) + (pjExitDetail.exitSlow && pjExitDetail.exitSlow < 1 ? ' \u00d7 growth slowing ' + fmtNum(pjExitDetail.exitSlow, 2) : '') + ' = ' + fmtNum(pjExitDetail.mult, 1) + '\u00d7. Recent years count most; a year whose earnings fell counts at the stock\u2019s healthy-years median P/E, not its spiked one. The growth factor fades the multiple when forecast revenue growth is slowing; the margin factor trims it when expected margins sit at their peak.</p>') : '') +
    '<p><strong>Implied price</strong> = final-year ' + (pjMode === 'rev' ? 'revenue/share \u00d7 that case\u2019s exit P/S' : 'EPS \u00d7 that case\u2019s exit P/E') + '.</p>' +
    '</div></div>';
  if (divY > 0) html += '<p class="fineprint">Return and CAGR include dividends at the current ' + fmtNum(divY, 2) + '% yield, reinvested.</p>';
  html += '<div class="pj-save-row"><button class="btn-gold" id="pj-save" type="button">' + (savedPj ? 'Update saved projection' : 'Save projection') + '</button>' +
    (savedPj
      ? '<span class="factor-note">Saved for ' + esc(curT) + '</span><button class="link-btn danger" id="pj-del" type="button">Delete saved</button>'
      : '') + '</div>';
  out.innerHTML = html;
  var svB = $('pj-save'); if (svB) svB.addEventListener('click', pjSaveCurrent);
  var mtB = out.querySelector('[data-pjmath]');
  if (mtB) mtB.addEventListener('click', function () { var b = mtB.nextElementSibling; if (!b) return; var open = b.classList.toggle('open'); mtB.setAttribute('aria-expanded', open ? 'true' : 'false'); });
  var dlB = $('pj-del'); if (dlB) dlB.addEventListener('click', function () { var all = getProjections(); delete all[curT]; setProjections(all); renderPjSaved(); runProjection(); });
  pjSyncResearchRow();
}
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
  if (cache[T] && cache[T].day === day && cache[T][freq] && 'shares' in cache[T][freq] && 'bsDebt' in cache[T][freq] && 'costRev' in cache[T][freq]) return cache[T][freq];
  var base = 'https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/';
  var suffix = yearly ? '' : '?p=quarterly';
  var needle = yearly ? 'Fiscal Year' : 'Fiscal Quarter';
  var ok = function (t) { return t.indexOf(needle) !== -1; };
  var fcUrl = 'https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/forecast/';
  var pages = await Promise.all([
    relayFetch(base + 'income-statement/' + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; }),
    relayFetch(base + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; }),
    relayFetch(base + 'cash-flow-statement/' + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; }),
    yearly ? relayFetch(fcUrl, { timeout: 25000, validate: function (t) { return t.indexOf('Period Ending') !== -1; } }).catch(function () { return null; }) : Promise.resolve(null),
    relayFetch(base + 'balance-sheet/' + suffix, { timeout: 25000, validate: ok }).catch(function () { return null; })
  ]);
  var data = parseSAQuarterly(pages[0] || pages[1], pages[2], yearly, pages[4]);
  /* The null check must come FIRST: when every page fails, data is
   * null and touching data.est threw the raw engine error Justin
   * screenshotted on 2026-11-15 instead of this plain message. */
  if (!data || !data.revenue) {
    /* StockAnalysis came back empty -- try the Alpha Vantage fallback
     * on the relay Worker before giving up (2026-11-22). */
    data = await fetchAvFallback(T, yearly);
    if (!data || !data.revenue) throw new Error('No data found');
  }
  data.est = yearly ? parseSAForecastMetrics(pages[3]) : null;
  data.estEps = [];
  try {
    var fc = await relayJSON('https://api.nasdaq.com/api/analyst/' + encodeURIComponent(T) + '/earnings-forecast?assetclass=stocks');
    var tbl = yearly ? (fc && fc.data && fc.data.yearlyForecast) : (fc && fc.data && fc.data.quarterlyForecast);
    var q = (tbl && tbl.rows) || [];
    data.estEps = q.map(function (r) {
      return { label: qmEstLabel(r.fiscalEnd), eps: typeof r.consensusEPSForecast === 'number' ? r.consensusEPSForecast : parseNum(r.consensusEPSForecast) };
    }).filter(function (r) { return isNum(r.eps); });
  } catch (e) {}
  data.ticker = T;
  if (!cache[T] || cache[T].day !== day) cache[T] = { day: day };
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
    if (p.axis) {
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
function parseSARatioByYear(html, label) {
  var out = [];
  if (!html) return out;
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Year' || out.length) return;
    var row = null;
    rows.forEach(function (r) { if (r[0] === label) row = r; });
    if (!row) return;
    for (var i = 1; i < rows[0].length; i++) {
      if (rows[0][i] === 'Current') continue;
      var ym = String(rows[0][i]).match(/(\d{4})/);
      var v = parseNum(row[i]);
      if (ym && isNum(v) && v > 0 && v < 1000) out.push({ fy: parseInt(ym[1], 10), v: v });
    }
  });
  out.sort(function (a, b) { return a.fy - b.fy; });
  return out;
}

async function fetchRatiosByYear(T) {
  var cache = lsGet('sr_ratios_v2', {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) {
    var cd = cache[T].data;
    if (cd && !cd.extended) {
      var exd = null;
      try { exd = await extendRatios(T, cd); } catch (e) {}
      if (exd) { cache[T].data = exd; lsSet('sr_ratios_v2', cache); }
    }
    return cache[T].data;
  }
  var data = null;
  try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/ratios/', {
      timeout: 25000, validate: function (t) { return t.indexOf('PE Ratio') !== -1; }
    });
    var pe = parseSARatioByYear(html, 'PE Ratio'), ps = parseSARatioByYear(html, 'PS Ratio');
    if (pe.length || ps.length) data = { pe: pe, ps: ps };
  } catch (e) {}
  if (data) {
    var ex2 = null;
    try { ex2 = await extendRatios(T, data); } catch (e) {}
    if (ex2) data = ex2;
  }
  cache[T] = { day: day, data: data };
  lsSet('sr_ratios_v2', cache);
  return data;
}

/* Quarterly P/E and P/S (Justin's ask, 2026-11-22: per quarter on
 * top of per year). Same StockAnalysis ratios table with
 * ?p=quarterly; its columns are fiscal quarters, newest first, and
 * the multiples are trailing-twelve-month based. Points run
 * oldest-first like every other Charts series. */
function parseSARatioByQuarter(html, label) {
  var out = [];
  if (!html) return out;
  saTables(html).forEach(function (rows) {
    if (!rows.length || rows[0][0] !== 'Fiscal Quarter' || out.length) return;
    var row = null;
    rows.forEach(function (r) { if (r[0] === label) row = r; });
    if (!row) return;
    for (var i = 1; i < rows[0].length; i++) {
      if (rows[0][i] === 'Current') continue;
      var v = parseNum(row[i]);
      if (isNum(v) && v > 0 && v < 1000) out.push({ q: rows[0][i], v: v });
    }
  });
  out.reverse();
  return out;
}

async function fetchRatiosByQuarter(T) {
  var cache = lsGet('sr_ratios_q_v1', {});
  var day = new Date().toDateString();
  if (cache[T] && cache[T].day === day) return cache[T].data;
  var data = null;
  try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/financials/ratios/?p=quarterly', {
      timeout: 25000, validate: function (t) { return t.indexOf('PE Ratio') !== -1; }
    });
    var pe = parseSARatioByQuarter(html, 'PE Ratio'), ps = parseSARatioByQuarter(html, 'PS Ratio');
    if (pe.length || ps.length) data = { pe: pe, ps: ps };
  } catch (e) {}
  cache[T] = { day: day, data: data };
  lsSet('sr_ratios_q_v1', cache);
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
  var pts = isQ
    ? qmTail(series.map(function (p) { return { label: p.q, value: p.v, kind: 'actual', axis: qmShortQ(p.q) }; }), qmWin * 4)
    : qmTail(series.map(function (p) { return { label: 'FY ' + p.fy, value: p.v, kind: 'actual', axis: String(p.fy) }; }), qmWin);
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
      valCards.push(qmCardHtml(cfg[0], cfg[2], QM_METRICS[cfg[0]].fmt(series[series.length - 1].v), qmMiniBarsSVG(qmTail(pts, qmWin)), false));
    });
  }
  var ratiosQ = qmEnsure('ratiosQ', fetchRatiosByQuarter);
  if (ratiosQ === 'loading') { valCards.push(qmLoadCardHtml('P/E by quarter')); }
  else if (ratiosQ) {
    [['peHistQ', 'pe', 'P/E by quarter'], ['psHistQ', 'ps', 'P/S by quarter']].forEach(function (cfg) {
      var series = ratiosQ[cfg[1]] || [];
      if (!series.length) return;
      var pts = series.map(function (p) { return { label: p.q, value: p.v }; });
      valCards.push(qmCardHtml(cfg[0], cfg[2], QM_METRICS[cfg[0]].fmt(series[series.length - 1].v), qmMiniBarsSVG(qmTail(pts, qmWin * 4)), false));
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

async function loadQm() {
  var rawQ = String(($('qm-ticker').value || '')).trim();
  if (!rawQ) return;
  var T = await resolveTickerInput(rawQ);
  if (T === null) { $('qm-status').innerHTML = '<span class="status err">' + esc(noMatchMsg(rawQ)) + '</span>'; shakeEl($('qm-ticker')); return; }
  if (!T) return;
  if (T !== rawQ.toUpperCase()) $('qm-ticker').value = T;
  if (qmStore.ticker !== T) { qmStore = { ticker: T, q: null, y: null }; qmMode = 'grid'; }
  var st = $('qm-status');
  var yearly = qmFreq === 'y';
  try {
    if (!qmStore[qmFreq]) {
      st.innerHTML = sklStatusHtml();
      qmStore[qmFreq] = await withTimeout(fetchQMetrics(T, qmFreq), 45000,
        'Loading timed out for ' + T + ' — check the name or ticker and try again.');
    }
    var d = qmData();
    st.textContent = d.ticker + ' \u00b7 last ' + d.periods.length + ' reported ' + (yearly ? 'years' : 'quarters');
    $('qm-body').hidden = false;
    renderQm();
  } catch (e) {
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

/* ============================== watchlist ============================== */
var WL_KEY = 'sr_watchlist_v1';
function getWatchlist() { return lsGet(WL_KEY, []); }
function setWatchlist(w) { lsSet(WL_KEY, w); if (window.srAlerts) window.srAlerts.syncRules(); }
function addToWatchlist(ticker, target) {
  var T = String(ticker || '').trim().toUpperCase();
  if (!T) return;
  var wl = getWatchlist();
  var existing = wl.filter(function (x) { return x.ticker === T; })[0];
  if (existing) { if (isNum(target)) existing.target = target; }
  else wl.push({ ticker: T, target: isNum(target) ? target : null, addedAt: Date.now() });
  setWatchlist(wl);
  renderWatchlist(true);
}
async function fetchLightPrice(T) {
  var cache = lsGet(CACHE_KEY, {});
  var hit = cache[T];
  if (hit && hit.data && isNum(hit.data.price) && (Date.now() - hit.ts) < CACHE_TTL) return hit.data.price;
  try {
    var info = await relayJSON('https://api.nasdaq.com/api/quote/' + encodeURIComponent(T) + '/info?assetclass=stocks');
    var p = parseNum(info && info.data && info.data.primaryData && info.data.primaryData.lastSalePrice);
    if (isNum(p)) return p;
  } catch (e) {}
  var d = await fetchStock(T);
  return d.price;
}

/* ---- watchlist valuation scores + sorting ---- */
var WLVAL_KEY = 'sr_wlval_v2';
var WLSORT_KEY = 'sr_wlsort_v1';
function getWlSort() {
  try { return localStorage.getItem(WLSORT_KEY) || 'added'; } catch (e) { return 'added'; }
}
/* Best available valuation for a watchlist row, synchronously: a recent
 * full scorecard fetch wins; otherwise the saved Finviz-only score. */
function wlValuationDisplay(T) {
  var cache = lsGet(CACHE_KEY, {});
  var hit = cache[T];
  if (hit && hit.data) {
    // Any cached scorecard record beats a blank line: show its score even
    // when stale (fresh=false still triggers the background refetch).
    var sc = scoreStock(hit.data);
    if (sc.score != null) {
      var rk = riskScore(hit.data);
      return { score: sc.score, verdict: sc.verdict, risk: rk.score, riskOverlay: !!hit.data.yearly, fresh: (Date.now() - hit.ts) < CACHE_TTL };
    }
  }
  var map = lsGet(WLVAL_KEY, {});
  var e = map[T];
  if (e && isNum(e.score)) return { score: e.score, verdict: e.verdict, risk: isNum(e.risk) ? e.risk : null, riskOverlay: e.riskOverlay === true, fresh: (Date.now() - (e.at || 0)) < 24 * 3600 * 1000 };
  return null;
}
/* Watchlist valuation pass. Finviz covers most fields, but two risk
 * factors need data Finviz alone can't supply: the EPS path (Nasdaq
 * yearly consensus -> EPS-trend factor + cliff tests) and the revenue
 * path (StockAnalysis -> boom-bust factor). Without them riskScore
 * normalizes over a smaller factor pool and inflates the number --
 * RH read Risk 80 here vs 52 on the scorecard (2026-10-29) because
 * its 60 raw risk points were divided by a 75-pt pool instead of
 * the full 100. Fetch both so the watchlist and the scorecard
 * compute risk over the same factors. */
var WLAUX_KEY = 'sr_wlaux_v1';
async function fetchWlValuation(T) {
  var d = { ticker: T, sources: [], errors: [] };
  // The EPS path and revenue path move at most daily, so they are
  // day-cached per ticker; a same-day refresh then only re-fetches
  // the Finviz quote. All three fetches fire in parallel -- run
  // sequentially they tripled each row's wait (2026-10-29).
  var auxCache = lsGet(WLAUX_KEY, {});
  var day = new Date().toDateString();
  var aux = (auxCache[T] && auxCache[T].day === day) ? auxCache[T] : null;
  var cycHit = cycCachePeek(T);
  var parts = await Promise.all([
    relayFetch('https://finviz.com/stock?t=' + encodeURIComponent(T), {
      validate: function (t) { return t.indexOf('snapshot-td-label') !== -1; }
    }).catch(function () { return null; }),
    aux ? Promise.resolve(null) : relayJSON('https://api.nasdaq.com/api/analyst/' + encodeURIComponent(T) + '/earnings-forecast?assetclass=stocks').catch(function () { return null; }),
    aux ? Promise.resolve(null) : relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/forecast/', {
      timeout: 20000,
      validate: function (t) { return t.indexOf('Fiscal Year') !== -1 && t.indexOf('Revenue') !== -1; }
    }).catch(function () { return null; }),
    // Yearly statements for the cyclical overlay, loaded whenever
    // they are not already day-cached (see the overlay block below).
    cycHit ? Promise.resolve(null) : cycLoadYearly(T).catch(function () { return null; })
  ]);
  if (parts[0]) fillFromFinviz(d, parts[0]);
  if (aux) {
    d.epsForecasts = aux.epsForecasts || [];
    if (aux.revPath) d.revPath = aux.revPath;
  } else {
    var rows = (parts[1] && parts[1].data && parts[1].data.yearlyForecast && parts[1].data.yearlyForecast.rows) || [];
    d.epsForecasts = rows.map(function (r) {
      return {
        fiscalEnd: r.fiscalEnd,
        eps: typeof r.consensusEPSForecast === 'number' ? r.consensusEPSForecast : parseNum(r.consensusEPSForecast),
        high: parseNum(r.highEPSForecast),
        low: parseNum(r.lowEPSForecast),
        n: parseNum(r.noOfEstimates)
      };
    }).filter(function (r) { return isNum(r.eps); });
    if (parts[2]) {
      var rp = parseSAForecast(parts[2]);
      if (rp.length >= 3) d.revPath = rp;
    }
    auxCache[T] = { day: day, epsForecasts: d.epsForecasts || [], revPath: d.revPath || null };
    lsSet(WLAUX_KEY, auxCache);
  }
  // Cyclical overlay (Justin's rule, 2026-11-07): the watchlist risk
  // is ALWAYS the final score, never the base alone -- he asked what
  // the "base" label meant and then ruled it out. Today's yearly
  // statements usually sit in the cyclical cache already (a scorecard
  // visit or the scan enrichment); on a miss they were loaded in
  // parallel above and day-cached for every other surface. Only a
  // failed load leaves the risk at its base value for this pass.
  var cycData = cycHit || parts[3];
  if (cycData && cycData.yearly) {
    d.yearly = cycData.yearly;
    if (!d.revPath && cycData.revPath) d.revPath = cycData.revPath;
  }
  // EPS growth next yr: fiscal-year over fiscal-year, the scorecard's
  // rule -- Nasdaq FY pair first, Finviz pair as fallback.
  var nextFY = (d.epsForecasts && d.epsForecasts[0]) || null;
  var f1 = (d.epsForecasts && d.epsForecasts[1]) || null;
  if (nextFY && f1 && isNum(nextFY.eps) && isNum(f1.eps) && nextFY.eps > 0) {
    d.epsGrowthNextY = (f1.eps / nextFY.eps - 1) * 100;
  } else if (isNum(d.epsNextY) && isNum(d.epsThisY) && d.epsThisY > 0) {
    d.epsGrowthNextY = (d.epsNextY / d.epsThisY - 1) * 100;
  }
  var sc = scoreStock(d);
  if (sc.score == null) return null;
  var rk = riskScore(d);
  return { score: sc.score, verdict: sc.verdict, risk: rk.score, riskOverlay: !!d.yearly };
}

/* ============================== daily index scan ==============================
 * Once a day the app scans the whole S&P 500 and Russell 2000 for the
 * five best combined scores, using the same scoreStock() and
 * riskScore() as the scorecard: combined = 60% valuation + 40% safety
 * (100 - risk). His Cloudflare relay does the heavy lifting: its
 * /screen route extracts just the needed rows from Finviz's screener
 * pages (~2-4 KB per page instead of ~400 KB of HTML).
 *
 * PACING IS DELIBERATE (v2): Finviz rate-limits by IP — the relay's
 * egress included — and a 375-page burst earned 403s, which the first
 * version mistook for "page failed, drop it" and finalized a partial
 * scan as if it were complete. Now: 2 pages at a time with gaps,
 * a 25-second cool-down whenever the relay reports a Finviz block,
 * up to 5 tries per page, dropped pages remembered for Resume, and a
 * scan only counts as DONE when every page landed. Partial results
 * are labelled partial, with the true scored count. */
function wlValInner(v) {
  return 'Value <b style="color:hsl(' + Math.round(v.score * 1.2) + ', 78%, var(--val-l))">' + v.score + '</b>' +
    (isNum(v.risk) ? ' \u00b7 Safety <b style="color:hsl(' + Math.round((100 - v.risk) * 1.2) + ', 78%, var(--val-l))">' + (100 - v.risk) + '</b>' : '');
}

/* Second watchlist line (2026-11-10): the projected 4-year CAGR and
 * the risk/reward score Justin defined -- CAGR divided by the risk
 * score, so it reads as growth earned per point of risk. A saved
 * projection's CAGR (the user's own assumptions) wins over the
 * auto-computed one when both exist. */
function wlDispCagr(r) {
  if (r && isNum(r.projCagr)) return r.projCagr;
  if (r && isNum(r.autoCagr)) return r.autoCagr;
  return null;
}
function wlProjInner(cagr, val) {
  if (!isNum(cagr)) return '';
  var s = '4-yr CAGR <b>' + (cagr >= 0 ? '+' : '') + fmtNum(cagr, 1) + '%/yr</b>';
  if (val && isNum(val.risk) && val.risk > 0) {
    s += ' \u00b7 R/R <b>' + fmtNum(cagr / val.risk, 2) + '</b>';
  }
  return s;
}

/* Background fill for stale watchlist scores. The old version fired
 * every stale ticker at once and blocked the first paint until the
 * slowest finished: a burst through one relay IP earns Finviz 403s,
 * so the refresh crawled (Justin's "still throttling", 2026-10-29).
 * Now: rows paint immediately with whatever is cached, then a pool
 * of 2 workers with a short gap walks the stale list, updating each
 * row in place as its score lands. */
/* fetchWlValuation only RETURNS a score -- whoever asked for it
 * owns saving it (the watchlist pass does; the portfolio passes
 * below must too, or the score evaporates). */
function wlStoreValuation(T, v) {
  if (!v) return;
  var vmap = lsGet(WLVAL_KEY, {});
  vmap[T] = { score: v.score, verdict: v.verdict, risk: v.risk, riskOverlay: v.riskOverlay, at: Date.now() };
  lsSet(WLVAL_KEY, vmap);
}
var wlFillRunning = false;
async function wlFillPass(tickers) {
  if (wlFillRunning || !tickers.length) return;
  wlFillRunning = true;
  var queue = tickers.slice();
  var vmap = lsGet(WLVAL_KEY, {});
  async function worker() {
    while (queue.length) {
      var T = queue.shift();
      try {
        var v = await fetchWlValuation(T);
        if (v) {
          vmap[T] = { score: v.score, verdict: v.verdict, risk: v.risk, riskOverlay: v.riskOverlay, at: Date.now() };
          lsSet(WLVAL_KEY, vmap);
          var rowEls = document.querySelectorAll('#wl-list .wl-row');
          for (var i = 0; i < rowEls.length; i++) {
            if (rowEls[i].getAttribute('data-ticker') === T) {
              var valEl = rowEls[i].querySelector('.wl-val');
              if (valEl) valEl.innerHTML = wlValInner(v);
              break;
            }
          }
        }
      } catch (e) {}
      if (queue.length) await new Promise(function (res) { setTimeout(res, 250); });
    }
  }
  await Promise.all([worker(), worker()]);
  wlFillRunning = false;
}

/* Projected-CAGR cache: one full projection load per watchlist
 * ticker per day (the sub-loads are day-cached at their own layers,
 * so this is mostly assembly after the first run). A stored null
 * means "no analyst path today" and is not retried until tomorrow. */
var WLPROJ_KEY = 'sr_wlproj_v5';
/* Whether T's displayed CAGR still needs an on-device compute:
 * no entry for today, or a partial entry (computed without the
 * P/E history) older than an hour. The watchlist render gate
 * below and fetchWlProjCagr share this test -- when they
 * disagreed (the gate asked only "is there an entry?"), flagged
 * entries were never recomputed and the bad numbers never
 * healed (2026-11-26, third report). */
function wlProjNeedsCompute(T) {
  var ent = wlProjEntry(T);
  if (ent) {
    /* Entries written before the quality stamp existed carry
     * no at/p at all -- and they are exactly the values that
     * can be silently degraded: AXON's -11.5 survived three
     * fixes because every check asked about flags the entry
     * never had. Recompute each unstamped entry once; the
     * write-back carries the stamp and normal rules apply
     * from then on. */
    if (!ent.at) return true;
    return !!(ent.p && Date.now() - ent.at > 3600000);
  }
  /* No entry for today: a stale placeholder normally means
   * compute now -- unless the last attempt just failed degraded
   * (flagged, under an hour old), in which case wait it out
   * instead of refetching on every render. */
  var stale = wlProjStale(T);
  if (stale && stale.p && Date.now() - (stale.at || 0) <= 3600000) return false;
  return true;
}
function wlProjEntry(T) {
  var m = lsGet(WLPROJ_KEY, {});
  var e = m[T];
  return (e && e.day === new Date().toDateString()) ? e : null;
}
/* Stale-while-revalidate (Justin's ask, 2026-11-15): the most
 * recent earlier-day value, shown dimmed as a placeholder until
 * today's computation lands, so the list never paints blank. */
function wlProjStale(T) {
  var m = lsGet(WLPROJ_KEY, {});
  var e = m[T];
  return (e && e.day !== new Date().toDateString() && isNum(e.cagr)) ? e : null;
}
async function fetchWlProjCagr(T) {
  var ent = wlProjEntry(T);
  /* A partial entry was computed without the P/E history (a
   * source fetch failed wherever it ran), so its exit multiple
   * fell back to the industry median and the number can be
   * wildly off -- AXP/GOOGL/AXON showed negative returns off
   * median exits while the full-data math is positive
   * (2026-11-26). Trust a partial for an hour, then recompute
   * on-device, where the history has eight sources racing. */
  if (ent && !wlProjNeedsCompute(T)) return ent.cagr;
  var cagr = null, loaded = false, thin = true;
  try {
    var d = await fetchStock(T);
    if (d) {
      loaded = true;
      await pjEnsureExitData(d);
      thin = !(d.peByYear && d.peByYear.length >= 3);
      cagr = wlProjectCagr(d);
    }
  } catch (e) { cagr = null; }
  if (!loaded) {
    /* The fetch itself failed (offline / relays down): keep the
     * stale placeholder rather than burning it on a null that
     * would read as "no analyst path" for the rest of the day. */
    var stale = wlProjStale(T);
    if (stale) return stale.cagr;
  }
  var m = lsGet(WLPROJ_KEY, {});
  var prev = m[T];
  if (!isNum(cagr) && prev && isNum(prev.cagr)) {
    /* A hollow compute (the stock loaded without its history or
     * forecast path -- e.g. served from the quote cache) must
     * never burn a real number into a null. Keep the number,
     * flag it partial -- and backdate the stamp so it is retried
     * in about five minutes, not an hour: a hollow load usually
     * means the sources were still mid-flight. */
    m[T] = { day: prev.day, cagr: prev.cagr, at: Date.now() - 55 * 60000, p: 1 };
  } else {
    m[T] = { day: new Date().toDateString(), cagr: isNum(cagr) ? cagr : null,
             at: isNum(cagr) ? Date.now() : Date.now() - 55 * 60000,
             p: isNum(cagr) ? (thin ? 1 : 0) : 1 };
  }
  lsSet(WLPROJ_KEY, m);
  if (isNum(cagr)) {
    /* Accumulate into the scan dataset: the screener filters and
     * sorts on rec.cagr, and every on-device computation widens
     * its coverage beyond the deep-checked finalists. */
    try {
      var dsx = getScanData();
      if (dsx && dsx.recs && dsx.recs[T]) { dsx.recs[T].cagr = Math.round(cagr * 10) / 10; setScanData(dsx); }
    } catch (e) {}
  }
  return m[T].cagr;
}

/* Morning precompute sync (2026-11-15): the watchlist + portfolio
 * tickers are registered with the relay under an anonymous install
 * id; the relay computes their CAGRs server-side each morning
 * (from 6 AM ET, while the app is closed) and this seeds the
 * day-cache from the finished numbers on open. A server day that
 * matches today (ET) lands as today's entries; an older server day
 * lands as yesterday's (dimmed) placeholders when nothing is
 * stored yet. On-device computation still fills any gaps. */
var WLREG_ID_KEY = 'sr_wlreg_id_v1';
var WLREG_HASH_KEY = 'sr_wlreg_hash_v1';
var WLCAGR_URL = 'https://api.mispricedstocks.app/wl-cagr';
var WLREG_URL = 'https://api.mispricedstocks.app/wl-reg';
function wlRegId() {
  var id = lsGet(WLREG_ID_KEY, null);
  if (!id) {
    id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    lsSet(WLREG_ID_KEY, id);
  }
  return id;
}
async function wlCagrSync() {
  try {
    var id = wlRegId();
    var set = {};
    getWatchlist().forEach(function (w) { if (w && w.ticker) set[String(w.ticker).toUpperCase()] = 1; });
    getPortfolio().forEach(function (p) { if (p && p.ticker) set[String(p.ticker).toUpperCase()] = 1; });
    var tickers = Object.keys(set).sort();
    var hash = tickers.join(',');
    if (tickers.length && lsGet(WLREG_HASH_KEY, '') !== hash) {
      try {
        var rr = await fetch(WLREG_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, tickers: tickers }) });
        if (rr && rr.ok) lsSet(WLREG_HASH_KEY, hash);
      } catch (e) {}
    }
    var resp = await fetch(WLCAGR_URL + '?id=' + encodeURIComponent(id));
    if (!resp || !resp.ok) return;
    var j = await resp.json();
    if (!j || !j.map) return;
    var meta = j.meta || {};
    /* Payloads published before the partial flag existed carry
     * no meta at all -- their values were never quality-checked,
     * and the degraded ones (the negative-CAGR incident,
     * 2026-11-26) are indistinguishable from good ones. Treat
     * every value from such a payload as suspect: seeded as an
     * already-old partial, so the first render recomputes it
     * on-device instead of trusting it all day. */
    var legacy = !j.meta;
    var etToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    var fresh = j.day === etToday;
    var todayStr = new Date().toDateString();
    var ydayStr = new Date(Date.now() - 86400000).toDateString();
    var m = lsGet(WLPROJ_KEY, {});
    var changed = false;
    Object.keys(j.map).forEach(function (T) {
      var cg = j.map[T];
      var cur = m[T];
      if (fresh) {
        /* A numeric value already computed on-device today is
         * fresher than this morning's server number -- keep it.
         * A null from today (a boot-time fill that found no path
         * or failed) never blocks the server's real number. */
        if (cur && cur.day === todayStr && (isNum(cur.cagr) || !isNum(cg))) return;
        var mt = meta[T] || {};
        m[T] = { day: todayStr, cagr: isNum(cg) ? cg : null,
                 at: legacy ? Date.now() - 2 * 3600000 : (isNum(mt.at) ? mt.at : Date.now()),
                 p: legacy ? 1 : (mt.p ? 1 : 0) };
        changed = true;
      } else {
        if (cur && (cur.day === todayStr || Date.parse(cur.day) >= Date.parse(ydayStr))) return;
        var mt2 = meta[T] || {};
        m[T] = { day: ydayStr, cagr: isNum(cg) ? cg : null, at: isNum(mt2.at) ? mt2.at : Date.now() - 86400000, p: mt2.p ? 1 : 0 };
        changed = true;
      }
    });
    if (changed) lsSet(WLPROJ_KEY, m);
  } catch (e) {}
}
var wlProjRunning = false;
async function wlProjPass(tickers) {
  if (wlProjRunning || !tickers.length) return;
  wlProjRunning = true;
  var queue = tickers.slice();
  var changed = false;
  async function worker() {
    while (queue.length) {
      var T = queue.shift();
      try {
        var cagr = await fetchWlProjCagr(T);
        if (isNum(cagr)) {
          changed = true;
          var fresh = !!wlProjEntry(T);
          var rowEls = document.querySelectorAll('#wl-list .wl-row');
          for (var i = 0; i < rowEls.length; i++) {
            if (rowEls[i].getAttribute('data-ticker') === T) {
              var pEl = rowEls[i].querySelector('.wl-proj');
              if (pEl) {
                pEl.innerHTML = wlProjInner(cagr, wlValuationDisplay(T));
                if (fresh) pEl.classList.remove('stale');
              }
              break;
            }
          }
        }
      } catch (e) {}
      if (queue.length) await new Promise(function (res) { setTimeout(res, 250); });
    }
  }
  await Promise.all([worker(), worker()]);
  wlProjRunning = false;
  // In risk/reward or CAGR sort mode the order itself depends on
  // these numbers, so re-render once they have all landed.
  if (changed && (getWlSort() === 'riskreward' || getWlSort() === 'cagr')) renderWatchlist(false);
}

var SCAN_URL = 'https://api.mispricedstocks.app/screen';
var SCAN_VIEWS = ['121', '161', '171'];
var SCAN_IDXS = [
  { key: 'spx', label: 'S&P 500' },
  { key: 'rut', label: 'Russell 2000' },
  { key: 'tot', label: 'Total Market' }
];
var SCAN_KEY = 'sr_scan_v4';
/* Rules stamp for saved scan states: bump when the ranking rules
 * change (eligibility gates, scoring) so a list computed under older
 * rules is recomputed from the stored dataset on the next open
 * instead of being re-shown all day. States saved before the stamp
 * existed read as undefined and mismatch once, by design. */
var SCAN_RULES_V = 7;
var scanRunning = false, scanActive = 0, scanCoolUntil = 0, scanTimer = null;

function scanTodayKey() { return pfKeyToISO(pfDkey(new Date())); }

/* US market holidays (NYSE full-day closures) for 2026-2027. Early
 * closes still count as trading days. Keep in sync with the relay
 * Worker's copy in relay/worker.js. */
var MARKET_HOLIDAYS = {
  '2026-01-01': 1, '2026-01-19': 1, '2026-02-16': 1, '2026-04-03': 1, '2026-05-25': 1,
  '2026-06-19': 1, '2026-07-03': 1, '2026-09-07': 1, '2026-11-26': 1, '2026-12-25': 1,
  '2027-01-01': 1, '2027-01-18': 1, '2027-02-15': 1, '2027-03-26': 1, '2027-05-31': 1,
  '2027-06-18': 1, '2027-07-05': 1, '2027-09-06': 1, '2027-11-25': 1, '2027-12-24': 1
};
function scanIsTradingDay(key) {
  var wd = new Date(key + 'T12:00:00').getDay();
  return wd !== 0 && wd !== 6 && !MARKET_HOLIDAYS[key];
}
function scanShiftDay(key, n) {
  var d = new Date(key + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return pfKeyToISO(pfDkey(d));
}
/* The scan's effective day (Justin's rule, 2026-11-22): the most
 * recent trading day. On weekends and market holidays the scan does
 * not reload -- the last trading day's lists stay current. */
function scanDayKey() {
  var k = scanTodayKey();
  for (var i = 0; i < 10 && !scanIsTradingDay(k); i++) k = scanShiftDay(k, -1);
  return k;
}
function scanPrevTradingDay(key) {
  var k = scanShiftDay(key, -1);
  for (var i = 0; i < 10 && !scanIsTradingDay(k); i++) k = scanShiftDay(k, -1);
  return k;
}

/* ---------- earnings calendar (2026-11-03, from the Fiscal.ai
 * comparison): the user's watchlist + portfolio stocks reporting in
 * the next 14 days, from the Nasdaq earnings calendar (rides the
 * relay like everything else). Cached per day + ticker set; the
 * card renders instantly from cache and refreshes in the
 * background. Dates can shift -- the fineprint says so. ---------- */
var EARN_KEY = 'sr_earncal_v1';
var earnBusy = false;
function earnUserTickers() {
  var set = {};
  getWatchlist().forEach(function (x) { if (x.ticker) set[x.ticker] = true; });
  getPortfolio().forEach(function (p) { if (p.ticker && p.shares > 0) set[p.ticker] = true; });
  return Object.keys(set).sort();
}
function earnDays() {
  var out = [], base = new Date(scanTodayKey() + 'T12:00:00');
  for (var i = 0; i < 14; i++) out.push(pfKeyToISO(pfDkey(new Date(base.getTime() + i * 86400000))));
  return out;
}
async function earnFetchDay(iso) {
  try {
    var txt = await relayFetch('https://api.nasdaq.com/api/calendar/earnings?date=' + iso);
    if (!txt) return null;
    var j = JSON.parse(txt);
    var rows = (j && j.data && j.data.rows) || [];
    return rows.map(function (r) {
      return { s: String(r.symbol || '').toUpperCase(), n: r.name || '', t: r.time || '', eps: r.epsForecast || '' };
    }).filter(function (r) { return r.s; });
  } catch (e) { return null; }
}
function earnRender(box, cache, tickers) {
  var inSet = {};
  tickers.forEach(function (t) { inSet[t] = true; });
  var html = '<div class="card"><div class="scan-h">Earnings \u2014 your stocks <span class="scan-date">next 14 days</span></div>';
  var any = false;
  earnDays().forEach(function (iso) {
    var rows = ((cache.byDay || {})[iso] || []).filter(function (r) { return inSet[r.s]; });
    if (!rows.length) return;
    any = true;
    html += '<div class="scan-group">' + esc(new Date(iso + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })) + '</div>';
    rows.forEach(function (r) {
      var when = r.t === 'time-pre-market' ? 'before the open' : r.t === 'time-after-hours' ? 'after close' : '';
      html += '<button type="button" class="scan-row" data-earn-research="' + esc(r.s) + '">' + logoTile(r.s, 'sm') +
        '<span class="scan-id"><b>' + esc(r.s) + '</b><span class="scan-sub"><span class="scan-nm">' + esc(r.n) + '</span>' + (r.eps ? ' <span class="scan-cyc partial">est ' + esc(r.eps) + '</span>' : '') + '</span></span>' +
        '<span class="scan-px">' + esc(when) + '</span></button>';
    });
  });
  if (!any) html += '<div class="status">None of your stocks report in the next 14 days.</div>';
  html += '<p class="fineprint" style="margin-top:8px">From the Nasdaq earnings calendar \u00b7 dates can shift.</p></div>';
  box.innerHTML = html;
  box.querySelectorAll('[data-earn-research]').forEach(function (b) {
    b.addEventListener('click', function () {
      var T = b.getAttribute('data-earn-research');
      navPush();
      switchTab('scorecard');
      $('search-input').value = T;
      runSearch(T);
    });
  });
}
async function renderEarnCard() {
  var box = $('earn-card');
  if (!box) return;
  var tickers = earnUserTickers();
  if (!tickers.length) { box.innerHTML = ''; return; }
  var setKey = tickers.join(',');
  var cache = lsGet(EARN_KEY, null);
  if (cache && cache.day === scanTodayKey() && cache.setKey === setKey) { earnRender(box, cache, tickers); return; }
  if (earnBusy) { if (cache && cache.setKey === setKey) earnRender(box, cache, tickers); return; }
  earnBusy = true;
  if (cache && cache.setKey === setKey) earnRender(box, cache, tickers);
  else box.innerHTML = '<div class="card"><div class="scan-h">Earnings \u2014 your stocks</div><div class="status">Checking the calendar\u2026</div></div>';
  var days = earnDays(), byDay = {};
  for (var b = 0; b < days.length; b += 4) {
    var batch = await Promise.all(days.slice(b, b + 4).map(function (iso) {
      return earnFetchDay(iso).then(function (rows) { return [iso, rows]; });
    }));
    batch.forEach(function (pair) { if (pair[1]) byDay[pair[0]] = pair[1]; });
  }
  /* Store only the user's own matches -- a full day page is ~480
   * rows, and 14 of those would crowd localStorage for data the
   * card never renders. A changed ticker set refetches (setKey). */
  var inSet = {};
  tickers.forEach(function (t) { inSet[t] = true; });
  Object.keys(byDay).forEach(function (iso) {
    byDay[iso] = byDay[iso].filter(function (r) { return inSet[r.s]; });
  });
  var fresh = { day: scanTodayKey(), setKey: setKey, byDay: byDay };
  lsSet(EARN_KEY, fresh);
  earnBusy = false;
  earnRender(box, fresh, tickers);
}
function scanFreshIdx(started) {
  // Option B (Justin's pick, 2026-10-26): the Russell 2000 is 297 of
  // the 375 daily pages, so only the S&P 500 auto-starts; the Russell
  // waits for the card's Scan button (started=false, empty queue).
  var ix = { total: null, merged: {}, pending: [], queued: {}, pages: 0, dropped: [], started: started !== false };
  if (ix.started) ix.pending = SCAN_VIEWS.map(function (v) { return [v, 1, 0]; });
  return ix;
}
function scanFreshState() {
  var s = { date: scanDayKey(), done: false, partial: false, results: null, idx: {}, rulesV: SCAN_RULES_V };
  SCAN_IDXS.forEach(function (ix) { s.idx[ix.key] = scanFreshIdx(ix.key === 'spx'); });
  return s;
}
function scanStartIndex(ixKey) {
  var s = getScan();
  if (!s || s.date !== scanTodayKey()) { s = scanFreshState(); }
  var ix = s.idx[ixKey];
  if (!ix || ix.started) { setScan(s); return; }
  ix.started = true;
  ix.pending = SCAN_VIEWS.map(function (v) { return [v, 1, 0]; });
  s.done = false;
  s.partial = false;
  setScan(s);
  renderScanCard();
  scanPump();
}
function getScan() {
  try {
    var s = JSON.parse(localStorage.getItem(SCAN_KEY) || 'null');
    if (!s || !s.idx) return null;
    /* Self-heal legacy state shapes (2026-11-16): a state saved
     * before an index existed (Justin's carried no 'tot' entry)
     * made renderScanCard throw before painting, so the daily card
     * vanished while the rest of the app kept working. Fill any
     * missing index entry / field from the fresh template; the next
     * setScan persists the repair. */
    SCAN_IDXS.forEach(function (ix) {
      var tpl = scanFreshIdx(ix.key === 'spx');
      var cur = s.idx[ix.key];
      if (!cur) { s.idx[ix.key] = tpl; return; }
      Object.keys(tpl).forEach(function (k) { if (cur[k] === undefined) cur[k] = tpl[k]; });
    });
    return s;
  } catch (e) { return null; }
}
function setScan(s) { try { localStorage.setItem(SCAN_KEY, JSON.stringify(s)); } catch (e) {} }

/* Finviz industry -> sector, their own screener taxonomy
 * (extracted 2026-10-31). Scan records carry industry; the sector is
 * derived here so records stay small. Unknown industries -> 'Other'. */
var INDUSTRY_SECTOR = {
  'Advertising Agencies': 'Communication Services',
  'Aerospace & Defense': 'Industrials',
  'Agricultural Inputs': 'Basic Materials',
  'Airlines': 'Industrials',
  'Airports & Air Services': 'Industrials',
  'Aluminum': 'Basic Materials',
  'Apparel Manufacturing': 'Consumer Cyclical',
  'Apparel Retail': 'Consumer Cyclical',
  'Asset Management': 'Financial',
  'Auto & Truck Dealerships': 'Consumer Cyclical',
  'Auto Manufacturers': 'Consumer Cyclical',
  'Auto Parts': 'Consumer Cyclical',
  'Banks - Diversified': 'Financial',
  'Banks - Regional': 'Financial',
  'Beverages - Brewers': 'Consumer Defensive',
  'Beverages - Non-Alcoholic': 'Consumer Defensive',
  'Beverages - Wineries & Distilleries': 'Consumer Defensive',
  'Biotechnology': 'Healthcare',
  'Broadcasting': 'Communication Services',
  'Building Materials': 'Basic Materials',
  'Building Products & Equipment': 'Industrials',
  'Business Equipment & Supplies': 'Industrials',
  'Capital Markets': 'Financial',
  'Chemicals': 'Basic Materials',
  'Coking Coal': 'Basic Materials',
  'Communication Equipment': 'Technology',
  'Computer Hardware': 'Technology',
  'Confectioners': 'Consumer Defensive',
  'Conglomerates': 'Industrials',
  'Consulting Services': 'Industrials',
  'Consumer Electronics': 'Technology',
  'Copper': 'Basic Materials',
  'Credit Services': 'Financial',
  'Department Stores': 'Consumer Cyclical',
  'Diagnostics & Research': 'Healthcare',
  'Discount Stores': 'Consumer Defensive',
  'Drug Manufacturers - General': 'Healthcare',
  'Drug Manufacturers - Specialty & Generic': 'Healthcare',
  'Education & Training Services': 'Consumer Defensive',
  'Electrical Equipment & Parts': 'Industrials',
  'Electronic Components': 'Technology',
  'Electronic Gaming & Multimedia': 'Communication Services',
  'Electronics & Computer Distribution': 'Technology',
  'Engineering & Construction': 'Industrials',
  'Entertainment': 'Communication Services',
  'Farm & Heavy Construction Machinery': 'Industrials',
  'Farm Products': 'Consumer Defensive',
  'Financial Conglomerates': 'Financial',
  'Financial Data & Stock Exchanges': 'Financial',
  'Food Distribution': 'Consumer Defensive',
  'Footwear & Accessories': 'Consumer Cyclical',
  'Furnishings, Fixtures & Appliances': 'Consumer Cyclical',
  'Gambling': 'Consumer Cyclical',
  'Gold': 'Basic Materials',
  'Grocery Stores': 'Consumer Defensive',
  'Health Information Services': 'Healthcare',
  'Healthcare Plans': 'Healthcare',
  'Home Improvement Retail': 'Consumer Cyclical',
  'Household & Personal Products': 'Consumer Defensive',
  'Industrial Distribution': 'Industrials',
  'Information Technology Services': 'Technology',
  'Infrastructure Operations': 'Industrials',
  'Insurance - Diversified': 'Financial',
  'Insurance - Life': 'Financial',
  'Insurance - Property & Casualty': 'Financial',
  'Insurance - Reinsurance': 'Financial',
  'Insurance - Specialty': 'Financial',
  'Insurance Brokers': 'Financial',
  'Integrated Freight & Logistics': 'Industrials',
  'Internet Content & Information': 'Communication Services',
  'Internet Retail': 'Consumer Cyclical',
  'Leisure': 'Consumer Cyclical',
  'Lodging': 'Consumer Cyclical',
  'Lumber & Wood Production': 'Basic Materials',
  'Luxury Goods': 'Consumer Cyclical',
  'Marine Shipping': 'Industrials',
  'Medical Care Facilities': 'Healthcare',
  'Medical Devices': 'Healthcare',
  'Medical Distribution': 'Healthcare',
  'Medical Instruments & Supplies': 'Healthcare',
  'Metal Fabrication': 'Industrials',
  'Mortgage Finance': 'Financial',
  'Oil & Gas Drilling': 'Energy',
  'Oil & Gas E&P': 'Energy',
  'Oil & Gas Equipment & Services': 'Energy',
  'Oil & Gas Integrated': 'Energy',
  'Oil & Gas Midstream': 'Energy',
  'Oil & Gas Refining & Marketing': 'Energy',
  'Other Industrial Metals & Mining': 'Basic Materials',
  'Other Precious Metals & Mining': 'Basic Materials',
  'Packaged Foods': 'Consumer Defensive',
  'Packaging & Containers': 'Consumer Cyclical',
  'Paper & Paper Products': 'Basic Materials',
  'Personal Services': 'Consumer Cyclical',
  'Pharmaceutical Retailers': 'Healthcare',
  'Pollution & Treatment Controls': 'Industrials',
  'Publishing': 'Communication Services',
  'REIT - Diversified': 'Real Estate',
  'REIT - Healthcare Facilities': 'Real Estate',
  'REIT - Hotel & Motel': 'Real Estate',
  'REIT - Industrial': 'Real Estate',
  'REIT - Mortgage': 'Real Estate',
  'REIT - Office': 'Real Estate',
  'REIT - Residential': 'Real Estate',
  'REIT - Retail': 'Real Estate',
  'REIT - Specialty': 'Real Estate',
  'Railroads': 'Industrials',
  'Real Estate - Development': 'Real Estate',
  'Real Estate - Diversified': 'Real Estate',
  'Real Estate Services': 'Real Estate',
  'Recreational Vehicles': 'Consumer Cyclical',
  'Rental & Leasing Services': 'Industrials',
  'Residential Construction': 'Consumer Cyclical',
  'Resorts & Casinos': 'Consumer Cyclical',
  'Restaurants': 'Consumer Cyclical',
  'Scientific & Technical Instruments': 'Technology',
  'Security & Protection Services': 'Industrials',
  'Semiconductor Equipment & Materials': 'Technology',
  'Semiconductors': 'Technology',
  'Silver': 'Basic Materials',
  'Software - Application': 'Technology',
  'Software - Infrastructure': 'Technology',
  'Solar': 'Technology',
  'Specialty Business Services': 'Industrials',
  'Specialty Chemicals': 'Basic Materials',
  'Specialty Industrial Machinery': 'Industrials',
  'Specialty Retail': 'Consumer Cyclical',
  'Staffing & Employment Services': 'Industrials',
  'Steel': 'Basic Materials',
  'Telecom Services': 'Communication Services',
  'Textile Manufacturing': 'Consumer Cyclical',
  'Thermal Coal': 'Energy',
  'Tobacco': 'Consumer Defensive',
  'Tools & Accessories': 'Industrials',
  'Travel Services': 'Consumer Cyclical',
  'Trucking': 'Industrials',
  'Uranium': 'Energy',
  'Utilities - Diversified': 'Utilities',
  'Utilities - Independent Power Producers': 'Utilities',
  'Utilities - Regulated Electric': 'Utilities',
  'Utilities - Regulated Gas': 'Utilities',
  'Utilities - Regulated Water': 'Utilities',
  'Utilities - Renewable': 'Utilities',
  'Waste Management': 'Industrials'
};
function sectorOf(rec) { return (rec && rec.industry && INDUSTRY_SECTOR[rec.industry]) || 'Other'; }
function scanMerge(idxs, view, rows) {
  rows.forEach(function (row) {
    var rec = idxs.merged[row.t];
    if (!rec) { rec = { name: row.name || row.t }; idxs.merged[row.t] = rec; }
    if (row.ind) rec.industry = row.ind;
    var n = row.n || {};
    if (view === '121') {
      if (isNum(n.forwardPE)) rec.forwardPE = n.forwardPE;
      if (isNum(n.PEG)) rec.peg = n.PEG;
      if (isNum(n.epsYoY1)) rec.epsGrowthNextY = n.epsYoY1;
      if (isNum(n.epsYoY)) rec.epsGrowthTTM = n.epsYoY;
      if (isNum(n.price)) rec.price = n.price;
      // Finviz reports market cap in $millions; the risk score's size
      // bands (and fmtCap) work in raw dollars.
      if (isNum(n.marketCap)) rec.marketCap = n.marketCap * 1e6;
    } else if (view === '161') {
      if (isNum(n.grossMargin)) rec.grossMargin = n.grossMargin;
      if (isNum(n.netMargin)) rec.profitMargin = n.netMargin;
      if (isNum(n.debtEq)) rec.debtEq = n.debtEq;
      if (isNum(n.curRatio)) rec.currentRatio = n.curRatio;
      if (isNum(n.dividendYield)) rec.divYield = n.dividendYield;
    } else if (view === '171') {
      if (isNum(n.high52w)) rec.pctBelowHigh = Math.max(0, -n.high52w);
      if (isNum(n.beta)) rec.beta = n.beta;
    }
  });
}

function scanRankAll(idxs) {
  var out = [];
  Object.keys(idxs.merged).forEach(function (t) {
    /* One malformed record must never kill the whole ranking
     * (2026-11-16): score it inside a guard and skip it on any
     * throw, with the skip noted in the scan diagnostics. */
    try { scanRankOne(idxs, t, out); }
    catch (e) { try { scanDiag('rank skip ' + t + ': ' + (e && e.message)); } catch (e2) {} }
  });
  out.sort(function (a, b) { return b.score - a.score; });
  return out;
}
function scanRankOne(idxs, t, out) {
    var rec = idxs.merged[t];
    // Eligibility: a ranking score must rest on the anchor factor (a
    // real forward P/E) and at least 60 of the 100 factor points —
    // otherwise a name with two maxed-out minor factors (fresh
    // spin-offs, pre-revenue shells) normalizes to a meaningless 100.
    // Data-sanity + size gates (Justin's call, 2026-11-08): a forward
    // P/E under 1 is a broken data point (a units artifact — NIVF
    // read 0.0002), not a valuation; and the Top lists only carry
    // companies worth $100M or more.
    if (!(isNum(rec.forwardPE) && rec.forwardPE >= 1)) return;
    if (!(isNum(rec.marketCap) && rec.marketCap >= 1e8)) return;
    var s = scoreStock(rec, STD_W);
    if (!(s && isNum(s.score) && s.maxAvailable >= 60)) return;
    // The combined score's risk side needs the same grounding: the
    // screener-fed risk factors total 80 points (beta 10 + debt/eq 20
    // + profit margin 15 + size 10 + EPS trend 15 + current ratio 10;
    // the boom-bust factor needs a revenue path the screener doesn't
    // carry, so it never counts here). Require at least 60% of those
    // 80 — 48 points — mirroring the valuation side's 60-of-100 rule.
    var rk = riskScore(rec, STD_W);
    if (!(rk && isNum(rk.score) && rk.maxAvailable >= 60)) return;
    // One score for the daily list (Justin's ask, 2026-10-27):
    // 60% how cheap it is + 40% how safe it is.
    var combined = Math.round(0.6 * s.score + 0.4 * (100 - rk.score));
    out.push({ t: t, name: rec.name, score: combined, price: isNum(rec.price) ? rec.price : null, rec: rec, sev: rk.cyc ? rk.cyc.severity : 0 });
}

/* Display shape for a scan row: the plain entry the card has always
 * stored, plus the cyclical tags when they apply (severity >= 0.5,
 * or a partial check when the full overlay could not load). */
function scanDisplayEntry(e, partialOverride) {
  var o = { t: e.t, name: e.name, score: e.score, price: e.price };
  if (isNum(e.sev) && e.sev >= 0.5) o.sev = e.sev;
  if (isNum(e.cagr)) o.cagr = Math.round(e.cagr * 10) / 10;
  if (partialOverride || e.partial) o.partial = true;
  return o;
}

function scanFinalizeIdx(idxs) {
  return scanRankAll(idxs).slice(0, 10).map(function (e) { return scanDisplayEntry(e); });
}

/* Full-overlay enrichment for the scan lists (Justin's spec,
 * 2026-11-01): the preliminary ranking runs on screener fields
 * alone; the top 25 of each index then load yearly statements
 * (day-cached) and re-rank with the same scoreStock/riskScore as the
 * scorecard before the Top 10 is final. Entries whose statements
 * fail to load keep their preliminary score, flagged partial. */
var scanEnriching = false, scanLastFull = null;
async function scanEnrichTop(fullByIx) {
  if (scanEnriching) return;
  scanEnriching = true;
  var gen0 = (getScan() || {}).resultsGen;
  try {
    var changed = false;
    /* Phase 1: deep-dive each index's top 25, collecting every fully
     * checked finalist into one shared pool. The indexes overlap
     * (Total Market contains the S&P 500 and Russell 2000), and a
     * stock checked in one list must compete in every list it
     * belongs to -- per-index silos let a checked 78 sit out of
     * Total Market while an unchecked-crowded pool left that list
     * with only low checked scores (Justin's catch, 2026-11-12). */
    var pool = {};   // ticker -> entry that fully checked in some index's pass
    var ownFull = {}; // ixKey -> this index's own fully checked finalists
    for (var ii = 0; ii < SCAN_IDXS.length; ii++) {
      var ixKey = SCAN_IDXS[ii].key;
      ownFull[ixKey] = [];
      var ranked = fullByIx[ixKey];
      if (!ranked || !ranked.length) continue;
      var top = ranked.slice(0, 25);
      for (var i = 0; i < top.length; i += 4) {
        await Promise.all(top.slice(i, i + 4).map(async function (entry) {
          var data = await cycLoadYearly(entry.t);
          var g = await cycLoadTtmGrowth(entry.t);
          var nY = await cycLoadGrowthOutlook(entry.t);
          if (isNum(g)) entry.rec.epsGrowthTTM = g;
          if (isNum(nY)) entry.rec.epsGrowthNextY = nY;
          if (data) {
            entry.rec.yearly = data.yearly;
            if (data.revPath) entry.rec.revPath = data.revPath;
            var s = scoreStock(entry.rec, STD_W), rk = riskScore(entry.rec, STD_W);
            if (s && isNum(s.score) && rk && isNum(rk.score)) {
              var combined = Math.round(0.6 * s.score + 0.4 * (100 - rk.score));
              entry.score = combined;
              entry.sev = rk.cyc ? rk.cyc.severity : 0;
              /* CAGR blend (Justin's pick, 2026-11-12; weight
               * raised 25% -> 30% 2026-11-28): the checked
               * score is 70% value + safety and 30% growth, where
               * growth is the same base-case 4-yr CAGR the watchlist
               * shows, mapped -20%/yr -> 0 points and +40%/yr -> 100.
               * A finalist with no analyst forecast path keeps its
               * unblended score -- no growth evidence either way. */
              var cg = await fetchWlProjCagr(entry.t);
              if (isNum(cg)) {
                entry.cagr = cg;
                entry.rec.cagr = cg; // stamp the record too: the screener filters/sorts on it
                var cpts = Math.max(0, Math.min(100, (cg + 20) / 60 * 100));
                entry.score = Math.round(0.70 * combined + 0.30 * cpts);
              }
            }
            entry.full = true;
            if (!isNum(g) || !isNum(nY)) entry.partial = true; // yearly loaded, growth basis unverified
          } else {
            entry.partial = true;
          }
        }));
      }
      top.forEach(function (e) {
        if (e.full && !e.partial) {
          ownFull[ixKey].push(e);
          if (!pool[e.t]) pool[e.t] = e;
        }
      });
    }
    /* Phase 2: build each index's Top 10 from its own checked
     * finalists PLUS every pooled name that belongs to the index and
     * passes the same ranking gates (forward P/E >= 1, market cap
     * >= $100M), all at their checked scores. */
    for (var jj = 0; jj < SCAN_IDXS.length; jj++) {
      var jxKey = SCAN_IDXS[jj].key;
      if (!fullByIx[jxKey] || !fullByIx[jxKey].length) continue;
      var cand = {};
      ownFull[jxKey].forEach(function (e) { cand[e.t] = e; });
      Object.keys(pool).forEach(function (t) {
        if (cand[t]) return;
        var pe = pool[t];
        if (!scanRecIx(pe.rec, jxKey)) return;
        if (!(isNum(pe.rec.forwardPE) && pe.rec.forwardPE >= 1)) return;
        if (!(isNum(pe.rec.marketCap) && pe.rec.marketCap >= 1e8)) return;
        cand[t] = pe;
      });
      /* Fully-checked-only Top 10 (Justin's rule, 2026-11-10, mirrors
       * the server scan): a finalist whose deep-dive could not verify
       * every input does not take a Top-10 slot -- the next fully
       * checked finalist is promoted instead. If fewer than 10 fully
       * check, the list is shorter rather than padded with partials. */
      var final10 = Object.keys(cand).map(function (t) { return cand[t]; })
        .sort(function (a, b) { return b.score - a.score; }).slice(0, 10)
        .map(function (e) { return scanDisplayEntry(e); });
      var sNow = getScan();
      if (sNow && sNow.done && sNow.date === scanDayKey() && sNow.results) {
        sNow.results[jxKey] = final10;
        setScan(sNow);
        changed = true;
      }
    }
    if (changed) {
      var s2 = getScan();
      if (s2 && s2.results) {
        scanUpdateNewBadges(s2.results, true);
        if (s2.resultsGen === gen0) {
          // This pass enriched the current result set end to end:
          // it is now the checked list -- safe to show, and the
          // snapshot future pending windows fall back to.
          s2.checked = true;
          setScan(s2);
          var scMap = {};
          SCAN_IDXS.forEach(function (ix) { scMap[ix.key] = s2.idx[ix.key] ? s2.idx[ix.key].scored : null; });
          scanSaveChecked(s2.date, s2.results, scMap);
        } else {
          // The results were replaced mid-pass (a refresh landed):
          // re-run once against the current dataset so the new
          // lists get their checks too, rather than blessing the
          // stale writes.
          var dsNow = getScanData();
          if (dsNow) {
            scanEnriching = false;
            scanEnrichTop(scanFullFromData(dsNow));
            return;
          }
        }
      }
      renderScanCard();
    }
  } catch (e) {}
  scanEnriching = false;
}

/* Full preliminary rankings from the persisted dataset, over CLONES
 * of the stored records: enrichment hangs yearly/revenue data on the
 * records it scores, and the stored dataset must not grow them. */
function scanFullFromData(ds) {
  var byIx = {};
  SCAN_IDXS.forEach(function (ix) { byIx[ix.key] = { merged: {} }; });
  Object.keys(ds.recs).forEach(function (t) {
    var r = ds.recs[t];
    SCAN_IDXS.forEach(function (ix) { if (scanRecIx(r, ix.key)) byIx[ix.key].merged[t] = Object.assign({}, r); });
  });
  var out = {};
  SCAN_IDXS.forEach(function (ix) { out[ix.key] = scanRankAll(byIx[ix.key]); });
  return out;
}

async function scanFetchPage(ixKey, v, r) {
  // Hard 30s race on top of fetchWithTimeout's abort: a throttled
  // Finviz can leave a request hanging, and a hung slot must free up
  // so the pump keeps moving instead of wedging at full concurrency.
  var work = (async function () {
    var resp = await fetchWithTimeout(SCAN_URL + '?v=' + v + '&f=' + ixKey + '&r=' + r, 25000);
    if (!resp.ok) { var e = new Error('screen ' + resp.status); e.status = resp.status; throw e; }
    var data = await resp.json();
    if (!data || !Array.isArray(data.rows)) throw new Error('screen payload');
    return data;
  })();
  var limit = new Promise(function (resolve, reject) {
    setTimeout(function () { var e = new Error('screen timeout'); e.timeout = true; reject(e); }, 30000);
  });
  return Promise.race([work, limit]);
}

/* Fallback route for scan pages (2026-10-28): every /screen page
 * leaves through the relay Worker's single Cloudflare egress IP, and
 * when Finviz flags that IP the whole scan stalls in cooldown cycles
 * -- 'won't stop throttling'. This route pulls the same screener page
 * through the public relays (different egress IPs) and extracts the
 * rows here, with the worker's own extraction mirrored field-for-field. */
var SCAN_VIEW_FIELDS = {
  '121': ['marketCap', 'PE', 'forwardPE', 'PEG', 'epsYoY', 'epsYoY1', 'price', 'change'],
  '161': ['grossMargin', 'netMargin', 'debtEq', 'curRatio'],
  '171': ['high52w', 'beta']
};
function scanExtractRows(html, v) {
  var anchor = '"data":{"rows":[';
  var i = html.indexOf(anchor);
  if (i < 0) return null;
  var start = i + anchor.length - 1;
  var j = html.indexOf('],"totalCount"', start);
  if (j < 0) return null;
  var rows = null, total = null;
  try { rows = JSON.parse(html.slice(start, j + 1)); } catch (e) {}
  if (!Array.isArray(rows)) return null;
  var tm = html.slice(j, j + 80).match(/"totalCount":(\d+)/);
  if (tm) total = parseInt(tm[1], 10);
  var keep = SCAN_VIEW_FIELDS[v] || [];
  var slim = rows.map(function (row) {
    var n = {};
    if (row.numbers) keep.forEach(function (k) { if (typeof row.numbers[k] === 'number') n[k] = row.numbers[k]; });
    return { t: row.text ? row.text.ticker : '', name: row.text ? row.text.company : '', ind: row.text ? (row.text.industry || '') : '', n: n };
  }).filter(function (row) { return row.t; });
  return { total: total, rows: slim };
}

async function scanFetchPageAlt(ixKey, v, r) {
  var filter = ixKey === 'spx' ? 'idx_sp500' : 'idx_rut';
  var url = 'https://finviz.com/screener?v=' + v + '&f=' + filter + (r > 1 ? '&r=' + r : '');
  var work = (async function () {
    var html = await relayFetch(url, {
      timeout: 25000,
      validate: function (t) { return t.indexOf('"data":{"rows"') !== -1; }
    });
    var data = scanExtractRows(html, v);
    if (!data) { var e = new Error('screen payload'); e.status = 502; throw e; }
    return data;
  })();
  var limit = new Promise(function (resolve, reject) {
    setTimeout(function () { var e = new Error('screen timeout'); e.timeout = true; reject(e); }, 30000);
  });
  return Promise.race([work, limit]);
}

function scanSchedule(delay) {
  if (scanTimer) return;
  scanTimer = setTimeout(function () { scanTimer = null; scanStep(); scanStep(); }, delay);
}

function scanStep() {
  if (!scanRunning) return;
  var st = getScan();
  if (!st || st.done) { scanRunning = false; return; }
  var wait = scanCoolUntil - Date.now();
  if (wait > 0) { scanSchedule(wait); return; }
  if (scanActive >= 2) return;
  var job = null, jobIx = null;
  for (var i = 0; i < SCAN_IDXS.length && !job; i++) {
    var cand = st.idx[SCAN_IDXS[i].key];
    if (cand.started === false) continue;
    if (cand.pending.length) { job = cand.pending[0]; jobIx = SCAN_IDXS[i].key; }
  }
  if (!job) {
    if (scanActive === 0) {
      // Queue drained: complete only if nothing was dropped (among
      // the indexes that were started -- an unstarted Russell must
      // not hold the S&P's completion hostage).
      var droppedTotal = SCAN_IDXS.reduce(function (a, ix) { return a + (st.idx[ix.key].started === false ? 0 : st.idx[ix.key].dropped.length); }, 0);
      var results = {}, full = {};
      SCAN_IDXS.forEach(function (ix) {
        var z = st.idx[ix.key];
        z.scored = Object.keys(z.merged).length;
        full[ix.key] = scanRankAll(z);
        results[ix.key] = full[ix.key].slice(0, 10).map(function (e) { return scanDisplayEntry(e); });
      });
      scanLastFull = full;
      st.results = results;
      // Feed the persistent dataset: any index that landed complete
      // becomes the stored copy future days refresh incrementally.
      SCAN_IDXS.forEach(function (ix) {
        var z = st.idx[ix.key];
        if (z.started === false) return;
        if (z.pending.length || z.dropped.length) return;
        if (Object.keys(z.merged).length > 100) scanPersistIdx(ix.key, z.merged);
      });
      if (droppedTotal === 0) {
        st.done = true;
        st.partial = false;
        scanUpdateNewBadges(results, true);
        SCAN_IDXS.forEach(function (ix) { st.idx[ix.key].merged = {}; });
      } else {
        st.partial = true;
      }
      setScan(st);
      scanRunning = false;
      renderScanCard();
      if (droppedTotal === 0) scanEnrichTop(full);
    }
    return;
  }
  var idxs = st.idx[jobIx];
  idxs.pending.shift();
  setScan(st);
  scanActive++;
  scanFetchPage(jobIx, job[0], job[1]).catch(function (err) {
    if (err && err.status === 502) return scanFetchPageAlt(jobIx, job[0], job[1]);
    throw err;
  }).then(function (data) {
    var st2 = getScan(); if (!st2) return;
    var ix2 = st2.idx[jobIx];
    if (isNum(data.total)) ix2.total = data.total;
    scanMerge(ix2, job[0], data.rows);
    ix2.pages++;
    if (job[1] === 1 && isNum(data.total)) {
      for (var r = 21; r <= data.total; r += 20) {
        var k = job[0] + ':' + r;
        if (!ix2.queued[k]) { ix2.queued[k] = 1; ix2.pending.push([job[0], r, 0]); }
      }
    }
    setScan(st2);
  }).catch(function (err) {
    // A 502 from the relay means Finviz blocked it (403): cool the
    // whole scan down instead of burning the page's retries at once.
    if (err && err.status === 502) scanCoolUntil = Date.now() + 25000;
    else if (err && err.timeout) scanCoolUntil = Date.now() + 10000;
    var st2 = getScan(); if (!st2) return;
    var ix2 = st2.idx[jobIx];
    if (job[2] < 4) { job[2]++; ix2.pending.push(job); }
    else ix2.dropped.push([job[0], job[1]]);
    setScan(st2);
  }).then(function () {
    scanActive--;
    renderScanCard();
    scanSchedule(350);
  });
}

function scanPump() {
  if (scanRunning) return;
  var s = getScan();
  if (!s || s.done || s.partial || s.date !== scanDayKey()) return;
  scanRunning = true;
  scanStep(); scanStep();
}

function scanResume() {
  var s = getScan();
  if (!s) return;
  SCAN_IDXS.forEach(function (ix) {
    var z = s.idx[ix.key];
    if (z.started === false) return;
    z.dropped.forEach(function (dr) { z.pending.push([dr[0], dr[1], 0]); });
    z.dropped = [];
  });
  s.partial = false;
  setScan(s);
  renderScanCard();
  scanPump();
}

/* ---------- persistent scan dataset + earnings refresh ----------
 * Justin's ask (2026-10-28): don't rescan all ~2,460 companies every
 * day. A completed full scan stores every company's record; on later
 * days only the companies that reported earnings since then get
 * re-fetched (one Finviz quote page each -- earnings are when the
 * numbers actually change), and the lists re-rank from the stored
 * data. A full rescan still runs weekly (prices drift, companies
 * come and go). */
var SCAN_DATA_KEY = 'sr_scan_data_v1';
function getScanData() {
  try {
    var s = JSON.parse(localStorage.getItem(SCAN_DATA_KEY) || 'null');
    if (!s || !s.recs) return null;
    /* Self-heal accumulated dataset damage (2026-11-16): months of
     * crawls, bootstraps and migrations can leave records that are
     * null, strings, or carry a field in the wrong shape (an
     * epsForecasts object instead of a list threw inside scoring
     * and silently blanked the daily card on Justin's phone). Drop
     * dead records and unusable forecast fields on read. */
    Object.keys(s.recs).forEach(function (t) {
      var r = s.recs[t];
      if (!r || typeof r !== 'object' || Array.isArray(r)) { delete s.recs[t]; return; }
      if (r.epsForecasts && !Array.isArray(r.epsForecasts)) delete r.epsForecasts;
    });
    return s;
  } catch (e) { return null; }
}
function setScanData(s) { try { localStorage.setItem(SCAN_DATA_KEY, JSON.stringify(s)); } catch (e) {} }

/* Last fully-checked scan lists (Justin's rule, 2026-11-12: never
 * show a list until its deep checks have landed). Written when a
 * server pass is adopted and when the on-device top-25 deep-dive
 * completes; shown -- under its own date -- while today's checks
 * are still running, so the unchecked preliminary ranking is never
 * what renders. */
var SCAN_CHECKED_KEY = 'sr_scan_checked_v1';
var SCAN_SCORES_KEY = 'sr_scan_scores_v1';
function scanSaveChecked(date, results, scored) {
  try { lsSet(SCAN_CHECKED_KEY, { date: date, results: results, scored: scored || null }); } catch (e) {}
}
function scanGetChecked() {
  var c = lsGet(SCAN_CHECKED_KEY, null);
  return (c && c.results) ? c : null;
}
/* Checked scores from the daily scan (2026-11-17): the fully-checked
 * final score per ticker, so any other surface that shows a score
 * (the screener today) matches the daily list exactly -- Justin's
 * call: one math everywhere. Freshest source wins: the live scan
 * state's lists, then the checked snapshot's lists, then the
 * Worker's per-finalist map stored at adoption. */
function scanCheckedScoreMap() {
  var map = {};
  function put(t, score, cagr) {
    if (!t || !isNum(score)) return;
    /* A fresher source's missing CAGR must not erase a checked one
     * (2026-11-22: the phone's own list carried HAPN with no CAGR and
     * wiped the server's checked 24.5 from the screener). The score
     * still goes to the freshest source; the CAGR goes to the
     * freshest source that actually has one. */
    var prev = map[t];
    map[t] = { score: score, cagr: isNum(cagr) ? cagr : (prev ? prev.cagr : null) };
  }
  var stored = lsGet(SCAN_SCORES_KEY, null);
  if (stored && stored.map) Object.keys(stored.map).forEach(function (t) { var e = stored.map[t]; if (e) put(t, e.score, e.cagr); });
  var snap = scanGetChecked();
  if (snap && snap.results) Object.keys(snap.results).forEach(function (k) { (snap.results[k] || []).forEach(function (e) { if (e) put(e.t, e.score, e.cagr); }); });
  var st = getScan();
  if (st && st.results) Object.keys(st.results).forEach(function (k) { (st.results[k] || []).forEach(function (e) { if (e) put(e.t, e.score, e.cagr); }); });
  return map;
}

/* NEW badges (2026-10-30): when a completed Top-10 list replaces the
 * last shown one, names that weren't in the previous list carry a
 * NEW pill until the next completed list lands. The first-ever list
 * gets no badges — everything would be "new". */
var SCAN_TOP_KEY = 'sr_scan_top_v1';
var SCAN_NEW_KEY = 'sr_scan_new_v1';
function scanNewList(ixKey) {
  var nv = lsGet(SCAN_NEW_KEY, null);
  return (nv && nv[ixKey]) || [];
}
function scanNewPill(ixKey, t) {
  return scanNewList(ixKey).indexOf(t) !== -1 ? ' <span class="scan-new">NEW</span>' : '';
}
function scanUpdateNewBadges(results, force) {
  if (!results) return;
  var today = scanTodayKey();
  var top = lsGet(SCAN_TOP_KEY, null);
  if (!force && top && top.date === today) return; // already noted today's first list
  var hadPrev = !!(top && SCAN_IDXS.some(function (ix) { return (top[ix.key] || []).length; }));
  var newIn = {}, newTop = { date: today };
  SCAN_IDXS.forEach(function (ixDef) {
    var ix = ixDef.key;
    newIn[ix] = []; newTop[ix] = [];
    var prev = (top && top[ix]) || [];
    (results[ix] || []).forEach(function (r) {
      newTop[ix].push(r.t);
      if (hadPrev && prev.indexOf(r.t) === -1) newIn[ix].push(r.t);
    });
  });
  newIn.date = today;
  lsSet(SCAN_NEW_KEY, newIn);
  lsSet(SCAN_TOP_KEY, newTop);
}

/* Multi-index membership (2026-11-08): indexes overlap -- the
 * Russell 3000 contains nearly every Russell 2000 and S&P 500 name --
 * so a stored record keeps the SET of indexes it belongs to (ixs).
 * ix remains the most recent writer for legacy readers; membership
 * questions go through scanRecIx. Without this, persisting the
 * Russell 3000 dataset would have relabeled ~2,400 shared tickers
 * and emptied the other two indexes' screener results. */
function scanRecIx(rec, key) {
  return !!rec && (rec.ix === key || !!(rec.ixs && rec.ixs.indexOf(key) !== -1));
}
function scanPersistIdx(ixKey, merged) {
  var ds = getScanData() || { recs: {}, asOf: null, lastRefreshDay: null, lastRefreshCount: 0 };
  Object.keys(merged).forEach(function (t) {
    var r = merged[t];
    var prev = ds.recs[t];
    var ixs = (prev && prev.ixs) ? prev.ixs.slice() : (prev && prev.ix ? [prev.ix] : []);
    if (ixs.indexOf(ixKey) === -1) ixs.push(ixKey);
    ds.recs[t] = { name: r.name, ix: ixKey, ixs: ixs, forwardPE: r.forwardPE, peg: r.peg, epsGrowthNextY: r.epsGrowthNextY,
      price: r.price, marketCap: r.marketCap, grossMargin: r.grossMargin, profitMargin: r.profitMargin,
      debtEq: r.debtEq, currentRatio: r.currentRatio, pctBelowHigh: r.pctBelowHigh, beta: r.beta,
      divYield: r.divYield, industry: r.industry, epsGrowthTTM: r.epsGrowthTTM,
      cagr: isNum(r.cagr) ? r.cagr : (prev && isNum(prev.cagr) ? prev.cagr : null),
      cliffSev: isNum(r.cliffSev) ? r.cliffSev : (prev && isNum(prev.cliffSev) ? prev.cliffSev : null) };
  });
  if (ixKey === 'spx') ds.asOf = scanTodayKey();
  setScanData(ds);
}

/* One-time backfill (2026-10-30): scanPersistIdx dropped divYield from
 * stored records, so datasets built before the fix carry no yields and
 * the screener's dividend filter can only return the "not in the data
 * yet" notice. Fill yields in from the hosted snapshot (same tickers)
 * once, on a launch where the dataset is still missing them; scans
 * keep the field from here on. */
var DY_BACKFILL_KEY = 'sr_dy_backfill_v1';
var SECTOR_BACKFILL_KEY = 'sr_sector_backfill_v1';
async function sectorBackfill() {
  if (lsGet(SECTOR_BACKFILL_KEY, null)) return;
  var ds = getScanData();
  if (!ds || !ds.recs) return;
  var tickers = Object.keys(ds.recs);
  if (!tickers.length) return;
  var have = tickers.filter(function (t) { return !!ds.recs[t].industry; }).length;
  if (have > tickers.length * 0.5) { lsSet(SECTOR_BACKFILL_KEY, 1); return; }
  try {
    var resp = await fetch('scan-data.json?cb=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) return;
    var snap = await resp.json();
    if (!snap || !snap.recs) return;
    var filled = 0;
    tickers.forEach(function (t) {
      if (!ds.recs[t].industry && snap.recs[t] && snap.recs[t].industry) {
        ds.recs[t].industry = snap.recs[t].industry;
        filled++;
      }
    });
    if (filled > 0) {
      setScanData(ds);
      lsSet(SECTOR_BACKFILL_KEY, 1);
      if (document.querySelector('#tool-scr.active')) runScreener();
    }
  } catch (e) {}
}
async function dyBackfill() {
  if (lsGet(DY_BACKFILL_KEY, null)) return;
  var ds = getScanData();
  if (!ds || !ds.recs) return;
  var tickers = Object.keys(ds.recs);
  if (!tickers.length) return;
  var have = tickers.filter(function (t) { return isNum(ds.recs[t].divYield); }).length;
  if (have > tickers.length * 0.1) { lsSet(DY_BACKFILL_KEY, 1); return; }
  try {
    var resp = await fetch('scan-data.json?cb=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) return;
    var snap = await resp.json();
    if (!snap || !snap.recs) return;
    var filled = 0;
    tickers.forEach(function (t) {
      if (!isNum(ds.recs[t].divYield) && snap.recs[t] && isNum(snap.recs[t].divYield)) {
        ds.recs[t].divYield = snap.recs[t].divYield;
        filled++;
      }
    });
    if (filled > 0) {
      setScanData(ds);
      lsSet(DY_BACKFILL_KEY, 1);
      if (document.querySelector('#tool-scr.active')) runScreener();
    }
  } catch (e) {}
}

/* One Finviz quote page -> a scan-shaped record (same fields the
 * screener merge produces). Missing fields keep the stored values. */
function scanRecordFromQuote(html, prev) {
  var d = { ticker: '', sources: [], errors: [] };
  try { fillFromFinviz(d, html); } catch (e) { return null; }
  var rec = { name: d.companyName || (prev && prev.name) || '', ix: prev && prev.ix, ixs: prev && prev.ixs };
  rec.industry = prev ? prev.industry : null;
  ['forwardPE', 'peg', 'price', 'marketCap', 'grossMargin', 'profitMargin', 'debtEq', 'beta', 'currentRatio', 'pctBelowHigh', 'divYield', 'epsGrowthTTM'].forEach(function (k) {
    rec[k] = isNum(d[k]) ? d[k] : (prev ? prev[k] : null);
  });
  if (isNum(d.epsNextY) && isNum(d.epsThisY) && d.epsThisY > 0) rec.epsGrowthNextY = (d.epsNextY / d.epsThisY - 1) * 100;
  else rec.epsGrowthNextY = prev ? prev.epsGrowthNextY : null;
  rec.cagr = prev && isNum(prev.cagr) ? prev.cagr : null;
  return rec;
}

function scanBucketsFromData(ds) {
  var byIx = {};
  SCAN_IDXS.forEach(function (ix) { byIx[ix.key] = { merged: {} }; });
  Object.keys(ds.recs).forEach(function (t) {
    var r = ds.recs[t];
    SCAN_IDXS.forEach(function (ix) { if (scanRecIx(r, ix.key)) byIx[ix.key].merged[t] = r; });
  });
  return byIx;
}
function scanRankFromData(ds) {
  var byIx = scanBucketsFromData(ds);
  var out = {};
  SCAN_IDXS.forEach(function (ix) { out[ix.key] = scanFinalizeIdx(byIx[ix.key]); });
  return out;
}

function scanShowDataResults(ds, refreshed) {
  var today = scanDayKey();
  var s = getScan();
  if (!s || s.date !== today) s = scanFreshState();
  s.results = scanRankFromData(ds);
  try { scanUpdateNewBadges(s.results, false); } catch (e) { try { scanDiag('badges failed: ' + (e && e.message)); } catch (e2) {} }
  s.done = true;
  s.partial = false;
  s.fromData = true;
  s.dataAsOf = ds.asOf;
  s.refreshed = refreshed;
  s.rulesV = SCAN_RULES_V;
  s.checked = false; // preliminary ranking only -- the deep-dive below decides what may be shown
  s.resultsGen = (s.resultsGen || 0) + 1;
  SCAN_IDXS.forEach(function (ix) {
    var n = Object.keys(ds.recs).filter(function (t) { return scanRecIx(ds.recs[t], ix.key); }).length;
    s.idx[ix.key].scored = n;
    // Stored rows for this index mean its list renders; leaving the
    // fresh-day started=false in place would swap in the on-demand
    // "Scan Russell" button instead of the stored Russell list.
    if (n > 0) s.idx[ix.key].started = true;
  });
  setScan(s);
  renderScanCard();
  // Top-25 full-overlay pass over the stored records (clones); the
  // day cache makes repeat calls network-free.
  scanEnrichTop(scanFullFromData(ds));
}

var scanRefreshing = false, scanRefreshStartedAt = 0, scanRekickAt = 0;
async function scanRefreshReporters() {
  var ds = getScanData();
  if (!ds || scanRefreshing) return;
  var today = scanDayKey();
  if (ds.lastRefreshDay === today) { scanShowDataResults(ds, ds.lastRefreshCount || 0); return; }
  scanRefreshing = true;
  scanRefreshStartedAt = Date.now();
  scanShowDataResults(ds, null); // stored lists instantly; counts update when the refresh lands
  try {
    // Earnings calendar for the days since the last refresh (plus a
    // one-day overlap: evening reporters update Finviz overnight),
    // capped at 10 days back.
    var startMs = Date.parse((ds.lastRefreshDay || ds.asOf) + 'T12:00:00') - 86400000;
    var todayMs = Date.parse(today + 'T12:00:00');
    var reporters = {};
    for (var ms = startMs; ms <= todayMs; ms += 86400000) {
      if ((todayMs - ms) / 86400000 > 10) continue;
      var iso = pfKeyToISO(pfDkey(new Date(ms)));
      try {
        var cal = await relayJSON('https://api.nasdaq.com/api/calendar/earnings?date=' + iso);
        var rows = (cal && cal.data && cal.data.rows) || [];
        rows.forEach(function (r) { if (r.symbol && ds.recs[r.symbol]) reporters[r.symbol] = 1; });
      } catch (e) {}
    }
    var list = Object.keys(reporters);
    var updated = 0;
    for (var i = 0; i < list.length; i += 2) {
      var batch = list.slice(i, i + 2);
      await Promise.all(batch.map(async function (t) {
        try {
          var html = await relayFetch('https://finviz.com/quote.ashx?t=' + encodeURIComponent(t), { timeout: 20000 });
          var rec = scanRecordFromQuote(html, ds.recs[t]);
          if (rec) { ds.recs[t] = rec; updated++; }
        } catch (e) {}
      }));
      if (i + 2 < list.length) await new Promise(function (r) { setTimeout(r, 300); });
    }
    ds.lastRefreshDay = today;
    ds.lastRefreshCount = updated;
    setScanData(ds);
    scanShowDataResults(ds, updated);
  } catch (e) {
    scanShowDataResults(ds, 0);
  }
  scanRefreshing = false;
}

/* Bootstrap snapshot: a pre-built dataset hosted next to the app
 * (scan-data.json, public market data only) so a cold start never has
 * to grind through 375 screener pages -- the exact grind that made
 * the scan feel like it would never stop throttling. Used only when
 * this device has no stored dataset of its own; once it does, the
 * on-device machinery owns everything. */
var scanBootstrapping = false;
/* Diagnostic trail for the scan bootstrap: the harness version
 * works, but on Justin's phone the snapshot rescue kept not firing
 * (2026-10-29) with no visibility into which step failed. The last
 * few events persist on-device and the newest prints on the scan
 * card, so a screenshot carries the evidence. */
function scanDiag(msg) {
  try {
    var a = lsGet('sr_scan_diag', []);
    a.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    lsSet('sr_scan_diag', a.slice(-6));
  } catch (e) {}
}
async function scanBootstrapFromHosted() {
  if (scanBootstrapping) { scanDiag('bootstrap skipped: already running'); return; }
  if (getScanData()) { scanDiag('bootstrap: dataset exists, fresh scan'); var s0 = scanFreshState(); setScan(s0); renderScanCard(); scanPump(); return; }
  scanBootstrapping = true;
  var s = scanFreshState();
  setScan(s);
  renderScanCard();
  try {
    var resp = await fetch('scan-data.json?cb=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) {
      scanDiag('snapshot fetch failed: HTTP ' + resp.status);
    } else {
      var snap = await resp.json();
      var n = (snap && snap.recs) ? Object.keys(snap.recs).length : 0;
      var ageDays = snap && snap.asOf ? (Date.parse(scanTodayKey() + 'T12:00:00') - Date.parse(snap.asOf + 'T12:00:00')) / 86400000 : -1;
      if (n > 400 && ageDays >= 0 && ageDays <= 10) {
        setScanData({ recs: snap.recs, asOf: snap.asOf, lastRefreshDay: null, lastRefreshCount: 0 });
        scanBootstrapping = false;
        scanDiag('snapshot loaded: ' + n + ' recs, asOf ' + snap.asOf);
        scanRefreshReporters();
        return;
      }
      scanDiag('snapshot rejected: recs=' + n + ' ageDays=' + ageDays);
    }
  } catch (e) {
    scanDiag('snapshot fetch error: ' + (e && e.message ? e.message : String(e)));
  }
  scanBootstrapping = false;
  scanPump();
}

/* ---------- shared scan adoption (2026-11-01) ----------
 * The Worker runs the full scan centrally (chunked cron, same
 * scoring code as this app) and publishes finished results. A phone
 * that finds a fresh published pass adopts it wholesale -- dataset,
 * Top-10 lists, NEW badges -- so a stock's Score is identical for
 * everyone instead of depending on when each phone last scanned.
 * Anything missing or stale leaves the on-device scan untouched. */
var scanSharedBusy = false;
var scanSharedAt = 0; // last adoption attempt, this session
async function scanFetchShared(ixKey, maxAgeMs) {
  try {
    var resp = await fetch(SCAN_SHARED_URL + '?ix=' + ixKey + '&cb=' + Date.now(),
      { cache: 'no-store', signal: AbortSignal.timeout(9000) });
    if (!resp.ok) return null;
    var p = await resp.json();
    if (!p || !p.asOf || !p.recs || !Array.isArray(p.top)) return null;
    /* Adoption's window is 48h: never adopt a pass as today's once
     * it is older than that. Callers that legitimately show the
     * last completed scan under its own date (the onboarding proof
     * screen on a weekend) pass a wider window explicitly. */
    if (Date.now() - Date.parse(p.asOf) > (maxAgeMs || 48 * 3600 * 1000)) return null; // stale
    var n = Object.keys(p.recs).length;
    if (n < (ixKey === 'tot' ? 4000 : ixKey === 'rut' ? 500 : 100)) return null;
    return p;
  } catch (e) { return null; }
}
async function scanAdoptShared() {
  if (scanSharedBusy) return false;
  if (Date.now() - scanSharedAt < 30 * 60 * 1000) return false; // throttle
  scanSharedBusy = true;
  scanSharedAt = Date.now();
  try {
    if (scanRunning) return false;
    var cur = getScan();
    if (cur && cur.date === scanDayKey() && (cur.done || cur.partial || cur.fromData)) return false; // today's list already settled on-device
    var spx = await scanFetchShared('spx');
    if (!spx) return false;
    var rut = await scanFetchShared('rut');
    var tot = await scanFetchShared('tot');
    var asOfDay = pfKeyToISO(pfDkey(new Date(spx.asOf)));
    if (asOfDay !== scanDayKey()) {
      // Yesterday's pass: refresh the stored dataset only (if newer),
      // then let the usual on-device day flow rank today from it.
      var ds0 = getScanData();
      if (!ds0 || !ds0.asOf || ds0.asOf < asOfDay) {
        scanPersistIdx('spx', spx.recs);
        if (rut) scanPersistIdx('rut', rut.recs);
        if (tot) scanPersistIdx('tot', tot.recs);
        var ds1 = getScanData();
        if (ds1) { ds1.asOf = asOfDay; setScanData(ds1); }
        /* The checked-score map must land on this branch too
         * (2026-11-21): it used to be written only when today's
         * pass was adopted, so on every ordinary morning the
         * screener missed deep-checked scores the server had
         * already published (TIGR: checked 69, screener showed
         * its ~90 thin-record quick score). Merge over any stored
         * map -- the payloads are the fresher source per ticker. */
        var yMap = {};
        var prevMap = lsGet(SCAN_SCORES_KEY, null);
        if (prevMap && prevMap.map) Object.keys(prevMap.map).forEach(function (t) { yMap[t] = prevMap.map[t]; });
        [spx, rut, tot].forEach(function (p) { if (p && p.checked) Object.keys(p.checked).forEach(function (t) { yMap[t] = p.checked[t]; }); });
        if (Object.keys(yMap).length) { try { lsSet(SCAN_SCORES_KEY, { date: asOfDay, map: yMap }); } catch (e) {} }
        return 'data';
      }
      return false;
    }
    var s = scanFreshState();
    s.done = true;
    s.shared = true;
    s.sharedAsOf = spx.asOf;
    [rut, tot].forEach(function (p) { if (p && Date.parse(p.asOf) > Date.parse(s.sharedAsOf)) s.sharedAsOf = p.asOf; });
    s.results = { spx: spx.top, rut: rut ? rut.top : [], tot: tot ? tot.top : [] };
    var counts = { spx: 0, rut: 0, tot: 0 };
    [spx, rut, tot].forEach(function (p) {
      if (!p) return;
      Object.keys(p.recs).forEach(function (t) { if (p.recs[t].ix) counts[p.recs[t].ix] = (counts[p.recs[t].ix] || 0) + 1; });
    });
    s.idx.spx.started = true;
    s.idx.spx.scored = counts.spx;
    if (rut) { s.idx.rut.started = true; s.idx.rut.scored = counts.rut; }
    else { s.idx.rut = scanFreshIdx(false); }
    if (tot) { s.idx.tot.started = true; s.idx.tot.scored = counts.tot; }
    else { s.idx.tot = scanFreshIdx(false); }
    setScan(s);
    scanPersistIdx('spx', spx.recs);
    if (rut) scanPersistIdx('rut', rut.recs);
    if (tot) scanPersistIdx('tot', tot.recs);
    scanUpdateNewBadges(s.results);
    s.checked = true;
    setScan(s);
    scanSaveChecked(s.date, s.results, counts);
    var scMap = {};
    [spx, rut, tot].forEach(function (p) { if (p && p.checked) Object.keys(p.checked).forEach(function (t) { scMap[t] = p.checked[t]; }); });
    if (Object.keys(scMap).length) { try { lsSet(SCAN_SCORES_KEY, { date: s.date, map: scMap }); } catch (e) {} }
    scanDiag('shared scan adopted: spx ' + spx.top.length + ' rows, asOf ' + spx.asOf);
    renderScanCard();
    return true;
  } catch (e) { return false; }
  finally { scanSharedBusy = false; }
}

function scanRestart() {
  if (getScanData()) { setScan(scanFreshState()); renderScanCard(); scanPump(); return; }
  scanBootstrapFromHosted();
}

function maybeStartScan() {
  var existing = getScan();
  /* Hold rule (Justin's call, 2026-11-22): until today's shared pass
   * is adopted, the card shows the last checked lists -- the phone no
   * longer rebuilds its own morning list over the top of them. The
   * on-device rebuild below survives only as a fallback for when the
   * snapshot is missing or older than the previous trading day (a
   * shared pass that never came). Adoption still runs, so today's
   * lists land the moment they're published. */
  var snapHold = scanGetChecked();
  if (snapHold && snapHold.date && snapHold.date >= scanPrevTradingDay(scanDayKey())) {
    scanAdoptShared().then(function (a) { if (a === true) renderScanCard(); });
    renderScanCard();
    return;
  }
  // Settled on-device (dataset) lists get two rescue checks before
  // they are simply re-shown: (1) a list computed under older ranking
  // rules (rules stamp mismatch) is recomputed from the dataset, and
  // (2) a morning refresh that never landed (footer stuck on
  // "refreshing…") is re-run, so the top-25 deep-dive it kicks off
  // gets another chance instead of the preliminary list sitting all
  // day. A refresh inside its first minutes counts as running; past
  // that it is treated as stuck and released. (2026-11-09: a pre-gates
  // list sat on Justin's phone all day with SNDK #1 at 98, unchecked.)
  if (existing && existing.date === scanDayKey() && existing.fromData) {
    var dsFix = getScanData();
    if (dsFix && existing.rulesV !== SCAN_RULES_V) { scanRefreshReporters(); return; }
    if (dsFix && existing.refreshed === null && Date.now() - scanRekickAt > 10 * 60 * 1000) {
      if (!scanRefreshing || Date.now() - scanRefreshStartedAt > 3 * 60 * 1000) {
        scanRekickAt = Date.now();
        scanRefreshing = false;
        scanRefreshReporters();
        return;
      }
    }
    if (dsFix && existing.checked === false && !scanEnriching && Date.now() - scanRekickAt > 10 * 60 * 1000) {
      // The reporters refresh landed but the deep-dive never did
      // (app closed mid-pass): give the checks another run, or the
      // card sits on the last checked list all day.
      scanRekickAt = Date.now();
      scanEnrichTop(scanFullFromData(dsFix));
      return;
    }
  }
  if (!(existing && existing.date === scanDayKey() && (existing.done || existing.partial || existing.fromData))) {
    scanAdoptShared().then(function (adopted) {
      if (adopted === true) { renderScanCard(); return; }
      if (adopted === 'data') { scanRefreshReporters(); return; }
      maybeStartScanCore();
    });
    return;
  }
  maybeStartScanCore();
}

function maybeStartScanCore() {
  var s = getScan();
  var today = scanDayKey();
  if (s && s.date === today) {
    // No stored dataset yet but a hosted snapshot exists: it is at
    // least as current as any in-progress grind, so load it instead
    // of making the phone finish a 375-page scan even once.
    if (!s.fromData && !getScanData()) { scanBootstrapFromHosted(); return; }
    renderScanCard();
    if (!s.done && !s.partial && !s.fromData) scanPump();
    return;
  }
  var ds = getScanData();
  if (ds && ds.asOf) {
    var ageDays = (Date.parse(today + 'T12:00:00') - Date.parse(ds.asOf + 'T12:00:00')) / 86400000;
    if (ageDays < 7) { scanRefreshReporters(); return; }
  }
  scanBootstrapFromHosted();
}

/* Pill color as a smooth ramp instead of the three hard buckets, so a
 * 44 and a 45 look nearly identical (Justin's call, 2026-10-31): red at
 * 30, the app's gold at 50 (Justin's middle tier, 2026-10-31: the
 * middle of the scale gets the color between green and red), green
 * at 70, clamped outside. */
function scoreRgb(score) {
  if (!isNum(score)) return null;
  var stops = [[30, [255, 90, 77]], [50, [248, 199, 61]], [70, [47, 191, 107]]];
  if (score <= stops[0][0]) return stops[0][1];
  if (score >= stops[2][0]) return stops[2][1];
  var a = score < 50 ? stops[0] : stops[1], b = score < 50 ? stops[1] : stops[2];
  var t = (score - a[0]) / (b[0] - a[0]);
  return a[1].map(function (v, i) { return Math.round(v + (b[1][i] - v) * t); });
}
function scanScoreStyle(score) {
  var c = scoreRgb(score);
  if (!c) return '';
  return ' style=' + String.fromCharCode(34) + 'color:rgb(' + c.join(',') + ');border-color:rgba(' + c.join(',') + ',.45)' + String.fromCharCode(34);
}
/* Score bars wear the same scale as the score numbers (Justin's
 * pick, 2026-11-19): red at the low end, gold in the middle, green
 * at the top. Risk bars flip it — low risk is the green end. */
function scoreBarBg(score) {
  var c = scoreRgb(score);
  return c ? 'background:rgb(' + c.join(',') + ');' : '';
}

/* Justin's layout call (2026-11-08): the Total Market list leads the
 * scan card; the S&P 500 and Russell 2000 lists sit inside one
 * discreet dropdown, collapsed by default. scanIxOpen survives the
 * card's re-renders within the session. */
var scanIxOpen = false;
/* The three lists as swipeable pages (Justin's call, 2026-11-22:
 * no dropdown -- swipe sideways to move between the lists). Native
 * scroll-snap does the paging; the dots follow the scroll position
 * and can be tapped to jump. Page order: Total Market first (the
 * card's standing lead), then S&P 500, then Russell 2000. */
var SCAN_PAGE_ORDER = ['tot', 'spx', 'rut'];
function scanPagerHtml(secs) {
  var any = SCAN_PAGE_ORDER.some(function (k) { return secs[k]; });
  if (!any) return '';
  var pages = SCAN_PAGE_ORDER.map(function (k) {
    return '<div class="scan-page" data-scan-page="' + k + '">' + (secs[k] || '') + '</div>';
  }).join('');
  var dots = SCAN_PAGE_ORDER.map(function (k, i) {
    var ix = SCAN_IDXS.filter(function (x) { return x.key === k; })[0];
    return '<button type="button" class="scan-dot' + (i === 0 ? ' on' : '') + '" data-scan-dot="' + i + '" aria-label="' + esc(ix ? ix.label : k) + '"></button>';
  }).join('');
  return '<div class="scan-pager">' + pages + '</div><div class="scan-dots">' + dots + '</div>';
}
function wireScanPager(box) {
  var pager = box.querySelector('.scan-pager');
  if (!pager) return;
  var dots = box.querySelectorAll('[data-scan-dot]');
  var raf = 0;
  pager.addEventListener('scroll', function () {
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      var w = pager.clientWidth || 1;
      var i = Math.max(0, Math.min(SCAN_PAGE_ORDER.length - 1, Math.round(pager.scrollLeft / w)));
      dots.forEach(function (d, j) { d.classList.toggle('on', j === i); });
    });
  }, { passive: true });
  dots.forEach(function (d) {
    d.addEventListener('click', function () {
      var i = parseInt(d.getAttribute('data-scan-dot'), 10) || 0;
      pager.scrollTo({ left: i * pager.clientWidth, behavior: 'smooth' });
    });
  });
}

/* Index-name popovers (Justin's ask, 2026-11-14): tapping an index
 * name in a scan section header opens a small bubble explaining what
 * the index is -- deliberately NOT an info-dot. Tapping anywhere else
 * fades it away quickly. One shared bubble element, positioned from
 * the tapped label's rect. */
var IX_POP_TEXT = {
  spx: 'The 500 biggest US companies. When people say \u201cthe market was up today,\u201d this is usually the list they mean.',
  rut: '2,000 smaller US companies. They can grow faster than the giants, but their prices swing harder.',
  tot: 'Every US stock the app can score \u2014 thousands of companies, big and small. The other two lists both live inside this one.'
};
function ixNameHtml(ix) {
  return '<span class="scan-ixname" data-ixpop="' + ix.key + '" tabindex="0" role="button" aria-haspopup="true">' + esc(ix.label) + '</span>';
}
var ixPopEl = null, ixPopKey = null, ixPopAnim = null, ixPopShownAt = 0;
function ixPopEnsure() {
  if (ixPopEl) return ixPopEl;
  var el = document.createElement('div');
  el.id = 'ix-pop';
  el.innerHTML = '<span class="ix-pop-caret"></span><span class="ix-pop-txt"></span>';
  document.body.appendChild(el);
  ixPopEl = el;
  return el;
}
function ixPopHide() {
  if (!ixPopEl || !ixPopKey) return;
  ixPopKey = null;
  var el = ixPopEl;
  if (ixPopAnim) { try { ixPopAnim.cancel(); } catch (e) {} ixPopAnim = null; }
  ixPopAnim = el.animate([
    { opacity: 1, transform: 'translateY(0) scale(1)' },
    { opacity: 0, transform: 'translateY(2px) scale(.98)' }
  ], { duration: 150, easing: 'ease-in', fill: 'forwards' });
  ixPopAnim.onfinish = function () { el.style.display = 'none'; };
}
function ixPopShow(key, anchor) {
  var txt = IX_POP_TEXT[key];
  if (!txt) return;
  var el = ixPopEnsure();
  if (ixPopAnim) { try { ixPopAnim.cancel(); } catch (e) {} ixPopAnim = null; }
  el.querySelector('.ix-pop-txt').textContent = txt;
  var w = Math.min(272, window.innerWidth - 24);
  el.style.width = w + 'px';
  el.style.display = 'block';
  var r = anchor.getBoundingClientRect();
  var left = Math.max(12, Math.min(r.left, window.innerWidth - 12 - w));
  el.style.left = left + 'px';
  /* Flip on edge (dropdown rule): if the bubble would run past the
   * bottom of the screen, it opens upward instead, caret flipped. */
  var bh = el.offsetHeight;
  var flip = (r.bottom + 9 + bh > window.innerHeight - 8) && (r.top - 9 - bh >= 8);
  el.style.top = (flip ? (r.top - 9 - bh) : (r.bottom + 9)) + 'px';
  el.classList.toggle('ix-pop-up', flip);
  var cx = Math.max(18, Math.min(r.left + r.width / 2 - left, w - 18));
  el.querySelector('.ix-pop-caret').style.left = (cx - 5) + 'px';
  el.style.transformOrigin = cx + (flip ? 'px 100%' : 'px 0');
  ixPopKey = key;
  ixPopShownAt = Date.now();
  ixPopAnim = el.animate([
    { opacity: 0, transform: 'translateY(3px) scale(.97)' },
    { opacity: 1, transform: 'translateY(0) scale(1)' }
  ], { duration: 150, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' });
}
/* About clamp toggle (2026-11-18 redesign): the scorecard About text
 * shows 3 lines with a More/Less button when it's long. */
document.addEventListener('click', function (e) {
  var b = e.target && e.target.closest ? e.target.closest('[data-about-toggle]') : null;
  if (!b) return;
  var ab = document.getElementById('sc-about');
  if (!ab) return;
  var open = ab.classList.toggle('clamp') === false;
  b.textContent = open ? 'Show less' : 'Read more';
  b.setAttribute('aria-expanded', open ? 'true' : 'false');
});
document.addEventListener('click', function (e) {
  var t = e.target && e.target.closest ? e.target.closest('[data-ixpop]') : null;
  if (!t) return;
  var key = t.getAttribute('data-ixpop');
  if (ixPopKey === key) ixPopHide(); else ixPopShow(key, t);
});
/* Keyboard for the bubbles + Escape discipline (dropdown rule):
 * Enter/Space on a focused index name toggles its bubble; Escape
 * closes the bubble, or any open \u24d8 explainer. */
document.addEventListener('keydown', function (e) {
  /* Cmd/Ctrl+K jumps straight to the stock search (2026-11-24,
   * from Caleb's polish list: the command-menu idea, sized for a
   * single-purpose app -- search IS the command line here). */
  if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    try {
      switchTab('scorecard');
      var si = $('search-input');
      if (si) { si.focus(); si.select(); }
    } catch (err) {}
    return;
  }
  if (e.key === 'Escape') {
    if (ixPopKey) { ixPopHide(); return; }
    document.querySelectorAll('.info-text.open').forEach(function (txt) { setInfoOpen(txt, false); });
    return;
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  var t = e.target && e.target.closest ? e.target.closest('[data-ixpop]') : null;
  if (!t) return;
  e.preventDefault();
  var key = t.getAttribute('data-ixpop');
  if (ixPopKey === key) ixPopHide(); else ixPopShow(key, t);
});
document.addEventListener('pointerdown', function (e) {
  if (!ixPopKey) return;
  if (e.target && e.target.closest && (e.target.closest('[data-ixpop]') || e.target.closest('#ix-pop'))) return;
  ixPopHide();
}, true);
/* Same dismissal on click, capture phase: pointerdown covers real
 * taps, this guarantees cleanup for any click path that navigates
 * (a row tap switches tabs; the bubble must not follow). */
document.addEventListener('click', function (e) {
  if (!ixPopKey) return;
  if (e.target && e.target.closest && (e.target.closest('[data-ixpop]') || e.target.closest('#ix-pop'))) return;
  ixPopHide();
}, true);
/* Scroll dismisses too (the bubble would detach from its label) --
 * but ignore scrolls in the first moments after opening: a tap can
 * queue a settle scroll that must not kill the bubble it just opened. */
document.addEventListener('scroll', function () {
  if (ixPopKey && Date.now() - ixPopShownAt > 350) ixPopHide();
}, true);

/* The card must never vanish silently (2026-11-16): any throw
 * while building it paints a plain fallback that names the error,
 * so a failure is visible and reportable instead of an empty slot. */
function renderScanCard() {
  var box = $('scan-card');
  if (!box) return;
  try { renderScanCardInner(); }
  catch (e) {
    try { scanDiag('renderScanCard failed: ' + (e && e.message)); } catch (e2) {}
    box.innerHTML = '<div class="card scan-card"><div class="scan-h">Top value + low risk today</div>' +
      '<div class="status">Today\'s list hit a snag while building itself — the rest of the app is fine. If this stays here, send me a screenshot of this card.</div>' +
      '<div class="fineprint">' + esc(String((e && e.message) || e || 'unknown error')) + '</div></div>';
  }
}
function renderScanCardInner() {
  var box = $('scan-card');
  if (!box) return;
  var s = getScan();
  /* The last completed list, ranked from the stored dataset. Justin's
   * rule (2026-10-30): a list that was shown before is never taken
   * away while a new scan loads -- it stays on screen, even if it is
   * from yesterday, until the new stocks have actually landed. */
  var prevListsHtml = function () {
    var snap = scanGetChecked();
    if (!snap) return '';
    var out = '<div class="fineprint" style="margin:2px 0 8px">Last checked list \u00b7 ' + esc(snap.date || 'an earlier scan') + '</div>';
    var secs = {};
    SCAN_IDXS.forEach(function (ix) {
      var rows = snap.results[ix.key] || [];
      var n = snap.scored ? snap.scored[ix.key] : null;
      if (!rows.length && !isNum(n)) return;
      var out0 = out; out = '';
      out += '<div class="scan-group">' + ixNameHtml(ix) + (isNum(n) ? ' <span class="scan-count">' + n + ' stocks scored' + (scanNewList(ix.key).length ? ' \u00b7 ' + scanNewList(ix.key).length + ' new' : '') + '</span>' : '') + '</div>';
      if (!rows.length) { out += '<div class="status">No scored stocks came back.</div>'; }
      rows.forEach(function (row, i) {
        out += '<button type="button" class="scan-row" data-scan-research="' + esc(row.t) + '">' +
          '<span class="scan-rank">' + (i + 1) + '</span>' +
          logoTile(row.t, 'sm') + '<span class="scan-id"><span class="scan-tline"><b>' + esc(row.t) + '</b>' + scanNewPill(ix.key, row.t) + (isNum(row.sev) && row.sev >= 0.5 ? ' <span class="scan-cyc">Cyclical</span>' : '') + (row.partial ? ' <span class="scan-cyc partial">partial</span>' : '') + '</span><span class="scan-sub"><span class="scan-nm">' + esc(row.name) + '</span></span><span class="scan-cagr-line">' + (isNum(row.cagr) ? 'CAGR ' + (row.cagr >= 0 ? '+' : '') + fmtNum(row.cagr, 0) + '%/yr' : 'CAGR \u2014') + '</span></span>' +
          '<span class="scan-px">' + (isNum(row.price) ? fmtMoney(row.price) : '\u2014') + '</span>' +
          '<span class="scan-score"' + scanScoreStyle(row.score) + '>' + row.score + '</span></button>';
      });
      secs[ix.key] = out; out = out0;
    });
    return out + scanPagerHtml(secs);
  };
  if (!s || s.date !== scanDayKey()) {
    var prev0 = prevListsHtml();
    box.innerHTML = '<div class="card scan-card"><div class="scan-h">Top value + low risk today' + infoDot('scanscore') + '</div>' + infoText('scanscore') +
      (prev0 || '<div class="status">Preparing today\'s scan\u2026</div>') + '</div>';
    box.querySelectorAll('[data-scan-research]').forEach(function (b) {
      b.addEventListener('click', function () {
        var T = b.getAttribute('data-scan-research');
        navPush();
        switchTab('scorecard');
        $('search-input').value = T;
        runSearch(T);
      });
    });
    wireScanPager(box);
    return;
  }
  var snapC = scanGetChecked();
  var pendingGate = !!(s.done && s.results && s.checked === false);
  /* No date in the header (Justin's call, 2026-11-19: it showed twice).
   * Fresh list: the title's "today" is the date. Held list: the
   * "Last checked list · <date>" line below says it once. */
  var html = '<div class="card scan-card"><div class="scan-h">Top value + low risk today' + infoDot('scanscore') + '</div>' + infoText('scanscore');
  var listsHtml = function () {
    var out = '';
    var secs = {};
    SCAN_IDXS.forEach(function (ix) {
      var rows = (s.results && s.results[ix.key]) || [];
      var z = s.idx[ix.key] || scanFreshIdx(false);
      var out0 = out; out = '';
      if (z.started === false) {
        out += '<div class="scan-group">' + ixNameHtml(ix) + '</div>';
        if (ix.key === 'rut') {
          out += '<div class="fineprint" style="margin:0 0 8px">Scanned on demand, so the daily scan stays fast.</div>' +
            '<button type="button" class="btn-ghost" id="scan-start-rut">Scan Russell 2000</button>';
        } else {
          // No on-device crawl for this index; it arrives with the
          // shared daily scan.
          out += '<div class="fineprint" style="margin:0 0 8px">Runs in the shared daily scan.</div>';
        }
        secs[ix.key] = out; out = out0;
        return;
      }
      var newCt = scanNewList(ix.key).length;
      var countTxt = isNum(z.scored) ? z.scored + ' stocks scored' + (newCt ? ' \u00b7 ' + newCt + ' new' : '') : '';
      out += '<div class="scan-group">' + ixNameHtml(ix) + (countTxt ? ' <span class="scan-count">' + countTxt + '</span>' : '') + '</div>';
      if (!rows.length) { out += '<div class="status">No scored stocks came back.</div>'; }
      rows.forEach(function (row, i) {
        out += '<button type="button" class="scan-row" data-scan-research="' + esc(row.t) + '">' +
          '<span class="scan-rank">' + (i + 1) + '</span>' +
          logoTile(row.t, 'sm') + '<span class="scan-id"><span class="scan-tline"><b>' + esc(row.t) + '</b>' + scanNewPill(ix.key, row.t) + (isNum(row.sev) && row.sev >= 0.5 ? ' <span class="scan-cyc">Cyclical</span>' : '') + (row.partial ? ' <span class="scan-cyc partial">partial</span>' : '') + '</span><span class="scan-sub"><span class="scan-nm">' + esc(row.name) + '</span></span><span class="scan-cagr-line">' + (isNum(row.cagr) ? 'CAGR ' + (row.cagr >= 0 ? '+' : '') + fmtNum(row.cagr, 0) + '%/yr' : 'CAGR \u2014') + '</span></span>' +
          '<span class="scan-px">' + (isNum(row.price) ? fmtMoney(row.price) : '\u2014') + '</span>' +
          '<span class="scan-score"' + scanScoreStyle(row.score) + '>' + row.score + '</span></button>';
      });
      secs[ix.key] = out; out = out0;
    });
    return scanPagerHtml(secs);
  };
  if (pendingGate) {
    // Today's lists exist only as an unchecked preliminary ranking:
    // show the last checked list (or a checking note) until the
    // deep-dive lands -- never the prelim scores (2026-11-12).
    html += prevListsHtml();
    if (!snapC) {
      html += sklScanRowsHtml();
    }
  } else if (s.done && s.results) {
    html += listsHtml();
    /* No footer line and no Rescan (Justin's call, 2026-11-24): the
     * shared pass refreshes the list on its own once per trading
     * day, and the card just shows it. */
  } else if (s.partial && s.results) {
    var scoredSum = 0, totalSum = 0, droppedSum = 0;
    SCAN_IDXS.forEach(function (ix) {
      var z = s.idx[ix.key];
      if (z.started === false) return;
      scoredSum += z.scored || 0;
      totalSum += z.total || 0;
      droppedSum += z.dropped.length;
    });
    html += '<div class="status err">Partial scan \u2014 Finviz throttled (' + scoredSum + ' of ' + totalSum + ' stocks in). Provisional lists.</div>' +
      '<button type="button" class="btn-ghost" id="scan-resume">Resume the scan</button>';
    html += listsHtml();
  } else {
    var pages = 0, stocks = 0, pending = 0;
    SCAN_IDXS.forEach(function (ix) {
      var z = s.idx[ix.key];
      pages += z.pages; pending += z.pending.length + z.dropped.length;
      stocks += Object.keys(z.merged).length;
    });
    if (pages === 0 && pending === 0 && !scanRunning) {
      html += '<div class="status err">The scan couldn\'t reach the data source.</div><button type="button" class="btn-ghost" id="scan-retry">Retry the scan</button>';
    } else {
      var pct = (pages + pending) > 0 ? Math.round(pages / (pages + pending) * 100) : 0;
      var cooling = scanCoolUntil > Date.now();
      var rutOn = s.idx.rut && s.idx.rut.started !== false;
      html += sklScanRowsHtml() +
        '<div class="scan-bar"><i style="width:' + pct + '%"></i></div>' +
        '<button type="button" class="btn-ghost" id="scan-use-snapshot" style="margin-top:8px">Stop scan \u2014 load the ready-made S&P 500 list</button>';
    }
    html += prevListsHtml();
  }
  html += '</div>';
  box.innerHTML = html;
  var rt = $('scan-retry');
  if (rt) rt.addEventListener('click', function () { scanRestart(); });
  var rm = $('scan-resume');
  if (rm) rm.addEventListener('click', function () { scanResume(); });
  var sr2 = $('scan-start-rut');
  if (sr2) sr2.addEventListener('click', function () { scanStartIndex('rut'); });
  var su = $('scan-use-snapshot');
  if (su) su.addEventListener('click', function () {
    // Stop the grind and show the stored lists NOW. Two sources:
    // this device's own dataset (a completed scan stored one) or the
    // hosted snapshot. The first version silently returned when a
    // dataset existed -- a button that does nothing is a bug
    // (Justin's report, 2026-10-29).
    scanRunning = false;
    scanBootstrapping = false;
    scanDiag('manual snapshot load tapped');
    var card = $('scan-card');
    if (card) card.innerHTML = sklScanRowsHtml();
    if (getScanData()) { scanRefreshReporters(); return; }
    scanBootstrapFromHosted();
  });
  box.querySelectorAll('[data-scan-research]').forEach(function (b) {
    b.addEventListener('click', function () {
      var T = b.getAttribute('data-scan-research');
      navPush();
      switchTab('scorecard');
      $('search-input').value = T;
      runSearch(T);
    });
  });
  wireScanPager(box);
}

/* ---------- custom screener (over the stored scan dataset) ----------
 * Filters the records the daily scan already stored (sr_scan_data_v1)
 * with the app's own value screen fields, scored by the same
 * 60% value + 40% safety blend as the daily Top 10. Runs entirely
 * on-device against stored data — no new fetching. */
var SCR_FIELDS = ['fpe', 'peg', 'mcap', 'growth', 'cagr', 'below', 'de', 'beta', 'pm', 'cr', 'dy'];
var SCR_SAVED_KEY = 'sr_screens_v1';
function scanRecordScore(rec) {
  if (!(isNum(rec.forwardPE) && rec.forwardPE > 0)) return null;
  var s = scoreStock(rec, STD_W);
  if (!s || !isNum(s.score)) return null;
  var rk = riskScore(rec, STD_W); // no revPath on records: boom-bust sits out, same as the scan
  if (!rk || !isNum(rk.score)) return null;
  return { val: s.score, risk: rk.score, combined: Math.round(0.6 * s.score + 0.4 * (100 - rk.score)) };
}
function scrReadControls() {
  /* Russell 2000 is back in the Index select (2026-11-08): the
   * shared scan's Russell crawl now runs on StockAnalysis instead
   * of the Finviz-walled screener crawl, so the stored dataset
   * holds Russell records again and the option is real. (It was
   * removed 2026-11-07 while the Russell data never ran.) */
  var ixv = $('scr-ix').value;
  var f = { ix: (ixv === 'spx' || ixv === 'rut' || ixv === 'tot') ? ixv : 'both', sort: $('scr-sort').value, sector: $('scr-sector') ? $('scr-sector').value : 'all' };
  SCR_FIELDS.forEach(function (k) {
    var v = parseFloat($('scr-' + k).value);
    f[k] = isNum(v) ? v : null;
  });
  if (isNum(f.dy) && f.dy <= 0) f.dy = null;
  return f;
}
function scrApplyControls(f) {
  $('scr-ix').value = (f.ix === 'spx' || f.ix === 'rut' || f.ix === 'tot') ? f.ix : 'both'; // saved index screens reopen on their own index
  $('scr-sort').value = (f.sort && f.sort !== 'combined') ? f.sort : 'mcap'; // 'combined' was the pre-2026-11-21 score sort, now removed
  var ss = $('scr-sector'); if (ss) ss.value = f.sector || 'all';
  SCR_FIELDS.forEach(function (k) { $('scr-' + k).value = isNum(f[k]) ? f[k] : ''; });
}
function scrPasses(rec, f) {
  if (f.ix !== 'both' && !scanRecIx(rec, f.ix)) return false;
  if (f.sector && f.sector !== 'all' && sectorOf(rec) !== f.sector) return false;
  if (isNum(f.fpe) && !(isNum(rec.forwardPE) && rec.forwardPE <= f.fpe)) return false;
  if (isNum(f.peg) && !(isNum(rec.peg) && rec.peg <= f.peg)) return false;
  if (isNum(f.mcap) && !(isNum(rec.marketCap) && rec.marketCap >= f.mcap * 1e9)) return false;
  if (isNum(f.growth) && !(isNum(rec.epsGrowthNextY) && rec.epsGrowthNextY >= f.growth)) return false;
  if (isNum(f.cagr) && !(isNum(rec.cagr) && rec.cagr >= f.cagr)) return false;
  if (isNum(f.below) && !(isNum(rec.pctBelowHigh) && rec.pctBelowHigh >= f.below)) return false;
  if (isNum(f.de) && !(isNum(rec.debtEq) && rec.debtEq <= f.de)) return false;
  if (isNum(f.beta) && !(isNum(rec.beta) && rec.beta <= f.beta)) return false;
  if (isNum(f.pm) && !(isNum(rec.profitMargin) && rec.profitMargin >= f.pm)) return false;
  if (isNum(f.cr) && !(isNum(rec.currentRatio) && rec.currentRatio >= f.cr)) return false;
  if (isNum(f.dy) && !(isNum(rec.divYield) && rec.divYield >= f.dy)) return false;
  return true;
}
function runScreener() {
  var box = $('scr-results');
  if (!box) return;
  var ds = getScanData();
  if (!ds || !ds.recs || !Object.keys(ds.recs).length) {
    box.innerHTML = '<div class="status">No stored scan data yet \u2014 the daily scan builds it.</div>' +
      '<button type="button" class="btn-ghost" id="scr-close2" style="margin-top:8px">Back to the scan card</button>';
    var c = $('scr-close2');
    if (c) c.addEventListener('click', function () { switchTab('watchlist'); });
    return;
  }
  var ss = $('scr-sector');
  if (ss) {
    var cur = ss.value || 'all';
    var secs = {};
    Object.keys(ds.recs).forEach(function (t) { secs[sectorOf(ds.recs[t])] = true; });
    var secNames = Object.keys(secs).filter(function (x) { return x !== 'Other'; }).sort();
    if (secs.Other) secNames.push('Other');
    ss.innerHTML = '<option value="all">All sectors</option>' + secNames.map(function (x) { return '<option value="' + esc(x) + '">' + esc(x) + '</option>'; }).join('');
    ss.value = (cur === 'all' || secNames.indexOf(cur) >= 0) ? cur : 'all';
  }
  var f = scrReadControls();
  var out = [];
  var anyYield = false, anyInd = false, anyCagr = false;
  /* CAGR fallback: the deep-checked Top-10 entries carry CAGRs
   * even when the stored records don't (records only gained the
   * field with the 2026-11-15 scan), so a CAGR screen can already
   * rank the checked names. Checked snapshot first, live scan
   * state (fresher) second. */
  var cgMap = {};
  try {
    var chkSnap = lsGet(SCAN_CHECKED_KEY, null);
    if (chkSnap && chkSnap.results) Object.keys(chkSnap.results).forEach(function (k) { (chkSnap.results[k] || []).forEach(function (e) { if (e && e.t && isNum(e.cagr)) cgMap[e.t] = e.cagr; }); });
    var scanSt = getScan();
    if (scanSt && scanSt.results) Object.keys(scanSt.results).forEach(function (k) { (scanSt.results[k] || []).forEach(function (e) { if (e && e.t && isNum(e.cagr)) cgMap[e.t] = e.cagr; }); });
  } catch (e) {}
  var covN = 0;
  var checkedMap = scanCheckedScoreMap();
  Object.keys(ds.recs).forEach(function (t) {
    var rec = ds.recs[t];
    if (isNum(rec.divYield)) anyYield = true;
    if (rec.industry) anyInd = true;
    var cg = isNum(rec.cagr) ? rec.cagr : cgMap[t];
    var chk = checkedMap[t];
    if (!isNum(cg) && chk && isNum(chk.cagr)) cg = chk.cagr;
    if (isNum(cg)) { anyCagr = true; covN++; }
    var eff = isNum(cg) && cg !== rec.cagr ? Object.assign({}, rec, { cagr: cg }) : rec;
    if (!scrPasses(eff, f)) return;
    /* No scores in the screener (Justin's call, 2026-11-21): the
     * quick score off the thin record misled next to the checked
     * scorecard read (TIGR ~90 here vs 69 researched). A row is a
     * match, nothing more -- tap through to Research for the full
     * check. CAGR stays: it is only ever the deep-checked number,
     * never a quick estimate, and only the checked finalists
     * carry one. */
    out.push({ t: t, name: rec.name, price: rec.price, forwardPE: rec.forwardPE, epsGrowthNextY: rec.epsGrowthNextY, pctBelowHigh: rec.pctBelowHigh, marketCap: rec.marketCap, cagr: cg, sector: sectorOf(rec) });
  });
  var sorters = {
    fpe: function (a, b) { return a.forwardPE - b.forwardPE; },
    growth: function (a, b) { return (isNum(b.epsGrowthNextY) ? b.epsGrowthNextY : -1e9) - (isNum(a.epsGrowthNextY) ? a.epsGrowthNextY : -1e9); },
    cagr: function (a, b) { return (isNum(b.cagr) ? b.cagr : -1e9) - (isNum(a.cagr) ? a.cagr : -1e9); },
    below: function (a, b) { return (isNum(b.pctBelowHigh) ? b.pctBelowHigh : -1) - (isNum(a.pctBelowHigh) ? a.pctBelowHigh : -1); },
    mcap: function (a, b) { return (isNum(b.marketCap) ? b.marketCap : 0) - (isNum(a.marketCap) ? a.marketCap : 0); },
    sector: function (a, b) { var sa = a.sector === 'Other' ? 'ZZZ' : a.sector, sb = b.sector === 'Other' ? 'ZZZ' : b.sector; return sa < sb ? -1 : sa > sb ? 1 : ((isNum(b.marketCap) ? b.marketCap : 0) - (isNum(a.marketCap) ? a.marketCap : 0)); }
  };
  out.sort(sorters[f.sort] || sorters.mcap);
  var html = '<div class="fineprint" style="margin:10px 0 4px">' + out.length + ' matches \u00b7 stored data from ' + esc(ds.asOf || 'an earlier scan') + '</div>';
  if ((isNum(f.cagr) || f.sort === 'cagr') && covN > 0 && covN < Object.keys(ds.recs).length) html += '<div class="fineprint" style="margin:0 0 4px">CAGR is stored for ' + covN + ' deep-checked stocks \u2014 only those can pass a CAGR filter or rank by it. Coverage grows with each daily scan.</div>';
  var sectorCounts = {};
  if (f.sort === 'sector') out.forEach(function (row) { sectorCounts[row.sector] = (sectorCounts[row.sector] || 0) + 1; });
  var lastSector = null;
  out.slice(0, 100).forEach(function (row, i) {
    if (f.sort === 'sector' && row.sector !== lastSector) {
      lastSector = row.sector;
      html += '<div class="scan-group">' + esc(row.sector) + ' <span class="scan-count">' + sectorCounts[row.sector] + ' stocks</span></div>';
    }
    html += '<button type="button" class="scan-row" data-scr-research="' + esc(row.t) + '">' +
      '<span class="scan-rank">' + (i + 1) + '</span>' +
      logoTile(row.t, 'sm') + '<span class="scan-id"><b>' + esc(row.t) + '</b><span>' + esc(row.name || row.t) + (row.sector !== 'Other' ? ' \u00b7 ' + esc(row.sector) : '') + (isNum(row.cagr) ? ' \u00b7 CAGR ' + (row.cagr >= 0 ? '+' : '') + fmtNum(row.cagr, 0) + '%/yr' : '') + '</span></span>' +
      '<span class="scan-px">' + (isNum(row.price) ? fmtMoney(row.price) : '\u2014') + '</span></button>';
  });
  if (!out.length && isNum(f.cagr) && !anyCagr) html += '<div class="status">Projected CAGR isn\'t in the stored data yet \u2014 it lands on the deep-checked stocks with the next daily scan. <button type="button" class="link-btn" data-scr-gocard="1">Open the scan card</button></div>';
  else if (!out.length && isNum(f.cagr) && anyCagr) html += '<div class="status">No matches \u2014 CAGR is stored for only ' + covN + ' deep-checked stocks so far, and none of them clears those filters. Coverage grows with each daily scan.</div>';
  else if (!out.length && isNum(f.dy) && !anyYield) html += '<div class="status">Dividend yield isn\'t in the stored data yet \u2014 it arrives with the next daily scan. <button type="button" class="link-btn" data-scr-gocard="1">Open the scan card</button></div>';
  else if (!out.length && f.sector && f.sector !== 'all' && !anyInd) html += '<div class="status">Sector data isn\'t in the stored data yet \u2014 it arrives with the next daily scan. <button type="button" class="link-btn" data-scr-gocard="1">Open the scan card</button></div>';
  else if (!out.length) html += '<div class="status">No stored stocks match those filters. <button type="button" class="link-btn" data-scr-clear="1">Clear the filters</button></div>';
  box.innerHTML = html;
  var scb = box.querySelector('[data-scr-clear]');
  if (scb) scb.addEventListener('click', function () { scrApplyControls({ ix: 'both', sort: 'mcap' }); runScreener(); });
  var sgb = box.querySelector('[data-scr-gocard]');
  if (sgb) sgb.addEventListener('click', function () { switchTab('watchlist'); });
  box.querySelectorAll('[data-scr-research]').forEach(function (b) {
    b.addEventListener('click', function () {
      var T = b.getAttribute('data-scr-research');
      navPush();
      switchTab('scorecard');
      $('search-input').value = T;
      runSearch(T);
    });
  });
}
function getSavedScreens() { return lsGet(SCR_SAVED_KEY, []); }
/* Which saved screen is currently loaded in the form, if any.
 * Its Delete button lives in the form's action row -- the chips
 * themselves carry no exposed delete (Justin's declutter,
 * 2026-11-19). */
var scrLoadedSavedIdx = null;
function scrSyncDelBtn() {
  var b = $('scr-del');
  if (b) b.hidden = !(isNum(scrLoadedSavedIdx) && getSavedScreens()[scrLoadedSavedIdx]);
}
function renderSavedScreens() {
  var box = $('scr-saved');
  if (!box) return;
  var list = getSavedScreens();
  if (!list.length) { box.innerHTML = ''; scrLoadedSavedIdx = null; scrSyncDelBtn(); return; }
  if (isNum(scrLoadedSavedIdx) && !list[scrLoadedSavedIdx]) scrLoadedSavedIdx = null;
  var html = '';
  list.forEach(function (s, i) {
    html += '<span class="scr-chip"><button type="button" class="scr-chip-load" data-scr-load="' + i + '">' + esc(s.name) + '</button></span>';
  });
  box.innerHTML = html;
  box.querySelectorAll('[data-scr-load]').forEach(function (b) {
    b.addEventListener('click', function () {
      var idx = parseInt(b.getAttribute('data-scr-load'), 10);
      var s = getSavedScreens()[idx];
      if (s) { scrLoadedSavedIdx = idx; scrSyncDelBtn(); scrApplyControls(s.f); runScreener(); }
    });
  });
  scrSyncDelBtn();
}
/* The screener is a Tools sub-page (moved out of its watchlist
 * slide-over, Justin's ask, 2026-10-30); setTool('scr') activates it. */
function scrActivate() {
  renderSavedScreens();
  runScreener();
}

/* ---------- full-screen stock overview (watchlist tap) ----------
 * Justin's ask (2026-10-29): tapping a watchlist row opens a
 * full-screen overview of the stock -- a condensed scorecard
 * (verdicts, both screens, key stats, EPS path) with one-tap jumps
 * to the full scorecard and the Projection Builder. */
var ovTicker = null;
var jrReturnTab = 'portfolio';
var toastTimer = null;
function hideToast() {
  var t = $('toast-bubble');
  if (!t) return;
  t.classList.remove('show');
  setTimeout(function () { t.hidden = true; t.classList.remove('has-action'); }, 280);
}
function showToast(msg) {
  var t = $('toast-bubble');
  if (!t) return;
  t.classList.remove('has-action');
  t.textContent = msg;
  t.hidden = false;
  void t.offsetWidth;
  t.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 2600);
}
/* Henry: destructive taps act first and offer Undo in the toast,
 * instead of blocking on an "are you sure" pop-up. */
function showUndoToast(msg, onUndo) {
  var t = $('toast-bubble');
  if (!t) return;
  t.innerHTML = '';
  var span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  var b = document.createElement('button');
  b.type = 'button';
  b.className = 'toast-undo';
  b.textContent = 'Undo';
  b.addEventListener('click', function () {
    if (toastTimer) clearTimeout(toastTimer);
    hideToast();
    if (onUndo) onUndo();
  });
  t.appendChild(b);
  t.classList.add('has-action');
  t.hidden = false;
  void t.offsetWidth;
  t.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 5000);
}
/* Henry: bottom sheets dismiss with a downward swipe, not only a
 * backdrop tap. Delegated, so sheets created on the fly get it too.
 * Drags that start on a control inside the sheet are left alone,
 * and the drag animates transform (Liu) throughout. The close goes
 * through the sheet's own backdrop-click path, so any promise or
 * cleanup tied to closing (the share-amount sheet resolves on
 * cancel) still runs exactly as a backdrop tap would run it.
 * Extended to every bottom card (Justin's call, 2026-12-06): the
 * option picker (.pk-sheet) and the floating reader cards (tx /
 * statements / holders / Pro) take the same drag as the .pf-sheet
 * family. Scrollable sheets engage only at the top of their
 * scroll, and a mostly-horizontal gesture stays with the
 * swipe-back handler below. Onboarding and trial overlays are
 * deliberately not cards and stay put. */
function bindSheetSwipe() {
  var drag = null;
  function sheetOf(t) {
    if (!t || !t.closest) return null;
    return t.closest('.pf-sheet, .pk-sheet, #tx-sheet, #stmt-sheet, #holders-sheet, #pro-sheet');
  }
  function closeSheet(sheet) {
    if (sheet.classList.contains('pk-sheet')) {
      if (typeof pkClose === 'function') pkClose();
      return;
    }
    var bg = sheet.closest('.pf-sheet-bg');
    if (bg) {
      bg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      if (bg.parentNode && !bg.hidden) {
        if (bg.id) bg.hidden = true;
        else bg.parentNode.removeChild(bg);
      }
      return;
    }
    var x = sheet.querySelector('button.qm-x');
    if (x) { x.click(); return; }
    if (sheet.parentElement) sheet.parentElement.hidden = true;
  }
  function springBack(sheet) {
    sheet.style.transition = 'transform .22s var(--ease-out)';
    sheet.style.transform = '';
    setTimeout(function () { sheet.style.transition = ''; }, 240);
  }
  document.addEventListener('touchstart', function (e) {
    var sheet = sheetOf(e.target);
    if (!sheet || sheet.closest('[hidden]') || e.target.closest('input, textarea, select, button, a')) { drag = null; return; }
    drag = { sheet: sheet, startX: e.touches[0].clientX, startY: e.touches[0].clientY, dy: 0, live: false };
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (!drag) return;
    var dx = e.touches[0].clientX - drag.startX;
    var dy = e.touches[0].clientY - drag.startY;
    if (!drag.live) {
      /* Direction vote, the chart-scrub pattern: engage only on a
       * clearly downward, mostly-vertical pull while the sheet is
       * at the top of its own scroll. Anything else -- a horizontal
       * swipe-back, an upward scroll -- kills the drag untouched. */
      if (dy < 8 || dy < Math.abs(dx) * 1.2 || drag.sheet.scrollTop > 0) {
        if (dy < -8 || Math.abs(dx) > 24) drag = null;
        return;
      }
      drag.live = true;
      drag.sheet.style.transition = 'none';
    }
    if (drag.sheet.scrollTop > 0) { var s0 = drag.sheet; drag = null; springBack(s0); return; }
    drag.dy = Math.max(0, dy);
    if (drag.dy > 0) { e.preventDefault(); drag.sheet.style.transform = 'translateY(' + drag.dy + 'px)'; }
  }, { passive: false });
  document.addEventListener('touchend', function () {
    if (!drag) return;
    var sheet = drag.sheet, dy = drag.dy, live = drag.live;
    drag = null;
    if (!live) { sheet.style.transition = ''; sheet.style.transform = ''; return; }
    if (dy > 90) {
      sheet.style.transition = 'transform .22s ease-in';
      sheet.style.transform = 'translateY(110%)';
      setTimeout(function () {
        sheet.style.transition = '';
        sheet.style.transform = '';
        closeSheet(sheet);
      }, 230);
    } else {
      springBack(sheet);
    }
  });
}
/* iOS-tips add-ons (Justin's call, 2026-12-05): two gestures a PWA
 * CAN have, standing in for the native ones it cannot.
 * (1) Header tap = scroll to top: the fixed .topbar strip is the
 * app's status-bar zone (it carries no controls), so a tap on its
 * dead space smooth-scrolls the active tab to the top -- the web
 * substitute for the iOS status-bar tap, which PWAs never receive.
 * A tap landing on anything interactive is left alone.
 * (2) Swipe-right-to-go-back on the full-screen detail overlays
 * that have a Back button (transcript, holders, statements): the
 * gesture fires the overlay's own Back button, so the close path
 * is identical to tapping it. Hard exclusions: #qm-detail is NOT
 * bound -- the price chart lives there and its scrub owns the
 * horizontal axis -- and a drag that starts inside a horizontally
 * scrollable region (the statement tables scroll sideways) belongs
 * to that region, never to the gesture. Vertical-dominant drags
 * cancel out, so normal scrolling never triggers it. */
function bindTopbarTap() {
  var tb = document.querySelector('.topbar');
  if (!tb) return;
  tb.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [role="button"]')) return;
    var main = document.querySelector('main');
    if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
  });
}
function bindOverlaySwipeBack() {
  var BACK = { 'tx-sheet': 'tx-back', 'holders-sheet': 'holders-back', 'stmt-sheet': 'stmt-back' };
  var drag = null;
  document.addEventListener('touchstart', function (e) {
    drag = null;
    if (!e.target || !e.target.closest || !e.touches || !e.touches.length) return;
    if (e.target.closest('button, a, input, textarea, select')) return;
    var sheet = e.target.closest('#tx-sheet, #holders-sheet, #stmt-sheet');
    if (!sheet || sheet.closest('[hidden]')) return;
    var el = e.target;
    while (el && el !== sheet) {
      if (el.scrollWidth > el.clientWidth + 4) {
        var ox = window.getComputedStyle(el).overflowX;
        if (ox === 'auto' || ox === 'scroll') return;
      }
      el = el.parentElement;
    }
    drag = { id: sheet.id, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, dy: 0, dead: false };
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (!drag || drag.dead || !e.touches || !e.touches.length) return;
    drag.dx = e.touches[0].clientX - drag.x;
    drag.dy = e.touches[0].clientY - drag.y;
    if (Math.abs(drag.dy) > 24 && Math.abs(drag.dy) > Math.abs(drag.dx)) drag.dead = true;
  }, { passive: true });
  document.addEventListener('touchend', function () {
    if (!drag) return;
    var d = drag; drag = null;
    if (d.dead) return;
    if (d.dx > 80 && Math.abs(d.dx) > 1.8 * Math.abs(d.dy)) {
      var btn = document.getElementById(BACK[d.id]);
      if (btn) btn.click();
    }
  });
}
function renderOverview(d, item) {
  var sc = scoreStock(d);
  var rk = riskScore(d);
  var chgCls = isNum(d.dayChangePct) ? (d.dayChangePct >= 0 ? 'up' : 'down') : '';
  var html = '<div class="card">';
  html += '<div class="sc-head"><div class="sc-head-l">' + logoTile(d.ticker, 'lg') + '<div><div class="sc-name">' + esc(d.companyName || d.ticker) + '</div>' +
    '<div class="sc-sub">' + esc([d.ticker, d.exchange, d.sector, d.industry].filter(Boolean).join(' \u00b7 ')) + '</div></div></div>' +
    '<div class="sc-price"><div class="p">' + fmtMoney(d.price) + '</div>' +
    '<div class="chg ' + chgCls + '">' + (isNum(d.dayChangePct) ? fmtPct(d.dayChangePct) + ' today' : '') + '</div></div></div>';
  html += projStripHtml('ov-proj', d.ticker, d.price);
  html += overallHtml('ov-overall-v', d);
  html += earnLineHtml(d);
  html += ceoBlockHtml(d);
  if (item && isNum(item.target) && item.target > 0 && isNum(d.price)) {
    var above = (d.price / item.target - 1) * 100;
    html += '<p class="fineprint" style="margin:2px 0 8px">Your target buy: ' + fmtMoney(item.target) + ' \u2014 ' +
      (d.price <= item.target ? 'price is at or below it' : fmtNum(above, 1) + '% above it') + '.</p>';
  }
  html += fvBarHtml(d);
  if (sc.score != null) {
    var vClass = sc.verdict === 'Undervalued' ? 'undervalued' : (sc.verdict === 'Fairly valued' || sc.verdict === 'Value (cyclical peak risk)') ? 'fair' : 'overpriced';
    html += '<div class="verdict ' + vClass + '"><div><div class="v-label">Valuation verdict</div>' +
      '<div class="v-word">' + esc(sc.verdict) + '</div></div>' +
      '<button type="button" class="v-score pts-btn" data-mathbtn data-mathtarget="math-ovv" aria-expanded="false">' + sc.score + '<small> / 100</small></button></div>';
    html += '<div class="score-bar"><div style="width:' + sc.score + '%;' + scoreBarBg(sc.score) + '"></div></div>';
    if (weightsAreCustom()) {
      var ovScStd = scoreStock(d, STD_W);
      if (ovScStd.score != null && ovScStd.rawScore !== sc.rawScore) html += '<p class="fineprint">Your scoring weights \u00b7 standard weights score this ' + ovScStd.rawScore + '.</p>';
    }
    var ovScMath = 'Score = ' + sc.got + ' pts earned \u00f7 ' + sc.maxAvailable + ' pts available \u00d7 100 = ' + sc.rawScore + '.';
    if (sc.cycCapped) ovScMath += ' Capped at 70: cyclical severity ' + fmtNum(sc.severity, 2) + ' is 0.5 or higher (peak-earnings risk).';
    html += '<div class="math-box banner-math" id="math-ovv" hidden>' + esc(ovScMath) + '</div>';
  }
  if (rk.score != null) {
    var ovSf = safetyOf(rk);
    var rClass = safetyClass(ovSf);
    html += '<div class="verdict ' + rClass + '"><div><div class="v-label">Safety score</div>' +
      '<div class="v-word">' + esc(rk.verdict) + '</div></div>' +
      '<button type="button" class="v-score pts-btn" data-mathbtn data-mathtarget="math-ovr" aria-expanded="false">' + ovSf + '<small> / 100</small></button></div>';
    html += '<div class="score-bar risk-bar"><div style="width:' + ovSf + '%;' + scoreBarBg(ovSf) + '"></div></div>';
    if (weightsAreCustom()) {
      var ovRkStd = riskScore(d, STD_W);
      if (ovRkStd.score != null && ovRkStd.score !== rk.score) html += '<p class="fineprint">Your scoring weights \u00b7 standard weights put the safety at ' + (100 - ovRkStd.score) + '.</p>';
    }
    var ovRkMath = 'Base safety = 100 \u2212 base risk ' + rk.base + ' (from ' + rk.got + ' risk pts \u00f7 ' + rk.maxAvailable + ' pts available \u00d7 100) = ' + (100 - rk.base) + '.';
    if (rk.cyc && rk.cyc.severity > 0) ovRkMath += ' Cyclical overlay: ' + (100 - rk.base) + ' \u2212 (100 \u2212 ' + rk.base + ') \u00d7 ' + fmtNum(rk.cyc.severity, 2) + ' \u00d7 0.6 = ' + ovSf + '.';
    html += '<div class="math-box banner-math" id="math-ovr" hidden>' + esc(ovRkMath) + '</div>';
  }
  var ovAxes = radarAxes(d);
  if (radarCount(ovAxes) >= 3) {
    html += '<div class="section-h" style="margin-top:12px">At a glance</div>' + radarFlexHtml(ovAxes, cliffFlag(d), true);
  }
  var pw = epsProfitWarning(d);
  if (pw) html += '<div class="alert warn">' + esc(pw) + '</div>';
  var traj = epsTrajectory(d);
  if (traj.warning) html += '<div class="alert warn">' + esc(traj.warning) + '</div>';
  if (traj.points && traj.points.length) {
    html += '<div class="section-h">EPS <span class="gold-text">path</span></div>' +
      '<p style="margin:0 0 4px">' + traj.points.map(function (p) { return esc(p.label) + ' ' + fmtNum(p.eps); }).join(' \u2192 ') + '</p>';
  }
  /* Flags replaced both screens here too (2026-11-19). */
  html += flagsHtml(d);
  html += '<div class="section-h">Key <span class="gold-text">stats</span></div><div class="kv-grid">';
  html += kvItem('Market cap', fmtCap(d.marketCap), 'mktcap');
  html += kvItem('Forward P/E', isNum(d.forwardPE) ? fmtNum(d.forwardPE, 2) : '\u2014');
  html += kvItem('P/E (trailing)', isNum(d.pe) ? fmtNum(d.pe, 2) : '\u2014');
  html += kvItem('PEG', isNum(d.peg) ? fmtNum(d.peg, 2) : '\u2014');
  html += kvItem('EPS (trailing)', isNum(d.epsTTM) ? fmtNum(d.epsTTM) : '\u2014');
  html += kvItem('EPS growth next yr', isNum(d.epsGrowthNextY) ? fmtPct(d.epsGrowthNextY) : '\u2014');
  html += kvItem('Revenue growth (TTM)', isNum(d.salesGrowthTTM) ? fmtPct(d.salesGrowthTTM) : '\u2014');
  html += kvItem('Profit margin', isNum(d.profitMargin) ? fmtNum(d.profitMargin, 1) + '%' : '\u2014');
  html += kvItem('Gross margin', isNum(d.grossMargin) ? fmtNum(d.grossMargin, 1) + '%' : '\u2014');
  html += kvItem('Debt / Equity', isNum(d.debtEq) ? fmtNum(d.debtEq, 2) : '\u2014');
  html += kvItem('Beta', isNum(d.beta) ? fmtNum(d.beta, 2) : '\u2014');
  html += kvItem('Current ratio', isNum(d.currentRatio) ? fmtNum(d.currentRatio, 2) : '\u2014');
  html += kvItem('Below 52-wk high', isNum(d.pctBelowHigh) ? fmtNum(d.pctBelowHigh, 1) + '%' : '\u2014');
  html += '</div>';
  /* Same action-row style as the full scorecard (Justin's ask,
   * 2026-11-17): full-width rows, label left, gold chevron right,
   * hairline dividers -- the flat variant drops the nested card
   * chrome because these rows already sit inside the overview card. */
  html += '<div class="sc-actions sc-actions-flat">' +
    '<button type="button" class="sc-act" id="ov-scorecard"><span>Full scorecard</span><span class="sc-act-arrow">›</span></button>' +
    '<button type="button" class="sc-act" id="ov-project"><span>Projection</span><span class="sc-act-arrow">›</span></button>' +
    '<button type="button" class="sc-act" id="ov-charts"><span>Charts</span><span class="sc-act-arrow">›</span></button>' +
    '<button type="button" class="sc-act" id="ov-holders"><span>Holders</span><span class="sc-act-arrow">›</span></button>' +
    '<button type="button" class="sc-act" id="ov-edit-target"><span>Edit target</span><span class="sc-act-arrow">›</span></button>' +
    '<button type="button" class="sc-act" id="ov-remove"><span>Remove</span><span class="sc-act-arrow">›</span></button>' +
    '<a class="sc-act sc-ext" href="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&ticker=' + encodeURIComponent(d.ticker) + '&type=10-Q&dateb=&owner=include&count=10" target="_blank" rel="noopener"><span>Earnings report</span><span class="sc-act-arrow">↗</span></a>' +
    '<a class="sc-act sc-ext" href="https://www.youtube.com/results?search_query=' + encodeURIComponent(d.ticker + ' earnings call') + '" target="_blank" rel="noopener"><span>Earnings call</span><span class="sc-act-arrow">↗</span></a></div>';
  html += stockNewsSectionHtml('ov', d.ticker);
  html += '</div>';
  return html;
}

function closeOverview() {
  ovTicker = null;
  var p = $('tab-overview');
  if (p) p.classList.remove('open');
  setMainLock('ov', false);
}

function wireOverviewActions(d) {
  projStripFill('ov-proj', d.ticker);
  overallFill('ov-overall-v', d);
  loadStockNews('ov', d.ticker);
  var sc = $('ov-scorecard');
  if (sc) sc.addEventListener('click', function () { navPush(); closeOverview(); switchTab('scorecard'); $('search-input').value = d.ticker; runSearch(d.ticker); });
  /* The Estimated return strip opens the same projection as the
   * Projection button. */
  var ovOpenProjection = function () {
    navPush();
    closeOverview();
    switchTab('tools');
    setTool('pj');
    // Same behavior the row's Projection button had: a saved
    // projection restores; otherwise the builder loads fresh data.
    if (getProjections()[d.ticker]) {
      pjRestore(d.ticker);
      var el = $('pj-result');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    } else {
      $('pj-ticker').value = d.ticker;
      loadProjectionTicker();
    }
  };
  var pj = $('ov-project');
  if (pj) pj.addEventListener('click', ovOpenProjection);
  var ovp = $('ov-proj');
  if (ovp) ovp.addEventListener('click', ovOpenProjection);
  var ch = $('ov-charts');
  if (ch) ch.addEventListener('click', function () {
    navPush();
    closeOverview();
    switchTab('tools');
    setTool('charts');
    $('qm-ticker').value = d.ticker;
    loadQm();
  });
  var hd = $('ov-holders');
  if (hd) hd.addEventListener('click', function () { openHolders(d); });
  var et = $('ov-edit-target');
  if (et) et.addEventListener('click', function () {
    var cur = getWatchlist().filter(function (x) { return x.ticker === d.ticker; })[0];
    var v = window.prompt('Target buy price for ' + d.ticker + ' ($):', cur && isNum(cur.target) ? cur.target : '');
    if (v === null) return;
    var n = parseFloat(v);
    var wl2 = getWatchlist();
    wl2.forEach(function (x) { if (x.ticker === d.ticker) x.target = isNum(n) ? n : null; });
    setWatchlist(wl2);
    renderWatchlist(false);
    openOverview(d.ticker);
  });
  var rm = $('ov-remove');
  if (rm) rm.addEventListener('click', function () {
    var wlNow = getWatchlist();
    var rmIdx = -1, rmItem = null;
    wlNow.forEach(function (x, i) { if (x.ticker === d.ticker) { rmIdx = i; rmItem = x; } });
    setWatchlist(wlNow.filter(function (x) { return x.ticker !== d.ticker; }));
    closeOverview();
    renderWatchlist(false);
    if (rmItem) showUndoToast(d.ticker + ' removed from your watchlist.', function () {
      var wl2 = getWatchlist();
      wl2.splice(Math.min(rmIdx, wl2.length), 0, rmItem);
      setWatchlist(wl2);
      renderWatchlist(false);
    });
  });
}

function openOverview(T) {
  ovTicker = T;
  var item = null;
  getWatchlist().forEach(function (w) { if (w.ticker === T) item = w; });
  var panel = $('tab-overview');
  if (panel) { panel.scrollTop = 0; panel.classList.add('open'); setMainLock('ov', true); }
  var body = $('ov-body');
  var cache = lsGet(CACHE_KEY, {});
  var hit = cache[T];
  if (hit && hit.data) {
    body.innerHTML = renderOverview(hit.data, item);
    fitVerdictWords(body);
    wireOverviewActions(hit.data);
  } else {
    body.innerHTML = '<div class="card">' + scSkeletonHtml() + '</div>';
  }
  fetchStock(T).then(function (d) {
    if (ovTicker !== T) return;
    body.innerHTML = renderOverview(d, item);
    fitVerdictWords(body);
    wireOverviewActions(d);
  }).catch(function (e) {
    if (ovTicker !== T || (hit && hit.data)) return;
    body.innerHTML = '<div class="card"><div class="alert warn">Could not load ' + esc(T) + ' \u2014 ' + esc(friendlyErr(e, 'the data didn\u2019t come back')) + '</div><button type="button" class="btn-gold" id="ov-retry">Retry</button></div>';
    var rb = $('ov-retry');
    if (rb) rb.addEventListener('click', function () { openOverview(T); });
  });
}

async function renderWatchlist(refresh) {
  /* The daily scan card paints from HERE as well as from the scan
   * machinery (2026-11-16): the machinery only starts at the very
   * end of initApp, so anything that interrupted startup on a
   * given device silently took the card with it while the rest of
   * this tab (rendered by this function) kept working. The card
   * now repaints whenever the watchlist itself renders. */
  try { renderScanCard(); } catch (e) {}
  var bl = $('build-line');
  if (bl && !bl.textContent) bl.textContent = 'Build ' + APP_BUILD;
  renderEarnCard();
  var wl = getWatchlist();
  var box = $('wl-list');
  if (!wl.length) {
    // Zero-moment fix (2026-11-12): example chips pre-fill the add
    // form above — they never add anything on their own.
    box.innerHTML = '<div class="empty-note"><h2>Nothing here yet</h2><p>Add a ticker and the buy price you\'re waiting for.</p>' +
      '<div class="ex-row">' +
      '<button type="button" class="w-chip" data-wl-ex="AAPL">Try AAPL</button>' +
      '<button type="button" class="w-chip" data-wl-ex="NVDA">Try NVDA</button>' +
      '<button type="button" class="w-chip" data-wl-ex="MSFT">Try MSFT</button>' +
      '</div></div>';
    box.querySelectorAll('[data-wl-ex]').forEach(function (b) {
      b.addEventListener('click', function () {
        var ti = $('wl-ticker'), tg = $('wl-target'), fm = $('wl-form');
        if (ti) ti.value = b.getAttribute('data-wl-ex');
        if (fm) fm.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (tg) { try { tg.focus({ preventScroll: true }); } catch (e) { tg.focus(); } }
      });
    });
    return;
  }
  if (refresh) $('wl-status').innerHTML = sklStatusHtml();
  // Gather prices first so the list can be sorted on real numbers.
  var rows = [];
  for (var i = 0; i < wl.length; i++) {
    var item = wl[i];
    var price = null, err = null;
    try { price = await fetchLightPrice(item.ticker); } catch (e) { err = e.message; }
    var projMap = getProjections();
    var projEnt = wlProjEntry(item.ticker);
    var staleEnt = projEnt ? null : wlProjStale(item.ticker);
    rows.push({ item: item, price: price, err: err, val: wlValuationDisplay(item.ticker), proj: !!projMap[item.ticker], projCagr: projMap[item.ticker] ? pjSavedCagr(item.ticker, price) : null, autoCagr: projEnt ? projEnt.cagr : (staleEnt ? staleEnt.cagr : null), projStale: !!staleEnt });
  }
  // Stale or missing scores are filled by the paced background pass
  // after the rows paint (see wlFillPass) -- never by blocking here.
  var staleTickers = [];
  if (refresh) {
    rows.forEach(function (r) {
      if (!(r.val && r.val.fresh && isNum(r.val.risk))) staleTickers.push(r.item.ticker);
    });
  }
  var mode = getWlSort();
  rows.sort(function (a, b) {
    if (mode === 'valuation') {
      var sa = a.val ? a.val.score : -1, sb = b.val ? b.val.score : -1;
      return sb - sa;
    }
    if (mode === 'valuation-asc') {
      var sa2 = a.val ? a.val.score : 1000, sb2 = b.val ? b.val.score : 1000;
      return sa2 - sb2;
    }
    if (mode === 'target') {
      var da = (isNum(a.price) && isNum(a.item.target) && a.item.target > 0) ? (a.price / a.item.target - 1) : Infinity;
      var db = (isNum(b.price) && isNum(b.item.target) && b.item.target > 0) ? (b.price / b.item.target - 1) : Infinity;
      return da - db;
    }
    if (mode === 'riskreward') {
      var ca = wlDispCagr(a), cb = wlDispCagr(b);
      var ra = (isNum(ca) && a.val && isNum(a.val.risk) && a.val.risk > 0) ? ca / a.val.risk : -Infinity;
      var rb = (isNum(cb) && b.val && isNum(b.val.risk) && b.val.risk > 0) ? cb / b.val.risk : -Infinity;
      return rb - ra;
    }
    if (mode === 'cagr') {
      // Raw base-case CAGR alone (Justin's ask, 2026-11-12): the
      // risk/reward sort divides by risk; this one ranks on the
      // growth figure itself. No CAGR (no analyst path) sorts last.
      var ga = wlDispCagr(a), gb = wlDispCagr(b);
      return (isNum(gb) ? gb : -Infinity) - (isNum(ga) ? ga : -Infinity);
    }
    if (mode === 'ticker') return a.item.ticker.localeCompare(b.item.ticker);
    return (a.item.addedAt || 0) - (b.item.addedAt || 0);
  });
  var html = '';
  rows.forEach(function (r) {
    var item = r.item, price = r.price;
    // Thumbnail-clean rows (Justin's ask, 2026-10-29): ticker, price
    // and the valuation/risk line only; a tap opens the stock's full
    // Research card (Justin's call, 2026-11-26 -- before that it
    // opened the simplified overview).
    html += '<div class="wl-row" data-ticker="' + esc(item.ticker) + '">' + logoTile(item.ticker) + '<div class="wl-left"><span class="wl-t">' + esc(item.ticker) + '</span>' +
      '<div class="wl-meta wl-val">' + (r.val ? wlValInner(r.val) : '') + '</div>' +
      '<div class="wl-meta wl-proj' + (r.projStale && !isNum(r.projCagr) ? ' stale' : '') + '">' + wlProjInner(wlDispCagr(r), r.val) + '</div>' +
      '</div>' +
      '<div class="wl-right"><div class="wl-price">' + (isNum(price) ? fmtMoney(price) : '\u2014') + '</div>' +
      (r.err ? '<div style="text-align:right"><span class="factor-note">price unavailable</span></div>' : '') +
      '</div></div>';
  });
  $('wl-status').textContent = '';
  box.innerHTML = html;
  if (staleTickers.length) wlFillPass(staleTickers);
  var missProj = [];
  rows.forEach(function (r) { if (wlProjNeedsCompute(r.item.ticker)) missProj.push(r.item.ticker); });
  if (missProj.length) wlProjPass(missProj);
  box.querySelectorAll('.wl-row').forEach(function (row) {
    row.addEventListener('click', function (e) {
      if (e.target.closest('button, a, select, input')) return;
      var T = row.getAttribute('data-ticker');
      if (!T) return;
      /* The same jump the scan and earnings rows already make:
       * Research tab, full card, back button returns here. */
      navPush();
      switchTab('scorecard');
      $('search-input').value = T;
      runSearch(T);
    });
  });
}


/* ============================== portfolio ============================== */
/* Manual holdings tracker. The app asks how many shares are owned and
 * whether dividends are reinvested (DRIP); average cost is optional and
 * powers the gain/loss figures. Prices and dividend yields come from the
 * same light Finviz pass the watchlist valuation uses, and the last
 * known quotes are cached so the tab paints instantly. */
var PF_KEY = 'sr_portfolio_v1';
var PF_PX_KEY = 'sr_pfpx_v1';
var pfFetchedOnce = false;
function getPortfolio() { return lsGet(PF_KEY, []); }
function setPortfolio(p) { lsSet(PF_KEY, p); }
function pfQuotes() { return lsGet(PF_PX_KEY, {}); }
function fmtShares(v) { return isNum(v) ? String(parseFloat(v.toFixed(4))) : '—'; }

async function fetchPfQuote(T) {
  var html = await relayFetch('https://finviz.com/quote.ashx?t=' + encodeURIComponent(T));
  var d = { ticker: T, sources: [], errors: [] };
  fillFromFinviz(d, html);
  if (!isNum(d.price)) throw new Error('no price');
  var chg = d.sourceFinviz ? parseNum(d.sourceFinviz['Change %']) : null;
  return { price: d.price, divYield: isNum(d.divYield) ? d.divYield : null,
           dayChg: isNum(chg) ? chg : null, name: d.companyName || null, ts: Date.now() };
}

var pfOpen = {};
/* The user's Coolors palette (deep navy -> pale sky). When there are
 * more slices than palette colors, new colors are interpolated between
 * neighbouring palette stops so the gradient just gets finer. */
var PF_PALETTE = ['#012A4A', '#013A63', '#01497C', '#014F86', '#2A6F97', '#2C7DA0', '#468FAF', '#61A5C2', '#89C2D9', '#A9D6E5', '#95D5B2', '#F4E285', '#FFD6A5', '#FBC4D6'];
function pfPaletteColors(n) {
  // Always spread the picks across the whole palette (not just its
  // first stops), so the lighter, varied tones show even with only a
  // handful of holdings; extra colors are blended between stops.
  if (n <= 1) return PF_PALETTE.slice(0, Math.max(n, 0));
  function hx(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }
  var stops = PF_PALETTE.map(hx), out = [];
  for (var i = 0; i < n; i++) {
    var t = i / (n - 1) * (stops.length - 1);
    var k = Math.min(stops.length - 2, Math.floor(t)), f = t - k;
    var rgb = stops[k].map(function (v, j) { return Math.round(v + (stops[k + 1][j] - v) * f); });
    out.push('#' + rgb.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('').toUpperCase());
  }
  return out;
}
/* Readable initial-letter color on a palette disc: white on the dark
 * blues, near-black on the pale ones. */
function pfInk(hex) {
  var r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.45 ? '#141414' : '#FFFFFF';
}
/* Estimated purchase date for a holding: the most recent day in the
 * cached daily history whose close sat within 3% of the average cost
 * the user entered. Returns a YYYYMMDD key, or null when the price
 * never came near the cost in the available history. */
function pfEstBuyKey(pts, cost) {
  if (!pts || !isNum(cost) || cost <= 0) return null;
  for (var i = pts.length - 1; i >= 0; i--) {
    if (Math.abs(pts[i][1] - cost) / cost <= 0.03) return pts[i][0];
  }
  return null;
}
function pfEstKeyFor(p, hh) {
  if (p.estOverride) { var dk = pfDkey(new Date(p.estOverride + 'T12:00:00')); if (isNum(dk) && dk > 0) return dk; }
  return (hh && isNum(p.cost)) ? pfEstBuyKey(hh.pts, p.cost) : null;
}
function pfSoldShares(p) { return (p.sells || []).reduce(function (a, s) { return a + s.sh; }, 0); }

/* Fully sold = the sales log covers everything the position ever
 * accounted for: the logged purchases when they exist, otherwise the
 * share count itself. (Before this, a position counted as closed
 * only if the user ALSO zeroed the share count by hand -- so selling
 * all 22 shares of NOW left it sitting in the open list, still
 * adding its value to the totals.) */
function pfIsClosed(pos) {
  var sold = pfSoldShares(pos);
  if (!(sold > 0)) return false;
  var bought = (pos.buys || []).reduce(function (a, b) { return a + (b.sh || 0); }, 0);
  var total = bought > 0 ? bought : (pos.shares || 0);
  return sold >= total - 1e-9;
}
function pfPriceAt(pts, key) {
  if (!pts || !pts.length) return null;
  var last = null;
  for (var i = 0; i < pts.length && pts[i][0] <= key; i++) last = pts[i][1];
  return last != null ? last : pts[0][1];
}
/* Realized result of a position's logged sales: proceeds from the
 * recorded sale prices (or that day's close), basis from the average
 * cost if given, else the weighted price of the logged buys. */
function pfRealized(p, hh) {
  if (!p.sells || !p.sells.length) return null;
  var soldSh = 0, proceeds = 0;
  p.sells.forEach(function (s) {
    var px = isNum(s.px) ? s.px : (hh ? pfPriceAt(hh.pts, pfDkey(new Date(s.d + 'T12:00:00'))) : null);
    if (isNum(px)) { proceeds += s.sh * px; soldSh += s.sh; }
  });
  if (!soldSh) return null;
  var basisPer = null;
  if (isNum(p.cost)) basisPer = p.cost;
  else if (p.buys && p.buys.length && hh) {
    var tb = 0, ts = 0;
    p.buys.forEach(function (b) { var bp = pfPriceAt(hh.pts, pfDkey(new Date(b.d + 'T12:00:00'))); if (isNum(bp)) { tb += b.sh * bp; ts += b.sh; } });
    if (ts > 0) basisPer = tb / ts;
  }
  var gain = isNum(basisPer) ? proceeds - basisPer * soldSh : null;
  return { proceeds: proceeds, gain: gain, pct: (isNum(gain) && basisPer > 0) ? gain / (basisPer * soldSh) * 100 : null, sh: soldSh };
}
function pfKeyToISO(key) {
  return Math.floor(key / 10000) + '-' + String(Math.floor(key / 100) % 100).padStart(2, '0') + '-' + String(key % 100).padStart(2, '0');
}
function pfLogoErr(img) {
  var fb = img.getAttribute('data-fb');
  if (fb) { img.removeAttribute('data-fb'); img.removeAttribute('crossorigin'); img.src = fb; }
  else img.style.display = 'none';
}
/* A logo can "load" yet be invisible: FMP serves some logos (e.g. RH)
 * as all-white artwork, which vanishes on the white tile and never
 * triggers onerror. Sample the pixels; if nothing visible is darker
 * than near-white, treat it as a failed load and fall back. */
function pfLogoOk(img) {
  try {
    var c = document.createElement('canvas');
    c.width = 24; c.height = 24;
    var ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, 24, 24);
    var px = ctx.getImageData(0, 0, 24, 24).data, visible = 0, nonWhite = 0;
    for (var i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 24) { visible++; if (px[i] < 235 || px[i + 1] < 235 || px[i + 2] < 235) nonWhite++; }
    }
    if (!visible || !nonWhite) pfLogoErr(img);
  } catch (e) { /* no CORS on the fallback CDN: canvas tainted, keep image */ }
}
/* Company logo tile (Justin's rollout, 2026-10-30): white rounded
 * tile, ticker initial behind the image; pfLogoImg/p pfLogoErr give
 * the FMP -> Parqet -> letter fallback chain the Profile tab uses. */
function logoTile(ticker, cls) {
  var t = String(ticker || '?').toUpperCase();
  var base = cls === 'lg' ? 19 : cls === 'sm' ? 13 : 16;
  var f = t.length <= 2 ? 1 : t.length === 3 ? 0.8 : t.length === 4 ? 0.66 : 0.56;
  return '<span class="logo-tile ' + (cls || '') + '" aria-hidden="true"><span class="logo-txt" style="font-size:' + Math.round(base * f) + 'px">' + esc(t) + '</span>' + pfLogoImg(ticker) + '</span>';
}
function pfLogoImg(ticker) {
  return '<img class="pf-logo" loading="lazy" decoding="async" src="https://financialmodelingprep.com/image-stock/' + encodeURIComponent(ticker) + '.png" data-fb="https://assets.parqet.com/logos/symbol/' + encodeURIComponent(ticker) + '?format=png" crossorigin="anonymous" onload="pfLogoOk(this)" onerror="pfLogoErr(this)" alt="">';
}
function pfKv(k, v) { return '<div class="pf-kv"><span>' + k + '</span><b>' + v + '</b></div>'; }

/* ============================== portfolio news ==============================
 * A News view inside the Portfolio tab: the latest headlines for the
 * stocks he actually holds, from Yahoo Finance's per-ticker RSS feeds
 * (through the relay), newest first, each tappable through to the
 * article. Cached on-device for 3 hours; a changed holdings list
 * counts as stale. Parsing is regex-based, same as the relay's own
 * headline reader. */
var PF_NEWS_TTL = 3 * 3600 * 1000;
var pfNewsLoading = false;

function pfNewsDecode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(parseInt(n, 10)); })
    .trim();
}

function parseYahooRss(xml, T) {
  var out = [];
  var itemRe = /<item>([\s\S]*?)<\/item>/g, m;
  while ((m = itemRe.exec(String(xml || ''))) !== null) {
    var body = m[1];
    var title = body.match(/<title>([\s\S]*?)<\/title>/);
    var link = body.match(/<link>([\s\S]*?)<\/link>/);
    var date = body.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    var source = body.match(/<source[^>]*>([\s\S]*?)<\/source>/);
    if (!title || !link) continue;
    var ts = date ? Date.parse(pfNewsDecode(date[1])) : NaN;
    out.push({
      t: T,
      title: pfNewsDecode(title[1]),
      link: pfNewsDecode(link[1]),
      source: source ? pfNewsDecode(source[1]) : '',
      ts: isNum(ts) ? ts : 0
    });
  }
  return out;
}

function pfNewsAgo(ts) {
  if (!ts) return '';
  var mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (mins < 60) return mins + 'm ago';
  var hrs = Math.round(mins / 60);
  if (hrs < 24) return hrs + 'h ago';
  var days = Math.round(hrs / 24);
  return days + (days === 1 ? ' day ago' : ' days ago');
}

function getPfNews() {
  try { return JSON.parse(localStorage.getItem('sr_pfnews_v1') || 'null'); } catch (e) { return null; }
}
function setPfNews(c) { try { localStorage.setItem('sr_pfnews_v1', JSON.stringify(c)); } catch (e) {} }
function pfNewsTickers() {
  return getPortfolio().filter(function (p) { return p.shares > 0 && !pfIsClosed(p); }).map(function (p) { return p.ticker; });
}
function pfNewsStale() {
  var c = getPfNews();
  if (!c) return true;
  if (c.tickersKey !== pfNewsTickers().join(',')) return true;
  return (Date.now() - (c.fetchedAt || 0)) > PF_NEWS_TTL;
}

function renderPfNews() {
  var box = $('pf-news');
  if (!box) return;
  var tickers = pfNewsTickers();
  var head = '<div class="row-between"><span class="scan-h">News for your holdings</span>' +
    '<button type="button" class="btn-mini" id="pf-news-refresh">Refresh</button></div>';
  if (!tickers.length) {
    box.innerHTML = head + '<div class="empty-note"><p>Add a holding and its latest headlines will show up here.</p><div class="ex-row"><button type="button" class="btn-gold" id="pf-news-add">Add a holding</button></div></div>';
  } else {
    var c = getPfNews();
    if (pfNewsLoading) {
      box.innerHTML = head + sklLinesHtml(3);
    } else if (!c || !c.items) {
      box.innerHTML = head + '<div class="status">Tap Refresh to fetch today\'s headlines.</div>';
    } else if (!c.items.length) {
      box.innerHTML = head + '<div class="status">No headlines came back \u2014 try Refresh.</div>';
    } else {
      var updated = c.fetchedAt ? 'Updated ' + pfNewsAgo(c.fetchedAt) : '';
      var newsCols = pfPaletteColors(Math.max(1, tickers.length));
      var rowsHtml = c.items.map(function (it) {
        var meta = [it.source, pfNewsAgo(it.ts)].filter(Boolean).join(' \u00b7 ');
        var col = newsCols[Math.max(0, tickers.indexOf(it.t)) % newsCols.length];
        return '<a class="news-row" href="' + esc(it.link) + '" target="_blank" rel="noopener">' +
          '<span class="pf-avatar news-ava" style="background:' + col + ';color:' + pfInk(col) + '">' + esc(it.t.charAt(0)) + pfLogoImg(it.t) + '</span>' +
          '<span class="news-main"><b>' + esc(it.title) + '</b><span>' + esc(it.t) + (meta ? ' \u00b7 ' + esc(meta) : '') + '</span></span></a>';
      }).join('');
      box.innerHTML = head + (updated ? '<div class="status">' + updated + ' \u00b7 Yahoo Finance</div>' : '') + '<div class="card news-card">' + rowsHtml + '</div>';
    }
  }
  var rb = $('pf-news-refresh');
  if (rb) rb.addEventListener('click', function () { refreshPfNews(true); });
  var ab = $('pf-news-add');
  if (ab) ab.addEventListener('click', function () {
    // Jump to the Overview's add-a-holding form (same open state the
    // toggle controls) and put the cursor in the ticker box.
    pfSetView('overview');
    var fb = $('pf-add-body'), card = document.querySelector('.pf-add-card'), tg = $('pf-add-toggle');
    if (fb && fb.hidden) {
      fb.hidden = false;
      if (card) card.classList.add('open');
      if (tg) tg.setAttribute('aria-expanded', 'true');
    }
    var ti = $('pf-ticker');
    if (ti) { ti.scrollIntoView({ behavior: 'smooth', block: 'center' }); try { ti.focus({ preventScroll: true }); } catch (e) { ti.focus(); } }
  });
}

async function refreshPfNews(force) {
  if (pfNewsLoading) return;
  if (!force && !pfNewsStale()) { renderPfNews(); return; }
  var tickers = pfNewsTickers();
  if (!tickers.length) { renderPfNews(); return; }
  pfNewsLoading = true;
  renderPfNews();
  var per = await Promise.all(tickers.map(async function (T) {
    try {
      var xml = await relayFetch('https://feeds.finance.yahoo.com/rss/2.0/headline?s=' + encodeURIComponent(T) + '&region=US&lang=en-US');
      return parseYahooRss(xml, T).slice(0, 4);
    } catch (e) { return []; }
  }));
  var seen = {}, items = [];
  per.forEach(function (arr) {
    arr.forEach(function (it) {
      if (it.link && !seen[it.link]) { seen[it.link] = 1; items.push(it); }
    });
  });
  items.sort(function (a, b) { return b.ts - a.ts; });
  setPfNews({ fetchedAt: Date.now(), tickersKey: tickers.join(','), items: items.slice(0, 60) });
  pfNewsLoading = false;
  renderPfNews();
}

/* ====================== per-stock news (scorecard + overview) ======================
 * Justin's ask (2026-11-08): the same headlines treatment as the
 * Portfolio News view, but per stock — a "Latest news" section at the
 * bottom of the scorecard and of the watchlist overview drawer. Same
 * Yahoo RSS feed, parser and row markup as the holdings news above.
 * Cached on-device per ticker for 1 hour (device-only, never synced);
 * the section renders as a placeholder and fills in async, and a fetch
 * that resolves after the user moved to another stock never paints. */
var STOCK_NEWS_KEY = 'sr_stocknews_v1';
var STOCK_NEWS_TTL = 3600 * 1000;
var stockNewsPending = {}; // TICKER -> shared in-flight fetch promise

function stockNewsAll() { return lsGet(STOCK_NEWS_KEY, {}); }
function stockNewsEntry(T) {
  var e = stockNewsAll()[T];
  return (e && Array.isArray(e.items)) ? e : null;
}
function saveStockNews(T, items) {
  var all = stockNewsAll();
  all[T] = { fetchedAt: Date.now(), items: items.slice(0, 6) };
  var keys = Object.keys(all).sort(function (a, b) { return (all[b].fetchedAt || 0) - (all[a].fetchedAt || 0); });
  var out = {};
  keys.slice(0, 40).forEach(function (k) { out[k] = all[k]; });
  lsSet(STOCK_NEWS_KEY, out);
}
function stockNewsSectionHtml(scope, T) {
  return '<div class="section-h">Latest <span class="gold-text">news</span></div>' +
    '<div data-stocknews="' + scope + '" data-ticker="' + esc(T) + '">' + sklLinesHtml(2) + '</div>';
}
function stockNewsRowsHtml(items) {
  var col = pfPaletteColors(1)[0];
  return items.map(function (it) {
    var meta = [it.source, pfNewsAgo(it.ts)].filter(Boolean).join(' \u00b7 ');
    return '<a class="news-row" href="' + esc(it.link) + '" target="_blank" rel="noopener">' +
      '<span class="pf-avatar news-ava" style="background:' + col + ';color:' + pfInk(col) + '">' + esc(it.t.charAt(0)) + pfLogoImg(it.t) + '</span>' +
      '<span class="news-main"><b>' + esc(it.title) + '</b><span>' + esc(meta) + '</span></span></a>';
  }).join('');
}
function paintStockNews(scope, T, items) {
  var box = document.querySelector('[data-stocknews="' + scope + '"]');
  if (!box || box.getAttribute('data-ticker') !== T) return;
  if (scope === 'sc' && (!lastStock || lastStock.ticker !== T)) return;
  if (scope === 'ov' && ovTicker !== T) return;
  box.innerHTML = (items && items.length)
    ? '<div class="card news-card">' + stockNewsRowsHtml(items) + '</div>'
    : '<p class="fineprint">No recent headlines.</p>';
}
function fetchStockNews(T) {
  if (stockNewsPending[T]) return stockNewsPending[T];
  var p = relayFetch('https://feeds.finance.yahoo.com/rss/2.0/headline?s=' + encodeURIComponent(T) + '&region=US&lang=en-US')
    .then(function (xml) {
      var items = parseYahooRss(xml, T).slice(0, 6);
      saveStockNews(T, items);
      return items;
    })
    .catch(function () {
      var e = stockNewsEntry(T);
      return e ? e.items : [];
    })
    .then(function (items) { delete stockNewsPending[T]; return items; });
  stockNewsPending[T] = p;
  return p;
}
async function loadStockNews(scope, T) {
  if (!T) return;
  var e = stockNewsEntry(T);
  if (e) {
    paintStockNews(scope, T, e.items);
    if (Date.now() - (e.fetchedAt || 0) <= STOCK_NEWS_TTL) return; // fresh cache: no fetch
  }
  var items = await fetchStockNews(T);
  paintStockNews(scope, T, items);
}

/* ============ Earnings call transcript (2026-11-25) ============
 * A "Latest earnings call" section under Latest news on the
 * scorecard. The relay's /av-transcript serves Alpha Vantage
 * transcripts on Justin's free AV key (hard-cached in the relay's
 * KV, since a published call never changes); on-device we keep
 * the last 3 opened, in sr_tx_v1. The section shows its header
 * with a skeleton while the check runs and removes itself when
 * no transcript exists (2026-11-26: an invisible-until-loaded
 * section read as 'missing' to Justin) -- then offers the full
 * call in a sheet, speaker by speaker. Scorecard only. */
var TX_KEY = 'sr_tx_v1';
function txSectionHtml(T) {
  return '<div data-txsec="' + esc(T) + '"><div class="section-h">Latest earnings <span class="gold-text">call</span></div>' +
    '<div class="card tx-card">' + sklLinesHtml(2) + '</div></div>';
}
function txEntry(T) {
  var all = lsGet(TX_KEY, {});
  var e = all && all[T];
  return (e && e.data && Array.isArray(e.data.transcript)) ? e : null;
}
function txSave(T, payload) {
  try {
    var all = lsGet(TX_KEY, {});
    all[T] = { at: Date.now(), quarter: payload.quarter, data: payload.data };
    var keys = Object.keys(all).sort(function (x, y) { return (all[y].at || 0) - (all[x].at || 0); });
    var out = {};
    keys.slice(0, 3).forEach(function (k) { out[k] = all[k]; });
    lsSet(TX_KEY, out);
  } catch (e) {}
}
function txQuarterLabel(q) {
  var m = /^(\d{4})Q([1-4])$/.exec(q || '');
  return m ? 'Q' + m[2] + ' ' + m[1] : (q || '');
}
async function loadTxSection(d) {
  var T = d && d.ticker;
  if (!T) return;
  var payload = null;
  var e = txEntry(T);
  if (e) payload = { ok: true, quarter: e.quarter, data: e.data };
  else {
    try {
      var r = await fetch(TX_URL + '?t=' + encodeURIComponent(T));
      var jj = await r.json();
      if (jj && jj.ok) { payload = jj; txSave(T, jj); }
    } catch (err) {}
  }
  if (!lastStock || lastStock.ticker !== T) return;
  var box = document.querySelector('[data-txsec="' + T + '"]');
  if (!box) return;
  if (!payload) { box.remove(); return; }
  box.innerHTML = '<div class="section-h">Latest earnings <span class="gold-text">call</span></div>' +
    '<div class="card tx-card"><div class="tx-meta">' + esc(txQuarterLabel(payload.quarter)) + ' earnings call \u00b7 ' + payload.data.transcript.length + ' speaker turns</div>' +
    '<button type="button" class="btn-ghost tx-open">Read the transcript</button></div>';
  var btn = box.querySelector('.tx-open');
  if (btn) btn.addEventListener('click', function () { openTx(d, payload); });
}
function openTx(d, payload) {
  var ov = $('tx-overlay'), body = $('tx-body');
  if (!ov || !body || !payload || !payload.data) return;
  txHl = null;
  txStopSpeak();
  txSumSpeech = '';
  var html = '<div class="hld-title">Earnings call transcript</div><div class="hld-sub">' + esc(d.name || d.ticker) + ' \u00b7 ' + esc(txQuarterLabel(payload.quarter)) + '</div><div id="tx-sum-zone"></div>';
  payload.data.transcript.forEach(function (t, i) {
    html += '<div class="tx-turn" data-txturn="' + i + '"><div class="tx-spk">' + esc(t.speaker || 'Speaker') + '</div><p>' + esc(t.content || '') + '</p></div>';
  });
  html += '<p class="fineprint">Transcript via Alpha Vantage. Machine-generated, so names and figures can contain errors.</p>';
  body.innerHTML = html;
  loadTxSummary(d.ticker, payload.quarter);
  ov.hidden = false;
  setMainLock('tx', true);
  var sheet = $('tx-sheet');
  if (sheet) sheet.scrollTop = 0;
  var txTopBtn = $('tx-top');
  if (txTopBtn) txTopBtn.hidden = true;
}
function closeTx() {
  txStopSpeak();
  var ov = $('tx-overlay');
  if (ov) ov.hidden = true;
  setMainLock('tx', false);
}
function txSumLockHtml() {
  return '<div class="tx-sum-lock"><span class="pro-pill">PRO</span><span class="tx-sum-lock-t">Call summary</span>' +
    '<button type="button" class="btn-ghost pro-unlock">Unlock with Pro</button></div>';
}
function txSumHtml(s) {
  var turnCount = document.querySelectorAll('#tx-body .tx-turn').length;
  var sec = function (title, arr) {
    if (!arr || !arr.length) return '';
    return '<div class="tx-sum-sec">' + esc(title) + '</div><ul class="tx-sum-list">' +
      arr.map(function (b) {
        /* A bullet with a verified sentence citation renders
         * as its own link: the text itself, underlined. Tapping
         * highlights the exact sentence it came from in the
         * transcript below. A bullet without a quote (its point
         * has no single home sentence) renders as plain text --
         * sentence-level or no link at all. */
        if (b && typeof b === 'object' && b.t) {
          var n = parseInt(b.turn, 10);
          if (isNum(n) && n >= 1 && n <= turnCount && b.q) {
            /* An <a>, not a <button>: a button is an atomic
             * inline-block, and WebKit aligns the li marker to an
             * atomic box's LAST line — the bullet dot landed at the
             * end of multi-line citations (Justin's screenshot,
             * 2026-12-01). Inline text keeps the dot on line one. */
            return '<li><a class="tx-sum-link" role="button" tabindex="0" data-txturn="' + (n - 1) + '" data-txq="' + esc(b.q) + '">' + esc(b.t) + '</a></li>';
          }
          return '<li>' + esc(b.t) + '</li>';
        }
        return '<li>' + esc(b) + '</li>';
      }).join('') + '</ul>';
  };
  var txListen = ('speechSynthesis' in window) ? '<button type="button" class="btn-ghost tx-listen">Listen</button>' : '';
  return '<div class="tx-sum"><div class="tx-sum-h fil-sum-h"><span>Call summary</span>' + txListen + '</div>' +
    '<p class="tx-sum-head">' + esc(s.headline) + '</p>' +
    sec('What happened', s.results) + sec('Guidance & outlook', s.guidance) + sec('Watch-outs', s.watch) + '</div>';
}
/* The summary block at the top of the transcript reader. Pro
 * accounts get the written summary (the first Pro open of a call
 * gets it written; after that it is served from the Worker's
 * cache). Everyone else gets the lock row, and free opens never
 * trigger a generation. When no summary can be had, the block
 * quietly removes itself and the transcript stands alone. */
async function loadTxSummary(T, Q) {
  var zone = $('tx-sum-zone');
  if (!zone) return;
  var cached = lsGet(PRO_KEY, null);
  if (!cached) { await refreshProStatus(); zone = $('tx-sum-zone'); if (!zone) return; }
  if (!srPro()) {
    zone.innerHTML = txSumLockHtml();
    bindProLock(zone);
    return;
  }
  zone.innerHTML = workNoteHtml('Writing the call summary', 'Reading the full earnings call first — what happened, the outlook, and the watch-outs. The first write can take up to a minute.') + sklLinesHtml(3);
  try {
    var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
    var r = await fetch(TXSUM_URL + '?t=' + encodeURIComponent(T) + (Q ? '&q=' + encodeURIComponent(Q) : '') + (uid ? '&u=' + encodeURIComponent(uid) : ''), { headers: await srAuthHeaders() });
    var j = await r.json();
    var z = $('tx-sum-zone');
    if (!z) return;
    if (j && j.ok && j.summary) { txSumSpeech = txSpeechText(j.summary); z.innerHTML = txSumHtml(j.summary); wireTxSumLinks(z); wireTxListen(z); return; }
    if (j && j.locked) {
      lsSet(PRO_KEY, { pro: false, ts: Date.now() });
      z.innerHTML = txSumLockHtml();
      bindProLock(z);
      return;
    }
    z.innerHTML = '';
  } catch (e) {
    var z2 = $('tx-sum-zone');
    if (z2) z2.innerHTML = '';
  }
}

/* Call summary Listen (2026-12-01): the read-aloud Justin chose for
 * summaries (phone's own speech, no recorded audio) shipped on the
 * filing summary first; the call summary gets the same treatment
 * here -- same sentence-chunked playback, its own state so the two
 * readers never fight over one button. Bullets carrying a sentence
 * citation ({t, turn, q}) speak their text only. */
var txSumSpeech = '';
var txSpeechOn = false;
function txSpeechText(s) {
  var parts = [String(s.headline || '')];
  var add = function (label, arr) {
    if (arr && arr.length) {
      parts.push(label);
      arr.forEach(function (b) { parts.push(String((b && typeof b === 'object' && b.t) ? b.t : b)); });
    }
  };
  add('What happened.', s.results);
  add('Guidance and outlook.', s.guidance);
  add('Watch-outs.', s.watch);
  return parts.join(' ');
}
/* Shared read-aloud engine for both summary surfaces (hardened for
 * iOS, 2026-12-01, after Justin heard nothing from the transcript
 * Listen button): sentences play ONE at a time, chained on end —
 * iOS drops bulk-queued utterances; every utterance stays referenced
 * for the session's life (an unreferenced one can be collected
 * before it speaks); the synth is resumed before each sentence (it
 * can sit paused after an interruption); an English voice and full
 * volume are pinned when a voice list is available; and the first
 * sentence waits a beat after cancel(), which iOS needs to not
 * swallow it. One session at a time across both surfaces: starting
 * one resets the other's button. */
var srSpeakSess = null;
function srSpeakChunks(text) {
  var parts = [], cur = '', ci, cc;
  for (ci = 0; ci < text.length; ci++) {
    cc = text[ci];
    cur += cc;
    if ((cc === '.' || cc === '!' || cc === '?') && ci + 1 < text.length &&
        /\s/.test(text[ci + 1]) && /[A-Z\"'(]/.test(text[ci + 2] || '')) {
      parts.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.length ? parts : [text];
}
function srSpeakStop() {
  var s = srSpeakSess;
  srSpeakSess = null;
  try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch (e) {}
  if (s && s.onReset) { try { s.onReset(); } catch (e) {} }
}
function srSpeakPickVoice() {
  try {
    var vs = speechSynthesis.getVoices() || [], fb = null, i, v;
    for (i = 0; i < vs.length; i++) {
      v = vs[i];
      if (v.lang && v.lang.indexOf('en') === 0) { if (v.default) return v; if (!fb) fb = v; }
    }
    return fb;
  } catch (e) { return null; }
}
function srSpeakStart(owner, text, onReset) {
  if (!('speechSynthesis' in window) || !text) return false;
  if (typeof mpStop === 'function' && mpState.mode !== 'idle') mpStop(true);
  srSpeakStop();
  var sess = { owner: owner, onReset: onReset, parts: srSpeakChunks(text), idx: 0, utterances: [], voice: srSpeakPickVoice() };
  srSpeakSess = sess;
  function next() {
    if (srSpeakSess !== sess) return;
    if (sess.idx >= sess.parts.length) { srSpeakSess = null; if (onReset) { try { onReset(); } catch (e) {} } return; }
    if (!sess.voice) sess.voice = srSpeakPickVoice();
    var u = new SpeechSynthesisUtterance(sess.parts[sess.idx++]);
    u.rate = 1;
    u.volume = 1;
    u.lang = 'en-US';
    if (sess.voice) u.voice = sess.voice;
    u.onend = function () { setTimeout(next, 30); };
    u.onerror = function () { setTimeout(next, 30); };
    sess.utterances.push(u);
    try { speechSynthesis.resume(); } catch (e) {}
    try { speechSynthesis.speak(u); } catch (e) { setTimeout(next, 30); }
  }
  try { speechSynthesis.cancel(); } catch (e) {}
  setTimeout(next, 60);
  return true;
}
function txResetSpeakUi() {
  txSpeechOn = false;
  var b = document.querySelector('.tx-listen');
  if (b) b.textContent = 'Listen';
}
function txStopSpeak() {
  if (srSpeakSess && srSpeakSess.owner === 'tx') { srSpeakStop(); return; }
  txResetSpeakUi();
}
function txSpeakToggle() {
  if (!('speechSynthesis' in window)) return;
  if (txSpeechOn) { txStopSpeak(); return; }
  if (!txSumSpeech) return;
  if (srSpeakStart('tx', txSumSpeech, txResetSpeakUi)) {
    txSpeechOn = true;
    var b = document.querySelector('.tx-listen');
    if (b) b.textContent = 'Stop';
  }
}
function wireTxListen(scope) {
  if (!scope) return;
  var b = scope.querySelector('.tx-listen');
  if (b) b.addEventListener('click', txSpeakToggle);
}

/* Filing summary (2026-11-28): the plain-language summary of the
 * latest 10-K / 10-Q at the top of the statements sheet, above the
 * tables. Pro-only like the call summary (the first Pro open gets
 * it written by the Worker; after that it is served from the
 * Worker's cache). Everyone else gets the lock row, and free opens
 * never trigger a generation. When no summary can be had, the
 * block quietly removes itself and the statements stand alone.
 * The Listen button reads the summary aloud with the phone's own
 * speech (Justin's call: read-aloud summaries, no recorded audio)
 * -- no audio is generated or stored anywhere. */
var filSumSession = { T: null, html: null, speech: '' };
var filSpeechOn = false;

function filSumLockHtml(j) {
  var meta = (j && j.form) ? ' <span class="fil-sum-meta">' + esc(j.form) + '</span>' : '';
  return '<div class="tx-sum-lock"><span class="pro-pill">PRO</span><span class="tx-sum-lock-t">Filing summary' + meta + '</span>' +
    '<button type="button" class="btn-ghost pro-unlock">Unlock with Pro</button></div>';
}
function filSumDate(iso) {
  try {
    var d = new Date(String(iso) + 'T12:00:00');
    if (isNaN(d.getTime())) return String(iso || '');
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch (e) { return String(iso || ''); }
}
function filSumHtml(j) {
  var s = j.summary;
  var sec = function (title, arr) {
    if (!arr || !arr.length) return '';
    return '<div class="tx-sum-sec">' + esc(title) + '</div><ul class="tx-sum-list">' +
      arr.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>';
  };
  var when = j.form ? ' <span class="fil-sum-meta">' + esc(j.form) + (j.filed ? ' \u00b7 filed ' + esc(filSumDate(j.filed)) : '') + '</span>' : '';
  var listen = ('speechSynthesis' in window) ? '<button type="button" class="btn-ghost fil-listen">Listen</button>' : '';
  return '<div class="tx-sum fil-sum"><div class="tx-sum-h fil-sum-h"><span>Filing summary' + when + '</span>' + listen + '</div>' +
    '<div class="tx-sum-head">' + esc(s.headline) + '</div>' +
    sec('What changed', s.changed) + sec('Numbers that matter', s.numbers) + sec('Watch-outs', s.watch) + '</div>';
}
function filSpeechText(s) {
  var parts = [String(s.headline || '')];
  var add = function (label, arr) {
    if (arr && arr.length) { parts.push(label); arr.forEach(function (b) { parts.push(String(b)); }); }
  };
  add('What changed.', s.changed);
  add('Numbers that matter.', s.numbers);
  add('Watch-outs.', s.watch);
  return parts.join(' ');
}
function filResetSpeakUi() {
  filSpeechOn = false;
  var b = document.querySelector('.fil-listen');
  if (b) b.textContent = 'Listen';
}
function filStopSpeak() {
  if (srSpeakSess && srSpeakSess.owner === 'fil') { srSpeakStop(); return; }
  filResetSpeakUi();
}
function filSpeakToggle() {
  if (!('speechSynthesis' in window)) return;
  if (filSpeechOn) { filStopSpeak(); return; }
  if (!filSumSession.speech) return;
  /* Sentence-sized utterances via the shared engine: one long
   * utterance gets cut off by mobile speech engines, and the
   * splitter never cuts at a decimal point ($77.7 billion stays
   * whole) - see srSpeakChunks. */
  if (srSpeakStart('fil', filSumSession.speech, filResetSpeakUi)) {
    filSpeechOn = true;
    var b = document.querySelector('.fil-listen');
    if (b) b.textContent = 'Stop';
  }
}
function wireFilListen(scope) {
  if (!scope) return;
  var b = scope.querySelector('.fil-listen');
  if (b) b.addEventListener('click', filSpeakToggle);
}
async function loadFilSummary(T) {
  var zone = $('fil-sum-zone');
  if (!zone) return;
  var cached = lsGet(PRO_KEY, null);
  if (!cached) { await refreshProStatus(); zone = $('fil-sum-zone'); if (!zone) return; }
  if (!stmtState || stmtState.T !== T) return;
  if (!srPro()) {
    filSumSession = { T: T, html: filSumLockHtml(), speech: '' };
    zone.innerHTML = filSumSession.html;
    bindProLock(zone);
    return;
  }
  zone.innerHTML = workNoteHtml('Writing the filing summary', 'Reading the newest annual or quarterly report first — what changed, the numbers that matter, and the watch-outs. The first write can take up to a minute.') + sklLinesHtml(3);
  try {
    var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
    var r = await fetch(FILSUM_URL + '?t=' + encodeURIComponent(T) + (uid ? '&u=' + encodeURIComponent(uid) : ''), { headers: await srAuthHeaders() });
    var j = await r.json();
    var z = $('fil-sum-zone');
    if (!z || !stmtState || stmtState.T !== T) return;
    if (j && j.ok && j.summary) {
      filSumSession = { T: T, html: filSumHtml(j), speech: filSpeechText(j.summary) };
      z.innerHTML = filSumSession.html;
      wireFilListen(z);
      return;
    }
    if (j && j.locked) {
      lsSet(PRO_KEY, { pro: false, ts: Date.now() });
      filSumSession = { T: T, html: filSumLockHtml(j), speech: '' };
      z.innerHTML = filSumSession.html;
      bindProLock(z);
      return;
    }
    filSumSession = { T: T, html: '', speech: '' };
    z.innerHTML = '';
  } catch (e) {
    var z2 = $('fil-sum-zone');
    if (z2) z2.innerHTML = '';
  }
}

/* About late fill (2026-12-05): the company description loads in
 * fetchStock's slow business stage, so a first paint -- or a view
 * whose About fetch lost its relay race -- can show the scorecard
 * with no About paragraph at all, and nothing ever retried it
 * (Justin, on AAPL: "Where is the about section"). When a render
 * has no About, fetch just that piece again in the background and
 * slip the paragraph in above the briefing zone when it lands;
 * the scorecard cache record is patched too, so the next render
 * has it from the start. */
var aboutLateRunning = {};
async function loadAboutLate(T) {
  if (aboutLateRunning[T]) return;
  aboutLateRunning[T] = true;
  try {
    var html = await relayFetch('https://stockanalysis.com/stocks/' + encodeURIComponent(T) + '/', {
      timeout: 20000,
      validate: function (t) { return t.indexOf('About ' + T + '</h2>') !== -1; }
    });
    var about = parseSAAbout(html);
    if (!about) return;
    var cache = lsGet(CACHE_KEY, {});
    if (cache[T] && cache[T].data && !cache[T].data.about) {
      cache[T].data.about = about;
      lsSet(CACHE_KEY, cache);
    }
    if (!lastStock || lastStock.ticker !== T) return;
    var zone = $('sc-brief-zone');
    if (!zone || document.getElementById('sc-about')) return;
    lastStock.about = about;
    var abLong = about.length > 240;
    var tpl = document.createElement('template');
    tpl.innerHTML = '<div class="sc-about' + (abLong ? ' clamp' : '') + '" id="sc-about">' + esc(about) + '</div>' +
      (abLong ? '<button type="button" class="sc-about-btn" data-about-toggle aria-expanded="false">Read more</button>' : '');
    while (tpl.content.firstChild) zone.parentNode.insertBefore(tpl.content.firstChild, zone);
  } catch (e) {
    /* the paragraph simply stays missing on this view */
  }
  aboutLateRunning[T] = false;
}

/* Company briefing (Justin's ask, 2026-12-05): every important
 * point about the stock -- what it does, how the business is doing,
 * the scores and why, the outlook, the risks, anything timely --
 * written by the Worker as spoken prose and read aloud by the
 * phone's own speech, like the earnings-call summary's Listen. The
 * app sends a fact sheet built from the data already on screen; the
 * Worker may only use those facts. Pro-only like the other written
 * outputs: a Pro first view generates it, then the Worker's 24h
 * cache serves it; everyone else gets the lock row, and when no
 * briefing can be had the block quietly removes itself. */
var briefSession = { T: null, speech: '' };
var briefSpeechOn = false;

function briefLockHtml() {
  return '<div class="tx-sum-lock"><span class="pro-pill">PRO</span><span class="tx-sum-lock-t">Company briefing</span>' +
    '<button type="button" class="btn-ghost pro-unlock">Unlock with Pro</button></div>';
}
function briefHtml(j) {
  var listen = '<button type="button" class="btn-ghost brief-listen">Listen</button>';
  var hide = '<button type="button" class="btn-ghost brief-hide" aria-expanded="false">Show</button>';
  return '<div class="tx-sum brief-sum collapsed"><div class="tx-sum-h fil-sum-h"><span>Company briefing</span><span class="brief-eq" hidden><span></span><span></span><span></span></span>' + listen + hide + '</div>' +
    (j.paras || []).map(function (p) { return '<p class="brief-p">' + esc(p) + '</p>'; }).join('') + '</div>';
}
function briefFactsText(d) {
  /* Two fact sheets for the briefing's two separately cached parts
   * (Justin's cache policy, 2026-12-05): LS feeds the STORY (the
   * business, its health, the SWOT, the risks -- cached 30 days or
   * until the next earnings lands); LN feeds the NUMBERS (price,
   * scores, projected return, earnings date -- refreshed by the
   * app's 5% rule or at 30 days). The returned basis is the live
   * numbers snapshot the 5% rule is judged against next visit. */
  var LS = [], LN = [];
  LS.push('Company: ' + (d.companyName || d.ticker) + ' (' + d.ticker + ')' + (d.sector ? ', ' + d.sector : '') + (d.industry ? ' / ' + d.industry : ''));
  if (d.about) LS.push('About: ' + String(d.about).slice(0, 600));
  if (d.bizSegs && d.bizSegs.length) {
    LS.push('Revenue mix: ' + d.bizSegs.slice(0, 5).map(function (s) { return s.name + ' ' + fmtNum(s.pct, 0) + ' percent'; }).join(', '));
  }
  if (isNum(d.price)) {
    var mline = 'Share price: ' + fmtMoney(d.price);
    if (isNum(d.marketCap)) mline += '. Market cap: ' + fmtCap(d.marketCap);
    if (isNum(d.pctBelowHigh) && d.pctBelowHigh > 0) mline += '. The stock trades ' + fmtNum(d.pctBelowHigh, 0) + ' percent below its 52-week high';
    LN.push(mline + '.');
  }
  var sc = scoreStock(d, STD_W), rk = riskScore(d, STD_W);
  var cc = overallCachedCagr(d.ticker, d.price);
  var ov = overallScore(d, cc.cagr);
  if (sc.score != null) LN.push('Value score: ' + sc.score + ' out of 100 (verdict: ' + sc.verdict + ').');
  if (rk.score != null) LN.push('Safety score: ' + (100 - rk.score) + ' out of 100 (higher means safer).');
  if (ov != null) LN.push('Overall score: ' + ov + ' out of 100.');
  function drivers(factors, label) {
    var fs = (factors || []).filter(function (f) { return f.max > 0; }).slice().sort(function (a, b) { return (b.pts / b.max) - (a.pts / a.max); });
    if (!fs.length) return;
    var fmtF = function (f) { return f.name + ' (' + f.display + ', ' + f.pts + ' of ' + f.max + ' points)'; };
    var line = label + ' score, strongest factors: ' + fs.slice(0, 2).map(fmtF).join('; ');
    var weak = fs.slice(2).filter(function (f) { return (f.pts / f.max) < 0.5; }).slice(-2);
    if (weak.length) line += '. Weakest: ' + weak.map(fmtF).join('; ');
    LN.push(line + '.');
  }
  drivers(sc.factors, 'Value');
  drivers(rk.factors, 'Safety');
  var fin = [];
  if (isNum(d.profitMargin)) fin.push('profit margin ' + fmtNum(d.profitMargin, 1) + ' percent');
  if (isNum(d.grossMargin)) fin.push('gross margin ' + fmtNum(d.grossMargin, 1) + ' percent');
  if (isNum(d.epsGrowthNextY)) fin.push('earnings expected to grow ' + fmtNum(d.epsGrowthNextY, 0) + ' percent next year');
  if (isNum(d.debtEq)) fin.push('debt to equity ' + fmtNum(d.debtEq, 2));
  if (isNum(d.beta)) fin.push('beta ' + fmtNum(d.beta, 2));
  if (fin.length) LS.push('Key figures: ' + fin.join(', ') + '.');
  if (isNum(d.epsTTM)) LS.push('Earnings per share over the last twelve months: $' + fmtNum(d.epsTTM, 2) + '.');
  var fc = (d.epsForecasts || []).filter(function (r) { return r && isNum(r.eps); }).slice(0, 4);
  if (fc.length) {
    LS.push('Analyst earnings forecasts: ' + fc.map(function (r) {
      return 'fiscal ' + r.fiscalEnd + ' $' + fmtNum(r.eps, 2) + (isNum(r.n) && r.n > 0 ? ' (' + r.n + ' analysts)' : '');
    }).join(', ') + '.');
  }
  var cagr = isNum(cc.cagr) ? cc.cagr : wlProjectCagr(d);
  if (isNum(cagr)) LN.push('Projection: at today\'s price the app\'s base case works out to about ' + fmtNum(cagr, 1) + ' percent a year over the next four years, dividends reinvested.');
  var swB = buildSwot(d);
  var swParts = [];
  var swKeep = function (s) { return !/52-week high|1-yr target|analysts' 1-yr|PEG|upside from here|scorecard still rates/i.test(s); };
  if (swB.S.some(swKeep)) swParts.push('Strengths: ' + swB.S.filter(swKeep).join(' '));
  if (swB.W.some(swKeep)) swParts.push('Weaknesses: ' + swB.W.filter(swKeep).join(' '));
  if (swB.O.some(swKeep)) swParts.push('Opportunities: ' + swB.O.filter(swKeep).join(' '));
  if (swB.T.some(swKeep)) swParts.push('Threats: ' + swB.T.filter(swKeep).join(' '));
  if (swParts.length) LS.push('SWOT from the numbers: ' + swParts.join(' '));
  var flags = flagsFor(d);
  if (flags.length) LS.push('Watch-outs: ' + flags.map(function (f) { return f.name + ' -- ' + f.why; }).join(' '));
  if (isNum(d.divYield) && d.divYield > 0) LS.push('Dividend yield: ' + fmtNum(d.divYield, 2) + ' percent a year.');
  if (d.earnNext) LN.push('Next earnings report date: ' + d.earnNext + '.');
  return {
    story: LS.join('\n'),
    nums: LN.join('\n'),
    basis: {
      price: isNum(d.price) ? d.price : null,
      value: sc.score,
      safety: rk.score != null ? 100 - rk.score : null,
      overall: ov,
      cagr: isNum(cagr) ? cagr : null
    }
  };
}
function briefResetSpeakUi() {
  briefSpeechOn = false;
  var b = document.querySelector('.brief-listen');
  if (b) b.textContent = 'Listen';
}
function briefStopSpeak() {
  if (mpState.mode !== 'idle') { mpStop(true); return; }
  if (srSpeakSess && srSpeakSess.owner === 'brief') { srSpeakStop(); return; }
  briefResetSpeakUi();
}
function briefSpeakToggle() {
  if (mpState.mode === 'loading') return;
  if (mpState.mode === 'playing' || mpState.mode === 'paused') {
    if (mpState.T === briefSession.T) { mpToggle(); return; }
    mpStop(true);
  }
  if (briefSpeechOn) { briefStopSpeak(); return; }
  if (!briefSession.speech) return;
  mpStartBrief();
}

/* The briefing's AI voice + Spotify-style mini player (Justin's
 * build, 2026-12-06, from his Spotify screenshot). The Worker
 * speaks the briefing once with a real voice (Deepgram Aura on the
 * free Workers AI allowance -- $0) and caches the MP3; this player
 * streams it as plain media, so iOS plays it with the ringer OFF,
 * which the phone speech engine never could. The audio URL carries
 * a hash of the exact speech text (same FNV-1a the Worker uses),
 * so the voice always matches the words on screen. First listen on
 * a fresh briefing generates the audio on demand; if that fails
 * for any reason, Listen falls back to the phone voice -- it never
 * dead-ends. */
var BRIEF_AUDIO_BASE = 'https://api.mispricedstocks.app/briefing-audio';
var mpState = { el: null, T: null, mode: 'idle', genTried: false };

function briefTextHashClient(text) {
  var t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
  var h = 0x811c9dc5;
  for (var i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
  return ('0000000' + h.toString(16)).slice(-8);
}
function mpEl() {
  if (!mpState.el) {
    var el = new Audio();
    el.preload = 'auto';
    el.addEventListener('timeupdate', mpPaintProgress);
    el.addEventListener('playing', function () {
      if (mpState.mode === 'loading') { mpState.mode = 'playing'; mpSyncUi(); }
    });
    el.addEventListener('pause', function () {
      if (mpState.mode === 'playing' && mpState.el && !mpState.el.ended) { mpState.mode = 'paused'; mpSyncUi(); }
    });
    el.addEventListener('ended', function () { mpStop(true); });
    el.addEventListener('error', function () { mpOnAudioError(); });
    mpState.el = el;
  }
  return mpState.el;
}
function mpPaintProgress() {
  var el = mpState.el, f = $('mp-prog-fill');
  if (el && f && el.duration > 0) f.style.width = (el.currentTime / el.duration * 100) + '%';
}
function mpSyncUi() {
  var bar = $('mp-bar');
  if (!bar) return;
  var active = mpState.mode === 'playing' || mpState.mode === 'paused' || mpState.mode === 'loading';
  bar.hidden = !active;
  var ico = $('mp-toggle-ico');
  if (ico) ico.innerHTML = mpState.mode === 'playing'
    ? '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/>'
    : '<path d="M8 5v14l11-7z"/>';
  var tg = $('mp-toggle');
  if (tg) tg.setAttribute('aria-label', mpState.mode === 'playing' ? 'Pause playback' : 'Resume playback');
  var b = document.querySelector('.brief-listen');
  if (b && briefSession.T === mpState.T) {
    b.textContent = mpState.mode === 'playing' ? 'Pause' : (mpState.mode === 'paused' ? 'Resume' : 'Listen');
  }
  var eq = document.querySelector('.brief-eq');
  if (eq) eq.hidden = !(mpState.mode === 'playing' && briefSession.T === mpState.T);
}
function mpStop(finished) {
  var el = mpState.el;
  if (el) {
    try { el.pause(); } catch (e) {}
    try { el.currentTime = 0; } catch (e) {}
  }
  mpState.mode = 'idle';
  mpState.T = null;
  mpState.genTried = false;
  var f = $('mp-prog-fill');
  if (f) f.style.width = '0%';
  mpSyncUi();
  briefResetSpeakUi();
}
function mpToggle() {
  var el = mpEl();
  if (mpState.mode === 'playing') { el.pause(); mpState.mode = 'paused'; }
  else if (mpState.mode === 'paused') { var p = el.play(); if (p && p.catch) p.catch(function () {}); mpState.mode = 'playing'; }
  mpSyncUi();
}
function mpFallbackSpeak() {
  var T = mpState.T;
  mpStop(true);
  if (briefSession.T === T && briefSession.speech &&
      srSpeakStart('brief', briefSession.speech, briefResetSpeakUi)) {
    briefSpeechOn = true;
    var b = document.querySelector('.brief-listen');
    if (b) b.textContent = 'Stop';
  }
}
async function mpGenerate() {
  var T = mpState.T, text = briefSession.speech;
  try {
    var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
    var r = await fetch(BRIEF_AUDIO_BASE, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()),
      body: JSON.stringify({ ticker: T, u: uid, text: text })
    });
    var j = await r.json();
    if (!j || !j.ok || mpState.T !== T) { if (mpState.T === T) mpFallbackSpeak(); return; }
    var el = mpEl();
    el.src = BRIEF_AUDIO_BASE + '/' + T + '/' + briefTextHashClient(text) + '?g=1';
    el.load();
    var p = el.play();
    if (p && p.catch) p.catch(function () { /* the bar stays up in Resume state */ });
  } catch (e) {
    if (mpState.T === T) mpFallbackSpeak();
  }
}
function mpOnAudioError() {
  if (mpState.mode !== 'loading') return;
  if (!mpState.genTried) { mpState.genTried = true; mpGenerate(); return; }
  mpFallbackSpeak();
}
function mpStartBrief() {
  var T = briefSession.T, text = briefSession.speech;
  if (!T || !text) return;
  if (srSpeakSess && srSpeakSess.owner === 'brief') srSpeakStop();
  briefSpeechOn = false;
  var el = mpEl();
  mpState.T = T;
  mpState.mode = 'loading';
  mpState.genTried = false;
  var art = $('mp-art');
  if (art) art.innerHTML = pfLogoImg(T);
  var sub = $('mp-sub');
  if (sub) sub.textContent = (lastStock && lastStock.ticker === T && lastStock.companyName) ? lastStock.companyName : T;
  mpSyncUi();
  /* Play is called inside the tap, with the file URL built from
   * the text hash: a cached briefing starts instantly, and iOS
   * keeps the gesture unlock for the element either way. */
  el.src = BRIEF_AUDIO_BASE + '/' + T + '/' + briefTextHashClient(text);
  var p = el.play();
  if (p && p.catch) p.catch(function () {});
}
function mpWire() {
  var tg = $('mp-toggle'), cl = $('mp-close');
  if (tg) tg.addEventListener('click', function () { if (mpState.mode === 'playing' || mpState.mode === 'paused') mpToggle(); });
  if (cl) cl.addEventListener('click', function () { mpStop(true); });
}
function wireBriefListen(scope) {
  if (!scope) return;
  try { mpSyncUi(); } catch (e) {}
  var b = scope.querySelector('.brief-listen');
  if (b) b.addEventListener('click', briefSpeakToggle);
  var h = scope.querySelector('.brief-hide');
  if (h) h.addEventListener('click', function () { briefHideToggle(h); });
}
/* Hide/Show for the generated briefing (Justin's ask, 2026-12-05;
 * default flipped 2026-12-06, also his ask): the card renders
 * COLLAPSED -- header row only (title, Listen, Show) -- and the
 * full text displays only when Show is clicked. Hide folds it
 * back to the one-line header. */
function briefHideToggle(btn) {
  var card = btn.closest('.brief-sum');
  if (!card) return;
  var collapsed = card.classList.toggle('collapsed');
  btn.textContent = collapsed ? 'Show' : 'Hide';
  btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}
/* The briefing's loading state (Justin's spec, 2026-12-05, from
 * his screen recording of Claude): ONE line at a time -- a small
 * three-dot pulse, a single status line whose text REPLACES the
 * previous one as the work moves on, a shimmer sweeping across
 * the text, and a trailing chevron. No stacked list, no checks,
 * no paragraph. The generation is a single server job, so the
 * lines rotate on a reading-pace timer and the last one holds
 * until the briefing lands. */
var BRIEF_LINES = [
  'Reading what the company does',
  'Checking the value and safety scores',
  'Working out the projected return',
  'Looking for the risks and watch-outs',
  'Writing it up to be read aloud'
];
var briefLineTimer = null;
var briefLineIdx = 0;
function briefLineHtml() {
  var label = BRIEF_LINES[briefLineIdx];
  return '<div class="brief-line"><span class="brief-dots"><i></i><i></i><i></i></span>' +
    '<span class="brief-line-t">' + esc(label) + '<span class="brief-line-shine" aria-hidden="true">' + esc(label) + '</span></span>' +
    '<span class="brief-chev">\u203a</span></div>';
}
function briefLineStart(zone) {
  briefLineStop();
  briefLineIdx = 0;
  zone.innerHTML = briefLineHtml();
  briefLineTimer = setInterval(function () {
    var z = $('sc-brief-zone');
    if (!z || !z.querySelector('.brief-line')) { briefLineStop(); return; }
    if (briefLineIdx < BRIEF_LINES.length - 1) {
      briefLineIdx++;
      z.innerHTML = briefLineHtml();
    }
  }, 2000);
}
function briefLineStop() {
  if (briefLineTimer) { clearInterval(briefLineTimer); briefLineTimer = null; }
}

/* Robinhood-style option sheets (Justin's ask, 2026-12-06): every
 * dropdown in the app opens a bottom sheet -- title, one row per
 * option, a gold check on the current choice -- instead of the
 * native select menu. The underlying <select> stays in the DOM and
 * keeps owning the value: picking a row sets it and fires change,
 * so every existing handler and saved preference works untouched. */
function pkEnsure() {
  var ov = $('pk-overlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'pk-overlay';
  ov.hidden = true;
  ov.innerHTML = '<div class="pk-sheet" role="dialog" aria-modal="true"><div class="pk-grab"></div><div class="pk-title"></div><div class="pk-opts"></div></div>';
  document.body.appendChild(ov);
  ov.addEventListener('pointerdown', function (e) { if (e.target === ov) pkClose(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') pkClose(); });
  return ov;
}
function pkOpen(cfg) {
  var ov = pkEnsure();
  ov.querySelector('.pk-title').textContent = cfg.title || 'Choose';
  var box = ov.querySelector('.pk-opts');
  box.innerHTML = cfg.options.map(function (o) {
    return '<button type="button" class="pk-opt' + (o.danger ? ' danger' : '') + '" data-pk-v="' + esc(o.v) + '"><span>' + esc(o.label) + '</span>' +
      (o.v === cfg.value ? '<span class="pk-check">\u2713</span>' : '') + '</button>';
  }).join('');
  box.querySelectorAll('[data-pk-v]').forEach(function (b) {
    b.addEventListener('click', function () {
      var v = b.getAttribute('data-pk-v');
      pkClose();
      if (cfg.onPick) cfg.onPick(v);
    });
  });
  ov.hidden = false;
  requestAnimationFrame(function () { requestAnimationFrame(function () { ov.classList.add('on'); }); });
}
function pkClose() {
  var ov = $('pk-overlay');
  if (!ov || ov.hidden) return;
  ov.classList.remove('on');
  setTimeout(function () { ov.hidden = true; }, 240);
}
function pkEnhanceSelect(sel) {
  if (sel._pkBound) return;
  sel._pkBound = true;
  function openSheet() {
    pkOpen({
      title: sel.getAttribute('data-pk-title') || sel.getAttribute('aria-label') || 'Choose',
      options: Array.prototype.map.call(sel.options, function (o) { return { v: o.value, label: o.textContent }; }),
      value: sel.value,
      onPick: function (v) {
        if (sel.value !== v) {
          sel.value = v;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });
  }
  sel.addEventListener('pointerdown', function (e) { e.preventDefault(); openSheet(); });
  sel.addEventListener('mousedown', function (e) { e.preventDefault(); });
  sel.addEventListener('click', function (e) { e.preventDefault(); });
  sel.addEventListener('keydown', function (e) {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); openSheet(); }
  });
}

/* Pull-to-refresh (Justin's ask, 2026-12-06): swipe down from the
 * very top of a tab, Instagram-style, and that tab's data reloads.
 * It replaces the Refresh prices buttons, removed the same day.
 * Only tabs with something to refresh engage; form fields and the
 * chart zoomer keep their own touch behaviour, and sheets live
 * outside <main> so they never see the gesture. */
var PTR_THRESHOLD = 56;
function ptrAction() {
  var active = document.querySelector('.tab.active');
  if (!active) return null;
  switch (active.id) {
    case 'tab-watchlist': return function () { return renderWatchlist(true); };
    case 'tab-portfolio': return function () { return renderPortfolio(true); };
    case 'tab-market': return function () { return loadMarket(true); };
    case 'tab-scorecard': return lastStock ? function () { return runSearch(lastStock.ticker, true); } : null;
    case 'tab-tools':
      if (document.querySelector('#tool-pj.active')) return function () { return loadProjectionTicker(); };
      if (document.querySelector('#tool-charts.active')) return function () { return loadQm(); };
      if (document.querySelector('#tool-cmp.active')) return function () { return runCompare(); };
      if (document.querySelector('#tool-scr.active')) return function () { return runScreener(); };
      return null;
    default: return null;
  }
}
function ptrInit() {
  var main = document.querySelector('main');
  if (!main || $('ptr-ind')) return;
  var ind = document.createElement('div');
  ind.id = 'ptr-ind';
  ind.setAttribute('aria-hidden', 'true');
  ind.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
  document.body.appendChild(ind);
  var startY = null, startX = null, pull = 0, action = null, busy = false, claimed = false;
  function paint() {
    ind.style.opacity = String(Math.min(1, pull / PTR_THRESHOLD));
    ind.style.transform = 'translate(-50%, ' + (pull - 52) + 'px) rotate(' + (pull * 2.6) + 'deg)';
  }
  function reset() {
    pull = 0;
    ind.style.opacity = '0';
    ind.style.transform = 'translate(-50%, -52px)';
  }
  /* Capture phase on purpose: the watchlist scan card's swipe
   * pager swallows touchmoves in the bubble phase, and it sits
   * exactly where a pull starts. PTR watches first and claims
   * only a clearly vertical downward pull (dy dominant), so
   * horizontal swipes and chart scrubs are never stolen. */
  main.addEventListener('touchstart', function (e) {
    if (busy || main.scrollTop > 0 || e.touches.length !== 1) { startY = null; return; }
    var t = e.target;
    if (t.closest && t.closest('input, textarea, select, canvas, .qm-zoomer')) { startY = null; return; }
    action = ptrAction();
    startY = action ? e.touches[0].clientY : null;
    startX = action ? e.touches[0].clientX : null;
    pull = 0; claimed = false;
  }, { passive: true, capture: true });
  main.addEventListener('touchmove', function (e) {
    if (startY === null || busy) return;
    var dy = e.touches[0].clientY - startY;
    var dx = e.touches[0].clientX - startX;
    if (!claimed && dy > 12 && dy > Math.abs(dx) * 1.4) claimed = true;
    if (!claimed) { pull = 0; return; }
    e.stopPropagation();
    if (dy <= 0) { pull = 0; paint(); return; }
    if (main.scrollTop > 0) { startY = null; reset(); return; }
    pull = Math.min(96, dy * 0.45);
    paint();
    if (e.cancelable) e.preventDefault();
  }, { passive: false, capture: true });
  /* If the browser cancels the stream mid-pull (the touch target
   * was re-rendered out from under the finger, or the OS took the
   * gesture), never leave the badge frozen on screen. */
  main.addEventListener('touchcancel', function () {
    if (busy) return;
    startY = null; claimed = false; reset();
  }, { capture: true });
  main.addEventListener('touchend', function (e) {
    if (startY === null) return;
    startY = null;
    if (claimed) e.stopPropagation();
    claimed = false;
    if (pull < PTR_THRESHOLD || !action) { reset(); return; }
    busy = true;
    ind.style.opacity = '1';
    ind.style.transform = 'translate(-50%, 10px)';
    ind.classList.add('ptr-on');
    var t0 = Date.now();
    var done = function () {
      var wait = Math.max(0, 650 - (Date.now() - t0));
      setTimeout(function () { ind.classList.remove('ptr-on'); reset(); busy = false; }, wait);
    };
    try { var r = action(); if (r && r.then) r.then(done, done); else done(); }
    catch (err) { done(); }
  }, { capture: true });
}

var briefInFlight = {};
async function loadBriefing(d) {
  var zone = $('sc-brief-zone');
  if (!zone) return;
  /* Never fire on the fast-stage partial render (found 2026-12-06):
   * its scores are preliminary, so a request from it generated the
   * briefing from half-loaded facts AND stored a preliminary basis
   * -- the real scores then tripped the 5% rule on the very next
   * paint, regenerating the numbers segment and making the cache
   * look broken. The complete render follows within seconds and
   * makes the one real request; until then the zone just shows
   * the loading line. One in-flight request per ticker, shared by
   * any render that arrives while it runs. */
  if (d.partial) { briefLineStart(zone); return; }
  if (briefInFlight[d.ticker]) return briefInFlight[d.ticker];
  var p = loadBriefingReal(d);
  briefInFlight[d.ticker] = p;
  try { await p; } finally { delete briefInFlight[d.ticker]; }
}
async function loadBriefingReal(d) {
  var zone = $('sc-brief-zone');
  if (!zone) return;
  var cached = lsGet(PRO_KEY, null);
  if (!cached) { await refreshProStatus(); zone = $('sc-brief-zone'); if (!zone) return; }
  if (!lastStock || lastStock.ticker !== d.ticker) return;
  if (!srPro()) {
    briefSession = { T: d.ticker, speech: '' };
    zone.innerHTML = briefLockHtml();
    bindProLock(zone);
    return;
  }
  briefLineStart(zone);
  try {
    var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
    var pack = briefFactsText(d);
    /* The 5% rule for the numbers part (Justin's policy, 2026-12-05):
     * judged against the basis stored with the last numbers segment
     * -- price moved 5%+, or the value / safety / overall score or
     * the projected return moved 5+ points, and the segment is
     * regenerated; otherwise the Worker's cache serves it. */
    var storedBasis = lsGet('sr_brief_v1', {})[d.ticker] || null;
    var forceNums = false;
    if (storedBasis && pack.basis) {
      var b0 = storedBasis, b1 = pack.basis;
      if (isNum(b0.price) && isNum(b1.price) && b0.price > 0 && Math.abs(b1.price / b0.price - 1) >= 0.05) forceNums = true;
      ['value', 'safety', 'overall', 'cagr'].forEach(function (k) {
        if (isNum(b0[k]) && isNum(b1[k]) && Math.abs(b1[k] - b0[k]) >= 5) forceNums = true;
      });
    }
    var r = await fetch(BRIEF_URL, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()),
      body: JSON.stringify({ ticker: d.ticker, u: uid, factsStory: pack.story, factsNums: pack.nums, earnNext: d.earnNext || null, forceNums: forceNums, basis: pack.basis })
    });
    var j = await r.json();
    briefLineStop();
    var z = $('sc-brief-zone');
    if (!z || !lastStock || lastStock.ticker !== d.ticker) return;
    if (j && j.ok && (j.story || j.nums)) {
      var paras = ((j.story && j.story.paras) || []).concat((j.nums && j.nums.paras) || []);
      var text = [j.story && j.story.text, j.nums && j.nums.text].filter(Boolean).join(' ');
      if (j.nums && j.nums.basis) {
        var bm = lsGet('sr_brief_v1', {});
        bm[d.ticker] = j.nums.basis;
        lsSet('sr_brief_v1', bm);
      }
      briefSession = { T: d.ticker, speech: text };
      z.innerHTML = briefHtml({ paras: paras });
      wireBriefListen(z);
      return;
    }
    if (j && j.locked) {
      lsSet(PRO_KEY, { pro: false, ts: Date.now() });
      briefSession = { T: d.ticker, speech: '' };
      z.innerHTML = briefLockHtml();
      bindProLock(z);
      return;
    }
    briefSession = { T: d.ticker, speech: '' };
    z.innerHTML = '';
  } catch (e) {
    briefLineStop();
    var z2 = $('sc-brief-zone');
    if (z2) z2.innerHTML = '';
  }
}

/* The live sentence highlight: the cited sentence inside one
 * transcript turn, wrapped in .tx-hl. It STAYS until the user
 * taps off it (Justin's rule, 2026-11-26) -- no fade timer. */
var txHl = null;
function txClearHl() {
  if (!txHl) return;
  try { txHl.p.textContent = txHl.text; } catch (e) {}
  txHl = null;
}
function txFindQuote(text, quote) {
  var i = text.indexOf(quote);
  if (i >= 0) return [i, quote.length];
  i = text.toLowerCase().indexOf(String(quote).toLowerCase());
  if (i >= 0) return [i, quote.length];
  try {
    var words = String(quote).trim().split(/\s+/).map(function (wd) { return wd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
    var m = new RegExp(words.join('\\s+'), 'i').exec(text);
    if (m) return [m.index, m[0].length];
  } catch (e) {}
  return null;
}
function txSentenceRange(text, start, end) {
  var s = 0, re = /[.!?]+["')\]]?\s+/g, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index + m[0].length <= start) s = m.index + m[0].length;
    else break;
  }
  var e = text.length;
  var re2 = /[.!?]+["')\]]?(?=\s|$)/g;
  re2.lastIndex = Math.max(0, end - 1);
  var m2 = re2.exec(text);
  if (m2) e = m2.index + m2[0].length;
  return [s, e];
}
function txHighlight(turnIdx, quote) {
  var el = document.querySelector('#tx-body .tx-turn[data-txturn="' + turnIdx + '"]');
  if (!el) return;
  var p = el.querySelector('p');
  if (!p) return;
  txClearHl();
  var text = p.textContent;
  var at = txFindQuote(text, quote);
  if (!at) { try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} return; }
  var r = txSentenceRange(text, at[0], at[0] + at[1]);
  p.innerHTML = esc(text.slice(0, r[0])) + '<span class="tx-hl">' + esc(text.slice(r[0], r[1])) + '</span>' + esc(text.slice(r[1]));
  txHl = { p: p, text: text };
  var span = p.querySelector('.tx-hl');
  if (span) { try { span.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { span.scrollIntoView(); } }
}
function wireTxSumLinks(zone) {
  if (!zone) return;
  zone.querySelectorAll('.tx-sum-link').forEach(function (btn) {
    var go = function () {
      txHighlight(parseInt(btn.getAttribute('data-txturn'), 10), btn.getAttribute('data-txq') || '');
    };
    btn.addEventListener('click', go);
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    });
  });
}
/* Tapping anywhere that is not the highlighted sentence (and
 * not another summary link, which re-targets instead) clears
 * the highlight. Capture phase, registered once. */
try {
  document.addEventListener('pointerdown', function (e) {
    if (!txHl) return;
    try {
      if (e.target && e.target.closest && (e.target.closest('.tx-hl') || e.target.closest('.tx-sum-link'))) return;
    } catch (err) {}
    txClearHl();
  }, true);
} catch (e) {}

function pfView() { return localStorage.getItem('sr_pfview_v1') === 'news' ? 'news' : 'overview'; }
function pfSetView(v) {
  try { localStorage.setItem('sr_pfview_v1', v); } catch (e) {}
  var sec = $('tab-portfolio');
  if (sec) sec.classList.toggle('news-mode', v === 'news');
  var bo = $('pf-view-overview'), bn = $('pf-view-news'), news = $('pf-news');
  if (bo) bo.classList.toggle('on', v !== 'news');
  if (bn) bn.classList.toggle('on', v === 'news');
  if (news) news.hidden = v !== 'news';
  if (v === 'news') { renderPfNews(); refreshPfNews(false); }
}

async function renderPortfolio(doFetch) {
  var listBox = $('pf-list'), sumBox = $('pf-summary'), status = $('pf-status');
  if (!listBox || !sumBox) return;
  var positions = getPortfolio();
  if (!positions.length) {
    sumBox.innerHTML = '';
    var bb0 = $('pf-bench'); if (bb0) bb0.innerHTML = '';
    var cb0 = $('pf-closed'); if (cb0) cb0.innerHTML = '';
    listBox.innerHTML = '<div class="card"><h3 style="margin-top:0">Nothing here yet</h3><p class="fineprint" style="margin:0">Add a stock you own above and the app tracks its value and dividend income here.</p></div>';
    if (status) status.textContent = '';
    return;
  }
  if (doFetch) {
    if (status) status.innerHTML = sklStatusHtml();
    var quotes = pfQuotes();
    await Promise.all(positions.map(async function (p) {
      if (!(p.shares > 0)) return;
      try { quotes[p.ticker] = await fetchPfQuote(p.ticker); } catch (e) {}
    }));
    lsSet(PF_PX_KEY, quotes);
    pfFetchedOnce = true;
    if (status) status.textContent = '';
  }
  var q = pfQuotes();
  // First pass: derive everything per holding and total it up.
  var totVal = 0, totInc = 0, totCost = 0, anyCost = false, dayNum = 0, dayDen = 0;
  var rows = positions.map(function (p) {
    var closed = pfIsClosed(p);
    var qt = q[p.ticker] || {};
    var px = isNum(qt.price) ? qt.price : null;
    var val = isNum(px) ? px * p.shares : null;
    var inc = (isNum(val) && isNum(qt.divYield)) ? val * qt.divYield / 100 : null;
    var costTot = isNum(p.cost) ? p.cost * p.shares : null;
    var gain = (isNum(val) && isNum(costTot)) ? val - costTot : null;
    var gainPct = (isNum(gain) && costTot > 0) ? gain / costTot * 100 : null;
    if (!closed) {
      if (isNum(val)) totVal += val;
      if (isNum(inc)) totInc += inc;
      if (isNum(costTot)) { totCost += costTot; anyCost = true; }
      if (isNum(val) && isNum(qt.dayChg)) { dayNum += val * qt.dayChg; dayDen += val; }
    }
    var cgM = (!closed && isNum(px)) ? overallCachedCagr(p.ticker, px) : null;
    return { p: p, qt: qt, px: px, val: val, inc: inc, gain: gain, gainPct: gainPct, closed: closed,
      cagr: (cgM && isNum(cgM.cagr)) ? cgM.cagr : null,
      mScore: (!closed && isNum(px)) ? pfOutlookScore(p.ticker, cgM ? cgM.cagr : null) : null };
  });
  var anyPx = totVal > 0;
  var dayPct = dayDen > 0 ? dayNum / dayDen : null;
  // Colors follow value rank so the chart, its labels and the rows agree.
  var ranked = rows.filter(function (r) { return !r.closed && isNum(r.val) && r.val > 0; }).slice().sort(function (a, b) { return b.val - a.val; });
  var sliceColors = pfPaletteColors(ranked.length);
  var colorOf = {};
  ranked.forEach(function (r, i) { colorOf[r.p.ticker] = sliceColors[i]; });
  // Holdings list order (Justin's asks): biggest first by default;
  // the Sort dropdown can order by expected return (projected CAGR)
  // or Overall score instead -- holdings missing that number sink
  // to the bottom, ties fall back to weight.
  var pfMode = pfSortMode();
  var byVal = function (a, b) { return (b.val || 0) - (a.val || 0); };
  var ordered = rows.slice().sort(function (a, b) {
    if (pfMode === 'cagr' || pfMode === 'score') {
      var ka = pfMode === 'cagr' ? a.cagr : a.mScore;
      var kb = pfMode === 'cagr' ? b.cagr : b.mScore;
      if (isNum(ka) && isNum(kb) && ka !== kb) return kb - ka;
      if (isNum(ka) !== isNum(kb)) return isNum(ka) ? -1 : 1;
    }
    return byVal(a, b);
  });
  var html = '';
  ordered.forEach(function (r) {
    var p = r.p, qt = r.qt;
    var isClosed = r.closed;
    if (isClosed || (p.shares === 0 && pfSoldShares(p) > 0)) return;
    var rzH = isClosed ? pfRealized(p, pfHistAll()[p.ticker]) : null;
    var frac = (isNum(r.val) && totVal > 0) ? r.val / totVal * 100 : null;
    var open = !!pfOpen[p.ticker];
    var col = colorOf[p.ticker] || '#5A5A5E';
    var rowH = '<div class="wl-row pf-row' + (open ? ' open' : '') + '">' +
      '<button class="pf-head" data-pf-toggle="' + esc(p.ticker) + '" aria-expanded="' + open + '">' +
        '<span class="pf-avatar" style="background:' + col + ';color:' + pfInk(col) + '">' + esc(p.ticker.charAt(0)) + pfLogoImg(p.ticker) + '</span>' +
        '<span class="wl-left"><span class="wl-t">' + esc(p.ticker) + '</span>' +
        (qt.name ? '<span class="pf-name">' + esc(qt.name) + '</span>' : '') + '</span>' +
        '<span class="wl-right"><span class="pf-valpill"' + (isClosed ? '' : ' data-pf-disp="1"') + (isClosed ? '' : (function () { var f = pfDispFigure(r, frac); return f.col ? ' style="color:' + f.col + '"' : ''; })()) + '>' + (isClosed ? (rzH && isNum(rzH.gain) ? (rzH.gain >= 0 ? '+' : '') + fmtMoney(rzH.gain, 0) : 'Sold') : pfDispFigure(r, frac).txt) + '</span></span>' +
        '<span class="pf-chev">\u25be</span>' +
      '</button>';
    if (open) {
      rowH += '<div class="pf-detail">' +
        pfKv('Shares', fmtShares(p.shares)) +
        (isNum(qt.dayChg) ? pfKv('Today', '<span class="' + (qt.dayChg >= 0 ? 'up' : 'down') + '">' + fmtPct(qt.dayChg) + '</span>') : '') +
        pfKv('Dividends', p.drip ? 'Reinvested (DRIP)' : 'Paid as cash') +
        (isNum(r.inc) ? pfKv('Est. dividend income', '\u2248 ' + fmtMoney(r.inc, 0) + '/yr') : '') +
        (p.drip && isNum(r.inc) && isNum(r.px) && r.px > 0 ? pfKv('DRIP buys', '\u2248 ' + fmtShares(r.inc / r.px) + ' shares/yr') : '') +
        '<div class="wl-actions"><button type="button" class="pf-dots" data-pf-menu="' + esc(p.ticker) + '" aria-label="Actions for ' + esc(p.ticker) + '">\u2022\u2022\u2022</button></div>' +
      '</div>';
    }
    rowH += '</div>';
    html += rowH;
  });
  listBox.innerHTML = html;
  // Donut with label pills around it, Blossom-style. Slices group into
  // "Other" only when there are more than 8 holdings.
  var chartHtml = '';
  if (ranked.length && totVal > 0) {
    var slices = [], otherVal = 0, otherMembers = [];
    ranked.forEach(function (r, i) {
      if (ranked.length > 8 && i >= 7) { otherVal += r.val; otherMembers.push({ label: r.p.ticker, name: r.qt.name || r.p.ticker, val: r.val, col: colorOf[r.p.ticker] }); }
      else slices.push({ label: r.p.ticker, name: r.qt.name || r.p.ticker, val: r.val, col: colorOf[r.p.ticker], initial: r.p.ticker.charAt(0) });
    });
    if (otherVal > 0) slices.push({ label: 'Other', name: 'Other holdings', val: otherVal, col: '#5B7183', initial: '\u2022', members: otherMembers });
    var C = 2 * Math.PI * 78, off = 0, circles = '', pills = '';
    var mids = [];
    var sliceByLabel = {};
    slices.forEach(function (s) { sliceByLabel[s.label] = s; });
    slices.forEach(function (s) {
      var frac = s.val / totVal;
      var seg = Math.max(frac * C - 2, 0.5);
      circles += '<circle data-slice="' + esc(s.label) + '" cx="100" cy="100" r="78" fill="none" stroke="' + s.col + '" stroke-width="30" stroke-dasharray="' + seg.toFixed(1) + ' ' + (C - seg).toFixed(1) + '" stroke-dashoffset="' + (-off).toFixed(1) + '"/>';
      mids.push({ s: s, frac: frac, ang: (off + frac * C / 2) / C * 2 * Math.PI - Math.PI / 2 });
      off += frac * C;
    });
    // Label placement: every pill sits centered on its own slice's
    // mid-angle. Neighbours that would collide (tiny slices side by
    // side) are relaxed apart by the smallest possible nudge, split
    // evenly between the pair, so centering is preserved as closely
    // as physics allows.
    mids.sort(function (p, q2) { return p.ang - q2.ang; });
    var GAP = 0.30;
    for (var it = 0; it < 12 && mids.length > 1; it++) {
      var moved = false;
      for (var i3 = 1; i3 < mids.length; i3++) {
        var need = mids[i3 - 1].ang + GAP - mids[i3].ang;
        if (need > 0) { mids[i3 - 1].ang -= need / 2; mids[i3].ang += need / 2; moved = true; }
      }
      var wrapGap = (mids[0].ang + 2 * Math.PI) - mids[mids.length - 1].ang;
      if (wrapGap < GAP) { var wd = (GAP - wrapGap) / 2; mids[mids.length - 1].ang -= wd; mids[0].ang += wd; moved = true; }
      if (!moved) break;
    }
    mids.forEach(function (m) {
      var x = 50 + 44.5 * Math.cos(m.ang), y = 50 + 44.5 * Math.sin(m.ang);
      x = Math.min(90.5, Math.max(9.5, x)); y = Math.min(93.5, Math.max(6.5, y));
      pills += '<span class="pf-pill" style="left:' + x.toFixed(1) + '%;top:' + y.toFixed(1) + '%"><span class="pf-pill-dot" style="background:' + m.s.col + ';color:' + pfInk(m.s.col) + '">' + esc(m.s.initial) + (m.s.label !== 'Other' ? pfLogoImg(m.s.label) : '') + '</span>' + fmtNum(m.frac * 100, 0) + '%</span>';
    });
    // Donut center = Overall score + expected return (Justin's
    // move, 2026-12-06 -- they lived in a separate Outlook card
    // until now; today's move went up beside the total value).
    // pfRenderOutlook fills these (count-up included); the em
    // dashes are the not-yet-scored state.
    var dayDol = null;
    rows.forEach(function (r) {
      if (!r.closed && isNum(r.val) && isNum(r.qt.dayChg)) dayDol = (dayDol || 0) + r.val * r.qt.dayChg / (100 + r.qt.dayChg);
    });
    var center = '<text x="100" y="67" text-anchor="middle" class="pf-c-l">SCORE</text>' +
      '<text x="100" y="99" text-anchor="middle" class="pf-c-score" id="pf-c-score">\u2014</text>' +
      '<text x="100" y="119" text-anchor="middle" class="pf-c-l">EST. RETURN</text>' +
      '<text x="100" y="141" text-anchor="middle" class="pf-c-cagr" id="pf-c-cagr">\u2014</text>';
    chartHtml = '<div class="pf-donut"><svg viewBox="0 0 200 200" role="img" aria-label="Portfolio allocation chart"><g transform="rotate(-90 100 100)">' + circles + '</g>' + center + '</svg>' + pills + '</div><div class="pf-pop" hidden></div>';
  }
  var yld = (anyPx && totVal > 0) ? totInc / totVal * 100 : null;
  var totGain = totVal - totCost;
  var todayHtml = '';
  if (isNum(dayDol) && isNum(dayPct)) {
    var tdSign = dayDol > 0 ? '+' : (dayDol < 0 ? '\u2212' : '');
    var tdCol = dayDol > 0 ? 'var(--neon-up)' : (dayDol < 0 ? 'var(--neon-dn)' : 'var(--chart-val)');
    todayHtml = '<div class="pf-sum-today"><div class="pf-sum-tpct" style="color:' + tdCol + '">' + fmtPct(dayPct) + '</div>' +
      '<div class="wl-meta">' + tdSign + fmtMoney(Math.abs(dayDol), 0) + ' today</div></div>';
  }
  sumBox.innerHTML = '<div class="card"><div class="pf-sum-top"><div><div class="pf-sum-v">' + (anyPx ? fmtMoney(totVal, 0) : '\u2014') + '</div>' +
    '<div class="wl-meta">Total value \u00b7 ' + rows.filter(function (r) { return !r.closed; }).length + ' holding' + (rows.filter(function (r) { return !r.closed; }).length === 1 ? '' : 's') + '</div></div>' + todayHtml + '</div>' +
    '<div class="pf-sum-row"><span>Est. dividends <b>' + fmtMoney(totInc, 0) + '/yr</b>' + (isNum(yld) ? ' \u00b7 ' + fmtNum(yld, 2) + '% yield' : '') + '</span>' +
    '</div>' + chartHtml + (chartHtml ? '<div class="wl-meta pf-c-note" id="pf-c-note"></div>' : '') + '</div>';
  var popEl = sumBox.querySelector('.pf-pop');
  var circEls = sumBox.querySelectorAll('[data-slice]');
  circEls.forEach(function (c) {
    c.addEventListener('click', function () {
      var label = c.getAttribute('data-slice');
      var wasOn = c.getAttribute('data-on') === '1';
      circEls.forEach(function (o) { o.style.opacity = ''; o.removeAttribute('data-on'); });
      if (wasOn) { if (popEl) popEl.hidden = true; return; }
      c.setAttribute('data-on', '1');
      circEls.forEach(function (o) { if (o !== c) o.style.opacity = '0.35'; });
      var s = sliceByLabel[label];
      if (popEl && s) {
        popEl.onclick = null;
        popEl.classList.remove('clickable');
        var popHtml = '<b>' + esc(s.name) + '</b><span>' + esc(s.label) + ' \u00b7 ' + fmtNum(s.val / totVal * 100, 1) + '% of portfolio \u00b7 ' + fmtMoney(s.val, 0) + '</span>';
        if (s.members && s.members.length) {
          popHtml += '<span class="pf-pop-hint">Tap here to see the holdings inside \u25be</span><div class="pf-pop-list" hidden>' +
            s.members.map(function (mb) {
              return '<div class="pf-pop-row"><span class="pf-pop-dot" style="background:' + mb.col + '"></span><b>' + esc(mb.label) + '</b><span class="pf-pop-row-n">' + esc(mb.name) + '</span><span>' + fmtNum(mb.val / totVal * 100, 1) + '% \u00b7 ' + fmtMoney(mb.val, 0) + '</span></div>';
            }).join('') + '</div>';
          popEl.classList.add('clickable');
          popEl.onclick = function () {
            var lst = popEl.querySelector('.pf-pop-list');
            var hint = popEl.querySelector('.pf-pop-hint');
            if (lst) {
              var open = lst.hidden;
              ddAnimBody(lst, open);
              if (hint) hint.textContent = open ? 'Tap here to hide the holdings inside \u25b4' : 'Tap here to see the holdings inside \u25be';
            }
          };
        }
        popEl.innerHTML = popHtml;
        popEl.hidden = false;
      }
    });
  });
  document.querySelectorAll('[data-pf-disp]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      e.stopPropagation();
      e.preventDefault();
      pkOpen({
        title: 'Display data',
        options: [{ v: 'dollars', label: 'Total amount' }, { v: 'cost', label: 'Cost per share' }, { v: 'weight', label: 'Percent of portfolio' }, { v: 'score', label: 'Overall score' }, { v: 'cagr', label: 'Estimated CAGR' }],
        value: pfDisplayMode(),
        onPick: function (v) { lsSet(PF_DISP_KEY, v); renderPortfolio(false); }
      });
    });
  });
  document.querySelectorAll('[data-pf-toggle]').forEach(function (b) {
    b.addEventListener('click', function () {
      var T = b.getAttribute('data-pf-toggle');
      pfOpen[T] = !pfOpen[T];
      renderPortfolio(false);
    });
  });
  document.querySelectorAll('[data-pf-menu]').forEach(function (b) {
    b.addEventListener('click', function () {
      var T = b.getAttribute('data-pf-menu');
      pkOpen({
        title: T,
        options: [{ v: 'research', label: 'Research' }, { v: 'edit', label: 'Edit' }, { v: 'del', label: 'Remove', danger: true }],
        value: null,
        onPick: function (v) {
          if (v === 'research') { navPush(); switchTab('scorecard'); $('search-input').value = T; runSearch(T); }
          else if (v === 'edit') { pfEditHolding(T); }
          else if (v === 'del') { setPortfolio(getPortfolio().filter(function (x) { return x.ticker !== T; })); renderPortfolio(false); }
        }
      });
    });
  });
  pfRenderOutlook();
  pfOutlookKick();
}

/* ============================== portfolio outlook ============================== */
/* Animated summary card (Justin's ask, 2026-12-05): every open
 * holding's Overall score and projected CAGR, averaged with weights
 * = each holding's share of the portfolio's value, so a big position
 * moves the numbers more than a small one. Scores come from the
 * best record available (a full scorecard fetch wins; the light
 * watchlist valuation composes the same Overall from its stored
 * value + risk). CAGRs come from overallCachedCagr (a saved
 * projection wins, then the watchlist projection cache). A holding
 * with no score or no projection is left out of that average and
 * the coverage is stated on the card -- a partial average is never
 * dressed up as a complete one. A background pass fills whatever is
 * missing and the card re-renders (and re-animates) when it lands. */
var pfOutlookShown = { score: null, cagr: null };
var pfOutlookRunning = false;
var PF_DISP_KEY = 'sr_pf_display_v1';
function pfEditHolding(T) {
  var pf = getPortfolio();
  var pos = pf.filter(function (x) { return x.ticker === T; })[0];
  if (!pos) return;
  var s = window.prompt('How many shares of ' + T + ' do you own?', pos.shares);
  if (s === null) return;
  var ns = parseFloat(s);
  if (isNum(ns) && ns >= 0) pos.shares = ns;
  var dr = window.prompt('Are dividends reinvested for ' + T + '? Type yes or no:', pos.drip ? 'yes' : 'no');
  if (dr !== null) pos.drip = /^y/i.test(String(dr).trim());
  setPortfolio(pf);
  renderPortfolio(false);
}
function pfDisplayMode() {
  var m = lsGet(PF_DISP_KEY, 'dollars');
  return (m === 'cost' || m === 'weight' || m === 'score' || m === 'cagr') ? m : 'dollars';
}
/* The one figure a portfolio row shows (Justin's ask, 2026-12-06):
 * the Display data sheet picks it -- total amount, cost per share,
 * percent of portfolio, Overall score, or estimated CAGR -- and
 * the row carries that number alone, Robinhood-style. */
function pfDispFigure(r, frac) {
  var m = pfDisplayMode();
  if (m === 'cost') return { txt: isNum(r.px) ? fmtMoney(r.px) : '\u2014', col: null };
  if (m === 'weight') return { txt: isNum(frac) ? fmtNum(frac, 1) + '%' : '\u2014', col: null };
  if (m === 'score') return { txt: isNum(r.mScore) ? String(r.mScore) : '\u2014', col: isNum(r.mScore) ? 'rgb(' + scoreRgb(r.mScore).join(',') + ')' : null };
  if (m === 'cagr') return { txt: isNum(r.cagr) ? pfFmtCagr(r.cagr) : '\u2014', col: isNum(r.cagr) ? (r.cagr >= 0 ? 'var(--neon-up)' : 'var(--neon-dn)') : null };
  return { txt: isNum(r.val) ? fmtMoney(r.val, 0) : '\u2014', col: null };
}
var PF_SORT_KEY = 'sr_pf_sort_v1';
function pfSortMode() {
  var m = lsGet(PF_SORT_KEY, 'weight');
  return (m === 'cagr' || m === 'score') ? m : 'weight';
}
function pfOutlookScore(T, cagr) {
  var cache = lsGet(CACHE_KEY, {});
  var hit = cache[T];
  if (hit && hit.data) {
    var v = overallScore(hit.data, cagr);
    if (isNum(v)) return v;
  }
  var e = (lsGet(WLVAL_KEY, {}) || {})[T];
  if (e && isNum(e.score) && isNum(e.risk)) {
    var combined = Math.round(0.6 * e.score + 0.4 * (100 - e.risk));
    if (isNum(cagr)) {
      var cpts = Math.max(0, Math.min(100, (cagr + 20) / 60 * 100));
      return Math.round(0.70 * combined + 0.30 * cpts);
    }
    return combined;
  }
  return null;
}
function pfOutlookCompute() {
  var q = pfQuotes();
  var totW = 0, totN = 0, sNum = 0, sW = 0, sN = 0, cNum = 0, cW = 0, cN = 0;
  getPortfolio().forEach(function (p) {
    if (pfIsClosed(p) || !(p.shares > 0)) return;
    var qt = q[p.ticker] || {};
    if (!isNum(qt.price)) return;
    var val = qt.price * p.shares;
    if (!(val > 0)) return;
    totN++; totW += val;
    var cg = overallCachedCagr(p.ticker, qt.price);
    var sc = pfOutlookScore(p.ticker, cg.cagr);
    if (isNum(sc)) { sNum += sc * val; sW += val; sN++; }
    if (isNum(cg.cagr)) { cNum += cg.cagr * val; cW += val; cN++; }
  });
  return {
    score: sW > 0 ? Math.round(sNum / sW) : null,
    cagr: cW > 0 ? cNum / cW : null,
    sN: sN, cN: cN, totN: totN,
    cCov: totW > 0 ? cW / totW * 100 : 0
  };
}
function pfFmtCagr(v) { return (v >= 0 ? '+' : '\u2212') + fmtNum(Math.abs(v), 1) + '%'; }
function pfCountUp(el, from, to, fmt) {
  if (!el) return;
  var t0 = null;
  function step(ts) {
    if (!t0) t0 = ts;
    var k = Math.min(1, (ts - t0) / 900);
    var e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
function pfRenderOutlook() {
  var scoreEl = $('pf-c-score'), cagrEl = $('pf-c-cagr'), noteEl = $('pf-c-note');
  if (!scoreEl || !cagrEl) return;
  var o = pfOutlookCompute();
  if (!o.totN) {
    scoreEl.textContent = '\u2014'; cagrEl.textContent = '\u2014';
    if (noteEl) noteEl.textContent = '';
    pfOutlookShown = { score: null, cagr: null };
    return;
  }
  if (!isNum(o.score) && !isNum(o.cagr)) {
    scoreEl.textContent = '\u2014'; cagrEl.textContent = '\u2014';
    if (noteEl) noteEl.textContent = 'Scoring your holdings\u2026';
    return;
  }
  var sCol = isNum(o.score) ? scoreRgb(o.score) : null;
  scoreEl.style.fill = sCol ? 'rgb(' + sCol.join(',') + ')' : 'var(--muted)';
  cagrEl.style.fill = isNum(o.cagr) ? (o.cagr >= 0 ? 'var(--neon-up)' : 'var(--neon-dn)') : 'var(--muted)';
  var fromScore = isNum(pfOutlookShown.score) ? pfOutlookShown.score : 0;
  var fromCagr = isNum(pfOutlookShown.cagr) ? pfOutlookShown.cagr : 0;
  if (isNum(o.score)) pfCountUp(scoreEl, fromScore, o.score, function (v) { return String(Math.round(v)); });
  else scoreEl.textContent = '\u2014';
  if (isNum(o.cagr)) pfCountUp(cagrEl, fromCagr, o.cagr, pfFmtCagr);
  else cagrEl.textContent = '\u2014';
  var note = 'Weighted by holding size';
  if (o.sN < o.totN || o.cN < o.totN) {
    var bits = [];
    if (o.sN < o.totN) bits.push('score covers ' + o.sN + ' of ' + o.totN + ' holdings');
    if (o.cN < o.totN) bits.push('return covers ' + o.cN + ' of ' + o.totN + ' (' + fmtNum(o.cCov, 0) + '% of value)');
    if (bits.length) note += ' \u00b7 ' + bits.join(' \u00b7 ');
  }
  if (noteEl) noteEl.textContent = note;
  pfOutlookShown = { score: o.score, cagr: o.cagr };
}
async function pfOutlookKick() {
  if (pfOutlookRunning) return;
  var q = pfQuotes();
  var need = [];
  getPortfolio().forEach(function (p) {
    if (pfIsClosed(p) || !(p.shares > 0)) return;
    var cg = overallCachedCagr(p.ticker, (q[p.ticker] || {}).price);
    if (!isNum(pfOutlookScore(p.ticker, cg.cagr)) || wlProjNeedsCompute(p.ticker)) need.push(p.ticker);
  });
  if (!need.length) return;
  pfOutlookRunning = true;
  var queue = need.slice();
  async function worker() {
    while (queue.length) {
      var T = queue.shift();
      try { wlStoreValuation(T, await fetchWlValuation(T)); } catch (e) {}
      try { await fetchWlProjCagr(T); } catch (e) {}
    }
  }
  await Promise.all([worker(), worker()]);
  pfOutlookRunning = false;
  pfRenderOutlook();
  if (pfSortMode() !== 'weight' && document.querySelector('#tab-portfolio.active')) renderPortfolio(false);
}
/* Score a just-added holding right away (Justin's ask, 2026-12-05):
 * the moment a position goes in, run the full fill for that ticker --
 * the light valuation, then the full fetch behind the projection --
 * register it for the server's daily CAGR precompute, and repaint
 * the Outlook card so the new holding is already in the averages
 * instead of waiting for a later pass to notice it. */
async function pfScoreNewPosition(T) {
  try { wlCagrSync(); } catch (e) {}
  try { wlStoreValuation(T, await fetchWlValuation(T)); } catch (e) {}
  try { await fetchWlProjCagr(T); } catch (e) {}
  pfRenderOutlook();
}

/* ============================== portfolio vs S&P 500 ============================== */
/* Benchmark tracker: rebuilds the portfolio's daily value from the
 * share counts entered (held constant) and races it against SPY.
 * Price return only -- dividends are not in the lines. */
var PF_HIST_KEY = 'sr_pfhist_v1';
var PF_HIST5_KEY = 'sr_pfhist5_v1';
var PF_BENCH_KEY = 'sr_pfbench_v1';
var pfBenchBusy = false;
function pfHistAll() { return lsGet(PF_HIST_KEY, {}); }
function pfHist5All() { return lsGet(PF_HIST5_KEY, {}); }
/* Long comparison periods (5Y/10Y/15Y) share the weekly history cache;
 * returns the span in years, or 0 for the daily short periods. */
function pfLongYears(period) { return period === '5Y' ? 5 : period === '10Y' ? 10 : period === '15Y' ? 15 : 0; }
function pfBenchPeriod() { return lsGet(PF_BENCH_KEY, '1Y'); }
function pfDkey(dt) { return dt.getFullYear() * 10000 + (dt.getMonth() + 1) * 100 + dt.getDate(); }

async function fetchPfHist(T, range, interval) {
  var ch = await relayJSON('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(T) + '?range=' + (range || '1y') + '&interval=' + (interval || '1d'));
  var res = ch && ch.chart && ch.chart.result && ch.chart.result[0];
  if (!res || !res.timestamp) throw new Error('no history');
  var closes = (res.indicators && res.indicators.quote && res.indicators.quote[0].close) || [];
  var pts = [];
  res.timestamp.forEach(function (ts, i) {
    if (isNum(closes[i])) pts.push([pfDkey(new Date(ts * 1000)), Math.round(closes[i] * 100) / 100]);
  });
  if (pts.length < 10) throw new Error('thin history');
  return { ts: Date.now(), pts: pts };
}

function paintBench(box, hist, positions) {
  var spy = hist['SPY'];
  if (!spy || !spy.pts || spy.pts.length < 10) { box.innerHTML = ''; return; }
  var period = pfBenchPeriod();
  var days = period === '1M' ? 31 : period === '3M' ? 93 : period === '6M' ? 186 : period === '5Y' ? 1827 : period === '10Y' ? 3652 : period === '15Y' ? 5478 : 370;
  var endKey = spy.pts[spy.pts.length - 1][0];
  var endDt = new Date(Math.floor(endKey / 10000), Math.floor(endKey / 100) % 100 - 1, endKey % 100);
  var cutDt = new Date(endDt); cutDt.setDate(cutDt.getDate() - days);
  var cut = pfDkey(cutDt);
  var win = spy.pts.filter(function (p) { return p[0] >= cut; });
  if (win.length < 2) win = spy.pts.slice(-2);

  // Forward-fill price lookup over a [[dateKey, close], ...] series.
  function priceFn(pts) {
    var i = 0, last = null;
    return function (d) {
      if (!pts) return null;
      while (i < pts.length && pts[i][0] <= d) { last = pts[i][1]; i++; }
      return last;
    };
  }
  function priceAt(pts, d) {
    if (!pts) return null;
    var last = null;
    for (var i = 0; i < pts.length && pts[i][0] <= d; i++) last = pts[i][1];
    return last != null ? last : (pts.length ? pts[0][1] : null);
  }

  // Build purchase lots: the user's manual entries where they exist,
  // otherwise one estimated lot (all shares at the date the price last
  // matched the average cost). No lots at all -> constant-shares mode.
  var lots = [], sellEvents = [], excluded = 0, estUsed = 0, manualUsed = 0;
  var w0 = win[0][0];
  positions.forEach(function (p) {
    var hh = hist[p.ticker];
    var gross = p.shares + pfSoldShares(p);
    if (hh && p.sells) p.sells.forEach(function (s) { var sd = pfDkey(new Date(s.d + 'T12:00:00')); sellEvents.push({ d: sd, t: p.ticker, sh: s.sh, px: isNum(s.px) ? s.px : priceAt(hh.pts, sd) }); });
    if (p.buys && p.buys.length) {
      if (!hh) { excluded++; return; }
      var room = gross, firstD = null;
      p.buys.slice().sort(function (x, y) { return x.d < y.d ? -1 : 1; }).forEach(function (b) {
        if (room <= 0) return;
        var take = Math.min(b.sh, room);
        var bd = pfDkey(new Date(b.d + 'T12:00:00'));
        if (firstD === null) firstD = bd;
        var bp = priceAt(hh.pts, bd);
        lots.push({ d: bd, t: p.ticker, sh: take, amt: isNum(b.px) ? take * b.px : (isNum(bp) ? take * bp : (isNum(p.cost) ? take * p.cost : 0)), pre: bd < w0 });
        room -= take;
      });
      manualUsed++;
      if (room > 0) {
        var ek2 = pfEstKeyFor(p, hh);
        if (ek2) { var ep2 = priceAt(hh.pts, ek2); lots.push({ d: ek2, t: p.ticker, sh: room, amt: isNum(p.cost) ? room * p.cost : (isNum(ep2) ? room * ep2 : 0), pre: ek2 < w0 }); estUsed++; }
        else if (firstD !== null) { var fp = priceAt(hh.pts, firstD); lots.push({ d: firstD, t: p.ticker, sh: room, amt: isNum(fp) ? room * fp : 0, pre: firstD < w0 }); }
      }
    } else if (hh && (isNum(p.cost) || p.estOverride)) {
      var ek = pfEstKeyFor(p, hh);
      if (ek) { var ep = priceAt(hh.pts, ek); lots.push({ d: ek, t: p.ticker, sh: gross, amt: isNum(p.cost) ? gross * p.cost : (isNum(ep) ? gross * ep : 0), pre: ek < w0 }); estUsed++; }
      else excluded++;
    } else excluded++;
  });
  lots.sort(function (a, b) { return a.d - b.d; });

  var pfSeries = [], spySeries = [];
  if (lots.length) {
    // Fund-style (time-weighted) math: money enters the comparison on
    // the day it was spent, and a deposit never counts as a gain. The
    // line is a NAV that moves only with market performance; purchases
    // add holdings at cost without moving the NAV. The S&P line runs
    // the same span, so its NAV is the index's own price performance
    // while his money was invested.
    var owned = {};
    positions.forEach(function (p) { owned[p.ticker] = 0; });
    // One event stream (buys and sells in date order; sells first on a
    // tie). Sale proceeds become a cash balance inside the line and
    // fund later buys before any new money counts as injected.
    var evs = lots.map(function (l) { return { d: l.d, buy: true, lot: l }; })
      .concat(sellEvents.map(function (s) { return { d: s.d, buy: false, ev: s }; }))
      .sort(function (a, b) { return a.d - b.d || (a.buy === b.buy ? 0 : a.buy ? 1 : -1); });
    var cash = 0;
    function applyBuy(lot, fund) {
      if (fund) { var sp = Math.min(cash, lot.amt); cash -= sp; }
      owned[lot.t] += lot.sh;
    }
    function applySell(ev) {
      var take = Math.min(ev.sh, owned[ev.t] || 0);
      owned[ev.t] -= take;
      if (isNum(ev.px)) cash += take * ev.px;
    }
    var ei = 0;
    while (ei < evs.length && evs[ei].d < w0) { if (evs[ei].buy) applyBuy(evs[ei].lot, true); else applySell(evs[ei].ev); ei++; }
    var nav = 100, vPost = null, started = false;
    win.forEach(function (sp) {
      var d = sp[0];
      var V = cash;
      positions.forEach(function (p) {
        if (owned[p.ticker] > 0) { var px = priceAt(hist[p.ticker] ? hist[p.ticker].pts : null, d); if (isNum(px)) V += owned[p.ticker] * px; }
      });
      if (vPost != null && vPost > 0 && V > 0) nav *= V / vPost;
      var extFlow = 0;
      while (ei < evs.length && evs[ei].d <= d) {
        if (evs[ei].buy) { var before = cash; applyBuy(evs[ei].lot, true); extFlow += evs[ei].lot.amt - (before - cash); }
        else applySell(evs[ei].ev);
        ei++;
      }
      vPost = cash;
      positions.forEach(function (p) {
        if (owned[p.ticker] > 0) { var px2 = priceAt(hist[p.ticker] ? hist[p.ticker].pts : null, d); if (isNum(px2)) vPost += owned[p.ticker] * px2; }
      });
      if (!started && (V > 0 || vPost > 0)) started = true;
      pfSeries.push(started ? nav : null);
      spySeries.push(sp[1]);
    });
  } else {
    var series = positions.map(function (p) {
      var hh2 = hist[p.ticker];
      return { shares: p.shares, pts: hh2 ? hh2.pts : null, i: 0, last: null };
    });
    excluded = series.filter(function (s) { return !s.pts; }).length;
    win.forEach(function (sp) {
      var tot = 0, any = false;
      series.forEach(function (s) {
        if (!s.pts) return;
        while (s.i < s.pts.length && s.pts[s.i][0] <= sp[0]) { s.last = s.pts[s.i][1]; s.i++; }
        if (isNum(s.last)) { tot += s.shares * s.last; any = true; }
      });
      pfSeries.push(any ? tot : null);
      spySeries.push(sp[1]);
    });
  }
  var k0 = -1;
  for (var kk = 0; kk < win.length; kk++) { if (isNum(pfSeries[kk]) && isNum(spySeries[kk])) { k0 = kk; break; } }
  if (k0 < 0 || win.length - k0 < 2) { box.innerHTML = ''; return; }
  var pfIdx = [], spyIdx = [];
  for (var k = k0; k < win.length; k++) {
    pfIdx.push(pfSeries[k] / pfSeries[k0] * 100);
    spyIdx.push(spySeries[k] / spySeries[k0] * 100);
  }
  var pfLine = [], spyLine = [];
  for (var k2 = 0; k2 < win.length; k2++) {
    pfLine.push(k2 >= k0 && isNum(pfSeries[k2]) ? pfSeries[k2] / pfSeries[k0] * 100 : null);
    spyLine.push(k2 >= k0 && isNum(spySeries[k2]) ? spySeries[k2] / spySeries[k0] * 100 : null);
  }
  var pfRet = pfIdx[pfIdx.length - 1] - 100, spyRet = spyIdx[spyIdx.length - 1] - 100;
  var gap = pfRet - spyRet;
  var all = pfIdx.concat(spyIdx);
  var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), pad = (hi - lo) * 0.08 + 0.5;
  lo -= pad; hi += pad;
  function X(i) { return (6 + i / (pfIdx.length - 1) * 328).toFixed(1); }
  function Y(v) { return (164 - (v - lo) / (hi - lo) * 158).toFixed(1); }
  function line(arr) { return arr.map(function (v, i) { return isNum(v) ? X(i) + ',' + Y(v) : null; }).filter(Boolean).join(' '); }
  // X-axis ticks: day numbers on the 1M view, months for the
  // sub-year ranges, years only on the 5Y view.
  var MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var tickIdx = [0, 0.25, 0.5, 0.75, 1].map(function (f) { return Math.round(f * (win.length - 1)); }).filter(function (v, i, a) { return a.indexOf(v) === i; });
  var prevYr = null;
  var ticksSvg = tickIdx.map(function (ti, ord) {
    var key = win[ti][0];
    var yr = Math.floor(key / 10000), mo = Math.floor(key / 100) % 100, dy = key % 100;
    var lab;
    if (pfLongYears(period)) lab = String(yr);
    else if (period === '1M') lab = MONS[mo - 1] + ' ' + dy;
    else { lab = MONS[mo - 1] + (prevYr === null || yr !== prevYr ? " '" + String(yr).slice(2) : ''); prevYr = yr; }
    var anchor = ord === 0 ? 'start' : ord === tickIdx.length - 1 ? 'end' : 'middle';
    var tx = ord === 0 ? 6 : ord === tickIdx.length - 1 ? 334 : X(ti - k0);
    return '<text x="' + tx + '" y="179" font-size="12" style="fill:var(--muted)" text-anchor="' + anchor + '">' + lab + '</text>';
  }).join('');
  var chips = ['1M', '3M', '6M', '1Y', '5Y', '10Y', '15Y'].map(function (p) {
    return '<button type="button" data-bench="' + p + '"' + (p === period ? ' class="active"' : '') + '>' + p + '</button>';
  }).join('');
  var modeNote = lots.length
    ? 'Fund-style math: money joins the comparison on the day you spent it, and a deposit never counts as a gain -- the percentages are pure performance of your money while it was invested, and sale proceeds sit as cash in your line until you re-spend them. The S&amp;P line is the index over the same span.' +
      (manualUsed ? ' ' + manualUsed + ' holding(s) use your entered purchase dates.' : '') +
      (estUsed ? ' ' + estUsed + ' use a date estimated from your average cost (the last day the price matched it).' : '') +
      ' Price return only, dividends not included.'
    : 'Both lines start at 100. Your line is rebuilt from the share counts you entered, held constant over the period -- add purchase dates (or an average cost) on a holding to date it properly. Price return only, dividends not included. S&amp;P 500 tracked via SPY.';
  box.innerHTML = '<div class="card">' +
    '<div class="pf-bench-head"><span class="pf-bench-title">Portfolio vs S&amp;P 500</span>' +
    '<span class="pf-bench-legend"><span><span class="pf-bench-dot" style="background:#F8C73D"></span>You</span><span><span class="pf-bench-dot" style="background:#61A5C2"></span>S&amp;P 500</span></span></div>' +
    '<div class="seg pf-bench-seg" role="group" aria-label="Benchmark period">' + chips + '</div>' +
    '<div id="pf-bench-read" class="pf-bench-read">Drag across the chart to see any day.</div>' +
    '<svg class="pf-bench-chart" viewBox="0 0 340 186" role="img" aria-label="Portfolio versus S&P 500 chart">' +
    '<polyline points="' + line(spyLine) + '" fill="none" stroke="#61A5C2" stroke-width="2" stroke-linejoin="round"/>' +
    '<polyline points="' + line(pfLine) + '" fill="none" stroke="#F8C73D" stroke-width="2.5" stroke-linejoin="round"/>' +
    '<circle cx="' + X(win.length - 1) + '" cy="' + Y(pfIdx[pfIdx.length - 1]) + '" r="3.2" fill="#F8C73D"/>' +
    '<circle cx="' + X(win.length - 1) + '" cy="' + Y(spyIdx[spyIdx.length - 1]) + '" r="3" fill="#61A5C2"/>' + ticksSvg +
    '<g id="pf-scrub" style="display:none"><line id="pf-scrub-line" y1="4" y2="166" stroke-width="1" stroke-dasharray="3 3" style="stroke:var(--muted)"/>' +
    '<circle id="pf-scrub-pf" r="4.2" fill="#F8C73D" stroke="#0d0d0f" stroke-width="1.5"/>' +
    '<circle id="pf-scrub-spy" r="3.8" fill="#61A5C2" stroke="#0d0d0f" stroke-width="1.5"/></g>' +
    '<rect id="pf-scrub-zone" x="0" y="0" width="340" height="172" fill="transparent" style="touch-action:none"/></svg>' +
    '<div class="pf-bench-stats"><span>You <b class="' + (pfRet >= 0 ? 'up' : 'down') + '">' + fmtPct(pfRet) + '</b></span>' +
    '<span>S&amp;P 500 <b class="' + (spyRet >= 0 ? 'up' : 'down') + '">' + fmtPct(spyRet) + '</b></span>' +
    '<span>' + (gap >= 0 ? 'Ahead by' : 'Behind by') + ' <b class="' + (gap >= 0 ? 'up' : 'down') + '">' + fmtNum(Math.abs(gap), 1) + ' pts</b></span></div>' +
    '<p class="fineprint" style="margin:8px 0 0">' + modeNote +
    (excluded ? ' ' + excluded + ' holding(s) left out (no purchase dates or average cost to date them).' : '') + '</p></div>';
  box.querySelectorAll('[data-bench]').forEach(function (b) {
    b.addEventListener('click', function () {
      lsSet(PF_BENCH_KEY, b.getAttribute('data-bench'));
      renderBench(false);
    });
  });
  var svgEl = box.querySelector('.pf-bench-chart');
  var zone = box.querySelector('#pf-scrub-zone');
  var grp = box.querySelector('#pf-scrub');
  var read = box.querySelector('#pf-bench-read');
  if (svgEl && zone && grp && read) {
    var sLn = box.querySelector('#pf-scrub-line');
    var cPf = box.querySelector('#pf-scrub-pf');
    var cSpy = box.querySelector('#pf-scrub-spy');
    var scrubbing = false;
    function scrubTo(clientX) {
      var rect = svgEl.getBoundingClientRect();
      if (!rect.width) return;
      var sx = (clientX - rect.left) / rect.width * 340;
      var i = Math.round((sx - 6) / 328 * (pfIdx.length - 1));
      i = Math.max(k0, Math.min(win.length - 1, i));
      while (i > k0 && !isNum(pfLine[i])) i--;
      if (!isNum(pfLine[i]) || !isNum(spyLine[i])) return;
      var x = X(i);
      grp.style.display = '';
      sLn.setAttribute('x1', x); sLn.setAttribute('x2', x);
      cPf.setAttribute('cx', x); cPf.setAttribute('cy', Y(pfLine[i]));
      cSpy.setAttribute('cx', x); cSpy.setAttribute('cy', Y(spyLine[i]));
      var key = win[i][0];
      var yr = Math.floor(key / 10000), mo = Math.floor(key / 100) % 100, dy = key % 100;
      var pv = pfLine[i] - 100, sv2 = spyLine[i] - 100;
      read.innerHTML = '<b class="pf-read-date">' + MONS[mo - 1] + ' ' + dy + ', ' + yr + '</b> \u00b7 You <b class="' + (pv >= 0 ? 'up' : 'down') + '">' + fmtPct(pv) + '</b> \u00b7 S&amp;P <b class="' + (sv2 >= 0 ? 'up' : 'down') + '">' + fmtPct(sv2) + '</b> \u00b7 ' + (pv - sv2 >= 0 ? 'Ahead' : 'Behind') + ' <b class="' + (pv - sv2 >= 0 ? 'up' : 'down') + '">' + fmtNum(Math.abs(pv - sv2), 1) + ' pts</b>';
    }
    zone.addEventListener('pointerdown', function (e) { scrubbing = true; try { zone.setPointerCapture(e.pointerId); } catch (err) {} scrubTo(e.clientX); e.preventDefault(); });
    zone.addEventListener('pointermove', function (e) { if (scrubbing) scrubTo(e.clientX); });
    zone.addEventListener('pointerup', function () { scrubbing = false; });
    zone.addEventListener('pointercancel', function () { scrubbing = false; });
  }
}

async function renderBench(force) {
  var box = $('pf-bench');
  if (!box) return;
  var positions = getPortfolio();
  if (!positions.length) { box.innerHTML = ''; return; }
  var period = pfBenchPeriod();
  var needYears = pfLongYears(period);
  var five = needYears > 0;
  var cacheKey = five ? PF_HIST5_KEY : PF_HIST_KEY;
  var hist = five ? pfHist5All() : pfHistAll();
  paintBench(box, hist, positions);
  var need = ['SPY'].concat(positions.map(function (p) { return p.ticker; }));
  var stale = need.some(function (t) { var hh = hist[t]; return !hh || (Date.now() - hh.ts > 12 * 3600 * 1000); });
  if (five) {
    var haveMeta = lsGet('sr_pfhist5_range', '');
    var haveYears = haveMeta === '15y' ? 15 : haveMeta === '5y' ? 5 : 0;
    if (haveYears < needYears) stale = true;
  }
  if ((force || stale) && !pfBenchBusy) {
    pfBenchBusy = true;
    if (!hist['SPY']) box.innerHTML = '<div class="card">' + sklChartHtml() + '</div>';
    var updated = {};
    Object.keys(hist).forEach(function (k) { updated[k] = hist[k]; });
    var fetchRange = five ? (Math.max(needYears, haveYears) <= 5 ? '5y' : '15y') : '1y';
    await Promise.all(need.map(async function (t) {
      try { updated[t] = await fetchPfHist(t, fetchRange, five ? '1wk' : '1d'); } catch (e) {}
    }));
    lsSet(cacheKey, updated);
    if (five) lsSet('sr_pfhist5_range', fetchRange);
    pfBenchBusy = false;
    if (pfLongYears(pfBenchPeriod()) > 0 === five) paintBench(box, five ? pfHist5All() : pfHistAll(), getPortfolio());
  }
}

/* ============================== journal ============================== */
var J_KEY = 'sr_journal_v1';
function getJournal() { return lsGet(J_KEY, {}); }
function setJournal(j) { lsSet(J_KEY, j); }
var editingTicker = null;
function startJournalEdit(T) {
  var j = getJournal();
  var e = j[T] || {};
  editingTicker = T;
  $('journal-editor-title').textContent = 'Entry — ' + T;
  $('j-ticker').value = T;
  $('j-ticker').readOnly = true;
  $('j-thesis').value = e.thesis || '';
  $('j-catalysts').value = e.catalysts || '';
  $('j-bull').value = e.bull || '';
  $('j-base').value = e.base || '';
  $('j-bear').value = e.bear || '';
  $('j-review').value = e.review || '';
  $('j-cancel').hidden = false;
  $('j-del').hidden = false;
  $('journal-editor-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function resetJournalForm() {
  editingTicker = null;
  $('journal-editor-title').textContent = 'New entry';
  $('j-ticker').readOnly = false;
  $('j-cancel').hidden = true;
  $('j-del').hidden = true;
  $('journal-form').reset();
}
function renderJournal() {
  var j = getJournal();
  var tickers = Object.keys(j).sort();
  var box = $('journal-list');
  if (!tickers.length) {
    box.innerHTML = '<div class="empty-note"><h2>No journal entries yet</h2><p>Write down your thesis before you buy — future you will want to know what past you was thinking.</p>' +
      '<div class="ex-row"><button type="button" class="btn-gold" data-j-start="1">Write your first entry</button></div></div>';
    var jb = box.querySelector('[data-j-start]');
    if (jb) jb.addEventListener('click', function () {
      var card = $('journal-editor-card'), ti = $('j-ticker');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (ti) { try { ti.focus({ preventScroll: true }); } catch (e) { ti.focus(); } }
    });
    return;
  }
  var html = '';
  tickers.forEach(function (T) {
    var e = j[T];
    html += '<div class="j-row"><h4>' + esc(T) + '</h4>' +
      (e.review ? '<div class="j-meta">Review by ' + esc(e.review) + '</div>' : '');
    if (e.thesis) html += '<p><span class="j-lab">Thesis</span><br>' + esc(e.thesis) + '</p>';
    if (e.catalysts) html += '<p><span class="j-lab">Catalysts</span><br>' + esc(e.catalysts) + '</p>';
    if (e.bull) html += '<p><span class="j-lab">Bull</span><br>' + esc(e.bull) + '</p>';
    if (e.base) html += '<p><span class="j-lab">Base</span><br>' + esc(e.base) + '</p>';
    if (e.bear) html += '<p><span class="j-lab">Bear</span><br>' + esc(e.bear) + '</p>';
    html += '<div><button class="link-btn" data-research="' + esc(T) + '">Research</button>' +
      '<button class="link-btn" data-j-edit="' + esc(T) + '">Edit</button></div></div>';
  });
  box.innerHTML = html;
  box.querySelectorAll('[data-research]').forEach(function (b) {
    b.addEventListener('click', function () { navPush(); switchTab('scorecard'); $('search-input').value = b.getAttribute('data-research'); runSearch(b.getAttribute('data-research')); });
  });
  box.querySelectorAll('[data-j-edit]').forEach(function (b) {
    b.addEventListener('click', function () { startJournalEdit(b.getAttribute('data-j-edit')); });
  });
}

/* ============================== glossary ============================== */
var GLOSSARY = [
  ['P/E ratio', 'The price of one share of stock divided by the earnings per one share of stock (EPS). What you pay for $1 of yearly profit. 20× means $20 per $1 of earnings.'],
  ['Forward P/E', 'The price of one share of stock divided by next year\'s expected earnings per one share of stock (EPS). Uses analyst estimates, so it\'s a guess about the future — cheaper-looking, but the estimate can be wrong.'],
  ['PEG ratio', 'P/E divided by the expected earnings growth rate. Tries to answer "am I overpaying for this growth?" Under 1 is traditionally "fair", under 0.75 is unusually cheap — or a warning that growth is about to fall off a cliff.'],
  ['Market cap', 'Share price × shares outstanding. The total price tag on the whole company. Your screen only looks at companies over $5B (large enough to be established).'],
  ['52-week high', 'The highest price in the last year. A stock 30% below it is on sale relative to recent sentiment — or something broke. Your screen wants 25%+ below, then the research decides which.'],
  ['EPS (earnings per share)', 'Company profits divided by all outstanding shares — how much of the profit belongs to each one share of stock. The single number most valuation math is built on. "TTM" = trailing twelve months (actual past). "Consensus" = the average of analyst estimates (guessed future).'],
  ['Outstanding shares', 'All the shares of the company that exist and are held by investors — the total number of pieces the company is split into. It is the divisor inside EPS (profits ÷ outstanding shares) and market cap (share price × outstanding shares). When the count rises, each share owns a smaller slice (see Dilution); when it falls, each share owns a bigger slice (see Buyback).'],
  ['Earnings cliff', 'When a cyclical company\'s earnings peak, then fall hard — memory chips, miners, commodities. The stock looks cheapest (lowest P/E) exactly at the peak, right before earnings collapse. The most common value trap there is.'],
  ['Gross margin', 'Revenue minus the direct cost of what was sold, as a % of revenue. High gross margin usually means pricing power — customers can\'t easily go elsewhere.'],
  ['Operating margin', 'Profit from the core business (after running costs, before interest and tax) as a % of revenue. Shows whether the business itself makes money.'],
  ['Profit margin', 'Final net profit as a % of revenue. What\'s left for shareholders after everything.'],
  ['Debt / Equity', 'Total debt divided by shareholder equity. Above ~2 means the company leans heavily on borrowed money — fine in good times, dangerous in bad ones.'],
  ['ROE (return on equity)', 'Profit divided by shareholder equity. How hard the owners\' money is working. Consistently above 15% is strong.'],
  ['Balance sheet', 'The snapshot of what a company owns and owes at one moment in time: assets on one side, liabilities and shareholder equity on the other — and the two sides always balance (assets = liabilities + equity). Unlike an earnings report, which covers a whole quarter or year, the balance sheet is a photograph, not a movie. It answers one question: how sturdy is this company right now?'],
  ['Assets', 'Everything a company owns that has value: cash, inventory, buildings, equipment, patents, and money customers owe it. One side of the balance sheet. The accounting equation ties it together: assets = liabilities + shareholder equity — everything a company owns is claimed by either its lenders or its owners.'],
  ['Liabilities', 'Everything a company owes: loans, bonds, unpaid bills, wages and taxes due. The other side of the balance sheet, across from assets. Paying liabilities down strengthens a company; piling them up is how the debt/equity ratio gets ugly.'],
  ['Shareholder equity', 'What would be left for the owners if the company sold everything it owns and paid off every debt: total assets minus total liabilities. Also called book value. It is the yardstick inside ROE and Debt/Equity — and it is an accounting number, not what the market will pay: market cap is the market\'s (usually much bigger) price tag on that same equity.'],
  ['Free cash flow', 'Cash left after running the business and maintaining it. The hardest number to fake — earnings are an opinion, cash is a fact.'],
  ['Beta', 'How much a stock moves versus the market. Beta 2 = roughly twice the market\'s swings, both ways. High beta + small position size, or hold on tight.'],
  ['Moat', 'A durable advantage that keeps competitors from eating the business — brand, network effects, patents, switching costs. Wide moat = pricing power that lasts.'],
  ['CAGR', 'Compound annual growth rate: the smooth yearly rate that gets you from start to finish. Used for earnings growth assumptions and investment returns.'],
  ['Dividend yield', 'Yearly dividends divided by price. A 3% yield pays you 3% of your money back each year, before any price movement.'],
  ['Analyst target', 'The average price analysts expect within ~12 months. Treat as a sentiment gauge, not a promise — targets chase prices as often as they predict them.'],
  ['TTM (trailing twelve months)', 'The last four reported quarters added together. TTM numbers are actual results, not estimates — but they blend old and new quarters, so they react slowly when a business speeds up or slows down.'],
  ['YoY (year over year)', 'This quarter (or year) compared with the same one a year earlier. The standard way growth is quoted, because it cancels out seasonal patterns like holiday sales.'],
  ['Consensus estimate', 'The average of all analysts\' forecasts for a number like EPS or revenue. It is the bar a company has to clear on earnings day — the stock often moves on whether the report beat or missed this, not on the raw number.'],
  ['Earnings surprise', 'Reported EPS minus the consensus estimate, usually as a %. Positive = a "beat", negative = a "miss". The app\'s miss and beat rates count how often each happened over the last several quarters.'],
  ['Adjusted (non-GAAP) EPS', 'Earnings with one-time items (lawsuits, restructuring, big write-downs) stripped out. This is the EPS analysts estimate and headlines quote. GAAP EPS follows the strict accounting rules and can look very different in a messy quarter.'],
  ['Guidance', 'The company\'s own forecast for the coming quarter or year, given by management. Stocks often move more on guidance than on the results just reported — the market trades the future, not the past.'],
  ['Fiscal year', 'A company\'s own 12-month reporting calendar. It often matches the calendar year, but not always — Walmart\'s fiscal 2026 ends in January 2026, for example. The FY labels in the Projection Builder refer to it.'],
  ['Cyclical', 'A business whose earnings rise and fall with an economic cycle — memory chips, steel, airlines, hotels. Cyclicals look cheapest at peak earnings, which is exactly when they are most dangerous.'],
  ['Value trap', 'A stock that looks cheap (low P/E, big drop from its high) because the business or its earnings are about to get worse. The discount is the market being right, not wrong.'],
  ['Margin of safety', 'The gap between what you pay and what you think a stock is worth. The wider it is, the more wrong you can afford to be. The value score hunts for it; it does not guarantee it.'],
  ['SWOT analysis', 'A four-box check of a business. Strengths and Weaknesses are INTERNAL — what the company itself excels at or falls short on: a strong brand, a loyal customer base, a strong balance sheet, unique technology; or high debt, a weak supply chain, a lack of capital. Opportunities and Threats are EXTERNAL — outside factors that could help or harm: a country cutting tariffs opens a new market (opportunity); rising material costs, tougher competition or tight labor supply squeeze the business (threats).'],
  ['Exit P/E (exit multiple)', 'The P/E you assume the market will pay for a stock when you sell it in the future. The Projection Builder multiplies future EPS by this to get the implied price — small changes here swing the answer a lot.'],
  ['Bear / Base / Bull case', 'Three versions of the same forecast: pessimistic, most likely, optimistic. In the Projection Builder they are your EPS path with growth shifted down 5 points, as-is, and up 5 points, with the exit P/E shifted down 20%, as-is, and up 20%.'],
  ['Implied price', 'The future price a projection works out to: future EPS × exit P/E. It is an "if these assumptions hold" number, not a prediction.'],
  ['Enterprise value', 'Market cap plus total debt minus cash. The cost of buying the whole business outright, debts and all. Better than market cap for comparing companies with very different borrowing.'],
  ['Buyback', 'When a company repurchases its own shares. Fewer shares means each remaining share owns a bigger slice of the profit, so EPS rises even if total profit doesn\'t.'],
  ['Dilution', 'The opposite of a buyback: the company issues more shares (often to pay employees in stock), so each share owns a smaller slice. Profit can grow while EPS shrinks.'],
  ['Drawdown', 'The fall from a peak. A stock 43.6% below its 52-week high is in a 43.6% drawdown from that high — deep enough to be opportunity or warning, which is what the research is for.']
];
/* Tiny line diagrams for the glossary (Justin's ask, 2026-10-29):
 * one simple visual per term, drawn in the app's two tones. */
var GLOSS_ART = {
'P/E ratio': '<rect x="14" y="8" width="118" height="27" class="ga"/><text x="73" y="26" class="gt" text-anchor="middle">PRICE $150</text><path d="M14 42h118"/><rect x="14" y="49" width="118" height="27"/><text x="73" y="67" class="gt" text-anchor="middle">EPS $5</text><text x="146" y="50" class="gt" font-size="15">=</text><text x="168" y="47" class="gtf" font-size="28">30\u00d7</text><text x="168" y="67" class="gt">PER $1 OF PROFIT</text>',
'Forward P/E': '<rect x="14" y="8" width="118" height="27" class="ga"/><text x="73" y="26" class="gt" text-anchor="middle">PRICE $150</text><path d="M14 42h118"/><rect x="14" y="49" width="118" height="27"/><text x="73" y="67" class="gt" text-anchor="middle">EPS $5</text><text x="146" y="50" class="gt" font-size="15">=</text><text x="168" y="47" class="gtf" font-size="28">30\u00d7</text><text x="168" y="67" class="gt">PER $1 OF PROFIT</text>',
'PEG ratio': '<path d="M150 14v42"/><path d="M98 56h104"/><path d="M150 14 106 28M150 14l44 14"/><path d="M90 28h32l-6 13H96Z"/><path d="M178 28h32l-6 13h-20Z"/><text x="94" y="20" class="gt">P/E</text><text x="172" y="20" class="gt">GROWTH</text><path d="M128 72h44"/>',
'Market cap': '<rect x="38" y="48" width="34" height="26"/><rect x="94" y="34" width="40" height="40" class="ga"/><rect x="156" y="16" width="48" height="58"/><path d="M22 74h256"/><text x="172" y="52" class="gtf">$</text><text x="222" y="40" class="gt">WHOLE COMPANY</text><text x="222" y="56" class="gt">VALUE</text>',
'52-week high': '<path d="M18 58h264"/><circle cx="52" cy="58" r="4" class="gaf"/><text x="32" y="76" class="gt">LOW</text><path d="M262 58V24"/><path d="M262 24l17 5-17 5" class="ga"/><text x="240" y="76" class="gt">HIGH</text><circle cx="166" cy="58" r="5" class="ga"/><text x="140" y="42" class="gt">PRICE NOW</text>',
'EPS (earnings per share)': '<circle cx="112" cy="42" r="30"/><path d="M112 42V12M112 42l26 17M112 42l-26 17"/><circle cx="212" cy="42" r="17" class="ga"/><text x="212" y="47" class="gtf" text-anchor="middle">$</text><text x="212" y="76" class="gt" text-anchor="middle">PER SHARE</text>',
'Outstanding shares': '<rect x="20" y="16" width="13" height="13"/><rect x="41" y="16" width="13" height="13" class="ga"/><rect x="62" y="16" width="13" height="13"/><rect x="20" y="35" width="13" height="13" class="ga"/><rect x="41" y="35" width="13" height="13"/><rect x="62" y="35" width="13" height="13" class="ga"/><rect x="20" y="54" width="13" height="13"/><rect x="41" y="54" width="13" height="13" class="ga"/><rect x="62" y="54" width="13" height="13"/><text x="96" y="38" class="gt">ALL THE SHARES</text><text x="96" y="56" class="gt">THAT EXIST</text>',
'Earnings cliff': '<path d="M16 66h50V50h50V32h50V16h36"/><path d="M202 16v42" class="ga"/><path d="M195 50l7 9 7-9" class="ga"/><path d="M218 66h64" stroke-dasharray="4 5"/><text x="222" y="50" class="gt">THE DROP</text>',
'Gross margin': '<rect x="18" y="30" width="264" height="22"/><rect x="18" y="30" width="158" height="22" class="gab"/><text x="18" y="20" class="gt">$1 OF SALES</text><text x="52" y="70" class="gt">KEPT 60%</text><text x="206" y="70" class="gt">COSTS</text>',
'Operating margin': '<rect x="18" y="30" width="264" height="22"/><rect x="18" y="30" width="79" height="22" class="gab"/><path d="M150 30v22M224 30v22"/><text x="18" y="20" class="gt">$1 OF SALES</text><text x="30" y="70" class="gt">KEPT 30%</text><text x="140" y="70" class="gt">RUNNING COSTS</text>',
'Profit margin': '<rect x="18" y="30" width="264" height="22"/><rect x="18" y="30" width="27" height="22" class="gab"/><text x="18" y="20" class="gt">$1 OF SALES</text><text x="18" y="70" class="gtf">KEPT 10%</text><text x="150" y="70" class="gt">EVERYTHING IT COSTS TO EARN IT</text>',
'Debt / Equity': '<path d="M148 10v16"/><path d="M64 34 148 26l84 6"/><path d="M64 34l-13 19h26Z" class="ga"/><path d="M232 32l-13 19h26Z"/><path d="M124 76h48"/><text x="36" y="70" class="gtf">DEBT</text><text x="206" y="70" class="gt">EQUITY</text>',
'ROE (return on equity)': '<circle cx="50" cy="42" r="18"/><text x="50" y="47" class="gtf" text-anchor="middle">$1</text><path d="M80 42h52" class="ga"/><path d="M124 34l10 8-10 8" class="ga"/><circle cx="182" cy="42" r="18" class="ga"/><text x="182" y="47" class="gtf" text-anchor="middle">$</text><text x="214" y="47" class="gtf">+15% A YEAR</text>',
'Balance sheet': '<rect x="82" y="10" width="132" height="64"/><path d="M148 10v64M82 26h132"/><text x="94" y="54" class="gt">OWNS</text><text x="158" y="48" class="gt">OWES</text><text x="158" y="64" class="gt">+ OWNERS</text>',
'Assets': '<path d="M38 74V36l24-15 24 15v38"/><path d="M30 74h64"/><circle cx="148" cy="46" r="20" class="ga"/><text x="148" y="51" class="gtf" text-anchor="middle">$</text><rect x="204" y="30" width="54" height="44"/><path d="M204 45h54M204 59h54"/><text x="38" y="14" class="gt">THINGS OF VALUE IT OWNS</text>',
'Liabilities': '<path d="M92 12h84v58l-8.4-6-8.4 6-8.4-6-8.4 6-8.4-6-8.4 6L117 70l-8.4-6-8.4 6-8.2-6Z"/><path d="M108 30h52M108 44h52"/><text x="192" y="40" class="gt">BILLS AND</text><text x="192" y="56" class="gt">DEBTS OWED</text>',
'Shareholder equity': '<circle cx="106" cy="42" r="30"/><path d="M106 42V12a30 30 0 0 1 26 15Z" class="gab"/><path d="M106 42V12M106 42l26 15"/><text x="160" y="38" class="gt">LEFT OVER</text><text x="160" y="54" class="gt">FOR THE OWNERS</text>',
'Free cash flow': '<path d="M44 14h46v11H64v9"/><path d="M55 34h19"/><path d="M64 45c5 7 5 10 0 14-5-4-5-7 0-14Z" class="ga"/><path d="M158 42h66l-7 32h-52Z"/><path d="M150 42h82"/><text x="196" y="30" class="gt" text-anchor="middle">CASH LEFT OVER</text>',
'Beta': '<path d="M14 56 88 48 162 52 236 42 286 46"/><path d="M14 64 60 28 106 68 152 20 198 64 244 26 286 54" class="ga"/><text x="14" y="14" class="gt">MARKET</text><text x="196" y="14" class="gtf">STOCK, BETA 2</text>',
'Moat': '<path d="M116 72V38h10V27h12v11h24V27h12v11h10v34"/><path d="M138 72V56a12 12 0 0 1 24 0v16"/><ellipse cx="150" cy="76" rx="88" ry="6" class="ga"/><text x="196" y="34" class="gt">HARD TO</text><text x="196" y="49" class="gt">ATTACK</text>',
'CAGR': '<path d="M18 70C90 66 150 40 282 13" class="ga"/><path d="M18 70 282 13" stroke-dasharray="4 5"/><circle cx="18" cy="70" r="3.5" class="gaf"/><circle cx="150" cy="46" r="3.5" class="gaf"/><circle cx="282" cy="13" r="3.5" class="gaf"/><text x="282" y="76" class="gt" text-anchor="end">SAME % EVERY YEAR, ON AVERAGE</text>',
'Dividend yield': '<rect x="28" y="10" width="60" height="60" class="gab"/><rect x="28" y="10" width="60" height="60" class="ga"/><rect x="76" y="58" width="10" height="10" class="gaf"/><path d="M90 63h21M105 57l6 6-6 6" class="ga"/><rect x="115" y="55" width="16" height="16" class="ga"/><rect x="118" y="58" width="10" height="10" class="gaf"/><text x="58" y="82" text-anchor="middle" class="gt">YOUR MONEY</text><text x="146" y="30" class="gt">CASH PAID TO YOU</text><text x="146" y="48" class="gt">EVERY YEAR</text><text x="146" y="66" class="gtf">YIELD 3%</text>',
'Analyst target': '<circle cx="126" cy="42" r="30"/><circle cx="126" cy="42" r="18" class="ga"/><circle cx="126" cy="42" r="5" class="gaf"/><path d="M218 68 144 49" class="ga"/><path d="M206 68h13M209 56l3 12" class="ga"/><text x="188" y="22" class="gt">WHERE ANALYSTS AIM</text>',
'TTM (trailing twelve months)': '<path d="M28 28h224v24H28Z"/><path d="M47 28v24M65 28v24M84 28v24M102 28v24M121 28v24M140 28v24M158 28v24M177 28v24M196 28v24M214 28v24M233 28v24"/><path d="M28 64h224" class="ga"/><text x="140" y="79" class="gt" text-anchor="middle">THE LAST 12 MONTHS</text>',
'YoY (year over year)': '<path d="M22 74h256"/><rect x="82" y="36" width="36" height="38"/><rect x="178" y="18" width="36" height="56" class="ga"/><text x="64" y="26" class="gt">LAST YEAR</text><text x="164" y="10" class="gt">THIS YEAR</text><path d="M130 46 166 28" class="ga"/><path d="M154 26h13v13" class="ga"/>',
'Consensus estimate': '<circle cx="92" cy="28" r="3" class="gaf"/><circle cx="126" cy="46" r="3" class="gaf"/><circle cx="158" cy="24" r="3" class="gaf"/><circle cx="190" cy="42" r="3" class="gaf"/><circle cx="224" cy="30" r="3" class="gaf"/><path d="M84 60 232 34" stroke-dasharray="4 5"/><text x="150" y="78" class="gt" text-anchor="middle">MANY ANALYSTS, ONE AVERAGE</text>',
'Earnings surprise': '<path d="M28 54h176" stroke-dasharray="5 4"/><text x="28" y="42" class="gt">EXPECTED <tspan class="gtf">100</tspan></text><circle cx="240" cy="24" r="6" class="gaf"/><path d="M240 34v16" class="ga"/><text x="254" y="29" class="gtf">110</text><text x="222" y="66" class="gtf">BEAT!</text>',
'Adjusted (non-GAAP) EPS': '<rect x="28" y="16" width="182" height="16"/><rect x="162" y="16" width="48" height="16"/><path d="M168 38l36-16M168 22l36 16" class="ga"/><rect x="28" y="52" width="132" height="16" class="ga"/><text x="222" y="28" class="gt">ONE-OFF</text><text x="222" y="64" class="gt">REMOVED</text>',
'Guidance': '<path d="M104 76V14"/><path d="M104 20h86l11 10-11 10h-86" class="ga"/><text x="150" y="62" class="gt" text-anchor="middle">ITS OWN FORECAST FOR WHAT IS NEXT</text>',
'Fiscal year': '<rect x="86" y="12" width="118" height="60"/><path d="M86 27h118M115 12v60M145 12v60M174 12v60M86 42h118M86 57h118"/><circle cx="159" cy="49" r="10" class="ga"/><text x="216" y="40" class="gt">STARTS HERE,</text><text x="216" y="56" class="gt">NOT ALWAYS JAN</text>',
'Cyclical': '<path d="M12 42c22-30 38-30 60 0s38 30 60 0 38-30 60 0 38 30 60 0" class="ga"/><text x="16" y="11" class="gt">BOOM</text><text x="80" y="80" class="gt">BUST</text><text x="152" y="11" class="gt">BOOM</text><text x="228" y="80" class="gt">BUST</text>',
'Value trap': '<path d="M50 16h46l30 30-34 34-30-30V16Z"/><circle cx="64" cy="30" r="4"/><text x="76" y="64" class="gt">CHEAP!</text><path d="M192 16v42" class="ga"/><path d="M182 48l10 12 10-12" class="ga"/><text x="210" y="40" class="gt">STILL</text><text x="210" y="56" class="gt">FALLING</text>',
'Margin of safety': '<path d="M18 24h264"/><text x="18" y="15" class="gt">REAL VALUE</text><path d="M18 62h264" class="ga"/><text x="18" y="79" class="gtf">PRICE YOU PAY</text><path d="M252 29v27M245 37l7-8 7 8M245 48l7 8 7-8" class="ga"/><text x="120" y="48" class="gt">THE CUSHION</text>',
'SWOT analysis': '<rect x="84" y="8" width="132" height="68"/><path d="M150 8v68M84 42h132"/><text x="117" y="31" class="gtf" text-anchor="middle">S</text><text x="183" y="31" class="gt" text-anchor="middle">W</text><text x="117" y="65" class="gt" text-anchor="middle">O</text><text x="183" y="65" class="gtf" text-anchor="middle">T</text>',
'Exit P/E (exit multiple)': '<path d="M16 66C80 60 140 40 214 26"/><path d="M228 58V14" class="ga"/><path d="M228 14l27 7-27 7" class="gab"/><text x="196" y="78" class="gt">AT THE EXIT YEAR</text>',
'Bear / Base / Bull case': '<path d="M18 14l46 14 46-2"/><text x="226" y="26" class="gt">BEAR</text><path d="M18 44l46-2 46 2"/><text x="226" y="50" class="gt">BASE</text><path d="M18 72l46-13 46 3" class="ga"/><text x="226" y="76" class="gtf">BULL</text>',
'Implied price': '<path d="M22 62C88 58 158 40 220 26" stroke-dasharray="5 5" class="ga"/><circle cx="22" cy="62" r="4" class="gaf"/><rect x="236" y="12" width="38" height="22" class="ga"/><text x="255" y="28" class="gtf" text-anchor="middle">$?</text><text x="22" y="80" class="gt">TODAY</text><text x="196" y="56" class="gt">IF THE PLAN WORKS</text>',
'Enterprise value': '<path d="M34 74V34l22-13 22 13v40"/><text x="102" y="54" class="gtf">+</text><path d="M126 74V44h34v30M126 59h34"/><text x="186" y="54" class="gtf">-</text><circle cx="222" cy="48" r="15" class="ga"/><text x="222" y="53" class="gtf" text-anchor="middle">$</text><text x="112" y="20" class="gt">DEBT</text><text x="200" y="20" class="gt">CASH</text><text x="252" y="54" class="gt">TOTAL PRICE</text>',
'Buyback': '<circle cx="92" cy="42" r="26"/><path d="M92 42V16M92 42l22 13"/><path d="M206 18a27 27 0 1 1-9 15" class="ga"/><path d="M188 10l9 12 11-7" class="ga"/><text x="196" y="80" class="gt" text-anchor="middle">FEWER SHARES LEFT</text>',
'Dilution': '<g transform="translate(0,-2)"><circle cx="72" cy="42" r="26"/><path d="M72 16v52M46 42h52"/><path d="M112 42h26" class="ga"/><path d="M132 35l8 7-8 7" class="ga"/><circle cx="198" cy="42" r="26" class="ga"/><path d="M198 16v52M172 42h52M180 24l36 36M216 24l-36 36" class="ga"/></g><text x="146" y="80" class="gt" text-anchor="middle">SAME PIE, MORE SLICES</text>',
'Drawdown': '<path d="M14 22 82 13 148 56 214 47 286 26"/><circle cx="82" cy="13" r="4" class="gaf"/><circle cx="148" cy="56" r="4" class="gaf"/><path d="M112 19v30M105 26l7-8 7 8M105 42l7 7 7-7" class="ga"/><text x="126" y="42" class="gtf">-35%</text>'
};


/* Glossary diagrams are fixed 300-unit-wide SVGs whose labels are placed
 * at absolute x positions — a long label placed mid-diagram runs past the
 * right edge and gets clipped by the viewBox (Justin's screenshot,
 * 2026-10-29: Profit margin's "EVERYTHING IT COSTS TO EARN IT" cut off).
 * Root fix: measure every label after render and shrink its font just
 * enough to fit inside the viewBox, honoring its text-anchor. Applies to
 * every diagram, present and future; wording and layout are untouched. */
function fitGlossText() {
  var svgs = document.querySelectorAll('#gloss-list .gloss-art svg');
  for (var i = 0; i < svgs.length; i++) {
    var texts = svgs[i].querySelectorAll('text');
    for (var j = 0; j < texts.length; j++) {
      var el = texts[j];
      try {
        var bb = el.getBBox();
        if (!bb || !bb.width) continue; /* hidden tab: retried on switchTab */
        var anchor = el.getAttribute('text-anchor') || 'start';
        var allowed;
        if (anchor === 'middle') allowed = 2 * Math.min(bb.x + bb.width / 2 - 2, 298 - (bb.x + bb.width / 2));
        else if (anchor === 'end') allowed = bb.x + bb.width - 2;
        else allowed = 298 - bb.x;
        if (allowed < bb.width) {
          var fs = parseFloat(window.getComputedStyle(el).fontSize) || 10.5;
          el.style.fontSize = Math.max(6, fs * (allowed / bb.width) * 0.99) + 'px';
        }
      } catch (e) {}
    }
  }
}

function renderGlossary(filter, exactTerm) {
  var f = (filter || '').toLowerCase();
  var html = '';
  GLOSSARY.forEach(function (g) {
    if (exactTerm) { if (g[0] !== exactTerm) return; }
    else if (f && g[0].toLowerCase().indexOf(f) === -1 && g[1].toLowerCase().indexOf(f) === -1) return;
    html += '<div class="g-item" data-term="' + esc(g[0]) + '"><div class="g-term">' + esc(g[0]) + '</div>' +
      (GLOSS_ART[g[0]] ? '<div class="gloss-art"><svg viewBox="0 0 300 84" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + GLOSS_ART[g[0]] + '</svg></div>' : '') +
      '<div class="g-def">' + glossLinkify(g[1], g[0]) + '</div></div>';
  });
  $('gloss-list').innerHTML = html || '<div class="empty-note"><h2>No matches</h2><p>No glossary term matches that search.</p><div class="ex-row"><button type="button" class="btn-gold" id="gloss-clear">Clear search</button></div></div>';
  var gc = $('gloss-clear');
  if (gc) gc.addEventListener('click', function () {
    var gs = $('gloss-search'); if (gs) gs.value = '';
    renderGlossary('');
  });
  fitGlossText();
}

/* ============================== data backup ============================== */
function collectBackup() {
  return { app: 'stock-research', version: 1, exportedAt: new Date().toISOString(),
           watchlist: getWatchlist(), portfolio: getPortfolio(), journal: getJournal(), aiSwots: lsGet(AI_SWOT_KEY, {}), projections: getProjections() };
}
function doExport() {
  var json = JSON.stringify(collectBackup(), null, 2);
  $('backup-text').value = json;
  var status = $('backup-status');
  status.className = 'status';
  try {
    var blob = new Blob([json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'stock-research-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    status.textContent = 'Backup downloaded — it is also in the box below, in case you would rather copy it as text.';
  } catch (e) {
    status.textContent = 'Your backup is in the box below — select it and copy it somewhere safe.';
  }
}
function importBackupText(text) {
  var status = $('backup-status');
  var obj;
  try { obj = JSON.parse(String(text || '')); } catch (e) {
    status.className = 'status err'; status.textContent = 'That does not look like a backup (could not read it).'; return;
  }
  var wl = obj && Array.isArray(obj.watchlist) ? obj.watchlist : null;
  var j = obj && obj.journal && typeof obj.journal === 'object' && !Array.isArray(obj.journal) ? obj.journal : null;
  var ai = obj && obj.aiSwots && typeof obj.aiSwots === 'object' && !Array.isArray(obj.aiSwots) ? obj.aiSwots : null;
  var pf = obj && Array.isArray(obj.portfolio) ? obj.portfolio : null;
  var pj = obj && obj.projections && typeof obj.projections === 'object' && !Array.isArray(obj.projections) ? obj.projections : null;
  if (!wl && !j && !ai && !pf && !pj) {
    status.className = 'status err';
    status.textContent = 'That file has no watchlist, portfolio, journal or saved SWOTs in it — not a Stock Research backup.';
    return;
  }
  if (!window.confirm('Replace your current watchlist, portfolio, journal and saved SWOTs with this backup?')) return;
  if (wl) setWatchlist(wl);
  if (pj) setProjections(pj);
  if (pf) setPortfolio(pf);
  if (j) setJournal(j);
  if (ai) lsSet(AI_SWOT_KEY, ai);
  renderWatchlist(false);
  renderPortfolio(false);
  renderJournal();
  renderPjSaved();
  if (lastStock) renderScorecard(lastStock);
  status.className = 'status';
  status.textContent = 'Backup restored: ' + (wl ? wl.length : 0) + ' watchlist item(s), ' + (pf ? pf.length : 0) + ' portfolio holding(s), ' + (j ? Object.keys(j).length : 0) + ' journal entr(ies)' + (ai ? ', ' + Object.keys(ai).length + ' saved SWOT(s)' : '') + '.';
}

/* ============================== theme & settings ============================== */
function applyTheme(t) {
  /* Liu: a theme flip must not fire every transition in the app at
   * once — suppress them for the switch, restore two frames later. */
  var rootEl = document.documentElement;
  rootEl.classList.add('theme-switching');
  rootEl.setAttribute('data-theme', t);
  requestAnimationFrame(function () {
    requestAnimationFrame(function () { rootEl.classList.remove('theme-switching'); });
  });
  setTimeout(function () { rootEl.classList.remove('theme-switching'); }, 150);
  try { localStorage.setItem('sr_theme', t); } catch (e) {}
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0d0d0f' : '#ffffff');
  var dBtn = $('theme-dark'), lBtn = $('theme-light');
  if (dBtn && lBtn) {
    dBtn.classList.toggle('active', t === 'dark');
    lBtn.classList.toggle('active', t === 'light');
  }
}

/* ============================== ticker autocomplete ============================== */
/* Suggestion dropdown for ticker inputs: type a company name ("apple",
 * "sofi tech") or a partial ticker and pick the right symbol. Sources:
 * Yahoo symbol search, falling back to Nasdaq's autocomplete — both ride
 * the same relay race as the rest of the app. */
var sugCache = {};
async function tickerSuggestions(q) {
  var query = String(q || '').trim();
  if (query.length < 2) return [];
  /* 60-second cache, shared with the dropdown: when the user hits
   * Research a moment after the dropdown loaded, the resolve step
   * reuses those results instead of refetching into a relay wave
   * and coming back empty (Justin's report, 2026-11-15: typed a
   * name, hit Research without tapping the dropdown, got told
   * there were no matching stocks). */
  var ck = query.toLowerCase();
  var hit = sugCache[ck];
  if (hit && Date.now() - hit.ts < 60000) return hit.items;
  var out = await tickerSuggestionsFetch(query);
  if (out && out.length) sugCache[ck] = { ts: Date.now(), items: out };
  return out;
}
async function tickerSuggestionsFetch(q) {
  var query = String(q || '').trim();
  if (query.length < 2) return [];
  try {
    var y = await relayJSON('https://query2.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(query) + '&quotesCount=7&newsCount=0');
    var yq = ((y && y.quotes) || []).filter(function (x) {
      return x && x.symbol && (x.quoteType === 'EQUITY' || x.quoteType === 'ETF');
    }).map(function (x) {
      return { symbol: x.symbol, name: x.longname || x.shortname || '', exch: x.exchDisp || x.exchange || '' };
    });
    if (yq.length) return yq.slice(0, 7);
  } catch (e) {}
  try {
    var n = await relayJSON('https://api.nasdaq.com/api/autocomplete/slookup/10?search=' + encodeURIComponent(query));
    return ((n && n.data) || []).filter(function (x) {
      return x && x.symbol && x.asset === 'STOCKS';
    }).slice(0, 7).map(function (x) {
      return { symbol: x.symbol, name: (x.name || '').replace(/\s+Common Stock$/i, ''), exch: x.exchange || '' };
    });
  } catch (e) {}
  return [];
}
/* Resolve free text to a ticker (2026-11-05, Justin's ask): typing a
 * company NAME ("Micron") used to be treated as a ticker symbol, and
 * the load spun forever on an empty result. Now the same suggestions
 * behind the dropdown decide: an exact symbol match wins; otherwise
 * the dropdown's top pick is used automatically. Ticker-shaped input
 * already known locally (the loaded stock, watchlist, portfolio)
 * skips the lookup, and any lookup failure falls back to the raw
 * text, exactly as before. */
function looksKnownTicker(T) {
  if (!/^[A-Z]{1,5}([.\-][A-Z])?$/.test(T)) return false;
  try {
    if (typeof lastStock !== 'undefined' && lastStock && lastStock.ticker === T) return true;
    if (getWatchlist().some(function (w) { return w.ticker === T; })) return true;
    if (getPortfolio().some(function (p) { return p.ticker === T; })) return true;
  } catch (e) {}
  return false;
}

var scanTickerSet = null;
function scanKnowsTicker(T) {
  try {
    if (!scanTickerSet) {
      scanTickerSet = {};
      var data = lsGet('sr_scan_data_v1', null);
      var idxs = data ? Object.keys(data) : [];
      idxs.forEach(function (ix) {
        var part = data[ix] || {};
        (part.recs || []).forEach(function (r) { if (r && (r.t || r.ticker)) scanTickerSet[String(r.t || r.ticker).toUpperCase()] = 1; });
        (part.top || []).forEach(function (r) { if (r && (r.t || r.ticker)) scanTickerSet[String(r.t || r.ticker).toUpperCase()] = 1; });
      });
    }
    return !!scanTickerSet[T];
  } catch (e) { return false; }
}
/* Any trace of the symbol in the app's own per-ticker caches means
 * it loaded successfully before, so it is a real ticker even if the
 * suggestion services are unreachable right now. */
function localKnowsTicker(T) {
  if (scanKnowsTicker(T)) return true;
  try {
    var qm = lsGet('sr_qmetrics_v1', null);
    if (qm && qm[T]) return true;
    var qc = lsGet('sr_qcache_v1', null);
    if (qc && qc[T]) return true;
  } catch (e) { }
  return false;
}

/* Returns '' for empty input, null when nothing matches, else the
 * resolved ticker. The old version fell back to the raw text when
 * the lookup came back empty, so a typed NAME (or a typo) was
 * fetched as if it were a symbol and ground through three retries
 * before failing — the user had to tap the dropdown first. Now:
 * one retry (relays fail in waves), then a bare symbol is trusted
 * only if the local scan universe knows it; anything else is an
 * honest no-match and the caller says so right away. */
async function resolveTickerInput(raw) {
  var q = String(raw || '').trim();
  if (!q) return '';
  var up = q.toUpperCase();
  if (looksKnownTicker(up)) return up;
  var items = [];
  try { items = await tickerSuggestions(q); } catch (e) {}
  if (!items || !items.length) {
    await new Promise(function (res) { setTimeout(res, 700); });
    try { items = await tickerSuggestions(q); } catch (e) {}
  }
  if (items && items.length) {
    for (var i = 0; i < items.length; i++) {
      if (items[i].symbol && items[i].symbol.toUpperCase() === up) return items[i].symbol.toUpperCase();
    }
    if (items[0].symbol) return items[0].symbol.toUpperCase();
  }
  if (/^[A-Z]{1,5}([\.\-][A-Z])?$/.test(up) && localKnowsTicker(up)) return up;
  return null;
}
/* Liu: an input that can't be used shakes, so the error is felt,
 * not just read. Re-adding the class restarts the animation. */
function shakeEl(el) {
  if (!el) return;
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}
function noMatchMsg(raw) {
  return 'No matching stocks for \u201c' + String(raw || '').trim() + '\u201d. Check the spelling, or type the company name and pick from the list.';
}

/* Bound a promise so no load can spin forever on a hung route. */
function withTimeout(p, ms, msg) {
  return Promise.race([p, new Promise(function (_, rej) {
    setTimeout(function () { rej(new Error(msg)); }, ms);
  })]);
}

function attachAutocomplete(input, onPick) {
  if (!input) return;
  var list = document.createElement('div');
  list.className = 'ac-list';
  list.setAttribute('role', 'listbox');
  list.style.display = 'none';
  document.body.appendChild(list);
  var seq = 0, timer = null, activeIdx = -1;
  function hide() { list.style.display = 'none'; activeIdx = -1; }
  function place() {
    var r = input.getBoundingClientRect();
    var vv = window.visualViewport;
    var vw = vv ? vv.width : window.innerWidth;
    var vh = vv ? vv.height : window.innerHeight;
    var vL = vv ? vv.offsetLeft : 0;
    var vT = vv ? vv.offsetTop : 0;
    // Wider than narrow inputs so full company names fit, but never
    // wider than the screen and never hanging off either edge.
    var w = Math.min(Math.max(r.width, 270), vw - 16);
    var left = Math.min(Math.max(r.left, vL + 8), vL + vw - w - 8);
    list.style.left = left + 'px';
    list.style.width = w + 'px';
    // Cap the height to the space that is actually visible (an open
    // keyboard shrinks it), open toward whichever side has more room,
    // and clamp the result inside the viewport: the options can never
    // run off the top or bottom of the screen again. Extra options
    // scroll inside the list.
    var below = (vT + vh) - r.bottom - 10;
    var above = r.top - vT - 10;
    var openUp = below < 200 && above > below;
    list.style.maxHeight = Math.max(90, Math.min(302, openUp ? above : below)) + 'px';
    var wasHidden = list.style.display === 'none';
    if (wasHidden) { list.style.visibility = 'hidden'; list.style.display = 'block'; }
    var h = list.offsetHeight;
    var top = openUp ? r.top - 4 - h : r.bottom + 4;
    var lo = vT + 6, hi = vT + vh - h - 6;
    var tbEl = document.querySelector('.topbar');
    if (tbEl) lo = Math.max(lo, tbEl.getBoundingClientRect().bottom + 4);
    if (hi < lo) hi = lo;
    list.style.top = Math.min(Math.max(top, lo), hi) + 'px';
    if (wasHidden) { list.style.display = 'none'; list.style.visibility = ''; }
  }
  function show(items) {
    if (!items.length) { hide(); return; }
    list.innerHTML = items.map(function (it) {
      return '<button type="button" class="ac-item" role="option" aria-selected="false" data-sym="' + esc(it.symbol) + '">' +
        '<span class="ac-top"><span class="ac-sym">' + esc(it.symbol) + '</span>' +
        (it.exch ? '<span class="ac-exch">' + esc(it.exch) + '</span>' : '') + '</span>' +
        '<span class="ac-name">' + esc(it.name) + '</span></button>';
    }).join('');
    place();
    list.style.display = 'block';
    /* 150ms settle-in, same as every other dropdown (rule 5). */
    if (typeof list.animate === 'function') {
      try { list.animate([{ opacity: 0, transform: 'translateY(2px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 150, easing: 'ease-out' }); } catch (e) {}
    }
    list.querySelectorAll('.ac-item').forEach(function (b) {
      b._pick = function () {
        var sym = b.getAttribute('data-sym');
        input.value = sym;
        hide();
        input.blur();
        if (onPick) onPick(sym);
      };
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); b._pick(); });
    });
    activeIdx = -1;
  }
  input.addEventListener('input', function () {
    var q = input.value;
    var my = ++seq;
    if (timer) clearTimeout(timer);
    if (String(q).trim().length < 2) { hide(); return; }
    timer = setTimeout(async function () {
      var items = await tickerSuggestions(q);
      if (my !== seq) return;
      show(items);
    }, 220);
  });
  input.addEventListener('focus', function () {
    // Inputs low on the screen (Quarterly Metrics sits below the
    // Projection Builder) used to get a dropdown flipped up over the
    // header; the other inputs all sit high and open downward. Bring
    // a low input up to the same zone on focus so its list opens
    // downward, attached, like everywhere else.
    setTimeout(function () {
      var r = input.getBoundingClientRect();
      var vv = window.visualViewport;
      var vh = vv ? vv.height : window.innerHeight;
      var vT = vv ? vv.offsetTop : 0;
      if (r.top <= vT + vh * 0.45) return;
      var main = document.querySelector('main');
      var tb = document.querySelector('.topbar');
      var headB = tb ? tb.getBoundingClientRect().bottom : vT + 56;
      if (main) main.scrollTop += r.top - headB - 14;
    }, 350);
  });
  input.addEventListener('blur', function () { setTimeout(hide, 180); });
  function setActive(i) {
    var items = list.querySelectorAll('.ac-item');
    activeIdx = i;
    items.forEach(function (b, j) {
      b.classList.toggle('ac-on', j === i);
      b.setAttribute('aria-selected', j === i ? 'true' : 'false');
    });
    if (i >= 0 && items[i]) items[i].scrollIntoView({ block: 'nearest' });
  }
  /* Full keyboard (dropdown rule): arrows walk the suggestions,
   * Enter picks the highlighted one, Escape closes. */
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { hide(); return; }
    if (list.style.display === 'none') return;
    var items = list.querySelectorAll('.ac-item');
    if (!items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      var n = items.length;
      var i = activeIdx < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1)
        : (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      setActive(i);
    } else if (e.key === 'Enter' && activeIdx >= 0 && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx]._pick();
    }
  });
  window.addEventListener('resize', function () { if (list.style.display !== 'none') place(); });
  var mainEl = document.querySelector('main');
  if (mainEl) mainEl.addEventListener('scroll', function () { if (list.style.display !== 'none') place(); }, { passive: true });
}

/* ============================== tabs & init ============================== */
/* ===== Market tab (2026-11-15) =====
 * One full-width panel per market gauge (Justin's layout call:
 * NOT a grid like Charts — each gauge gets its own panel with its
 * chart inline). Data comes from the Worker's GET /market bundle
 * (each series parsed + cached server-side from its public
 * source); the app day-caches the bundle and paints the cache
 * first, refreshing in the background (same stale-while-revalidate
 * pattern as the watchlist CAGRs). A series missing from the
 * bundle simply doesn't get a panel. */
var MKT_KEY = 'sr_market_v1';
var MKT_URL = 'https://api.mispricedstocks.app/market';
var mktBundle = null, mktLoading = false;
var mktWin = {};   // defId -> window in months, set by the range slider (absent = the def's default pill)
var MKT_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function mktFmt2(v) { return isNum(v) ? (Math.round(v * 100) / 100).toFixed(2) : '—'; }
function mktFmt1(v) { return isNum(v) ? (Math.round(v * 10) / 10).toFixed(1) : '—'; }
function mktMonLabel(iso) {
  var p = String(iso || '').split('-');
  if (p.length < 2) return String(iso || '');
  return MKT_MON[parseInt(p[1], 10) - 1] + ' ' + p[0];
}
function mktAsOfLabel(s) {
  if (!s) return '';
  if (s.extra && s.extra.week) return 'Week ending ' + s.extra.week.replace(/^(\w+) (\d+),/, '$1 $2,');
  var a = s.asOf || (s.points.length ? s.points[s.points.length - 1][0] : '');
  if (!a) return '';
  var p = String(a).split('-');
  if (p.length === 3 && p[2] !== '01') return MKT_MON[parseInt(p[1], 10) - 1] + ' ' + parseInt(p[2], 10) + ', ' + p[0];
  return mktMonLabel(a);
}
function mktLast(pts) { return pts && pts.length ? pts[pts.length - 1][1] : null; }
function mktAddMonths(iso, n) {
  var d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
function mktSlice(pts, months) {
  if (!pts || !pts.length || !months) return pts || [];
  var cut = mktAddMonths(pts[pts.length - 1][0], -months);
  var out = pts.filter(function (p) { return p[0] >= cut; });
  return out.length >= 2 ? out : pts.slice(-2);
}
/* The range slider (Justin's ask, 2026-11-26) replaced the range
 * pills: one logarithmic slider per panel sets the window in
 * months -- log so the short end gets real travel on series that
 * run back to 1871. The window's right edge is always the latest
 * point. */
function mktSpanMonths(pts) {
  if (!pts || pts.length < 2) return 1;
  var ms = Date.parse(pts[pts.length - 1][0]) - Date.parse(pts[0][0]);
  return Math.max(1, Math.round(ms / (30.4375 * 86400000)));
}
function mktFullPts(def, b) {
  if (def.kind === 'curve') return mktCurvePts(b);
  if (def.kind === 'dual') return (b.series.ey || {}).points || [];
  var s = mktDefData(def, b);
  return (s && s.points) || [];
}
function mktMinMonths(def) {
  var m = null;
  /* The 'All' pill carries 0 months -- it is not a window and
   * must not poison the minimum. */
  (def.ranges || []).forEach(function (r) { if (r[1] > 0 && (m === null || r[1] < m)) m = r[1]; });
  return m || 12;
}
function mktWinMonths(def, b) {
  if (mktWin[def.id] !== undefined) return mktWin[def.id];
  var months = 0;
  (def.ranges || []).forEach(function (r) { if (r[0] === def.def) months = r[1]; });
  return months;
}
function mktWinT(def, b, months) {
  var minM = mktMinMonths(def), maxM = mktSpanMonths(mktFullPts(def, b));
  if (maxM <= minM) return 1;
  var eff = !months ? maxM : Math.max(minM, Math.min(maxM, months));
  var t = Math.log(eff / minM) / Math.log(maxM / minM);
  return Math.max(0, Math.min(1, t));
}
function mktMonthsFromT(def, b, t) {
  var minM = mktMinMonths(def), maxM = mktSpanMonths(mktFullPts(def, b));
  if (maxM <= minM) return maxM;
  if (t >= 0.995) return maxM;   // the far right IS All, exactly
  var m = Math.round(minM * Math.pow(maxM / minM, Math.max(0, Math.min(1, t))));
  return Math.max(minM, Math.min(maxM, m));
}
function mktWinLabel(def, b, months) {
  var maxM = mktSpanMonths(mktFullPts(def, b));
  if (!months || months >= maxM - 1) return 'All';
  if (months < 12) return months + 'M';
  if (months % 12 === 0) return (months / 12) + 'Y';
  return (Math.round(months / 12 * 10) / 10) + 'Y';
}
function mktRank(pts, v) {
  var above = 0, peak = null;
  (pts || []).forEach(function (p) {
    if (p[1] > v) above++;
    if (!peak || p[1] > peak[1]) peak = p;
  });
  return { above: above, n: (pts || []).length, peak: peak };
}
/* The rank reads are computed against the VISIBLE window, not the
 * full history (Justin's call, 2026-11-15): switch the timeline
 * and "higher than X%" answers for the years on screen. `win` is
 * the range key ('All', '25Y', '10Y', ...). */
function mktWinPhrase(pts, months) {
  /* Callers pass months = 0 for a window that cuts nothing (All),
   * so the phrase can use the view's own first year then. */
  if (!months || !pts || !pts.length) return 'since ' + String((pts && pts[0] ? pts[0][0] : '')).slice(0, 4);
  if (months < 18) return months === 1 ? 'in the last month' : 'in the last ' + months + ' months';
  var yrs = Math.round(months / 12);
  return yrs === 1 ? 'in the last year' : 'in the last ' + yrs + ' years';
}
/* The win value handed to the read lines: 0 when the window
 * covers the whole series, so ranks phrase against full history. */
function mktReadWin(def, b, months) {
  if (!months) return 0;
  return months < mktSpanMonths(mktFullPts(def, b)) ? months : 0;
}
function mktRankText(pts, v, noun, win) {
  var r = mktRank(pts, v);
  if (!r.n || !r.peak) return '';
  var since = mktWinPhrase(pts, win);
  var span = win ? 'in the window' : 'in the data';
  if (r.above === 0) return 'The highest reading ' + since + ' — above every single ' + noun + ' ' + span + '.';
  if (r.above <= 3) return 'Only ' + r.above + (r.above === 1 ? ' ' + noun : ' ' + noun + 's') + ' ' + since + ' ranked higher — the highest was ' + mktMonLabel(r.peak[0]) + ' at ' + mktFmt2(r.peak[1]) + '.';
  var pct = Math.round(100 * (r.n - r.above) / r.n);
  return 'Higher than ' + pct + '% of ' + noun + 's ' + since + '.';
}
function mktLowText(pts, v, noun, win) {
  var below = 0, low = null;
  (pts || []).forEach(function (p) {
    if (p[1] < v) below++;
    if (!low || p[1] < low[1]) low = p;
  });
  if (!pts.length || !low) return '';
  var since = mktWinPhrase(pts, win);
  if (below === 0) return 'The lowest reading ' + since + '.';
  if (below <= 3) return 'Only ' + below + (below === 1 ? ' ' + noun : ' ' + noun + 's') + ' ' + since + ' ranked lower — the lowest was ' + mktMonLabel(low[0]) + ' at ' + mktFmt1(low[1]) + '.';
  var pct = Math.round(100 * (pts.length - below) / pts.length);
  return 'Lower than ' + pct + '% of ' + noun + 's ' + since + '.';
}
function mktYearAgo(pts) {
  if (!pts || pts.length < 2) return null;
  var target = mktAddMonths(pts[pts.length - 1][0], -12);
  var best = null;
  pts.forEach(function (p) { if (p[0] <= target) best = p; });
  return best ? best[1] : null;
}

/* Line chart: one or two series over a shared date axis. No
 * per-point labels (the Charts overlap lesson) — just min/max
 * axis labels and a few year ticks. When opts.id is given, the
 * chart's geometry + data are registered in mktCharts so the
 * scrubber (drag across the chart — no zoom, per Justin) can map
 * a finger position back to a date and value. */
var mktCharts = {};
var MKT_SCRUB_HTML = '<span class="mkt-scrub-line" hidden></span><span class="mkt-scrub-dot" hidden></span><span class="mkt-scrub-dot d2" hidden></span>';
function mktChartInner(def, b, months) {
  var s = mktDefData(def, b);
  if (def.kind === 'dual') {
    var al = mktAlignDual(b, months);
    return mktLineSVG([{ pts: al.ey, color: '#E7AC18', label: 'Earnings yield' }, { pts: al.tn, color: '#4C8DFF', label: '10-year' }], { id: 'mktc-eyx', scrubFmt: function (v) { return mktFmt2(v) + '%'; }, fmtY: function (v) { return mktFmt1(v) + '%'; } });
  }
  var view = mktSlice(s.points, months);
  if (def.kind === 'curve') return mktLineSVG([{ pts: view, color: '#E7AC18' }], { id: 'mktc-curve', scrubFmt: def.fmtVal, zero: true, fmtY: function (v) { return mktFmt1(v) + '%'; } });
  return mktLineSVG([{ pts: view, color: '#E7AC18' }], { id: 'mktc-' + def.id, scrubFmt: def.fmtVal || null, fmtY: def.pct ? function (v) { return mktFmt1(v) + '%'; } : null });
}
function mktRangeBar(def, b, months) {
  if (!def.ranges) return '';
  var uid = def.kind === 'dual' ? 'mktc-eyx' : def.kind === 'curve' ? 'mktc-curve' : 'mktc-' + def.id;
  var t = mktWinT(def, b, months);
  return '<div class="mkt-rangebar" data-mktrangebar="' + uid + '" data-mktdef="' + def.id + '"><div class="mkt-range-trackwrap"><div class="mkt-scrub-track"></div><div class="mkt-range-thumb" style="left:' + (t * 100).toFixed(1) + '%"></div></div><span class="mkt-range-lab">' + esc(mktWinLabel(def, b, months)) + '</span></div>';
}
/* Slider moves update the panel IN PLACE (chart, read line, thumb,
 * label) -- a full panel re-render would drop the pointer capture
 * mid-drag. */
function mktSetWindow(defId, months) {
  var def = null;
  MKT_DEFS.forEach(function (d) { if (d.id === defId) def = d; });
  if (!def || !mktBundle) return;
  mktWin[defId] = months;
  var panel = mktScrubPanel(defId);
  if (!panel) return;
  mktScrubClear(panel);
  var wrap = panel.querySelector('[data-mktchart]');
  if (wrap) wrap.innerHTML = mktChartInner(def, mktBundle, months) + MKT_SCRUB_HTML;
  var s = mktDefData(def, mktBundle);
  if (s && def.read) {
    var read = def.read(s, mktBundle, mktSlice(s.points, months), mktReadWin(def, mktBundle, months));
    var readEl = panel.querySelector('.mkt-read');
    if (readEl) readEl.textContent = read || '';
    else if (read) {
      var nd = document.createElement('div');
      nd.className = 'mkt-read';
      nd.textContent = read;
      var big = panel.querySelector('.mkt-big');
      if (big && big.nextSibling) panel.insertBefore(nd, big.nextSibling); else panel.appendChild(nd);
    }
  }
  var bar = panel.querySelector('[data-mktrangebar]');
  if (bar) {
    var thumb = bar.querySelector('.mkt-range-thumb');
    if (thumb) thumb.style.left = (mktWinT(def, mktBundle, months) * 100) + '%';
    var lab = bar.querySelector('.mkt-range-lab');
    if (lab) lab.textContent = mktWinLabel(def, mktBundle, months);
  }
}
function mktLineSVG(series, opts) {
  opts = opts || {};
  var W = 640, H = 200, padT = 16, padB = 22, padX = 4;
  var all = [];
  series.forEach(function (s) { s.pts.forEach(function (p) { all.push(p[1]); }); });
  if (opts.zero) all.push(0);
  if (!all.length) return '';
  var mn = Math.min.apply(null, all), mx = Math.max.apply(null, all);
  if (mx - mn < 1e-9) { mx += 1; mn -= 1; }
  var pad = (mx - mn) * 0.08; mx += pad; mn -= pad;
  var t0 = null, t1 = null;
  series.forEach(function (s) {
    if (!s.pts.length) return;
    var a = s.pts[0][0], b = s.pts[s.pts.length - 1][0];
    if (t0 === null || a < t0) t0 = a;
    if (t1 === null || b > t1) t1 = b;
  });
  var d0 = new Date(t0 + 'T00:00:00Z').getTime(), d1 = new Date(t1 + 'T00:00:00Z').getTime();
  if (d1 - d0 < 86400000) d1 = d0 + 86400000;
  function X(iso) { return padX + (new Date(iso + 'T00:00:00Z').getTime() - d0) / (d1 - d0) * (W - padX * 2); }
  function Y(v) { return padT + (mx - v) / (mx - mn) * (H - padT - padB); }
  var out = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img">'];
  if (opts.zero && mn < 0 && mx > 0) out.push('<line x1="' + padX + '" y1="' + Y(0).toFixed(1) + '" x2="' + (W - padX) + '" y2="' + Y(0).toFixed(1) + '" stroke="var(--muted)" stroke-width="1" stroke-dasharray="4 4" opacity="0.6"/>');
  series.forEach(function (s, si) {
    var pts = s.pts;
    var step = Math.max(1, Math.floor(pts.length / 420));
    var line = [];
    for (var i = 0; i < pts.length; i += step) line.push(X(pts[i][0]).toFixed(1) + ',' + Y(pts[i][1]).toFixed(1));
    if ((pts.length - 1) % step !== 0) line.push(X(pts[pts.length - 1][0]).toFixed(1) + ',' + Y(pts[pts.length - 1][1]).toFixed(1));
    if (si === 0 && series.length === 1) {
      out.push('<polygon points="' + padX + ',' + (H - padB) + ' ' + line.join(' ') + ' ' + (W - padX) + ',' + (H - padB) + '" fill="' + s.color + '" opacity="0.13"/>');
    }
    out.push('<polyline points="' + line.join(' ') + '" fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');
  });
  var fmtY = opts.fmtY || function (v) { return mktFmt1(v); };
  out.push('<text class="mkt-ax" x="' + padX + '" y="11">' + esc(fmtY(mx - pad)) + '</text>');
  out.push('<text class="mkt-ax" x="' + padX + '" y="' + (H - 8) + '">' + esc(fmtY(mn + pad)) + '</text>');
  var spanYrs = (d1 - d0) / (365.25 * 86400000);
  for (var k = 1; k <= 3; k++) {
    var tt = new Date(d0 + (d1 - d0) * k / 4);
    var lab = spanYrs > 6 ? String(tt.getUTCFullYear()) : MKT_MON[tt.getUTCMonth()] + " '" + String(tt.getUTCFullYear()).slice(2);
    out.push('<text class="mkt-ax" x="' + (padX + (W - padX * 2) * k / 4).toFixed(0) + '" y="' + (H - 8) + '" text-anchor="middle">' + lab + '</text>');
  }
  var lastLab = spanYrs > 6 ? String(new Date(d1).getUTCFullYear()) : MKT_MON[new Date(d1).getUTCMonth()] + " '" + String(new Date(d1).getUTCFullYear()).slice(2);
  out.push('<text class="mkt-ax" x="' + (W - padX) + '" y="' + (H - 8) + '" text-anchor="end">' + lastLab + '</text>');
  out.push('</svg>');
  if (opts.id) {
    var daily = false;
    if (series[0] && series[0].pts.length > 1) {
      daily = (Date.parse(series[0].pts[1][0]) - Date.parse(series[0].pts[0][0])) < 20 * 86400000;
    }
    mktCharts[opts.id] = {
      series: series.map(function (s) { return { pts: s.pts, color: s.color, label: s.label || '', ts: s.pts.map(function (p) { return Date.parse(p[0]); }) }; }),
      d0: d0, d1: d1, mn: mn, mx: mx, W: W, H: H, padT: padT, padB: padB, padX: padX,
      fmt: opts.scrubFmt || null, daily: daily
    };
  }
  return out.join('');
}

var MKT_DEFS = [
  { id: 'cape', name: 'Shiller PE', ranges: [['10Y', 120], ['25Y', 300], ['All', 0]], def: 'All',
    big: function (s) { return mktFmt2(mktLast(s.points)); },
    fmtVal: function (v) { return mktFmt2(v); },
    read: function (s, b, view, win) { return mktRankText(view, mktLast(s.points), 'month', win); },
    note: 'Prices the S&P 500 against ten years of real, inflation-adjusted profits.' },
  { id: 'pe', name: 'S&P 500 P/E', ranges: [['10Y', 120], ['25Y', 300], ['All', 0]], def: '10Y',
    big: function (s) { return mktFmt2(mktLast(s.points)); },
    fmtVal: function (v) { return mktFmt2(v); },
    read: function (s, b, view, win) { return mktRankText(view, mktLast(s.points), 'month', win); },
    note: 'What investors pay for one dollar of the S&P 500’s yearly profit.' },
  { id: 'fg', name: 'Fear & Greed Index', kind: 'fg', ranges: [['3M', 3], ['6M', 6], ['1Y', 12]], def: '1Y',
    big: function (s) { return mktFmt1(s.extra.score); },
    fmtVal: function (v) { return mktFmt1(v); },
    bigSub: function (s) { return s.extra.rating ? s.extra.rating.charAt(0).toUpperCase() + s.extra.rating.slice(1) : ''; },
    read: function (s) {
      var e = s.extra, bits = [];
      if (isNum(e.prevWeek)) bits.push((e.score >= e.prevWeek ? 'up' : 'down') + ' from ' + mktFmt1(e.prevWeek) + ' a week ago');
      if (isNum(e.prevMonth)) bits.push((e.score >= e.prevMonth ? 'up' : 'down') + ' from ' + mktFmt1(e.prevMonth) + ' a month ago');
      return bits.length ? 'Running ' + bits.join(', ') + '.' : '';
    },
    note: 'CNN’s 0-to-100 gauge of investor mood — low is fear, high is greed.' },
  { id: 'vix', name: 'VIX', ranges: [['1Y', 12], ['5Y', 60], ['10Y', 120]], def: '5Y',
    big: function (s) { return mktFmt1(mktLast(s.points)); },
    fmtVal: function (v) { return mktFmt1(v); },
    read: function (s, b, view, win) {
      var v = mktLast(s.points);
      var word = v < 15 ? 'Calm — traders see little risk ahead.' : v < 20 ? 'Normal — a typical level of caution.' : v < 30 ? 'Nervous — traders are paying up for protection.' : 'Fear — the kind of spike that usually comes with a hard sell-off.';
      return word + ' ' + mktRankText(view, v, 'month', win);
    },
    note: 'The options market’s fear gauge — under 15 is calm, over 30 is panic.' },
  { id: 'aaii', name: 'AAII Investor Sentiment', kind: 'aaii',
    big: function (s) { return (s.extra.bull - s.extra.bear > 0 ? '+' : '') + mktFmt1(s.extra.bull - s.extra.bear); },
    bigSub: function () { return 'bulls minus bears'; },
    read: function (s) {
      var e = s.extra, spread = e.bull - e.bear, typ = (isNum(e.bullAvg) && isNum(e.bearAvg)) ? e.bullAvg - e.bearAvg : null;
      var t = spread < 0 ? 'Bears lead bulls by ' + Math.abs(Math.round(spread)) + ' points.' : 'Bulls lead bears by ' + Math.round(spread) + ' points.';
      if (isNum(typ)) t += ' In a typical week ' + (typ >= 0 ? 'bulls lead by ' + Math.round(typ) : 'bears lead by ' + Math.abs(Math.round(typ))) + '.';
      return t;
    },
    note: 'A weekly survey of individual investors: bullish, bearish, or neutral on the next six months.' },
  { id: 'mich', name: 'Consumer Sentiment', ranges: [['10Y', 120], ['25Y', 300], ['All', 0]], def: '25Y',
    big: function (s) { return mktFmt1(mktLast(s.points)); },
    fmtVal: function (v) { return mktFmt1(v); },
    read: function (s, b, view, win) { return mktLowText(view, mktLast(s.points), 'month', win); },
    note: 'The University of Michigan’s monthly survey of how consumers feel about their finances and the economy.' },
  { id: 'eyx', name: 'Earnings Yield vs 10-Year', kind: 'dual', ranges: [['2Y', 24], ['5Y', 60], ['10Y', 120]], def: '10Y',
    big: function (s, b) {
      var g = mktDualGap(b);
      return (g > 0 ? '+' : '') + mktFmt2(g) + '%';
    },
    bigSub: function () { return 'stocks minus bonds'; },
    read: function (s, b) {
      var ey = mktLast(b.series.ey.points), tn = mktLast(b.series.tnx.points), g = ey - tn;
      return 'Stocks yield ' + mktFmt2(ey) + '% in earnings; the 10-year Treasury pays ' + mktFmt2(tn) + '%. ' + (g >= 0 ? 'Stocks pay ' + mktFmt2(g) + ' points more — the extra you earn for taking stock-market risk.' : 'Bonds pay ' + mktFmt2(-g) + ' points more, with no stock-market risk — a tough offer for stocks to compete with.');
    },
    note: 'What stocks pay you in earnings versus what a safe 10-year Treasury pays you.' },
  { id: 'tnx', name: '10-Year Treasury', ranges: [['1Y', 12], ['5Y', 60], ['10Y', 120]], def: '10Y', pct: true,
    big: function (s) { return mktFmt2(mktLast(s.points)) + '%'; },
    fmtVal: function (v) { return mktFmt2(v) + '%'; },
    read: function (s) {
      var v = mktLast(s.points), ya = mktYearAgo(s.points);
      if (!isNum(ya)) return '';
      return 'That\u2019s ' + (v >= ya ? 'up' : 'down') + ' from ' + mktFmt2(ya) + '% a year ago.';
    },
    note: 'The benchmark rate that mortgages, car loans, and company borrowing all price off.' },
  { id: 'curve', name: 'Yield Curve (10Y \u2212 3M)', kind: 'curve', ranges: [['1Y', 12], ['5Y', 60], ['10Y', 120]], def: '5Y', zero: true,
    big: function (s, b) { var c = mktCurvePts(b); var v = mktLast(c); return (v > 0 ? '+' : '') + mktFmt2(v) + '%'; },
    fmtVal: function (v) { return (v > 0 ? '+' : '') + mktFmt2(v) + '%'; },
    read: function (s, b) {
      var v = mktLast(mktCurvePts(b));
      return v < 0 ? 'Inverted — short-term rates sit above long-term rates. Every inversion since 1970 came before a recession.' : 'A normal upward slope — long-term rates sit above short-term rates, the healthy shape.';
    },
    note: 'The gap between the 10-year and 3-month rates — negative (inverted) has preceded every recession since 1970.' },
  { id: 'cpi', name: 'Inflation (CPI)', ranges: [['5Y', 60], ['10Y', 120], ['25Y', 300]], def: '10Y', pct: true,
    big: function (s) { return mktFmt1(mktLast(s.points)) + '%'; },
    fmtVal: function (v) { return mktFmt1(v) + '%'; },
    read: function (s) {
      var pts = s.points, v = mktLast(pts);
      if (pts.length < 4) return '';
      var ago = pts[pts.length - 4][1];
      return 'Prices rose ' + mktFmt1(v) + '% over the past year — ' + (v >= ago ? 'up' : 'down') + ' from ' + mktFmt1(ago) + '% three months ago. The Fed\u2019s target is 2%.';
    },
    note: 'How much consumer prices rose over the past year — the Fed targets 2%.' },
  { id: 'hflev', name: 'Hedge Fund Leverage', ranges: [['2Y', 24], ['All', 0]], def: 'All', pct: true,
    big: function (s) { return mktFmt1(mktLast(s.points)) + '%'; },
    fmtVal: function (v) { return mktFmt1(v) + '%'; },
    read: function () { return 'Hedge funds are running their lightest net bets since 2022. The last two readings this low — late 2022 and April 2025 — both came near market bottoms.'; },
    note: 'How much hedge funds are net betting on stocks rising, from Goldman Sachs prime brokerage data. Unlike the other gauges here, this one is a snapshot updated by hand — there is no live feed for it.' }
];

function mktCurvePts(b) {
  var tn = b.series.tnx, ir = b.series.irx;
  if (!tn || !ir) return [];
  var m = {};
  ir.points.forEach(function (p) { m[p[0]] = p[1]; });
  var out = [];
  tn.points.forEach(function (p) { if (isNum(m[p[0]])) out.push([p[0], Math.round((p[1] - m[p[0]]) * 100) / 100]); });
  return out;
}
function mktDualGap(b) {
  var ey = b.series.ey, tn = b.series.tnx;
  if (!ey || !tn) return null;
  var m = {};
  tn.points.forEach(function (p) { m[p[0].slice(0, 7)] = p[1]; });
  for (var i = ey.points.length - 1; i >= 0; i--) {
    var k = ey.points[i][0].slice(0, 7);
    if (isNum(m[k])) return Math.round((ey.points[i][1] - m[k]) * 100) / 100;
  }
  return null;
}
function mktAlignDual(b, months) {
  var ey = b.series.ey, tn = b.series.tnx;
  var tm = {};
  tn.points.forEach(function (p) { tm[p[0].slice(0, 7)] = p; });
  var a = [], c = [];
  ey.points.forEach(function (p) {
    var t = tm[p[0].slice(0, 7)];
    if (t) { a.push(p); c.push(t); }
  });
  return { ey: mktSlice(a, months), tn: mktSlice(c, months) };
}
function mktDefData(def, b) {
  if (def.kind === 'curve') return { points: mktCurvePts(b), asOf: '' };
  if (def.kind === 'dual') return (b.series.ey && b.series.tnx) ? { points: b.series.ey.points, asOf: b.series.ey.asOf } : null;
  return b.series[def.id] || null;
}

function mktPanelHTML(def, b) {
  var s = mktDefData(def, b);
  if (!s || (!s.points || !s.points.length) && def.kind !== 'aaii') return '';
  if (def.kind === 'aaii' && !(s.extra && isNum(s.extra.bull))) return '';
  var months = mktWinMonths(def, b);
  var view = mktSlice(s.points, months);
  var h = ['<div class="mkt-panel" data-mkt-panel="' + def.id + '">'];
  h.push('<div class="mkt-head"><span class="mkt-name">' + esc(def.name) + infoDot('mkt' + def.id) + '</span><span class="mkt-asof">' + esc(mktAsOfLabel(s)) + '</span></div>');
  h.push(infoText('mkt' + def.id));
  var big = def.big(s, b);
  h.push('<div class="mkt-big">' + esc(big) + (def.bigSub ? '<span class="mkt-big-sub">' + esc(def.bigSub(s, b)) + '</span>' : '') + '</div>');
  var read = def.read ? def.read(s, b, view, mktReadWin(def, b, months)) : '';
  if (read) h.push('<div class="mkt-read">' + esc(read) + '</div>');
  if (def.kind === 'fg') {
    var sc = Math.max(0, Math.min(100, s.extra.score));
    h.push('<div class="mkt-gauge"><span class="mkt-pin" style="left:' + sc + '%"></span></div>');
    h.push('<div class="mkt-gauge-labs"><span>Extreme fear</span><span>Neutral</span><span>Extreme greed</span></div>');
  }
  if (def.kind === 'aaii') {
    var e = s.extra;
    [['Bullish', e.bull, e.bullAvg, '#2e9e5b'], ['Neutral', e.neut, e.neutAvg, '#a89f8d'], ['Bearish', e.bear, e.bearAvg, '#d33f2e']].forEach(function (r) {
      h.push('<div class="mkt-aaii-row"><span class="mkt-aaii-lab">' + r[0] + '</span><span class="mkt-aaii-track"><span class="mkt-aaii-fill" style="width:' + r[1] + '%;background:' + r[3] + '"></span>' + (isNum(r[2]) ? '<span class="mkt-aaii-avg" style="left:' + r[2] + '%"></span>' : '') + '</span><span class="mkt-aaii-val">' + mktFmt1(r[1]) + '%' + (isNum(r[2]) ? ' · avg ' + mktFmt1(r[2]) + '%' : '') + '</span></div>');
    });
  } else if (def.kind === 'dual') {
    h.push('<div class="mkt-chart" data-mktchart="mktc-eyx">' + mktChartInner(def, b, months) + MKT_SCRUB_HTML + '</div>' + mktRangeBar(def, b, months));
    h.push('<div class="mkt-legend"><span><span class="sw" style="background:#E7AC18"></span>Earnings yield</span><span><span class="sw" style="background:#4C8DFF"></span>10-year Treasury</span></div>');
  } else if (def.kind === 'curve') {
    h.push('<div class="mkt-chart" data-mktchart="mktc-curve">' + mktChartInner(def, b, months) + MKT_SCRUB_HTML + '</div>' + mktRangeBar(def, b, months));
  } else {
    h.push('<div class="mkt-chart" data-mktchart="mktc-' + def.id + '">' + mktChartInner(def, b, months) + MKT_SCRUB_HTML + '</div>' + mktRangeBar(def, b, months));
  }
  h.push('<p class="mkt-note">' + esc(def.note) + '</p>');
  h.push('</div>');
  return h.join('');
}

function renderMarket() {
  var el = $('mkt-list');
  if (!el || !mktBundle || !mktBundle.series) return;
  var html = MKT_DEFS.map(function (def) { return mktPanelHTML(def, mktBundle); }).join('');
  el.innerHTML = html || '<p class="status">The gauges didn\u2019t come back this time. Pull the tab again in a moment.</p>';
}

async function loadMarket(force) {
  var el = $('mkt-list');
  if (!el || mktLoading) return;
  var cached = null;
  try { cached = JSON.parse(localStorage.getItem(MKT_KEY) || 'null'); } catch (e) {}
  if (cached && cached.bundle) { mktBundle = cached.bundle; renderMarket(); }
  if (cached && !force && Date.now() - cached.ts < 3 * 3600 * 1000) return;
  /* First-ever open (nothing cached to paint): skeleton panels while
   * the bundle loads, instead of a blank tab. The success and error
   * paths below both overwrite this. */
  if (!cached) { try { el.innerHTML = mktSkeletonHtml(); } catch (e) {} }
  mktLoading = true;
  try {
    var ctl = new AbortController();
    var to = setTimeout(function () { ctl.abort(); }, 30000);
    var r = await fetch(MKT_URL, { signal: ctl.signal });
    clearTimeout(to);
    if (!r.ok) throw new Error('market http ' + r.status);
    var j = await r.json();
    if (j && j.series && Object.keys(j.series).length) {
      mktBundle = j;
      try { localStorage.setItem(MKT_KEY, JSON.stringify({ ts: Date.now(), bundle: j })); } catch (e) {}
      renderMarket();
    } else if (!cached) {
      el.innerHTML = '<p class="status">The gauges didn\u2019t come back this time. Try again in a moment.</p>';
    }
  } catch (e) {
    if (!cached && el) el.innerHTML = '<p class="status">' + esc(friendlyErr(e, 'Couldn\u2019t load the market gauges. Check your connection and reopen this tab.')) + '</p>';
  } finally { mktLoading = false; }
}

/* Range slider + chart scrubber (Justin's asks, 2026-11-26).
 * The slider under each chart sets the time window (log scale,
 * above); scrubbing moved ONTO the chart and works like the
 * Research price chart: hold ~250ms and scrubbing engages (line
 * + dot, the panel's big number swaps to the value + date),
 * drag to move along the line, release reverts to the latest
 * reading. A quick touch just scrolls (pan-y) or does nothing --
 * the old strip drag and tap-to-pin are gone. NO pinch zoom. */
var mktRangeDrag = null;  // active slider drag {defId, bar}
var mktHold = null;       // chart touch inside the hold window {panel, reg, wrap, x, pointerId, timer}
var mktChartDrag = null;  // engaged chart scrub {panel, reg, wrap, pointerId}
var mktScrubLastDate = null, mktScrubLastTick = 0;  // haptic ratchet
function mktScrubDateLabel(iso, daily) {
  var p = String(iso || '').split('-');
  if (p.length !== 3) return String(iso || '');
  if (daily) return MKT_MON[parseInt(p[1], 10) - 1] + ' ' + parseInt(p[2], 10) + ', ' + p[0];
  return mktMonLabel(iso);
}
function mktScrubPanel(defId) { return document.querySelector('[data-mkt-panel="' + defId + '"]'); }
function mktScrubShow(panel, reg, clientX, srcEl) {
  var rect = srcEl.getBoundingClientRect();
  if (!rect.width) return;
  var fx = (clientX - rect.left) / rect.width;
  fx = Math.max(0, Math.min(1, fx));
  var x = fx * reg.W;
  var ms = reg.d0 + (x - reg.padX) / (reg.W - reg.padX * 2) * (reg.d1 - reg.d0);
  function nearest(s) {
    var ts = s.ts, lo = 0, hi = ts.length - 1;
    if (ms <= ts[0]) return s.pts[0];
    if (ms >= ts[hi]) return s.pts[hi];
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (ts[mid] <= ms) lo = mid; else hi = mid; }
    return (ms - ts[lo] <= ts[hi] - ms) ? s.pts[lo] : s.pts[hi];
  }
  function X(iso) { return reg.padX + (Date.parse(iso) - reg.d0) / (reg.d1 - reg.d0) * (reg.W - reg.padX * 2); }
  function Y(v) { return reg.padT + (reg.mx - v) / (reg.mx - reg.mn) * (reg.H - reg.padT - reg.padB); }
  var p0 = nearest(reg.series[0]);
  if (!p0) return;
  var wrap = panel.querySelector('[data-mktchart]');
  var line = wrap.querySelector('.mkt-scrub-line');
  var dot = wrap.querySelector('.mkt-scrub-dot:not(.d2)');
  var dot2 = wrap.querySelector('.mkt-scrub-dot.d2');
  var xPct = X(p0[0]) / reg.W * 100;
  if (line) { line.hidden = false; line.style.left = xPct + '%'; }
  if (dot) { dot.hidden = false; dot.style.left = xPct + '%'; dot.style.top = (Y(p0[1]) / reg.H * 100) + '%'; dot.style.background = reg.series[0].color; }
  if (p0[0] !== mktScrubLastDate) {
    mktScrubLastDate = p0[0];
    var tickNow = Date.now();
    if (tickNow - mktScrubLastTick >= 45) { mktScrubLastTick = tickNow; hapticTick(); }
  }
  var fmt = reg.fmt || function (v) { return mktFmt2(v); };
  var big = panel.querySelector('.mkt-big');
  if (big) {
    if (big.getAttribute('data-mkt-orig') === null) big.setAttribute('data-mkt-orig', big.innerHTML);
    var sub = mktScrubDateLabel(p0[0], reg.daily);
    if (reg.series.length > 1) {
      var p1 = nearest(reg.series[1]);
      if (dot2 && p1) { dot2.hidden = false; dot2.style.left = (X(p1[0]) / reg.W * 100) + '%'; dot2.style.top = (Y(p1[1]) / reg.H * 100) + '%'; dot2.style.background = reg.series[1].color; }
      sub = (reg.series[0].label || '') + ' ' + fmt(p0[1]) + ' · ' + (reg.series[1].label || '') + ' ' + (p1 ? fmt(p1[1]) : '—') + ' · ' + sub;
    }
    big.innerHTML = esc(fmt(p0[1])) + '<span class="mkt-big-sub">' + esc(sub) + '</span>';
  }
}
function mktScrubClear(panel) {
  if (!panel) return;
  var big = panel.querySelector('.mkt-big');
  if (big && big.getAttribute('data-mkt-orig') !== null) { big.innerHTML = big.getAttribute('data-mkt-orig'); big.removeAttribute('data-mkt-orig'); }
  panel.querySelectorAll('.mkt-scrub-line, .mkt-scrub-dot').forEach(function (el) { el.hidden = true; });
  mktScrubLastDate = null;
}
function mktRangeApply(ev) {
  if (!mktRangeDrag || !mktBundle) return;
  var tw = mktRangeDrag.bar.querySelector('.mkt-range-trackwrap') || mktRangeDrag.bar;
  var rect = tw.getBoundingClientRect();
  if (!rect.width) return;
  var t = (ev.clientX - rect.left) / rect.width;
  t = Math.max(0, Math.min(1, t));
  var def = null;
  MKT_DEFS.forEach(function (d) { if (d.id === mktRangeDrag.defId) def = d; });
  if (def) mktSetWindow(mktRangeDrag.defId, mktMonthsFromT(def, mktBundle, t));
}
document.addEventListener('pointerdown', function (ev) {
  var bar = ev.target && ev.target.closest ? ev.target.closest('[data-mktrangebar]') : null;
  if (bar) {
    mktRangeDrag = { defId: bar.getAttribute('data-mktdef'), bar: bar };
    if (bar.setPointerCapture && ev.pointerId !== undefined) { try { bar.setPointerCapture(ev.pointerId); } catch (e) {} }
    mktRangeApply(ev);
    ev.preventDefault();
    return;
  }
  var wrap = ev.target && ev.target.closest ? ev.target.closest('[data-mktchart]') : null;
  if (wrap) {
    if (mktChartDrag || mktHold) return;  // a second finger cancels via pointercancel; never hijack
    var panelW = wrap.closest('[data-mkt-panel]');
    var regW = mktCharts[wrap.getAttribute('data-mktchart')];
    if (!panelW || !regW) return;
    var hold = { panel: panelW, reg: regW, wrap: wrap, x: ev.clientX, pointerId: ev.pointerId, timer: null };
    hold.timer = setTimeout(function () {
      if (mktHold !== hold) return;
      mktHold = null;
      mktChartDrag = { panel: hold.panel, reg: hold.reg, wrap: hold.wrap, pointerId: hold.pointerId };
      hapticTick();
      mktScrubShow(hold.panel, hold.reg, hold.x, hold.wrap);
    }, 250);
    mktHold = hold;
    if (wrap.setPointerCapture && ev.pointerId !== undefined) { try { wrap.setPointerCapture(ev.pointerId); } catch (e) {} }
    ev.preventDefault();
  }
});
document.addEventListener('pointermove', function (ev) {
  if (mktRangeDrag) { mktRangeApply(ev); return; }
  if (mktHold && ev.pointerId === mktHold.pointerId) mktHold.x = ev.clientX;
  if (mktChartDrag && ev.pointerId === mktChartDrag.pointerId) mktScrubShow(mktChartDrag.panel, mktChartDrag.reg, ev.clientX, mktChartDrag.wrap);
});
function mktPointerEnd() {
  mktRangeDrag = null;
  if (mktHold) { clearTimeout(mktHold.timer); mktHold = null; }
  if (mktChartDrag) { var p = mktChartDrag.panel; mktChartDrag = null; mktScrubClear(p); }
}
document.addEventListener('pointerup', mktPointerEnd);
document.addEventListener('pointercancel', mktPointerEnd);

/* Cross-tab back button (Justin's ask, 2026-11-15): any in-context
 * jump to another tab (Project it, Charts, Research rows, Journal
 * this stock, the projection page's Research link...) pushes the
 * exact place it left -- tab, tool, scroll position, open overview
 * -- and the floating arrow (#nav-back) appears; tapping it returns
 * to that exact place. Jump handlers call navPush() first, which
 * arms their switchTab; any other switchTab (tab bar, menus, static
 * back buttons) clears the stack, so the arrow only ever points
 * back along a jump the user just made. Replaces the old
 * overview-only text chips. */
var navStack = [];
var navArmed = false;
var navInternal = false;
var navRestoreSeq = 0;
function navCapture() {
  var active = document.querySelector('.tabbar button.active');
  var mn = document.querySelector('main');
  /* sr_tool_v1 is a RAW string (setTool writes it unquoted), so it
   * must be read raw too -- lsGet would JSON.parse it, fail, and
   * hand back the 'pj' default every time. */
  var tool = 'pj';
  try { tool = localStorage.getItem(TOOL_KEY) || 'pj'; } catch (e) { }
  return {
    tab: active ? active.getAttribute('data-tab') : 'scorecard',
    tool: tool,
    scroll: mn ? mn.scrollTop : 0,
    ov: ovTicker || null
  };
}
function navPush() {
  navStack.push(navCapture());
  if (navStack.length > 12) navStack.shift();
  navArmed = true;
  syncNavBack();
}
function navClear() { navStack = []; syncNavBack(); }
function syncNavBack() {
  var b = $('nav-back');
  if (b) b.hidden = !navStack.length;
  document.body.classList.toggle('nav-back-on', !!navStack.length);
}
function navBack() {
  var st = navStack.pop();
  syncNavBack();
  if (!st) return;
  navInternal = true;
  if (st.tab === 'tools' && st.tool) setTool(st.tool);
  switchTab(st.tab);
  navInternal = false;
  if (st.ov) { openOverview(st.ov); return; }
  var mn = document.querySelector('main');
  if (mn && st.scroll) {
    /* Apply on a short ladder (next frame, 180ms, 420ms): the tab's
     * own layout settles asynchronously (collapsing intros, late
     * renders), and any of those can shift or clobber the scroll
     * under a single apply. Every apply is token-guarded -- a new
     * navigation or the user's own scroll gesture cancels the
     * ladder, so it never yanks them back after they've moved on. */
    var y = st.scroll;
    var seq = ++navRestoreSeq;
    var applyY = function () { if (seq === navRestoreSeq) mn.scrollTop = y; };
    requestAnimationFrame(applyY);
    setTimeout(applyY, 180);
    setTimeout(applyY, 420);
  }
}
/* Sliding selection pill: park the .tab-pill lens exactly over
 * the active tab button. Measured in px so it follows the bar
 * through the mini shrink and resizes. First placement snaps --
 * .pill-on (which carries the transition) lands a frame later. */
var tabPillPlaced = false;
function placeTabPill() {
  var nav = document.querySelector('.tabbar');
  var pill = document.getElementById('tab-pill');
  var btn = nav ? nav.querySelector('button.active') : null;
  if (!nav || !pill || !btn) return;
  /* X and width are measured; the vertical fit (top/height) is
   * CSS-owned via .tabbar.mini variants so it rides the bar's own
   * transitions exactly, with no mid-animation measurement. */
  pill.style.width = btn.offsetWidth + 'px';
  pill.style.transform = 'translateX(' + btn.offsetLeft + 'px)';
  if (!tabPillPlaced) {
    tabPillPlaced = true;
    requestAnimationFrame(function () { nav.classList.add('pill-on'); });
  }
}
/* Splash exit: a quick, gradual dissolve into the app once init
 * has landed (Justin's refinement, 2026-11-19 -- a .35s fade
 * read as sudden). The mark blooms a touch as it fades. Never
 * before ~0.45s on screen; performance.now() already counts the
 * load time the splash was covering, so a slow load hides it
 * immediately. The inline failsafe in index.html is the backstop. */
function hideSplash() {
  var s = document.getElementById('splash');
  if (!s) return;
  var wait = Math.max(0, 950 - performance.now());
  setTimeout(function () {
    s.classList.add('splash-done');
    setTimeout(function () { if (s.parentNode) s.parentNode.removeChild(s); }, 680);
  }, wait);
}
function switchTab(name) {
  if (!navInternal && !navArmed) navStack = [];
  navArmed = false;
  navRestoreSeq++;
  document.querySelectorAll('.tab').forEach(function (s) { s.classList.toggle('active', s.id === 'tab-' + name); });
  document.querySelectorAll('.tabbar button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === name); });
  document.querySelectorAll('.tabbar').forEach(function (n) { n.classList.remove('mini'); });
  placeTabPill();
  var mn = document.querySelector('main');
  if (mn) mn.scrollTop = 0;
  /* The chart popup lives inside the Tools tab: leaving the tab
   * hides it, so its scroll lock must release or every other tab
   * would stay frozen; coming back re-locks while it's still open. */
  setMainLock('qm', name === 'tools' && typeof qmMode !== 'undefined' && qmMode !== 'grid');
  /* The glossary renders at init while its tab is hidden (getBBox is 0
   * there), so re-run the label fit once the tab is actually visible. */
  if (name === 'glossary' && typeof fitGlossText === 'function') fitGlossText();
  if (name === 'settings' && typeof window.setOpenPanel === 'function') window.setOpenPanel(null);
  if (name === 'market') loadMarket();
  syncNavBack();
}
/* Tools tab sub-pages (Justin's ask, 2026-10-30): the three tools
 * live behind a sliding segmented bar, one tool per page. The last
 * tool used is remembered; jumps into the builder land on its page. */
var TOOL_KEY = 'sr_tool_v1';
function setTool(name) {
  var names = ['pj', 'charts', 'cmp', 'cc', 'scr'];
  if (names.indexOf(name) === -1) name = 'pj';
  try { localStorage.setItem(TOOL_KEY, name); } catch (e) {}
  document.querySelectorAll('.toolseg button').forEach(function (b, i) {
    var on = b.getAttribute('data-tool') === name;
    b.classList.toggle('active', on);
    if (on) { var pill = $('toolseg-pill'); if (pill) pill.style.transform = 'translateX(' + (i * 100) + '%)'; }
  });
  names.forEach(function (n) {
    var pg = $('tool-' + n);
    if (pg) pg.classList.toggle('active', n === name);
  });
  if (name === 'scr') scrActivate();
  var mn = document.querySelector('main');
  if (mn && document.querySelector('#tab-tools.active')) mn.scrollTop = 0;
}
/* iOS standalone quirk: 100dvh intermittently resolves SHORT at
 * launch/resume, leaving the tab bar floating above a dead black
 * strip (Justin, 2026-10-26). Pin the shell height to the measured
 * inner height and re-measure on every lifecycle event that can
 * change it. Keyboard-safe: innerHeight ignores the keyboard. */
function fitShell() {
  try {
    var h = window.innerHeight || 0;
    // iOS standalone reports a SHORT innerHeight after an in-app
    // reload (it never re-fires resize), so trust the physical
    // screen height when running from the home screen in portrait:
    // the shell is supposed to fill exactly that.
    var standalone = (window.navigator && window.navigator.standalone) ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (standalone && window.screen && window.screen.height && window.innerHeight >= window.innerWidth) {
      h = Math.max(h, window.screen.height);
    }
    if (h > 0) document.documentElement.style.setProperty('--app-h', h + 'px');
  } catch (e) {}
}
window.addEventListener('resize', fitShell);
window.addEventListener('orientationchange', fitShell);
window.addEventListener('pageshow', fitShell);
window.addEventListener('load', fitShell);
window.addEventListener('focus', fitShell);
document.addEventListener('visibilitychange', function () { if (!document.hidden) fitShell(); });
fitShell();
setTimeout(fitShell, 300);
setTimeout(fitShell, 1200);
setTimeout(fitShell, 2500);

function initApp() {
  /* Offline pill (2026-11-19): the app is local-first, so offline is
   * a workable state, not an error — say so while it lasts. The sync
   * module already reconciles on the 'online' event; this is only
   * the user-facing signal. */
  var syncOfflineBar = function () {
    var b = $('offline-bar');
    if (b) b.hidden = navigator.onLine !== false;
  };
  window.addEventListener('online', syncOfflineBar);
  window.addEventListener('offline', syncOfflineBar);
  syncOfflineBar();
  document.querySelectorAll('.tabbar button').forEach(function (b) {
    b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
  });
  $('nav-back').addEventListener('click', navBack);
  /* Sign-in popup (offered from the Pro sheet): backdrop or
   * "Not now" dismisses; "Sign in" lands on the Settings page,
   * where the sign-in form lives. */
  var signinSheet = $('signin-sheet');
  if (signinSheet) {
    signinSheet.addEventListener('click', function (e) { if (e.target === signinSheet) signinSheet.hidden = true; });
    $('signin-sheet-close').addEventListener('click', function () { signinSheet.hidden = true; });
    $('signin-sheet-go').addEventListener('click', function () {
      signinSheet.hidden = true;
      goToSignInForm();
    });
  }
  /* A scroll gesture of the user's own cancels any pending
   * back-restore ladder (see navBack). */
  var mnEl = document.querySelector('main');
  if (mnEl) ['pointerdown', 'wheel', 'touchstart'].forEach(function (ev) {
    mnEl.addEventListener(ev, function () { navRestoreSeq++; }, { passive: true });
  });
  $('jr-back').addEventListener('click', function () { if (navStack.length) navBack(); else switchTab(jrReturnTab); });
  $('gl-back').addEventListener('click', function () {
    if (glossStack.length) {
      var backTerm = glossStack.pop();
      var gs2 = $('gloss-search'); if (gs2) gs2.value = '';
      renderGlossary('');
      glossSyncBack();
      var it = document.querySelector('#gloss-list .g-item[data-term="' + backTerm + '"]');
      if (it) { it.scrollIntoView({ block: 'start' }); it.classList.add('flash'); }
      return;
    }
    var st = glossReturnState; glossReturnState = null;
    if (!st) { switchTab(glossReturn); return; }
    switchTab(st.tab);
    if (st.ov) { openOverview(st.ov); return; }
    var mn = document.querySelector('main');
    if (mn) { var y = st.scroll; requestAnimationFrame(function () { mn.scrollTop = y; }); }
  });
  $('privacy-back').addEventListener('click', function () { switchTab('settings'); });
  $('terms-back').addEventListener('click', function () { switchTab('settings'); });
  $('disclaimer-back').addEventListener('click', function () { switchTab('settings'); });
  $('search-form').addEventListener('submit', function (e) {
    e.preventDefault();
    navClear();
    runSearch($('search-input').value);
    $('search-input').blur();
  });
  attachAutocomplete($('search-input'), function (sym) { runSearch(sym); });
  attachAutocomplete($('pj-ticker'), function () { loadProjectionTicker(); });
  attachAutocomplete($('wl-ticker'), null);
  attachAutocomplete($('cmp-1'), null);
  attachAutocomplete($('cmp-2'), null);
  attachAutocomplete($('cmp-3'), null);
  attachAutocomplete($('j-ticker'), null);
  attachAutocomplete($('pf-ticker'), null);
  var pfAddBody = $('pf-add-body');
  function pfSetForm(open) {
    pfAddBody.hidden = !open;
    document.querySelector('.pf-add-card').classList.toggle('open', open);
    $('pf-add-toggle').setAttribute('aria-expanded', String(open));
  }
  $('pf-add-toggle').addEventListener('click', function () { pfSetForm(pfAddBody.hidden); });
  $('pf-view-overview').addEventListener('click', function () { pfSetView('overview'); });
  $('pf-view-news').addEventListener('click', function () { pfSetView('news'); });
  pfSetView(pfView());
  if (!getPortfolio().length) pfSetForm(true);
  $('pf-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var T = ($('pf-ticker').value || '').trim().toUpperCase();
    var shares = parseFloat($('pf-shares').value);
    var status = $('pf-status');
    if (!T) { status.className = 'status err'; status.textContent = 'Enter a ticker first.'; return; }
    if (!isNum(shares) || shares < 0) { status.className = 'status err'; status.textContent = 'Enter how many shares you own.'; return; }
    var pf = getPortfolio().filter(function (x) { return x.ticker !== T; });
    pf.push({ ticker: T, shares: shares, drip: $('pf-drip').value === 'yes', addedAt: Date.now() });
    setPortfolio(pf);
    $('pf-ticker').value = ''; $('pf-shares').value = '';
    status.className = 'status'; status.textContent = '';
    pfSetForm(false);
    renderPortfolio(true);
    pfScoreNewPosition(T);
  });
  var pfSortSel = $('pf-sort');
  if (pfSortSel) {
    pfSortSel.value = pfSortMode();
    pfSortSel.addEventListener('change', function () { lsSet(PF_SORT_KEY, pfSortSel.value); renderPortfolio(false); });
  }
  ptrInit();
  document.querySelectorAll('select').forEach(pkEnhanceSelect);
  var pfBtn = document.querySelector('.tabbar button[data-tab="portfolio"]');
  if (pfBtn) pfBtn.addEventListener('click', function () { renderPortfolio(!pfFetchedOnce); });
  renderPortfolio(false);
  $('compare-form').addEventListener('submit', function (e) { e.preventDefault(); runCompare(); });
  /* Zero-moment examples (2026-11-12): the static empty states offer
   * one-tap real lookups instead of dead ends. The scorecard chips run
   * the lookup; the compare example fills all three boxes and runs. */
  document.querySelectorAll('#score-empty [data-ex]').forEach(function (b) {
    b.addEventListener('click', function () {
      var T = b.getAttribute('data-ex');
      if (!T) return;
      $('search-input').value = T;
      runSearch(T);
    });
  });
  var cmpEx = document.querySelector('[data-cmp-ex]');
  if (cmpEx) cmpEx.addEventListener('click', function () {
    $('cmp-1').value = 'AAPL'; $('cmp-2').value = 'MSFT'; $('cmp-3').value = 'NVDA';
    runCompare();
  });
  document.querySelectorAll('.toolseg button').forEach(function (b) {
    b.addEventListener('click', function () { setTool(b.getAttribute('data-tool')); });
  });
  setTool(localStorage.getItem(TOOL_KEY) || 'pj');
  $('pj-run').addEventListener('click', runProjection);
  $('pj-research').addEventListener('click', function () {
    var typed = ($('pj-ticker').value || '').trim().toUpperCase();
    var T = /^[A-Z]{1,5}([\.\-][A-Z])?$/.test(typed) ? typed : (pjLoaded && pjLoaded.ticker) || '';
    if (!T) return;
    navPush();
    switchTab('scorecard');
    $('search-input').value = T;
    runSearch(T);
  });
  $('pj-path').addEventListener('change', onPjPathEdit);
  /* Years edits sync the year-by-year rows only (Justin's refined
   * ask, 2026-10-29): committing the Years box (the keyboard check)
   * grows or trims the path rows to match, extrapolating new rows
   * with the fade rule. The projection itself still runs only when
   * Build projection is clicked. */
  $('pj-years').addEventListener('change', function () {
    $('pj-years').value = pjYearsWanted();
    renderPjPath();
  });
  $('pj-growth').addEventListener('change', function () { if (!pjPathFromForecast) pjSynthPath(); renderPjPath(); });
  $('pj-eps').addEventListener('change', function () { if (!pjPathFromForecast) pjSynthPath(); renderPjPath(); });
  renderPjPath();
  $('pj-load-form').addEventListener('submit', function (e) {
    e.preventDefault();
    navClear();
    loadProjectionTicker();
    $('pj-ticker').blur();
  });
  $('cc-run').addEventListener('click', runCompound);
  runCompound();
  attachAutocomplete($('qm-ticker'), function (sym) { $('qm-ticker').value = sym; loadQm(); });
  $('qm-load-form').addEventListener('submit', function (e) { e.preventDefault(); loadQm(); $('qm-ticker').blur(); });
  $('qm-csv').addEventListener('click', qmExportCsv);
  document.querySelectorAll('[data-qm]').forEach(function (b) {
    b.addEventListener('click', function () {
      qmMetric = b.getAttribute('data-qm');
      var list = $('qm-metric-list'), btn = $('qm-metric-btn');
      if (list) ddAnimBody(list, false);
      if (btn) btn.setAttribute('aria-expanded', 'false');
      qmResetFilter();
      renderQm();
    });
  });
  var qmBtn = $('qm-metric-btn');
  if (qmBtn) qmBtn.addEventListener('click', function () {
    var list = $('qm-metric-list');
    if (!list) return;
    var open = list.hidden;
    ddAnimBody(list, open);
    qmBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) qmResetFilter();
  });
  /* Metric filter (dropdown rule: 10+ items get search -- this list
   * has 17): typing narrows the options and hides empty groups. */
  var qmFilterEl = $('qm-metric-filter');
  function qmResetFilter() {
    if (qmFilterEl) qmFilterEl.value = '';
    var list = $('qm-metric-list');
    if (!list) return;
    list.querySelectorAll('.qm-opt, .qm-group').forEach(function (el) { el.style.display = ''; });
  }
  if (qmFilterEl) qmFilterEl.addEventListener('input', function () {
    var list = $('qm-metric-list');
    if (!list) return;
    var q = (qmFilterEl.value || '').trim().toLowerCase();
    list.querySelectorAll('.qm-opt').forEach(function (b) {
      b.style.display = (!q || b.textContent.toLowerCase().indexOf(q) !== -1) ? '' : 'none';
    });
    list.querySelectorAll('.qm-group').forEach(function (g) {
      var n = g.nextElementSibling, any = false;
      while (n && !n.classList.contains('qm-group')) {
        if (n.classList.contains('qm-opt') && n.style.display !== 'none') any = true;
        n = n.nextElementSibling;
      }
      g.style.display = any ? '' : 'none';
    });
  });
  /* Picker keyboard: Escape closes and refocuses the trigger;
   * arrows walk the visible options. */
  var qmListEl = $('qm-metric-list');
  if (qmListEl) qmListEl.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      ddAnimBody(qmListEl, false);
      qmResetFilter();
      if (qmBtn) { qmBtn.setAttribute('aria-expanded', 'false'); qmBtn.focus(); }
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var opts = Array.prototype.filter.call(qmListEl.querySelectorAll('.qm-opt'), function (b) { return b.style.display !== 'none'; });
    if (!opts.length) return;
    e.preventDefault();
    var i = opts.indexOf(document.activeElement);
    var n = i === -1 ? (e.key === 'ArrowDown' ? 0 : opts.length - 1)
      : (e.key === 'ArrowDown' ? Math.min(opts.length - 1, i + 1) : Math.max(0, i - 1));
    opts[n].focus();
  });
  try { qmFreq = lsGet('sr_qmfreq', 'q') === 'y' ? 'y' : 'q'; } catch (e) {}
  try { var qw = parseInt(lsGet('sr_qmwin', 2), 10); if (QM_WIN_CHOICES.indexOf(qw) >= 0) qmWin = qw; } catch (e) {}
  try { qmGLine = lsGet('sr_qmgline', '') === '1'; } catch (e) {}
  try { qmPair = lsGet('sr_qmpair', '') !== '0'; qmMLine = lsGet('sr_qmmargin', '') !== '0'; } catch (e) {}
  document.querySelectorAll('[data-qmwin]').forEach(function (b) {
    b.addEventListener('click', function () {
      var v = parseInt(b.getAttribute('data-qmwin'), 10);
      if (QM_WIN_CHOICES.indexOf(v) < 0) return;
      qmWin = v;
      lsSet('sr_qmwin', v);
      renderQm();
    });
  });
  document.querySelectorAll('[data-qmfreq]').forEach(function (b) {
    b.addEventListener('click', function () {
      qmFreq = b.getAttribute('data-qmfreq');
      lsSet('sr_qmfreq', qmFreq);
      if (qmStore.ticker) loadQm();
    });
  });
  ensureQmWiring();
  $('wl-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var t = $('wl-ticker').value, target = parseFloat($('wl-target').value);
    if (!t.trim()) return;
    t = await resolveTickerInput(t);
    if (!t) return;
    addToWatchlist(t, isNum(target) ? target : null);
    $('wl-ticker').value = ''; $('wl-target').value = '';
  });
  try { setTimeout(function () { try { maybeStartScan(); } catch (e) {} }, 4000); } catch (e) {}
  try { maybeStartScan(); } catch (e) { try { scanDiag('maybeStartScan threw: ' + (e && e.message)); } catch (e2) {} }
  /* Henry: pre-render the Market tab in the background (its own
   * cache-first paint makes the first real open instant), and arm
   * swipe-to-dismiss on every bottom sheet. */
  try { bindSheetSwipe(); } catch (e) {}
  try { mpWire(); } catch (e) {}
  try { bindTopbarTap(); } catch (e) {}
  try { bindOverlaySwipeBack(); } catch (e) {}
  try { loadMarket(); } catch (e) {}
  var wlSortSel = $('wl-sort');
  if (wlSortSel) {
    wlSortSel.value = getWlSort();
    wlSortSel.addEventListener('change', function () {
      try { localStorage.setItem(WLSORT_KEY, wlSortSel.value); } catch (e) {}
      renderWatchlist(false);
    });
  }
  $('btn-export').addEventListener('click', doExport);
  $('btn-import').addEventListener('click', function () { $('import-file').click(); });
  $('import-file').addEventListener('change', function () {
    var f = $('import-file').files && $('import-file').files[0];
    if (!f) return;
    var r = new FileReader();
    r.onload = function () { importBackupText(String(r.result || '')); };
    r.readAsText(f);
    $('import-file').value = '';
  });
  $('btn-import-text').addEventListener('click', function () { importBackupText($('backup-text').value); });
  // Settings menu + theme (dark is the default).
  var savedTheme = null;
  try { savedTheme = localStorage.getItem('sr_theme'); } catch (e) {}
  applyTheme(savedTheme === 'light' ? 'light' : 'dark');
  $('theme-dark').addEventListener('click', function () { applyTheme('dark'); });
  $('theme-light').addEventListener('click', function () { applyTheme('light'); });
  var settingsMenu = $('settings-menu');
  $('menu-glossary').addEventListener('click', function () {
    glossReturn = 'settings';
    glossReturnState = null;
    glossStack = [];
    glossSyncBack();
    switchTab('glossary');
  });
  $('menu-journal').addEventListener('click', function () {
    jrReturnTab = 'settings';
    switchTab('journal');
  });
  /* Settings stack nav (2026-11-26): the settings tab opens on a
   * root list of rows; a row goes a level deeper into its own
   * panel, and the panel's back button steps back to the list.
   * Entering the tab always lands on the root list. */
  function setOpenPanel(id) {
    var menu = $('settings-menu');
    if (menu) menu.hidden = !!id;
    /* An open panel carries its own header, so the page title steps
     * aside (Justin's screenshot, 2026-12-01: "SETTINGS" looming over
     * the Cloud sync panel read as clutter). It returns with the
     * root list. */
    var stTitle = document.querySelector('#tab-settings .tab-title');
    if (stTitle) stTitle.hidden = !!id;
    document.querySelectorAll('.set-panel').forEach(function (p) { p.hidden = p.id !== id; });
    var syncRow = $('menu-sync'), syncSec = $('sync-section');
    if (syncRow && syncSec) syncRow.hidden = syncSec.hidden;
    var tv = $('set-val-theme');
    if (tv) { try { tv.textContent = localStorage.getItem('sr_theme') === 'light' ? 'Light' : 'Dark'; } catch (e) {} }
    var sv = $('set-val-sync');
    if (sv) {
      var si = $('sync-signed-in'), un = $('sync-user');
      sv.textContent = (si && !si.hidden && un && un.textContent) ? un.textContent : '';
    }
    var av = $('set-val-account');
    if (av) {
      var asi = $('sync-signed-in'), aun = $('sync-user');
      av.textContent = (asi && !asi.hidden && aun && aun.textContent) ? aun.textContent : (srPro() ? 'Pro' : '');
    }
    if (id === 'panel-account') renderAccountPanel();
    var mn = document.querySelector('main');
    if (mn) mn.scrollTop = 0;
  }
  window.setOpenPanel = setOpenPanel;
  document.querySelectorAll('[data-setpanel]').forEach(function (b) {
    b.addEventListener('click', function () { setOpenPanel(b.getAttribute('data-setpanel')); });
  });
  /* Account panel (Justin's ask, 2026-11-26): identity + plan in
   * one place -- email, Pro status, sign in/out, and the Pro
   * sheet. Reads the same DOM state the sync panel maintains, so
   * it never disagrees with Cloud sync; showAuthState re-renders
   * it on every sign-in/out. */
  function renderAccountPanel() {
    var em = $('acct-email');
    if (!em) return;
    var uid = null;
    try { uid = window.srSyncUserId ? window.srSyncUserId() : null; } catch (e) {}
    var un = $('sync-user');
    var email = uid && un ? String(un.textContent || '').trim() : '';
    var pro = false;
    try { pro = srPro(); } catch (e) {}
    /* Guest state (2026-12-06): a device that took the first-run
     * "Continue without an account" exit (sr_guest_v1) and never
     * signed in gets guest copy here, and the gold button becomes
     * the convert path — its click already routes a signed-out
     * user to the sign-in/sign-up form, whose afterSignIn
     * reconcile carries the guest's on-device data up. */
    var guest = false;
    try { guest = !email && !!localStorage.getItem('sr_guest_v1'); } catch (e) {}
    em.textContent = email ? 'Signed in as ' + email
      : (guest ? 'Guest — no account. Your data stays on this device.' : 'Not signed in');
    var plan = $('acct-plan');
    if (plan) plan.innerHTML = pro ? '<span class="pro-pill">PRO</span> Mispriced Pro' : 'Free';
    var authBtn = $('acct-auth-btn');
    if (authBtn) {
      authBtn.textContent = email ? 'Sign out' : (guest ? 'Create an account' : 'Sign in');
      authBtn.className = email ? 'btn-ghost' : 'btn-gold';
    }
    var hint = $('set-val-account');
    if (hint) hint.textContent = email || (pro ? 'Pro' : '');
    var dz = $('acct-danger');
    if (dz) dz.hidden = !email;
  }
  window.renderAccountPanel = renderAccountPanel;
  var acctAuthBtn = $('acct-auth-btn');
  if (acctAuthBtn) acctAuthBtn.addEventListener('click', function () {
    var uid = null;
    try { uid = window.srSyncUserId ? window.srSyncUserId() : null; } catch (e) {}
    if (uid) { var so = $('sync-signout'); if (so) so.click(); }
    else goToSignInForm();
  });
  var acctProBtn = $('acct-pro-btn');
  if (acctProBtn) acctProBtn.addEventListener('click', function () { openProSheet(); });
  (function wireAcctDelete() {
    var delBtn = $('acct-delete'), ov = $('del-overlay');
    if (!delBtn || !ov) return;
    var yesBtn = $('del-yes'), errEl = $('del-error');
    function openDel() {
      if (errEl) errEl.hidden = true;
      if (yesBtn) yesBtn.disabled = false;
      ov.hidden = false;
      setMainLock('del', true);
    }
    function closeDel() { ov.hidden = true; setMainLock('del', false); }
    delBtn.addEventListener('click', openDel);
    $('del-cancel').addEventListener('click', closeDel);
    ov.addEventListener('click', function (e) { if (e.target === ov) closeDel(); });
    yesBtn.addEventListener('click', async function () {
      yesBtn.disabled = true;
      try {
        await window.srDeleteAccount();
        closeDel();
        setTimeout(function () { location.reload(); }, 400);
      } catch (e) {
        /* Users get one clean line, never the plumbing. */
        if (errEl) errEl.hidden = false;
        yesBtn.disabled = false;
      }
    });
  })();
  document.querySelectorAll('[data-setback]').forEach(function (b) {
    b.addEventListener('click', function () {
      /* During the welcome page's sign-in detour, a panel's back
       * chevron returns to the welcome page, not the settings list
       * (the detour's old floating Back pill is gone — it overlapped
       * the page title; see srWelcome.openSignIn). */
      if (window.srWelcome && typeof window.srWelcome.detourBack === 'function' && window.srWelcome.detourBack()) return;
      setOpenPanel(null);
    });
  });
  $('menu-privacy').addEventListener('click', function () {
    switchTab('privacy');
  });
  $('menu-terms').addEventListener('click', function () {
    switchTab('terms');
  });
  $('menu-disclaimer').addEventListener('click', function () {
    switchTab('disclaimer');
  });
  $('ov-back').addEventListener('click', function () { closeOverview(); });
  $('scr-run').addEventListener('click', function () { runScreener(); });
  $('scr-clear').addEventListener('click', function () { scrLoadedSavedIdx = null; scrSyncDelBtn(); scrApplyControls({ ix: 'both', sort: 'mcap' }); runScreener(); });
  $('scr-del').addEventListener('click', function () {
    if (!isNum(scrLoadedSavedIdx)) return;
    var list2 = getSavedScreens();
    var sIdx = scrLoadedSavedIdx;
    var s = list2[sIdx];
    if (!s) { scrLoadedSavedIdx = null; scrSyncDelBtn(); return; }
    list2.splice(sIdx, 1);
    lsSet(SCR_SAVED_KEY, list2);
    scrLoadedSavedIdx = null;
    renderSavedScreens();
    showUndoToast('Screen "' + s.name + '" deleted.', function () {
      var l3 = getSavedScreens();
      l3.splice(Math.min(sIdx, l3.length), 0, s);
      lsSet(SCR_SAVED_KEY, l3);
      renderSavedScreens();
    });
  });
  $('scr-save').addEventListener('click', function () {
    var name = window.prompt('Name this screen:', '');
    if (name === null) return;
    name = String(name).trim();
    if (!name) return;
    var list = getSavedScreens();
    list.push({ name: name, f: scrReadControls() });
    lsSet(SCR_SAVED_KEY, list);
    scrLoadedSavedIdx = null;
    renderSavedScreens();
  });
  $('scr-ix').addEventListener('change', function () { runScreener(); });
  $('scr-sort').addEventListener('change', function () { runScreener(); });
  if ($('scr-sector')) $('scr-sector').addEventListener('change', function () { runScreener(); });
  /* Floating nav shrinks while scrolling down (Instagram-style) and
   * restores on scroll up or near the top (Justin's ask, 2026-10-29). */
  var navEl = document.querySelector('.tabbar');
  var mainEl = document.querySelector('main');
  /* The Projection intro used to fold away on scroll behind an
   * "About this tool" bar (2026-10-29/30). The explanation is a
   * single short line now, so the whole apparatus went
   * (2026-11-19): the line just stays at the top of the tool. */
  if (navEl && mainEl) {
    var lastSt = 0;
    window.addEventListener('resize', function () { placeTabPill(); });
    mainEl.addEventListener('scroll', function () {
      var st = mainEl.scrollTop;
      var wasMini = navEl.classList.contains('mini');
      if (st < 24) navEl.classList.remove('mini');
      else if (st > lastSt + 2 && st > 48) navEl.classList.add('mini');
      else if (st < lastSt - 2) navEl.classList.remove('mini');
      lastSt = st;
      if (navEl.classList.contains('mini') !== wasMini) {
        placeTabPill();
        /* The bar's padding is mid-transition at the flip, which
         * shifts the buttons slightly; re-measure once it settles. */
        setTimeout(placeTabPill, 320);
      }
    }, { passive: true });
  }
  $('btn-settings').addEventListener('click', function (e) {
    e.stopPropagation();
    navPush();
    switchTab('settings');
  });
  document.addEventListener('click', function (e) {
    var gl = e.target && e.target.closest ? e.target.closest('.info-gloss-link') : null;
    if (gl) { e.preventDefault(); e.stopPropagation(); openGlossaryTerm(gl.getAttribute('data-gloss')); return; }
    var dot = e.target && e.target.closest ? e.target.closest('.info-dot') : null;
    if (!dot) return;
    e.preventDefault();
    e.stopPropagation();
    var key = dot.getAttribute('data-info');
    var txt = null, node = dot;
    for (var up = 0; up < 6 && !txt; up++) {
      node = node.parentElement;
      if (!node) break;
      txt = node.querySelector('.info-text[data-info-text="' + key + '"]');
      if (!txt && node.nextElementSibling && node.nextElementSibling.classList.contains('info-text') &&
          node.nextElementSibling.getAttribute('data-info-text') === key) txt = node.nextElementSibling;
    }
    if (txt) setInfoOpen(txt, !txt.classList.contains('open'));
  });
  document.addEventListener('click', function (e) {
    var mb = e.target && e.target.closest ? e.target.closest('[data-mathbtn]') : null;
    if (!mb) return;
    var mt = document.getElementById(mb.getAttribute('data-mathtarget'));
    if (!mt) return;
    var open = mt.hidden;
    ddAnimBody(mt, open);
    mb.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-ceotoggle]') : null;
    if (!b) return;
    var body = b.nextElementSibling;
    if (!body || !body.classList.contains('ceo-body')) return;
    var open = body.hidden;
    ddAnimBody(body, open);
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-moretoggle]') : null;
    if (!b) return;
    var body = b.nextElementSibling;
    if (!body || !body.classList.contains('more-body')) return;
    var open = body.hidden;
    ddAnimBody(body, open);
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  /* Moat / Competitors / TAM dropdowns (2026-11-15): same toggle
   * mechanics as the CEO/More/Biz blocks. */
  [['[data-moattoggle]', 'moat-body'], ['[data-comptoggle]', 'comp-body'], ['[data-tamtoggle]', 'tam-body']].forEach(function (pair) {
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest(pair[0]) : null;
      if (!b) return;
      var body = b.nextElementSibling;
      if (!body || !body.classList.contains(pair[1])) return;
      var open = body.hidden;
      ddAnimBody(body, open);
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  });
  /* Competitor rows jump to that stock's research page, with the
   * back button armed so one tap returns here. */
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-comp]') : null;
    if (!b) return;
    var t = b.getAttribute('data-comp');
    if (!t) return;
    navPush();
    switchTab('scorecard');
    $('search-input').value = t;
    runSearch(t);
  });
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-pjmore]') : null;
    if (!t) return;
    var body = t.nextElementSibling;
    if (!body) return;
    var open = body.classList.toggle('open');
    t.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  /* Scoring weights panel: presets + per-factor steppers + reset.
   * Every change saves immediately, re-renders the panel, and
   * re-scores the open scorecard (renderScorecard is self-contained)
   * so the effect is visible without a reload. */
  function weightsPresetKey(w) {
    var keys = Object.keys(SCORE_PRESETS);
    for (var i = 0; i < keys.length; i++) {
      if (JSON.stringify(SCORE_PRESETS[keys[i]]) === JSON.stringify(w)) return keys[i];
    }
    return 'custom';
  }
  function renderWeightsPanel() {
    var w = getScoreWeights();
    var pk = weightsPresetKey(w);
    var wv = $('set-val-weights');
    if (wv) {
      var chip = document.querySelector('#weights-presets [data-preset="' + pk + '"]');
      wv.textContent = pk === 'custom' ? 'Custom' : (chip ? chip.textContent : '');
    }
    document.querySelectorAll('[data-preset]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-preset') === pk);
    });
    ['val', 'risk'].forEach(function (side) {
      var box = $(side === 'val' ? 'weights-val' : 'weights-risk');
      if (!box) return;
      var defs = side === 'val' ? VAL_FACTOR_DEFS : RISK_FACTOR_DEFS;
      var html = '';
      defs.forEach(function (f) {
        var cur = w[side][f.name];
        html += '<div class="w-row"><span class="w-name">' + esc(f.name) + '</span>' +
          '<span class="w-step"><button type="button" class="w-btn" data-wadj="' + side + '|' + esc(f.name) + '|-1" aria-label="Count ' + esc(f.name) + ' less">\u2212</button>' +
          '<span class="w-val' + (cur === 0 ? ' off' : '') + '">' + cur + '</span>' +
          '<button type="button" class="w-btn" data-wadj="' + side + '|' + esc(f.name) + '|1" aria-label="Count ' + esc(f.name) + ' more">+</button></span></div>';
      });
      box.innerHTML = html;
    });
    var st = $('weights-state');
    if (st) st.textContent = pk === 'balanced' ? 'Standard weights \u2014 every score uses the shared rubric.'
      : pk === 'custom' ? 'Your custom weights are on. The scorecard shows the standard score next to yours.'
      : SCORE_PRESET_LABELS[pk] + ' weights are on. The scorecard shows the standard score next to yours.';
  }
  function afterWeightsChange() {
    renderWeightsPanel();
    if (lastStock) { try { renderScorecard(lastStock); } catch (e) {} }
  }
  document.querySelectorAll('[data-preset]').forEach(function (b) {
    b.addEventListener('click', function () {
      setScoreWeights(JSON.parse(JSON.stringify(SCORE_PRESETS[b.getAttribute('data-preset')])));
      afterWeightsChange();
    });
  });
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-wadj]') : null;
    if (!btn) return;
    var parts = btn.getAttribute('data-wadj').split('|');
    var side = parts[0], name = parts[1], delta = Number(parts[2]);
    var defs = side === 'val' ? VAL_FACTOR_DEFS : RISK_FACTOR_DEFS;
    var def = null;
    defs.forEach(function (f) { if (f.name === name) def = f; });
    if (!def) return;
    var w = getScoreWeights();
    var next = Math.max(0, Math.min(def.def * 2, (w[side][name] || 0) + delta));
    if (next === w[side][name]) return;
    w[side][name] = next;
    setScoreWeights(w);
    afterWeightsChange();
  });
  var wReset = $('weights-reset');
  if (wReset) wReset.addEventListener('click', function () {
    var prevW = getScoreWeights();
    setScoreWeights(stdWeights());
    afterWeightsChange();
    showUndoToast('Scoring weights reset to the standard rubric.', function () {
      setScoreWeights(prevW);
      afterWeightsChange();
    });
  });
  renderWeightsPanel();
  $('set-clear-cache').addEventListener('click', function () {
    var savedCache = null;
    try { savedCache = localStorage.getItem(CACHE_KEY); } catch (e) {}
    try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
    $('settings-note').textContent = 'Price cache cleared — the next lookups fetch fresh data.';
    showUndoToast('Price cache cleared.', function () {
      try {
        if (savedCache === null) localStorage.removeItem(CACHE_KEY);
        else localStorage.setItem(CACHE_KEY, savedCache);
      } catch (e) {}
      $('settings-note').textContent = 'Price cache restored.';
    });
  });
  /* Reload app = force the newest version (Justin's ask,
   * 2026-11-27): clear the cached app shell and unregister the
   * service worker before reloading, so the fresh build is
   * guaranteed -- the plain reload it replaced could serve the
   * old cached copy again. Only the shell cache is cleared;
   * watchlist, projections and every other saved datum lives in
   * local storage / the cloud and is untouched. Offline it just
   * reloads (clearing the shell with no network would strand
   * the app on a blank page). */
  $('set-reload').addEventListener('click', async function () {
    if (navigator.onLine) {
      try {
        if ('caches' in window) {
          var ckeys = await caches.keys();
          await Promise.all(ckeys.map(function (k) { return caches.delete(k); }));
        }
        if ('serviceWorker' in navigator) {
          var regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map(function (r) { return r.unregister(); }));
        }
      } catch (e) {}
    }
    location.reload();
  });
  $('journal-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var T = ($('j-ticker').value || '').trim().toUpperCase();
    if (!T) {
      showToast('This won\u2019t save yet \u2014 type a stock ticker in the Ticker box first.');
      var jt = $('j-ticker');
      jt.classList.add('field-warn');
      if (jt.scrollIntoView) jt.scrollIntoView({ block: 'center', behavior: 'smooth' });
      try { jt.focus({ preventScroll: true }); } catch (e2) { jt.focus(); }
      setTimeout(function () { jt.classList.remove('field-warn'); }, 2400);
      return;
    }
    var j = getJournal();
    j[T] = {
      thesis: $('j-thesis').value.trim(), catalysts: $('j-catalysts').value.trim(),
      bull: $('j-bull').value.trim(), base: $('j-base').value.trim(), bear: $('j-bear').value.trim(),
      review: $('j-review').value || '', updatedAt: Date.now()
    };
    setJournal(j);
    resetJournalForm();
    renderJournal();
  });
  $('j-cancel').addEventListener('click', resetJournalForm);
  /* Entry deletion lives in the editor now, not on the list
   * (Justin's declutter, 2026-11-19). */
  $('j-del').addEventListener('click', function () {
    if (!editingTicker) return;
    var j2 = getJournal();
    delete j2[editingTicker];
    setJournal(j2);
    resetJournalForm();
    renderJournal();
  });
  $('gloss-search').addEventListener('input', function (e) { renderGlossary(e.target.value); });
  $('gloss-list').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-gterm]') : null;
    if (!b) return;
    var item = e.target.closest('.g-item');
    glossJumpTo(b.getAttribute('data-gterm'), item ? item.getAttribute('data-term') : null);
  });
  dyBackfill();
  sectorBackfill();
  wlCagrSync();
  renderGlossary('');
  renderJournal();
  renderPjSaved();
  renderWatchlist(true);
  /* Landing tab (Justin's calls, 2026-11-17 + 2026-11-22; start
   * choice added 2026-11-24): a new user's first TWO entries land
   * where they chose to start -- the quiz session itself (the
   * onboarding flag is only set once that first session's quiz is
   * done, so the quiz opens over the scorecard as designed, and
   * leaving via a start choice navigates there directly) and their
   * first return open, which re-lands on the remembered choice in
   * sr_start_v1 ('top10' -> Watchlist, 'market' -> Market tab;
   * 'research'/absent -> Research, the default). The Watchlist-open
   * rule starts at the second return open for everyone.
   * sr_entries_v1 counts post-onboarding opens (LOCAL-ONLY, never
   * synced); finishQuiz() seeds it at 0 when a first run completes.
   * A device whose flag predates the counter (no key at all) is an
   * established returning user: seed past the grace window so its
   * opens stay exactly as they were before counting existed. */
  var onboarded = false;
  try { onboarded = !!localStorage.getItem('sr_onboard_v1'); } catch (e) {}
  if (onboarded) {
    var entries = null;
    try {
      var rawEntries = localStorage.getItem('sr_entries_v1');
      if (rawEntries !== null) entries = parseInt(rawEntries, 10) || 0;
    } catch (e) {}
    if (entries === null) entries = 2; /* onboarded before counting existed */
    entries += 1;
    try { localStorage.setItem('sr_entries_v1', String(entries)); } catch (e) {}
    if (entries >= 2) {
      switchTab('watchlist');
    } else {
      /* First return open: honor the remembered start choice. */
      var startChoice = null;
      try { startChoice = localStorage.getItem('sr_start_v1'); } catch (e) {}
      if (startChoice === 'top10') switchTab('watchlist');
      else if (startChoice === 'market') switchTab('market');
    }
  }
  placeTabPill();
  hideSplash();
}
if (typeof document !== 'undefined' && document.getElementById) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initApp);
  else initApp();
}
/* ==================== Supabase cloud sync ====================
 * Ported into the live app 2026-10-28 from the verified test copy
 * (~/workspace/stock-research-supabase-test/) after sync was proven
 * end-to-end there (sign-up, push, private-tab pull).
 *
 * Contract:
 *  - Config lives in supabase-config.js (window.SR_SUPABASE_URL /
 *    window.SR_SUPABASE_ANON_KEY). If either is empty, this whole block
 *    returns without touching the UI, localStorage, or the network, so
 *    the app behaves EXACTLY as the live version.
 *  - localStorage is always the source of truth. Every Supabase call is
 *    wrapped so a down/slow/misconfigured backend can only ever produce
 *    a status line — never an app error.
 *  - Only personal, irreplaceable data syncs (see SR_SYNC_DEFS). Price,
 *    scan and chart caches are regenerable and are NEVER synced.
 *
 * Data formats (matching how the app itself stores each key):
 *  - kind 'json'   — the app stores JSON.stringify(value) (via lsSet);
 *                    the parsed value is stored in Supabase as jsonb.
 *  - kind 'string' — the app stores a raw string (direct setItem);
 *                    the string is stored in Supabase as a JSON string
 *                    and written back raw, never JSON-quoted.
 *
 * Sign-in reconciliation (v1, deliberately conservative):
 *  - remote has data + local is empty/default  -> pull remote into local
 *  - local has data + remote is empty          -> push local up
 *  - both have data                             -> keep BOTH untouched
 *    (no silent overwrite in either direction; from then on, any new
 *    local change debounce-pushes and becomes the cloud copy)
 *  - a synced key removed locally deletes its cloud row.
 */
(function srSupabaseSync() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;

  var SR_SYNC_DEFS = [
    { key: 'sr_watchlist_v1', kind: 'json' },
    { key: 'sr_portfolio_v1', kind: 'json' },
    { key: 'sr_journal_v1', kind: 'json' },
    { key: 'sr_projections_v1', kind: 'json' },
    { key: 'sr_aiswot_v1', kind: 'json' },
    { key: 'sr_weights_v1', kind: 'json' },
    { key: 'sr_theme', kind: 'string' },
    { key: 'sr_wlsort_v1', kind: 'string' },
    { key: 'sr_pfview_v1', kind: 'string' }
  ];
  var SR_SYNC_BY_KEY = {};
  SR_SYNC_DEFS.forEach(function (d) { SR_SYNC_BY_KEY[d.key] = d; });

  var url = String(window.SR_SUPABASE_URL || '').trim();
  var anonKey = String(window.SR_SUPABASE_ANON_KEY || '').trim();
  if (!url || !anonKey) return; // not configured: behave exactly as today

  var client = null;
  /* The Supabase library used to sit in index.html as a blocking
   * script ahead of app.js: every cold start waited on a ~110KB
   * CDN download before the app could run, though sync is only
   * needed after the first paint. It now loads in parallel, on
   * demand (2026-11-19 perf pass), and sync boots when it lands.
   * Every use site already tolerates client === null, so the app
   * itself never waits on it. */
  var sbLibPromise = null;
  function loadSupabaseLib() {
    if (window.supabase && typeof window.supabase.createClient === 'function') return Promise.resolve(true);
    if (sbLibPromise) return sbLibPromise;
    sbLibPromise = new Promise(function (res) {
      var sc = document.createElement('script');
      sc.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
      sc.onload = function () { res(!!(window.supabase && window.supabase.createClient)); };
      sc.onerror = function () { sbLibPromise = null; res(false); };
      document.head.appendChild(sc);
    });
    return sbLibPromise;
  }
  function ensureClient() {
    if (client) return Promise.resolve(client);
    return loadSupabaseLib().then(function (ok) {
      if (!ok) return null;
      try { client = window.supabase.createClient(url, anonKey); } catch (e) { client = null; }
      return client;
    });
  }

  var section = document.getElementById('sync-section');
  if (section) section.hidden = false;

  var currentUser = null;
  var patchInstalled = false;
  var applyingRemote = false;
  var pushTimers = {};

  function setSyncStatus(msg, isErr) {
    try {
      var el = document.getElementById('sync-status');
      if (!el) return;
      el.className = 'status' + (isErr ? ' err' : '');
      el.textContent = msg || '';
    } catch (e) {}
  }

  /* ---- Beta member cap + waitlist ----------------------------------
   * The beta is capped at 50 Supabase ACCOUNTS. The cap gates NEW
   * account creation only: it never blocks sign-in, and the app stays
   * fully usable without an account. The count lives in the relay
   * Worker's KV (see /beta-status, /beta-claim, /beta-waitlist in
   * relay/worker.js). Every call here fails SILENTLY — if the status
   * can't be fetched, this section behaves exactly as it always has.
   * The one exception: a status that WAS fetched and says full swaps
   * the sign-up button for the waitlist blurb (sign-in untouched). */
  var BETA_WORKER = 'https://api.mispricedstocks.app';
  var betaFull = false;
  var betaFetchAt = 0;
  var betaFetchBusy = false;

  function betaApply(st) {
    try {
      if (!st || typeof st.open !== 'boolean') return;
      betaFull = !st.open;
      var signUpBtn = document.getElementById('sync-signup');
      var fullBlock = document.getElementById('sync-beta-full');
      var capNum = document.getElementById('beta-cap-num');
      if (capNum && typeof st.cap === 'number') capNum.textContent = String(st.cap);
      if (betaFull) {
        if (signUpBtn) signUpBtn.style.display = 'none';
        if (fullBlock) fullBlock.hidden = false;
      } else {
        if (signUpBtn) signUpBtn.style.display = '';
        if (fullBlock) fullBlock.hidden = true;
      }
    } catch (e) {}
  }

  function betaFetchStatus() {
    var now = Date.now();
    if (betaFetchBusy || (now - betaFetchAt) < 30000) return;
    betaFetchBusy = true;
    betaFetchAt = now;
    try {
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 4000) : null;
      fetch(BETA_WORKER + '/beta-status', ctrl ? { signal: ctrl.signal } : {})
        .then(function (r) { return r.json(); })
        .then(function (st) { betaApply(st); })
        .catch(function () { /* fail silent: behave exactly as today */ })
        .then(function () { if (timer) clearTimeout(timer); betaFetchBusy = false; });
    } catch (e) { betaFetchBusy = false; }
  }

  function betaClaim(userId) {
    /* Fire-and-forget: a failed claim never affects the session.
     * Since 2026-11-18 the claim carries the session token: the
     * Worker counts only claims whose token the auth service itself
     * confirms belongs to this userId. No token, no claim — a claim
     * without proof is not counted anymore. */
    try {
      if (!userId) return;
      var send = function (token) {
        var headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = 'Bearer ' + token;
        fetch(BETA_WORKER + '/beta-claim', {
          method: 'POST',
          headers: headers,
          body: JSON.stringify({ userId: String(userId) })
        }).catch(function () {});
      };
      if (typeof window.srSyncAccessToken === 'function') {
        window.srSyncAccessToken().then(function (t) { if (t) send(t); }).catch(function () {});
      }
    } catch (e) {}
  }

  function wireBetaWaitlist() {
    var btn = document.getElementById('beta-waitlist-btn');
    if (!btn || btn._wired) return;
    btn._wired = true;
    btn.addEventListener('click', async function () {
      var emEl = document.getElementById('beta-waitlist-email');
      var stEl = document.getElementById('beta-waitlist-status');
      function say(msg, isErr) {
        if (stEl) { stEl.className = 'status' + (isErr ? ' err' : ''); stEl.textContent = msg; }
      }
      var email = emEl ? String(emEl.value || '').trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        say('Enter a valid email address first.', true);
        return;
      }
      btn.disabled = true;
      say('Joining the waitlist…');
      try {
        var r = await fetch(BETA_WORKER + '/beta-waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email })
        });
        var j = null;
        try { j = await r.json(); } catch (e) {}
        if (!r.ok || !j || !j.ok) throw new Error('waitlist rejected');
        var body = document.getElementById('beta-waitlist-body');
        if (body) body.innerHTML = '<p class="fineprint" style="margin:0">You\u2019re on the list — we\u2019ll email you when signups open again.</p>';
      } catch (e) {
        btn.disabled = false;
        say('Could not join the waitlist — check your connection and try again.', true);
      }
    });
  }

  function isEmptyParsed(v) {
    if (v == null || v === '') return true;
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return Object.keys(v).length === 0;
    return false;
  }

  function readLocal(def) {
    var raw = null;
    try { raw = localStorage.getItem(def.key); } catch (e) {}
    if (raw == null || raw === '') return { present: false, empty: true, value: null };
    if (def.kind === 'string') return { present: true, empty: false, value: raw };
    try {
      var parsed = JSON.parse(raw);
      return { present: true, empty: isEmptyParsed(parsed), value: parsed };
    } catch (e) {
      return { present: true, empty: false, value: raw };
    }
  }

  function writeLocal(def, remoteValue) {
    applyingRemote = true;
    try {
      if (def.kind === 'string') localStorage.setItem(def.key, String(remoteValue));
      else localStorage.setItem(def.key, JSON.stringify(remoteValue));
    } catch (e) {} finally { applyingRemote = false; }
  }

  function refreshAfterPull() {
    applyingRemote = true;
    try {
      try {
        var t = localStorage.getItem('sr_theme');
        if ((t === 'light' || t === 'dark') && typeof applyTheme === 'function') applyTheme(t);
      } catch (e) {}
      try {
        var sortSel = document.getElementById('wl-sort');
        if (sortSel && typeof getWlSort === 'function') sortSel.value = getWlSort();
      } catch (e) {}
      try { if (typeof pfSetView === 'function' && typeof pfView === 'function') pfSetView(pfView()); } catch (e) {}
      try { if (typeof renderWatchlist === 'function') renderWatchlist(false); } catch (e) {}
      try { if (typeof renderPortfolio === 'function') renderPortfolio(false); } catch (e) {}
      try { if (typeof renderJournal === 'function') renderJournal(); } catch (e) {}
      try { if (typeof renderPjSaved === 'function') renderPjSaved(); } catch (e) {}
      try {
        if (typeof lastStock !== 'undefined' && lastStock && typeof renderScorecard === 'function') {
          renderScorecard(lastStock);
        }
      } catch (e) {}
    } finally { applyingRemote = false; }
  }

  async function pushKey(key) {
    if (!client || !currentUser) return;
    var def = SR_SYNC_BY_KEY[key];
    if (!def) return;
    try {
      var local = readLocal(def);
      var res;
      if (!local.present) {
        res = await client.from('user_data').delete()
          .eq('user_id', currentUser.id).eq('data_key', key);
      } else {
        res = await client.from('user_data').upsert({
          user_id: currentUser.id,
          data_key: key,
          value: local.value,
          updated_at: new Date().toISOString()
        }, { onConflict: 'user_id,data_key' });
      }
      if (res && res.error) throw res.error;
      setSyncStatus('Synced just now.');
    } catch (e) {
      setSyncStatus('Sync failed — changes are safe on this device and will retry on the next change.', true);
    }
  }

  function schedulePush(key) {
    if (!currentUser || applyingRemote) return;
    if (!SR_SYNC_BY_KEY[key]) return;
    if (pushTimers[key]) clearTimeout(pushTimers[key]);
    pushTimers[key] = setTimeout(function () {
      delete pushTimers[key];
      pushKey(key);
    }, 2000);
  }

  /* Hooks for the rest of the app (added 2026-11-15): the signed-in
   * user's id (Pro checks and beta claims key off it) and an
   * immediate flush, so a sync write reaches the account in the
   * same tap instead of waiting out the 2s debounce (or dying with
   * the app if it is closed first). Both are safe no-ops when
   * signed out or when the sync module is not configured. */
  window.srSyncUserId = function () { return currentUser ? currentUser.id : null; };
  /* The current session's access token (added 2026-11-18): the beta
   * claim sends it so the Worker can verify the account is real
   * instead of believing a self-reported userId. Resolves null when
   * signed out or unreachable. */
  window.srSyncAccessToken = function () {
    if (!client) return Promise.resolve(null);
    return client.auth.getSession().then(function (r) {
      var s = r && r.data && r.data.session;
      return s && s.access_token ? s.access_token : null;
    }).catch(function () { return null; });
  };
  window.srSyncFlushKey = function (key) {
    if (!currentUser || !SR_SYNC_BY_KEY[key]) return;
    if (pushTimers[key]) { clearTimeout(pushTimers[key]); delete pushTimers[key]; }
    pushKey(key);
  };

  /* ---- Programmatic auth API (2026-12-05) ------------------------
   * The Settings form above is wired to its own buttons; the
   * first-run account step (srFirstRun) needs the SAME calls driven
   * from its own screen. window.srAuth is that surface — same
   * client, same afterSignIn funnel (beta claim, Pro refresh,
   * reconcile), same error objects. Nothing here is a parallel
   * auth flow: signUp mirrors the sign-up button exactly (no claim
   * until a session exists), and session() adopts a session that
   * appeared outside this tab's own actions (an email confirmation
   * landing, an OAuth return) into afterSignIn the first time it
   * is seen. */
  async function authSignIn(email, password) {
    if (!client) await ensureClient();
    if (!client) throw new Error('Sync is unavailable right now — the app still works offline.');
    var r = await client.auth.signInWithPassword({ email: email, password: password });
    if (r.error) throw r.error;
    await afterSignIn(r.data && r.data.user);
    return r.data;
  }
  async function authSignUp(email, password) {
    if (!client) await ensureClient();
    if (!client) throw new Error('Sync is unavailable right now — the app still works offline.');
    var r = await client.auth.signUp({ email: email, password: password });
    if (r.error) throw r.error;
    /* Autoconfirm projects return a session here; with Confirm
     * email ON (production) data.session is null and the caller
     * shows its check-your-email state — no claim either way until
     * afterSignIn runs on a real session. */
    if (r.data && r.data.session && r.data.user) await afterSignIn(r.data.user);
    return r.data;
  }
  async function authResend(email) {
    if (!client) await ensureClient();
    if (!client) throw new Error('Sync is unavailable right now — the app still works offline.');
    var r = await client.auth.resend({ type: 'signup', email: email });
    if (r && r.error) throw r.error;
    return true;
  }
  async function authSession() {
    if (!client) await ensureClient();
    if (!client) return null;
    try {
      var r = await client.auth.getSession();
      var s = (r && r.data && r.data.session) || null;
      if (s && s.user && !currentUser) await afterSignIn(s.user);
      return s;
    } catch (e) { return null; }
  }
  window.srAuth = {
    userId: function () { return currentUser ? currentUser.id : null; },
    /* The feature-detected OAuth providers ({google, apple}) or
     * null until the project's settings check lands; asking kicks
     * the check off, and onProviders fires when it resolves (and
     * immediately if it already has). */
    providers: function () {
      try { oauthFetchProviders(); } catch (e) {}
      return oauthProviders;
    },
    onProviders: function (cb) {
      if (typeof cb !== 'function') return;
      oauthListeners.push(cb);
      if (oauthProviders) { try { cb(oauthProviders); } catch (e) {} }
    },
    signIn: authSignIn,
    signUp: authSignUp,
    resend: authResend,
    oauth: function (provider) { return oauthSignIn(provider); },
    session: authSession
  };

  function installWritePatch() {
    if (patchInstalled) return;
    patchInstalled = true;
    try {
      var origSet = Storage.prototype.setItem;
      var origRemove = Storage.prototype.removeItem;
      Storage.prototype.setItem = function (k, v) {
        var out = origSet.call(this, k, v);
        try { if (this === localStorage) schedulePush(String(k)); } catch (e) {}
        return out;
      };
      Storage.prototype.removeItem = function (k) {
        var out = origRemove.call(this, k);
        try { if (this === localStorage) schedulePush(String(k)); } catch (e) {}
        return out;
      };
    } catch (e) {
      /* If the prototype cannot be patched on this browser, sign-in
       * reconciliation above still works; only live push is lost. */
    }
  }

  async function reconcile() {
    if (!client || !currentUser) return;
    setSyncStatus('Checking your cloud backup…');
    try {
      var res = await client.from('user_data')
        .select('data_key, value')
        .eq('user_id', currentUser.id);
      if (res && res.error) throw res.error;
      var remote = {};
      ((res && res.data) || []).forEach(function (row) { remote[row.data_key] = row.value; });

      var pulled = [], pushKeys = [], both = 0;
      SR_SYNC_DEFS.forEach(function (def) {
        var hasRemote = Object.prototype.hasOwnProperty.call(remote, def.key) &&
          remote[def.key] != null && !isEmptyParsed(remote[def.key]);
        var local = readLocal(def);
        if (hasRemote && local.empty) {
          writeLocal(def, remote[def.key]);
          pulled.push(def.key);
        } else if (!local.empty && !hasRemote) {
          pushKeys.push(def.key);
        } else if (!local.empty && hasRemote) {
          both++;
        }
      });
      for (var i = 0; i < pushKeys.length; i++) await pushKey(pushKeys[i]);
      if (pulled.length) refreshAfterPull();
      if (pulled.length || pushKeys.length) {
        setSyncStatus('Sync done — ' +
          (pulled.length ? pulled.length + ' item(s) restored from the cloud. ' : '') +
          (pushKeys.length ? pushKeys.length + ' item(s) backed up. ' : '') +
          (both ? both + ' item(s) exist in both places — kept this device\u2019s copy.' : ''));
      } else if (both) {
        setSyncStatus('Signed in. Your data here and in the cloud both exist — kept this device\u2019s copy; new changes sync from now on.');
      } else {
        setSyncStatus('Signed in. Nothing to sync yet — add something and it backs up automatically.');
      }
    } catch (e) {
      setSyncStatus('Could not reach Supabase — the app keeps working from this device.', true);
    }
  }

  function showAuthState() {
    try {
      var out = document.getElementById('sync-signed-out');
      var inn = document.getElementById('sync-signed-in');
      var userEl = document.getElementById('sync-user');
      if (currentUser) {
        if (out) out.hidden = true;
        if (inn) inn.hidden = false;
        if (userEl) userEl.textContent = currentUser.email || '';
      } else {
        if (out) out.hidden = false;
        if (inn) inn.hidden = true;
        if (userEl) userEl.textContent = '';
        /* Signed-out view is where sign-up lives: refresh beta state
         * (throttled inside betaFetchStatus; fails silently). */
        try { betaFetchStatus(); } catch (e) {}
        /* …and where social sign-in lives: feature-detect the
         * project's enabled OAuth providers (cached per session;
         * fails silently to no buttons). */
        try { oauthFetchProviders(); } catch (e) {}
      }
      try { if (window.renderAccountPanel) window.renderAccountPanel(); } catch (e) {}
    } catch (e) {}
  }

  async function afterSignIn(user) {
    currentUser = user || null;
    showAuthState();
    if (!currentUser) return;
    /* A session ends guest mode (2026-12-06): a tester who took
     * the "Continue without an account" exit and later creates an
     * account is an account holder from here on — drop the
     * sr_guest_v1 flag so a later sign-out reads as signed out,
     * not as a guest. */
    try { localStorage.removeItem('sr_guest_v1'); } catch (e) {}
    /* Beta spot claims ride on SESSION ESTABLISHMENT (sign-in, or a
     * session restored on load), never on signUp: with Confirm email
     * ON, signUp returns no session, and an unconfirmed sign-up must
     * not consume a beta spot. The Worker claim is idempotent per
     * userId, so firing on every session start is safe — a confirmed
     * member's first sign-in claims their spot, and later sign-ins
     * simply re-confirm it. Fire-and-forget, as before. */
    try { betaClaim(currentUser.id); } catch (e) {}
    try { refreshProStatus(); } catch (e) {}
    installWritePatch();
    await reconcile();
  }

  /* ---- Social sign-in (Google / Apple), feature-detected --------
   * The buttons live in the sync panel markup (the one sign-in form
   * every entry point routes to) but stay hidden until the Supabase
   * project's OWN auth settings report the provider enabled. Until
   * Justin turns a provider on in the dashboards, the email /
   * password form renders exactly as it always has. The settings
   * check runs at most once per session after a success; a failed
   * check leaves the buttons hidden and may retry on the next
   * signed-out view. The endpoint wants the publishable key as BOTH
   * the apikey and the bearer header — the same pair supabase-js
   * itself sends (verified live 2026-12-03: key-only is rejected,
   * and the project currently reports google/apple both off). */
  var oauthProviders = null; /* null = no successful check yet */
  var oauthFetchBusy = false;
  /* Extra provider-state listeners (the first-run account step
   * paints its own OAuth buttons from the same detection). */
  var oauthListeners = [];

  function oauthRender() {
    try {
      var wrap = document.getElementById('sync-oauth');
      if (!wrap) return;
      var g = document.getElementById('sync-oauth-google');
      var a = document.getElementById('sync-oauth-apple');
      var any = false;
      if (g) { g.hidden = !(oauthProviders && oauthProviders.google); if (!g.hidden) any = true; }
      if (a) { a.hidden = !(oauthProviders && oauthProviders.apple); if (!a.hidden) any = true; }
      wrap.hidden = !any;
    } catch (e) {}
  }

  function oauthFetchProviders() {
    if (oauthProviders) { oauthRender(); return; }
    if (oauthFetchBusy) return;
    oauthFetchBusy = true;
    try {
      fetch(url + '/auth/v1/settings', {
        headers: { 'apikey': anonKey, 'Authorization': 'Bearer ' + anonKey }
      }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (st) {
          oauthFetchBusy = false;
          if (!st || !st.external) return; /* failed check: no buttons */
          oauthProviders = {
            google: !!st.external.google,
            apple: !!st.external.apple
          };
          oauthRender();
          oauthListeners.slice().forEach(function (cb) {
            try { cb(oauthProviders); } catch (e) {}
          });
        })
        .catch(function () { oauthFetchBusy = false; });
    } catch (e) { oauthFetchBusy = false; }
  }

  async function oauthSignIn(provider) {
    if (!client) await ensureClient();
    if (!client) { setSyncStatus('Sync is unavailable right now — the app still works offline.', true); return { ok: false, error: new Error('Sync is unavailable right now — the app still works offline.') }; }
    setSyncStatus('Taking you to ' + (provider === 'google' ? 'Google' : 'Apple') + ' to sign in…');
    try {
      /* Return to THIS origin + path, read live — never hardcoded:
       * the app is served from app.mispricedstocks.app and the old
       * github.io address still routes here. On return, supabase-js
       * restores the session from the URL and the boot path below
       * runs afterSignIn (beta claim, Pro refresh, reconcile) —
       * the exact funnel email sign-in uses; no parallel flow. */
      var redirectTo = window.location.origin + window.location.pathname;
      var r = await client.auth.signInWithOAuth({
        provider: provider,
        options: { redirectTo: redirectTo }
      });
      if (r && r.error) throw r.error;
      /* Success: the browser is leaving for the provider. The
       * result lets other callers (the first-run account step)
       * tell a redirect-in-flight from a failure; the Settings
       * buttons ignore it, as before. */
      return { ok: true };
    } catch (e) {
      setSyncStatus('Sign-in failed: ' + (e && e.message ? e.message : 'unknown error'), true);
      return { ok: false, error: e };
    }
  }

  function wireSyncUi() {
    var signInBtn = document.getElementById('sync-signin');
    var signUpBtn = document.getElementById('sync-signup');
    var signOutBtn = document.getElementById('sync-signout');
    var syncNowBtn = document.getElementById('sync-now');
    function creds() {
      var em = document.getElementById('sync-email');
      var pw = document.getElementById('sync-password');
      return {
        email: em ? String(em.value || '').trim() : '',
        password: pw ? String(pw.value || '') : ''
      };
    }
    if (signInBtn) signInBtn.addEventListener('click', async function () {
      if (!client) await ensureClient();
      if (!client) { setSyncStatus('Sync is unavailable right now — the app still works offline.', true); return; }
      var c = creds();
      if (!c.email || !c.password) { setSyncStatus('Enter your email and password first.', true); return; }
      setSyncStatus('Signing in…');
      try {
        var r = await client.auth.signInWithPassword(c);
        if (r.error) throw r.error;
        await afterSignIn(r.data && r.data.user);
      } catch (e) {
        setSyncStatus('Sign-in failed: ' + (e && e.message ? e.message : 'unknown error'), true);
        shakeEl(document.getElementById('sync-password'));
      }
    });
    if (signUpBtn) signUpBtn.addEventListener('click', async function () {
      if (!client) await ensureClient();
      if (!client) { setSyncStatus('Sync is unavailable right now — the app still works offline.', true); return; }
      var c = creds();
      if (!c.email || !c.password) { setSyncStatus('Enter an email and a password first.', true); return; }
      setSyncStatus('Creating your account…');
      try {
        var r = await client.auth.signUp(c);
        if (r.error) throw r.error;
        /* No beta claim here: claims fire on session establishment
         * (afterSignIn), so an unconfirmed sign-up never takes a spot. */
        if (r.data && r.data.session && r.data.user) {
          /* Autoconfirm projects: the session comes straight back and
           * the user lands signed in, exactly as before. */
          await afterSignIn(r.data.user);
        } else {
          /* Confirm email ON: the account exists but there is no
           * session until the confirmation link is tapped. This is a
           * SUCCESS state, not an error — keep the sign-in form in
           * place with the email prefilled, so returning after the
           * email is one password away from signed in. */
          try {
            var emEl = document.getElementById('sync-email');
            if (emEl) emEl.value = c.email;
          } catch (e) {}
          setSyncStatus('Account created — check your email and tap the confirmation link, then come back here and sign in.');
        }
      } catch (e) {
        setSyncStatus('Sign-up failed: ' + (e && e.message ? e.message : 'unknown error'), true);
      }
    });
    var oauthGBtn = document.getElementById('sync-oauth-google');
    var oauthABtn = document.getElementById('sync-oauth-apple');
    if (oauthGBtn) oauthGBtn.addEventListener('click', function () { oauthSignIn('google'); });
    if (oauthABtn) oauthABtn.addEventListener('click', function () { oauthSignIn('apple'); });
    if (signOutBtn) signOutBtn.addEventListener('click', async function () {
      try { if (client) await client.auth.signOut(); } catch (e) {}
      currentUser = null;
      showAuthState();
      setSyncStatus('Signed out — your data stays on this device.');
    });
    if (syncNowBtn) syncNowBtn.addEventListener('click', function () { reconcile(); });
    window.addEventListener('online', function () { if (currentUser) reconcile(); });
  }

  /* Permanent account deletion (Justin's ask, 2026-11-27).
   * The synced rows go through the normal client (RLS already
   * scopes them to this user); the auth user itself is removed
   * by the delete_current_user() database function, installed
   * once by the owner in the database console -- never surfaced
   * in the app, and the app never holds an admin key. Order
   * matters: rows first, then the function (it ends the
   * session), then this device's copies of everything synced. */
  async function deleteAccount() {
    if (!client) await ensureClient();
    if (!client || !currentUser) throw new Error('You are not signed in.');
    var del = await client.from('user_data').delete().eq('user_id', currentUser.id);
    if (del && del.error) throw del.error;
    var r = await client.rpc('delete_current_user');
    if (r && r.error) throw r.error;
    try {
      SR_SYNC_DEFS.forEach(function (d) { try { localStorage.removeItem(d.key); } catch (e) {} });
      try { localStorage.removeItem('sr_pro_v1'); } catch (e) {}
      Object.keys(localStorage).filter(function (k) { return k.indexOf('sb-') === 0; })
        .forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    } catch (e) {}
    try { await client.auth.signOut(); } catch (e) {}
    currentUser = null;
  }
  window.srDeleteAccount = deleteAccount;

  try {
    wireSyncUi();
    wireBetaWaitlist();
    betaFetchStatus();
    ensureClient().then(function (ready) {
      if (!ready) {
        setSyncStatus('Sync is unavailable (library or connection problem) — the app still works from this device.', true);
        return;
      }
      showAuthState();
      setSyncStatus('Not signed in.');
      client.auth.getSession().then(function (r) {
        var session = r && r.data && r.data.session;
        if (session && session.user) return afterSignIn(session.user);
        return null;
      }).catch(function () {
        setSyncStatus('Could not reach Supabase — the app keeps working from this device.', true);
      });
      try {
        client.auth.onAuthStateChange(function (event) {
          if (event === 'SIGNED_OUT') {
            currentUser = null;
            try { lsSet(PRO_KEY, { pro: false, ts: Date.now() }); } catch (e) {}
            showAuthState();
          }
        });
      } catch (e) {}
    });
  } catch (e) {
    try { setSyncStatus('Sync failed to start — the app still works from this device.', true); } catch (e2) {}
  }
})();

/* ==================== Get started welcome page ====================
 * The first screen of the first-run sequence (2026-11-28, Justin's
 * ask — the splash-style front door Duolingo / Purpose / Spotify
 * open with). srOnboarding consults this module on a device's very
 * first open (sr_onboard_v1 absent): instead of opening the quiz
 * directly it calls gate(), and the quiz opens only when the user
 * taps "Get started". Returning users and Settings replays never
 * pass through here.
 *
 * "I already have an account" detours to the EXISTING Cloud sync
 * sign-in (Settings -> Cloud sync panel, the #sync-section form —
 * reused, not rebuilt), with a floating Back chip that returns to
 * this page. If sign-in completes during the detour, onboarding is
 * complete: the flag is set, the quiz / pick grid / building moment
 * / tour never run (they all key off the quiz finishing, which
 * never happens), and the user lands per the returning-user rules —
 * their synced data is the point of signing in.
 *
 * The page holds the shared scroll lock (window.srScrollLock) like
 * every other onboarding surface. State for tests: srWelcomeState. */
(function srWelcome() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;
  var FLAG = 'sr_onboard_v1';
  var overlay = document.getElementById('gs-overlay');
  var startBtn = document.getElementById('gs-start');
  var signinBtn = document.getElementById('gs-signin');
  var backBtn = document.getElementById('gs-back');
  if (!overlay || !startBtn) return;

  var proceedFn = null;
  var scrollHeld = false;
  var lockPending = false;
  var detour = false;
  var completed = false;
  var pollTimer = null;

  function holdScroll() {
    if (scrollHeld) return;
    if (window.srScrollLock && typeof window.srScrollLock.lock === 'function') {
      scrollHeld = true;
      try { window.srScrollLock.lock(); } catch (e) { scrollHeld = false; }
      return;
    }
    /* srScrollLock is defined LATER in this file than srWelcome,
     * and gate() runs during the same script pass — on the very
     * first open the lock module does not exist yet at call time.
     * Retry briefly; the definition lands milliseconds later. */
    if (lockPending) return;
    lockPending = true;
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (scrollHeld || overlay.hidden || tries > 100) { clearInterval(iv); lockPending = false; return; }
      if (window.srScrollLock && typeof window.srScrollLock.lock === 'function') {
        clearInterval(iv);
        lockPending = false;
        holdScroll();
      }
    }, 50);
  }
  function releaseScroll() {
    if (!scrollHeld) return;
    scrollHeld = false;
    try { window.srScrollLock.unlock(); } catch (e) {}
  }
  function show() {
    overlay.hidden = false;
    holdScroll();
  }
  function hide() {
    overlay.hidden = true;
    releaseScroll();
  }
  function signedIn() {
    try {
      if (typeof window.srSyncUserId === 'function' && window.srSyncUserId()) return true;
    } catch (e) {}
    try {
      var inn = document.getElementById('sync-signed-in');
      if (inn && !inn.hidden) return true;
    } catch (e) {}
    return false;
  }
  function stopPoll() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  /* Sign-in finished during the detour: onboarding counts as done.
   * Mirror initApp's returning-user landing — the entry counter is
   * seeded the way initApp seeds a pre-counter device (2), so the
   * next open increments past the grace window, and this session
   * lands on the Watchlist, where the synced data shows up. */
  function completeFromSignIn() {
    stopPoll();
    detour = false;
    completed = true;
    /* The detour path already hid the overlay; the OAuth-return
     * path (below) can complete with it still up — hide() is a
     * no-op then, and the release matches. */
    hide();
    if (backBtn) backBtn.hidden = true;
    try { localStorage.setItem(FLAG, '1'); } catch (e) {}
    try { if (localStorage.getItem('sr_entries_v1') === null) localStorage.setItem('sr_entries_v1', '2'); } catch (e) {}
    try { if (typeof switchTab === 'function') switchTab('watchlist'); } catch (e) {}
  }
  function startPoll() {
    stopPoll();
    pollTimer = setInterval(function () {
      /* Runs during the sign-in detour, and while the welcome page
       * itself is up (see gate()): an OAuth sign-in round-trips
       * through the provider and reloads the app, which kills the
       * detour state — the restored session then completes
       * onboarding here, through the same path as email sign-in. */
      if (!detour && overlay.hidden) { stopPoll(); return; }
      if (signedIn()) completeFromSignIn();
    }, 700);
  }
  function openSignIn() {
    hide();
    detour = true;
    /* No floating Back pill over the settings page (Justin's
     * screenshot, 2026-12-01: it sat on top of the SETTINGS title).
     * The sync panel's own back chevron does the job now, routed
     * through detourBack below. */
    if (backBtn) backBtn.hidden = true;
    try { if (typeof switchTab === 'function') switchTab('settings'); } catch (e) {}
    try { if (typeof window.setOpenPanel === 'function') window.setOpenPanel('panel-sync'); } catch (e) {}
    /* Scroll + focus land on a tick, once the Settings tab and its
     * panel are laid out (same pattern as the account prompt). */
    setTimeout(function () {
      try {
        var sec = document.getElementById('sync-section');
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (e) {}
      setTimeout(function () {
        try {
          var em = document.getElementById('sync-email');
          if (em) em.focus();
        } catch (e) {}
      }, 400);
    }, 80);
    startPoll();
  }
  function backToWelcome() {
    stopPoll();
    detour = false;
    if (backBtn) backBtn.hidden = true;
    show();
  }

  startBtn.addEventListener('click', function () {
    var fn = proceedFn;
    proceedFn = null; /* one-shot: a double tap can't open the quiz twice */
    hide();
    if (fn) { try { fn(); } catch (e) {} }
  });
  if (signinBtn) signinBtn.addEventListener('click', openSignIn);
  if (backBtn) backBtn.addEventListener('click', backToWelcome);

  window.srWelcome = {
    /* Called by srOnboarding on the very first open only. */
    gate: function (proceed) {
      proceedFn = (typeof proceed === 'function') ? proceed : null;
      show();
      /* If a session is (or becomes) established while this page is
       * up — e.g. the user left for a Google/Apple OAuth round-trip
       * from the detour and the app reloaded with the session
       * restored — onboarding completes via completeFromSignIn
       * instead of stranding a signed-in user on this page. */
      startPoll();
    },
    /* The settings panels' back chevrons ask here first: during the
     * sign-in detour, back means back to the welcome page. Returns
     * true when it handled the tap. */
    detourBack: function () {
      if (!detour) return false;
      backToWelcome();
      return true;
    }
  };
  window.srWelcomeState = function () {
    return { up: !overlay.hidden, detour: detour, completed: completed };
  };
})();

/* ==================== Onboarding: The 5% Quiz ====================
 * First-launch overlay (markup: #ob-overlay in index.html). Shown ONCE
 * per device: the localStorage flag sr_onboard_v1 is LOCAL-ONLY — it is
 * deliberately NOT one of the Supabase synced keys, so finishing the
 * quiz never touches sync. The automatic first-launch showing is
 * UNSKIPPABLE (mode 'auto': the Skip control is hidden and guarded, so
 * the only exits are the final screen's entry controls — the "Enter
 * the app" CTA or one of the two "start with" choices — which set the
 * flag). Settings -> "The 5% Quiz"
 * replays it any time in mode 'replay', where Skip stays available and
 * leaving a replay never changes the flag.
 *
 * The flow is seven one-idea pages (2026-11-28): setup 1 (the 401(k)
 * baseline fact) -> question 1 -> reveal 1 -> setup 2 (the 20%
 * stretch) -> question 2 -> reveal 2 -> the final screen. Setup and
 * reveal pages advance ONLY via their gold Next button (static — no
 * auto-advance, no tap-anywhere); question pages advance by tapping
 * an answer, which lands on that question's reveal page (verdict +
 * the user's pick vs the correct figure, shown big). showPage() is
 * the single navigation point: it drives the progress bar (7 even
 * steps; no question counter — Justin, 2026-12-06) and fires the screen
 * tallies — q1 when question page 1 displays, q2 when question
 * page 2 displays, final when the final screen displays.
 *
 * Every number on the chart comes from the same future-value-of-an-
 * annuity formula, computed live: $500/month = $6,000/year, annual
 * compounding, contributions at each year-end, FV = 6000*((1+r)^t-1)/r.
 * At t=40 that gives $2,655,555 at 10%, $10,674,542 at 15% and
 * $44,063,147 at 20% — the graph and the quiz answers can't disagree.
 * A failure anywhere in this block must never break the app, so the
 * whole thing is guarded and returns quietly. */
(function srOnboarding() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;
  try {
    var FLAG = 'sr_onboard_v1';
    /* Where a first-run user chooses to enter from the final screen
     * ('research' | 'top10' | 'market'), remembered LOCAL-ONLY in
     * sr_start_v1 (Adi check 3: the choice must change something —
     * it picks this session's landing tab AND the first return
     * open's; see initApp's landing-tab block). */
    var START_KEY = 'sr_start_v1';
    var overlay = document.getElementById('ob-overlay');
    if (!overlay) return;
    var scroller = document.getElementById('ob-scroll');

    var YEARLY = 6000, YEARS = 40;
    function fv(rate, t) { return YEARLY * ((Math.pow(1 + rate, t) - 1) / rate); }
    function fmtM(v) { return '$' + (v / 1e6).toFixed(2) + 'M'; }

    var SERIES = [
      { key: '10', rate: 0.10, color: 'var(--muted)', label: '10%/yr' },
      { key: '15', rate: 0.15, color: 'var(--gold)', label: '15%/yr' },
      { key: '20', rate: 0.20, color: 'var(--neon-up)', label: '20%/yr' }
    ];
    /* Plot geometry inside the 360x220 viewBox. */
    var X0 = 6, X1 = 354, YTOP = 20, YBASE = 196;
    var visible = ['10'];

    function seriesByKey(k) {
      for (var i = 0; i < SERIES.length; i++) if (SERIES[i].key === k) return SERIES[i];
      return null;
    }
    function pathFor(s, yMax) {
      var d = '';
      for (var t = 0; t <= YEARS; t++) {
        var x = X0 + (X1 - X0) * (t / YEARS);
        var y = YBASE - (YBASE - YTOP) * (fv(s.rate, t) / yMax);
        d += (t === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
      }
      return d;
    }
    function renderChart(animateKey) {
      var yMax = 0;
      visible.forEach(function (k) { yMax = Math.max(yMax, fv(seriesByKey(k).rate, YEARS)); });
      var ymaxEl = document.getElementById('ob-ymax');
      if (ymaxEl) ymaxEl.textContent = fmtM(yMax);
      SERIES.forEach(function (s) {
        var path = document.getElementById('ob-line-' + s.key);
        var dot = document.getElementById('ob-dot-' + s.key);
        if (!path) return;
        var isVis = visible.indexOf(s.key) !== -1;
        path.hidden = !isVis;
        if (dot) dot.hidden = !isVis;
        if (!isVis) return;
        path.style.stroke = s.color;
        path.setAttribute('d', pathFor(s, yMax));
        if (dot) {
          dot.style.fill = s.color;
          dot.setAttribute('cx', X1.toFixed(1));
          dot.setAttribute('cy', (YBASE - (YBASE - YTOP) * (fv(s.rate, YEARS) / yMax)).toFixed(1));
        }
        path.style.transition = 'none';
        path.style.strokeDasharray = 'none';
        path.style.strokeDashoffset = '0';
        /* Emil review 2026-10-30: skip the line-draw under reduced motion. */
        if (animateKey === s.key && !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) {
          try {
            var len = path.getTotalLength();
            path.style.strokeDasharray = String(len);
            path.style.strokeDashoffset = String(len);
            void path.getBoundingClientRect();
            path.style.transition = 'stroke-dashoffset 1.1s ease';
            path.style.strokeDashoffset = '0';
          } catch (e) {}
        }
      });
      var legend = document.getElementById('ob-legend');
      if (legend) {
        legend.innerHTML = '';
        visible.forEach(function (k) {
          var s = seriesByKey(k);
          var item = document.createElement('span');
          item.className = 'ob-leg';
          var sw = document.createElement('i');
          sw.style.background = s.color;
          item.appendChild(sw);
          item.appendChild(document.createTextNode(s.label + ' \u2192 ' + fmtM(fv(s.rate, YEARS))));
          legend.appendChild(item);
        });
      }
    }

    /* Progress header (signage only): the bar fills evenly across
     * the seven pages of the flow — page n fills n/7 of the bar.
     * No question counter anywhere (Justin, 2026-12-06): questions
     * are not numbered, so the bar is the only progress signage. */
    function setProgress(page) {
      var fill = document.getElementById('ob-bar-fill');
      if (fill) fill.style.width = (page * 100 / 7) + '%';
    }

    /* The seven pages, in order. showPage() is the ONLY way the
     * flow moves: it unhides exactly one page, stamps the overlay's
     * data-ob-screen (the usage-stats boot fallback reads it),
     * advances the progress bar, and fires the screen tally for the
     * three measured pages. The final page also (re)draws the chart
     * with all three curves — the chart lives only on that page
     * now, so its draw animation runs as the page lands. */
    var PAGES = ['setup1', 'q1', 'reveal1', 'setup2', 'q2', 'reveal2', 'final'];
    function showPage(name) {
      for (var i = 0; i < PAGES.length; i++) {
        var el = document.getElementById('ob-page-' + PAGES[i]);
        if (el) el.hidden = (PAGES[i] !== name);
      }
      try { overlay.setAttribute('data-ob-screen', name); } catch (e) {}
      setProgress(PAGES.indexOf(name) + 1);
      if (scroller) scroller.scrollTop = 0;
      if (name === 'q1') statScreen('q1');
      else if (name === 'q2') statScreen('q2');
      else if (name === 'final') {
        visible = ['10', '15', '20'];
        renderChart('20');
        statScreen('final');
      }
    }

    function resetQuiz() {
      visible = ['10'];
      ['ob-opts-1', 'ob-opts-2'].forEach(function (id) {
        var wrap = document.getElementById(id);
        if (!wrap) return;
        wrap.classList.remove('locked');
        var opts = wrap.querySelectorAll('.ob-opt');
        for (var i = 0; i < opts.length; i++) {
          opts[i].disabled = false;
          opts[i].classList.remove('right', 'wrong', 'dim');
        }
      });
      [1, 2].forEach(function (q) {
        var v = document.getElementById('ob-verdict-' + q);
        var p = document.getElementById('ob-picked-' + q);
        if (v) { v.textContent = ''; v.classList.remove('good'); }
        if (p) p.textContent = '';
      });
      renderChart();
      showPage('setup1');
    }
    /* Two ways the quiz can be open:
     * 'auto'   — the automatic first-launch showing. UNSKIPPABLE: the
     *            overlay gets the .ob-locked class (CSS hides the Skip
     *            control) and dismissQuiz() refuses to close, so the
     *            only way out is finishing via the final CTA.
     * 'replay' — opened manually from Settings by a returning user.
     *            Skip stays visible and closes the overlay without
     *            touching the flag (it is already set). */
    var quizMode = 'replay';
    /* Onboarding-screen tallies (Adi exercise): broadcast each
     * screen as it displays; the usage-stats module counts them in
     * AUTO mode only, once per session. Fire-and-forget. */
    function statScreen(screen) {
      try {
        var ev;
        try { ev = new CustomEvent('sr-quiz-screen', { detail: { screen: screen, mode: quizMode } }); }
        catch (e2) {
          ev = document.createEvent('Event');
          ev.initEvent('sr-quiz-screen', true, false);
          ev.detail = { screen: screen, mode: quizMode };
        }
        window.dispatchEvent(ev);
      } catch (e) {}
    }
    function openQuiz(m) {
      quizMode = (m === 'auto') ? 'auto' : 'replay';
      overlay.classList.toggle('ob-locked', quizMode === 'auto');
      resetQuiz(); /* lands on setup page 1; no tally fires there */
      overlay.hidden = false;
    }
    function dismissQuiz() {
      if (quizMode === 'auto') return; /* unskippable on first launch */
      overlay.hidden = true;
    }
    /* Leave the quiz into the app. choice: 'research' (the primary
     * "Enter the app" CTA — the only caller since the start-choice
     * row was removed 2026-11-29), 'top10' (Watchlist with the
     * daily scan card) or 'market' (Market tab). A first-run
     * (auto) choice is REMEMBERED in sr_start_v1 and also steers
     * the first return open (initApp); the 'top10'/'market'
     * branches stay live for a stale stored choice from before
     * the row's removal, and absent/'research' falls back to the
     * default landing. A replay choice only navigates for this
     * session — a preview must never overwrite a stored real
     * choice. */
    function enterApp(choice) {
      var mode = quizMode;
      overlay.hidden = true;
      try { localStorage.setItem(FLAG, '1'); } catch (e) {}
      /* Seed the post-onboarding entry counter (see initApp's
       * landing-tab block): 0 = the quiz session just finished, so
       * the next open is the first return and still lands on
       * Research. Only when absent -- a Settings replay must never
       * reset an established user's count. */
      try { if (localStorage.getItem('sr_entries_v1') === null) localStorage.setItem('sr_entries_v1', '0'); } catch (e) {}
      if (mode === 'auto') {
        try { localStorage.setItem(START_KEY, choice); } catch (e) {}
      }
      /* Broadcast the finish (with the mode) so other modules can
       * react — the install prompt keys off the FIRST-run finish,
       * mode 'auto'; replay finishes carry mode 'replay'. */
      try {
        var ev;
        try { ev = new CustomEvent('sr-quiz-finished', { detail: { mode: mode } }); }
        catch (e2) {
          ev = document.createEvent('Event');
          ev.initEvent('sr-quiz-finished', true, false);
          ev.detail = { mode: mode };
        }
        window.dispatchEvent(ev);
      } catch (e) {}
      if (choice === 'top10' || choice === 'market') {
        try {
          if (typeof switchTab === 'function') switchTab(choice === 'top10' ? 'watchlist' : 'market');
        } catch (e) {}
      }
    }
    function finishQuiz() { enterApp('research'); }
    function answer(q, btn) {
      var wrap = document.getElementById('ob-opts-' + q);
      if (!wrap || wrap.classList.contains('locked')) return;
      wrap.classList.add('locked');
      var opts = wrap.querySelectorAll('.ob-opt');
      for (var i = 0; i < opts.length; i++) {
        opts[i].disabled = true;
        if (opts[i].hasAttribute('data-correct')) opts[i].classList.add('right');
        else if (opts[i] === btn) opts[i].classList.add('wrong');
        else opts[i].classList.add('dim');
      }
      /* The reveal page carries the verdict: the user's pick stays
       * visible next to the correct figure (shown big on the reveal
       * page itself), right or wrong — the same information the old
       * same-screen option marking conveyed. */
      var correct = !!(btn && btn.hasAttribute('data-correct'));
      var verdict = document.getElementById('ob-verdict-' + q);
      var picked = document.getElementById('ob-picked-' + q);
      if (verdict) {
        verdict.textContent = correct ? "That's right." : 'Not quite.';
        verdict.classList.toggle('good', correct);
      }
      if (picked && btn) picked.textContent = 'You picked ' + btn.textContent + '.';
      if (q === 1) {
        visible = ['10', '15'];
        showPage('reveal1');
      } else {
        showPage('reveal2');
      }
    }

    var optsAll = overlay.querySelectorAll('.ob-opt');
    for (var i = 0; i < optsAll.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          answer(parseInt(btn.getAttribute('data-obq'), 10), btn);
        });
      })(optsAll[i]);
    }
    var skipBtn = document.getElementById('ob-skip');
    if (skipBtn) skipBtn.addEventListener('click', dismissQuiz);
    var ctaBtn = document.getElementById('ob-cta');
    if (ctaBtn) ctaBtn.addEventListener('click', finishQuiz);
    /* Setup and reveal pages move ONLY via their gold Next button. */
    [['ob-next-setup1', 'q1'], ['ob-next-reveal1', 'setup2'],
     ['ob-next-setup2', 'q2'], ['ob-next-reveal2', 'final']].forEach(function (pair) {
      var b = document.getElementById(pair[0]);
      if (b) b.addEventListener('click', function () { showPage(pair[1]); });
    });
    var replayBtn = document.getElementById('menu-quiz');
    if (replayBtn) replayBtn.addEventListener('click', function () {
      openQuiz('replay');
    });

    /* First-run entry (2026-12-02): calibration runs BEFORE the
     * quiz in auto mode — two goal questions (srCalibration,
     * below), then the quiz opens exactly as before. By the time
     * "Get started" is tapped the calibration module exists; any
     * failure there must never strand a new user outside the quiz,
     * so every path falls back to opening the quiz directly. */
    function startAutoFlow() {
      try {
        if (window.srCalibration && typeof window.srCalibration.start === 'function') {
          window.srCalibration.start(function () { openQuiz('auto'); });
          return;
        }
      } catch (e) {}
      openQuiz('auto');
    }
    var seen = false;
    try { seen = !!localStorage.getItem(FLAG); } catch (e) { seen = true; }
    if (!seen) {
      /* Very first open: the Get started welcome page (srWelcome,
       * above) fronts the flow. It calls back into startAutoFlow()
       * on "Get started" — calibration first, then the quiz, so
       * the q1 screen tally fires when Q1 actually displays,
       * exactly as before — or completes onboarding itself if the
       * user signs in with an existing account. Fallback keeps the
       * old behavior if the welcome module failed to load. */
      if (window.srWelcome && typeof window.srWelcome.gate === 'function') {
        window.srWelcome.gate(function () { startAutoFlow(); });
      } else {
        startAutoFlow();
      }
    }
  } catch (e) {}
})();

/* ==================== Onboarding calibration (Partain step 1) ====
 * Two Duolingo-simple screens in front of the quiz on a first run:
 * "What brings you to Mispriced?" (the goal), then "Be honest —
 * what usually happens?" (the why). One idea per screen; tapping a
 * full-width row answers AND advances — there is no Next button
 * and nothing to read. Answers are stored in sr_goal_v1
 * ({goal, goalText, why, whyText, ts}) — LOCAL-ONLY, never synced
 * (kept out of SR_SYNC_DEFS). Screen views broadcast
 * 'sr-cal-screen' in auto mode (the only mode this module has);
 * the usage-stats module tallies cal1/cal2 once per session from
 * it, the same pattern as the quiz screens. Settings quiz replays
 * never come through here — calibration is first-run only.
 * Guarded like every onboarding module: a failure falls straight
 * through to the quiz. */
(function srCalibration() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;
  var KEY = 'sr_goal_v1';
  var overlay = document.getElementById('cal-overlay');
  if (!overlay) return;
  var doneFn = null;
  var scrollHeld = false;

  function holdScroll() {
    if (scrollHeld) return;
    scrollHeld = true;
    try { window.srScrollLock.lock(); } catch (e) { scrollHeld = false; }
  }
  function releaseScroll() {
    if (!scrollHeld) return;
    scrollHeld = false;
    try { window.srScrollLock.unlock(); } catch (e) {}
  }
  function readGoal() {
    try { var r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; }
    catch (e) { return null; }
  }
  function writeGoal(patch) {
    try {
      var g = readGoal() || {};
      for (var k in patch) g[k] = patch[k];
      localStorage.setItem(KEY, JSON.stringify(g));
    } catch (e) {}
  }
  function statScreen(screen) {
    try {
      var ev;
      try { ev = new CustomEvent('sr-cal-screen', { detail: { screen: screen, mode: 'auto' } }); }
      catch (e2) {
        ev = document.createEvent('Event');
        ev.initEvent('sr-cal-screen', true, false);
        ev.detail = { screen: screen, mode: 'auto' };
      }
      window.dispatchEvent(ev);
    } catch (e) {}
  }
  function showPage(n) {
    var p1 = document.getElementById('cal-page-1');
    var p2 = document.getElementById('cal-page-2');
    if (p1) p1.hidden = n !== 1;
    if (p2) p2.hidden = n !== 2;
    var fill = document.getElementById('cal-bar-fill');
    if (fill) fill.style.width = (n * 50) + '%';
    var label = document.getElementById('cal-step-label');
    if (label) label.textContent = n === 1 ? 'First, you' : 'One more';
    statScreen(n === 1 ? 'cal1' : 'cal2');
  }
  function finish() {
    overlay.hidden = true;
    releaseScroll();
    var fn = doneFn;
    doneFn = null;
    if (fn) { try { fn(); } catch (e) {} }
  }
  function bindOpts(id, attr, storeKey, textKey, next) {
    var wrap = document.getElementById(id);
    if (!wrap) return;
    wrap.querySelectorAll('[' + attr + ']').forEach(function (b) {
      b.addEventListener('click', function () {
        var patch = {};
        patch[storeKey] = b.getAttribute(attr);
        patch[textKey] = b.textContent;
        writeGoal(patch);
        next();
      });
    });
  }
  bindOpts('cal-opts-1', 'data-cal-goal', 'goal', 'goalText', function () { showPage(2); });
  bindOpts('cal-opts-2', 'data-cal-why', 'why', 'whyText', function () {
    writeGoal({ ts: Date.now() });
    finish();
  });

  window.srCalibration = {
    /* Called by srOnboarding's first-run entry only. */
    start: function (proceed) {
      doneFn = (typeof proceed === 'function') ? proceed : null;
      overlay.hidden = false;
      holdScroll();
      showPage(1);
    },
    read: readGoal
  };
  /* Test hook (harness only; harmless in production). */
  window.srGoalState = readGoal;
})();

/* ==================== First-save account prompt ====================
 * Value first, account second (Justin's call, 2026-10-31): the quiz
 * and the app stay fully open — no account wall anywhere. The FIRST
 * time a signed-out user saves something real (adds a watchlist stock
 * or a portfolio position), a bottom sheet offers a free Cloud Sync
 * account as a backup. Each trigger fires at most once per device,
 * ever: the localStorage flags in sr_acctprompt_v1 are LOCAL-ONLY and
 * deliberately NOT one of the Supabase synced keys.
 *
 * Detection is passive and cannot break a save: this block wraps
 * Storage.prototype.setItem (the same technique the sync layer uses),
 * calls the original first, and only then diffs the ticker sets of
 * sr_watchlist_v1 / sr_portfolio_v1 writes to spot a genuinely new
 * ticker. The sheet itself appears ~700ms after the save, once the
 * add has fully completed and rendered.
 *
 * Signed-in state is never guessed. detectSignedIn() returns true
 * (signed in), false (confidently signed out), or null (unknown) and
 * the prompt only shows on an explicit false: a Supabase session
 * token in localStorage (sb-<ref>-auth-token, written by the auth
 * library itself) or the sync section's signed-in panel both mean
 * signed in; an unreadable token or any ambiguity suppresses the
 * prompt — a missed pitch beats nagging a signed-in user. */
(function srAccountPrompt() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined' || typeof Storage === 'undefined') return;

  var FLAG_KEY = 'sr_acctprompt_v1';
  var WL_KEY_L = 'sr_watchlist_v1';
  var PF_KEY_L = 'sr_portfolio_v1';
  var sheetEl = null;
  var timer = null;

  function readFlags() {
    try {
      var v = JSON.parse(localStorage.getItem(FLAG_KEY) || '{}');
      return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    } catch (e) { return {}; }
  }
  function alreadyShown(kind) {
    try { return !!readFlags()[kind]; } catch (e) { return true; }
  }
  function markShown(kind) {
    try {
      var f = readFlags();
      f[kind] = 1;
      localStorage.setItem(FLAG_KEY, JSON.stringify(f));
    } catch (e) {}
  }

  function detectSignedIn() {
    try {
      var url = String(window.SR_SUPABASE_URL || '').trim();
      var anon = String(window.SR_SUPABASE_ANON_KEY || '').trim();
      if (!url || !anon) return null; // sync not configured: no account to pitch
      var section = document.getElementById('sync-section');
      if (!section || section.hidden) return null;
      var tokenUser = false;
      var tokenBad = false;
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (!k || k.indexOf('sb-') !== 0 || k.slice(-11) !== '-auth-token') continue;
          try {
            var parsed = JSON.parse(localStorage.getItem(k) || 'null');
            var sess = null;
            if (parsed && typeof parsed === 'object') {
              if (parsed.user) sess = parsed;
              else if (parsed.currentSession && parsed.currentSession.user) sess = parsed.currentSession;
              else if (parsed.session && parsed.session.user) sess = parsed.session;
            }
            if (sess && sess.user && (sess.user.id || sess.user.email)) tokenUser = true;
          } catch (e) { tokenBad = true; }
        }
      } catch (e) { return null; }
      if (tokenUser) return true;
      if (tokenBad) return null;
      var inn = document.getElementById('sync-signed-in');
      var out = document.getElementById('sync-signed-out');
      if (inn && !inn.hidden) return true;
      if (out && !out.hidden) return false;
      return null;
    } catch (e) { return null; }
  }

  function tickerSet(raw) {
    var set = {};
    try {
      var arr = JSON.parse(raw || '[]');
      if (Array.isArray(arr)) {
        arr.forEach(function (x) {
          if (x && x.ticker) set[String(x.ticker).toUpperCase()] = 1;
        });
      }
    } catch (e) {}
    return set;
  }

  function onSaveWrite(kind, beforeRaw, afterRaw) {
    try {
      if (alreadyShown(kind)) return;
      var before = tickerSet(beforeRaw);
      var after = tickerSet(afterRaw);
      var added = false;
      for (var t in after) { if (!before[t]) { added = true; break; } }
      if (added) schedule(kind);
    } catch (e) {}
  }

  function schedule(kind) {
    if (timer || sheetEl) return; // one prompt at a time, ever
    showRetries = 0;
    timer = setTimeout(function () {
      timer = null;
      try { tryShow(kind); } catch (e) {}
    }, 700);
  }

  function quizOpen() {
    try {
      var ov = document.getElementById('ob-overlay');
      if (ov && !ov.hidden) return true;
      /* The first-run picks/building overlay and the trial gate
       * (2026-11-28) are full-screen moments too: the grid seeds the
       * watchlist through addToWatchlist, which is exactly the save
       * this prompt watches — it must wait for the flow to finish,
       * not fire over the building overlay. */
      var fr = document.getElementById('fr-overlay');
      if (fr && !fr.hidden) return true;
      var tg = document.getElementById('tg-overlay');
      if (tg && !tg.hidden) return true;
      if (document.getElementById('tour-layer')) return true;
      return false;
    } catch (e) { return false; }
  }

  var showRetries = 0;
  function tryShow(kind) {
    if (sheetEl) return;
    if (alreadyShown(kind)) return;
    if (quizOpen()) {
      /* Never during the quiz or the first-run flow — but the
       * first-run seeding IS this prompt's trigger now, so retry a
       * few times instead of dropping the one allowed showing. */
      if (showRetries < 6) {
        showRetries++;
        setTimeout(function () { try { tryShow(kind); } catch (e) {} }, 4000);
      }
      return;
    }
    if (detectSignedIn() !== false) return; // signed in, or unsure: stay silent
    markShown(kind); // shown once = consumed, whatever they tap
    buildSheet();
  }

  function closeSheet() {
    try {
      if (sheetEl && sheetEl.parentNode) sheetEl.parentNode.removeChild(sheetEl);
    } catch (e) {}
    sheetEl = null;
  }

  function gotoSyncSignup() {
    try { if (typeof switchTab === 'function') switchTab('settings'); } catch (e) {}
    /* The scroll + focus land on a tick, once the Settings page is
     * the active tab and its layout is measurable. */
    setTimeout(function () {
      try {
        var sec = document.getElementById('sync-section');
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (e) {}
      setTimeout(function () {
        try {
          var em = document.getElementById('sync-email');
          if (em) em.focus();
        } catch (e) {}
      }, 400);
    }, 80);
  }

  function buildSheet() {
    var bg = document.createElement('div');
    bg.className = 'pf-sheet-bg';
    bg.innerHTML = '<div class="pf-sheet" role="dialog" aria-modal="true" aria-label="Back this up">' +
      '<h4>Back this up</h4>' +
      '<p class="ap-body">Create a free account and your watchlist, portfolio, and research sync to the cloud.</p>' +
      '<div class="pf-sheet-row" style="margin-top:12px">' +
      '<button type="button" class="btn-ghost" id="ap-notnow" style="flex:1">Not now</button>' +
      '<button type="button" class="pf-sh-save" id="ap-cta" style="flex:1">Create free account</button>' +
      '</div></div>';
    document.body.appendChild(bg);
    sheetEl = bg;
    var cta = bg.querySelector('#ap-cta');
    if (cta) cta.addEventListener('click', function (e) { if (e) e.stopPropagation(); closeSheet(); gotoSyncSignup(); });
    var nn = bg.querySelector('#ap-notnow');
    if (nn) nn.addEventListener('click', function () { closeSheet(); });
    bg.addEventListener('click', function (e) { if (e.target === bg) closeSheet(); });
  }

  /* Passive save observer: the original write always runs first and
   * its result is always returned; observation is fully guarded so a
   * failure here can never break a watchlist/portfolio save. Chains
   * cleanly with the sync layer's own setItem patch (install order
   * does not matter — each wrapper calls the previous one). */
  try {
    var origSetItem = Storage.prototype.setItem;
    if (!origSetItem.__srAcctPrompt) {
      var wrappedSetItem = function (k, v) {
        var watch = false;
        var before = null;
        try {
          watch = (this === localStorage) && (k === WL_KEY_L || k === PF_KEY_L);
          if (watch) { try { before = this.getItem(k); } catch (e) { before = null; } }
        } catch (e) { watch = false; }
        var out = origSetItem.apply(this, arguments);
        if (watch) {
          try { onSaveWrite(k === WL_KEY_L ? 'wl' : 'pf', before, v); } catch (e) {}
        }
        return out;
      };
      wrappedSetItem.__srAcctPrompt = true;
      Storage.prototype.setItem = wrappedSetItem;
    }
  } catch (e) {}
})();

/* ==================== Smart install prompt ====================
 * The app is distributed by link and runs fine in a browser, but the
 * full-screen Home Screen install is the experience we want people
 * living in. Installing differs by where the visitor opened the
 * link, so this sheet teaches the right move for THEIR situation:
 * a real one-tap Install on Android Chrome (captured
 * beforeinstallprompt), numbered Share-sheet steps in iOS Safari,
 * and "open in Safari first" guidance inside in-app browsers and
 * other iOS browsers, which cannot install at all.
 *
 * Timing follows the same value-first rule as the account prompt:
 * the automatic showing happens ONCE per device (flag
 * sr_installprompt_v1, LOCAL-ONLY, deliberately NOT a synced key),
 * shortly after the FIRST-run quiz is finished — the onboarding
 * block broadcasts 'sr-quiz-finished' with its mode, and only mode
 * 'auto' counts; replay finishes never re-trigger it. A permanent
 * manual route lives in Settings -> "Add to Home Screen". The sheet
 * never appears when the app is already installed (standalone) or
 * on desktop, and if another sheet (e.g. the account prompt) is up
 * when the moment comes it retries once, then stays silent.
 * Everything is guarded: a failure here must never affect the app. */
(function srInstallPrompt() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;

  var FLAG_KEY = 'sr_installprompt_v1';
  var sheetEl = null;
  var timer = null;
  var retries = 0;
  var deferredBIP = null;

  /* Chromium fires beforeinstallprompt once when the page becomes
   * installable; stash the event so the sheet's Install button can
   * trigger the real browser prompt later. */
  try {
    window.addEventListener('beforeinstallprompt', function (e) {
      try { e.preventDefault(); } catch (err) {}
      deferredBIP = e;
    });
    window.addEventListener('appinstalled', function () {
      deferredBIP = null;
      markShown();
      closeSheet();
    });
  } catch (e) {}

  function markShown() {
    try { localStorage.setItem(FLAG_KEY, '1'); } catch (e) {}
  }
  function alreadyShown() {
    try { return !!localStorage.getItem(FLAG_KEY); } catch (e) { return true; }
  }

  function isStandalone() {
    try {
      if (window.navigator && window.navigator.standalone === true) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) {}
    return false;
  }

  function ua() { try { return String(window.navigator.userAgent || ''); } catch (e) { return ''; } }
  function isIOS() {
    var u = ua();
    if (/iPhone|iPad|iPod/i.test(u)) return true;
    /* iPadOS 13+ sends a Macintosh UA; touch points give it away. */
    try { return /Macintosh/.test(u) && window.navigator.maxTouchPoints > 1; } catch (e) { return false; }
  }
  function isAndroid() { return /Android/i.test(ua()); }

  /* Real iOS Safari carries BOTH the Version/ and Safari/ tokens and
   * none of the markers other iOS browsers (CriOS, FxiOS, ...) or
   * in-app webviews (Instagram, FBAN/FBAV, TikTok, ...) add. Anything
   * else on iOS cannot install, so its guidance is "open in Safari"
   * — when in doubt, that is also the safe answer. */
  function iosVariant() {
    var u = ua();
    var other = /(CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser|Instagram|FBAN|FBAV|FB_IAB|FBIOS|TikTok|musical_ly|Snapchat|Pinterest|LinkedInApp|MicroMessenger|Twitter)/i.test(u);
    if (!other && /Version\//.test(u) && /Safari\//.test(u)) return 'ios-safari';
    return 'ios-open';
  }

  function detectVariant() {
    if (isStandalone()) return 'standalone';
    if (isAndroid()) return deferredBIP ? 'android-install' : 'android-steps';
    if (isIOS()) return iosVariant();
    return 'desktop';
  }

  function otherSheetOpen() {
    try { return !!document.querySelector('.pf-sheet-bg'); } catch (e) { return false; }
  }
  /* The first-run picks/building overlay and the trial gate
   * (2026-11-28) sit between the quiz finish and the app: the
   * install sheet must wait for them to close, not land on top. */
  var frRetries = 0;
  function firstRunOpen() {
    try {
      var fr = document.getElementById('fr-overlay');
      if (fr && !fr.hidden) return true;
      var tg = document.getElementById('tg-overlay');
      if (tg && !tg.hidden) return true;
      if (document.getElementById('tour-layer')) return true;
    } catch (e) {}
    return false;
  }
  function quizOpen() {
    try {
      var ov = document.getElementById('ob-overlay');
      return !!ov && !ov.hidden;
    } catch (e) { return false; }
  }

  var SHARE_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>';

  function stepsHtml(items) {
    var h = '<ol class="ip-steps">';
    for (var i = 0; i < items.length; i++) {
      h += '<li><span class="ip-num">' + (i + 1) + '</span><span>' + items[i] + '</span></li>';
    }
    return h + '</ol>';
  }

  function gotItRow() {
    return '<div class="pf-sheet-row" style="margin-top:12px"><button type="button" class="pf-sh-save" id="ip-ok" style="flex:1">Got it</button></div>';
  }

  function buildSheet(variant) {
    var inner;
    if (variant === 'android-install') {
      inner = '<div class="pf-sheet-row" style="margin-top:12px">' +
        '<button type="button" class="btn-ghost" id="ip-notnow" style="flex:1">Not now</button>' +
        '<button type="button" class="pf-sh-save" id="ip-install" style="flex:1">Install</button></div>';
    } else if (variant === 'android-steps') {
      inner = stepsHtml([
        'Tap <b>\u22ee</b> (the browser menu)',
        'Tap <b>\u201cAdd to Home screen\u201d</b> or <b>\u201cInstall app\u201d</b>',
        'Tap <b>Install</b> to confirm \u2014 the icon lands on your Home Screen.'
      ]) + gotItRow();
    } else if (variant === 'ios-safari') {
      inner = stepsHtml([
        'Tap the <b>•••</b> button in Safari\u2019s toolbar',
        'Tap <b>Share</b> ' + SHARE_SVG,
        'Tap <b>\u201cAdd to Home Screen\u201d</b>',
        'Tap <b>\u201cAdd\u201d</b> \u2014 the app icon lands on your Home Screen.'
      ]) + gotItRow();
    } else { /* ios-open */
      inner = '<p class="ap-body">You\u2019re viewing this inside another app\u2019s browser, where \u201cAdd to Home Screen\u201d isn\u2019t available. Open this page in Safari first:</p>' +
        stepsHtml([
          'Tap <b>\u22ef</b> or the <b>Share</b> button ' + SHARE_SVG,
          'Choose <b>\u201cOpen in Safari\u201d</b>',
          'Then <b>Share</b> \u2192 <b>Add to Home Screen</b>'
        ]) + gotItRow();
    }
    var bg = document.createElement('div');
    bg.className = 'pf-sheet-bg';
    bg.innerHTML = '<div class="pf-sheet" role="dialog" aria-modal="true" aria-label="Get the app on your Home Screen">' +
      '<div class="ip-head"><img class="ip-icon" src="icon-192.png" alt="" width="54" height="54">' +
      '<div><h4 style="margin:0">Get the app on your Home Screen</h4>' +
      '<p class="ap-body ip-benefit">One tap from your Home Screen, full-screen \u2014 no browser bars.</p></div></div>' +
      inner + '</div>';
    document.body.appendChild(bg);
    sheetEl = bg;
    var ok = bg.querySelector('#ip-ok');
    if (ok) ok.addEventListener('click', function () { closeSheet(); });
    var nn = bg.querySelector('#ip-notnow');
    if (nn) nn.addEventListener('click', function () { closeSheet(); });
    var inst = bg.querySelector('#ip-install');
    if (inst) inst.addEventListener('click', function () {
      var ev = deferredBIP;
      deferredBIP = null; /* a captured prompt can only be used once */
      closeSheet();
      if (!ev) return;
      try {
        var p = ev.prompt();
        if (p && p.then) p.then(function () {}, function () {});
        if (ev.userChoice && ev.userChoice.then) ev.userChoice.then(function () {}, function () {});
      } catch (e) {}
    });
    bg.addEventListener('click', function (e) { if (e.target === bg) closeSheet(); });
  }

  function closeSheet() {
    try {
      if (sheetEl && sheetEl.parentNode) sheetEl.parentNode.removeChild(sheetEl);
    } catch (e) {}
    sheetEl = null;
  }

  function openSheet() {
    if (sheetEl) return;
    var v = detectVariant();
    if (v === 'standalone' || v === 'desktop') return;
    buildSheet(v);
  }

  /* Automatic showing, at most once per device. If another sheet is
   * up when the moment comes, wait once and retry; if it is still
   * busy, stay silent \u2014 Settings keeps the manual route. */
  function tryAutoShow() {
    if (sheetEl) return;
    if (alreadyShown()) return;
    if (isStandalone() || detectVariant() === 'desktop') { markShown(); return; }
    if (quizOpen()) return;
    if (firstRunOpen()) {
      if (frRetries < 12) {
        frRetries++;
        timer = setTimeout(function () { timer = null; try { tryAutoShow(); } catch (e) {} }, 3000);
      }
      return;
    }
    if (otherSheetOpen()) {
      if (retries < 1) {
        retries++;
        timer = setTimeout(function () { timer = null; try { tryAutoShow(); } catch (e) {} }, 3500);
      }
      return;
    }
    markShown(); /* shown once = consumed, whatever they tap */
    openSheet();
  }

  try {
    window.addEventListener('sr-quiz-finished', function (e) {
      try {
        if (!e || !e.detail || e.detail.mode !== 'auto') return;
        if (timer || sheetEl) return;
        retries = 0;
        frRetries = 0;
        timer = setTimeout(function () {
          timer = null;
          try { tryAutoShow(); } catch (err) {}
        }, 2000);
      } catch (err) {}
    });
  } catch (e) {}

  /* Manual route: Settings -> Add to Home Screen. Hidden entirely
   * when the app is already installed (standalone), and on desktop
   * where there is nothing useful to show. */
  try {
    var item = document.getElementById('menu-install');
    if (item) {
      if (isStandalone() || (!isIOS() && !isAndroid())) {
        item.hidden = true;
      } else {
        item.addEventListener('click', function () {
          setTimeout(function () { try { openSheet(); } catch (err) {} }, 60);
        });
      }
    }
  } catch (e) {}
})();

/* ---- Usage counters (privacy-minimal) ------------------------------
 * Two of the tallies live on the landing page ('landing' fires
 * there). This module POSTs to the relay Worker's /stats-hit, which
 * keeps ONE integer per event type per America/New_York day — no
 * identity, no device info, nothing per-user ever leaves the phone.
 *   'open' — the app opened, ONCE per browser session (a
 *            sessionStorage flag, so reloads and in-app navigation
 *            don't double count; a fresh visit counts again).
 *   'quiz' — the 5% Quiz COMPLETED on a first run. The onboarding
 *            block broadcasts 'sr-quiz-finished' with its mode; only
 *            mode 'auto' counts — Settings replays never do.
 *   'q1' / 'q2' / 'final' — the quiz's three screens SHOWN on a
 *            first run (Adi onboarding-funnel audit, 2026-11-24).
 *            The onboarding block broadcasts 'sr-quiz-screen' as
 *            each displays; auto mode only, once per session each,
 *            same sessionStorage-flag pattern as 'open'.
 *   'cal1' / 'cal2' — the calibration screens SHOWN on a first
 *            run (Partain rebuild, 2026-12-02), broadcast as
 *            'sr-cal-screen' by the calibration module; once per
 *            session each, same pattern.
 *   'commit' — the commitment screen's pledge tap, broadcast as
 *            'sr-commit' by the first-run module; once per
 *            session, same pattern.
 *   'signup' — the mandatory account step COMPLETED on a first
 *            run (a session established), broadcast as 'sr-signup'
 *            by the first-run module (2026-12-05); once per
 *            session, same pattern.
 * Every call is fire-and-forget and fails silently: counting must
 * never affect the app. */
(function srUsageStats() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  var STATS_URL = 'https://api.mispricedstocks.app/stats-hit';
  function hit(type) {
    try {
      fetch(STATS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: type }),
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  }
  function hitOnce(type) {
    var key = 'sr_stat_' + type;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch (e) {}
    hit(type);
  }
  try {
    if (!sessionStorage.getItem('sr_stat_open')) {
      sessionStorage.setItem('sr_stat_open', '1');
      hit('open');
    }
  } catch (e) {}
  try {
    window.addEventListener('sr-quiz-finished', function (e) {
      try {
        if (e && e.detail && e.detail.mode === 'auto') hit('quiz');
      } catch (err) {}
    });
  } catch (e) {}
  try {
    window.addEventListener('sr-quiz-screen', function (e) {
      try {
        if (!e || !e.detail || e.detail.mode !== 'auto') return;
        var s = e.detail.screen;
        if (s === 'q1' || s === 'q2' || s === 'final') hitOnce(s);
      } catch (err) {}
    });
  } catch (e) {}
  try {
    window.addEventListener('sr-cal-screen', function (e) {
      try {
        if (!e || !e.detail || e.detail.mode !== 'auto') return;
        var s = e.detail.screen;
        if (s === 'cal1' || s === 'cal2') hitOnce(s);
      } catch (err) {}
    });
  } catch (e) {}
  try {
    window.addEventListener('sr-commit', function () {
      try { hitOnce('commit'); } catch (err) {}
    });
  } catch (e) {}
  try {
    window.addEventListener('sr-signup', function () {
      try { hitOnce('signup'); } catch (err) {}
    });
  } catch (e) {}
  /* Boot case: on a first launch the quiz can open BEFORE this
   * module loads (the welcome module's fallback path), so the
   * 'sr-quiz-screen' broadcast for the page on screen was missed.
   * The auto-mode overlay carries .ob-locked and the quiz stamps
   * its current page in data-ob-screen — count THAT page if it is
   * one of the measured ones (the session flag keeps this and the
   * listener from ever double-counting). The quiz now opens on
   * setup page 1, which is not a measured page, so an overlay
   * sitting there counts nothing. */
  try {
    var obEl = document.getElementById('ob-overlay');
    if (obEl && !obEl.hidden && obEl.classList.contains('ob-locked')) {
      var scr = obEl.getAttribute('data-ob-screen');
      if (scr === 'q1' || scr === 'q2' || scr === 'final') hitOnce(scr);
    }
  } catch (e) {}
})();

/* ==================== First-run stock picks + building moment ========
 * The Spotify move from the onboarding studies (2026-11-28): right
 * after a first-run (auto) quiz finish, a new user picks 3+ stocks
 * they own or follow from a logo grid instead of facing a blank
 * watchlist and a search box. Picks seed the watchlist through the
 * NORMAL add path (addToWatchlist), so cloud sync and the first-save
 * account prompt observe exactly the writes a manual add makes.
 * The account prompt defers while this overlay is up (see its
 * quizOpen guard) and the install prompt waits too, so the sheets
 * land after the flow, in their usual order.
 *
 * The building moment is the Purpose move, honest version: three
 * named stages over REAL work — fetchStock (the scorecard data
 * path) for every pick, then scoreStock/riskScore over what loaded,
 * then the flagsFor cliff/trap pass. Each stage displays at least
 * ~600ms so it can be read; the whole thing is hard-capped at ~6s
 * and proceeds with whatever loaded by then.
 *
 * Delivery: since the Partain rebuild (2026-12-02) the building
 * moment hands off to three more screens inside this overlay —
 * plan delivery ("Your starting plan" + goal echo + the honest
 * recap), proof (the day's real #1 scan pick), and commitment
 * (the pledge) — and only then lands on the seeded Watchlist
 * (entry 1 only — initApp's sr_entries_v1 / sr_start_v1 rules
 * govern later entries, untouched). Skippers walk proof +
 * commitment too, then their Top-10 landing. Since 2026-12-05
 * one more screen follows the commitment on both paths: the
 * MANDATORY account step (Justin's call — sign-up is required to
 * use the app), and the landings above happen only once a
 * session exists. A 'market' start
 * choice is still honored: the grid runs first, then the user
 * lands on Market with the watchlist seeded. Settings quiz
 * replays (mode 'replay') never show the grid and never re-seed.
 * State is one LOCAL-ONLY key, sr_firstrun_v1 — never synced
 * (kept out of SR_SYNC_DEFS). */
/* Shared document scroll lock (Justin's hard rule, 2026-11-28):
 * while onboarding surfaces are up, the page behind them is fully
 * scroll-locked — html + body overflow hidden, counted so holders
 * nest. Used by the first-run flow, the trial gate and the tour. */
(function srScrollLock() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  var n = 0, saved = null;
  window.srScrollLock = {
    lock: function () {
      if (n === 0) {
        var body = document.body;
        var y = 0;
        try { y = window.scrollY || window.pageYOffset || 0; } catch (e) {}
        saved = {
          html: document.documentElement.style.overflow || '',
          bodyOverflow: body ? (body.style.overflow || '') : '',
          position: body ? (body.style.position || '') : '',
          top: body ? (body.style.top || '') : '',
          left: body ? (body.style.left || '') : '',
          right: body ? (body.style.right || '') : '',
          width: body ? (body.style.width || '') : '',
          y: y
        };
        document.documentElement.style.overflow = 'hidden';
        if (body) {
          body.style.overflow = 'hidden';
          /* overflow:hidden alone still lets scrollTo move the
           * viewport in some browsers; pinning the body fixed at
           * the current offset removes the scrollable flow
           * entirely — no scroll, no rubber-band, no leaks. */
          body.style.position = 'fixed';
          body.style.top = (-y) + 'px';
          body.style.left = '0';
          body.style.right = '0';
          body.style.width = '100%';
        }
      }
      n++;
    },
    unlock: function () {
      if (n > 0) n--;
      if (n === 0 && saved) {
        var body = document.body;
        document.documentElement.style.overflow = saved.html;
        if (body) {
          body.style.overflow = saved.bodyOverflow;
          body.style.position = saved.position;
          body.style.top = saved.top;
          body.style.left = saved.left;
          body.style.right = saved.right;
          body.style.width = saved.width;
        }
        var y = saved.y;
        saved = null;
        try { window.scrollTo(0, y); } catch (e) {}
      }
    },
    count: function () { return n; }
  };
})();

(function srFirstRun() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;

  var KEY = 'sr_firstrun_v1';
  var overlay = document.getElementById('fr-overlay');
  var body = document.getElementById('fr-body');
  if (!overlay || !body) return;

  var PICKS = [
    ['AAPL', 'Apple'], ['MSFT', 'Microsoft'], ['NVDA', 'NVIDIA'], ['AMZN', 'Amazon'],
    ['GOOGL', 'Alphabet'], ['META', 'Meta'], ['TSLA', 'Tesla'], ['BRK.B', 'Berkshire Hathaway'],
    ['JPM', 'JPMorgan'], ['V', 'Visa'], ['MA', 'Mastercard'], ['COST', 'Costco'],
    ['WMT', 'Walmart'], ['HD', 'Home Depot'], ['NFLX', 'Netflix'], ['AMD', 'AMD'],
    ['AVGO', 'Broadcom'], ['LLY', 'Eli Lilly'], ['XOM', 'Exxon Mobil'], ['UNH', 'UnitedHealth'],
    ['PG', 'Procter & Gamble'], ['KO', 'Coca-Cola'], ['DIS', 'Disney'], ['NKE', 'Nike']
  ];
  var STAGES = ['Pulling the numbers\u2026', 'Scoring value & safety\u2026', 'Checking for cliffs\u2026'];
  var selected = {};
  var selCount = 0;
  var running = false;

  /* Partain rebuild (2026-12-02): after the building moment the
   * flow no longer lands cold — it walks plan delivery (step 2:
   * the picks reframed as "Your starting plan", echoing the
   * calibration goal, with the honest sunk-cost recap of step 5)
   * -> proof (step 4) -> commitment (step 3) -> the landing the
   * flow always had. Skippers walk proof -> commitment too, then
   * their unchanged Top-10 landing. */
  var GOAL_KEY = 'sr_goal_v1';
  /* Testimonial slot (step 4): EMPTY by design. Only a real,
   * permissioned testimonial may ever be placed here —
   * {quote: '...', name: '...', detail: '...'} — and the proof
   * screen renders the slot only when one exists. Never invent
   * one: no fabricated quotes, names, ratings or user counts
   * anywhere in this flow. */
  var TESTIMONIAL = null;
  var flowPicks = [];      /* picks of the current first run */
  var flowScored = {};     /* ticker -> overall score the building moment computed */
  var flowScoredCount = 0; /* picks the building moment really scored */
  var pendingSkip = false; /* the post-grid screens are serving a skipper */
  /* Mandatory account step (2026-12-05, Justin's call: "You have
   * to sign up to use the app now. No more soft push."): the
   * commitment tap no longer completes the flow — it lands on the
   * account screen, and only an established session completes it
   * (finishAccount -> completeFlow / completeSkip, unchanged).
   * Guest exit added 2026-12-06 (Justin's call — the link is going
   * out to testers and the hard gate blocks them): the account
   * screen also offers "Continue without an account", which
   * completes the flow as a guest (finishAsGuest). The choice is
   * remembered in sr_guest_v1 (LOCAL-ONLY, never synced). */
  var acctMode = 'signup'; /* 'signup' | 'signin' */
  var acctPoll = null;
  var acctDone = false;
  var GUEST_KEY = 'sr_guest_v1';
  function markGuest() {
    try { localStorage.setItem(GUEST_KEY, JSON.stringify({ ts: Date.now() })); } catch (e) {}
  }

  function readGoal() {
    try { var r = localStorage.getItem(GOAL_KEY); return r ? JSON.parse(r) : null; }
    catch (e) { return null; }
  }

  function readState() {
    try { var r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; }
    catch (e) { return null; }
  }
  function writeState(st) { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} }
  function startChoice() { try { return localStorage.getItem('sr_start_v1'); } catch (e) { return null; } }

  /* Document scroll lock (Justin's hard rule, 2026-11-28): while
   * a first-run surface is up, the page behind it cannot scroll
   * or rubber-band. Reference-counted on window.srScrollLock so
   * the pick grid, the trial gate and the spotlight tour can all
   * hold it without fighting; each module tracks its own hold. */
  var scrollHeld = false;
  function holdScroll() {
    if (scrollHeld) return;
    scrollHeld = true;
    try { window.srScrollLock.lock(); } catch (e) {}
  }
  function releaseScroll() {
    if (!scrollHeld) return;
    scrollHeld = false;
    try { window.srScrollLock.unlock(); } catch (e) {}
  }

  function updateCount() {
    var c = document.getElementById('fr-count');
    var btn = document.getElementById('fr-continue');
    if (btn) btn.disabled = selCount < 3;
    if (!c) return;
    if (selCount === 0) c.textContent = 'Tap the stocks you own or follow';
    else if (selCount < 3) c.innerHTML = '<b>' + selCount + ' picked</b> \u2014 pick ' + (3 - selCount) + ' more';
    else c.innerHTML = '<b>' + selCount + ' picked</b> \u2014 you\u2019re set';
  }

  function showGrid() {
    selected = {}; selCount = 0;
    var h = '<div class="fr-kicker">One quick step</div>' +
      '<h2 class="fr-h">Pick 3 or more stocks you own or follow.</h2>' +
      '<p class="fr-sub">We\u2019ll score them right now and build your first watchlist.</p>' +
      '<div class="fr-grid">';
    PICKS.forEach(function (p) {
      h += '<button type="button" class="fr-pick" data-pick="' + esc(p[0]) + '">' +
        '<span class="fr-check">\u2713</span>' + logoTile(p[0], 'lg') +
        '<span class="fr-t">' + esc(p[0]) + '</span><span class="fr-n">' + esc(p[1]) + '</span></button>';
    });
    h += '</div><div class="fr-foot">' +
      '<p class="fr-count" id="fr-count"></p>' +
      '<button type="button" class="btn-gold fr-continue" id="fr-continue" disabled>Score my stocks</button>' +
      '<button type="button" class="fr-skip" id="fr-skip">I don\u2019t own any stocks yet</button></div>';
    body.innerHTML = h;
    overlay.hidden = false;
    holdScroll();
    updateCount();
    body.querySelectorAll('.fr-pick').forEach(function (b) {
      b.addEventListener('click', function () {
        var t = b.getAttribute('data-pick');
        if (selected[t]) { delete selected[t]; selCount--; b.classList.remove('sel'); }
        else { selected[t] = 1; selCount++; b.classList.add('sel'); }
        updateCount();
      });
    });
    var cont = document.getElementById('fr-continue');
    if (cont) cont.addEventListener('click', seedAndBuild);
    var skip = document.getElementById('fr-skip');
    if (skip) skip.addEventListener('click', skipGrid);
  }

  function fireDone() {
    try {
      var ev;
      try { ev = new CustomEvent('sr-firstrun-done', { detail: {} }); }
      catch (e2) {
        ev = document.createEvent('Event');
        ev.initEvent('sr-firstrun-done', true, false);
        ev.detail = {};
      }
      window.dispatchEvent(ev);
    } catch (e) {}
  }

  function skipGrid() {
    /* Skippers walk the proof + commitment screens too (2026-12-02)
     * — the overlay stays up and the landing below happens only
     * when the flow completes (since 2026-12-05: after the
     * mandatory account step that follows the commitment). */
    pendingSkip = true;
    flowPicks = [];
    showProof();
  }

  function completeSkip() {
    writeState({ stage: 'done', skipped: 1, ts: Date.now() });
    overlay.hidden = true;
    releaseScroll();
    var choice = startChoice();
    try {
      if (choice === 'market') switchTab('market');
      /* Skipper early win (Justin's approval, 2026-11-29): "I
       * don't own any stocks yet" shouldn't deliver an empty first
       * screen. When the scan has rendered real picks, land on
       * the Watchlist view — the Top 10 scan card sits at its top
       * and switchTab resets the scroll, so the #1 pick's score
       * is on screen with no scrolling. If today's list hasn't
       * loaded yet, keep the previous landing behavior rather
       * than a card that only says "Preparing…". */
      else if (document.querySelector('#scan-card .scan-row')) switchTab('watchlist');
      else if (choice === 'top10') switchTab('watchlist');
    } catch (e) {}
    fireDone();
  }

  function seedAndBuild() {
    if (running || selCount < 3) return;
    running = true;
    pendingSkip = false;
    flowScored = {};
    flowScoredCount = 0;
    var picks = [];
    PICKS.forEach(function (p) { if (selected[p[0]]) picks.push(p[0]); });
    writeState({ stage: 'building', picks: picks, ts: Date.now() });
    /* Seed through the normal add path — same writes, same sync,
     * same first-save account prompt as a manual add. */
    picks.forEach(function (t) { try { addToWatchlist(t, null); } catch (e) {} });
    showBuilding(picks);
  }

  function showBuilding(picks) {
    var h = '<div class="fr-kicker">Building your watchlist</div>' +
      '<h2 class="fr-h">Scoring your ' + picks.length + ' stocks\u2026</h2>' +
      '<p class="fr-sub">Real numbers, pulled live \u2014 the same check the app runs on any stock.</p><div style="margin-top:6px">';
    STAGES.forEach(function (s, i) {
      h += '<div class="fr-stage" id="fr-stage-' + i + '"><span class="fr-dot">\u2713</span><span>' + s + '</span></div>';
    });
    h += '</div>';
    body.innerHTML = h;
    overlay.hidden = false;
    holdScroll();
    runBuild(picks);
  }

  function runBuild(picks) {
    var T0 = Date.now();
    var HARD = 6000, MIN_STAGE = 600;
    var fetched = {};
    var fetchDone = false;
    var jobs = picks.map(function (t) {
      return Promise.resolve()
        .then(function () { return fetchStock(t); })
        .then(function (d) { fetched[t] = d; }, function () { fetched[t] = null; });
    });
    Promise.all(jobs).then(function () {
      fetchDone = true;
      /* If the hard cap dismissed the overlay before slow fetches
       * landed, repaint the watchlist so the scores appear the
       * moment their data does. */
      if (finishedFlag) { try { renderWatchlist(true); } catch (e) {} }
    }, function () { fetchDone = true; });

    function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function elapsed() { return Date.now() - T0; }
    function setStage(i, cls) {
      var el = document.getElementById('fr-stage-' + i);
      if (el) el.className = 'fr-stage ' + cls;
    }
    /* Hold each stage on screen at least MIN_STAGE (readability),
     * but never let the staging push past the hard cap. */
    function stageGate(idx) {
      var remain = MIN_STAGE * (idx + 1) - elapsed();
      var cap = HARD - elapsed();
      return wait(Math.max(0, Math.min(remain, cap)));
    }
    (async function () {
      try {
        setStage(0, 'on');
        /* Stage 1's work is the fetches; give them room, but leave
         * time for stages 2-3 inside the cap. */
        while (!fetchDone && elapsed() < HARD - MIN_STAGE * 2) { await wait(120); }
        await stageGate(0);
        setStage(0, 'done');
        setStage(1, 'on');
        picks.forEach(function (t) {
          var d = fetched[t];
          if (d) { try { scoreStock(d); riskScore(d); } catch (e) {} }
        });
        await stageGate(1);
        setStage(1, 'done');
        setStage(2, 'on');
        picks.forEach(function (t) {
          var d = fetched[t];
          if (d) { try { flagsFor(d); } catch (e) {} }
        });
        await stageGate(2);
        setStage(2, 'done');
        /* Record what the building moment REALLY scored, with the
         * scorecard's own overallScore — the plan screen shows
         * these numbers and the recap counts only these. */
        flowScored = {};
        flowScoredCount = 0;
        picks.forEach(function (t) {
          var d = fetched[t];
          if (!d) return;
          try {
            var cc = overallCachedCagr(t, d.price);
            var v = overallScore(d, cc.cagr);
            if (isNum(v)) { flowScored[t] = v; flowScoredCount++; }
          } catch (e) {}
        });
        await wait(250);
      } catch (e) {}
      showPlan(picks);
    })();
  }

  /* ---- Plan delivery (Partain step 2 + the step-5 recap) ------
   * The building moment's output, reframed as the user's plan:
   * the header, a line echoing the calibration goal, the scored
   * picks, and a recap of what they have built — a recap line
   * appears ONLY when it is true for this user. "Your rule set"
   * is deliberately never claimed here: the commitment screen
   * comes later in the flow, so at this point it would be false. */
  function goalEcho() {
    var g = readGoal();
    if (!g || !g.goalText) return '';
    var t = String(g.goalText);
    return 'Built for: ' + t.charAt(0).toLowerCase() + t.slice(1);
  }

  function showPlan(picks) {
    flowPicks = picks.slice();
    pendingSkip = false;
    writeState({ stage: 'plan', picks: picks, ts: Date.now() });
    var echo = goalEcho();
    var h = '<div class="fr-kicker">Your plan</div>' +
      '<h2 class="fr-h">Your starting plan</h2>' +
      (echo ? '<p class="fr-sub">' + esc(echo) + '</p>' : '<p class="fr-sub">Your first watchlist, scored and ready.</p>');
    picks.forEach(function (t) {
      var name = t;
      PICKS.forEach(function (p) { if (p[0] === t) name = p[1]; });
      h += '<div class="fr-plan-pick">' + logoTile(t, 'lg') +
        '<span class="fr-plan-id"><span class="fr-plan-t">' + esc(t) + '</span>' +
        '<span class="fr-plan-n">' + esc(name) + '</span></span>' +
        (isNum(flowScored[t])
          ? '<span class="fr-plan-score"' + scanScoreStyle(flowScored[t]) + '>' + flowScored[t] + '</span>'
          : '<span class="fr-plan-score" style="color:var(--muted)">\u2014</span>') +
        '</div>';
    });
    var recap = '';
    if (flowScoredCount > 0) {
      recap += '<div class="fr-recap-line"><span class="fr-recap-dot">\u2713</span><span>' +
        flowScoredCount + (flowScoredCount === 1 ? ' stock' : ' stocks') + ' scored</span></div>';
    }
    var wlSaved = false;
    try { wlSaved = getWatchlist().length > 0; } catch (e) {}
    if (wlSaved) {
      recap += '<div class="fr-recap-line"><span class="fr-recap-dot">\u2713</span><span>Watchlist saved</span></div>';
    }
    if (recap) h += '<div class="fr-recap">' + recap + '</div>';
    h += '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" id="fr-plan-next">Continue</button></div>';
    body.innerHTML = h;
    overlay.hidden = false;
    holdScroll();
    var nx = document.getElementById('fr-plan-next');
    if (nx) nx.addEventListener('click', function () { showProof(); });
  }

  /* ---- Proof (Partain step 4) ----------------------------------
   * Proof-of-work instead of testimonials: the day's real #1 scan
   * pick, its score, a one-line reason built from its own scan
   * record, and how many stocks the scan covered — read from the
   * same state the Watchlist scan card renders, or, when a fresh
   * browser has no local scan state yet, fetched from the same
   * shared scan the card adopts (fetchProofShared below); never
   * invented either way. The shown scan is labeled with its real
   * day (proofDay). The testimonial slot below renders ONLY when
   * a real testimonial is placed in the TESTIMONIAL constant
   * above. */
  function proofData() {
    var ORDER = ['tot', 'spx', 'rut'];
    var best = null, bestIx = null, covered = 0, dayIso = null;
    function takeBest(results) {
      for (var i = 0; i < ORDER.length; i++) {
        var rows = results[ORDER[i]] || [];
        if (rows.length) { best = rows[0]; bestIx = ORDER[i]; return; }
      }
    }
    function takeCovered(scored) {
      var n = 0;
      for (var k in scored) { if (isNum(scored[k])) n += scored[k]; }
      return n;
    }
    try {
      var snap = scanGetChecked();
      if (snap && snap.results) {
        takeBest(snap.results);
        if (best && snap.date) dayIso = snap.date;
        if (snap.scored) covered = takeCovered(snap.scored);
      }
    } catch (e) {}
    if (!best || !covered) {
      try {
        var s = getScan();
        if (s) {
          if (!best && s.results) {
            takeBest(s.results);
            if (best) {
              /* The day the shown lists belong to: the shared
               * pass's own timestamp when they were adopted,
               * otherwise the scan state's day key. */
              if (s.sharedAsOf && !isNaN(Date.parse(s.sharedAsOf))) dayIso = pfKeyToISO(pfDkey(new Date(s.sharedAsOf)));
              else if (s.date) dayIso = s.date;
            }
          }
          if (!covered && s.idx) {
            var n2 = 0;
            SCAN_IDXS.forEach(function (ix) {
              var z = s.idx[ix.key];
              if (z && z.started !== false && isNum(z.scored)) n2 += z.scored;
            });
            if (n2) covered = n2;
          }
        }
      } catch (e) {}
    }
    if (!best) {
      /* Last resort: the rendered scan card's first row. Its date
       * is not recoverable here, so dayIso stays null and the
       * screen keeps its plain "today" wording for this path. */
      try {
        var row = document.querySelector('#scan-card .scan-row');
        if (row) {
          var tEl = row.querySelector('.scan-tline b');
          var scEl = row.querySelector('.scan-score');
          var nmEl = row.querySelector('.scan-nm');
          if (tEl && scEl) {
            best = { t: tEl.textContent, name: nmEl ? nmEl.textContent : '', score: parseInt(scEl.textContent, 10) };
            bestIx = 'tot';
          }
        }
      } catch (e) {}
    }
    return { pick: best, fromTot: bestIx === 'tot', covered: covered, dayIso: dayIso };
  }

  /* Date honesty for the proof screen (2026-12-06): the scan
   * being shown is the last COMPLETED one, which on weekends and
   * holidays is an earlier day's. When its day is not today, the
   * copy names that day instead of claiming "today" — poss is
   * the possessive used everywhere the old copy said "today's"
   * ("Friday's"), when is the count line's tail ("on Friday"). */
  function proofDay(dayIso) {
    if (!dayIso || dayIso === scanTodayKey()) {
      return { today: true, poss: 'today\u2019s', when: 'today' };
    }
    var wd = new Date(dayIso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long' });
    return { today: false, poss: wd + '\u2019s', when: 'on ' + wd };
  }

  /* The proof screen's fetch path (2026-12-06): proofData reads
   * only local state, which a fresh browser does not have yet —
   * the shared scan exists on the Worker long before the app's
   * own adoption writes it locally, so the screen went blank
   * ("still running") in exactly the first-run moment it exists
   * for. Fetch the same shared payloads the scan card adopts
   * (scanFetchShared), with a window wide enough for a weekend:
   * Friday's pass is the latest scan until the next trading day,
   * and it renders under Friday's name via proofDay. The pick is
   * never invented — a payload with no usable top list, or a
   * failed fetch, resolves null and the caller shows the honest
   * couldn't-load fallback. */
  function fetchProofShared() {
    var MAXAGE = 6 * 24 * 3600 * 1000;
    var ORDER = ['tot', 'spx', 'rut'];
    return Promise.all(ORDER.map(function (k) { return scanFetchShared(k, MAXAGE); }))
      .then(function (ps) {
        var best = null, bestIx = null, bestDay = null, covered = 0;
        ORDER.forEach(function (k, i) {
          var p = ps[i];
          if (!p) return;
          Object.keys(p.recs).forEach(function () { covered++; });
          if (!best && p.top.length) {
            best = p.top[0];
            bestIx = k;
            bestDay = pfKeyToISO(pfDkey(new Date(p.asOf)));
          }
        });
        if (!best) return null;
        return { pick: best, fromTot: bestIx === 'tot', covered: covered, dayIso: bestDay };
      })
      .catch(function () { return null; });
  }

  function proofReason(p, fromTot, day) {
    var poss = (day || proofDay(null)).poss;
    var r = fromTot
      ? 'The top score in ' + poss + ' scan \u2014 Value and Safety, with the math shown.'
      : 'The top score in its index in ' + poss + ' scan \u2014 Value and Safety, with the math shown.';
    if (p && isNum(p.cagr)) {
      r += ' Projected growth ' + (p.cagr >= 0 ? '+' : '') + Math.round(p.cagr) + '%/yr.';
    }
    return r;
  }

  /* Adi tip 3 (2026-12-05): a question that changes nothing is
   * decoration — so the proof screen's framing line keys off the
   * Cal 1 goal: the SAME real pick, its score and its reason
   * untouched, framed for why this user came. No goal on file ->
   * no line, and the screen keeps its generic headline framing. */
  function proofFrame(day) {
    var g = readGoal();
    if (!g || !g.goal) return '';
    var poss = (day || proofDay(null)).poss;
    var F = {
      'grow': 'You came to grow your savings \u2014 so start with the strongest scores: this is the highest-scored stock in ' + poss + ' scan.',
      'stop-guessing': 'No tips, no guessing \u2014 this is the stock ' + poss + ' scan scored highest on the numbers alone.',
      'check-own': 'This is the check you\u2019ll run on your own stocks \u2014 ' + poss + ' scan put this one on top.',
      'learn': 'Watch a score happen for real \u2014 this is the highest-scored stock from ' + poss + ' scan, with the math shown.'
    };
    return F[g.goal] || '';
  }

  function proofTestimonialHtml() {
    if (TESTIMONIAL && TESTIMONIAL.quote && TESTIMONIAL.name) {
      return '<figure class="fr-testimonial"><blockquote>\u201c' + esc(TESTIMONIAL.quote) + '\u201d</blockquote>' +
        '<figcaption>' + esc(TESTIMONIAL.name) + (TESTIMONIAL.detail ? ' \u2014 ' + esc(TESTIMONIAL.detail) : '') + '</figcaption></figure>';
    }
    return '';
  }

  function paintProof(inner) {
    body.innerHTML = '<div class="fr-kicker">Proof, not promises</div>' + inner +
      proofTestimonialHtml() +
      '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" id="fr-proof-next">Continue</button></div>';
    overlay.hidden = false;
    holdScroll();
    var nx = document.getElementById('fr-proof-next');
    if (nx) nx.addEventListener('click', function () { showCommitment(); });
  }

  function renderProof(d) {
    var p = d.pick;
    var day = proofDay(d.dayIso);
    var h = '<h2 class="fr-h">Scored from ' + day.poss + ' real scan</h2>';
    var frame = proofFrame(day);
    if (frame) h += '<p class="fr-proof-frame">' + esc(frame) + '</p>';
    h += '<div class="fr-proof-pick"><div class="fr-proof-t">' + esc(p.t) + '</div>' +
      (p.name ? '<div class="fr-proof-n">' + esc(p.name) + '</div>' : '') +
      '<div class="fr-proof-score"' + (isNum(p.score) ? scanScoreStyle(p.score) : '') + '>' +
      (isNum(p.score) ? p.score : '\u2014') + '</div></div>' +
      '<p class="fr-proof-reason">' + esc(proofReason(p, d.fromTot, day)) + '</p>' +
      (d.covered ? '<p class="fr-proof-count">From a scan of ' + d.covered.toLocaleString('en-US') + ' stocks ' + day.when + '</p>' : '');
    paintProof(h);
  }

  function showProof() {
    writeState({ stage: 'proof', ts: Date.now() });
    var d = proofData();
    if (d.pick) { renderProof(d); return; }
    /* No local scan state yet (the fresh-browser case): fetch
     * the shared scan instead of declaring it "still running".
     * The loading line carries an id — if the user has already
     * continued past this screen when the fetch lands, the id is
     * gone from the DOM and the late render is dropped. Only a
     * genuinely failed fetch earns the fallback, and its copy
     * says the scan couldn't be loaded, never that one is
     * running. */
    paintProof('<p class="fr-sub" id="fr-proof-loading">Loading the latest scan\u2026</p>');
    fetchProofShared().then(function (fd) {
      if (!document.getElementById('fr-proof-loading')) return;
      if (fd && fd.pick) { renderProof(fd); return; }
      paintProof('<p class="fr-sub">The latest scan couldn\u2019t be loaded \u2014 your Top 10 will be waiting on your Watchlist.</p>');
    });
  }

  /* ---- Commitment (Partain step 3) ------------------------------
   * One pledge, tied to why they came, and one gold button. The
   * tap is the commitment: it marks the rule in sr_goal_v1 and
   * broadcasts 'sr-commit' for the usage tally. Notifications are
   * NOT fake-prompted: a "Turn on alerts" action appears only
   * where the existing alerts plumbing can genuinely run — the
   * installed app with a signed-in account (the daily check is
   * keyed by account id) — and it drives that plumbing's own
   * toggle handler. Everywhere else it is omitted, silently; the
   * opt-in still lives in Settings -> Alerts. */
  function showCommitment() {
    writeState({ stage: 'commit', ts: Date.now() });
    /* Adi tip 3 (2026-12-05): the Cal 2 answer stops being
     * decorative here — the user's own words are shown back as
     * the problem the pledge answers, directly above it. Their
     * exact selected option text, quoted; no answer on file
     * (edge paths) -> the line is omitted, silently. */
    var g0 = readGoal();
    var said = (g0 && g0.whyText)
      ? '<p class="fr-said">You said: \u201C' + esc(String(g0.whyText)) + '\u201D</p>'
      : '';
    var h = '<div class="fr-kicker">Your rule</div>' + said +
      '<p class="fr-pledge">Before I buy a stock, I\u2019ll check its score first.</p>' +
      '<p class="fr-sub" style="text-align:center">One check, every time \u2014 that\u2019s the whole habit Mispriced is built around.</p>';
    var canAlerts = false;
    try {
      var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
      var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
      canAlerts = !!(standalone && uid && document.getElementById('alerts-toggle'));
    } catch (e) {}
    if (canAlerts) {
      h += '<button type="button" class="fr-skip" id="fr-alerts">Turn on alerts</button>';
    }
    h += '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" id="fr-commit-btn">That\u2019s my rule</button></div>';
    body.innerHTML = h;
    overlay.hidden = false;
    holdScroll();
    var ab = document.getElementById('fr-alerts');
    if (ab) ab.addEventListener('click', function () {
      try { document.getElementById('alerts-toggle').click(); } catch (e) {}
      ab.textContent = 'Alerts setup started \u2014 finish any prompt that appears';
      ab.disabled = true;
    });
    var cb = document.getElementById('fr-commit-btn');
    if (cb) cb.addEventListener('click', function () {
      try {
        var g = readGoal() || {};
        g.rule = 1;
        g.ruleTs = Date.now();
        localStorage.setItem(GOAL_KEY, JSON.stringify(g));
      } catch (e) {}
      try {
        var ev;
        try { ev = new CustomEvent('sr-commit', { detail: {} }); }
        catch (e2) { ev = document.createEvent('Event'); ev.initEvent('sr-commit', true, false); }
        window.dispatchEvent(ev);
      } catch (e) {}
      /* The pledge used to complete the flow; since 2026-12-05 it
       * hands off to the mandatory account step, and the flow
       * completes only when a session exists (finishAccount). */
      showAccount();
    });
  }

  /* ---- Mandatory account step (2026-12-05) ---------------------
   * The final first-run screen, after the commitment, on BOTH
   * paths (pickers and skippers). HARD GATE (2026-12-05): there
   * was no skip, no dismiss and no other exit — the overlay
   * stayed up until a session existed, and the flow's own
   * completions (completeFlow / completeSkip) ran only from
   * finishAccount. GUEST EXIT (2026-12-06, Justin's explicit
   * override — testers are being sent the link): the form now
   * also carries a quiet "Continue without an account" button;
   * finishAsGuest runs the same completions with no session, no
   * 'sr-signup' and no sync, and marks the device a guest in
   * sr_guest_v1 so the gate never re-blocks it.
   * The form is this module's own rendering, but every auth call
   * goes through window.srAuth — the sync module's client, its
   * afterSignIn funnel (beta claim, Pro refresh, reconcile) and
   * its OAuth feature-detection (the project's own auth settings
   * decide whether the Google / Apple buttons exist, exactly as
   * in Settings). Email sign-up with Confirm email ON returns no
   * session: the screen swaps to its check-your-email state and
   * the session poll below finishes the flow the moment a session
   * appears — the confirmation link landing back in the app, an
   * OAuth return, or a sign-in in another tab all land in the
   * same poll. The stage is persisted ('account', with the
   * skipper flag) so closing the app mid-step re-presents this
   * screen on the next open instead of waving the user through;
   * devices whose first run already finished (stage 'done', or
   * no account stage at all) never see it — see the resume check
   * at the bottom of this module. */
  var GOOGLE_SVG = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"/><path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"/><path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"/><path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"/></svg>';
  var APPLE_SVG = '<svg viewBox="0 0 384 512" aria-hidden="true"><path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z"/></svg>';

  function acctStatus(msg, isErr) {
    var el = document.getElementById('fr-acct-status');
    if (!el) return;
    el.className = 'status fr-acct-status' + (isErr ? ' err' : '');
    el.textContent = msg || '';
  }

  function showAccount() {
    writeState({ stage: 'account', skipped: pendingSkip ? 1 : 0, picks: flowPicks, ts: Date.now() });
    renderAccountForm();
    startAcctPoll();
  }

  function renderAccountForm() {
    var signingIn = acctMode === 'signin';
    var h = '<div class="fr-kicker">Last step</div>' +
      '<h2 class="fr-h">Your plan is built. Your account keeps it.</h2>' +
      '<p class="fr-sub">' + (signingIn
        ? 'Sign in to pick up your plan and start using Mispriced.'
        : 'Create your free account to keep your watchlist, scores and plan — and to start using Mispriced.') + '</p>' +
      '<div id="fr-acct-oauth" hidden>' +
      '<button type="button" class="btn-oauth btn-google" id="fr-acct-google" hidden>' + GOOGLE_SVG + ' Continue with Google</button>' +
      '<button type="button" class="btn-oauth btn-apple" id="fr-acct-apple" hidden>' + APPLE_SVG + ' Continue with Apple</button>' +
      '<div class="oauth-or" aria-hidden="true"><span>or</span></div></div>' +
      '<label>Email<input id="fr-acct-email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="you@example.com"></label>' +
      '<label>Password<input id="fr-acct-password" type="password" autocomplete="' + (signingIn ? 'current-password' : 'new-password') + '" autocapitalize="none" autocorrect="off" placeholder="Password"></label>' +
      '<div class="status fr-acct-status" id="fr-acct-status" role="status"></div>' +
      '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" id="fr-acct-submit">' +
      (signingIn ? 'Sign in' : 'Create account') + '</button>' +
      '<button type="button" class="fr-acct-toggle" id="fr-acct-toggle">' +
      (signingIn ? 'New to Mispriced? Create an account' : 'I already have an account') + '</button>' +
      '<button type="button" class="fr-acct-toggle" id="fr-acct-guest">Continue without an account</button></div>';
    body.innerHTML = h;
    overlay.hidden = false;
    holdScroll();
    paintAcctOAuth();
    try {
      if (window.srAuth && typeof window.srAuth.onProviders === 'function') {
        window.srAuth.onProviders(function () { paintAcctOAuth(); });
      }
    } catch (e) {}
    var gb = document.getElementById('fr-acct-google');
    if (gb) gb.addEventListener('click', function () { acctOAuth('google'); });
    var ab = document.getElementById('fr-acct-apple');
    if (ab) ab.addEventListener('click', function () { acctOAuth('apple'); });
    var sb = document.getElementById('fr-acct-submit');
    if (sb) sb.addEventListener('click', acctSubmit);
    var tg = document.getElementById('fr-acct-toggle');
    if (tg) tg.addEventListener('click', function () {
      acctMode = (acctMode === 'signup') ? 'signin' : 'signup';
      renderAccountForm();
    });
    var gs = document.getElementById('fr-acct-guest');
    if (gs) gs.addEventListener('click', finishAsGuest);
  }

  function paintAcctOAuth() {
    try {
      if (!window.srAuth || typeof window.srAuth.providers !== 'function') return;
      var p = window.srAuth.providers();
      var wrap = document.getElementById('fr-acct-oauth');
      if (!wrap) return;
      var g = document.getElementById('fr-acct-google');
      var a = document.getElementById('fr-acct-apple');
      var any = false;
      if (g) { g.hidden = !(p && p.google); if (!g.hidden) any = true; }
      if (a) { a.hidden = !(p && p.apple); if (!a.hidden) any = true; }
      wrap.hidden = !any;
    } catch (e) {}
  }

  function acctOAuth(provider) {
    if (!window.srAuth || typeof window.srAuth.oauth !== 'function') {
      acctStatus('Sign-in is unavailable right now — check your connection and try again.', true);
      return;
    }
    acctStatus('Taking you to ' + (provider === 'google' ? 'Google' : 'Apple') + ' to sign in…');
    try {
      window.srAuth.oauth(provider).then(function (r) {
        /* Success means the browser is leaving for the provider;
         * only a failure comes back as a settled result. */
        if (r && !r.ok) {
          acctStatus('Sign-in failed: ' + (r.error && r.error.message ? r.error.message : 'unknown error'), true);
        }
      }).catch(function (e) {
        acctStatus('Sign-in failed: ' + (e && e.message ? e.message : 'unknown error'), true);
      });
    } catch (e) {
      acctStatus('Sign-in failed: ' + (e && e.message ? e.message : 'unknown error'), true);
    }
  }

  async function acctSubmit() {
    var emEl = document.getElementById('fr-acct-email');
    var pwEl = document.getElementById('fr-acct-password');
    var email = emEl ? String(emEl.value || '').trim() : '';
    var password = pwEl ? String(pwEl.value || '') : '';
    if (!email || !password) {
      acctStatus(acctMode === 'signin' ? 'Enter your email and password first.' : 'Enter an email and a password first.', true);
      return;
    }
    if (!window.srAuth) {
      acctStatus('Sign-in is unavailable right now — check your connection and try again.', true);
      return;
    }
    var btn = document.getElementById('fr-acct-submit');
    if (btn) btn.disabled = true;
    try {
      if (acctMode === 'signin') {
        acctStatus('Signing in…');
        await window.srAuth.signIn(email, password);
        finishAccount();
      } else {
        acctStatus('Creating your account…');
        var d = await window.srAuth.signUp(email, password);
        if (d && d.session) {
          /* Autoconfirm projects only; production has Confirm
           * email ON and takes the pending branch below. */
          finishAccount();
        } else {
          showAcctPending(email);
        }
      }
    } catch (e) {
      if (btn) btn.disabled = false;
      acctStatus((acctMode === 'signin' ? 'Sign-in failed: ' : 'Sign-up failed: ') +
        (e && e.message ? e.message : 'unknown error'), true);
    }
  }

  /* Check-your-email state (Confirm email ON): the account exists
   * but there is no session yet, so the gate stays up. The poll
   * keeps running — when the confirmation lands (the link opens
   * the app, a session is restored) finishAccount fires on its
   * own; the copy says exactly that. */
  function showAcctPending(email) {
    var h = '<div class="fr-kicker">Almost there</div>' +
      '<h2 class="fr-h">Check your email</h2>' +
      '<p class="fr-sub">We sent a confirmation link to <b>' + esc(email) + '</b>. ' +
      'Tap it, then come back here — this screen finishes on its own once you\u2019re confirmed.</p>' +
      '<div class="status fr-acct-status" id="fr-acct-status" role="status"></div>' +
      '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" id="fr-acct-resend">Resend the email</button>' +
      '<button type="button" class="fr-acct-toggle" id="fr-acct-change">Use a different email</button></div>';
    body.innerHTML = h;
    overlay.hidden = false;
    holdScroll();
    var rb = document.getElementById('fr-acct-resend');
    if (rb) rb.addEventListener('click', async function () {
      rb.disabled = true;
      try {
        await window.srAuth.resend(email);
        acctStatus('Sent again — check your inbox (and spam, just in case).');
      } catch (e) {
        acctStatus('Could not resend: ' + (e && e.message ? e.message : 'unknown error'), true);
      }
      rb.disabled = false;
    });
    var ch = document.getElementById('fr-acct-change');
    if (ch) ch.addEventListener('click', function () { renderAccountForm(); });
  }

  function stopAcctPoll() {
    if (acctPoll) { clearInterval(acctPoll); acctPoll = null; }
  }
  function acctPollOnce() {
    if (acctDone || overlay.hidden) { stopAcctPoll(); return; }
    try {
      if (window.srSyncUserId && window.srSyncUserId()) { finishAccount(); return; }
    } catch (e) {}
    try {
      if (window.srAuth && typeof window.srAuth.session === 'function') {
        window.srAuth.session().then(function (s) { if (s) finishAccount(); }).catch(function () {});
      }
    } catch (e) {}
  }
  function startAcctPoll() {
    stopAcctPoll();
    setTimeout(acctPollOnce, 300);
    acctPoll = setInterval(acctPollOnce, 1200);
  }

  function fireSignup() {
    try {
      var ev;
      try { ev = new CustomEvent('sr-signup', { detail: {} }); }
      catch (e2) { ev = document.createEvent('Event'); ev.initEvent('sr-signup', true, false); }
      window.dispatchEvent(ev);
    } catch (e) {}
  }

  /* The ONLY exit from the account step: a session exists. Runs
   * the completion the flow always had — the pickers' delivery or
   * the skippers' Top-10 landing — which fires 'sr-firstrun-done'
   * and starts the tour. */
  function finishAccount() {
    if (acctDone) return;
    acctDone = true;
    stopAcctPoll();
    fireSignup();
    if (pendingSkip) completeSkip(); else completeFlow();
  }

  /* The guest exit (2026-12-06): completes the flow exactly like
   * finishAccount, minus everything account-bound. Deliberately
   * NO fireSignup — no beta claim, no Pro refresh: a guest is a
   * regular-tier user with no session, so the written outputs
   * stay Pro-gated and the Worker's account-token routes stay
   * closed, exactly as for any signed-out user. No sync either:
   * the sync layer only pushes for a signed-in user, so a
   * guest's data lives on-device in localStorage. The completion
   * writes stage 'done', so a returning guest is never re-gated;
   * sr_guest_v1 remembers the choice and Settings -> Account
   * offers the sign-in that converts them later (the standard
   * afterSignIn reconcile then carries their on-device data into
   * the account, same as any fresh sign-up). */
  function finishAsGuest() {
    if (acctDone) return;
    acctDone = true;
    stopAcctPoll();
    markGuest();
    if (pendingSkip) completeSkip(); else completeFlow();
  }

  var finishedFlag = false;
  function completeFlow() {
    writeState({ stage: 'done', ts: Date.now() });
    overlay.hidden = true;
    releaseScroll();
    running = false;
    finishedFlag = true;
    /* Delivery: land on the seeded Watchlist with scores visible
     * (fetchStock warmed the scorecard cache the rows read). A
     * 'market' start choice still lands on Market, watchlist
     * seeded — every other choice delivers here. */
    try {
      if (startChoice() === 'market') switchTab('market');
      else switchTab('watchlist');
    } catch (e) {}
    try { renderWatchlist(true); } catch (e) {}
    fireDone();
  }

  try {
    window.addEventListener('sr-quiz-finished', function (e) {
      try {
        if (!e || !e.detail || e.detail.mode !== 'auto') return;
        var st = readState();
        if (st && st.stage === 'done') return;
        writeState({ stage: 'grid', ts: Date.now() });
        showGrid();
      } catch (err) {}
    });
  } catch (e) {}

  /* Account-step resume (2026-12-05): a device that reached the
   * account step but never finished it — the app was closed on
   * the form, on the check-your-email state, or on the way back
   * from an OAuth provider — re-presents the step on this open.
   * sr_onboard_v1 is already set by then (the quiz set it), so
   * nothing else in the boot path would stop the user at the
   * gate; this check is what makes the gate hold across opens.
   * If the returning load already carries a session (the email
   * confirmation link and the OAuth return both land this way),
   * the account screen's poll sees it within a beat and finishes
   * the flow — form flash and all — into the tour. Devices with
   * any other stage (mid-flow, 'done', or no first-run state at
   * all — every legacy user) are untouched: nobody who already
   * completed onboarding is ever re-gated. */
  try {
    var rst = readState();
    if (rst && rst.stage === 'account') {
      pendingSkip = !!rst.skipped;
      if (rst.picks && rst.picks.length) flowPicks = rst.picks.slice();
      showAccount();
    }
  } catch (e) {}

  /* Test hook (harness only; harmless in production). */
  window.srFirstRunState = readState;
})();

/* ==================== Paid-launch trial gate =======================
 * The Purpose paywall sequence from the onboarding plan (2026-11-28):
 * outcome -> trial-as-fairness -> reminder promise -> how-it-works
 * timeline (with the REAL charge date) -> price. Annual is the
 * recommended default; monthly is the demoted alternative.
 *
 * There is NO Stripe account yet and billing does not exist: the
 * "Start for $0.00" CTA records the trial intent — locally in
 * sr_trial_v1 (LOCAL-ONLY, never synced) and, when signed in, on
 * the Worker (POST /trial-start, keyed by the account id) — and
 * ends at a "billing opens at launch" confirmation. Nothing is
 * charged, ever, from this flow today.
 *
 * The whole gate sits behind the Worker-served launch flag
 * (GET /launch-config -> {paidLaunch}, default OFF on any failure,
 * cached 6h in sr_launchcfg_v1). With the flag OFF the sequence is
 * reachable ONLY from Settings -> "Paid launch — preview the trial
 * flow", clearly badged as a preview, and declining (or finishing)
 * never blocks anything. With the flag ON it auto-shows once after
 * the deep win (first saved projection), re-asks at Pro-locked
 * surfaces after a decline, and a decline buys 7 quiet days.
 * Trial-sheet views and starts are tallied as 'trialview' /
 * 'trialstart' stats (non-preview opens only). */
(function srTrialGate() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;

  var RELAY = 'https://api.mispricedstocks.app';
  var TRIAL_KEY = 'sr_trial_v1';
  var CFG_KEY = 'sr_launchcfg_v1';
  var DAY = 24 * 3600 * 1000;
  var overlay = document.getElementById('tg-overlay');
  var body = document.getElementById('tg-body');
  if (!overlay || !body) return;

  /* Single tier (2026-12-02): the offer is Pro only — the Base
   * tier was dropped from the price screen, so there is exactly
   * one plan and state.plan stays 'pro' end to end. The trial
   * record and the Worker /trial-start post are unchanged. */
  var PLANS = {
    pro: { name: 'Pro', monthly: 14.99, annual: 119.99,
      blurb: 'The SWOT Deep Dive, earnings-call summaries, and filing summaries.' }
  };
  var state = { screen: 0, plan: 'pro', cycle: 'annual', preview: false };
  var launchOn = false;
  var autoChecked = false;

  function readTrial() { try { return lsGet(TRIAL_KEY, null); } catch (e) { return null; } }
  function writeTrial(st) { try { lsSet(TRIAL_KEY, st); } catch (e) {} }
  function hit(type) {
    try {
      fetch(RELAY + '/stats-hit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: type }), keepalive: true
      }).catch(function () {});
    } catch (e) {}
  }
  function fmtDate(ts) {
    try { return new Date(ts).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); }
    catch (e) { return ''; }
  }
  function money(v) { return '$' + v.toFixed(2); }
  function chargeTs() { return Date.now() + 7 * DAY; }

  /* The quiz's compounding curves, recomputed with its own formula
   * and geometry (the quiz block is self-contained; this is the
   * same visual restated, not a copy of its DOM). */
  function fv(rate, t) { return 6000 * ((Math.pow(1 + rate, t) - 1) / rate); }
  function curvePath(rate, yMax) {
    var X0 = 6, X1 = 354, YTOP = 20, YBASE = 196, d = '';
    for (var t = 0; t <= 40; t++) {
      var x = X0 + (X1 - X0) * (t / 40);
      var y = YBASE - (YBASE - YTOP) * (fv(rate, t) / yMax);
      d += (t === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    return d;
  }
  function chartSvg() {
    var yMax = fv(0.20, 40);
    return '<svg viewBox="0 0 360 220" role="img" aria-label="Chart of a $500 monthly investment compounding over 40 years" style="width:100%;height:auto;display:block">' +
      '<path d="' + curvePath(0.10, yMax) + '" fill="none" stroke="var(--muted)" stroke-width="2.4"/>' +
      '<path d="' + curvePath(0.15, yMax) + '" fill="none" stroke="var(--gold)" stroke-width="2.6"/>' +
      '<path d="' + curvePath(0.20, yMax) + '" fill="none" stroke="var(--neon-up)" stroke-width="2.4"/></svg>' +
      '<div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--muted);padding:2px 2px 6px">' +
      '<span>10%/yr \u2192 $2.66M</span><span style="color:var(--gold-deep);font-weight:700">15%/yr \u2192 $10.67M</span><span>20%/yr \u2192 $44.06M</span></div>';
  }

  function head(kicker, closeable) {
    return '<div style="display:flex;align-items:flex-start;justify-content:space-between">' +
      '<div class="fr-kicker">' + kicker + '</div>' +
      (closeable ? '<button type="button" class="tg-close" data-tg="close" aria-label="Not now">\u2715</button>' : '') + '</div>' +
      (state.preview ? '<div class="tg-preview">Preview \u2014 the paid launch isn\u2019t live yet. Nothing here charges or blocks the app.</div>' : '');
  }
  function foot(label) {
    return '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" data-tg="next">' + label + '</button></div>';
  }

  function render() {
    var h = '';
    var wlCount = 0;
    try { wlCount = getWatchlist().length; } catch (e) {}
    if (state.screen === 0) {
      h = head('Why Mispriced', true) +
        '<h2 class="fr-h">5% more a year = $8.02 million more.</h2>' +
        '<div class="tg-chart-card">' + chartSvg() + '</div>' +
        '<p class="fr-sub">Same $500 a month, same 40 years. The only difference is knowing what to buy \u2014 and what not to buy. That\u2019s the check Mispriced runs on every stock.' +
        (wlCount ? ' Your ' + wlCount + ' stocks are already scored and waiting in your watchlist.' : '') + '</p>' +
        foot('Continue');
    } else if (state.screen === 1) {
      h = head('Your free trial', true) +
        '<h2 class="fr-h tg-center">Try everything free for 7 days.</h2>' +
        '<p class="fr-sub tg-center">Full access from minute one \u2014 every score, scan and projection. No card today.</p>' +
        foot('Continue');
    } else if (state.screen === 2) {
      h = head('No surprises', true) +
        '<div class="tg-big"><svg viewBox="0 0 24 24" width="54" height="54" fill="none" stroke="var(--gold-deep)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/></svg></div>' +
        '<h2 class="fr-h tg-center">We\u2019ll email you before your trial ends.</h2>' +
        '<p class="fr-sub tg-center">On day 5 \u2014 two days before your first charge \u2014 so it never sneaks up on you.</p>' +
        foot('Continue');
    } else if (state.screen === 3) {
      var cd = fmtDate(chargeTs());
      var gd = fmtDate(chargeTs() + 30 * DAY);
      h = head('How it works', true) +
        '<h2 class="fr-h">How your 7-day free trial works</h2>' +
        '<div class="tg-tl">' +
        '<div class="tg-tl-row"><div class="tg-tl-ico"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></div><div><div class="tg-tl-t">Today \u2014 your trial starts</div><div class="tg-tl-d">Full access unlocks: every score, scan, projection and Pro analysis.</div></div></div>' +
        '<div class="tg-tl-row"><div class="tg-tl-ico"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/></svg></div><div><div class="tg-tl-t">Day 5 \u2014 a reminder lands</div><div class="tg-tl-d">We\u2019ll email you before your trial ends.</div></div></div>' +
        '<div class="tg-tl-row"><div class="tg-tl-ico"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2 5.9 20.6l1.4-6.8L2.2 9.1l6.9-.8z"/></svg></div><div><div class="tg-tl-t">' + esc(cd) + ' \u2014 first charge</div><div class="tg-tl-d">You\u2019ll be charged on ' + esc(cd) + ' unless you cancel before then.</div></div></div>' +
        '<div class="tg-tl-row"><div class="tg-tl-ico"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10z"/></svg></div><div><div class="tg-tl-t">' + esc(gd) + ' \u2014 guarantee window ends</div><div class="tg-tl-d">Any time in the first 30 days after your first charge, a full refund is yours \u2014 no questions asked.</div></div></div>' +
        '</div>' +
        foot('Continue');
    } else if (state.screen === 4) {
      var annual = state.cycle === 'annual';
      var plan = PLANS.pro;
      var price = annual ? plan.annual : plan.monthly;
      var card = '<div class="tg-plan sel">' +
        '<span class="tg-plan-top"><span class="tg-plan-name">Mispriced Pro</span>' +
        '<span class="tg-plan-price">' + money(price) + '<span>/' + (annual ? 'yr' : 'mo') + '</span></span></span>' +
        '<span class="tg-plan-d">' + plan.blurb + '</span>' +
        (annual ? '<span class="tg-plan-d" style="display:block;margin-top:4px">2 months free vs monthly \u00b7 about ' + money(price / 12) + '/mo</span>' : '') +
        '</div>';
      h = head('Your plan', true) +
        '<h2 class="fr-h">Start free. Founding price, locked for life.</h2>' +
        '<div class="tg-plans">' + card + '</div>' +
        '<button type="button" class="tg-cycle-link" data-tg="cycle">' + (annual ? 'Or pay monthly instead' : 'Or save with annual \u2014 2 months free') + '</button>' +
        '<p class="tg-due">\u2713 No payment due now</p>' +
        '<button type="button" class="btn-gold fr-continue" data-tg="start">Start for $0.00</button>' +
        '<button type="button" class="fr-skip" data-tg="close">Not now</button>' +
        '<p class="tg-fine">7 days free, then ' + money(price) + (annual ? ' a year' : ' a month') + ' from ' + esc(fmtDate(chargeTs())) + '. Cancel anytime. Founding price \u2014 locked in for life while your subscription stays active.</p>' +
        '<p class="tg-guar">Covered by a 30-day money-back guarantee \u2014 full refund, no questions, any time in the first 30 days after your first charge.</p>' +
        '<p class="tg-legal"><button type="button" class="tg-legal-link" data-tg="privacy">Privacy Policy</button> \u00b7 <button type="button" class="tg-legal-link" data-tg="terms">Terms of Use</button></p>';
    } else {
      var st = readTrial() || {};
      var pn = PLANS[st.plan] ? PLANS[st.plan].name : 'Pro';
      h = head('You\u2019re in', true) +
        '<div class="tg-big">\u2713</div>' +
        '<h2 class="fr-h tg-center">Your 7-day ' + esc(pn) + ' trial is recorded.</h2>' +
        '<p class="fr-sub tg-center">Billing opens at launch \u2014 no card is needed today and nothing will be charged until then. Everything you\u2019ve built stays saved either way.</p>' +
        '<div class="fr-foot"><button type="button" class="btn-gold fr-continue" data-tg="done">Start using Mispriced</button></div>';
    }
    body.innerHTML = h;
    bind();
  }

  function bind() {
    body.querySelectorAll('[data-tg]').forEach(function (b) {
      b.addEventListener('click', function () {
        var a = b.getAttribute('data-tg');
        if (a === 'next') { state.screen = Math.min(4, state.screen + 1); render(); }
        else if (a === 'close') decline();
        else if (a === 'privacy') { decline(); try { switchTab('privacy'); } catch (e) {} }
        else if (a === 'terms') { decline(); try { switchTab('terms'); } catch (e) {} }
        else if (a === 'cycle') { state.cycle = state.cycle === 'annual' ? 'monthly' : 'annual'; render(); }
        else if (a === 'start') startTrial();
        else if (a === 'done') closeGate();
      });
    });
  }

  var tgScrollHeld = false;
  function openGate(preview) {
    state = { screen: 0, plan: 'pro', cycle: 'annual', preview: !!preview };
    overlay.hidden = false;
    if (!tgScrollHeld) { tgScrollHeld = true; try { window.srScrollLock.lock(); } catch (e) {} }
    render();
    if (!preview) hit('trialview');
  }
  function closeGate() {
    overlay.hidden = true;
    if (tgScrollHeld) { tgScrollHeld = false; try { window.srScrollLock.unlock(); } catch (e) {} }
  }
  function decline() {
    if (!state.preview) {
      var st = readTrial() || {};
      if (!st.start) { st.declinedAt = Date.now(); writeTrial(st); }
    }
    closeGate();
  }

  function startTrial() {
    var now = Date.now();
    var plan = PLANS[state.plan];
    var rec = {
      plan: state.plan, cycle: state.cycle,
      price: state.cycle === 'annual' ? plan.annual : plan.monthly,
      start: now, chargeDate: now + 7 * DAY
    };
    if (state.preview) rec.preview = true;
    writeTrial(rec);
    if (!state.preview) {
      hit('trialstart');
      try {
        var uid = (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null;
        if (uid) {
          fetch(RELAY + '/trial-start', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: uid, plan: state.plan, cycle: state.cycle })
          }).catch(function () {});
        }
      } catch (e) {}
    }
    state.screen = 5;
    render();
  }

  function gateBlocked() {
    var st = readTrial();
    if (st && st.start && !st.preview) return true;      // trial already recorded
    if (st && st.declinedAt && (Date.now() - st.declinedAt) < 7 * DAY) return true;
    return false;
  }

  /* Auto-show (flag ON only): once, after the deep win — the first
   * saved projection. The projections write is observed passively,
   * the same pattern as the first-save account prompt. */
  function maybeAutoShow() {
    if (autoChecked || !launchOn) return;
    if (gateBlocked()) return;
    var hasProj = false;
    try {
      var proj = lsGet('sr_projections_v1', {});
      for (var k in proj) { hasProj = true; break; }
    } catch (e) {}
    if (!hasProj) return;
    autoChecked = true;
    setTimeout(function () {
      try {
        /* Never land on top of the first-run spotlight tour. */
        if (document.getElementById('tour-layer')) {
          setTimeout(function () {
            try { if (overlay.hidden && !document.getElementById('tour-layer')) openGate(false); } catch (e) {}
          }, 5000);
          return;
        }
        if (overlay.hidden) openGate(false);
      } catch (e) {}
    }, 1200);
  }
  try {
    var origSI = Storage.prototype.setItem;
    if (!origSI.__srTrialGate) {
      var wrappedSI = function (k, v) {
        var out = origSI.apply(this, arguments);
        try {
          if (this === localStorage && k === 'sr_projections_v1') {
            setTimeout(function () { try { maybeAutoShow(); } catch (e) {} }, 800);
          }
        } catch (e) {}
        return out;
      };
      wrappedSI.__srTrialGate = true;
      Storage.prototype.setItem = wrappedSI;
    }
  } catch (e) {}

  /* After a decline's quiet period, Pro-locked surfaces re-ask
   * (flag ON only) instead of opening the Pro sheet. */
  try {
    document.addEventListener('click', function (e) {
      try {
        if (!launchOn || !overlay.hidden) return;
        if (gateBlocked()) return;
        if (e.target && e.target.closest && e.target.closest('.pro-unlock')) {
          e.preventDefault();
          e.stopPropagation();
          openGate(false);
        }
      } catch (err) {}
    }, true);
  } catch (e) {}

  /* Launch flag: Worker-served, default OFF on any failure. */
  function loadConfig() {
    try {
      var c = lsGet(CFG_KEY, null);
      if (c && (Date.now() - (c.ts || 0)) < 6 * 3600 * 1000) {
        launchOn = !!c.paidLaunch;
        maybeAutoShow();
        return;
      }
    } catch (e) {}
    try {
      fetch(RELAY + '/launch-config')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          launchOn = !!(j && j.paidLaunch);
          try { lsSet(CFG_KEY, { paidLaunch: launchOn, ts: Date.now() }); } catch (e) {}
          maybeAutoShow();
        })
        .catch(function () {});
    } catch (e) {}
  }

  try {
    var btn = document.getElementById('menu-trial');
    if (btn) btn.addEventListener('click', function () { openGate(true); });
  } catch (e) {}
  loadConfig();

  /* Test hooks (harness only; harmless in production). */
  window.srTrialGate = {
    open: openGate,
    isLaunchOn: function () { return launchOn; },
    readTrial: readTrial
  };
})();

/* ==================== Minimal alerts (Web Push) ====================
 * Two triggers, checked once a day on the Worker after the scan:
 * a watchlist stock crossing the user's own target price, and a
 * new flag appearing on a watchlist stock. The check runs on the
 * server, so it needs to know whose watchlist to check: the app
 * sends the push subscription + the rules (tickers + target
 * prices) to the Worker, keyed by the signed-in user id. Signed
 * out, the panel explains that an account is needed. iOS only
 * allows push in the installed (Home Screen) app, so in a browser
 * tab the panel says that instead of failing silently. */
(function srAlerts() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;

  var RELAY = 'https://api.mispricedstocks.app';
  var KEY = 'sr_alerts_v1';
  var btn = document.getElementById('alerts-toggle');
  var statusEl = document.getElementById('alerts-status');
  var valEl = document.getElementById('set-val-alerts');
  if (!btn) return;

  function readState() { return lsGet(KEY, { on: false }); }
  function writeState(st) { lsSet(KEY, st); }
  function uid() { return (typeof window.srSyncUserId === 'function') ? window.srSyncUserId() : null; }
  function standalone() {
    try { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; }
    catch (e) { return false; }
  }
  function pushSupported() {
    return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  }
  function rules() {
    return getWatchlist().map(function (w) {
      return { t: String(w.ticker || '').toUpperCase(), target: isNum(w.target) ? w.target : null };
    }).filter(function (r) { return r.t; });
  }
  function setStatus(msg) { if (statusEl) statusEl.textContent = msg || ''; }
  function paint() {
    var on = !!readState().on;
    btn.textContent = on ? 'Turn alerts off' : 'Turn alerts on';
    btn.className = on ? 'btn-ghost' : 'btn-gold';
    if (valEl) valEl.textContent = on ? 'On' : '';
    if (!on) return;
    if (!uid()) setStatus('Alerts are on for this device, but you are signed out — sign in so the daily check knows your watchlist.');
    else setStatus('Alerts are on. One check a day after the scan: target-price crosses and new flags on your watchlist stocks.');
  }
  function urlB64ToUint8(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  async function post(path, payload) {
    var resp = await fetch(RELAY + path, {
      method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, await srAuthHeaders()),
      body: JSON.stringify(payload)
    });
    if (!resp || !resp.ok) throw new Error('relay ' + (resp ? resp.status : 'down'));
    return resp.json();
  }

  var syncTimer = null;
  function syncRules() {
    if (!readState().on) return;
    var id = uid();
    if (!id) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      post('/alerts-rules', { userId: id, rules: rules() }).catch(function () {});
    }, 800);
  }

  async function enable() {
    if (!uid()) {
      setStatus('Sign in first — the daily check runs on the server, so it needs your account to know which watchlist is yours. Use Settings \u2192 Cloud sync, then come back here.');
      return;
    }
    if (!pushSupported()) {
      setStatus(standalone()
        ? 'This device or browser doesn\u2019t support push alerts.'
        : 'Push alerts need the installed app: tap Share \u2192 Add to Home Screen, open Mispriced from the Home Screen, then turn alerts on here.');
      return;
    }
    if (!standalone() && /iphone|ipad|ipod/i.test(navigator.userAgent || '')) {
      setStatus('On iPhone, push alerts only work in the installed app: tap Share \u2192 Add to Home Screen, open Mispriced from the Home Screen, then turn alerts on here.');
      return;
    }
    try {
      setStatus('Setting up\u2026');
      var keyResp = await fetch(RELAY + '/push-key');
      var keyJson = keyResp && keyResp.ok ? await keyResp.json() : null;
      if (!keyJson || !keyJson.key) { setStatus('Alerts aren\u2019t available right now — the server isn\u2019t set up for push yet.'); return; }
      var perm = await Notification.requestPermission();
      if (perm !== 'granted') { setStatus('Notification permission wasn\u2019t granted, so alerts stay off. You can allow notifications for Mispriced in your device settings and try again.'); return; }
      var reg = await navigator.serviceWorker.ready;
      var sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(keyJson.key) });
      }
      await post('/alerts-sub', { userId: uid(), sub: sub.toJSON(), rules: rules() });
      writeState({ on: true });
      paint();
    } catch (e) {
      setStatus('Something went wrong turning alerts on. Check your connection and try again.');
    }
  }

  async function disable() {
    try {
      var id = uid();
      if (id) await post('/alerts-off', { userId: id });
      if (pushSupported()) {
        var reg = await navigator.serviceWorker.ready;
        var sub = await reg.pushManager.getSubscription();
        if (sub) await sub.unsubscribe();
      }
    } catch (e) { /* local state still turns off below */ }
    writeState({ on: false });
    setStatus('Alerts are off.');
    paint();
  }

  btn.addEventListener('click', function () {
    if (readState().on) disable(); else enable();
  });
  paint();
  /* Re-sync the rules on open when alerts are on (covers target
   * edits made on another device and synced down). */
  if (readState().on) syncRules();

  window.srAlerts = { syncRules: syncRules };
})();

/* ==================== Spotlight tour ====================
 * A Simply Wall St-style guided tour (Justin's spec, 2026-11-28),
 * replacing the old contextual-tips walkthrough wholesale. Rules:
 *  - FIRST OPEN ONLY: armed when a first-run quiz finishes in
 *    'auto' mode (the same arming the old walkthrough used), and
 *    started when the first-run flow delivers (quiz -> start
 *    choice -> pick grid -> building -> landing -> tour). A user
 *    whose app was killed mid-flow gets it on their next open
 *    instead — armed and not done is the whole trigger.
 *  - NEVER RETROACTIVE: profiles already onboarded before this
 *    build never arm (no auto quiz finish will ever fire for
 *    them), so existing users — Justin included — never see it.
 *  - STATIC: each step holds until Next. No auto-advance, no
 *    timers, no contextual triggers, no poller. The spotlight is
 *    recomputed only on step change and on window resize.
 *  - SCROLL-LOCKED (Justin's hard rule): while the tour is up the
 *    document cannot scroll or rubber-band — html/body overflow
 *    hidden via window.srScrollLock, touch-action:none on the
 *    layer, and non-passive touchmove/wheel guards that
 *    preventDefault. The lock releases only for the instant a
 *    step change scrolls its target into view, then re-engages
 *    for the hold. The highlighted element is for looking, not
 *    tapping: the layer captures every tap outside the card.
 *  - SPOTLIGHT: four dim rects leave a cutout over the target,
 *    which keeps full brightness under a 3px gold (#F8C73D) ring
 *    whose corner radius follows the element's own. The layer
 *    captures every tap outside the card, so nothing underneath
 *    can be poked mid-tour.
 *  - SKIPPABLE: "Skip tour" and the card's × both end the tour
 *    immediately and set the done flag. Finishing sets it too.
 *    After that it never shows again (Settings -> App tour is the
 *    only way back, as a deliberate replay).
 *  - FIXED SEQUENCE over the populated app, targets dropped when
 *    they genuinely don't exist (empty watchlist drops the rows
 *    and verdict steps; the counter adjusts):
 *      1. Daily Top 10 scan card (Watchlist)
 *      2. Watchlist rows — your stocks with their scores
 *      3. Search field (Research)
 *      4. A picked stock's Value/Safety verdict (Research) — the
 *         app's own runSearch opens it; the step waits, capped,
 *         for the verdict to render and drops if it never does
 *      5. The bottom nav (card moves to the top for this one)
 * State is one LOCAL-ONLY key, sr_tour_v1 ({armed, done, ts}) —
 * never synced (kept out of SR_SYNC_DEFS). */
(function srTour() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof localStorage === 'undefined') return;

  var KEY = 'sr_tour_v1';
  var layer = null, ringEl = null, cardEl = null, dims = [];
  var steps = [], idx = -1, active = false, navToken = 0;

  function read() { try { var r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function write(st) { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* Arm ONLY on a genuine first-run quiz finish. */
  try {
    window.addEventListener('sr-quiz-finished', function (e) {
      try {
        if (!e || !e.detail || e.detail.mode !== 'auto') return;
        var st = read();
        if (!st || !st.done) write({ armed: 1, done: 0 });
      } catch (err) {}
    });
  } catch (e) {}

  /* Start when the first-run flow delivers. */
  try {
    window.addEventListener('sr-firstrun-done', function () {
      setTimeout(function () { try { maybeStart(); } catch (e) {} }, 700);
    });
  } catch (e) {}
  /* Killed mid-flow last session? Armed + not done starts it now. */
  try {
    setTimeout(function () { try { maybeStart(); } catch (e) {} }, 1200);
  } catch (e) {}

  function maybeStart() {
    if (active) return;
    var st = read();
    if (!st || !st.armed || st.done) return;
    /* Not while the quiz or the first-run flow is still up. */
    var ob = document.getElementById('ob-overlay');
    if (ob && !ob.hidden) return;
    var fr = document.getElementById('fr-overlay');
    if (fr && !fr.hidden) return;
    start(false);
  }

  function watchlistTickers() {
    try { return getWatchlist().map(function (x) { return x.ticker; }); }
    catch (e) { return []; }
  }

  function buildSteps() {
    var out = [];
    var wl = watchlistTickers();
    if (document.querySelector('#scan-card .scan-card')) {
      out.push({
        id: 'top10', tab: 'watchlist',
        anchor: function () { return document.querySelector('#scan-card .scan-card'); },
        title: 'Your daily Top 10',
        body: 'This card ranks 5,500+ stocks every day \u2014 the Top 10 value-and-safety picks, refreshed each morning.'
      });
    }
    if (wl.length) {
      out.push({
        id: 'rows', tab: 'watchlist',
        anchor: function () { return document.querySelector('#wl-list .wl-row') || document.getElementById('wl-list'); },
        title: 'Your stocks, scored',
        body: 'Every stock you follow carries two scores: Value for cheapness and Safety for risk \u2014 higher is safer. Tap a row for the full check.'
      });
    }
    out.push({
      id: 'search', tab: 'scorecard',
      anchor: function () { return document.getElementById('search-input') || document.getElementById('search-form'); },
      title: 'Start with any stock',
      body: 'Type any ticker or company name and Mispriced runs the full check \u2014 scores, warnings, and what it could be worth.'
    });
    if (wl.length) {
      out.push({
        id: 'verdict', tab: 'scorecard', ticker: wl[0],
        anchor: function () { return document.querySelector('#score-result .verdict'); },
        title: 'Two scores, all the math',
        body: 'Value says how cheap it is; Safety says how risky \u2014 higher is safer. Tap either score to see exactly how it was calculated.'
      });
    }
    out.push({
      id: 'nav', tab: null, cardTop: true,
      anchor: function () { return document.querySelector('.tabbar'); },
      title: 'Everything within reach',
      body: 'Research, Tools, Watchlist, Market and Profile \u2014 that\u2019s the whole app, right here.'
    });
    return out;
  }

  function buildLayer() {
    layer = document.createElement('div');
    layer.className = 'tour-layer';
    layer.id = 'tour-layer';
    dims = [];
    for (var i = 0; i < 4; i++) {
      var d = document.createElement('div');
      d.className = 'tour-dim';
      layer.appendChild(d);
      dims.push(d);
    }
    /* Scroll-lock enforcement (Justin's hard rule): no touch-drag
     * or wheel input leaks through the layer — the highlighted
     * element is for looking, not tapping or scrolling. Only the
     * card's Next / Skip tour / × respond. */
    layer.addEventListener('touchmove', function (e) { if (e.cancelable) e.preventDefault(); }, { passive: false });
    layer.addEventListener('wheel', function (e) { if (e.cancelable) e.preventDefault(); }, { passive: false });
    ringEl = document.createElement('div');
    ringEl.className = 'tour-ring';
    layer.appendChild(ringEl);
    cardEl = document.createElement('div');
    cardEl.className = 'tour-card';
    cardEl.setAttribute('role', 'dialog');
    cardEl.setAttribute('aria-modal', 'true');
    cardEl.setAttribute('aria-label', 'App tour');
    cardEl.innerHTML =
      '<button type="button" class="tour-x" aria-label="Skip tour">\u2715</button>' +
      '<div class="tour-title"></div>' +
      '<p class="tour-body"></p>' +
      '<div class="tour-foot">' +
      '<button type="button" class="tour-skip">Skip tour</button>' +
      '<span class="tour-count"></span>' +
      '<button type="button" class="tour-next btn-gold">Next</button>' +
      '</div>';
    layer.appendChild(cardEl);
    cardEl.querySelector('.tour-x').addEventListener('click', end);
    cardEl.querySelector('.tour-skip').addEventListener('click', end);
    cardEl.querySelector('.tour-next').addEventListener('click', next);
    document.body.appendChild(layer);
  }

  var tourScrollHeld = false;
  function holdTourScroll() {
    if (tourScrollHeld) return;
    tourScrollHeld = true;
    try { window.srScrollLock.lock(); } catch (e) {}
  }
  function releaseTourScroll() {
    if (!tourScrollHeld) return;
    tourScrollHeld = false;
    try { window.srScrollLock.unlock(); } catch (e) {}
  }

  function teardown() {
    if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
    layer = null; ringEl = null; cardEl = null; dims = [];
    active = false; idx = -1; steps = [];
    releaseTourScroll();
  }

  function end() {
    var st = read() || {};
    st.done = 1; st.ts = Date.now();
    write(st);
    navToken++;
    teardown();
  }

  /* Write the four dims + the ring for a spotlight rect (viewport
   * coordinates, already padded and clamped to the viewport). */
  function layoutSpot(rect) {
    var W = window.innerWidth, H = window.innerHeight;
    dims[0].style.cssText = 'top:0;left:0;width:' + W + 'px;height:' + rect.top + 'px';
    dims[1].style.cssText = 'top:' + rect.bottom + 'px;left:0;width:' + W + 'px;height:' + Math.max(0, H - rect.bottom) + 'px';
    dims[2].style.cssText = 'top:' + rect.top + 'px;left:0;width:' + rect.left + 'px;height:' + Math.max(0, rect.bottom - rect.top) + 'px';
    dims[3].style.cssText = 'top:' + rect.top + 'px;left:' + rect.right + 'px;width:' + Math.max(0, W - rect.right) + 'px;height:' + Math.max(0, rect.bottom - rect.top) + 'px';
    ringEl.style.cssText = 'top:' + rect.top + 'px;left:' + rect.left + 'px;width:' + (rect.right - rect.left) + 'px;height:' + (rect.bottom - rect.top) + 'px';
  }

  function place(step, el) {
    var pad = 5;
    var W = window.innerWidth, H = window.innerHeight;
    var r = el.getBoundingClientRect();
    var rect = {
      top: Math.max(0, r.top - pad),
      left: Math.max(0, r.left - pad),
      right: Math.min(W, r.right + pad),
      bottom: Math.min(H, r.bottom + pad)
    };
    layoutSpot(rect);
    /* Verify-and-correct (the nav-step ring bug, Justin 2026-11-28):
     * on iOS standalone the rect a fixed element is MEASURED in and
     * the space it is PAINTED in can disagree (short-webview state,
     * body re-pinning under the scroll lock) — the ring landed
     * below the tab bar, highlighting empty space. So read the
     * ring's own painted rect back in the same frame and shift the
     * spotlight by the disagreement; both rects are read in the
     * painted space, so one pass aligns the ring onto the target
     * whatever offset the engine applied. */
    try {
      var p = ringEl.getBoundingClientRect();
      var dTop = rect.top - p.top, dLeft = rect.left - p.left;
      var dRight = rect.right - p.right, dBottom = rect.bottom - p.bottom;
      if (Math.abs(dTop) > 1 || Math.abs(dLeft) > 1 || Math.abs(dRight) > 1 || Math.abs(dBottom) > 1) {
        rect = {
          top: Math.max(0, rect.top + dTop),
          left: Math.max(0, rect.left + dLeft),
          right: Math.min(W, rect.right + dRight),
          bottom: Math.min(H, rect.bottom + dBottom)
        };
        layoutSpot(rect);
      }
    } catch (e) {}
    try {
      var br = window.getComputedStyle(el).borderRadius;
      if (br) ringEl.style.borderRadius = br;
    } catch (e) {}
  }

  function paintCard(step, loading) {
    cardEl.querySelector('.tour-title').textContent = loading ? 'One moment\u2026' : step.title;
    cardEl.querySelector('.tour-body').textContent = loading
      ? 'Pulling up ' + step.ticker + '\u2019s scorecard\u2026'
      : step.body;
    cardEl.querySelector('.tour-count').textContent = (idx + 1) + '/' + steps.length;
    var nx = cardEl.querySelector('.tour-next');
    nx.textContent = idx === steps.length - 1 ? 'Done' : 'Next';
    nx.disabled = !!loading;
    cardEl.classList.toggle('top', !!step.cardTop);
  }

  async function showStep(i) {
    var my = ++navToken;
    idx = i;
    var step = steps[i];
    if (!step) { end(); return; }
    /* Release the lock while navigating so the target can be
     * scrolled into view; it re-engages the moment the step is
     * placed (and stays on for the whole static hold). */
    releaseTourScroll();
    if (step.tab) {
      try { switchTab(step.tab); } catch (e) {}
    }
    if (step.id === 'verdict') {
      paintCard(step, true);
      holdTourScroll();
      var have = document.querySelector('#score-result .verdict');
      if (!have) {
        try {
          var inp = document.getElementById('search-input');
          if (inp) inp.value = step.ticker;
          runSearch(step.ticker);
        } catch (e) {}
        var t0 = Date.now();
        while (Date.now() - t0 < 30000) {
          if (my !== navToken || !active) return;
          if (document.querySelector('#score-result .verdict')) break;
          await wait(300);
        }
      }
      if (my !== navToken || !active) return;
      if (!document.querySelector('#score-result .verdict')) {
        /* The scorecard never rendered — drop the step and move
         * on; the counter adjusts with the shorter sequence. */
        steps.splice(i, 1);
        if (i >= steps.length) { end(); return; }
        showStep(i);
        return;
      }
    }
    var el = step.anchor();
    if (!el) {
      steps.splice(i, 1);
      if (i >= steps.length) { end(); return; }
      showStep(i);
      return;
    }
    /* Fixed-position targets (the bottom nav) are already fully on
     * screen: scrolling for them is meaningless, and WebKit chases
     * a fixed element's static position at the end of the document,
     * disturbing the scroll state right before the measurement.
     * Only in-flow targets get scrolled into view. */
    var fixedTarget = false;
    try { fixedTarget = window.getComputedStyle(el).position === 'fixed'; } catch (e) {}
    if (!fixedTarget) {
      try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {
        try { el.scrollIntoView(); } catch (e2) {}
      }
    }
    await wait(120);
    if (my !== navToken || !active) return;
    el = step.anchor() || el;
    /* Measure in the state the user actually sees for the whole
     * hold: engage the scroll lock FIRST (pinning the body can
     * re-anchor fixed elements on iOS, which is how the nav ring
     * used to land below the bar), then place the spotlight. The
     * two re-places catch the pin / target transitions settling
     * late; all are guarded by the step token, so they never fire
     * after the user has moved on. */
    holdTourScroll();
    place(step, el);
    paintCard(step, false);
    try {
      requestAnimationFrame(function () {
        if (my !== navToken || !active) return;
        var el2 = step.anchor();
        if (el2) place(step, el2);
      });
    } catch (e) {}
    setTimeout(function () {
      if (my !== navToken || !active) return;
      var el3 = step.anchor();
      if (el3) place(step, el3);
    }, 320);
  }

  function next() {
    if (idx < 0) return;
    if (idx >= steps.length - 1) { end(); return; }
    showStep(idx + 1);
  }

  function start(replay) {
    if (active) return;
    steps = buildSteps();
    if (!steps.length) return;
    active = true;
    buildLayer();
    showStep(0);
  }

  /* Recompute the spotlight on resize only (spec: step change and
   * resize — no poller, no scroll tracking). */
  try {
    window.addEventListener('resize', function () {
      try {
        if (!active || idx < 0) return;
        var step = steps[idx];
        var el = step && step.anchor();
        if (el) place(step, el);
      } catch (e) {}
    });
  } catch (e) {}

  /* Manual replay: Settings -> App tour. Re-runs the real tour on
   * whatever state the app is in; finishing/skip re-sets the done
   * flag (it is already set for anyone who has seen it). */
  try {
    var btn = document.getElementById('menu-walk');
    if (btn) btn.addEventListener('click', function () { start(true); });
  } catch (e) {}

  /* Test hook (harness only; harmless in production). */
  window.srTourState = function () {
    return { active: active, idx: idx, count: steps.length, stored: read() };
  };
})();

/* Node export for offline pipeline tests (ignored in the browser). */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseFinviz: parseFinviz, scoreStock: scoreStock, valueScreen: valueScreen, epsTrajectory: epsTrajectory, parseNum: parseNum, parseCapStr: parseCapStr, fetchStock: fetchStock, relayFetch: relayFetch, relayJSON: relayJSON, fillProjection: fillProjection, pjGrowths: pjGrowths, pjCaseEps: pjCaseEps, parseMBEarnings: parseMBEarnings, epsRecordStats: epsRecordStats, parseRevStr: parseRevStr, buildSwot: buildSwot, tickerSuggestions: tickerSuggestions, pfPaletteColors: pfPaletteColors, parseSAPeHistory: parseSAPeHistory, fetchPe5yAvg: fetchPe5yAvg };
}
