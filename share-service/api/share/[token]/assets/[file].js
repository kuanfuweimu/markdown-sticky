import { createBlobShareStore } from '../../../../lib/store.js';
import { createShareHandler } from '../../../../lib/handler.js';

const handler = createShareHandler({
  store: createBlobShareStore(),
  adminKey: process.env.SHARE_ADMIN_KEY || '',
  publicBaseUrl: process.env.SHARE_PUBLIC_BASE_URL || '',
});

function paramsFrom(request) {
  const parts = new URL(request.url).pathname.split('/');
  // /api/share/:token/assets/:file
  return { token: parts[3] || '', file: parts[5] || '' };
}

export async function GET(request) {
  const { token, file } = paramsFrom(request);
  return handler.getPublicAsset(request, token, file);
}

export async function HEAD(request) {
  const { token, file } = paramsFrom(request);
  return handler.getPublicAsset(request, token, file);
}
