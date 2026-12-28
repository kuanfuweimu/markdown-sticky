import { createBlobShareStore } from '../../../../lib/store.js';
import { createShareHandler, mobileShareResponse } from '../../../../lib/handler.js';

const handler = createShareHandler({
  store: createBlobShareStore(),
  adminKey: process.env.SHARE_ADMIN_KEY || '',
  publicBaseUrl: process.env.SHARE_PUBLIC_BASE_URL || '',
});

function paramsFrom(request) {
  const parts = new URL(request.url).pathname.split('/');
  // /api/shares/:noteId/assets/:file
  return { noteId: parts[3] || '', file: parts[5] || '' };
}

export async function PUT(request) {
  const { noteId, file } = paramsFrom(request);
  return mobileShareResponse(request, await handler.uploadShareAsset(request, noteId, file));
}

export function OPTIONS(request) { return mobileShareResponse(request); }
