import { createBlobShareStore } from '../../lib/store.js';
import { createShareHandler, mobileShareResponse } from '../../lib/handler.js';

const handler = createShareHandler({
  store: createBlobShareStore(),
  adminKey: process.env.SHARE_ADMIN_KEY || '',
  publicBaseUrl: process.env.SHARE_PUBLIC_BASE_URL || '',
});

function noteIdFrom(request) {
  return new URL(request.url).pathname.split('/').at(-1) || '';
}

export async function GET(request) {
  return mobileShareResponse(request, await handler.manageNoteShare(request, noteIdFrom(request)));
}

export async function PUT(request) {
  return mobileShareResponse(request, await handler.manageNoteShare(request, noteIdFrom(request)));
}

export async function DELETE(request) {
  return mobileShareResponse(request, await handler.manageNoteShare(request, noteIdFrom(request)));
}

export function OPTIONS(request) { return mobileShareResponse(request); }
