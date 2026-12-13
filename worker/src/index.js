const DEFAULT_ALLOWED_HOSTS = new Set([
  'str.vov.gov.vn',
  'audio-lss.vov.vn',
  'play.vovgiaothong.vn',
  'cdn.thhp.vn',
  'rfienvietnamien64k.ice.infomaniak.ch',
  'replaynewsvi.ice.infomaniak.ch',
  'livestream.rvasia.org',
  'vnno-ne-3-tf-multi-playlist-zmp3.zmdcdn.me',
  'vnno-ne-2-tf-multi-playlist-zmp3.zmdcdn.me',
  'archive.org',
  '14.162.146.90',
  '222.252.21.96'
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type'
};

function getAllowedHosts(env) {
  const hosts = new Set(DEFAULT_ALLOWED_HOSTS);
  if (env && typeof env.EXTRA_ALLOWED_HOSTS === 'string') {
    for (const h of env.EXTRA_ALLOWED_HOSTS.split(',')) {
      const trimmed = h.trim().toLowerCase();
      if (trimmed) hosts.add(trimmed);
    }
  }
  return hosts;
}

function rewritePlaylist(text, baseUrl, workerOrigin) {
  const lines = text.split(/\r?\n/);
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." inside EXT-X-KEY / EXT-X-MAP tags if present
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          const abs = new URL(uri, baseUrl).href;
          return `URI="${workerOrigin}/?url=${encodeURIComponent(abs)}"`;
        });
      }
      const absUrl = new URL(trimmed, baseUrl).href;
      return `${workerOrigin}/?url=${encodeURIComponent(absUrl)}`;
    })
    .join('\n');
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

    const reqUrl = new URL(request.url);
    const targetRaw = reqUrl.searchParams.get('url');
    if (!targetRaw) {
      return new Response('Missing url parameter', { status: 400, headers: CORS_HEADERS });
    }

    let targetUrl;
    try {
      targetUrl = new URL(targetRaw);
    } catch {
      return new Response('Invalid target URL', { status: 400, headers: CORS_HEADERS });
    }

    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      return new Response('Unsupported protocol', { status: 400, headers: CORS_HEADERS });
    }

    const allowedHosts = getAllowedHosts(env);
    if (!allowedHosts.has(targetUrl.hostname.toLowerCase())) {
      return new Response('Host not allowlisted', { status: 403, headers: CORS_HEADERS });
    }

    const upstreamHeaders = new Headers();
    const range = request.headers.get('Range');
    if (range) upstreamHeaders.set('Range', range);
    upstreamHeaders.set('User-Agent', 'Mozilla/5.0');

    const upstreamResp = await fetch(targetUrl.href, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: 'follow'
    });

    const outHeaders = new Headers(CORS_HEADERS);
    const ct = upstreamResp.headers.get('Content-Type') || 'application/octet-stream';
    outHeaders.set('Content-Type', ct);

    const contentRange = upstreamResp.headers.get('Content-Range');
    if (contentRange) outHeaders.set('Content-Range', contentRange);

    const isM3u8 =
      ct.toLowerCase().includes('mpegurl') ||
      targetUrl.pathname.toLowerCase().endsWith('.m3u8');

    if (isM3u8 && request.method === 'GET' && upstreamResp.ok) {
      const bodyText = await upstreamResp.text();
      const rewritten = rewritePlaylist(bodyText, upstreamResp.url || targetUrl.href, reqUrl.origin);
      outHeaders.set('Cache-Control', 'no-store');
      return new Response(rewritten, { status: upstreamResp.status, headers: outHeaders });
    }

    const contentLength = upstreamResp.headers.get('Content-Length');
    if (contentLength) outHeaders.set('Content-Length', contentLength);
    outHeaders.set('Cache-Control', 'no-store');

    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      headers: outHeaders
    });
  }
};
