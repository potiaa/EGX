/**
 * PRO EGX Trading Platform - E2E Test Harness
 * tests/e2e/harness.js
 * 
 * Lightweight, robust Node.js test harness built strictly on native modules:
 * assert, http, https, fs, path, zlib, child_process, net, url.
 * 
 * Provides:
 * - Test suite lifecycle: describe, test, it, before, after, beforeEach, afterEach
 * - Rich trading-platform assertion utilities
 * - Server dynamic spawning & local port checking
 * - HTTP request helper with automatic gzip decompression & JSON parsing
 * - Realistic EGX payload simulation
 */

const assert = require('assert');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn, execSync } = require('child_process');
const net = require('net');
const { URL } = require('url');

// Enforce strict sandbox isolation before any E2E module imports engine stores
const HARNESS_OWNED_DATA_DIR = (!process.env.EGX_DATA_DIR)
  ? fs.mkdtempSync(path.join(os.tmpdir(), 'egx-e2e-harness-'))
  : null;
if (HARNESS_OWNED_DATA_DIR) {
  process.env.EGX_DATA_DIR = HARNESS_OWNED_DATA_DIR;
}
if (!process.env.EGX_DRY_RUN) process.env.EGX_DRY_RUN = '1';
if (!process.env.APP_PIN) process.env.APP_PIN = '2210';

// ============================================================================
// 1. ASSERTION UTILITIES
// ============================================================================

/**
 * Asserts that an HTTP response object returned a 2xx success status code.
 * @param {object} res - Response from request() or node http.IncomingMessage
 * @param {string} [message] - Optional custom failure message
 */
function assertHttpOk(res, message) {
  if (!res) {
    throw new assert.AssertionError({
      message: message || 'Expected HTTP response object, received null or undefined',
      actual: res,
      expected: 'HTTP response object with status 2xx'
    });
  }

  const status = res.status !== undefined ? res.status : res.statusCode;
  if (typeof status !== 'number' || status < 200 || status >= 300) {
    let bodySnippet = '';
    if (res.body) {
      bodySnippet = typeof res.body === 'string'
        ? res.body.slice(0, 300)
        : JSON.stringify(res.body).slice(0, 300);
    }
    throw new assert.AssertionError({
      message: message || `Expected HTTP status 2xx (200..299), but received ${status}. Body: ${bodySnippet}`,
      actual: status,
      expected: '200..299'
    });
  }
}

/**
 * Asserts that an object adheres to a declared contract/schema shape.
 * Rule syntax:
 *   'string', 'number', 'boolean', 'array', 'object', 'function'
 *   Optional prefix '?': '?string', '?number' (valid if undefined/null or matching type)
 *   Union type '|': 'string|number'
 *   Validator function: (val, parent) => boolean
 *   Nested schema object: { subKey: 'string' }
 * @param {object} actual - Object to validate
 * @param {object} schema - Schema specification
 * @param {string} [messagePrefix] - Internal or custom prefix for nested paths
 */
function assertJsonContract(actual, schema, messagePrefix = '') {
  if (actual === null || typeof actual !== 'object') {
    throw new assert.AssertionError({
      message: `${messagePrefix ? `[${messagePrefix}] ` : ''}Expected object for JSON contract, got ${actual === null ? 'null' : typeof actual}`,
      actual: actual === null ? 'null' : typeof actual,
      expected: 'object'
    });
  }

  for (const [key, rule] of Object.entries(schema)) {
    const val = actual[key];
    const fieldPath = messagePrefix ? `${messagePrefix}.${key}` : key;

    if (typeof rule === 'function') {
      const isValid = rule(val, actual);
      if (!isValid) {
        throw new assert.AssertionError({
          message: `Field '${fieldPath}' failed contract validator function. Value: ${JSON.stringify(val)}`,
          actual: val,
          expected: 'Passing validator function'
        });
      }
    } else if (typeof rule === 'string') {
      const isOptional = rule.startsWith('?');
      const expectedType = isOptional ? rule.slice(1) : rule;

      if (isOptional && (val === undefined || val === null)) {
        continue;
      }

      if (!isOptional && val === undefined) {
        throw new assert.AssertionError({
          message: `Required field '${fieldPath}' is missing from payload`,
          actual: undefined,
          expected: expectedType
        });
      }

      const types = expectedType.split('|').map(t => t.trim());
      const matchesType = types.some(t => {
        if (t === 'array') return Array.isArray(val);
        if (t === 'null') return val === null;
        if (t === 'date') return val instanceof Date || (!isNaN(Date.parse(val)) && typeof val === 'string');
        return typeof val === t;
      });

      if (!matchesType) {
        throw new assert.AssertionError({
          message: `Field '${fieldPath}' has type '${Array.isArray(val) ? 'array' : typeof val}', expected '${expectedType}'. Value: ${JSON.stringify(val)}`,
          actual: Array.isArray(val) ? 'array' : typeof val,
          expected: expectedType
        });
      }
    } else if (rule && typeof rule === 'object' && !Array.isArray(rule)) {
      if (val === undefined || val === null || typeof val !== 'object') {
        throw new assert.AssertionError({
          message: `Nested object field '${fieldPath}' is missing or not an object. Value: ${JSON.stringify(val)}`,
          actual: typeof val,
          expected: 'object'
        });
      }
      assertJsonContract(val, rule, fieldPath);
    }
  }
}

/**
 * Asserts that two numbers are within a specified absolute tolerance.
 * @param {number} actual - Actual numeric value
 * @param {number} expected - Expected numeric target
 * @param {number} [tolerance=1e-4] - Allowed difference
 * @param {string} [message] - Optional failure message
 */
function assertNumericNear(actual, expected, tolerance = 1e-4, message) {
  if (typeof actual !== 'number' || isNaN(actual)) {
    throw new assert.AssertionError({
      message: message || `Expected actual to be a valid number, got ${actual}`,
      actual,
      expected: 'valid number'
    });
  }
  if (typeof expected !== 'number' || isNaN(expected)) {
    throw new assert.AssertionError({
      message: message || `Expected expected to be a valid number, got ${expected}`,
      actual: expected,
      expected: 'valid number'
    });
  }
  const diff = Math.abs(actual - expected);
  if (diff > tolerance) {
    throw new assert.AssertionError({
      message: message || `Expected ${actual} to be near ${expected} (diff: ${diff} > tolerance: ${tolerance})`,
      actual,
      expected: `${expected} ±${tolerance}`
    });
  }
}

/**
 * Asserts that a value is an array with at least one element.
 * @param {any} arr - Value to inspect
 * @param {string} [message] - Optional failure message
 */
function assertArrayNonEmpty(arr, message) {
  if (!Array.isArray(arr)) {
    throw new assert.AssertionError({
      message: message || `Expected an array, received ${typeof arr}`,
      actual: typeof arr,
      expected: 'Array'
    });
  }
  if (arr.length === 0) {
    throw new assert.AssertionError({
      message: message || 'Expected non-empty array, but array is empty (length: 0)',
      actual: 0,
      expected: 'Array.length > 0'
    });
  }
}

/**
 * Asserts that a numeric value is within inclusive bounds [min, max].
 * @param {number} val - Value to check
 * @param {number} min - Lower bound
 * @param {number} max - Upper bound
 * @param {string} [message] - Optional failure message
 */
function assertWithinBounds(val, min, max, message) {
  if (typeof val !== 'number' || isNaN(val)) {
    throw new assert.AssertionError({
      message: message || `Expected a valid number, received ${val}`,
      actual: val,
      expected: `number between ${min} and ${max}`
    });
  }
  if (val < min || val > max) {
    throw new assert.AssertionError({
      message: message || `Expected ${val} to be within bounds [${min}, ${max}]`,
      actual: val,
      expected: `[${min}, ${max}]`
    });
  }
}

// ============================================================================
// 2. HTTP CLIENT & NETWORK UTILITIES
// ============================================================================

/**
 * Performs an HTTP/HTTPS request with automatic gzip decoding, JSON body serialization,
 * and JSON response parsing.
 * @param {string|object} optionsOrUrl - URL string or options object
 * @param {object} [extraOptions] - Options if optionsOrUrl is a string path
 * @returns {Promise<{status: number, statusCode: number, headers: object, body: string, rawBody: Buffer, data: any, json: function}>}
 */
function request(optionsOrUrl, extraOptions = {}) {
  return new Promise((resolve, reject) => {
    let urlObj;
    let opts = {};

    if (typeof optionsOrUrl === 'string') {
      const defaultPort = extraOptions.port || process.env.TEST_PORT || process.env.PORT || 3000;
      const rawUrl = optionsOrUrl.startsWith('http://') || optionsOrUrl.startsWith('https://')
        ? optionsOrUrl
        : `http://127.0.0.1:${defaultPort}${optionsOrUrl.startsWith('/') ? '' : '/'}${optionsOrUrl}`;
      urlObj = new URL(rawUrl);
      opts = { ...extraOptions };
    } else {
      opts = { ...optionsOrUrl };
      const defaultPort = opts.port || process.env.TEST_PORT || process.env.PORT || 3000;
      const host = opts.host || opts.hostname || '127.0.0.1';
      const pathStr = opts.path || '/';
      const protocol = opts.protocol || 'http:';
      urlObj = new URL(`${protocol}//${host}:${defaultPort}${pathStr.startsWith('/') ? '' : '/'}${pathStr}`);
    }

    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;

    const method = (opts.method || 'GET').toUpperCase();
    const headers = { ...(opts.headers || {}) };

    let postData = null;
    if (opts.body !== undefined && opts.body !== null) {
      if (typeof opts.body === 'object' && !Buffer.isBuffer(opts.body)) {
        postData = JSON.stringify(opts.body);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      } else {
        postData = opts.body;
      }
      if (!headers['Content-Length'] && !headers['content-length'] && postData) {
        headers['Content-Length'] = Buffer.byteLength(postData);
      }
    }

    if (opts.gzip !== false && !headers['Accept-Encoding'] && !headers['accept-encoding']) {
      headers['Accept-Encoding'] = 'gzip, deflate';
    }

    const reqOptions = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: `${urlObj.pathname}${urlObj.search}`,
      method,
      headers,
      timeout: opts.timeout || 15000
    };

    const req = client.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const encoding = res.headers['content-encoding'];

        const finish = (finalBuffer) => {
          const bodyStr = finalBuffer.toString(opts.encoding || 'utf8');
          let parsedJson = undefined;
          let parsedErr = null;
          try {
            parsedJson = JSON.parse(bodyStr);
          } catch (e) {
            parsedErr = e;
          }

          resolve({
            status: res.statusCode,
            statusCode: res.statusCode,
            headers: res.headers,
            body: bodyStr,
            rawBody: finalBuffer,
            data: parsedJson,
            json: () => {
              if (parsedErr) throw parsedErr;
              return parsedJson;
            }
          });
        };

        if (encoding === 'gzip') {
          zlib.gunzip(buffer, (err, decoded) => {
            if (err) return finish(buffer);
            finish(decoded);
          });
        } else if (encoding === 'deflate') {
          zlib.inflate(buffer, (err, decoded) => {
            if (err) return finish(buffer);
            finish(decoded);
          });
        } else {
          finish(buffer);
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`HTTP request timed out after ${reqOptions.timeout}ms for ${reqOptions.method} ${reqOptions.path}`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

/**
 * Checks whether a server is already actively listening on a host:port.
 * @param {number} [port=3000]
 * @param {string} [host='127.0.0.1']
 * @param {number} [timeoutMs=1500]
 * @returns {Promise<boolean>}
 */
function isServerRunning(port = 3000, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    }, timeoutMs);

    socket.connect(port, host, () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(true);
      }
    });

    socket.on('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(false);
      }
    });
  });
}

// Set of active spawned child processes for automatic cleanup
const activeSpawnedProcesses = new Set();

process.on('exit', () => {
  for (const proc of activeSpawnedProcesses) {
    try {
      proc.kill('SIGKILL');
    } catch (e) {}
  }
  if (HARNESS_OWNED_DATA_DIR) {
    try {
      fs.rmSync(HARNESS_OWNED_DATA_DIR, { recursive: true, force: true });
    } catch (e) {}
  }
});

/**
 * Dynamically spawns the server on a dedicated or ephemeral port for isolated tests.
 * @param {object} [options]
 * @param {number} [options.port=3456] - Port to bind server
 * @param {string} [options.cwd] - Working directory (defaults to project root)
 * @param {number} [options.startupTimeout=15000] - Max startup time in ms
 * @param {RegExp} [options.readyPattern] - Regex to detect readiness on stdout
 * @param {object} [options.env] - Additional environment variables
 * @returns {Promise<{proc: ChildProcess, port: number, url: string, dataDir: string, request: function, loginPin: function, stop: function}>}
 */
async function spawnServer(options = {}) {
  const port = options.port || 3456;
  const projectRoot = options.cwd || path.resolve(__dirname, '..', '..');
  const serverPath = path.join(projectRoot, 'server.js');
  const startupTimeout = options.startupTimeout || 15000;
  const readyPattern = options.readyPattern || /EGX PRO|منصة EGX PRO تعمل بنجاح|server\.listen/i;
  const ownedTempDir = (!options.env || !options.env.EGX_DATA_DIR)
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'egx-e2e-srv-'))
    : null;
  const dataDir = (options.env && options.env.EGX_DATA_DIR) || ownedTempDir;

  const env = {
    ...process.env,
    PORT: String(port),
    EGX_DATA_DIR: dataDir,
    EGX_DRY_RUN: '1',
    APP_PIN: '2210',
    NO_OPEN_BROWSER: '1',
    RENDER: 'true',
    ...(options.env || {})
  };

  const proc = spawn(process.execPath, [serverPath], {
    cwd: projectRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  activeSpawnedProcesses.add(proc);

  const cleanup = () => {
    activeSpawnedProcesses.delete(proc);
  };
  proc.on('exit', cleanup);

  await new Promise((resolve, reject) => {
    let resolved = false;
    let stderrBuf = '';
    proc.stderr.on('data', (d) => {
      stderrBuf += d.toString('utf8');
    });

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        try {
          if (process.platform === 'win32' && proc.pid) {
            execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore' });
          } else {
            proc.kill('SIGKILL');
          }
        } catch (e) {}
        reject(new Error(`Server spawn timed out after ${startupTimeout}ms on port ${port}. Stderr: ${stderrBuf}`));
      }
    }, startupTimeout);

    proc.stdout.on('data', (d) => {
      const text = d.toString('utf8');
      if (readyPattern.test(text) && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        resolve();
      }
    });

    proc.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        reject(err);
      }
    });

    proc.on('exit', (code) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        reject(new Error(`Server process exited prematurely with code ${code}. Stderr: ${stderrBuf}`));
      }
    });
  });

  return {
    proc,
    port,
    url: `http://127.0.0.1:${port}`,
    dataDir,
    request: (pathOrOpts, extra) => {
      if (typeof pathOrOpts === 'string') {
        return request(pathOrOpts, { port, ...extra });
      }
      return request({ port, ...pathOrOpts });
    },
    loginPin: async (pin = env.APP_PIN || '2210') => {
      const res = await request('/api/verify-pin', {
        port,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { pin }
      });
      const tok = res && res.data && res.data.token ? res.data.token : '';
      return { token: tok, headers: tok ? { Authorization: `Bearer ${tok}` } : {} };
    },
    stop: async () => {
      activeSpawnedProcesses.delete(proc);
      if (!proc.killed && proc.exitCode === null) {
        if (process.platform === 'win32' && proc.pid) {
          try {
            execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore' });
          } catch (e) {}
        } else {
          await new Promise((resolve) => {
            let killed = false;
            const forceKillTimer = setTimeout(() => {
              if (!killed) {
                try { proc.kill('SIGKILL'); } catch (e) {}
              }
            }, 2000);

            proc.once('exit', () => {
              killed = true;
              clearTimeout(forceKillTimer);
              resolve();
            });

            try {
              proc.kill('SIGTERM');
            } catch (e) {
              resolve();
            }
          });
        }
      }
      if (ownedTempDir) {
        try { fs.rmSync(ownedTempDir, { recursive: true, force: true }); } catch (e) {}
      }
    }
  };
}

// ============================================================================
// 3. PAYLOAD SIMULATION UTILITY
// ============================================================================

/**
 * Simulates standard trading system payloads for opaque-box testing.
 * @param {'trade'|'candle'|'order'|'depth'|'quote'|'lightstreamer'} type
 * @param {object} [overrides]
 * @returns {object}
 */
function simulatePayload(type, overrides = {}) {
  switch (type.toLowerCase()) {
    case 'trade':
      return {
        ticket: overrides.ticket || `TK-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        time: overrides.time || '11:15:30',
        price: overrides.price !== undefined ? overrides.price : 15.20,
        volume: overrides.volume !== undefined ? overrides.volume : 500,
        type: overrides.type || 'BUY',
        offensive: overrides.offensive !== undefined ? overrides.offensive : true,
        symbol: overrides.symbol || 'COMI',
        isin: overrides.isin || 'EGS30581C010',
        ...overrides
      };

    case 'candle':
      return {
        time: overrides.time || Math.floor(Date.now() / 1000),
        open: overrides.open !== undefined ? overrides.open : 15.00,
        high: overrides.high !== undefined ? overrides.high : 15.50,
        low: overrides.low !== undefined ? overrides.low : 14.80,
        close: overrides.close !== undefined ? overrides.close : 15.30,
        volume: overrides.volume !== undefined ? overrides.volume : 25000,
        ...overrides
      };

    case 'order':
      return {
        orderId: overrides.orderId || Math.floor(Math.random() * 900000) + 100000,
        isin: overrides.isin || 'EGS30581C010',
        symbol: overrides.symbol || 'COMI',
        price: overrides.price !== undefined ? overrides.price : 15.20,
        originalVolume: overrides.originalVolume !== undefined ? overrides.originalVolume : 10000,
        volumeTraded: overrides.volumeTraded !== undefined ? overrides.volumeTraded : 0,
        orderAction: overrides.orderAction || 'open',
        orderType: overrides.orderType || 'buy',
        ...overrides
      };

    case 'depth':
      return {
        isin: overrides.isin || 'EGS30581C010',
        symbol: overrides.symbol || 'COMI',
        bids: overrides.bids || [
          { price: 15.20, volume: 5000, ordersCount: 3 },
          { price: 15.15, volume: 8000, ordersCount: 5 },
          { price: 15.10, volume: 12000, ordersCount: 8 }
        ],
        asks: overrides.asks || [
          { price: 15.25, volume: 4000, ordersCount: 2 },
          { price: 15.30, volume: 7500, ordersCount: 4 },
          { price: 15.35, volume: 15000, ordersCount: 10 }
        ],
        ...overrides
      };

    case 'quote':
      return {
        symbol: overrides.symbol || 'COMI',
        isin: overrides.isin || 'EGS30581C010',
        lastPrice: overrides.lastPrice !== undefined ? overrides.lastPrice : 15.20,
        openPrice: overrides.openPrice !== undefined ? overrides.openPrice : 15.00,
        highPrice: overrides.highPrice !== undefined ? overrides.highPrice : 15.50,
        lowPrice: overrides.lowPrice !== undefined ? overrides.lowPrice : 14.80,
        previousClose: overrides.previousClose !== undefined ? overrides.previousClose : 15.00,
        change: overrides.change !== undefined ? overrides.change : 0.20,
        changePct: overrides.changePct !== undefined ? overrides.changePct : 1.33,
        totalVolume: overrides.totalVolume !== undefined ? overrides.totalVolume : 350000,
        totalValue: overrides.totalValue !== undefined ? overrides.totalValue : 5320000,
        tradesCount: overrides.tradesCount !== undefined ? overrides.tradesCount : 142,
        ...overrides
      };

    case 'lightstreamer':
      return {
        itemName: overrides.itemName || 'tsEGS30581C010',
        schema: overrides.schema || ['last', 'vol', 'time', 'type'],
        values: overrides.values || {
          last: '15.20',
          vol: '1000',
          time: '11:15:30',
          type: 'BUY'
        },
        ...overrides
      };

    default:
      return { type, timestamp: Date.now(), ...overrides };
  }
}

// ============================================================================
// 4. TEST RUNNER LIFECYCLE & REGISTRY
// ============================================================================

class Suite {
  constructor(name, parent = null) {
    this.name = name;
    this.parent = parent;
    this.suites = [];
    this.tests = [];
    this.beforeHooks = [];
    this.afterHooks = [];
    this.beforeEachHooks = [];
    this.afterEachHooks = [];
    this.skipped = false;
    this.only = false;
  }

  getAncestors() {
    const list = [];
    let cur = this;
    while (cur) {
      list.unshift(cur);
      cur = cur.parent;
    }
    return list;
  }

  getFullName() {
    return this.getAncestors().map(s => s.name).join(' > ');
  }
}

class TestCase {
  constructor(name, fn, options = {}, suite = null) {
    this.name = name;
    this.fn = fn;
    this.options = options;
    this.suite = suite;
    this.skipped = typeof options === 'object' && options ? !!options.skip : false;
    this.only = typeof options === 'object' && options ? !!options.only : false;
    this.timeout = typeof options === 'number' ? options : ((options && options.timeout) || 15000);
  }

  getFullName() {
    const prefix = this.suite ? this.suite.getFullName() : '';
    return prefix ? `${prefix} > ${this.name}` : this.name;
  }
}

let rootSuites = [];
let currentSuite = null;
let isRunnerManaged = false;

function setRunnerManaged(flag) {
  isRunnerManaged = !!flag;
}

function resetRegistry() {
  rootSuites = [];
  currentSuite = null;
}

function getRegistry() {
  return rootSuites;
}

/**
 * Declares a test suite block.
 * @param {string} suiteName
 * @param {function} fn
 */
function describe(suiteName, fn) {
  const suite = new Suite(suiteName, currentSuite);
  if (currentSuite) {
    currentSuite.suites.push(suite);
  } else {
    rootSuites.push(suite);
  }
  const prev = currentSuite;
  currentSuite = suite;
  try {
    fn();
  } finally {
    currentSuite = prev;
  }
}

describe.skip = function(suiteName, fn) {
  describe(suiteName, () => {
    if (currentSuite) currentSuite.skipped = true;
    fn();
  });
};

describe.only = function(suiteName, fn) {
  describe(suiteName, () => {
    if (currentSuite) currentSuite.only = true;
    fn();
  });
};

/**
 * Declares a single test case.
 * @param {string} testName
 * @param {function} fn
 * @param {object} [options]
 */
function test(testName, fn, options = {}) {
  let suite = currentSuite;
  if (!suite) {
    suite = new Suite('Root Suite');
    rootSuites.push(suite);
    currentSuite = suite;
  }
  const t = new TestCase(testName, fn, options, suite);
  suite.tests.push(t);
  return t;
}

test.skip = function(testName, fn, options = {}) {
  return test(testName, fn, { ...options, skip: true });
};

test.only = function(testName, fn, options = {}) {
  return test(testName, fn, { ...options, only: true });
};

const it = test;

/**
 * Runs once before all tests in the current suite.
 * @param {function} fn
 */
function before(fn) {
  if (!currentSuite) {
    currentSuite = new Suite('Root Suite');
    rootSuites.push(currentSuite);
  }
  currentSuite.beforeHooks.push(fn);
}

/**
 * Runs once after all tests in the current suite.
 * @param {function} fn
 */
function after(fn) {
  if (!currentSuite) {
    currentSuite = new Suite('Root Suite');
    rootSuites.push(currentSuite);
  }
  currentSuite.afterHooks.push(fn);
}

/**
 * Runs before each test in the current suite and child suites.
 * @param {function} fn
 */
function beforeEach(fn) {
  if (!currentSuite) {
    currentSuite = new Suite('Root Suite');
    rootSuites.push(currentSuite);
  }
  currentSuite.beforeEachHooks.push(fn);
}

/**
 * Runs after each test in the current suite and child suites.
 * @param {function} fn
 */
function afterEach(fn) {
  if (!currentSuite) {
    currentSuite = new Suite('Root Suite');
    rootSuites.push(currentSuite);
  }
  currentSuite.afterEachHooks.push(fn);
}

/**
 * Executes all registered test suites.
 * @param {object} [options]
 * @param {boolean} [options.bail=false] - Stop on first failure
 * @param {boolean} [options.verbose=false] - Detailed logging
 * @param {string} [options.featureFilter] - Case-insensitive filter on test or suite name
 * @param {function} [options.onTestStart] - Callback on test start
 * @param {function} [options.onTestEnd] - Callback on test completion
 * @param {number} [options.timeout=15000] - Default test timeout
 * @returns {Promise<{total: number, passed: number, failed: number, skipped: number, duration: number, results: Array}>}
 */
async function executeRegistry(options = {}) {
  const {
    bail = false,
    verbose = false,
    featureFilter = null,
    onTestStart = null,
    onTestEnd = null,
    timeout: defaultTimeout = 15000
  } = options;

  const results = [];
  let shouldBail = false;

  async function runHookList(hooks) {
    for (const hook of hooks) {
      await Promise.resolve(hook());
    }
  }

  async function executeSuite(suite) {
    if (shouldBail) return;

    // Run suite before hooks
    try {
      await runHookList(suite.beforeHooks);
    } catch (hookErr) {
      results.push({
        name: `before hook failed in suite: ${suite.getFullName()}`,
        fullName: `${suite.getFullName()} > before hook`,
        suitePath: suite.getFullName(),
        status: 'FAIL',
        durationMs: 0,
        error: hookErr
      });
      if (bail) {
        shouldBail = true;
        return;
      }
    }

    const ancestors = suite.getAncestors();
    const allBeforeEach = ancestors.flatMap(s => s.beforeEachHooks);
    const allAfterEach = ancestors.slice().reverse().flatMap(s => s.afterEachHooks);

    // Run tests in current suite
    for (const testCase of suite.tests) {
      if (shouldBail) break;

      const fullName = testCase.getFullName();

      // Feature filter check
      if (featureFilter && !fullName.toLowerCase().includes(featureFilter.toLowerCase())) {
        continue;
      }

      // Skip check
      if (testCase.skipped || suite.skipped) {
        const skipRes = {
          name: testCase.name,
          fullName,
          suitePath: suite.getFullName(),
          status: 'SKIP',
          durationMs: 0,
          error: null
        };
        results.push(skipRes);
        if (onTestEnd) onTestEnd(skipRes);
        continue;
      }

      if (onTestStart) onTestStart(testCase);

      const startTime = process.hrtime.bigint();
      let testErr = null;

      try {
        // Run beforeEach hooks
        await runHookList(allBeforeEach);

        // Run test body with timeout guard
        const timeoutMs = testCase.timeout || defaultTimeout;
        let timer;
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Test timed out after ${timeoutMs}ms: ${fullName}`));
          }, timeoutMs);
          if (timer.unref) timer.unref();
        });

        try {
          await Promise.race([
            Promise.resolve().then(() => testCase.fn()),
            timeoutPromise
          ]);
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        testErr = err;
      } finally {
        // Run afterEach hooks
        try {
          await runHookList(allAfterEach);
        } catch (afterErr) {
          if (!testErr) testErr = afterErr;
        }
      }

      const endTime = process.hrtime.bigint();
      const durationMs = Number((endTime - startTime) / 1000000n);

      const testResult = {
        name: testCase.name,
        fullName,
        suitePath: suite.getFullName(),
        status: testErr ? 'FAIL' : 'PASS',
        durationMs,
        error: testErr
      };

      results.push(testResult);
      if (onTestEnd) onTestEnd(testResult);

      if (testErr && bail) {
        shouldBail = true;
        break;
      }
    }

    // Run nested child suites
    for (const childSuite of suite.suites) {
      if (shouldBail) break;
      await executeSuite(childSuite);
    }

    // Run suite after hooks
    try {
      await runHookList(suite.afterHooks);
    } catch (hookErr) {
      results.push({
        name: `after hook failed in suite: ${suite.getFullName()}`,
        fullName: `${suite.getFullName()} > after hook`,
        suitePath: suite.getFullName(),
        status: 'FAIL',
        durationMs: 0,
        error: hookErr
      });
      if (bail) {
        shouldBail = true;
      }
    }
  }

  for (const root of rootSuites) {
    if (shouldBail) break;
    await executeSuite(root);
  }

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const skipped = results.filter(r => r.status === 'SKIP').length;
  const total = results.length;
  const duration = results.reduce((acc, r) => acc + r.durationMs, 0);

  return {
    total,
    passed,
    failed,
    skipped,
    duration,
    results
  };
}

// Standalone execution handler when test file is executed directly (e.g. node tier1_features.test.js)
setImmediate(async () => {
  if (!isRunnerManaged && require.main && require.main !== module) {
    if (rootSuites.length > 0) {
      console.log('Running test suite standalone...');
      const summary = await executeRegistry({ verbose: true });
      for (const r of summary.results) {
        const symbol = r.status === 'PASS' ? '✔' : r.status === 'SKIP' ? '↷' : '✖';
        console.log(`  ${symbol} [${r.status}] ${r.fullName} (${r.durationMs}ms)`);
        if (r.error) {
          console.error(`     ${r.error.message || r.error}`);
        }
      }
      console.log(`\nResults: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped (${summary.duration}ms)`);
      process.exit(summary.failed > 0 ? 1 : 0);
    }
  }
});

// ============================================================================
// 5. EXPORTS
// ============================================================================

module.exports = {
  // Test framework exports
  describe,
  test,
  it,
  before,
  after,
  beforeEach,
  afterEach,

  // Assertion utilities
  assertHttpOk,
  assertJsonContract,
  assertNumericNear,
  assertArrayNonEmpty,
  assertWithinBounds,

  // Standard assert re-exports
  assert,
  strictEqual: assert.strictEqual,
  deepStrictEqual: assert.deepStrictEqual,
  notStrictEqual: assert.notStrictEqual,
  notDeepStrictEqual: assert.notDeepStrictEqual,
  ok: assert.ok,
  throws: assert.throws,
  rejects: assert.rejects,
  match: assert.match,
  fail: assert.fail,
  doesNotThrow: assert.doesNotThrow,
  doesNotReject: assert.doesNotReject,

  // Network & Server utilities
  request,
  spawnServer,
  isServerRunning,
  simulatePayload,

  // Execution engine & runner control
  setRunnerManaged,
  resetRegistry,
  getRegistry,
  executeRegistry,
  run: executeRegistry
};
