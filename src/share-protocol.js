import { assetsIn } from './cloud-sync.js';

export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const SHARE_NOTE_ID_RE = /^[a-f0-9-]{36}$/;
export const SHARE_ASSET_FILE_RE = /^[a-f0-9-]{36}\.(png|jpe?g|gif|webp|bmp|avif)$/i;
export const MAX_SHARE_JSON_BYTES = 900 * 1024;
export const MAX_SHARE_ASSET_BYTES = 20 * 1024 * 1024;

const IMAGE_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

export function imageMime(file) {
  const m = String(file || '').match(/\.([a-z0-9]+)$/i);
  return m ? (IMAGE_MIME[m[1].toLowerCase()] || null) : null;
}

export function isValidImageBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return false;
  // PNG
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
  // BMP
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return true;
  // WebP (RIFF....WEBP)
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return true;
  // AVIF (....ftypavif / avis)
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return true;
  return false;
}

export function extractTitle(content) {
  const lines = String(content || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const cleaned = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim();
    if (cleaned) return cleaned.slice(0, 120);
  }
  return 'Untitled';
}

export function clampShareTone(tone) {
  const n = Number(tone);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
}

export function sanitizeSharePayload(input) {
  if (!input || typeof input !== 'object') return null;
  if (typeof input.content !== 'string') return null;
  const content = input.content;
  const tone = clampShareTone(input.tone);
  const updated = Number.isFinite(Number(input.updated)) && Number(input.updated) >= 0 ? Math.round(Number(input.updated)) : Date.now();
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : extractTitle(content);
  const assetKeys = assetsIn({ content });
  return { title, content, tone, updated, assetKeys };
}

export function randomShareToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function sharePageUrl(baseUrl, token) {
  const base = normalizeBaseUrl(baseUrl);
  return base ? `${base}/s/${token}` : `/s/${token}`;
}

export async function sha256Hex(value) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return [...new Uint8Array(buf)].map(n => n.toString(16).padStart(2, '0')).join('');
}

export const SHARE_PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";

export function publicShareHeaders(extra = {}) {
  return {
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  };
}
