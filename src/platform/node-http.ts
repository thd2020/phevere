import * as http from 'http';
import * as https from 'https';
import fetch, { RequestInit } from 'node-fetch';
import {
  DictionaryError,
  WIKIMEDIA_USER_AGENT,
  isWikimediaHost,
  withTimeout,
  type HttpClient,
  type HttpRequestInit,
  type HttpTextResponse,
  type HttpBytesResponse,
} from '@phevere/core';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const FALLBACK_WIKI_UA = 'Phevere/4.3.12 (https://github.com/thd2020/phevere)';

function isWikiUrl(url: string): boolean {
  if (typeof isWikimediaHost === 'function') return isWikimediaHost(url);
  const m = String(url || '').match(/^[a-z]+:\/\/([^/?#]+)/i);
  return !!m && /(^|\.)(wikipedia|wiktionary|wikidata|wikimedia|wikibooks|wikiquote|wikisource|wikiversity|wikivoyage|wikinews|mediawiki)\.org$/i.test(m[1]);
}

function wikiUserAgent(): string {
  return WIKIMEDIA_USER_AGENT || FALLBACK_WIKI_UA;
}

/**
 * Connections are kept open between requests. Electron 28 runs Node 18, whose default agent
 * closes every connection after one response, so each request paid a new TCP and TLS handshake
 * (several hundred milliseconds to Wikimedia's edge from Asia). Browsers and Node 19 and later
 * keep connections alive by default.
 */
const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15_000 });
const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15_000 });

type NetFetch = (input: string, init?: Record<string, unknown>) => Promise<HttpResponseLike>;
interface HttpResponseLike {
  ok: boolean;
  status: number;
  statusText: string;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

let electronNetBroken = false;
let electronNetHealthy = false;
let watchedApp: object | null = null;
const utilityCrashTimes: number[] = [];
const UTILITY_CRASH_WINDOW_MS = 30_000;
const UTILITY_CRASH_THRESHOLD = 3;

interface ChildProcessGoneDetails {
  type?: string;
  reason?: string;
  exitCode?: number;
  serviceName?: string;
}

interface ElectronAppLike {
  isReady?: () => boolean;
  on?: (event: string, listener: (_event: unknown, details: ChildProcessGoneDetails) => void) => void;
}

function installElectronNetHealthWatch(appObj: ElectronAppLike | undefined): void {
  if (!appObj || typeof appObj.on !== 'function' || watchedApp === appObj) return;
  watchedApp = appObj;
  appObj.on('child-process-gone', (_event, details) => {
    if (details?.type !== 'Utility') return;
    if (details.reason !== 'crashed' && details.reason !== 'killed') return;
    if (details.serviceName && /NetworkService/i.test(details.serviceName)) {
      electronNetBroken = true;
      return;
    }
    const now = Date.now();
    utilityCrashTimes.push(now);
    while (utilityCrashTimes.length && now - utilityCrashTimes[0] > UTILITY_CRASH_WINDOW_MS) {
      utilityCrashTimes.shift();
    }
    if (utilityCrashTimes.length >= UTILITY_CRASH_THRESHOLD) {
      electronNetBroken = true;
    }
  });
}

export function _resetElectronNetHealthForTest(): void {
  electronNetBroken = false;
  electronNetHealthy = false;
  watchedApp = null;
  utilityCrashTimes.length = 0;
}

function electronFetch(): NetFetch | null {
  if (electronNetBroken) return null;
  try {
    // Use Chromium's network stack once Electron is ready (HTTP/2, TLS 1.3 session cache, OS proxy).
    const electron = require('electron') as { app?: ElectronAppLike; net?: { fetch?: NetFetch } };
    installElectronNetHealthWatch(electron?.app);
    if (!electronNetBroken && electron?.app?.isReady?.() && typeof electron.net?.fetch === 'function') {
      return electron.net.fetch.bind(electron.net);
    }
  } catch {
    /* outside Electron */
  }
  return null;
}

function agentFor(parsed: URL): http.Agent {
  return parsed.protocol === 'http:' ? httpAgent : httpsAgent;
}

async function nodeFetch(
  url: string,
  options: HttpRequestInit | undefined,
  timeoutMs: number,
  headers: Record<string, string>,
): Promise<HttpResponseLike> {
  try {
    return await withTimeout(
      fetch(url, {
        method: options?.method || 'GET',
        body: options?.body,
        timeout: timeoutMs,
        headers,
        agent: agentFor,
      } as RequestInit),
      timeoutMs + 500,
      `fetch ${url.slice(0, 64)}`,
    );
  } catch (error) {
    if (error instanceof DictionaryError) throw error;
    const msg = error instanceof Error ? error.message : 'Unknown error';
    const aborted = /abort|timed out|timeout|network timeout/i.test(msg);
    throw new DictionaryError(`Request failed: ${msg}`, aborted ? 'TIMEOUT' : 'NETWORK_ERROR', true);
  }
}

async function rawFetch(url: string, options?: HttpRequestInit): Promise<HttpResponseLike> {
  const timeoutMs = options?.timeoutMs ?? 9000;
  const wiki = isWikiUrl(url);
  const wikiUa = wikiUserAgent();
  const headers: Record<string, string> = {
    'User-Agent': wiki ? wikiUa : DEFAULT_UA,
    ...(wiki ? { 'Api-User-Agent': wikiUa } : {}),
    ...(options?.headers || {}),
  };
  if (wiki) {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === 'user-agent' && /Mozilla\/5\.0/i.test(headers[k])) {
        delete headers[k];
        headers['User-Agent'] = wikiUa;
      }
    }
  }
  const netFetch = electronFetch();
  if (netFetch) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let electronErr: unknown = null;
    let failedInElectron = false;
    try {
      const res = await withTimeout(
        netFetch(url, {
          method: options?.method || 'GET',
          body: options?.body,
          headers,
          signal: controller.signal,
        }),
        timeoutMs + 500,
        `fetch ${url.slice(0, 64)}`,
      );
      electronNetHealthy = true;
      return res;
    } catch (error) {
      failedInElectron = true;
      electronErr = error;
    } finally {
      clearTimeout(timer);
    }
    if (failedInElectron) {
      const elapsed = Date.now() - started;
      const errMsg = electronErr instanceof Error ? electronErr.message : 'Unknown error';
      const timedOut = controller.signal.aborted || /abort|timed out|timeout|network timeout/i.test(errMsg);
      // Do not double the timeout on a blocked/slow remote host when Electron's network stack is healthy.
      if (timedOut && electronNetHealthy) {
        if (electronErr instanceof DictionaryError) throw electronErr;
        throw new DictionaryError(`Request failed: ${errMsg}`, 'TIMEOUT', true);
      }
      const fallbackBudget = timedOut ? Math.min(timeoutMs, 2000) : Math.max(1500, timeoutMs - elapsed);
      try {
        const res = await nodeFetch(url, options, fallbackBudget, headers);
        // Chromium's network utility process is wedged while OS networking works.
        electronNetBroken = true;
        return res;
      } catch {
        if (electronErr instanceof DictionaryError) throw electronErr;
        throw new DictionaryError(`Request failed: ${errMsg}`, timedOut ? 'TIMEOUT' : 'NETWORK_ERROR', true);
      }
    }
  }
  return nodeFetch(url, options, timeoutMs, headers);
}

export function createNodeHttpClient(): HttpClient {
  return {
    async requestJson<T>(url: string, options?: HttpRequestInit): Promise<T> {
      const timeoutMs = options?.timeoutMs ?? 9000;
      const method = (options?.method || 'GET').toUpperCase();
      const headers: Record<string, string> = { ...(options?.headers || {}) };
      if (options?.body && !headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
      const response = await rawFetch(url, { ...options, method, headers, timeoutMs });
      if (!response.ok) {
        throw new DictionaryError(
          `HTTP ${response.status}: ${response.statusText}`,
          `HTTP_${response.status}`,
          response.status === 429 || response.status >= 500,
        );
      }
      return (await withTimeout(response.json() as Promise<T>, timeoutMs, 'response.json')) as T;
    },

    async requestText(url: string, options?: HttpRequestInit): Promise<HttpTextResponse> {
      const timeoutMs = options?.timeoutMs ?? 9000;
      const response = await rawFetch(url, { ...options, timeoutMs });
      const text = await withTimeout(response.text(), timeoutMs, 'response.text');
      return { ok: response.ok, status: response.status, text };
    },

    async requestBytes(url: string, options?: HttpRequestInit): Promise<HttpBytesResponse> {
      const timeoutMs = options?.timeoutMs ?? 9000;
      const response = await rawFetch(url, { ...options, timeoutMs });
      const buf = Buffer.from(await withTimeout(response.arrayBuffer(), timeoutMs, 'response.arrayBuffer'));
      return {
        ok: response.ok,
        status: response.status,
        bytes: buf,
        contentType: response.headers.get('content-type') || '',
      };
    },
  };
}
