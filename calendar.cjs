const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { GoogleCalendar, CalendarError, connect, parseClient } = require('./google-calendar.cjs');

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
  constructor({ storage, active, exists = () => true, changed, google = account => new GoogleCalendar(account), login = connect }) {
    this.storage = storage; this.active = active; this.exists = exists; this.changed = changed;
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
    if (link) links[id] = { ...link, version: randomUUID() };
    else delete links[id];
    this.commit({ ...this.data, links });
    this.errors.delete(id);
    this.changed();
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
        this.commit({ ...this.data, client, account });
        this.api = this.google(account);
        this.errors.clear(); this.changed();
      });
      this.poll();
    } finally { this.authorizing = null; }
  }
  disconnect() {
    this.authorizing?.abort();
    return this.run(() => {
      this.commit({ links: this.data.links, client: this.data.client });
      this.api = null; this.errors.clear(); this.changed();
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
  async overview(start, end) {
    this.requireAccount();
    const range = schedule({ title: '', start, end });
    if (range.start.length === 10 || Date.parse(end) - Date.parse(start) > 170 * 3600000) fail('Choose up to one week.');
    const account = this.data.account;
    const events = await this.api.list(range.start, range.end, true);
    if (account !== this.data.account) fail('Account changed.');
    // Read-only projection, independent from link eligibility / 只读视图与关联资格分开处理
    return events.flatMap(e => {
      if (!e.id || e.status === 'cancelled') return [];
      try {
        const value = schedule({ title: String(e.summary || '').replace(/[\r\n]+/g, ' ').slice(0, 1024),
          start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date });
        const href = /^https:\/\/(?:calendar\.google\.com|www\.google\.com\/calendar)\//.test(e.htmlLink) ? e.htmlLink : null;
        return [{ id: e.id, ...value, href, linked: !!this.noteFor(e.id) }];
      } catch { return []; }
    });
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
  start() { this.poll(); this.timer = setInterval(() => this.poll(), 60000); this.timer.unref(); }
  stop() { this.stopped = true; clearInterval(this.timer); this.authorizing?.abort(); }
}
module.exports = { Calendar, schedule, vault, fromGoogle };
