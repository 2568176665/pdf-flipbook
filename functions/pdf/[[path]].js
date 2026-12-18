const PDF_CACHE_CONTROL = 'public, max-age=300';

export function parseByteRange(header, size) {
  if (typeof header !== 'string') return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, startText, endText] = match;
  if (!startText && !endText) return null;

  if (!startText) {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
  const requestedEnd = endText ? Number(endText) : size - 1;
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return null;
  return { start, end: Math.min(requestedEnd, size - 1) };
}

function responseHeaders(headers) {
  const next = new Headers(headers);
  next.set('accept-ranges', 'bytes');
  next.set('cache-control', PDF_CACHE_CONTROL);
  return next;
}

export async function onRequest(context) {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return context.next();

  const response = await context.next();
  const contentType = response.headers.get('content-type') ?? '';
  if (response.status !== 200 || !contentType.includes('application/pdf')) return response;

  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) {
    return new Response(response.body, { status: 200, headers: responseHeaders(response.headers) });
  }

  const buffer = new Uint8Array(await response.arrayBuffer());
  const total = buffer.byteLength;
  const range = parseByteRange(rangeHeader, total);
  const headers = responseHeaders(response.headers);
  headers.delete('content-encoding');

  if (!range) {
    headers.delete('content-length');
    headers.set('content-range', `bytes */${total}`);
    return new Response(null, { status: 416, headers });
  }

  const slice = buffer.slice(range.start, range.end + 1);
  headers.set('content-range', `bytes ${range.start}-${range.end}/${total}`);
  headers.set('content-length', String(slice.byteLength));
  return new Response(slice, { status: 206, headers });
}
