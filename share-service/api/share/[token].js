import { createBlobShareStore } from '../../lib/store.js';
import { createShareHandler } from '../../lib/handler.js';

const handler = createShareHandler({
  store: createBlobShareStore(),
  adminKey: process.env.SHARE_ADMIN_KEY || '',
  publicBaseUrl: process.env.SHARE_PUBLIC_BASE_URL || '',
  sessionSecret: process.env.SHARE_SESSION_SECRET || process.env.SHARE_ADMIN_KEY || '',
});

function tokenFrom(request) {
  const url = new URL(request.url);
  return url.pathname.split('/').at(-1) || '';
}

export async function GET(request) {
  return handler.getPublicShare(request, tokenFrom(request));
}

export async function HEAD(request) {
  return handler.getPublicShare(request, tokenFrom(request));
}

export async function PUT(request) {
  return handler.updatePublicShare(request, tokenFrom(request));
}
