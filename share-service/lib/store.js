async function streamToUint8Array(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function createBlobShareStore() {
  let modPromise;
  const blobMod = () => (modPromise ||= import('@vercel/blob'));
  return {
    async readJson(pathname) {
      const { get } = await blobMod();
      try {
        const result = await get(pathname, { access: 'private', useCache: false });
        if (!result || result.statusCode !== 200 || !result.stream) return null;
        const bytes = await streamToUint8Array(result.stream);
        const record = JSON.parse(new TextDecoder().decode(bytes));
        Object.defineProperty(record, '_etag', { value: result.blob.etag });
        return record;
      } catch (err) {
        if (err?.name === 'BlobNotFoundError' || err?.status === 404) return null;
        throw err;
      }
    },
    async writeJson(pathname, data, previous) {
      const { put } = await blobMod();
      await put(pathname, JSON.stringify(data), {
        ...(previous?._etag ? { ifMatch: previous._etag } : {}),
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: 'application/json',
        cacheControlMaxAge: 0,
      }).catch(err => {
        if (err.name === 'BlobPreconditionFailedError') throw Object.assign(new Error('conflict'), { status: 409 });
        throw err;
      });
    },
    async deletePath(pathname) {
      const { del } = await blobMod();
      try { await del(pathname); } catch {}
    },
    async readBytes(pathname) {
      const { get } = await blobMod();
      try {
        const result = await get(pathname, { access: 'private' });
        if (!result || result.statusCode !== 200 || !result.stream) return null;
        return await streamToUint8Array(result.stream);
      } catch (err) {
        if (err?.name === 'BlobNotFoundError' || err?.status === 404) return null;
        throw err;
      }
    },
    async writeBytes(pathname, bytes, contentType) {
      const { put } = await blobMod();
      await put(pathname, Buffer.from(bytes), {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType,
        cacheControlMaxAge: 31536000,
      });
    },
  };
}

export function createMemoryShareStore() {
  const map = new Map();
  return {
    map,
    async readJson(pathname) {
      const raw = map.get(pathname);
      return raw ? JSON.parse(raw) : null;
    },
    async writeJson(pathname, data, previous) {
      if (previous && map.get(pathname) !== JSON.stringify(previous)) {
        throw Object.assign(new Error('conflict'), { status: 409 });
      }
      map.set(pathname, JSON.stringify(data));
    },
    async deletePath(pathname) {
      map.delete(pathname);
    },
    async readBytes(pathname) {
      return map.get(pathname) || null;
    },
    async writeBytes(pathname, bytes) {
      map.set(pathname, new Uint8Array(bytes));
    },
  };
}
