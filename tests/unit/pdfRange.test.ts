// @ts-expect-error Pages Functions are plain ESM JavaScript
import { onRequest, parseByteRange } from '../../functions/pdf/[[path]].js';
import { describe, expect, it, vi } from 'vitest';

function createContext(body: Uint8Array<ArrayBuffer>, options: {
  method?: string;
  range?: string;
  contentType?: string;
  status?: number;
} = {}) {
  const headers = new Headers({
    'content-type': options.contentType ?? 'application/pdf',
    'content-length': String(body.byteLength),
    'cache-control': 'public, max-age=0, must-revalidate',
  });
  const request = new Request('https://example.com/pdf/Product%20Catalog.pdf', {
    method: options.method ?? 'GET',
    headers: options.range ? { range: options.range } : undefined,
  });
  return {
    request,
    next: vi.fn(async () => new Response(body, { status: options.status ?? 200, headers })),
  };
}

describe('parseByteRange', () => {
  it('parses bounded, open-ended, and suffix ranges', () => {
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange('bytes=90-200', 100)).toEqual({ start: 90, end: 99 });
  });

  it('rejects invalid or unsatisfiable ranges', () => {
    expect(parseByteRange('bytes=100-', 100)).toBeNull();
    expect(parseByteRange('bytes=20-10', 100)).toBeNull();
    expect(parseByteRange('bytes=-0', 100)).toBeNull();
    expect(parseByteRange('items=0-1', 100)).toBeNull();
    expect(parseByteRange('bytes=-', 100)).toBeNull();
  });
});

describe('PDF range Pages Function', () => {
  const pdf = new TextEncoder().encode('0123456789abcdefghij');

  it('advertises range support on the initial full response', async () => {
    const context = createContext(pdf);
    const response = await onRequest(context);

    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('0123456789abcdefghij');
  });

  it('returns 206 Partial Content with the requested byte slice', async () => {
    const context = createContext(pdf, { range: 'bytes=5-9' });
    const response = await onRequest(context);

    expect(response.status).toBe(206);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-range')).toBe('bytes 5-9/20');
    expect(response.headers.get('content-length')).toBe('5');
    expect(await response.text()).toBe('56789');
  });

  it('supports suffix ranges and rejects unsatisfiable ranges with 416', async () => {
    const suffix = await onRequest(createContext(pdf, { range: 'bytes=-4' }));
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe('ghij');

    const invalid = await onRequest(createContext(pdf, { range: 'bytes=30-40' }));
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('content-range')).toBe('bytes */20');
  });

  it('leaves non-PDF responses and other methods untouched', async () => {
    const html = new TextEncoder().encode('<html></html>');
    const nonPdf = createContext(html, { range: 'bytes=0-3', contentType: 'text/html' });
    const response = await onRequest(nonPdf);
    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBeNull();
    expect(await response.text()).toBe('<html></html>');

    const post = createContext(pdf, { method: 'POST', range: 'bytes=0-3' });
    const postResponse = await onRequest(post);
    expect(postResponse.status).toBe(200);
    expect(postResponse.headers.get('accept-ranges')).toBeNull();
  });
});
