/*
 * Stands in for Tableau's Extensions API when a data app runs outside Tableau.
 *
 * Load it after the app's data file and before the app's own script, in place of
 * tableau.extensions.1.latest.min.js. It defines window.tableau with the few calls the showroom
 * apps make, and answers queryAsync() from window.SHOWROOM_DATA by joining, filtering, grouping
 * and aggregating in the browser. It reports no parameters, so anything an app saves through a
 * Tableau parameter is simply not saved.
 *
 * The master copy is kept with the build script, in the repo the apps are built in. The build
 * script copies it into shared/ in the showroom repo, where every app uses the same file.
 *
 * Data file format (written by scripts/build_showroom.py):
 *
 *   window.SHOWROOM_DATA = { datasources: [{
 *     name: 'Superstore Datasource',
 *     tables: { Orders: { rows: 10194, columns: { Category: { values: [...], index: [...] }, Sales: [...] } } },
 *     relationships: [['Orders', 'Region', 'People', 'Region (People)']],
 *     ratios: { 'Profit Ratio': ['Profit', 'Sales'] }        // SUM(first) / SUM(second)
 *   }] };
 *
 * Field names are unique across a data source's tables. Dates are 'YYYY-MM-DD' strings.
 *
 * Related tables follow Tableau's relationship rules, checked against live queries:
 *   - A measure is aggregated over the rows of its own table, each counted once per group however
 *     many rows it matches elsewhere. Its table's rows are kept when they match nothing.
 *   - Measures from different tables are worked out separately, then lined up by group. A group
 *     with nothing to count gets 0 for a count and null for anything else.
 *   - A query with no measures returns only combinations that exist in every table it touches,
 *     counting the tables its filters use.
 *
 * Rows come back sorted when the query asks for it (sortDirection, sortPriority), in the order
 * Tableau uses: blanks first going up and last going down, text ignoring case, and numbers inside
 * text by value, so "8 GB" comes before "16 GB". Otherwise the order means nothing, as in Tableau.
 */
(function () {
  'use strict';

  var DAY_MS = 86400000;

  // ---- Dates ---------------------------------------------------------------------------------
  function utc(y, m, d) { return new Date(Date.UTC(y, m - 1, d)); }
  function parseDay(s) { return utc(+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10)); }
  function stamp(d) { return d.toISOString().slice(0, 10) + 'T00:00:00'; }
  function year(d) { return d.getUTCFullYear(); }
  function month(d) { return d.getUTCMonth() + 1; }
  function quarter(d) { return Math.floor(d.getUTCMonth() / 3) + 1; }

  // Weeks start on Sunday, and week 1 is the one holding 1 January.
  function week(d) {
    var jan1 = utc(year(d), 1, 1);
    return Math.floor(((d - jan1) / DAY_MS + jan1.getUTCDay()) / 7) + 1;
  }

  var DATE_FUNCTIONS = {
    YEAR: year,
    QUARTER: quarter,
    MONTH: month,
    WEEK: week,
    DAY: function (d) { return d.getUTCDate(); },
    TRUNC_YEAR: function (d) { return stamp(utc(year(d), 1, 1)); },
    TRUNC_QUARTER: function (d) { return stamp(utc(year(d), quarter(d) * 3 - 2, 1)); },
    TRUNC_MONTH: function (d) { return stamp(utc(year(d), month(d), 1)); },
    TRUNC_WEEK: function (d) { return stamp(new Date(d - d.getUTCDay() * DAY_MS)); },
    TRUNC_DAY: stamp
  };

  // ---- Aggregations: each takes the non-null values of one group -------------------------------
  function sum(v) { var t = 0; for (var i = 0; i < v.length; i++) t += v[i]; return t; }
  function least(v) { var b = v[0]; for (var i = 1; i < v.length; i++) if (v[i] < b) b = v[i]; return b; }
  function greatest(v) { var b = v[0]; for (var i = 1; i < v.length; i++) if (v[i] > b) b = v[i]; return b; }
  function median(v) {
    var s = v.slice().sort(function (a, b) { return a - b; }), mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  var AGGREGATIONS = {
    SUM: sum,
    AVG: function (v) { return sum(v) / v.length; },
    MEDIAN: median,
    MIN: least,
    MAX: greatest,
    COUNT: function (v) { return v.length; },
    COUNTD: function (v) { return new Set(v).size; }
  };
  function isCount(fn) { return fn === 'COUNT' || fn === 'COUNTD'; }

  // ---- Sorting ---------------------------------------------------------------------------------
  // Tableau puts a non-breaking space after ordinary spaces and hyphens but before +, digits and
  // letters. The browser treats it as a space, so ^, which sorts in that range, takes its place.
  var collator = new Intl.Collator('en', { numeric: true });
  function sortText(s) { return s.replace(/\u00a0/g, '^'); }
  function compare(a, b) {
    if (a === null || b === null) return (a === null ? 0 : 1) - (b === null ? 0 : 1);
    if (typeof a === 'string') return collator.compare(sortText(a), sortText(b));
    return a - b;
  }

  function sortRows(rows, sorts) {
    if (!sorts.length) return rows;
    return rows.sort(function (x, y) {
      for (var i = 0; i < sorts.length; i++) {
        var c = compare(x[sorts[i].key], y[sorts[i].key]);
        if (c) return sorts[i].down ? -c : c;
      }
      return 0;
    });
  }

  function fail(message) { throw new Error('Showroom stand-in: ' + message); }

  // ---- One data source -------------------------------------------------------------------------
  function DataSource(spec) {
    this.name = spec.name;
    this.spec = spec;
    this.columns = {};      // field name -> { table, get(row) }
    this.links = {};        // table -> [{ to, match(row) -> rows of the other table }]
    var self = this;
    Object.keys(spec.tables).forEach(function (table) {
      self.links[table] = [];
      Object.keys(spec.tables[table].columns).forEach(function (field) {
        if (self.columns[field]) fail('two tables have a field called "' + field + '"');
        self.columns[field] = { table: table, get: reader(spec.tables[table].columns[field]) };
      });
    });
    (spec.relationships || []).forEach(function (r) {
      self.link(r[0], r[1], r[2], r[3]);
      self.link(r[2], r[3], r[0], r[1]);
    });
  }

  // A column is a plain array, or a list of distinct values plus an index into it.
  function reader(col) {
    if (Array.isArray(col)) return function (row) { return col[row]; };
    var values = col.values, index = col.index;
    return function (row) { return values[index[row]]; };
  }

  DataSource.prototype.link = function (from, fromField, to, toField) {
    var lookup = new Map(), key = this.columns[fromField], other = this.columns[toField];
    for (var i = 0; i < this.spec.tables[to].rows; i++) {
      var v = other.get(i);
      if (!lookup.has(v)) lookup.set(v, []);
      lookup.get(v).push(i);
    }
    this.links[from].push({ to: to, match: function (row) { return lookup.get(key.get(row)); } });
  };

  DataSource.prototype.column = function (field) {
    var col = this.columns[field];
    if (!col) fail('no field called "' + field + '"');
    return col;
  };

  // The links to follow from one table to reach the others, nearest first.
  DataSource.prototype.route = function (start, wanted) {
    var cameFrom = {}, queue = [start], links = this.links;
    cameFrom[start] = null;
    while (queue.length) {
      var at = queue.shift();
      links[at].forEach(function (l) {
        if (l.to in cameFrom) return;
        cameFrom[l.to] = { from: at, link: l };
        queue.push(l.to);
      });
    }
    var steps = [], done = {};
    done[start] = true;
    function add(table) {
      if (done[table]) return;
      if (!cameFrom[table]) fail('"' + table + '" is not related to "' + start + '"');
      add(cameFrom[table].from);
      done[table] = true;
      steps.push({ from: cameFrom[table].from, to: table, match: cameFrom[table].link.match });
    }
    wanted.forEach(add);
    return steps;
  };

  // Every combination of related rows, as { table: row }. Rows with no match are kept with the
  // other table's row undefined, unless matchedOnly is set.
  DataSource.prototype.combine = function (start, wanted, matchedOnly) {
    var out = [];
    for (var i = 0; i < this.spec.tables[start].rows; i++) { var t = {}; t[start] = i; out.push(t); }
    this.route(start, wanted).forEach(function (step) {
      var next = [];
      out.forEach(function (tuple) {
        var rows = tuple[step.from] === undefined ? undefined : step.match(tuple[step.from]);
        if (!rows) { if (!matchedOnly) next.push(tuple); return; }
        rows.forEach(function (row) {
          var copy = Object.assign({}, tuple);
          copy[step.to] = row;
          next.push(copy);
        });
      });
      out = next;
    });
    return out;
  };

  function valueOf(col, tuple) {
    var row = tuple[col.table];
    if (row === undefined) return null;
    var v = col.get(row);
    return v === undefined ? null : v;
  }

  // ---- Reading the query -------------------------------------------------------------------------
  DataSource.prototype.readDimension = function (f) {
    var col = this.column(f.fieldCaption), fn = f.function && DATE_FUNCTIONS[f.function], seen = new Map();
    return {
      key: f.fieldAlias || (f.function ? f.function + '(' + f.fieldCaption + ')' : f.fieldCaption),
      table: col.table,
      read: !fn ? function (t) { return valueOf(col, t); } : function (t) {
        var v = valueOf(col, t);
        if (v === null) return null;
        if (!seen.has(v)) seen.set(v, fn(parseDay(v)));
        return seen.get(v);
      }
    };
  };

  DataSource.prototype.readMeasure = function (f) {
    var ratio = !f.function && (this.spec.ratios || {})[f.fieldCaption];
    if (ratio) {
      var top = this.column(ratio[0]), bottom = this.column(ratio[1]);
      if (top.table !== bottom.table) fail('"' + f.fieldCaption + '" uses two tables');
      return {
        key: f.fieldAlias || f.fieldCaption, table: top.table, empty: null,
        result: function (tuples) {
          var s = sum(present(bottom, tuples));
          return s ? sum(present(top, tuples)) / s : null;
        }
      };
    }
    var col = this.column(f.fieldCaption), fn = f.function;
    return {
      key: f.fieldAlias || fn + '(' + f.fieldCaption + ')', table: col.table, empty: isCount(fn) ? 0 : null,
      result: function (tuples) {
        var v = present(col, tuples);
        if (!v.length) return isCount(fn) ? 0 : null;
        var r = AGGREGATIONS[fn](v);
        return typeof r === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r) ? r + 'T00:00:00' : r;   // MIN / MAX of a date
      }
    };
  };

  function present(col, tuples) {
    var out = [];
    tuples.forEach(function (t) { var v = valueOf(col, t); if (v !== null) out.push(v); });
    return out;
  }

  DataSource.prototype.readFilter = function (f) {
    if (!f.field || !f.field.fieldCaption || f.field.function || f.field.calculation) fail('only filters on plain fields are supported');
    var col = this.column(f.field.fieldCaption), test;
    if (f.filterType === 'SET') {
      var wanted = new Set(f.values);
      test = function (v) { return wanted.has(v) !== !!f.exclude; };
    } else if (f.filterType === 'MATCH' && f.contains && !f.startsWith && !f.endsWith) {
      var text = f.contains.toLowerCase();
      test = function (v) { return (v !== null && String(v).toLowerCase().indexOf(text) !== -1) !== !!f.exclude; };
    } else if (f.filterType === 'QUANTITATIVE_DATE' && /^(RANGE|MIN|MAX)$/.test(f.quantitativeFilterType)) {
      var lo = f.quantitativeFilterType === 'MAX' ? null : f.minDate.slice(0, 10);
      var hi = f.quantitativeFilterType === 'MIN' ? null : f.maxDate.slice(0, 10);
      test = function (v) { return v !== null && (!lo || v >= lo) && (!hi || v <= hi); };
    } else {
      fail('this kind of filter is not supported: ' + JSON.stringify(f));
    }
    return { table: col.table, keep: function (t) { return test(valueOf(col, t)); } };
  };

  // ---- Running it --------------------------------------------------------------------------------
  DataSource.prototype.query = function (q) {
    var self = this, dims = [], measures = [], order = [], sorts = [];
    q.fields.forEach(function (f) {
      if (f.calculation || f.binSize) fail('calculations and bins are not supported: ' + JSON.stringify(f));
      var ratio = !f.function && (self.spec.ratios || {})[f.fieldCaption];
      var item;
      if (ratio || AGGREGATIONS[f.function]) measures.push(item = self.readMeasure(f));
      else if (!f.function || DATE_FUNCTIONS[f.function]) dims.push(item = self.readDimension(f));
      else fail('the function ' + f.function + ' is not supported');
      order.push(item.key);
      if (f.sortDirection || f.sortPriority) {
        sorts.push({ key: item.key, down: f.sortDirection === 'DESC', priority: f.sortPriority || Infinity });
      }
    });
    sorts.sort(function (a, b) { return a.priority === b.priority ? 0 : a.priority - b.priority; });
    var filters = (q.filters || []).map(function (f) { return self.readFilter(f); });
    var touched = dims.concat(filters).map(function (x) { return x.table; });
    var groups = new Map();      // group key -> output row

    function group(tuple) {
      var vals = dims.map(function (d) { return d.read(tuple); }), key = JSON.stringify(vals);
      if (!groups.has(key)) {
        var row = {};
        order.forEach(function (k) { row[k] = null; });
        dims.forEach(function (d, i) { row[d.key] = vals[i]; });
        measures.forEach(function (m) { row[m.key] = m.empty; });
        groups.set(key, row);
      }
      return key;
    }
    function kept(tuples) {
      return tuples.filter(function (t) { return filters.every(function (f) { return f.keep(t); }); });
    }

    if (!measures.length) {
      kept(self.combine(touched[0], touched, true)).forEach(group);
    } else {
      var tables = Array.from(new Set(measures.map(function (m) { return m.table; })));
      tables.forEach(function (table) {
        var members = new Map();      // group key -> Map(row of this table -> one tuple holding it)
        kept(self.combine(table, touched, false)).forEach(function (t) {
          var key = group(t);
          if (!members.has(key)) members.set(key, new Map());
          members.get(key).set(t[table], t);
        });
        members.forEach(function (rows, key) {
          var tuples = Array.from(rows.values());
          measures.forEach(function (m) { if (m.table === table) groups.get(key)[m.key] = m.result(tuples); });
        });
      });
      // With nothing to group by there is always one row, even when the filters leave no data.
      if (!dims.length && !groups.size) group({});
    }
    return { data: sortRows(Array.from(groups.values()), sorts) };
  };

  // ---- The parts of the Extensions API the apps use ------------------------------------------------
  var loaded = window.SHOWROOM_DATA && window.SHOWROOM_DATA.datasources;
  var sources = (loaded || []).map(function (spec) {
    var ds = new DataSource(spec);
    return {
      name: ds.name,
      queryAsync: function (q) {
        return new Promise(function (resolve) { resolve(ds.query(q)); });
      }
    };
  });

  function listSources() { return Promise.resolve(sources.slice()); }
  function noParameters() { return Promise.resolve([]); }

  window.tableau = {
    TableauEventType: { ParameterChanged: 'parameter-changed' },
    extensions: {
      initializeAsync: function () {
        return loaded ? Promise.resolve() : Promise.reject(new Error('the data file did not load'));
      },
      workbook: { getAllDataSourcesAsync: listSources, getAllParametersAsync: noParameters },
      worksheetContent: { worksheet: { getDataSourcesAsync: listSources, getParametersAsync: noParameters } }
    }
  };
})();
