export type IncomingOrigin = 'share' | 'process-text' | 'search' | 'ocr' | 'clipboard';
export type IncomingHandler = (text: string, origin: IncomingOrigin) => void;

export function extractLookupQuery(raw: string): string {
  return (raw || '').replace(/\s+/g, ' ').trim().slice(0, 500);
}

export function queryFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url, window.location.origin);
    const q = parsed.searchParams.get('q') || parsed.searchParams.get('text');
    return q ? q.trim() : null;
  } catch {
    const m = url.match(/[?&](?:q|text)=([^&#]+)/);
    if (!m) return null;
    const raw = m[1].replace(/\+/g, ' ');
    try {
      return decodeURIComponent(raw).trim();
    } catch {
      return raw.trim();
    }
  }
}

export function queryFromLocation(): string | null {
  const q = queryFromUrl(window.location.href);
  return q ? extractLookupQuery(q) : null;
}

export function startIncomingText(onText: IncomingHandler): void {
  window.__pvIncoming = (text, origin) => {
    const q = extractLookupQuery(text);
    if (q) onText(q, (origin as IncomingOrigin) || 'share');
  };
}
