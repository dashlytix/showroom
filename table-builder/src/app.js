/*
 * Superstore Table Builder — a "build your own data table" data app.
 *
 * The viewer places dimensions on Rows or Columns (Columns pivots them across the top) and measures
 * on Values, adds filters, sorts by any column and copies the result for Excel or as CSV. Every change re-runs a live
 * VizQL Data Service query against the wired "Superstore Datasource" via ds.queryAsync(); no data
 * is baked into the package. All DOM is built with createElement/textContent (no innerHTML).
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------------------------------
  // Configuration
  // ------------------------------------------------------------------------------------------
  var DS_NAME = 'Superstore Datasource';
  var PAGE_SIZE = 100;
  var VALUE_LIST_LIMIT = 300;
  var RUN_DELAY_MS = 350;

  var DIMENSIONS = [
    { name: 'Category', group: 'Product' },
    { name: 'Sub-Category', group: 'Product' },
    { name: 'Product Name', group: 'Product' },
    { name: 'Segment', group: 'Customer' },
    { name: 'Customer Name', group: 'Customer' },
    { name: 'Order ID', group: 'Order' },
    { name: 'Order Date', group: 'Order', date: true },
    { name: 'Ship Date', group: 'Order', date: true },
    { name: 'Ship Mode', group: 'Order' },
    { name: 'Returned', group: 'Order' },
    { name: 'Region', group: 'Location' },
    { name: 'Regional Manager', group: 'Location' },
    { name: 'Country/Region', group: 'Location' },
    { name: 'State/Province', group: 'Location' },
    { name: 'City', group: 'Location' },
    { name: 'Postal Code', group: 'Location' }
  ];

  var STD_AGGS = ['SUM', 'AVG', 'MEDIAN', 'MIN', 'MAX'];
  var MEASURES = [
    { name: 'Sales', kind: 'currency', aggs: STD_AGGS },
    { name: 'Profit', kind: 'currency', aggs: STD_AGGS },
    { name: 'Quantity', kind: 'quantity', aggs: STD_AGGS },
    { name: 'Discount', kind: 'rate', aggs: ['AVG', 'MEDIAN', 'MIN', 'MAX'] },
    { name: 'Profit Ratio', kind: 'ratio', aggs: ['CALC'] }
  ];
  var COUNT_AGGS = ['COUNTD', 'COUNT'];

  var AGG_LABEL = {
    SUM: 'Sum', AVG: 'Average', MEDIAN: 'Median', MIN: 'Minimum', MAX: 'Maximum',
    COUNT: 'Count', COUNTD: 'Count distinct', CALC: 'SUM(Profit) / SUM(Sales)'
  };

  // Date levels. Parts repeat every year (all Januaries together, like Tableau's blue date pills);
  // values are truncated dates (Jan 2024, Feb 2024 …, like Tableau's green pills). The original keys
  // YEAR / QUARTER / MONTH / WEEK / DAY stay as they were so saved layouts keep their meaning.
  var DATE_PARTS = [
    { key: 'YEAR', label: 'Year', fn: 'YEAR', kind: 'part' },
    { key: 'QUARTER_N', label: 'Quarter', fn: 'QUARTER', kind: 'part' },
    { key: 'MONTH_N', label: 'Month', fn: 'MONTH', kind: 'part' },
    { key: 'WEEK_N', label: 'Week number', fn: 'WEEK', kind: 'part' },
    { key: 'DAY_N', label: 'Day of month', fn: 'DAY', kind: 'part' },
    { key: 'QUARTER', label: 'Quarter and year', fn: 'TRUNC_QUARTER', kind: 'value' },
    { key: 'MONTH', label: 'Month and year', fn: 'TRUNC_MONTH', kind: 'value' },
    { key: 'WEEK', label: 'Week starting', fn: 'TRUNC_WEEK', kind: 'value' },
    { key: 'DAY', label: 'Exact date', fn: 'TRUNC_DAY', kind: 'value' }
  ];
  var DATE_GROUPS = [
    { kind: 'part', label: 'Date part (e.g. all Januaries together)' },
    { kind: 'value', label: 'Date value (e.g. Jan 2024)' }
  ];
  function isPart(c) { return !!(c.date && findPart(c.part).kind === 'part'); }
  // Parts whose numbers read better as words (Q1, Jan) — copied as text, not numbers.
  function isNamedPart(c) { return !!(c.date && (c.part === 'QUARTER_N' || c.part === 'MONTH_N')); }
  function partText(c, v) {
    var n = Number(v);
    if (!isFinite(n)) return String(v);
    if (c.part === 'QUARTER_N') return 'Q' + n;
    if (c.part === 'MONTH_N') return MONTHS[n - 1] || String(v);
    if (c.part === 'WEEK_N') return 'Week ' + n;
    return String(n);
  }

  // Starter table, in the saved-layout format (f = field, p = date level, a = aggregation).
  // A fresh view opens empty: the viewer builds the table from scratch, and opening it costs no
  // VizQL Data Service query.
  var DEFAULT_LAYOUT = { r: [], m: [] };

  var SHELVES = ['rows', 'cols', 'vals'];
  var SHELF_LABEL = { rows: 'Rows', cols: 'Columns', vals: 'Values' };
  var SHELF_EMPTY = {
    rows: 'Drop dimensions here to group the rows',
    cols: 'Drop a dimension here to spread it across the top',
    vals: 'Drop measures here'
  };
  var MAX_LEAF_COLUMNS = 250;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var NF = {
    currency: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    int: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }),
    dec2: new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    pct: new Intl.NumberFormat('en-GB', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })
  };

  // ------------------------------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------------------------------
  var ds = null;
  var available = null;      // Set of field captions the datasource exposes (null = unknown, allow all)
  var idSeq = 0;
  // sort: { type: 'dim', id } | { type: 'val', mid, ck }, plus dir (1 / -1). ck is the JSON of a
  // column entry's values: all Columns values for a data column, a prefix for a subtotal column,
  // [] for the grand-total column.
  var state = {
    rows: [], cols: [], vals: [], filters: [], sort: null, page: 0,
    showTotal: false, showColTotal: false, copyTotals: false, theme: ''
  };

  // Display themes, in the order the toggle cycles through them. '' is vanilla. The code is what a
  // saved layout stores (th), so a custom view remembers its look.
  var THEMES = [
    { id: '', code: '', name: 'vanilla' },
    { id: 'personal', code: 'p', name: 'Personal' },
    { id: 'dashlytix', code: 'd', name: 'Dashlytix' }
  ];
  function themeById(id) { for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return THEMES[i]; return THEMES[0]; }
  function themeByCode(c) { for (var i = 0; i < THEMES.length; i++) if (THEMES[i].code && THEMES[i].code === c) return THEMES[i]; return THEMES[0]; }
  function setTheme(id) {
    var t = themeById(id);
    state.theme = t.id;
    if (t.id) document.documentElement.setAttribute('data-theme', t.id);
    else document.documentElement.removeAttribute('data-theme');
    var b = document.getElementById('btn-theme');
    if (b) b.setAttribute('aria-label', 'Change the look (now ' + t.name + ')');
  }
  function cycleTheme() {
    var i = THEMES.indexOf(themeById(state.theme));
    setTheme(THEMES[(i + 1) % THEMES.length].id);
  }
  var result = emptyResult();
  var runTimer = null;
  var reqSeq = 0;
  var loading = false;
  var optionCache = {};      // field -> Promise<string[]>
  var rangeCache = {};       // date field -> Promise<{min,max}>

  var $ = function (id) { return document.getElementById(id); };

  // ------------------------------------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------------------------------------
  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) return;
        if (k === 'className') n.className = v;
        else if (k === 'onclick' || k === 'onchange' || k === 'oninput') n[k] = v;
        else if (v === true) n.setAttribute(k, '');
        else n.setAttribute(k, v);
      });
    }
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function extractData(res) {
    return res && Array.isArray(res.data) ? res.data : [];
  }

  function errText(err) {
    return (err && (err.message || err.errorCode)) || String(err);
  }

  function isAvailable(name) { return !available || available.has(name); }

  function findDim(name) {
    for (var i = 0; i < DIMENSIONS.length; i++) if (DIMENSIONS[i].name === name) return DIMENSIONS[i];
    return null;
  }
  function findMeasure(name) {
    for (var i = 0; i < MEASURES.length; i++) if (MEASURES[i].name === name) return MEASURES[i];
    return null;
  }
  function findPart(key) {
    for (var i = 0; i < DATE_PARTS.length; i++) if (DATE_PARTS[i].key === key) return DATE_PARTS[i];
    return DATE_PARTS[0];
  }

  function makeColumn(spec) {
    var c = { id: ++idSeq, type: spec.type, field: spec.field };
    if (spec.type === 'dim') {
      var d = findDim(spec.field);
      c.date = !!(d && d.date);
      if (c.date) c.part = spec.part || 'YEAR';
      c.sub = !!spec.sub;      // Σ: show a subtotal for each value of this field
      c.csort = spec.csort === -1 || spec.csort === 1 ? spec.csort : 0;   // order of its values across Columns
    } else {
      c.agg = spec.agg;
      c.count = (spec.agg === 'COUNT' || spec.agg === 'COUNTD');
    }
    c.label = columnLabel(c);
    c.numeric = c.type === 'measure' || (c.date && c.part === 'YEAR');
    return c;
  }

  function columnLabel(c) {
    if (c.type === 'dim') return c.date ? c.field + ' (' + findPart(c.part).label + ')' : c.field;
    if (c.agg === 'CALC') return c.field;
    return c.field + ' (' + AGG_LABEL[c.agg] + ')';
  }

  // Result key in the VDS response: plain dimensions and the Profit Ratio calc come back under their
  // caption; everything else is aliased to its column label.
  function resultKey(c) { return c.label; }

  function toVdsField(c) {
    if (c.type === 'dim') {
      if (c.date) return { fieldCaption: c.field, function: findPart(c.part).fn, fieldAlias: c.label };
      return { fieldCaption: c.field };
    }
    if (c.agg === 'CALC') return { fieldCaption: c.field };
    return { fieldCaption: c.field, function: c.agg, fieldAlias: c.label };
  }

  function emptyResult(loadedAt) {
    return {
      rows: [], cols: [], vals: [], data: null, hardRows: null, helperAliases: null,
      pivot: null, tooWide: 0, loadedAt: loadedAt || null
    };
  }

  function allFields() { return state.rows.concat(state.cols, state.vals); }
  function indexById(arr, id) { for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return i; return -1; }
  function byId(arr, id) { var i = indexById(arr, id); return i < 0 ? null : arr[i]; }
  function shelfOf(id) {
    for (var i = 0; i < SHELVES.length; i++) if (indexById(state[SHELVES[i]], id) >= 0) return SHELVES[i];
    return null;
  }
  function isNull(v) { return v === null || v === undefined || v === ''; }
  function nz(v) { return v === undefined ? null : v; }
  function keyOf(vals) { return JSON.stringify(vals); }

  // ------------------------------------------------------------------------------------------
  // Value formatting (display) and raw values (CSV)
  // ------------------------------------------------------------------------------------------
  function parseIsoDate(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? { y: +m[1], m: +m[2], d: +m[3], iso: m[0] } : null;
  }

  function fmtDay(p) { return (p.d < 10 ? '0' : '') + p.d + ' ' + MONTHS[p.m - 1] + ' ' + p.y; }

  function displayValue(c, v) {
    if (v === null || v === undefined || v === '') return null;
    if (c.type === 'dim') {
      if (!c.date) return String(v);
      if (isPart(c)) return partText(c, v);
      var p = parseIsoDate(v);
      if (!p) return String(v);
      if (c.part === 'QUARTER') return 'Q' + (Math.floor((p.m - 1) / 3) + 1) + ' ' + p.y;
      if (c.part === 'MONTH') return MONTHS[p.m - 1] + ' ' + p.y;
      if (c.part === 'WEEK') return 'w/c ' + fmtDay(p);
      return fmtDay(p);
    }
    var n = Number(v);
    if (!isFinite(n)) return String(v);
    if (c.count) return NF.int.format(n);
    var m = findMeasure(c.field);
    var kind = m ? m.kind : 'quantity';
    if (kind === 'currency') return NF.currency.format(n);
    if (kind === 'rate' || kind === 'ratio') return NF.pct.format(n);
    if (c.agg === 'AVG' || c.agg === 'MEDIAN') return NF.dec2.format(n);
    return NF.int.format(n);
  }

  function isNegative(c, v) {
    if (c.type !== 'measure' || v === null || v === undefined) return false;
    var m = findMeasure(c.field);
    return !!m && (m.kind === 'currency' || m.kind === 'ratio') && Number(v) < 0;
  }

  function rawValue(c, v) {
    if (v === null || v === undefined) return '';
    if (c.type === 'dim' && isNamedPart(c)) return partText(c, v);
    if (c.type === 'dim' && c.date && !isPart(c)) {
      var p = parseIsoDate(v);
      return p ? p.iso : String(v);
    }
    if (typeof v === 'number') return isFinite(v) ? Math.round(v * 1e6) / 1e6 : '';
    return v;
  }

  // ------------------------------------------------------------------------------------------
  // Sorting
  // ------------------------------------------------------------------------------------------
  var collator = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' });

  function compareValues(a, b) {
    var an = a === null || a === undefined || a === '';
    var bn = b === null || b === undefined || b === '';
    if (an && bn) return 0;
    if (an) return 1;          // nulls always last
    if (bn) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return collator.compare(String(a), String(b));
  }

  function compareTuples(a, b) {
    for (var i = 0; i < a.length; i++) { var c = compareValues(a[i], b[i]); if (c) return c; }
    return 0;
  }

  function sortEquals(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === 'dim') return a.id === b.id;
    return a.mid === b.mid && a.ck === b.ck;
  }

  // ------------------------------------------------------------------------------------------
  // Filters -> VDS filter objects
  // ------------------------------------------------------------------------------------------
  function buildFilters() {
    var out = [];
    state.filters.forEach(function (f) {
      if (f.kind === 'date') {
        var lo = f.min, hi = f.max;
        if (lo && hi) out.push({ field: { fieldCaption: f.field }, filterType: 'QUANTITATIVE_DATE', quantitativeFilterType: 'RANGE', minDate: lo, maxDate: hi });
        else if (lo) out.push({ field: { fieldCaption: f.field }, filterType: 'QUANTITATIVE_DATE', quantitativeFilterType: 'MIN', minDate: lo });
        else if (hi) out.push({ field: { fieldCaption: f.field }, filterType: 'QUANTITATIVE_DATE', quantitativeFilterType: 'MAX', maxDate: hi });
        return;
      }
      if (f.mode === 'contains') {
        var t = (f.text || '').trim();
        if (t) out.push({ field: { fieldCaption: f.field }, filterType: 'MATCH', contains: t, exclude: !!f.exclude });
        return;
      }
      if (f.values.length) out.push({ field: { fieldCaption: f.field }, filterType: 'SET', values: f.values.slice(), exclude: !!f.exclude });
    });
    return out;
  }

  function describeFilters() {
    var parts = [];
    state.filters.forEach(function (f) {
      if (f.kind === 'date') {
        if (f.min && f.max) parts.push(f.field + ' ' + fmtDay(parseIsoDate(f.min)) + ' – ' + fmtDay(parseIsoDate(f.max)));
        else if (f.min) parts.push(f.field + ' from ' + fmtDay(parseIsoDate(f.min)));
        else if (f.max) parts.push(f.field + ' to ' + fmtDay(parseIsoDate(f.max)));
      } else if (f.mode === 'contains') {
        if ((f.text || '').trim()) parts.push(f.field + (f.exclude ? ' does not contain “' : ' contains “') + f.text.trim() + '”');
      } else if (f.values.length) {
        var v = f.values.length === 1 ? f.values[0] : f.values.length + ' values';
        parts.push(f.field + (f.exclude ? ' ≠ ' : ' = ') + v);
      }
    });
    return parts;
  }

  // ------------------------------------------------------------------------------------------
  // Running the live query
  // ------------------------------------------------------------------------------------------
  // All data queries go through here. Identical queries are answered from a small cache, and a
  // failed query is retried after a pause: Tableau Cloud rate-limits the VizQL Data Service
  // (HTTP 429), which the Extensions API reports only as a generic "internal-error".
  var queryCache = {};
  var queryCacheKeys = [];
  var RETRY_DELAYS = [3000];

  function vdsQuery(q) {
    var key = JSON.stringify(q);
    if (queryCache[key]) return queryCache[key];
    var attempt = function (n) {
      return ds.queryAsync(q).then(extractData).catch(function (err) {
        if (n >= RETRY_DELAYS.length) throw err;
        setBusyNote(true);
        return new Promise(function (resolve) { setTimeout(resolve, RETRY_DELAYS[n]); }).then(function () { return attempt(n + 1); });
      });
    };
    var p = attempt(0);
    queryCache[key] = p;
    queryCacheKeys.push(key);
    if (queryCacheKeys.length > 40) delete queryCache[queryCacheKeys.shift()];
    p.catch(function () { delete queryCache[key]; });
    return p;
  }

  function setBusyNote(on) {
    var s = $('status');
    if (on) s.classList.add('busy'); else s.classList.remove('busy');
  }

  function friendlyError(err) {
    var t = errText(err);
    return 'Tableau could not return data for this table (it reported: ' + t + '). The most common cause is the site\u2019s hourly limit on data queries; wait a while, then change something or press Reset to try again. If it keeps happening for one particular layout, that layout may not be supported.';
  }

  function scheduleRun() {
    noteChange();
    clearTimeout(runTimer);
    setLoading(true);
    runTimer = setTimeout(run, RUN_DELAY_MS);
  }

  function shelfIds(src) {
    return SHELVES.map(function (s) { return src[s].map(function (c) { return c.id; }).sort().join(','); }).join('|');
  }

  function mapBy(rows, dims) {
    if (!rows) return null;
    var m = {};
    rows.forEach(function (r) { m[keyOf(dims.map(function (c) { return nz(r[resultKey(c)]); }))] = r; });
    return m;
  }

  // Grand totals must match what Tableau would compute over the underlying rows, not a sum of cell
  // values. Most can be derived exactly from the cells: SUM, COUNT, MIN and MAX directly; AVG from
  // hidden SUM and COUNT helpers; Profit Ratio from hidden SUM(Profit) and SUM(Sales) helpers. Only
  // MEDIAN and COUNTD need their own total queries.
  // Helper columns a measure's total needs, as [field, aggregation] pairs.
  function helperNeeds(m) {
    if (m.agg === 'AVG') return [[m.field, 'SUM'], [m.field, 'COUNT']];
    if (m.agg === 'CALC') return [['Profit', 'SUM'], ['Sales', 'SUM']];
    return [];
  }

  // VDS rejects a query that asks for the same field with the same aggregation twice, so a helper
  // reuses a visible column when there is one (e.g. "Profit (Sum)") and is only added otherwise.
  // Returns the extra fields to query; result aliases go into aliases['SUM|Profit'] etc.
  function planHelpers(V, aliases) {
    var extra = [];
    V.forEach(function (m) {
      helperNeeds(m).forEach(function (need) {
        var key = need[1] + '|' + need[0];
        if (aliases[key]) return;
        for (var i = 0; i < V.length; i++) {
          if (V[i].field === need[0] && V[i].agg === need[1]) { aliases[key] = resultKey(V[i]); return; }
        }
        aliases[key] = '__' + need[1].toLowerCase() + '__' + need[0];
        extra.push({ fieldCaption: need[0], function: need[1], fieldAlias: aliases[key] });
      });
    });
    return extra;
  }

  function derivable(m) { return m.agg !== 'MEDIAN' && m.agg !== 'COUNTD'; }

  function sumOf(raws, alias) {
    var t = null;
    raws.forEach(function (r) { var v = r[alias]; if (!isNull(v)) t = (t === null ? 0 : t) + Number(v); });
    return t;
  }

  function deriveTotal(m, raws) {
    var key = resultKey(m);
    if (m.agg === 'SUM' || m.agg === 'COUNT') return sumOf(raws, key);
    if (m.agg === 'MIN' || m.agg === 'MAX') {
      var best = null;
      raws.forEach(function (r) {
        var v = r[key];
        if (isNull(v)) return;
        v = Number(v);
        if (best === null || (m.agg === 'MIN' ? v < best : v > best)) best = v;
      });
      return best;
    }
    var al = result.helperAliases || {};
    if (m.agg === 'AVG') {
      var s = sumOf(raws, al['SUM|' + m.field]), c = sumOf(raws, al['COUNT|' + m.field]);
      return c ? s / c : null;
    }
    if (m.agg === 'CALC') {
      var p = sumOf(raws, al['SUM|Profit']), sa = sumOf(raws, al['SUM|Sales']);
      return sa ? p / sa : null;
    }
    return null;
  }

  function hasHard(V) { return V.some(function (m) { return !derivable(m); }); }

  // Totals and subtotals are aggregates over a prefix of the Rows fields (length p) and a prefix of
  // the Columns fields (length q). p = all Rows and q = all Columns is a data cell; p = 0 is the
  // grand-total row; q = 0 the grand-total column; anything in between is a subtotal.
  function subLevels(fields) {
    var out = [];
    for (var i = 0; i < fields.length - 1; i++) if (fields[i].sub) out.push(i + 1);
    return out;
  }

  // forQuery: only the levels actually shown. Otherwise, while any Rows subtotal is on, every Rows
  // level is computed (from the cells, so free) because grouped sorting orders each level by its total.
  function neededCombos(R, C, forQuery) {
    var nR = R.length, nC = C.length, ps = [nR], qs = [nC], out = [];
    var rowLevels = subLevels(R);
    if (!forQuery && rowLevels.length) { rowLevels = []; for (var i = 1; i < nR; i++) rowLevels.push(i); }
    Array.prototype.push.apply(ps, rowLevels);
    if (state.showTotal && nR > 0) ps.push(0);
    Array.prototype.push.apply(qs, subLevels(C));
    if (state.showColTotal && nC > 0) qs.push(0);
    ps.forEach(function (p) { qs.forEach(function (q) { if (p !== nR || q !== nC) out.push([p, q]); }); });
    return out;
  }

  function comboKey(rowVals, colVals) { return keyOf(rowVals) + '\u00a6' + keyOf(colVals); }

  function showRowSubs() { return result.vals.length > 0 && subLevels(result.rows).length > 0; }
  function showColSubs() { return result.vals.length > 0 && subLevels(result.cols).length > 0; }
  function showGrandRow() { return state.showTotal && result.rows.length > 0 && result.vals.length > 0; }
  function showGrandCol() { return state.showColTotal && result.cols.length > 0 && result.vals.length > 0; }

  // One query for the cells (Rows + Columns + Values + hidden total helpers). Totals and subtotals
  // are derived from the cells; only MEDIAN and COUNTD need a query per total/subtotal level.
  function run() {
    hideMessage();
    if (!ds) return;
    var R = state.rows.slice(), C = state.cols.slice(), V = state.vals.slice();
    if (!R.length && !C.length && !V.length) {
      reqSeq++;
      result = emptyResult(result.loadedAt);
      setLoading(false);
      renderResults();
      return;
    }
    var seq = ++reqSeq;
    var filters = buildFilters();
    var helperAliases = {};
    var main = { fields: R.concat(C, V).map(toVdsField).concat(planHelpers(V, helperAliases)) };
    if (filters.length) main.filters = filters;
    var hard = V.filter(function (m) { return !derivable(m); });
    var combos = (V.length && hard.length) ? neededCombos(R, C, true) : [];
    var optional = function (p) { return p.catch(function () { return null; }); };
    var hardQueries = combos.map(function (pq) {
      var q = { fields: R.slice(0, pq[0]).concat(C.slice(0, pq[1]), hard).map(toVdsField) };
      if (filters.length) q.filters = filters;
      return optional(vdsQuery(q));
    });

    Promise.all([vdsQuery(main)].concat(hardQueries)).then(function (res) {
      if (seq !== reqSeq) return;
      setBusyNote(false);
      result = emptyResult(new Date());
      result.rows = R; result.cols = C; result.vals = V;
      result.helperAliases = helperAliases;
      result.data = res[0];
      result.hardRows = {};
      combos.forEach(function (pq, i) { result.hardRows[pq.join(',')] = res[i + 1]; });
      state.page = 0;
      buildPivot();
      setLoading(false);
      renderResults();
      flushNotices();
    }).catch(function (err) {
      if (seq !== reqSeq) return;
      setLoading(false);
      setBusyNote(false);
      showMessage('error', friendlyError(err));
      renderResults();
    });
  }

  // Turn the long VDS rows into one table row per Rows combination with a cell per Columns
  // combination, work out every total/subtotal the table shows, then lay out the column and row
  // entries in display order.
  function buildPivot() {
    var R = result.rows, C = result.cols, V = result.vals, nR = R.length, nC = C.length;
    var colMap = {}, colKeys = [], rowMap = {}, rowList = [];
    (result.data || []).forEach(function (d) {
      var cv = C.map(function (c) { return nz(d[resultKey(c)]); });
      var ck = keyOf(cv);
      if (!colMap[ck]) { colMap[ck] = { vals: cv, key: ck }; colKeys.push(colMap[ck]); }
      var rv = R.map(function (c) { return nz(d[resultKey(c)]); });
      var rk = keyOf(rv);
      var row = rowMap[rk];
      if (!row) { row = rowMap[rk] = { vals: rv, key: rk, cells: {} }; rowList.push(row); }
      var cell = { raw: d };
      V.forEach(function (m) { cell[m.id] = nz(d[resultKey(m)]); });
      row.cells[ck] = cell;
    });
    var dirs = C.map(function (c) { return c.csort === -1 ? -1 : 1; });
    colKeys.sort(function (a, b) {
      for (var i = 0; i < dirs.length; i++) {
        var x = a.vals[i], y = b.vals[i];
        var c = (isNull(x) || isNull(y)) ? compareValues(x, y) : compareValues(x, y) * dirs[i];
        if (c) return c;
      }
      return 0;
    });

    var combos = {};
    if (V.length) {
      neededCombos(R, C, false).forEach(function (pq) {
        var p = pq[0], q = pq[1], groups = {};
        rowList.forEach(function (row) {
          Object.keys(row.cells).forEach(function (ck) {
            var k = comboKey(row.vals.slice(0, p), colMap[ck].vals.slice(0, q));
            (groups[k] = groups[k] || []).push(row.cells[ck].raw);
          });
        });
        var queried = null, hr = result.hardRows && result.hardRows[p + ',' + q];
        if (hr) {
          queried = {};
          var rd = R.slice(0, p), cd = C.slice(0, q);
          hr.forEach(function (r) {
            queried[comboKey(rd.map(function (c) { return nz(r[resultKey(c)]); }), cd.map(function (c) { return nz(r[resultKey(c)]); }))] = r;
          });
        }
        var map = {};
        Object.keys(groups).forEach(function (k) {
          var o = {};
          V.forEach(function (m) {
            if (derivable(m)) o[m.id] = deriveTotal(m, groups[k]);
            else { var qr = queried && queried[k]; o[m.id] = qr ? nz(qr[resultKey(m)]) : null; }
          });
          map[k] = o;
        });
        combos[p + ',' + q] = map;
      });
    }

    result.pivot = { colKeys: colKeys, colMap: colMap, rowList: rowList, combos: combos, colEntries: [], rowEntries: [] };
    result.pivot.colEntries = buildColEntries(colKeys, nC, showColSubs(), showGrandCol());
    var cellCols = (V.length || nC) ? result.pivot.colEntries.length * Math.max(V.length, 1) : 0;
    var leaves = nR + cellCols;
    result.tooWide = leaves > MAX_LEAF_COLUMNS ? leaves : 0;
    buildRowEntries();
  }

  // Value for a row entry × column entry × measure. undefined = no data for that combination
  // (shown blank); null = a real null (shown as a dash).
  function valueAt(re, ce, m) {
    var p = result.pivot, nR = result.rows.length, nC = result.cols.length;
    if (re.L === nR && ce.L === nC) {
      var c = re.row && re.row.cells[ce.ck];
      return c ? c[m.id] : undefined;
    }
    var combo = p.combos[re.L + ',' + ce.L];
    if (!combo) return undefined;
    var t = combo[comboKey(re.vals.slice(0, re.L), ce.vals.slice(0, ce.L))];
    return t ? nz(t[m.id]) : undefined;
  }

  // Column entries in display order: data columns, a subtotal after each Columns group (when on)
  // and the grand-total column last. L = number of Columns fields the entry is split by.
  function buildColEntries(colKeys, nC, withSubs, withGrand) {
    var out = [];
    var walk = function (keys, depth) {
      if (depth === nC) { keys.forEach(function (k) { out.push({ L: nC, vals: k.vals, ck: k.key }); }); return; }
      var i = 0;
      while (i < keys.length) {
        var j = i + 1;
        while (j < keys.length && samePrefix(keys[i].vals, keys[j].vals, depth + 1)) j++;
        var grp = keys.slice(i, j);
        walk(grp, depth + 1);
        if (withSubs && depth + 1 < nC && result.cols[depth].sub) out.push({ L: depth + 1, vals: grp[0].vals.slice(0, depth + 1) });
        i = j;
      }
    };
    walk(colKeys, 0);
    if (withGrand) out.push({ L: 0, vals: [] });
    return out;
  }

  function sortColEntry(s) {
    var vals;
    try { vals = JSON.parse(s.ck); } catch (e) { return null; }
    if (!Array.isArray(vals)) return null;
    var nC = result.cols.length;
    return vals.length === nC ? { L: nC, vals: vals, ck: s.ck } : { L: vals.length, vals: vals };
  }

  // Row entries in display order. Without row subtotals: one sorted list. With them: rows are
  // grouped level by level, each group sorted by its own subtotal (so a sort by Sales orders the
  // categories by category total, then the sub-categories within each), with a subtotal row after
  // each group.
  function buildRowEntries() {
    var p = result.pivot, nR = result.rows.length, s = state.sort;
    var m = s && s.type === 'val' ? byId(result.vals, s.mid) : null;
    var ce = m ? sortColEntry(s) : null;
    var di = s && s.type === 'dim' ? indexById(result.rows, s.id) : -1;
    var cmp = function (x, y) { return (isNull(x) || isNull(y)) ? compareValues(x, y) : compareValues(x, y) * s.dir; };
    var leaf = function (row) { return { L: nR, vals: row.vals, row: row }; };

    if (!showRowSubs()) {
      var flat = p.rowList.map(leaf);
      flat.sort(function (a, b) {
        if (m && ce) { var c = cmp(valueAt(a, ce, m), valueAt(b, ce, m)); if (c) return c; }
        else if (di >= 0) { var c2 = cmp(a.vals[di], b.vals[di]); if (c2) return c2; }
        return compareTuples(a.vals, b.vals);
      });
      p.rowEntries = flat;
      return;
    }

    var order = function (a, b, level) {
      if (m && ce) { var c = cmp(valueAt(a, ce, m), valueAt(b, ce, m)); if (c) return c; }
      else if (di === level) { var c2 = cmp(a.vals[level], b.vals[level]); if (c2) return c2; }
      return compareTuples(a.vals.slice(level), b.vals.slice(level));
    };
    var out = [];
    var group = function (rows, depth) {
      if (depth === nR - 1) {
        var leaves = rows.map(leaf);
        leaves.sort(function (a, b) { return order(a, b, depth); });
        Array.prototype.push.apply(out, leaves);
        return;
      }
      var map = {}, groups = [];
      rows.forEach(function (r) {
        var k = keyOf(r.vals.slice(0, depth + 1));
        if (!map[k]) { map[k] = { L: depth + 1, vals: r.vals.slice(0, depth + 1), rows: [] }; groups.push(map[k]); }
        map[k].rows.push(r);
      });
      groups.sort(function (a, b) { return order(a, b, depth); });
      groups.forEach(function (g) {
        group(g.rows, depth + 1);
        if (result.rows[depth].sub) out.push({ L: g.L, vals: g.vals, subtotal: true });
      });
    };
    group(p.rowList, 0);
    p.rowEntries = out;
  }

  // Reordering within a shelf needs no new query (unless MEDIAN/COUNTD totals depend on the order).
  function fieldsChanged() {
    noteChange();
    renderShelves();
    if (result.data && !loading && shelfIds(state) === shelfIds(result) && !hasHard(state.vals)) {
      result.rows = state.rows.slice();
      result.cols = state.cols.slice();
      result.vals = state.vals.slice();
      buildPivot();
      renderResults();
    } else {
      scheduleRun();
    }
  }

  // Total options: rebuild from the cells unless a MEDIAN / COUNTD total needs new queries.
  function totalsOptionChanged() {
    noteChange();
    if (hasHard(state.vals) && allFields().length) scheduleRun();
    else if (result.pivot) { buildPivot(); renderResults(); }
    else renderResults();
  }

  // ------------------------------------------------------------------------------------------
  // Datasource look-ups for filter cards
  // ------------------------------------------------------------------------------------------
  function loadOptions(field) {
    if (!optionCache[field]) {
      optionCache[field] = vdsQuery({ fields: [{ fieldCaption: field }] }).then(function (r) {
        var vals = [], seen = {};
        r.forEach(function (row) {
          var v = row[field];
          if (v === null || v === undefined || v === '') return;
          v = String(v);
          if (!seen[v]) { seen[v] = true; vals.push(v); }
        });
        vals.sort(function (a, b) { return collator.compare(a, b); });
        return vals;
      });
      optionCache[field].catch(function () { delete optionCache[field]; });
    }
    return optionCache[field];
  }

  function loadRange(field) {
    if (!rangeCache[field]) {
      rangeCache[field] = vdsQuery({ fields: [
        { fieldCaption: field, function: 'MIN', fieldAlias: 'lo' },
        { fieldCaption: field, function: 'MAX', fieldAlias: 'hi' }
      ] }).then(function (r) {
        var row = r[0] || {};
        var lo = parseIsoDate(row.lo), hi = parseIsoDate(row.hi);
        return { min: lo ? lo.iso : '', max: hi ? hi.iso : '' };
      });
      rangeCache[field].catch(function () { delete rangeCache[field]; });
    }
    return rangeCache[field];
  }

  // ------------------------------------------------------------------------------------------
  // Builder panel
  // ------------------------------------------------------------------------------------------
  function fillDimSelect(select) {
    clear(select);
    var groups = {};
    DIMENSIONS.forEach(function (d) {
      if (!isAvailable(d.name)) return;
      if (!groups[d.group]) { groups[d.group] = el('optgroup', { label: d.group }); select.appendChild(groups[d.group]); }
      groups[d.group].appendChild(el('option', { value: d.name }, d.name));
    });
  }

  function fillMeasureSelect() {
    var sel = $('mea-field');
    clear(sel);
    var g1 = el('optgroup', { label: 'Measures' });
    MEASURES.forEach(function (m) {
      if (isAvailable(m.name)) g1.appendChild(el('option', { value: 'm:' + m.name }, m.name));
    });
    sel.appendChild(g1);
    var g2 = el('optgroup', { label: 'Count of…' });
    DIMENSIONS.forEach(function (d) {
      if (!d.date && isAvailable(d.name)) g2.appendChild(el('option', { value: 'c:' + d.name }, 'Count of ' + d.name));
    });
    sel.appendChild(g2);
    fillAggSelect();
  }

  function fillAggSelect() {
    var v = $('mea-field').value || '';
    var sel = $('mea-agg');
    clear(sel);
    var aggs = COUNT_AGGS;
    if (v.indexOf('m:') === 0) {
      var m = findMeasure(v.slice(2));
      aggs = m ? m.aggs : STD_AGGS;
    }
    aggs.forEach(function (a) { sel.appendChild(el('option', { value: a }, AGG_LABEL[a])); });
    sel.disabled = aggs.length === 1;
  }

  function fillDatePartSelect() {
    var sel = $('dim-part');
    if (!sel.options.length) {
      DATE_GROUPS.forEach(function (g) {
        var og = el('optgroup');
        og.label = g.label;
        DATE_PARTS.forEach(function (p) { if (p.kind === g.kind) og.appendChild(el('option', { value: p.key }, p.label)); });
        sel.appendChild(og);
      });
    }
    var d = findDim($('dim-field').value);
    sel.hidden = !(d && d.date);
  }

  function fillFilterSelect() {
    var sel = $('filter-field');
    fillDimSelect(sel);
  }

  function note(msg) {
    var n = $('adder-note');
    n.textContent = msg || '';
    if (msg) setTimeout(function () { if (n.textContent === msg) n.textContent = ''; }, 3500);
  }

  function addField(spec, shelf) {
    var c = makeColumn(spec);
    var all = allFields();
    for (var i = 0; i < all.length; i++) {
      if (all[i].label === c.label) { note('“' + c.label + '” is already in the table.'); return; }
    }
    note('');
    state[shelf].push(c);
    fieldsChanged();
  }

  function acceptsField(shelf, c) { return !!c && (shelf === 'vals' ? c.type === 'measure' : c.type === 'dim'); }

  function moveField(id, to, idx) {
    var from = shelfOf(id);
    if (!from) return;
    var c = byId(state[from], id);
    if (!acceptsField(to, c)) return;
    var i = indexById(state[from], id);
    if (from === to && (idx === i || idx === i + 1)) return;      // dropped where it already is
    state[from].splice(i, 1);
    if (from === to && i < idx) idx--;
    idx = Math.max(0, Math.min(idx, state[to].length));
    state[to].splice(idx, 0, c);
    fieldsChanged();
  }

  function removeField(id) {
    var from = shelfOf(id);
    if (!from) return;
    state[from].splice(indexById(state[from], id), 1);
    if (state.sort && (state.sort.id === id || state.sort.mid === id)) state.sort = null;
    fieldsChanged();
  }

  function renderShelves() {
    SHELVES.forEach(function (name) {
      var ol = $('shelf-' + name);
      clear(ol);
      var arr = state[name];
      if (!arr.length) ol.appendChild(el('li', { className: 'shelf-empty' }, SHELF_EMPTY[name]));
      arr.forEach(function (c, i) { ol.appendChild(makePill(c, name, i, arr.length)); });
    });
    $('btn-clear').disabled = !allFields().length;
    updateRailSummary();
  }

  function makePill(c, shelf, i, n) {
    var li = el('li', { className: 'pill ' + (c.type === 'dim' ? 'dim' : 'mea'), draggable: 'true', 'data-id': String(c.id) });
    li.appendChild(el('span', { className: 'grip', 'aria-hidden': 'true' }, '⠿'));
    li.appendChild(el('span', { className: 'name', title: c.label }, c.label));
    li.appendChild(el('button', { type: 'button', className: 'icon-btn', title: 'Move up', 'aria-label': 'Move ' + c.label + ' up', disabled: i === 0, onclick: function () { moveField(c.id, shelf, i - 1); } }, '↑'));
    li.appendChild(el('button', { type: 'button', className: 'icon-btn', title: 'Move down', 'aria-label': 'Move ' + c.label + ' down', disabled: i === n - 1, onclick: function () { moveField(c.id, shelf, i + 2); } }, '↓'));
    if (c.type === 'dim') {
      var innermost = i === n - 1;
      var unit = shelf === 'rows' ? 'row' : 'column';
      var tip = innermost
        ? 'Subtotals not available: ' + c.label + ' is the innermost field on ' + SHELF_LABEL[shelf] + ', so each of its values is already a single ' + unit + (c.sub ? ' (its subtotal setting is kept for when it moves)' : '')
        : (c.sub ? 'Hide' : 'Show') + ' a subtotal ' + unit + ' for each ' + c.label;
      li.appendChild(el('button', {
        type: 'button', className: 'icon-btn sigma' + (c.sub ? ' on' : '') + (innermost ? ' inert' : ''),
        title: tip, 'aria-label': tip, 'aria-pressed': c.sub && !innermost ? 'true' : 'false', disabled: innermost,
        onclick: function () { c.sub = !c.sub; renderShelves(); totalsOptionChanged(); }
      }, 'Σ'));
      var other = shelf === 'rows' ? 'cols' : 'rows';
      li.appendChild(el('button', { type: 'button', className: 'icon-btn', title: 'Move to ' + SHELF_LABEL[other], 'aria-label': 'Move ' + c.label + ' to ' + SHELF_LABEL[other], onclick: function () { moveField(c.id, other, state[other].length); } }, '⇄'));
    }
    li.appendChild(el('button', { type: 'button', className: 'icon-btn', title: 'Remove', 'aria-label': 'Remove ' + c.label, onclick: function () { removeField(c.id); } }, '✕'));
    li.addEventListener('dragstart', function (e) {
      drag = { id: c.id };
      try { e.dataTransfer.setData('text/plain', c.label); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* ignore */ }
      li.classList.add('dragging');
      document.body.classList.add('is-dragging');
    });
    li.addEventListener('dragend', function () {
      drag = null;
      li.classList.remove('dragging');
      document.body.classList.remove('is-dragging');
      clearDropUi();
    });
    return li;
  }

  // HTML5 drag and drop between and within shelves. The move buttons on each field do the same
  // job for keyboards and touch screens, where native drag and drop is not available.
  var drag = null;
  var marker = null;

  function dropIndex(ol, y) {
    var pills = ol.querySelectorAll('.pill');
    for (var i = 0; i < pills.length; i++) {
      var r = pills[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return pills.length;
  }

  function showMarker(ol, idx) {
    if (!marker) marker = el('li', { className: 'drop-marker', 'aria-hidden': 'true' });
    var pills = ol.querySelectorAll('.pill');
    if (idx < pills.length) { if (pills[idx].previousSibling !== marker) ol.insertBefore(marker, pills[idx]); }
    else if (ol.lastChild !== marker) ol.appendChild(marker);
  }

  function clearDropUi() {
    if (marker && marker.parentNode) marker.parentNode.removeChild(marker);
    SHELVES.forEach(function (s) { $('shelf-' + s).classList.remove('over', 'reject'); });
  }

  function bindShelf(name) {
    var ol = $('shelf-' + name);
    ol.addEventListener('dragover', function (e) {
      if (!drag) return;
      var c = byId(allFields(), drag.id);
      if (!acceptsField(name, c)) { ol.classList.add('reject'); return; }
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
      SHELVES.forEach(function (s) { if (s !== name) $('shelf-' + s).classList.remove('over'); });
      ol.classList.add('over');
      showMarker(ol, dropIndex(ol, e.clientY));
    });
    ol.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && ol.contains(e.relatedTarget)) return;
      ol.classList.remove('over', 'reject');
      if (marker && marker.parentNode === ol) ol.removeChild(marker);
    });
    ol.addEventListener('drop', function (e) {
      if (!drag) return;
      e.preventDefault();
      var id = drag.id;
      var idx = dropIndex(ol, e.clientY);
      clearDropUi();
      moveField(id, name, idx);
    });
  }

  function addDimFromPicker(shelf) {
    var field = $('dim-field').value;
    if (!field) return;
    var d = findDim(field);
    addField({ type: 'dim', field: field, part: d && d.date ? $('dim-part').value : undefined }, shelf);
  }

  // ------------------------------------------------------------------------------------------
  // Filter cards
  // ------------------------------------------------------------------------------------------
  function addFilter(field, preset) {
    for (var i = 0; i < state.filters.length; i++) {
      if (state.filters[i].field === field) { if (!preset) note('There is already a filter on ' + field + '.'); return; }
    }
    var d = findDim(field);
    var f = { id: ++idSeq, field: field, kind: d && d.date ? 'date' : 'set', mode: 'values', values: [], exclude: false, text: '', min: '', max: '', search: '' };
    if (preset) {
      if (f.kind === 'date') {
        f.min = /^\d{4}-\d{2}-\d{2}$/.test(preset.a || '') ? preset.a : '';
        f.max = /^\d{4}-\d{2}-\d{2}$/.test(preset.b || '') ? preset.b : '';
      } else {
        f.mode = preset.m === 'c' ? 'contains' : 'values';
        f.values = Array.isArray(preset.v) ? preset.v.map(String) : [];
        f.text = typeof preset.c === 'string' ? preset.c : '';
        f.exclude = !!preset.x;
      }
    }
    state.filters.push(f);
    $('filter-list').appendChild(buildFilterCard(f));
    updateFilterSummary();
    if (!preset) noteChange();
  }

  function removeFilter(f, card) {
    state.filters = state.filters.filter(function (x) { return x !== f; });
    if (card && card.parentNode) card.parentNode.removeChild(card);
    updateFilterSummary();
    if (filterIsActive(f)) scheduleRun(); else noteChange();
  }

  function filterIsActive(f) {
    if (f.kind === 'date') return !!(f.min || f.max);
    if (f.mode === 'contains') return !!(f.text || '').trim();
    return f.values.length > 0;
  }

  function buildFilterCard(f) {
    var card = el('div', { className: 'filter-card' });
    var head = el('div', { className: 'filter-head' });
    head.appendChild(el('strong', null, f.field));
    head.appendChild(el('button', { type: 'button', className: 'icon-btn', 'aria-label': 'Remove filter on ' + f.field, title: 'Remove filter', onclick: function () { removeFilter(f, card); } }, '✕'));
    card.appendChild(head);
    var body = el('div');
    card.appendChild(body);
    if (f.kind === 'date') buildDateFilter(f, body);
    else buildSetFilter(f, body);
    return card;
  }

  function buildDateFilter(f, body) {
    var grid = el('div', { className: 'date-grid' });
    var fromId = 'f' + f.id + '-from', toId = 'f' + f.id + '-to';
    var from = el('input', { type: 'date', id: fromId });
    var to = el('input', { type: 'date', id: toId });
    grid.appendChild(el('label', { 'for': fromId }, 'From'));
    grid.appendChild(from);
    grid.appendChild(el('label', { 'for': toId }, 'To'));
    grid.appendChild(to);
    body.appendChild(grid);
    var hint = el('p', { className: 'small-hint' }, 'Loading date range…');
    body.appendChild(hint);

    var range = { min: '', max: '' };
    function validate() {
      if (f.min && f.max && f.min > f.max) { hint.className = 'small-hint warn'; hint.textContent = '“From” is after “To”, so no rows will match.'; }
      else if (range.min) { hint.className = 'small-hint'; hint.textContent = 'Data runs ' + fmtDay(parseIsoDate(range.min)) + ' – ' + fmtDay(parseIsoDate(range.max)) + '. Leave a box blank for no limit.'; }
      else { hint.className = 'small-hint'; hint.textContent = 'Leave a box blank for no limit.'; }
    }
    function onChange() {
      f.min = from.value || '';
      f.max = to.value || '';
      validate();
      updateFilterSummary();
      scheduleRun();
    }
    from.value = f.min;
    to.value = f.max;
    validate();
    from.onchange = onChange;
    to.onchange = onChange;
    loadRange(f.field).then(function (r) {
      range = r;
      if (r.min) { from.min = r.min; to.min = r.min; }
      if (r.max) { from.max = r.max; to.max = r.max; }
      validate();
    }).catch(function () { validate(); });
  }

  function buildSetFilter(f, body) {
    var controls = el('div', { className: 'filter-controls' });
    var modeSel = el('select', { 'aria-label': 'Filter type for ' + f.field });
    modeSel.appendChild(el('option', { value: 'values' }, 'Pick values'));
    modeSel.appendChild(el('option', { value: 'contains' }, 'Contains text'));
    var incSel = el('select', { 'aria-label': 'Include or exclude' });
    incSel.appendChild(el('option', { value: 'include' }, 'Include'));
    incSel.appendChild(el('option', { value: 'exclude' }, 'Exclude'));
    controls.appendChild(modeSel);
    controls.appendChild(incSel);
    body.appendChild(controls);

    var valuesBox = el('div', { className: 'filter-values' });
    var containsBox = el('div', { className: 'filter-contains', hidden: true });
    body.appendChild(valuesBox);
    body.appendChild(containsBox);

    // --- "Contains text" mode
    var textInput = el('input', { type: 'text', placeholder: 'e.g. Chair', 'aria-label': f.field + ' contains' });
    containsBox.appendChild(textInput);
    var textTimer = null;
    textInput.oninput = function () {
      clearTimeout(textTimer);
      textTimer = setTimeout(function () { f.text = textInput.value; updateFilterSummary(); scheduleRun(); }, 300);
    };

    // --- "Pick values" mode
    var search = el('input', { type: 'search', placeholder: 'Search values…', 'aria-label': 'Search ' + f.field + ' values' });
    var list = el('div', { className: 'value-list', role: 'group', 'aria-label': f.field + ' values' });
    var actions = el('div', { className: 'value-actions' });
    var summary = el('span', null, '');
    var links = el('span', { className: 'links' });
    var allBtn = el('button', { type: 'button', className: 'link' }, 'Select shown');
    var noneBtn = el('button', { type: 'button', className: 'link' }, 'Clear');
    links.appendChild(allBtn);
    links.appendChild(noneBtn);
    actions.appendChild(summary);
    actions.appendChild(links);
    valuesBox.appendChild(search);
    valuesBox.appendChild(list);
    valuesBox.appendChild(actions);

    var options = null;
    var shown = [];

    function updateSummary() {
      if (!options) { summary.textContent = ''; return; }
      summary.textContent = f.values.length ? f.values.length + ' of ' + NF.int.format(options.length) + ' selected' : 'None selected (no filter)';
    }

    function renderList() {
      clear(list);
      if (!options) { list.appendChild(el('div', { className: 'more' }, 'Loading values…')); return; }
      var q = (f.search || '').toLowerCase();
      var selected = {};
      f.values.forEach(function (v) { selected[v] = true; });
      var matches = options.filter(function (v) { return !q || v.toLowerCase().indexOf(q) !== -1; });
      // selected values first so they stay visible in long lists
      matches.sort(function (a, b) {
        var sa = selected[a] ? 0 : 1, sb = selected[b] ? 0 : 1;
        return sa - sb || collator.compare(a, b);
      });
      shown = matches.slice(0, VALUE_LIST_LIMIT);
      shown.forEach(function (v) {
        var cb = el('input', { type: 'checkbox' });
        cb.checked = !!selected[v];
        cb.onchange = function () {
          if (cb.checked) { if (f.values.indexOf(v) === -1) f.values.push(v); }
          else f.values = f.values.filter(function (x) { return x !== v; });
          updateSummary();
          updateFilterSummary();
          scheduleRun();
        };
        var lab = el('label');
        lab.appendChild(cb);
        lab.appendChild(el('span', null, v));
        list.appendChild(lab);
      });
      if (!matches.length) list.appendChild(el('div', { className: 'more' }, 'No matching values.'));
      else if (matches.length > shown.length) {
        list.appendChild(el('div', { className: 'more' }, 'Showing ' + shown.length + ' of ' + NF.int.format(matches.length) + ' — type to narrow the list.'));
      }
      updateSummary();
    }

    search.oninput = function () { f.search = search.value; renderList(); };
    allBtn.onclick = function () {
      var changed = false;
      shown.forEach(function (v) { if (f.values.indexOf(v) === -1) { f.values.push(v); changed = true; } });
      renderList();
      updateFilterSummary();
      if (changed) scheduleRun();
    };
    noneBtn.onclick = function () {
      var had = f.values.length > 0;
      f.values = [];
      renderList();
      updateFilterSummary();
      if (had) scheduleRun();
    };

    modeSel.onchange = function () {
      var wasActive = filterIsActive(f);
      f.mode = modeSel.value;
      valuesBox.hidden = f.mode !== 'values';
      containsBox.hidden = f.mode !== 'contains';
      updateFilterSummary();
      if (wasActive || filterIsActive(f)) scheduleRun();
    };
    incSel.onchange = function () {
      f.exclude = incSel.value === 'exclude';
      updateFilterSummary();
      if (filterIsActive(f)) scheduleRun();
    };

    modeSel.value = f.mode;
    incSel.value = f.exclude ? 'exclude' : 'include';
    textInput.value = f.text;
    valuesBox.hidden = f.mode !== 'values';
    containsBox.hidden = f.mode !== 'contains';

    renderList();
    loadOptions(f.field).then(function (vals) {
      options = vals;
      if (f.values.length) {
        var known = {};
        vals.forEach(function (v) { known[v] = true; });
        var missing = f.values.filter(function (v) { return !known[v]; });
        if (missing.length) {
          f.values = f.values.filter(function (v) { return known[v]; });
          addNotice('The saved ' + f.field + ' filter included ' + missing.length + (missing.length === 1 ? ' value that no longer exists' : ' values that no longer exist') + ' (' + missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : '') + '), so ' + (missing.length === 1 ? 'it was' : 'they were') + ' removed.');
          updateFilterSummary();
          scheduleRun();
        }
      }
      renderList();
    })
      .catch(function (err) {
        clear(list);
        list.appendChild(el('div', { className: 'more' }, 'Could not load values: ' + errText(err) + '. Try “Contains text” instead.'));
      });
  }

  function updateFilterSummary() {
    var parts = describeFilters();
    $('filters-summary').textContent = parts.length ? 'Filtered: ' + parts.join(' · ') : 'No filters';
    updateRailSummary();
  }

  // ------------------------------------------------------------------------------------------
  // Collapsible builder panel. A viewer preference, not part of the saved table layout, so hiding
  // the panel does not mark the view as changed.
  // ------------------------------------------------------------------------------------------
  function updateRailSummary() {
    var bits = [];
    if (state.rows.length) bits.push('Rows ' + state.rows.length);
    if (state.cols.length) bits.push('Columns ' + state.cols.length);
    if (state.vals.length) bits.push('Values ' + state.vals.length);
    var f = state.filters.filter(filterIsActive).length;
    if (f) bits.push('Filters ' + f);
    $('rail-summary').textContent = bits.join(' · ');
  }

  function setPanelCollapsed(collapsed, moveFocus) {
    var layout = $('layout'), builder = $('builder'), rail = $('panel-show'), hide = $('panel-hide');
    if (collapsed) layout.classList.add('collapsed'); else layout.classList.remove('collapsed');
    rail.hidden = !collapsed;
    hide.setAttribute('aria-expanded', String(!collapsed));
    rail.setAttribute('aria-expanded', String(!collapsed));
    if ('inert' in builder) builder.inert = collapsed;
    else if (collapsed) builder.setAttribute('aria-hidden', 'true'); else builder.removeAttribute('aria-hidden');
    if (moveFocus) (collapsed ? rail : hide).focus();
  }

  // ------------------------------------------------------------------------------------------
  // Results table
  // ------------------------------------------------------------------------------------------
  function setLoading(on) {
    loading = on;
    var s = $('status');
    if (on) s.classList.add('loading'); else s.classList.remove('loading');
  }

  function showMessage(kind, text) {
    var m = $('message');
    m.className = 'message ' + kind;
    m.textContent = text;
    m.hidden = false;
  }
  function hideMessage() { $('message').hidden = true; }

  function fmtTime(d) {
    return d ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  }

  function samePrefix(a, b, n) {
    for (var i = 0; i < n; i++) if (keyOf([a[i]]) !== keyOf([b[i]])) return false;
    return true;
  }

  function colEntryText(e) {
    if (e.L === 0) return 'Grand total';
    var parts = [];
    for (var i = 0; i < e.L; i++) { var t = displayValue(result.cols[i], e.vals[i]); parts.push(t === null ? 'Null' : t); }
    if (e.L < result.cols.length) parts.push('Total');
    return parts.join(' | ');
  }

  // Header model shared by the on-screen table and the Excel copy: one header row per Columns
  // field (values spanning their sub-columns; a subtotal or grand-total column is labelled
  // "Total" / "Grand total" at the first level past its prefix and spans down), then a leaf row.
  function headerModel(includeTotals, screen) {
    var R = result.rows, C = result.cols, V = result.vals, nC = C.length;
    var entries = result.pivot.colEntries.filter(function (e) { return includeTotals || e.L === nC; });
    var nV = Math.max(V.length, 1);
    var showCells = V.length > 0 || nC > 0;
    var rows = [];
    for (var i = 0; i < nC; i++) {
      var cells = [];
      // The Columns field's name sits in the corner, over the Rows headings. On screen it is the
      // sort control for that field's values, so it is shown even with nothing on Rows.
      if (R.length || screen) cells.push({ text: C[i].label, colspan: Math.max(R.length, 1), cls: 'corner', colField: C[i] });
      var j = 0;
      while (j < entries.length) {
        var e = entries[j];
        if (e.L < i) { j++; continue; }
        if (e.L === i) {
          cells.push({ text: e.L === 0 ? 'Grand total' : 'Total', colspan: nV, rowspan: nC - i, cls: 'group total' });
          j++;
          continue;
        }
        var k = j + 1;
        while (k < entries.length && entries[k].L > i && samePrefix(e.vals, entries[k].vals, i + 1)) k++;
        var t = displayValue(C[i], e.vals[i]);
        cells.push({ text: t === null ? 'Null' : t, colspan: (k - j) * nV, cls: 'group' });
        j = k;
      }
      rows.push(cells);
    }
    var leaf = [];
    if (screen && !R.length && nC) leaf.push({ kind: 'label', text: '' });
    R.forEach(function (c, idx) { leaf.push({ kind: 'dim', c: c, idx: idx, text: c.label, numeric: false, sort: { type: 'dim', id: c.id } }); });
    if (showCells) {
      entries.forEach(function (e) {
        if (V.length) V.forEach(function (m) { leaf.push({ kind: 'val', ce: e, m: m, text: m.label, numeric: true, measure: true, total: e.L < nC, sort: { type: 'val', mid: m.id, ck: keyOf(e.vals) } }); });
        else leaf.push({ kind: 'presence', ce: e, text: '', numeric: false });
      });
    }
    rows.push(leaf);
    return { rows: rows, leaf: leaf };
  }

  function sortLabel(h) {
    if (h.kind === 'val' && result.cols.length) return h.m.label + ' for ' + colEntryText(h.ce);
    return h.text;
  }

  function dataRowCount() {
    var nR = result.rows.length;
    return result.pivot ? result.pivot.rowEntries.filter(function (e) { return e.L === nR; }).length : 0;
  }

  function canCopy() { return !!(result.pivot && result.pivot.rowEntries.length && !result.tooWide); }

  // One table row: a data row, a subtotal row ("Total" under its group) or the grand-total row.
  function rowElement(re, leaves) {
    var nR = result.rows.length;
    var tr = el('tr', { className: re.L < nR ? (re.L === 0 ? 'grand' : 'subtotal') : null });
    if (re.L < nR) {
      for (var i = 0; i < re.L; i++) {
        var lt = displayValue(result.rows[i], re.vals[i]);
        tr.appendChild(el('td', null, lt === null ? '–' : lt));
      }
      tr.appendChild(el('td', { className: 'total-label', colspan: nR - re.L > 1 ? String(nR - re.L) : null }, re.L === 0 ? 'Grand total' : 'Total'));
    }
    leaves.forEach(function (h) {
      if (h.kind === 'label') { tr.appendChild(el('td')); return; }
      if (h.kind === 'dim') {
        if (re.L === nR) {
          var dv = displayValue(h.c, re.vals[h.idx]);
          tr.appendChild(el('td', { className: dv === null ? 'null' : null }, dv === null ? '–' : dv));
        }
        return;
      }
      if (h.kind === 'presence') {
        var has = re.row && re.row.cells[h.ce.ck];
        tr.appendChild(el('td', { className: 'presence' }, has ? '●' : ''));
        return;
      }
      var v = valueAt(re, h.ce, h.m);
      if (v === undefined) { tr.appendChild(el('td', { className: 'num' + (h.total ? ' total' : '') })); return; }
      var shown = displayValue(h.m, v);
      var cls = ['num'];
      if (h.total) cls.push('total');
      if (shown === null) cls.push('null');
      if (isNegative(h.m, v)) cls.push('neg');
      tr.appendChild(el('td', { className: cls.join(' ') }, shown === null ? '–' : shown));
    });
    return tr;
  }

  function renderResults() {
    var grid = $('grid'), thead = grid.tHead, tbody = grid.tBodies[0], tfoot = grid.tFoot, empty = $('empty');
    clear(thead); clear(tbody); clear(tfoot); clear(empty);

    var prov = 'Live from ' + (ds ? ds.name : DS_NAME);
    if (result.loadedAt) prov += ' · refreshed ' + fmtTime(result.loadedAt);
    $('provenance').textContent = prov;
    ['btn-export', 'btn-copy', 'btn-copy-excel'].forEach(function (id) { $(id).disabled = !canCopy(); });

    function showEmpty(title, text, keepGrid) {
      empty.appendChild(el('strong', null, title));
      empty.appendChild(document.createTextNode(text));
      empty.hidden = false;
      grid.hidden = !keepGrid;
      clear($('pager'));
    }

    if (!allFields().length) {
      $('status').textContent = 'No fields selected';
      showEmpty('Start building your table', 'Use the table builder to add dimensions to Rows or Columns and measures to Values.');
      return;
    }
    var p = result.pivot;
    if (!p) { $('status').textContent = 'Running query…'; grid.hidden = true; empty.hidden = true; return; }
    if (result.tooWide) {
      $('status').textContent = NF.int.format(result.tooWide) + ' columns';
      showEmpty('Too many columns to show', 'This layout makes ' + NF.int.format(result.tooWide) + ' columns, more than the ' + MAX_LEAF_COLUMNS + ' the table can show. Filter the data, use a coarser date level, turn off some column subtotals (Σ), or move a dimension back to Rows.');
      return;
    }

    var model = headerModel(true, true);
    var entries = p.rowEntries;
    var n = dataRowCount();
    $('status').textContent = NF.int.format(n) + (n === 1 ? ' row' : ' rows') + ' · ' + model.leaf.length + (model.leaf.length === 1 ? ' column' : ' columns');

    model.rows.forEach(function (cells, ri) {
      var tr = el('tr');
      if (ri < model.rows.length - 1) {
        cells.forEach(function (h) {
          var th = el('th', { scope: 'colgroup', className: h.cls, colspan: h.colspan > 1 ? String(h.colspan) : null, rowspan: h.rowspan > 1 ? String(h.rowspan) : null });
          if (h.colField) {
            var cf = h.colField;
            var dirText = cf.csort === -1 ? 'Z–A' : 'A–Z';
            th.setAttribute('aria-sort', cf.csort === -1 ? 'descending' : (cf.csort === 1 ? 'ascending' : 'none'));
            var b = el('button', { type: 'button', className: 'th-btn', title: 'Order ' + cf.label + ' across the top (now ' + dirText + ')' });
            b.appendChild(el('span', null, h.text));
            b.appendChild(el('span', { className: 'arrow', 'aria-hidden': 'true' }, cf.csort === -1 ? '▼' : (cf.csort === 1 ? '▲' : '↕')));
            b.onclick = function () { cycleColSort(cf); };
            th.appendChild(b);
          } else {
            th.textContent = h.text;
          }
          tr.appendChild(th);
        });
      } else {
        cells.forEach(function (h) {
          var sorted = !!(state.sort && h.sort && sortEquals(state.sort, h.sort));
          var cls = [];
          if (h.numeric) cls.push('num');
          if (h.total) cls.push('total');
          var th = el('th', { scope: 'col', className: cls.join(' ') || null, 'aria-sort': h.sort ? (sorted ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none') : null });
          if (h.sort) {
            var btn = el('button', { type: 'button', className: 'th-btn', title: 'Sort by ' + sortLabel(h) });
            var arrow = el('span', { className: 'arrow', 'aria-hidden': 'true' }, sorted ? (state.sort.dir === 1 ? '▲' : '▼') : '↕');
            if (h.numeric) { btn.appendChild(arrow); btn.appendChild(el('span', null, h.text)); }
            else { btn.appendChild(el('span', null, h.text)); btn.appendChild(arrow); }
            btn.onclick = function () { cycleSort(h.sort, !!h.measure); };
            th.appendChild(btn);
          } else {
            th.appendChild(el('span', { className: 'th-plain' }, h.text));
          }
          tr.appendChild(th);
        });
      }
      thead.appendChild(tr);
    });

    if (!entries.length) {
      showEmpty('No rows', 'Nothing matches the current filters.', true);
      return;
    }
    empty.hidden = true;
    grid.hidden = false;

    var pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    if (state.page >= pages) state.page = pages - 1;
    var start = state.page * PAGE_SIZE;
    var slice = entries.slice(start, start + PAGE_SIZE);
    var frag = document.createDocumentFragment();
    slice.forEach(function (re) { frag.appendChild(rowElement(re, model.leaf)); });
    tbody.appendChild(frag);

    if (showGrandRow()) tfoot.appendChild(rowElement({ L: 0, vals: [] }, model.leaf));

    renderPager(entries.length, pages, start, slice.length);
  }

  function renderPager(total, pages, start, count) {
    var p = $('pager');
    clear(p);
    if (pages <= 1) return;
    var prev = el('button', { type: 'button', className: 'btn small', disabled: state.page === 0 }, '‹ Previous');
    var next = el('button', { type: 'button', className: 'btn small', disabled: state.page >= pages - 1 }, 'Next ›');
    prev.onclick = function () { state.page--; renderResults(); $('table-wrap').scrollTop = 0; };
    next.onclick = function () { state.page++; renderResults(); $('table-wrap').scrollTop = 0; };
    p.appendChild(el('span', null, 'Rows ' + NF.int.format(start + 1) + '–' + NF.int.format(start + count) + ' of ' + NF.int.format(total)));
    p.appendChild(prev);
    p.appendChild(next);
  }

  // Columns field values: first click Z–A, then A–Z, then back to the default (A–Z, unmarked).
  // Only the column order changes, so no new query is needed.
  function cycleColSort(c) {
    c.csort = c.csort === 0 ? -1 : (c.csort === -1 ? 1 : 0);
    noteChange();
    if (result.pivot) { buildPivot(); renderResults(); }
  }

  // Click a header: measures sort high-to-low first, dimensions A–Z first; a third click clears.
  function cycleSort(spec, isMeasure) {
    if (!state.sort || !sortEquals(state.sort, spec)) {
      state.sort = { type: spec.type, id: spec.id, mid: spec.mid, ck: spec.ck, dir: isMeasure ? -1 : 1 };
    } else if ((state.sort.dir === -1) === isMeasure) {
      state.sort.dir = -state.sort.dir;
    } else {
      state.sort = null;
    }
    state.page = 0;
    noteChange();
    if (result.pivot) buildRowEntries();
    renderResults();
  }

  // ------------------------------------------------------------------------------------------
  // Export: CSV text and Excel-ready (tab-separated) text
  //
  // Tableau Cloud serves extension pages with CSP "sandbox allow-scripts allow-popups
  // allow-popups-to-escape-sandbox" (no allow-downloads, no allow-same-origin). Every way of
  // saving a file from inside that sandbox -- Blob/data links, pop-ups to blob/data URLs, writing
  // into an about:blank pop-up -- is blocked, so the file download is only offered when the page
  // is NOT sandboxed (window.origin !== "null"). Copying to the clipboard works, so that is the
  // primary export route on Tableau Cloud.
  // ------------------------------------------------------------------------------------------
  var SANDBOXED = String(window.origin) === 'null';

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    // Neutralise spreadsheet formula injection for text values (numbers keep their minus sign).
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function tsvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v).replace(/[\t\r\n]+/g, ' ');
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;
    return s;
  }

  // Copies hold the data cells, plus totals and subtotals when "Include totals in copies" is on.
  // Pivoted column headings are flattened ("2024 | West | Sales (Sum)") in the plain text and kept
  // as spanned headings in the Excel table.
  function copyModel() {
    var nR = result.rows.length, inc = state.copyTotals;
    var entries = result.pivot.rowEntries.filter(function (e) { return inc || e.L === nR; });
    if (inc && showGrandRow()) entries = entries.concat([{ L: 0, vals: [] }]);
    return { model: headerModel(inc), entries: entries };
  }

  function leafExportLabel(h) {
    if (h.kind === 'dim') return h.c.label;
    if (h.kind === 'presence') return colEntryText(h.ce);
    return result.cols.length ? colEntryText(h.ce) + ' | ' + h.m.label : h.m.label;
  }

  function rowRaw(re, leaves) {
    var nR = result.rows.length, out = [];
    leaves.forEach(function (h) {
      if (h.kind === 'dim') {
        if (re.L === nR || h.idx < re.L) out.push(rawValue(h.c, re.vals[h.idx]));
        else if (h.idx === re.L) out.push(re.L === 0 ? 'Grand total' : 'Total');
        else out.push('');
        return;
      }
      if (h.kind === 'presence') { out.push(re.row && re.row.cells[h.ce.ck] ? 1 : ''); return; }
      var v = valueAt(re, h.ce, h.m);
      out.push(v === undefined ? '' : rawValue(h.m, v));
    });
    return out;
  }

  function buildText(cellFn, sep) {
    var cm = copyModel(), leaves = cm.model.leaf;
    var lines = [leaves.map(function (h) { return cellFn(leafExportLabel(h)); }).join(sep)];
    cm.entries.forEach(function (re) { lines.push(rowRaw(re, leaves).map(cellFn).join(sep)); });
    return lines.join('\r\n') + '\r\n';
  }

  function buildCsv() { return buildText(csvCell, ','); }
  function buildTsv() { return buildText(tsvCell, '\t'); }

  function csvFileName() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return 'superstore-table-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.csv';
  }

  function exportCsv() {
    if (!canCopy()) return;
    var csv = buildCsv();
    try {
      var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
      if (window.navigator && typeof window.navigator.msSaveOrOpenBlob === 'function') {
        window.navigator.msSaveOrOpenBlob(blob, csvFileName());
      } else {
        var url = URL.createObjectURL(blob);
        var a = el('a', { href: url, download: csvFileName(), rel: 'noopener' });
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      }
      showMessage('info', 'CSV download started (' + rowsText() + ').');
    } catch (err) {
      showCsvFallback(csv);
    }
  }

  function htmlEscape(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // An HTML table on the clipboard is what Excel and Google Sheets use when pasting, so every value
  // lands in its own cell whichever button was pressed. Text columns are marked as text
  // (mso-number-format) so Excel keeps leading zeros and does not turn codes into dates.
  function buildHtmlTable() {
    var cm = copyModel(), model = cm.model;
    var textStyle = ' style="mso-number-format:\'\\@\'"';
    var out = ['<html><head><meta charset="utf-8"></head><body><table><thead>'];
    model.rows.forEach(function (cells) {
      out.push('<tr>');
      cells.forEach(function (h) {
        out.push('<th' + (h.colspan > 1 ? ' colspan="' + h.colspan + '"' : '') + (h.rowspan > 1 ? ' rowspan="' + h.rowspan + '"' : '') + '>' + htmlEscape(h.text) + '</th>');
      });
      out.push('</tr>');
    });
    out.push('</thead><tbody>');
    cm.entries.forEach(function (re) {
      var raw = rowRaw(re, model.leaf);
      var bold = re.L < result.rows.length ? ' style="font-weight:bold"' : '';
      out.push('<tr' + bold + '>');
      model.leaf.forEach(function (h, i) {
        var isText = h.kind === 'dim' && (!h.c.date || isNamedPart(h.c));
        out.push('<td' + (isText ? textStyle : '') + '>' + htmlEscape(raw[i]) + '</td>');
      });
      out.push('</tr>');
    });
    out.push('</tbody></table></body></html>');
    return out.join('');
  }

  // Copy plain text plus an HTML table. Tries the async Clipboard API with both formats, then the
  // legacy copy-event route (also both formats), then plain text only, then the select-and-copy box.
  function copyTable(plain, onDone) {
    var html = buildHtmlTable();

    var legacy = function () {
      var ta = el('textarea');
      ta.value = plain;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var handler = function (e) {
        if (!e.clipboardData) return;
        e.clipboardData.setData('text/plain', plain);
        e.clipboardData.setData('text/html', html);
        e.preventDefault();
      };
      document.addEventListener('copy', handler);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.removeEventListener('copy', handler);
      document.body.removeChild(ta);
      if (ok) { onDone(); return; }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(plain).then(onDone, function () { showCsvFallback(plain); });
      } else {
        showCsvFallback(plain);
      }
    };

    if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof window.ClipboardItem === 'function') {
      var item;
      try {
        item = new window.ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' })
        });
      } catch (e) { item = null; }
      if (item) { navigator.clipboard.write([item]).then(onDone, legacy); return; }
    }
    legacy();
  }

  function rowsText() {
    var n = dataRowCount();
    return NF.int.format(n) + (n === 1 ? ' row' : ' rows');
  }

  function copyForExcel() {
    if (!canCopy()) return;
    copyTable(buildTsv(), function () {
      showMessage('info', 'Copied ' + rowsText() + '. In Excel or Google Sheets, click cell A1 and paste (Ctrl+V, or Cmd+V on a Mac). Each value lands in its own cell.');
    });
  }

  function copyCsv() {
    if (!canCopy()) return;
    copyTable(buildCsv(), function () {
      showMessage('info', 'Copied ' + rowsText() + '. Pasted into Excel or Google Sheets it fills the cells; pasted into Notepad (or TextEdit in plain-text mode) it is CSV text you can save with a name ending in .csv.');
    });
  }

  function showCsvFallback(text) {
    var box = $('csv-fallback');
    var ta = $('csv-text');
    ta.value = text;
    box.hidden = false;
    ta.focus();
    ta.select();
  }

  // ------------------------------------------------------------------------------------------
  // Saved layouts (via the "Table Layout" workbook parameter and Tableau custom views)
  //
  // Every change to columns, filters, sort or the grand-total option is written (debounced) to the
  // string parameter "Table Layout" as compact JSON. Tableau treats a parameter change as a change
  // to the view, so its "Save custom view" button appears; a custom view stores the parameter value,
  // and reopening it gives the value back to the app on load (or via ParameterChanged when switching
  // views without a reload). The default layout is stored as "" so the original view stays clean.
  // ------------------------------------------------------------------------------------------
  var LAYOUT_PARAM = 'Table Layout';
  var layoutParam = null;
  var lastParamValue = '';
  var recentWrites = [];
  var saveTimer = null;
  var suppressSave = false;
  var defaultLayout = '';
  var notices = [];

  function addNotice(msg) { notices.push(msg); }
  function flushNotices() {
    if (!notices.length) return;
    showMessage('info', notices.join(' '));
    notices = [];
  }

  function serField(c) {
    if (c.type === 'dim') {
      var o = c.date ? { f: c.field, p: c.part } : { f: c.field };
      if (c.sub) o.s = 1;
      if (c.csort) o.o = c.csort;
      return o;
    }
    return { f: c.field, a: c.agg };
  }

  // Layout format v2: r / k / m = Rows / Columns / Values fields; f = filters; s = sort
  // (t 'r' row field, 'v' value column: measure i + column values k, where fewer values than
  // Columns fields means a subtotal column and [] the grand-total column; older layouts may hold
  // t 'g' for the grand-total column); t: 0 = no grand-total row; u: 0 = no grand-total column;
  // xt: 1 = include totals in copies. A Rows/Columns field with s: 1 has its subtotal (Σ) on, and
  // o: -1 / 1 sets the order of its values when it is on Columns (Z–A / A–Z); older
  // layouts may hold rs / cs: 1 (subtotals for a whole shelf), read as Σ on every non-innermost field.
  function serializeLayout(st) {
    st = st || state;
    var o = { v: 2 };
    if (st.rows.length) o.r = st.rows.map(serField);
    if (st.cols.length) o.k = st.cols.map(serField);
    if (st.vals.length) o.m = st.vals.map(serField);
    var fl = (st.filters || []).map(function (f) {
      if (f.kind === 'date') return { f: f.field, a: f.min || undefined, b: f.max || undefined };
      return {
        f: f.field,
        m: f.mode === 'contains' ? 'c' : undefined,
        v: f.values.length ? f.values.slice() : undefined,
        c: f.text ? f.text : undefined,
        x: f.exclude ? 1 : undefined
      };
    });
    if (fl.length) o.f = fl;
    var s = st.sort;
    if (s && s.type === 'dim') {
      var ri = indexById(st.rows, s.id);
      if (ri >= 0) o.s = { t: 'r', i: ri, d: s.dir };
    } else if (s) {
      var mi = indexById(st.vals, s.mid);
      if (mi >= 0) { try { o.s = { t: 'v', i: mi, k: JSON.parse(s.ck), d: s.dir }; } catch (e) { /* skip */ } }
    }
    if (!st.showTotal) o.t = 0;
    if (!st.showColTotal) o.u = 0;
    if (st.copyTotals) o.xt = 1;
    if (st.theme) o.th = themeById(st.theme).code;
    return JSON.stringify(o);
  }

  function noteChange() {
    if (suppressSave || !layoutParam) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveLayout, 600);
  }

  function saveLayout() {
    if (!layoutParam) return;
    var s = serializeLayout();
    if (s === defaultLayout) s = '';
    if (s === lastParamValue) return;
    lastParamValue = s;
    var now = Date.now();
    recentWrites = recentWrites.filter(function (w) { return now - w.t < 10000; });
    recentWrites.push({ v: s, t: now });
    layoutParam.changeValueAsync(s).catch(function (err) {
      showMessage('info', 'This layout could not be stored for saving as a custom view (' + errText(err) + '). Try selecting fewer filter values.');
    });
  }

  // Turn a saved field into a column spec, or null if it is no longer valid.
  function validDim(s) {
    if (!s || typeof s.f !== 'string' || !isAvailable(s.f)) return null;
    var d = findDim(s.f);
    if (!d) return null;
    var spec = d.date ? { type: 'dim', field: s.f, part: findPart(s.p).key } : { type: 'dim', field: s.f };
    if (s.s === 1) spec.sub = true;
    if (s.o === -1 || s.o === 1) spec.csort = s.o;
    return spec;
  }

  function validMeasure(s) {
    if (!s || typeof s.f !== 'string' || !isAvailable(s.f)) return null;
    var m = findMeasure(s.f);
    if (m && m.aggs.indexOf(s.a) !== -1) return { type: 'measure', field: s.f, agg: s.a };
    var d = findDim(s.f);
    if (d && !d.date && COUNT_AGGS.indexOf(s.a) !== -1) return { type: 'measure', field: s.f, agg: s.a };
    return null;
  }

  // Layouts saved before shelves existed (v1: one mixed column list) open with their dimensions on
  // Rows and their measures on Values.
  function upgradeLayout(lay) {
    // The original view (no saved layout) opens empty with both grand totals off. In a saved layout
    // an absent t / u still means the total is on, so layouts saved earlier open as they were.
    if (!lay) return { r: DEFAULT_LAYOUT.r, m: DEFAULT_LAYOUT.m, t: 0, u: 0 };
    if (lay.v !== 1 || !Array.isArray(lay.c)) {
      // shelf-wide subtotal options (rs / cs) from before Σ toggles
      var whole = function (list, on) {
        if (!on || !Array.isArray(list)) return list;
        return list.map(function (x, i) { return i < list.length - 1 && x ? Object.assign({}, x, { s: 1 }) : x; });
      };
      if (lay.rs === 1 || lay.cs === 1) lay = Object.assign({}, lay, { r: whole(lay.r, lay.rs === 1), k: whole(lay.k, lay.cs === 1) });
      return lay;
    }
    var out = { v: 2, r: [], m: [], f: lay.f, t: lay.t }, where = [];
    lay.c.forEach(function (x, i) {
      if (x && x.t === 'd') { where[i] = { t: 'r', i: out.r.length }; out.r.push(x); }
      else if (x && x.t === 'm') { where[i] = { t: 'v', i: out.m.length }; out.m.push(x); }
    });
    if (lay.s && where[lay.s.i]) {
      var w = where[lay.s.i];
      out.s = w.t === 'r' ? { t: 'r', i: w.i, d: lay.s.d } : { t: 'v', i: w.i, k: [], d: lay.s.d };
    }
    return out;
  }

  // opts.keepTheme: leave the current look alone (the Reset button resets the table, not the theme).
  function applyLayout(str, opts) {
    var lay = null;
    if (str) {
      try { lay = JSON.parse(str); } catch (e) { lay = null; addNotice('The saved layout could not be read, so an empty table is shown instead.'); }
    }
    var src = upgradeLayout(lay);
    suppressSave = true;
    clearTimeout(saveTimer);
    try {
      var dropped = [], labels = {};
      var build = function (list, validate) {
        return (Array.isArray(list) ? list : []).map(function (s) {
          var spec = validate(s);
          if (!spec) { if (s && s.f) dropped.push(s.f); return null; }
          var c = makeColumn(spec);
          if (labels[c.label]) return null;
          labels[c.label] = true;
          return c;
        });
      };
      var br = build(src.r, validDim), bk = build(src.k, validDim), bm = build(src.m, validMeasure);
      var keep = function (a) { return a.filter(Boolean); };
      state.rows = keep(br);
      state.cols = keep(bk);
      state.vals = keep(bm);

      state.filters = [];
      clear($('filter-list'));
      (Array.isArray(src.f) ? src.f : []).forEach(function (p) {
        if (!p || typeof p.f !== 'string') return;
        if (!findDim(p.f) || !isAvailable(p.f)) { dropped.push(p.f + ' filter'); return; }
        addFilter(p.f, p);
      });

      state.sort = null;
      var s = src.s, dir = s && s.d === -1 ? -1 : 1;
      if (s && s.t === 'r' && br[s.i]) state.sort = { type: 'dim', id: br[s.i].id, dir: dir };
      else if (s && s.t === 'v' && bm[s.i]) state.sort = { type: 'val', mid: bm[s.i].id, ck: keyOf(Array.isArray(s.k) ? s.k : []), dir: dir };
      else if (s && s.t === 'g' && bm[s.i]) state.sort = { type: 'val', mid: bm[s.i].id, ck: '[]', dir: dir };
      state.showTotal = src.t !== 0;
      state.showColTotal = src.u !== 0;
      state.copyTotals = src.xt === 1;
      if (!(opts && opts.keepTheme)) setTheme(themeByCode(src.th).id);
      $('opt-total').checked = state.showTotal;
      $('opt-coltotal').checked = state.showColTotal;
      $('opt-copytotals').checked = state.copyTotals;
      state.page = 0;

      if (dropped.length) addNotice('Some saved items are no longer in the data source and were left out: ' + dropped.join(', ') + '.');
      updateFilterSummary();
      renderShelves();
      scheduleRun();
    } finally {
      suppressSave = false;
    }
  }

  function findLayoutParam() {
    var wc = tableau.extensions.worksheetContent;
    var wb = tableau.extensions.workbook;
    var lists = [];
    if (wc && wc.worksheet && typeof wc.worksheet.getParametersAsync === 'function') lists.push(wc.worksheet.getParametersAsync().catch(function () { return []; }));
    if (wb && typeof wb.getAllParametersAsync === 'function') lists.push(wb.getAllParametersAsync().catch(function () { return []; }));
    return Promise.all(lists).then(function (all) {
      for (var i = 0; i < all.length; i++) {
        for (var j = 0; j < (all[i] || []).length; j++) if (all[i][j].name === LAYOUT_PARAM) return all[i][j];
      }
      return null;
    });
  }

  function paramValue(p) {
    var v = p && p.currentValue ? p.currentValue.value : '';
    return v === null || v === undefined ? '' : String(v);
  }

  function initLayoutParam() {
    var mk = function (list, validate) { return list.map(validate).filter(Boolean).map(makeColumn); };
    defaultLayout = serializeLayout({
      rows: mk(DEFAULT_LAYOUT.r, validDim), cols: [], vals: mk(DEFAULT_LAYOUT.m, validMeasure),
      filters: [], sort: null, showTotal: false, showColTotal: false, copyTotals: false, theme: ''
    });
    return findLayoutParam().catch(function () { return null; }).then(function (p) {
      layoutParam = p;
      if (!p) {
        $('save-hint').hidden = true;
        applyLayout('');
        return;
      }
      lastParamValue = paramValue(p);
      applyLayout(lastParamValue);
      try {
        p.addEventListener(tableau.TableauEventType.ParameterChanged, function (e) {
          e.getParameterAsync().then(function (np) {
            var v = paramValue(np);
            if (v === lastParamValue) return;
            var now = Date.now();
            if (recentWrites.some(function (w) { return w.v === v && now - w.t < 10000; })) return;   // echo of our own write
            lastParamValue = v;
            applyLayout(v);    // e.g. switched to another custom view, or Tableau's Undo / Revert
          });
        });
      } catch (e) { /* layouts still save; switching views without a reload just won't refresh */ }
    });
  }

  // ------------------------------------------------------------------------------------------
  // Wiring up the UI
  // ------------------------------------------------------------------------------------------
  function bindUi() {
    fillDimSelect($('dim-field'));
    fillDatePartSelect();
    fillMeasureSelect();
    fillFilterSelect();
    SHELVES.forEach(bindShelf);

    $('panel-hide').onclick = function () { setPanelCollapsed(true, true); };
    $('panel-show').onclick = function () { setPanelCollapsed(false, true); };
    $('dim-field').onchange = fillDatePartSelect;
    $('mea-field').onchange = fillAggSelect;
    $('dim-add-rows').onclick = function () { addDimFromPicker('rows'); };
    $('dim-add-cols').onclick = function () { addDimFromPicker('cols'); };
    $('mea-add').onclick = function () {
      var v = $('mea-field').value;
      if (!v) return;
      addField({ type: 'measure', field: v.slice(2), agg: $('mea-agg').value }, 'vals');
    };
    $('filter-add').onclick = function () { if ($('filter-field').value) addFilter($('filter-field').value); };
    $('btn-clear').onclick = function () { state.rows = []; state.cols = []; state.vals = []; state.sort = null; fieldsChanged(); };
    $('btn-reset').onclick = function () { applyLayout('', { keepTheme: true }); noteChange(); };
    $('btn-theme').onclick = function () { cycleTheme(); noteChange(); };
    $('btn-export').onclick = exportCsv;
    $('btn-export').hidden = SANDBOXED;
    $('btn-copy').onclick = copyCsv;
    $('btn-copy-excel').onclick = copyForExcel;
    $('csv-close').onclick = function () { $('csv-fallback').hidden = true; };
    $('opt-total').onchange = function () { state.showTotal = $('opt-total').checked; totalsOptionChanged(); };
    $('opt-coltotal').onchange = function () { state.showColTotal = $('opt-coltotal').checked; totalsOptionChanged(); };
    $('opt-copytotals').onchange = function () { state.copyTotals = $('opt-copytotals').checked; noteChange(); };
  }

  // ------------------------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------------------------
  function renderFatal(msg) {
    var root = $('app');
    clear(root);
    root.appendChild(el('p', { className: 'error' }, 'Live query unavailable: ' + msg));
  }

  function getDataSources() {
    var wb = tableau.extensions.workbook;
    if (wb && typeof wb.getAllDataSourcesAsync === 'function') return wb.getAllDataSourcesAsync();
    var wc = tableau.extensions.worksheetContent;
    if (wc && wc.worksheet && typeof wc.worksheet.getDataSourcesAsync === 'function') return wc.worksheet.getDataSourcesAsync();
    return Promise.resolve([]);
  }

  function pickDataSource(list) {
    if (!list || !list.length) return null;
    for (var i = 0; i < list.length; i++) if (list[i].name === DS_NAME) return list[i];
    return list[0];
  }

  function boot() {
    if (!window.tableau || !tableau.extensions) { renderFatal('Extensions API not loaded'); return; }
    setLoading(true);
    $('status').textContent = 'Connecting…';
    tableau.extensions.initializeAsync().then(function () {
      return getDataSources();
    }).then(function (list) {
      ds = pickDataSource(list);
      if (!ds) { renderFatal('no data source found in the workbook'); return; }
      // The field catalogue is built in, so the app does not call readMetadataAsync(): every VizQL
      // Data Service call counts against the site's hourly cap (100 per Creator licence).
      available = null;
      return Promise.resolve().then(function () {
        bindUi();
        return initLayoutParam();
      });
    }).catch(function (err) {
      renderFatal(errText(err));
    });
  }

  boot();
})();
