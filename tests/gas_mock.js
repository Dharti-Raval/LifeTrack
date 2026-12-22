'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * Creates an isolated in-memory Google Apps Script runtime sandbox
 * loaded with Code.gs and controllable clock, emails, triggers, and UrlFetch.
 */
function createGasSandbox(options = {}) {
  let currentNow = options.initialNow ? new Date(options.initialNow) : new Date('2026-12-18T09:00:00+05:30');
  let activeEmail = options.activeEmail !== undefined ? options.activeEmail : 'owner@example.com';
  let effectiveEmail = options.effectiveEmail !== undefined ? options.effectiveEmail : 'owner@example.com';
  const scriptProperties = Object.assign({}, options.scriptProperties || {});
  const sentEmails = [];
  const triggers = [];
  const spreadsheets = {};
  let activeSpreadsheet = null;
  let nextSheetSeq = 1;
  let fetchHandler = options.fetchHandler || null;

  function formatInZone(date, timeZone, pattern) {
    // Convert instant to target zone (supports Asia/Kolkata +05:30 accurately).
    const offsetMinutes = timeZone === 'Asia/Kolkata' ? 330 : 0;
    const shifted = new Date(date.getTime() + offsetMinutes * 60000);
    const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
    const MM = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(shifted.getUTCDate()).padStart(2, '0');
    const HH = String(shifted.getUTCHours()).padStart(2, '0');
    const H = String(shifted.getUTCHours());
    const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
    const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
    const tzSuffix = timeZone === 'Asia/Kolkata' ? '+05:30' : 'Z';

    if (pattern === 'yyyy-MM-dd') return `${yyyy}-${MM}-${dd}`;
    if (pattern === "yyyy-MM-dd'T'HH:mm:ssXXX") return `${yyyy}-${MM}-${dd}T${HH}:${mm}:${ss}${tzSuffix}`;
    if (pattern === 'H') return H;
    throw new Error('Unsupported Utilities.formatDate pattern in mock: ' + pattern);
  }

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet;
      this.row = row;
      this.col = col;
      this.numRows = numRows;
      this.numCols = numCols;
    }
    getValues() {
      const out = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowArr = [];
        const srcRow = this.sheet._rows[this.row - 1 + r] || [];
        for (let c = 0; c < this.numCols; c++) {
          const val = srcRow[this.col - 1 + c];
          rowArr.push(val === undefined ? '' : val);
        }
        out.push(rowArr);
      }
      return out;
    }
    setValues(values) {
      for (let r = 0; r < this.numRows; r++) {
        const targetIdx = this.row - 1 + r;
        while (this.sheet._rows.length <= targetIdx) {
          this.sheet._rows.push([]);
        }
        for (let c = 0; c < this.numCols; c++) {
          this.sheet._rows[targetIdx][this.col - 1 + c] = values[r][c];
        }
      }
      return this;
    }
    getNumberFormats() {
      const out = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowArr = [];
        const srcRow = this.sheet._formats[this.row - 1 + r] || [];
        for (let c = 0; c < this.numCols; c++) {
          rowArr.push(srcRow[this.col - 1 + c] || 'General');
        }
        out.push(rowArr);
      }
      return out;
    }
    setNumberFormats(formats) {
      for (let r = 0; r < this.numRows; r++) {
        const targetIdx = this.row - 1 + r;
        while (this.sheet._formats.length <= targetIdx) {
          this.sheet._formats.push([]);
        }
        for (let c = 0; c < this.numCols; c++) {
          this.sheet._formats[targetIdx][this.col - 1 + c] = formats[r][c];
        }
      }
      return this;
    }
    setFontWeight() {
      return this;
    }
  }

  class MockSheet {
    constructor(name) {
      this._name = name;
      this._rows = [];
      this._formats = [];
      this._frozenRows = 0;
    }
    getName() { return this._name; }
    getLastRow() { return this._rows.length; }
    setFrozenRows(n) { this._frozenRows = n; }
    getRange(row, col, numRows = 1, numCols = 1) {
      return new MockRange(this, row, col, numRows, numCols);
    }
  }

  class MockSpreadsheet {
    constructor(id, name) {
      this._id = id;
      this._name = name;
      this._sheets = [new MockSheet('Sheet1')];
    }
    getId() { return this._id; }
    getName() { return this._name; }
    getSheets() { return this._sheets.slice(); }
    getSheetByName(name) {
      return this._sheets.find(s => s.getName() === name) || null;
    }
    insertSheet(name) {
      const s = new MockSheet(name);
      this._sheets.push(s);
      return s;
    }
    deleteSheet(sheet) {
      this._sheets = this._sheets.filter(s => s !== sheet);
    }
  }

  // Override Date inside VM so `new Date()` respects controllable clock while
  // still allowing `new Date(Date.UTC(...))` and `instanceof Date`.
  const RealDate = Date;
  function MockDate(...args) {
    if (!(this instanceof MockDate)) {
      return new RealDate(currentNow.getTime()).toString();
    }
    if (args.length === 0) {
      return new RealDate(currentNow.getTime());
    }
    return new RealDate(...args);
  }
  MockDate.UTC = RealDate.UTC;
  MockDate.parse = RealDate.parse;
  MockDate.now = () => currentNow.getTime();
  MockDate.prototype = RealDate.prototype;

  const sandbox = {
    console,
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Error,
    RegExp,
    Date: MockDate,
    encodeURIComponent,
    decodeURIComponent,

    Utilities: {
      formatDate: (date, tz, pattern) => formatInZone(date, tz, pattern)
    },

    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(scriptProperties, k) ? scriptProperties[k] : null),
        setProperty: (k, v) => { scriptProperties[k] = String(v); },
        deleteProperty: (k) => { delete scriptProperties[k]; }
      })
    },

    SpreadsheetApp: {
      create: (name) => {
        const id = 'MOCK_SS_' + (nextSheetSeq++);
        const ss = new MockSpreadsheet(id, name);
        spreadsheets[id] = ss;
        return ss;
      },
      openById: (id) => {
        if (!spreadsheets[id]) throw new Error('Spreadsheet not found: ' + id);
        return spreadsheets[id];
      },
      getActiveSpreadsheet: () => activeSpreadsheet
    },

    LockService: {
      getScriptLock: () => ({
        _locked: false,
        waitLock() { this._locked = true; },
        releaseLock() { this._locked = false; }
      })
    },

    Session: {
      getActiveUser: () => ({ getEmail: () => activeEmail }),
      getEffectiveUser: () => ({ getEmail: () => effectiveEmail })
    },

    MailApp: {
      sendEmail: (opts) => {
        sentEmails.push(Object.assign({ sentAt: formatInZone(currentNow, 'Asia/Kolkata', "yyyy-MM-dd'T'HH:mm:ssXXX") }, opts));
      }
    },

    UrlFetchApp: {
      fetch: (url, opts) => {
        if (!fetchHandler) {
          throw new Error('Unexpected UrlFetchApp.fetch call without mock handler: ' + url);
        }
        return fetchHandler(url, opts);
      }
    },

    ScriptApp: {
      WeekDay: {
        SUNDAY: 'SUNDAY',
        MONDAY: 'MONDAY',
        TUESDAY: 'TUESDAY',
        WEDNESDAY: 'WEDNESDAY',
        THURSDAY: 'THURSDAY',
        FRIDAY: 'FRIDAY',
        SATURDAY: 'SATURDAY'
      },
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/MOCK_DEPLOY/exec' }),
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (trig) => {
        const idx = triggers.indexOf(trig);
        if (idx !== -1) triggers.splice(idx, 1);
      },
      newTrigger: (handlerName) => {
        const spec = {
          handler: handlerName,
          frequency: null,
          dayOfWeek: null,
          hour: null,
          minute: null,
          timezone: null,
          getHandlerFunction() { return this.handler; }
        };
        const builder = {
          timeBased: () => builder,
          everyDays: (n) => { spec.frequency = 'daily:' + n; return builder; },
          onWeekDay: (d) => { spec.frequency = 'weekly'; spec.dayOfWeek = d; return builder; },
          atHour: (h) => { spec.hour = h; return builder; },
          nearMinute: (m) => { spec.minute = m; return builder; },
          inTimezone: (tz) => { spec.timezone = tz; return builder; },
          create: () => { triggers.push(spec); return spec; }
        };
        return builder;
      }
    },

    HtmlService: {
      XFrameOptionsMode: { DENY: 'DENY' },
      createTemplateFromFile: (name) => ({
        evaluate: () => ({
          _title: '',
          setTitle(t) { this._title = t; return this; },
          setXFrameOptionsMode() { return this; },
          addMetaTag() { return this; }
        })
      }),
      createHtmlOutputFromFile: (name) => ({
        getContent: () => fs.readFileSync(path.join(__dirname, '..', name + '.html'), 'utf8')
      })
    }
  };

  const context = vm.createContext(sandbox);
  const codeSource = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
  vm.runInContext(codeSource, context, { filename: 'Code.gs' });

  return {
    api: context,
    setNow(isoWithOffset) {
      currentNow = new RealDate(isoWithOffset);
    },
    setActiveEmail(email) {
      activeEmail = email;
    },
    setFetchHandler(fn) {
      fetchHandler = fn;
    },
    setScriptProperty(k, v) {
      scriptProperties[k] = v;
    },
    getSentEmails() {
      return sentEmails.slice();
    },
    getTriggers() {
      return triggers.slice();
    },
    getSpreadsheet() {
      const id = scriptProperties.SPREADSHEET_ID;
      return id ? spreadsheets[id] : null;
    }
  };
}

module.exports = { createGasSandbox };
