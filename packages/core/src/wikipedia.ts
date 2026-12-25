export interface WikipediaResult {
  title: string;
  extract: string;
  url: string;
  language: string;
  pageId: number;
  thumbnail?: string;
}

import { BaseService, DictionaryError } from './base';
import { getHttp } from './runtime';
import { bytesToBase64 } from './http';
import { WIKIMEDIA_USER_AGENT } from './net';

export interface WikipediaSearchResult {
  query: string;
  results: WikipediaResult[];
  totalResults: number;
}

const WIKI_HEADERS: Record<string, string> = {
  'User-Agent': WIKIMEDIA_USER_AGENT,
  'Api-User-Agent': WIKIMEDIA_USER_AGENT,
};

function titleSlug(title: string): string {
  return encodeURIComponent(String(title || '').trim().replace(/ /g, '_'));
}

function isRateLimitError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === 'HTTP_429' || /\bHTTP[ _]?429\b/.test(String(e?.message || err || ''));
}

function isNetworkError(err: unknown): boolean {
  const e = err as { code?: unknown } | null;
  return e?.code === 'NETWORK_ERROR' || e?.code === 'TIMEOUT' || e?.code === 'CANCELLED';
}

function attrEsc(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function normalizeWikiLang(language?: string): string {
  const raw = String(language || 'en').trim().toLowerCase();
  return /^[a-z]{2,12}(?:-[a-z0-9]{2,10})*$/.test(raw) && raw !== 'auto' ? raw : 'en';
}

function wrapWikipediaDocument(html: string, language: string, title: string): string {
  const lang = normalizeWikiLang(language);
  const cleaned = String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '');
  const slug = titleSlug(title);
  const origin = `https://${lang}.wikipedia.org`;
  const base = `${origin}/wiki/${slug}`;
  return `<!DOCTYPE html><html lang="${attrEsc(lang)}"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="referrer" content="no-referrer"/>
<base href="${attrEsc(base)}"/>
<style>
  html, body { margin: 0; background: #fffdf9; color: #1c1917; }
  body { padding: 12px 14px 28px; font: 17px/1.55 Georgia, "Times New Roman", serif; }
  img, video, audio { max-width: 100%; height: auto; }
  table { max-width: 100%; font-size: 0.88em; }
  a { color: #0f6e71; }
  .mw-empty-elt, .noprint { display: none; }
  figure { margin: 12px 0; }
  h1, h2, h3 { font-weight: 650; letter-spacing: -0.02em; line-height: 1.2; }
</style>
</head><body>${cleaned}</body></html>`;
}

export class WikipediaService extends BaseService {
  private static readonly MAX_CACHE_ENTRIES = 100;
  private static readonly MAX_THUMB_ENTRIES = 200;
  private cache = new Map<string, { result: WikipediaSearchResult; timestamp: number }>();
  private cacheTimeout = 60 * 60 * 1000; // 1 hour
  private thumbCache = new Map<string, string>();

  private getCached(key: string): WikipediaSearchResult | undefined {
    const cached = this.cache.get(key);
    if (!cached) return undefined;
    if (Date.now() - cached.timestamp >= this.cacheTimeout) {
      this.cache.delete(key);
      return undefined;
    }
    // Refresh recency for LRU eviction.
    this.cache.delete(key);
    this.cache.set(key, cached);
    return cached.result;
  }

  private setCached(key: string, result: WikipediaSearchResult): void {
    this.cache.delete(key);
    this.cache.set(key, { result, timestamp: Date.now() });
    while (this.cache.size > WikipediaService.MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  /**
   * Search Wikipedia for a term
   */
  async search(term: string, language: string = 'en', limit: number = 5): Promise<WikipediaSearchResult> {
    language = normalizeWikiLang(language);
    const q = String(term || '').trim();
    if (!q) return { query: term, results: [], totalResults: 0 };
    const cacheKey = `${q.toLowerCase()}_${language}_${limit}`;

    const cached = this.getCached(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const url = `https://${language}.wikipedia.org/api/rest_v1/page/summary/${titleSlug(q)}`;

      const response = await this.request<{
        title: string;
        extract: string;
        content_urls?: { desktop?: { page?: string } };
        pageid: number;
        thumbnail?: { source: string };
      }>(url, { headers: WIKI_HEADERS });

      const thumbnail = await this.toEmbeddableThumb(response.thumbnail?.source, language);

      const result: WikipediaSearchResult = {
        query: term,
        results: [
          {
            title: response.title,
            extract: response.extract || '',
            url:
              response.content_urls?.desktop?.page ||
              `https://${language}.wikipedia.org/wiki/${titleSlug(response.title)}`,
            language,
            pageId: response.pageid,
            thumbnail,
          },
        ],
        totalResults: 1,
      };

      if (result.results.length > 0) {
        this.setCached(cacheKey, result);
      }
      return result;
    } catch (error) {
      if (isRateLimitError(error)) {
        console.warn('Wikipedia summary rate-limited:', error);
        return { query: term, results: [], totalResults: 0 };
      }
      const fallback = await this.searchAPI(q, language, limit);
      if (fallback.results.length > 0) {
        this.setCached(cacheKey, fallback);
      }
      return fallback;
    }
  }

  /**
   * Batched Wikipedia search (single Action API query with extracts, thumbs and URLs),
   * falling back to list=search only if the batched query fails for a non-network/non-429 reason.
   */
  private async searchAPI(term: string, language: string = 'en', limit: number = 5): Promise<WikipediaSearchResult> {
    language = normalizeWikiLang(language);
    const q = String(term || '').trim();
    if (!q) return { query: term, results: [], totalResults: 0 };
    const cacheKey = `hits_${q.toLowerCase()}_${language}_${limit}`;
    const cached = this.getCached(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const url =
        `https://${language}.wikipedia.org/w/api.php?action=query&format=json&generator=search` +
        `&gsrsearch=${encodeURIComponent(q)}&gsrlimit=${limit}` +
        `&prop=extracts|pageimages|info&exintro=1&explaintext=1&exsentences=3&exlimit=max` +
        `&piprop=thumbnail&pithumbsize=160&pilimit=max&inprop=url&origin=*`;

      const response = await this.request<{
        error?: { code?: string; info?: string };
        query?: {
          pages?: Record<
            string,
            {
              pageid: number;
              title: string;
              index?: number;
              extract?: string;
              fullurl?: string;
              thumbnail?: { source?: string };
            }
          >;
          searchinfo?: { totalhits?: number };
        };
      }>(url, { headers: WIKI_HEADERS });

      if (response?.error) {
        throw new DictionaryError(
          response.error.info || 'Wikipedia API error',
          response.error.code || 'WIKI_API_ERROR',
          false,
        );
      }

      const pages = Object.values(response.query?.pages || {}).sort(
        (a, b) => (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER),
      );

      const results: WikipediaResult[] = await Promise.all(
        pages.slice(0, limit).map(async (page) => ({
          title: page.title,
          extract: (page.extract || '').trim(),
          url: page.fullurl || `https://${language}.wikipedia.org/wiki/${titleSlug(page.title)}`,
          language,
          pageId: page.pageid,
          thumbnail: await this.toEmbeddableThumb(page.thumbnail?.source, language),
        })),
      );

      const result: WikipediaSearchResult = {
        query: term,
        results,
        totalResults: response.query?.searchinfo?.totalhits ?? results.length,
      };

      if (results.length > 0) {
        this.setCached(cacheKey, result);
      }
      return result;
    } catch (error) {
      if (isRateLimitError(error) || isNetworkError(error)) {
        console.warn('Wikipedia search failed:', error);
        return {
          query: term,
          results: [],
          totalResults: 0,
        };
      }
      try {
        const fallbackUrl =
          `https://${language}.wikipedia.org/w/api.php?action=query&format=json&list=search` +
          `&srsearch=${encodeURIComponent(q)}&srlimit=${limit}&origin=*`;

        const response = await this.request<{
          query?: {
            search?: Array<{
              title: string;
              snippet: string;
              pageid: number;
            }>;
            searchinfo?: { totalhits?: number };
          };
        }>(fallbackUrl, { headers: WIKI_HEADERS });

        const items = response.query?.search || [];
        const results: WikipediaResult[] = items.map((item) => ({
          title: item.title,
          extract: this.stripWikiHtml(item.snippet),
          url: `https://${language}.wikipedia.org/wiki/${titleSlug(item.title)}`,
          language,
          pageId: item.pageid,
        }));

        const result: WikipediaSearchResult = {
          query: term,
          results,
          totalResults: response.query?.searchinfo?.totalhits ?? results.length,
        };

        if (results.length > 0) {
          this.setCached(cacheKey, result);
        }
        return result;
      } catch (fallbackError) {
        console.warn('Wikipedia search failed:', fallbackError);
        return {
          query: term,
          results: [],
          totalResults: 0,
        };
      }
    }
  }

  private async getPageInfoByTitle(
    title: string,
    language: string,
  ): Promise<{
    extract: string;
    url: string;
    thumbnail?: string;
  }> {
    try {
      const url = `https://${language}.wikipedia.org/api/rest_v1/page/summary/${titleSlug(title)}`;

      const response = await this.request<{
        extract: string;
        content_urls?: { desktop?: { page?: string } };
        thumbnail?: { source: string };
      }>(url, { headers: WIKI_HEADERS });

      const thumbnail =
        (await this.toEmbeddableThumb(response.thumbnail?.source, language)) ||
        (await this.fetchPageImageThumb(title, language));

      return {
        extract: response.extract || '',
        url: response.content_urls?.desktop?.page || `https://${language}.wikipedia.org/wiki/${titleSlug(title)}`,
        thumbnail,
      };
    } catch {
      const thumb = await this.fetchPageImageThumb(title, language);
      return {
        extract: '',
        url: `https://${language}.wikipedia.org/wiki/${titleSlug(title)}`,
        thumbnail: thumb,
      };
    }
  }

  private async fetchPageImageThumb(title: string, language: string): Promise<string | undefined> {
    try {
      const url =
        `https://${language}.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages&piprop=thumbnail&pithumbsize=160` +
        `&titles=${encodeURIComponent(title)}&origin=*`;
      const response = await this.request<{
        query?: { pages?: Record<string, { thumbnail?: { source?: string } }> };
      }>(url, { headers: WIKI_HEADERS });
      const pages = response.query?.pages || {};
      const first = Object.values(pages)[0];
      return this.toEmbeddableThumb(first?.thumbnail?.source, language);
    } catch {
      return undefined;
    }
  }

  /**
   * Fetch Wikimedia thumb into a data URL so the popup <img> does not depend on
   * renderer hotlink / Referer policy (common cause of broken placeholders).
   */
  private async toEmbeddableThumb(source: string | undefined, language: string): Promise<string | undefined> {
    if (!source) return undefined;
    if (source.startsWith('data:')) return source;
    const cached = this.thumbCache.get(source);
    if (cached) return cached;

    try {
      const response = await getHttp().requestBytes(source, {
        headers: {
          ...WIKI_HEADERS,
          Accept: 'image/*,*/*;q=0.8',
          Referer: `https://${language}.wikipedia.org/`,
        },
        timeoutMs: 8000,
        slot: 'first',
      });
      if (!response.ok) return undefined;
      const ctype = response.contentType || 'image/jpeg';
      if (!ctype.startsWith('image/')) return undefined;
      const dataUrl = `data:${ctype};base64,${bytesToBase64(response.bytes)}`;
      this.thumbCache.delete(source);
      this.thumbCache.set(source, dataUrl);
      while (this.thumbCache.size > WikipediaService.MAX_THUMB_ENTRIES) {
        const oldest = this.thumbCache.keys().next().value;
        if (oldest === undefined) break;
        this.thumbCache.delete(oldest);
      }
      return dataUrl;
    } catch (error) {
      console.warn('Wikipedia thumb fetch failed', source, error);
      return undefined;
    }
  }

  private stripWikiHtml(html: string): string {
    return (html || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
  }

  async getRandomArticle(language: string = 'en'): Promise<WikipediaResult | null> {
    language = normalizeWikiLang(language);
    try {
      const url = `https://${language}.wikipedia.org/api/rest_v1/page/random/summary`;

      const response = await this.request<{
        title: string;
        extract: string;
        content_urls?: { desktop?: { page?: string } };
        pageid: number;
        thumbnail?: { source: string };
      }>(url, { headers: WIKI_HEADERS });

      return {
        title: response.title,
        extract: response.extract || '',
        url:
          response.content_urls?.desktop?.page ||
          `https://${language}.wikipedia.org/wiki/${titleSlug(response.title)}`,
        language,
        pageId: response.pageid,
        thumbnail: await this.toEmbeddableThumb(response.thumbnail?.source, language),
      };
    } catch (error) {
      console.warn('Failed to get random Wikipedia article:', error);
      return null;
    }
  }

  async getCategories(pageId: number, language: string = 'en'): Promise<string[]> {
    language = normalizeWikiLang(language);
    try {
      const url = `https://${language}.wikipedia.org/w/api.php?action=query&format=json&prop=categories&pageids=${pageId}&cllimit=10&origin=*`;

      const response = await this.request<{
        query?: {
          pages?: {
            [key: string]: {
              categories?: Array<{ title: string }>;
            };
          };
        };
      }>(url, { headers: WIKI_HEADERS });

      const page = response.query?.pages?.[pageId];
      return page?.categories?.map((cat) => cat.title.replace('Category:', '')) || [];
    } catch (error) {
      console.warn('Failed to get categories:', error);
      return [];
    }
  }

  async getRelatedArticles(pageId: number, language: string = 'en', limit: number = 5): Promise<WikipediaResult[]> {
    language = normalizeWikiLang(language);
    try {
      const url = `https://${language}.wikipedia.org/w/api.php?action=query&format=json&prop=links&pageids=${pageId}&pllimit=${limit}&origin=*`;

      const response = await this.request<{
        query?: {
          pages?: {
            [key: string]: {
              links?: Array<{ title: string }>;
            };
          };
        };
      }>(url, { headers: WIKI_HEADERS });

      const page = response.query?.pages?.[pageId];
      if (!page?.links) return [];

      const related: WikipediaResult[] = [];
      for (const link of page.links.slice(0, limit)) {
        const info = await this.getPageInfoByTitle(link.title, language);
        related.push({
          title: link.title,
          extract: info.extract,
          url: info.url,
          language,
          pageId: 0,
          thumbnail: info.thumbnail,
        });
      }
      return related;
    } catch (error) {
      console.warn('Failed to get related articles:', error);
      return [];
    }
  }

  /**
   * Title search (multiple hits). `search()` prefers an exact REST summary and
   * often returns a single card; the Wikipedia tab wants a list like desktop.
   */
  async searchHits(term: string, language: string = 'en', limit: number = 5): Promise<WikipediaSearchResult> {
    const q = (term || '').trim();
    if (!q) return { query: term, results: [], totalResults: 0 };
    return this.searchAPI(q, language, limit);
  }

  /**
   * Parsoid HTML for an in-app article reader (Wikipedia refuses iframe embedding).
   */
  async fetchArticleHtml(title: string, language: string = 'en'): Promise<string> {
    language = normalizeWikiLang(language);
    const slug = titleSlug(title);
    if (!slug) throw new DictionaryError('No Wikipedia title', 'WIKI_TITLE', false);
    const headers = {
      Accept: 'text/html; charset=utf-8; profile="https://www.mediawiki.org/wiki/Specs/HTML/2.1.0"',
      ...WIKI_HEADERS,
    };
    const url = `https://${language}.wikipedia.org/api/rest_v1/page/html/${slug}`;
    let response = await getHttp().requestText(url, {
      headers,
      timeoutMs: 20_000,
    });
    if (
      !response.ok &&
      (response.status === 404 || response.status === 410 || response.status >= 500)
    ) {
      const restFallback = `https://${language}.wikipedia.org/w/rest.php/v1/page/${slug}/html`;
      response = await getHttp().requestText(restFallback, {
        headers,
        timeoutMs: 20_000,
      });
    }
    if (!response.ok || !response.text) {
      throw new DictionaryError(
        `Wikipedia article HTTP ${response.status}`,
        `HTTP_${response.status}`,
        response.status === 429 || response.status >= 500,
      );
    }
    return wrapWikipediaDocument(response.text, language, title);
  }

  clearCache(): void {
    this.cache.clear();
    this.thumbCache.clear();
  }

  getCacheStats(): { size: number; entries: string[] } {
    return {
      size: this.cache.size,
      entries: Array.from(this.cache.keys()),
    };
  }
}

export const wikipediaService = new WikipediaService();
