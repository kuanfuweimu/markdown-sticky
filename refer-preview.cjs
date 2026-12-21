const { execFile } = require('node:child_process');
const dns = require('node:dns/promises');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const MAX_HTML_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_LIMIT = 48;
const CACHE_TTL_MS = 10 * 60 * 1000;

const previewCache = new Map();
const inflight = new Map();
let cachedProxy = null;

function isPrivateIp(ip) {
  const clean = String(ip || '').replace(/^::ffff:/i, '');
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return true;
}

function isSafePublicUrlString(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/^<|>$/g, '');
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (net.isIP(host)) {
    if (isPrivateIp(host)) return null;
    return parsed.toString();
  }
  if (!host.includes('.')) return null;
  return parsed.toString();
}

function extractPublicUrls(text, maxCount = 6) {
  const lines = String(text || '')
    .trim()
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  const out = [];
  const seen = new Set();
  for (const line of lines) {
    const safe = isSafePublicUrlString(line);
    if (!safe) return [];
    if (!seen.has(safe)) {
      seen.add(safe);
      out.push(safe);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

async function assertSafePublicUrl(rawUrl) {
  const safe = isSafePublicUrlString(rawUrl);
  if (!safe) throw new Error('Invalid or blocked URL');
  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP addresses are blocked');
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length || records.some(r => isPrivateIp(r.address))) {
    throw new Error('Resolved address is private or unreachable');
  }
  return parsed;
}

function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLinkMetadataFromHtml(html, baseUrl) {
  const metas = new Map();
  const metaTagRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaTagRe.exec(html)) !== null) {
    const tag = m[0];
    const keyMatch = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i);
    const valMatch = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
    if (keyMatch && valMatch) {
      const key = keyMatch[1].trim().toLowerCase();
      if (!metas.has(key) && valMatch[1].trim()) {
        metas.set(key, decodeHtmlEntities(valMatch[1]));
      }
    }
  }
  const titleTag = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title =
    metas.get('og:title') ||
    metas.get('twitter:title') ||
    metas.get('title') ||
    (titleTag ? decodeHtmlEntities(titleTag[1]) : undefined);
  const description =
    metas.get('og:description') ||
    metas.get('twitter:description') ||
    metas.get('description');
  const siteName = metas.get('og:site_name') || metas.get('application-name');
  const rawImage =
    metas.get('og:image:secure_url') ||
    metas.get('og:image:url') ||
    metas.get('og:image') ||
    metas.get('twitter:image');

  let imageUrl;
  if (rawImage) {
    try {
      const resolved = new URL(rawImage, baseUrl);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        imageUrl = resolved.toString();
      }
    } catch {
      imageUrl = undefined;
    }
  }
  return { title, description, siteName, imageUrl };
}

function parseProxySpec(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const parts = trimmed.split(';').map(s => s.trim()).filter(Boolean);
  const picked =
    parts.find(p => /^https=/i.test(p))?.replace(/^https=/i, '') ??
    parts.find(p => /^http=/i.test(p))?.replace(/^http=/i, '') ??
    parts[0];
  if (!picked) return null;
  const withScheme = /^https?:\/\//i.test(picked) ? picked : `http://${picked}`;
  try {
    const parsed = new URL(withScheme);
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    if (!parsed.hostname || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { host: parsed.hostname, port };
  } catch {
    return null;
  }
}

async function resolveSystemProxy() {
  const fromEnv = parseProxySpec(
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  );
  if (fromEnv) return fromEnv;
  if (process.platform !== 'win32') return null;
  if (cachedProxy && cachedProxy.expires > Date.now()) return cachedProxy.value;
  let found = null;
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { timeout: 1500 }
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout);
    const serverMatch = stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
    if (enabled && serverMatch) found = parseProxySpec(serverMatch[1]);
  } catch {
    found = null;
  }
  cachedProxy = { value: found, expires: Date.now() + 60_000 };
  return found;
}

async function readBoundedBytes(res, maxBytes, truncateOnLimit = false) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      if (total + value.byteLength > maxBytes) {
        if (truncateOnLimit) {
          const remain = Math.max(0, maxBytes - total);
          if (remain > 0) chunks.push(value.subarray(0, remain));
          await reader.cancel();
          break;
        }
        await reader.cancel();
        throw new Error('Response exceeded size limit');
      }
      total += value.byteLength;
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map(c => Buffer.from(c)));
}

function fetchViaProxy(proxy, targetUrl, timeoutMs, headers) {
  const u = new URL(targetUrl);
  const isHttps = u.protocol === 'https:';
  const port = Number(u.port || (isHttps ? 443 : 80));

  return new Promise((resolve, reject) => {
    let settled = false;
    let connectReq = null;
    let innerReq = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      connectReq?.destroy();
      innerReq?.destroy();
      reject(new Error('Proxy request timed out'));
    }, timeoutMs);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };

    const wrapIncoming = resp => {
      const hdrs = new Headers();
      for (const [k, v] of Object.entries(resp.headers)) {
        if (typeof v === 'string') hdrs.set(k, v);
        else if (Array.isArray(v)) hdrs.set(k, v.join(', '));
      }
      const status = resp.statusCode ?? 0;
      finish(null, {
        status,
        ok: status >= 200 && status < 300,
        headers: hdrs,
        readBytes: (maxBytes, truncateOnLimit = false) =>
          new Promise((resBuf, rejBuf) => {
            const chunks = [];
            let total = 0;
            let done = false;
            const complete = (err, buf) => {
              if (done) return;
              done = true;
              if (err) rejBuf(err);
              else resBuf(buf);
            };
            resp.on('data', chunk => {
              if (done) return;
              if (total + chunk.length > maxBytes) {
                if (truncateOnLimit) {
                  const remain = Math.max(0, maxBytes - total);
                  if (remain > 0) chunks.push(chunk.subarray(0, remain));
                  resp.destroy();
                  complete(null, Buffer.concat(chunks));
                } else {
                  resp.destroy();
                  complete(new Error('Response exceeded size limit'));
                }
                return;
              }
              total += chunk.length;
              chunks.push(chunk);
            });
            resp.on('end', () => complete(null, Buffer.concat(chunks)));
            resp.on('error', err => complete(err));
          }),
      });
    };

    if (!isHttps) {
      innerReq = http.request(
        { host: proxy.host, port: proxy.port, method: 'GET', path: targetUrl, headers: { Host: u.host, ...headers } },
        wrapIncoming
      );
      innerReq.on('error', e => finish(e));
      innerReq.end();
      return;
    }

    connectReq = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${u.hostname}:${port}`,
    });
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: u.hostname });
      innerReq = https.request(
        {
          hostname: u.hostname,
          port,
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          createConnection: () => tlsSocket,
          headers: { Host: u.host, ...headers },
        },
        wrapIncoming
      );
      innerReq.on('error', e => finish(e));
      innerReq.end();
    });
    connectReq.on('error', e => finish(e));
    connectReq.end();
  });
}

async function safeFetch(rawUrl, timeoutMs, accept, deps = {}) {
  const validate = deps.validateUrl || assertSafePublicUrl;
  const doFetch = deps.fetchImpl;
  const proxy = doFetch ? null : await resolveSystemProxy();
  let current = (await validate(rawUrl)).toString();
  const reqHeaders = {
    'User-Agent': 'Mozilla/5.0 (compatible; MulaNotes-ReferPreview/1.0)',
    Accept: accept,
    'Accept-Language': 'en-US,en;q=0.9',
  };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let wrapped;
      if (proxy) {
        try {
          wrapped = await fetchViaProxy(proxy, current, timeoutMs, reqHeaders);
        } catch {
          const direct = await fetch(current, { redirect: 'manual', signal: controller.signal, headers: reqHeaders });
          wrapped = {
            status: direct.status,
            ok: direct.ok,
            headers: direct.headers,
            readBytes: (max, trunc) => readBoundedBytes(direct, max, trunc),
          };
        }
      } else {
        const direct = await (doFetch || fetch)(current, { redirect: 'manual', signal: controller.signal, headers: reqHeaders });
        wrapped = {
          status: direct.status,
          ok: direct.ok,
          headers: direct.headers,
          readBytes: (max, trunc) => readBoundedBytes(direct, max, trunc),
        };
      }
      if (wrapped.status >= 300 && wrapped.status < 400) {
        const loc = wrapped.headers.get('location');
        if (!loc || hop === MAX_REDIRECTS) throw new Error('Too many redirects');
        current = (await validate(new URL(loc, current).toString())).toString();
        continue;
      }
      if (!wrapped.ok) throw new Error(`HTTP ${wrapped.status}`);
      return { res: wrapped, finalUrl: current };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Redirect limit reached');
}

async function fetchReferLinkPreview(rawUrl, deps = {}) {
  const validate = deps.validateUrl || assertSafePublicUrl;
  const safe = await validate(rawUrl);
  const key = safe.toString();

  if (!deps.bypassCache) {
    const cached = previewCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.data;
  }
  const existing = !deps.bypassCache ? inflight.get(key) : null;
  if (existing) return existing;

  const job = (async () => {
    const { res, finalUrl } = await safeFetch(
      key,
      15000,
      'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      deps
    );
    const contentType = res.headers.get('content-type') || '';
    const finalParsed = new URL(finalUrl);
    const host = finalParsed.hostname.replace(/^www\./i, '');

    if (!/text\/html|application\/xhtml/i.test(contentType)) {
      return { url: key, host };
    }

    const buf = await res.readBytes(MAX_HTML_BYTES, true);
    const html = buf.toString('utf8');
    const parsed = parseLinkMetadataFromHtml(html, finalUrl);

    let imageSrc;
    let imageDataUrl;
    if (parsed.imageUrl) {
      try {
        const imgRes = await safeFetch(
          parsed.imageUrl,
          10000,
          'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
          deps
        );
        const mime = (imgRes.res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (/^image\/(png|jpeg|jpg|webp|gif|avif)$/.test(mime)) {
          const bytes = await imgRes.res.readBytes(MAX_IMAGE_BYTES, false);
          if (bytes.length > 0) {
            if (typeof deps.saveImage === 'function') {
              const saved = deps.saveImage(bytes, { mime, name: `refer-${host}.${mime.split('/')[1] || 'png'}` });
              imageSrc = saved?.src;
            } else {
              imageDataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
            }
          }
        }
      } catch {
        imageSrc = undefined;
        imageDataUrl = undefined;
      }
    }

    const data = {
      url: key,
      host,
      title: parsed.title,
      description: parsed.description,
      siteName: parsed.siteName,
      ...(imageSrc ? { imageSrc } : {}),
      ...(imageDataUrl ? { imageDataUrl } : {}),
    };

    if (!deps.bypassCache) {
      if (previewCache.size >= CACHE_LIMIT) {
        const oldest = previewCache.keys().next().value;
        if (oldest) previewCache.delete(oldest);
      }
      previewCache.set(key, { expires: Date.now() + CACHE_TTL_MS, data });
    }
    return data;
  })();

  if (!deps.bypassCache) inflight.set(key, job);
  try {
    return await job;
  } finally {
    if (!deps.bypassCache) inflight.delete(key);
  }
}

module.exports = {
  isPrivateIp,
  isSafePublicUrlString,
  extractPublicUrls,
  assertSafePublicUrl,
  decodeHtmlEntities,
  parseLinkMetadataFromHtml,
  fetchReferLinkPreview,
};
