const STORAGE_KEY = 'markdown-sticky:calendar-sync';

function emptyState() {
  return {
    schema: 1,
    clientBox: null,
    links: {},
    tombstones: {},
    eventsSnapshot: null,
    pendingContentEdits: {},
  };
}

export class BrowserCalendar {
  constructor(storage, store, { onDirty = () => {} } = {}) {
    this.storage = storage;
    this.store = store;
    this.onDirty = onDirty;
    this.listeners = new Set();
    this.data = this.load();
  }

  load() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            schema: 1,
            clientBox: parsed.clientBox || null,
            links: parsed.links && typeof parsed.links === 'object' ? parsed.links : {},
            tombstones: parsed.tombstones && typeof parsed.tombstones === 'object' ? parsed.tombstones : {},
            eventsSnapshot: parsed.eventsSnapshot && typeof parsed.eventsSnapshot === 'object' ? parsed.eventsSnapshot : null,
            pendingContentEdits: parsed.pendingContentEdits && typeof parsed.pendingContentEdits === 'object' ? parsed.pendingContentEdits : {},
          };
        }
      }
    } catch {}
    return emptyState();
  }

  hasCloudData() {
    return !!(
      this.data.clientBox
      || Object.keys(this.data.links || {}).length
      || Object.keys(this.data.tombstones || {}).length
      || this.data.eventsSnapshot
      || Object.keys(this.data.pendingContentEdits || {}).length
    );
  }

  commit(notify = true, dirty = true) {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    if (notify) this.notify();
    if (dirty) this.onDirty();
  }

  notify() {
    for (const fn of this.listeners) fn();
  }

  onChanged(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  noteForEvent(eventId) {
    for (const [noteId, link] of Object.entries(this.data.links || {})) {
      if (link && link.eventId === eventId) {
        const n = this.store.read(noteId);
        if (n && !n.deleted && !n.archived) return noteId;
      }
    }
    return null;
  }

  allEvents() {
    const byId = new Map();
    const snapEvents = Array.isArray(this.data.eventsSnapshot?.events) ? this.data.eventsSnapshot.events : [];
    const pending = this.data.pendingContentEdits || {};

    for (const ev of snapEvents) {
      if (!ev || !ev.id || !ev.start || !ev.end) continue;
      const linkedNoteId = this.noteForEvent(ev.id);
      const edit = pending[ev.id];
      const description = edit && typeof edit.description === 'string'
        ? edit.description
        : (typeof ev.description === 'string' ? ev.description : '');
      byId.set(ev.id, {
        id: ev.id,
        title: ev.title || 'Untitled',
        start: ev.start,
        end: ev.end,
        description,
        editable: ev.editable !== false,
        linked: !!linkedNoteId || !!ev.linked,
        noteId: linkedNoteId,
        pendingSync: !!edit,
      });
    }

    // Merge linked note schedules even if they fall outside the snapshot window or before a full snapshot exists
    for (const [noteId, link] of Object.entries(this.data.links || {})) {
      if (!link || !link.eventId || !link.value?.start || !link.value?.end) continue;
      const n = this.store.read(noteId);
      if (!n || n.deleted || n.archived) continue;
      const existing = byId.get(link.eventId);
      if (existing) {
        existing.linked = true;
        existing.noteId = noteId;
      } else {
        const edit = pending[link.eventId];
        byId.set(link.eventId, {
          id: link.eventId,
          title: link.value.title || 'Untitled',
          start: link.value.start,
          end: link.value.end,
          description: edit && typeof edit.description === 'string' ? edit.description : '',
          editable: true,
          linked: true,
          noteId,
          pendingSync: !!edit,
        });
      }
    }

    return [...byId.values()].sort((a, b) => String(a.start).localeCompare(String(b.start)) || String(a.id).localeCompare(String(b.id)));
  }

  eventsInRange(startIso, endIso) {
    const fromMs = Date.parse(startIso);
    const toMs = Date.parse(endIso);
    return this.allEvents().filter(ev => {
      if (ev.start.length === 10) {
        const s = Date.parse(ev.start + 'T00:00:00');
        const e = Date.parse(ev.end + 'T00:00:00');
        return s < toMs && e > fromMs;
      }
      const s = Date.parse(ev.start);
      const e = Date.parse(ev.end);
      return s < toMs && e > fromMs;
    });
  }

  meta() {
    const snap = this.data.eventsSnapshot;
    const linkCount = Object.keys(this.data.links || {}).length;
    return {
      hasSnapshot: !!(snap && Array.isArray(snap.events)),
      updatedAt: snap?.updatedAt || 0,
      email: snap?.email || Object.values(this.data.links || {}).find(l => l?.email)?.email || '',
      eventCount: this.allEvents().length,
      linkCount,
      pendingCount: Object.keys(this.data.pendingContentEdits || {}).length,
    };
  }

  saveEventContent(eventId, description) {
    if (typeof eventId !== 'string' || !/^[a-z0-9_-]{1,1024}$/i.test(eventId)) {
      throw new Error('Invalid event.');
    }
    const text = String(description ?? '');
    if (text.length > 8000) throw new Error('Event content must be 8,000 characters or less.');
    const now = Date.now();
    this.data.pendingContentEdits = {
      ...(this.data.pendingContentEdits || {}),
      [eventId]: { description: text, updatedAt: now },
    };
    if (this.data.eventsSnapshot?.events?.length) {
      this.data.eventsSnapshot = {
        ...this.data.eventsSnapshot,
        events: this.data.eventsSnapshot.events.map(ev =>
          ev.id === eventId ? { ...ev, description: text } : ev
        ),
      };
    }
    this.commit(true, true);
    return { ok: true, description: text };
  }

  exportCloudJson() {
    if (!this.hasCloudData()) return null;
    const out = {
      schema: 1,
      clientBox: this.data.clientBox || null,
      links: this.data.links || {},
      tombstones: this.data.tombstones || {},
    };
    if (this.data.eventsSnapshot) out.eventsSnapshot = this.data.eventsSnapshot;
    if (Object.keys(this.data.pendingContentEdits || {}).length) {
      out.pendingContentEdits = this.data.pendingContentEdits;
    }
    return JSON.stringify(out, null, 2) + '\n';
  }

  importCloudJson(rawText) {
    if (!rawText) return false;
    let remote;
    try { remote = JSON.parse(rawText); } catch { return false; }
    if (!remote || typeof remote !== 'object') return false;
    let changed = false;

    if (remote.clientBox && JSON.stringify(remote.clientBox) !== JSON.stringify(this.data.clientBox)) {
      this.data.clientBox = remote.clientBox;
      changed = true;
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
        links[id] = { ...rLink, updatedAt: rTs };
        delete tombstones[id];
        changed = true;
      }
    }

    let nextSnapshot = this.data.eventsSnapshot || null;
    if (remote.eventsSnapshot && typeof remote.eventsSnapshot === 'object' && Array.isArray(remote.eventsSnapshot.events)) {
      const rSnapTs = Number.isFinite(remote.eventsSnapshot.updatedAt) ? remote.eventsSnapshot.updatedAt : 0;
      const lSnapTs = Number.isFinite(nextSnapshot?.updatedAt) ? nextSnapshot.updatedAt : 0;
      if (!nextSnapshot || rSnapTs > lSnapTs || JSON.stringify(remote.eventsSnapshot.events) !== JSON.stringify(nextSnapshot.events)) {
        if (!nextSnapshot || rSnapTs >= lSnapTs) {
          nextSnapshot = remote.eventsSnapshot;
          changed = true;
        }
      }
    }

    // A newer calendar snapshot alone cannot acknowledge offline edits.
    const nextPending = { ...(this.data.pendingContentEdits || {}) };
    const remotePending = remote.pendingContentEdits && typeof remote.pendingContentEdits === 'object' ? remote.pendingContentEdits : {};
    const snapTs = Number.isFinite(nextSnapshot?.updatedAt) ? nextSnapshot.updatedAt : 0;
    for (const [eventId, localEdit] of Object.entries(nextPending)) {
      const confirmed = remote.eventsSnapshot?.events?.find(ev => ev.id === eventId);
      if (!remotePending[eventId] && confirmed && confirmed.description === localEdit.description &&
          remote.eventsSnapshot.updatedAt >= localEdit.updatedAt && snapTs >= localEdit.updatedAt) {
        delete nextPending[eventId];
        changed = true;
      }
    }
    for (const [eventId, rEdit] of Object.entries(remotePending)) {
      if (!rEdit || typeof rEdit.description !== 'string' || !Number.isFinite(rEdit.updatedAt)) continue;
      const localEdit = nextPending[eventId];
      if (!localEdit || rEdit.updatedAt > (localEdit.updatedAt || 0)) {
        nextPending[eventId] = { description: rEdit.description.slice(0, 8000), updatedAt: rEdit.updatedAt };
        changed = true;
      }
    }

    if (!changed) return false;
    this.data = {
      schema: 1,
      clientBox: this.data.clientBox,
      links,
      tombstones,
      eventsSnapshot: nextSnapshot,
      pendingContentEdits: nextPending,
    };
    this.commit(true, false);
    return true;
  }
}
