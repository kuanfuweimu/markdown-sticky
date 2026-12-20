const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes, createCipheriv, createDecipheriv, hkdfSync } = require('node:crypto');
const { GoogleCalendar, CalendarError, connect, parseClient } = require('./google-calendar.cjs');

function deriveSyncKey(secretKey) {
  return Buffer.from(hkdfSync('sha256', Buffer.from(String(secretKey), 'utf8'), Buffer.from('mulanotes-calendar-v1', 'utf8'), Buffer.from('client-box', 'utf8'), 32));
}
function encryptClientBox(client, secretKey) {
  if (!client || !secretKey) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveSyncKey(secretKey), iv);
  const plaintext = Buffer.from(JSON.stringify(client), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  };
}
function decryptClientBox(box, secretKey) {
  if (!box || box.alg !== 'aes-256-gcm' || !secretKey) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', deriveSyncKey(secretKey), Buffer.from(box.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8'));
    if (parsed && typeof parsed.client_id === 'string' && typeof parsed.client_secret === 'string') return parsed;
    return null;
  } catch {
    return null;
  }
}

const fail = message => { throw new CalendarError(message); };
const same = (a, b) => a?.title === b?.title && a?.start === b?.start && a?.end === b?.end;
function schedule({ title, start, end }) {
  if (typeof title !== 'string' || title.length > 1024 || /[\r\n]/.test(title)) fail('Check the event title.');
  const day = /^\d{4}-\d\d-\d\d$/.test(start);
  const normalize = value => {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('Check the dates.');
    const iso = new Date(value).toISOString();
    if (day ? value !== iso.slice(0, 10) : !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) fail('Check the dates.');
    return day ? value : iso;
  };
  start = normalize(start); end = normalize(end);
  if (start >= end) fail('End must be after start.');
  return { title, start, end };
}
function allowed(e) {
  return e?.id && e.etag && e.status !== 'cancelled' && e.organizer?.self &&
    (!e.eventType || e.eventType === 'default') && !e.recurringEventId && !e.recurrence &&
    !e.attendees?.length && !e.attendeesOmitted && !e.locked;
}
function fromGoogle(e) {
  if (!allowed(e)) fail('Only personal, non-recurring events without guests can sync.');
  return schedule({ title: e.summary ?? '', start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date });
}
function bodyOf(value, base) {
  const body = {};
  if (value.title !== base?.title) body.summary = value.title;
  if (value.start !== base?.start || value.end !== base?.end) {
    const key = value.start.length === 10 ? 'date' : 'dateTime';
    body.start = { [key]: value.start }; body.end = { [key]: value.end };
  }
  return body;
}
function vault(root, safeStorage) {
  const file = path.join(root, 'calendar.enc');
  return {
    read() {
      if (!fs.existsSync(file)) return { links: {} };
      const data = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
      if (!data.links || typeof data.links !== 'object') fail('Calendar storage unavailable.');
      return data;
    },
    write(data) {
      if (!safeStorage.isEncryptionAvailable()) fail('Windows encryption unavailable.');
      const encrypted = safeStorage.encryptString(JSON.stringify(data));
      fs.writeFileSync(file + '.tmp', encrypted, { flush: true });
      fs.renameSync(file + '.tmp', file);
    },
  };
}
class Calendar {
  constructor({ storage, active, exists = () => true, changed, onSyncDirty = () => {}, google = account => new GoogleCalendar(account), login = connect }) {
    this.storage = storage; this.active = active; this.exists = exists; this.changed = changed; this.onSyncDirty = onSyncDirty;
    this.google = google; this.login = login; this.queue = Promise.resolve();
    this.errors = new Map();
    try { this.data = storage.read(); }
    catch { this.data = { links: {} }; this.locked = true; }
    if (this.data.account) this.api = google(this.data.account);
  }
  // Serialize mutations across all windows / 多窗口与轮询按序写入
  run(fn) {
    const next = this.queue.then(() => {
      if (this.locked) fail('Cannot unlock calendar storage on this computer.');
      return fn();
    });
    this.queue = next.catch(() => {});
    return next;
  }
  commit(data) {
    try { this.storage.write(data); } catch { fail('Cannot save encrypted calendar data.'); }
    this.data = data;
  }
  put(id, link) {
    const links = { ...this.data.links };
    const tombstones = { ...(this.data.tombstones || {}) };
    const now = Date.now();
    if (link) {
      links[id] = { ...link, version: randomUUID(), updatedAt: link.updatedAt || now };
      delete tombstones[id];
    } else {
      delete links[id];
      tombstones[id] = now;
    }
    this.commit({ ...this.data, links, tombstones });
    this.errors.delete(id);
    this.changed();
    this.onSyncDirty();
  }
  status(id) {
    const link = this.data.links[id];
    return {
      connected: !!this.api, email: this.data.account?.email, configured: !!this.data.client,
      requiredEmail: link?.email, otherAccount: !!link && link.owner !== this.data.account?.sub,
      error: this.locked ? 'Calendar storage is locked.' : this.errors.get(id),
      link: link && { value: link.value, version: link.version, conflict: link.conflict, missing: link.missing,
        pending: !same(link.value, link.base), htmlLink: link.htmlLink },
    };
  }
  async signIn(json, open) {
    if (this.authorizing) fail('Sign-in already in progress.');
    const client = json ? parseClient(json) : this.data.client;
    if (!client || this.locked) fail('Import Desktop app JSON first.');
    this.authorizing = new AbortController();
    const signal = AbortSignal.any([this.authorizing.signal, AbortSignal.timeout(180000)]);
    try {
      const account = await this.login(client, open, signal);
      await this.run(() => {
        if (signal.aborted) fail('Sign-in cancelled.');
        const clientChanged = this.data.client?.client_id !== client.client_id || this.data.client?.client_secret !== client.client_secret;
        this.commit({ ...this.data, client, ...(clientChanged ? { clientBox: null } : {}), account });
        this.api = this.google(account);
        this.errors.clear(); this.changed();
        if (clientChanged) this.onSyncDirty();
      });
      this.poll();
      this.refreshSnapshot(true).catch(() => {});
    } finally { this.authorizing = null; }
  }
  disconnect() {
    this.authorizing?.abort();
    return this.run(() => {
      const hadSnapshot = !!this.data.eventsSnapshot;
      this.commit({ links: this.data.links, client: this.data.client, tombstones: this.data.tombstones });
      this.api = null; this.errors.clear(); this.changed();
      if (hadSnapshot) this.onSyncDirty();
    });
  }
  requireAccount(link) {
    if (!this.api || (link && link.owner !== this.data.account.sub)) fail('Sign in with the linked account.');
  }
  async find(start, end) {
    this.requireAccount();
    const range = schedule({ title: '', start, end });
    if (range.start.length === 10 || Date.parse(end) - Date.parse(start) > 26 * 3600000) fail('Choose one day.');
    const account = this.data.account;
    const items = await this.api.list(range.start, range.end);
    if (account !== this.data.account) fail('Account changed.');
    return items.filter(allowed).map(e => ({ id: e.id, ...fromGoogle(e) }));
  }
  noteFor(eventId) {
    if (!this.api) return;
    return Object.keys(this.data.links).find(id => {
      const link = this.data.links[id];
      return link.owner === this.data.account.sub && link.eventId === eventId && this.active(id);
    });
  }
  projectEvents(events) {
    return (events || []).flatMap(e => {
      if (!e.id || e.status === 'cancelled') return [];
      try {
        const value = schedule({ title: String(e.summary || '').replace(/[\r\n]+/g, ' ').slice(0, 1024),
          start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date });
        const description = typeof e.description === 'string' ? e.description : '';
        const editable = e.organizer?.self !== false && !e.locked && (!e.eventType || e.eventType === 'default');
        return [{ id: e.id, ...value, description, etag: e.etag || null, editable, linked: !!this.noteFor(e.id) }];
      } catch { return []; }
    });
  }
  stripForSnapshot(items) {
    return (items || []).map(({ id, title, start, end, description, editable, linked }) => ({
      id, title, start, end, description: description || '', editable: editable !== false, linked: !!linked,
    }));
  }
  saveSnapshot(nextSnapshot) {
    const prev = this.data.eventsSnapshot;
    const sameEvents = prev && prev.email === nextSnapshot.email
      && JSON.stringify(prev.events || []) === JSON.stringify(nextSnapshot.events || []);
    if (sameEvents) return false;
    this.commit({ ...this.data, eventsSnapshot: nextSnapshot });
    this.onSyncDirty();
    return true;
  }
  async refreshSnapshot(force = false) {
    if (!this.api || this.locked || this.stopped) return false;
    const now = Date.now();
    if (!force && this.lastSnapshotFetch && now - this.lastSnapshotFetch < 5 * 60 * 1000) return false;
    this.lastSnapshotFetch = now;
    const account = this.data.account;
    if (!account) return false;
    const from = new Date(now - 30 * 24 * 3600000).toISOString();
    const to = new Date(now + 90 * 24 * 3600000).toISOString();
    const raw = await this.api.list(from, to, true);
    if (account !== this.data.account || this.stopped) return false;
    const events = this.stripForSnapshot(this.projectEvents(raw));
    return this.run(() => {
      if (account !== this.data.account) return false;
      return this.saveSnapshot({ updatedAt: Date.now(), start: from, end: to, email: account.email || '', events });
    });
  }
  async overview(start, end) {
    this.requireAccount();
    const range = schedule({ title: '', start, end });
    if (range.start.length === 10 || Date.parse(end) - Date.parse(start) > 170 * 3600000) fail('Choose up to one week.');
    const account = this.data.account;
    const events = await this.api.list(range.start, range.end, true);
    if (account !== this.data.account) fail('Account changed.');
    // Projection for the calendar window with editable description synced two-way / 日历视图投影并支持双向编辑内容
    const projected = this.projectEvents(events);
    try {
      const stripped = this.stripForSnapshot(projected);
      const prev = this.data.eventsSnapshot;
      const inRange = ev => {
        const s = ev.start.length === 10 ? ev.start + 'T00:00:00Z' : ev.start;
        const e = ev.end.length === 10 ? ev.end + 'T00:00:00Z' : ev.end;
        return Date.parse(s) < Date.parse(range.end) && Date.parse(e) > Date.parse(range.start);
      };
      const kept = (prev?.events || []).filter(ev => !inRange(ev));
      const byId = new Map();
      for (const ev of [...kept, ...stripped]) byId.set(ev.id, ev);
      const merged = [...byId.values()].sort((a, b) => String(a.start).localeCompare(String(b.start)) || String(a.id).localeCompare(String(b.id)));
      this.saveSnapshot({
        updatedAt: Date.now(),
        start: prev?.start && prev.start < range.start ? prev.start : range.start,
        end: prev?.end && prev.end > range.end ? prev.end : range.end,
        email: account.email || '',
        events: merged,
      });
    } catch {}
    return projected;
  }
  async updateEventContent(eventId, content, etag = null) {
    this.requireAccount();
    if (typeof eventId !== 'string' || !/^[a-z0-9_-]{1,1024}$/i.test(eventId)) fail('Invalid event.');
    if (typeof content !== 'string' || content.length > 8000) fail('Event content must be 8,000 characters or less.');
    let updated;
    try {
      updated = await this.api.updateDescription(eventId, content, etag);
    } catch (e) {
      if (e.status === 412) {
        // Retry once with latest etag if event changed concurrently
        updated = await this.api.updateDescription(eventId, content, null);
      } else {
        throw e;
      }
    }
    const savedDesc = typeof updated?.description === 'string' ? updated.description : content;
    if (this.data.eventsSnapshot?.events?.length) {
      const nextEvents = this.data.eventsSnapshot.events.map(ev =>
        ev.id === eventId ? { ...ev, description: savedDesc } : ev
      );
      try {
        this.saveSnapshot({ ...this.data.eventsSnapshot, updatedAt: Date.now(), events: nextEvents });
      } catch {}
    }
    return {
      id: updated?.id || eventId,
      description: savedDesc,
      etag: updated?.etag || null,
    };
  }
  async flushPendingContentEdits() {
    if (!this.api || this.locked || this.stopped) return;
    const pending = this.data.pendingContentEdits;
    if (!pending || typeof pending !== 'object') return;
    const entries = Object.entries(pending);
    if (!entries.length) return;
    for (const [eventId, edit] of entries) {
      if (this.stopped || !this.api) break;
      if (!edit || typeof edit.description !== 'string') continue;
      try {
        const res = await this.updateEventContent(eventId, edit.description, null);
        await this.run(() => {
          const nextPending = { ...(this.data.pendingContentEdits || {}) };
          const cur = nextPending[eventId];
          if (cur && cur.updatedAt <= (edit.updatedAt || 0)) delete nextPending[eventId];
          const applied = { ...(this.data.appliedContentEdits || {}), [eventId]: Math.max(this.data.appliedContentEdits?.[eventId] || 0, edit.updatedAt || Date.now()) };
          let snap = this.data.eventsSnapshot;
          if (snap?.events?.length) {
            snap = { ...snap, updatedAt: Date.now(), events: snap.events.map(ev => ev.id === eventId ? { ...ev, description: res.description } : ev) };
          }
          this.commit({ ...this.data, pendingContentEdits: nextPending, appliedContentEdits: applied, eventsSnapshot: snap });
          this.changed();
          this.onSyncDirty();
        });
      } catch {}
    }
  }
  linked(eventId) {
    return Object.entries(this.data.links).some(([id, link]) =>
      link.owner === this.data.account.sub && link.eventId === eventId && this.exists(id));
  }
  accept(id, link, e) {
    if (e.id !== link.eventId) fail('Unexpected event ID.');
    const value = fromGoogle(e);
    const htmlLink = /^https:\/\/(?:calendar\.google\.com|www\.google\.com\/calendar)\//.test(e.htmlLink) ? e.htmlLink : undefined;
    if (!link.conflict && !link.missing && same(link.base, value) && same(link.value, value) && htmlLink === link.htmlLink) return;
    this.put(id, { eventId: e.id, owner: link.owner, email: link.email, base: value, value, htmlLink });
  }
  change(id, action, payload) {
    return this.run(async () => {
      if (!this.active(id)) fail('Open an active note first.');
      const link = this.data.links[id];
      if (link?.version !== payload.version) fail('Schedule changed. Reopen to review it.');
      if (action === 'unlink' && link) return this.put(id, null);
      this.requireAccount(link);
      const { sub: owner, email } = this.data.account;
      if (!link && action === 'link') {
        if (typeof payload.eventId !== 'string' || !/^[a-z0-9_-]{1,1024}$/i.test(payload.eventId)) fail('Invalid event.');
        if (this.linked(payload.eventId)) fail('Already linked to another note.');
        const e = await this.api.get(payload.eventId);
        if (!this.active(id)) fail('Note unavailable.');
        return this.accept(id, { owner, email, eventId: payload.eventId }, e);
      }
      if (action === 'save') {
        if (link?.missing || link?.conflict) fail('Resolve this schedule first.');
        const value = schedule(payload.value);
        if (!value.title.trim()) fail('Enter a title.');
        if (link && link.value.start.length !== value.start.length) fail('Change all-day mode in Google Calendar.');
        if (!link) {
          const eventId = randomUUID().replaceAll('-', '');
          this.put(id, { owner, email, eventId, value, initial: value });
        } else this.put(id, { ...link, value });
      } else if (link?.conflict && ['local', 'remote'].includes(action)) {
        this.put(id, { ...link, base: link.conflict, conflict: undefined,
          value: action === 'remote' ? link.conflict : link.value });
      } else if (action !== 'sync' || !link) fail('Invalid calendar action.');
      await this.syncOne(id);
    });
  }
  async syncOne(id) {
    const link = this.data.links[id];
    if (!this.api || !link || link.owner !== this.data.account.sub || !this.active(id)) return;
    try {
      await this.reconcile(id, link);
      if (this.errors.delete(id)) this.changed();
    } catch (e) {
      this.errors.set(id, e instanceof CalendarError ? e.message : 'Sync failed. Try again.');
      this.changed();
    }
  }
  async reconcile(id, link) {
    const { eventId, value, base } = link;
    let event;
    if (!base) {
      // Reuse the ID after a lost reply / 网络中断后重用同一 ID，避免重复创建
      try { event = await this.api.create(eventId, bodyOf(link.initial)); }
      catch (e) {
        if (e.status !== 409) throw e;
        event = await this.api.get(eventId);
      }
    } else {
      try { event = await this.api.get(eventId); }
      catch (e) { if (![404, 410].includes(e.status)) throw e; }
    }
    if (!event || event.status === 'cancelled') {
      if (!link.missing) this.put(id, { ...link, missing: true, conflict: undefined });
      return;
    }
    const remote = fromGoogle(event);
    if (event.id !== eventId) fail('Unexpected event ID.');
    const previous = base || link.initial;
    if (same(value, previous) || same(value, remote)) return this.accept(id, link, event);
    if (!same(remote, previous)) {
      if (!same(remote, link.conflict)) this.put(id, { ...link, base: previous, conflict: remote, missing: false });
      return;
    }
    if (!this.active(id)) return;
    try {
      const updated = await this.api.patch(eventId, bodyOf(value, previous), event.etag);
      this.accept(id, link, updated);
    } catch (e) {
      if (e.status !== 412) throw e;
      const latest = fromGoogle(await this.api.get(eventId));
      if (same(latest, value)) this.put(id, { ...link, base: value, conflict: undefined });
      else if (!same(latest, previous)) this.put(id, { ...link, base: previous, conflict: latest });
      else throw e;
    }
  }
  async poll() {
    if (this.polling || !this.api || this.stopped) return;
    this.polling = true;
    try {
      for (const id of Object.keys(this.data.links)) {
        if (this.stopped || !this.api) break;
        await this.run(() => this.syncOne(id));
      }
    } catch { /* Next interval retries / 下一轮重试 */ }
    finally { this.polling = false; }
  }
  exportCloudState(secretKey) {
    if (this.locked) return null;
    const links = {};
    for (const [id, link] of Object.entries(this.data.links || {})) {
      if (!link || !link.eventId) continue;
      links[id] = {
        eventId: link.eventId,
        owner: link.owner,
        email: link.email,
        value: link.value,
        base: link.base,
        htmlLink: link.htmlLink,
        updatedAt: link.updatedAt || 1,
      };
    }
    const tombstones = this.data.tombstones || {};
    const eventsSnapshot = this.data.eventsSnapshot || null;
    const pendingContentEdits = this.data.pendingContentEdits || {};
    let clientBox = this.data.clientBox || null;
    if (this.data.client && secretKey && !clientBox) {
      clientBox = encryptClientBox(this.data.client, secretKey);
      try { this.commit({ ...this.data, clientBox }); } catch {}
    }
    if (!clientBox && !Object.keys(links).length && !Object.keys(tombstones).length && !eventsSnapshot && !Object.keys(pendingContentEdits).length) return null;
    const out = { schema: 1, clientBox, links, tombstones };
    if (eventsSnapshot) out.eventsSnapshot = eventsSnapshot;
    if (Object.keys(pendingContentEdits).length) out.pendingContentEdits = pendingContentEdits;
    return JSON.stringify(out, null, 2) + '\n';
  }
  importCloudState(rawText, secretKey) {
    if (this.locked || !rawText) return false;
    let remote;
    try { remote = JSON.parse(rawText); } catch { return false; }
    if (!remote || typeof remote !== 'object') return false;
    let changed = false;
    let nextClient = this.data.client || null;
    let nextClientBox = this.data.clientBox || null;
    if (!nextClient && remote.clientBox && secretKey) {
      const decrypted = decryptClientBox(remote.clientBox, secretKey);
      if (decrypted) {
        nextClient = decrypted;
        nextClientBox = remote.clientBox;
        changed = true;
      }
    }
    const links = { ...(this.data.links || {}) };
    const tombstones = { ...(this.data.tombstones || {}) };
    const remoteLinks = remote.links && typeof remote.links === 'object' ? remote.links : {};
    const remoteTombs = remote.tombstones && typeof remote.tombstones === 'object' ? remote.tombstones : {};

    for (const [id, ts] of Object.entries(remoteTombs)) {
      if (!Number.isFinite(ts)) continue;
      const localTs = links[id]?.updatedAt || 0;
      const localTomb = tombstones[id] || 0;
      if (ts > localTs && ts > localTomb) {
        delete links[id];
        tombstones[id] = ts;
        changed = true;
      }
    }
    for (const [id, rLink] of Object.entries(remoteLinks)) {
      if (!rLink || !rLink.eventId || !rLink.value) continue;
      const rTs = Number.isFinite(rLink.updatedAt) ? rLink.updatedAt : 1;
      const localTomb = tombstones[id] || 0;
      if (localTomb >= rTs) continue;
      const local = links[id];
      const localTs = local?.updatedAt || 0;
      if (!local || rTs > localTs) {
        links[id] = { ...rLink, version: randomUUID(), updatedAt: rTs };
        delete tombstones[id];
        changed = true;
      }
    }

    let nextSnapshot = this.data.eventsSnapshot || null;
    if (remote.eventsSnapshot && typeof remote.eventsSnapshot === 'object' && Array.isArray(remote.eventsSnapshot.events)) {
      const rSnapTs = Number.isFinite(remote.eventsSnapshot.updatedAt) ? remote.eventsSnapshot.updatedAt : 0;
      const lSnapTs = Number.isFinite(nextSnapshot?.updatedAt) ? nextSnapshot.updatedAt : 0;
      if (!nextSnapshot || rSnapTs > lSnapTs) {
        nextSnapshot = remote.eventsSnapshot;
        changed = true;
      }
    }

    const pendingContentEdits = { ...(this.data.pendingContentEdits || {}) };
    const applied = this.data.appliedContentEdits || {};
    let hasNewPendingEdits = false;
    if (remote.pendingContentEdits && typeof remote.pendingContentEdits === 'object') {
      for (const [eventId, edit] of Object.entries(remote.pendingContentEdits)) {
        if (!edit || typeof edit.description !== 'string' || !Number.isFinite(edit.updatedAt)) continue;
        if ((applied[eventId] || 0) >= edit.updatedAt) continue;
        const localEdit = pendingContentEdits[eventId];
        if (!localEdit || edit.updatedAt > (localEdit.updatedAt || 0)) {
          pendingContentEdits[eventId] = { description: edit.description.slice(0, 8000), updatedAt: edit.updatedAt };
          changed = true;
          hasNewPendingEdits = true;
        }
      }
    }

    if (!changed) return false;
    this.commit({ ...this.data, client: nextClient, clientBox: nextClientBox, links, tombstones, eventsSnapshot: nextSnapshot, pendingContentEdits });
    this.changed();
    if (hasNewPendingEdits && this.api) {
      this.flushPendingContentEdits().catch(() => {});
    }
    return true;
  }
  start() {
    this.poll();
    this.flushPendingContentEdits().catch(() => {});
    this.refreshSnapshot(true).catch(() => {});
    this.timer = setInterval(() => {
      this.poll();
      this.flushPendingContentEdits().catch(() => {});
      this.refreshSnapshot(false).catch(() => {});
    }, 60000);
    this.timer.unref();
  }
  stop() { this.stopped = true; clearInterval(this.timer); this.authorizing?.abort(); }
}
module.exports = { Calendar, schedule, vault, fromGoogle, encryptClientBox, decryptClientBox };
