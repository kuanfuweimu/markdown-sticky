import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { NoteStore } from '../store.cjs';
import { WorkspaceStore } from '../workspace-store.cjs';
import { DesktopShare } from '../share-desktop.cjs';
import { BrowserCalendar } from '../src/browser-calendar.js';
import { BrowserStore } from '../src/browser-store.js';
import { payload, same } from '../src/cloud-sync.js';
import { requiresSource } from '../src/editors.js';

function library(t) {
  fs.mkdirSync('work', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('work/reliability-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new NoteStore(root);
}

test('Mobile metadata and pending calendar changes / 移动文件夹和日历回执', t => {
  const w = new JSDOM('', { url: 'https://local.test' }).window;
  t.after(() => w.close());
  const mobile = new BrowserStore(w.localStorage);
  mobile.createFolder('Work');
  const n = mobile.create('body', 'Work');
  assert.equal(payload(n).folder, 'Work');
  assert.equal(new BrowserStore(w.localStorage).read(n.id).folder, 'Work');
  assert.equal(same(n, mobile.update(n.id, { folder: '' })), false);
  const calendar = new BrowserCalendar(w.localStorage, mobile);
  const receive = (updatedAt, description) => calendar.importCloudJson(JSON.stringify({
    schema: 1, eventsSnapshot: { updatedAt, events: [{ id: 'event1', title: 'Planning',
      start: '2026-12-28', end: '2026-12-29', description }] },
  }));
  const now = Date.now();
  receive(now - 500, 'initial');
  calendar.saveEventContent('event1', 'draft');
  receive(now + 500, 'stale');
  assert.equal(calendar.allEvents()[0].description, 'draft');
  assert.ok(calendar.data.pendingContentEdits.event1);
  receive(now + 1000, 'draft');
  assert.ok(!calendar.data.pendingContentEdits.event1);
});

test('Full text, creation order and code samples / 全文搜索、创建顺序和代码示例', t => {
  const store = library(t);
  const note = store.create('rich', '# Title\n\n' + 'x'.repeat(400) + 'TAIL', { folder: 'Work' });
  const entry = store.list().find(n => n.id === note.id);
  assert.ok(entry.searchText.endsWith('TAIL'));
  assert.ok(entry.created);
  store.save(note.id, '# Renamed', note.revision);
  assert.equal(store.list().find(n => n.id === note.id).created, entry.created);
  assert.equal(requiresSource('~~~md\nInline ![icon](x) here\n~~~'), false);
  assert.equal(requiresSource('Inline ![icon](x) here'), true);
});

test('Queued share changes survive restart and conflicts keep both copies / 重启续传并保留两版', async t => {
  const store = library(t);
  const note = store.create('rich', 'initial');
  let remote = null, version = 0;
  const connect = () => {
    const api = new DesktopShare({ store });
    t.after(() => api.stop());
    api.status = () => ({ configured: true, url: 'https://example.test' });
    api.client = async () => ({
      get: async () => remote,
      publish: async (n, options) => {
        assert.equal(options.expectedVersion, remote?.publishedAt ?? null);
        return remote = { token: 'fixture', publishedAt: ++version, content: n.content, tone: n.tone };
      },
    });
    return api;
  };
  const original = connect();
  await original.publish(note.id);
  store.save(note.id, 'queued', note.revision);
  original.scheduleAutoUpdate(note.id);
  original.stop();
  const resumed = connect();
  resumed.resume();
  assert.ok(resumed.autoTimers.has(note.id));
  await resumed.get(note.id);
  assert.equal(remote.content, 'queued');
  remote = { ...remote, content: 'web', publishedAt: ++version, editedSource: 'web' };
  store.save(note.id, 'desktop', store.read(note.id).revision);
  assert.ok((await resumed.get(note.id)).conflict);
  assert.equal(remote.content, 'web');
  await resumed.publish(note.id, { resolve: 'local', version });
  assert.equal(remote.content, 'desktop');
  assert.ok(store.list().some(n => n.id !== note.id && store.read(n.id).content === 'web'));
  remote = { ...remote, content: 'web again', publishedAt: ++version, editedSource: 'web' };
  await resumed.get(note.id);
  assert.equal(store.read(note.id).content, 'web again');
});

test('Workspace transactions, failed saves and sub-board undo / 工作区切页、保存失败和子板撤销', async t => {
  const store = library(t), ws = new WorkspaceStore(store);
  const one = ws.createPage({ title: 'One' }).note;
  const two = ws.createPage({ title: 'Two' }).note;
  const realSave = (id, md, rev) => {
    const saved = store.save(id, md, rev);
    return { ok: true, id: saved.id, revision: saved.revision, conflict: saved.id !== id };
  };
  const api = {
    snapshot: async () => structuredClone(ws.snapshot()), readNote: async id => store.read(id),
    saveNote: async (...args) => realSave(...args), saveNoteSync: realSave,
    referSaveDrafts: (id, changes) => ({ ok: ws.updateReferCards(id, changes) }),
    referCreateCard: async (...args) => ws.createReferCard(...args),
    referReplaceState: async (...args) => ws.replaceReferBoardState(...args),
  };
  const w = new JSDOM(fs.readFileSync('workspace.html', 'utf8'), {
    runScripts: 'outside-only', url: 'https://example.test', pretendToBeVisual: true,
  }).window;
  t.after(() => w.close());
  w.workspace = api;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, width: 0, height: 0 });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const js = fs.readFileSync('dist/workspace.js', 'utf8');
  const end = js.lastIndexOf('})();');
  assert.ok(end > 0);
  w.eval(js.slice(0, end) + '\nwindow.inside = { fullPanel, showPage, showRefer, reloadSnapshot, referCanvas };\n' + js.slice(end));
  const ctl = w.inside, panel = ctl.fullPanel;
  await ctl.reloadSnapshot();
  await ctl.showPage(one.id);
  const write = md => {
    panel.setView('source');
    panel.sourceEl.value = md;
    panel.rawContent = md;
    panel.markDirty();
  };
  write('first draft');
  await ctl.showPage(one.id);
  assert.equal(panel.currentMarkdown(), 'first draft');
  api.saveNote = async () => ({ ok: false, error: 'ENOSPC' });
  await ctl.showPage(two.id);
  assert.equal(panel.noteId, one.id);
  assert.equal(panel.statusEl.title, 'ENOSPC');
  assert.ok(panel.dirty);
  let done;
  api.saveNote = (...args) => new Promise(resolve => { done = () => resolve(realSave(...args)); });
  const pending = panel.flush(), switching = ctl.showPage(two.id);
  done();
  await Promise.all([pending, switching]);
  assert.equal(panel.noteId, two.id);
  api.saveNote = async (...args) => realSave(...args);
  write('second draft  \n\n\n');
  panel.setView('outline');
  await panel.flush();
  assert.equal(store.read(one.id).content, 'first draft');
  assert.equal(store.read(two.id).content, 'second draft  \n\n\n');
  const root = ws.createReferBoard({ name: 'Main' });
  await ctl.reloadSnapshot();
  await ctl.showRefer(root.id);
  const canvas = ctl.referCanvas;
  canvas.openPrompt = async () => 'Child';
  const count = ws.activeReferBoards().length;
  await canvas.addToolCard('board');
  const childId = Object.values(ws.requireReferBoard(root.id).cards)[0].targetBoardId;
  await canvas.undo();
  assert.equal(ws.activeReferBoards().length, count);
  await canvas.redo();
  assert.equal(ws.activeReferBoards().length, count + 1);
  ws.createReferCard(childId, { type: 'note', body: 'keep' });
  await canvas.undo();
  assert.ok(ws.activeReferBoards().some(b => b.id === childId));
  const first = { id: 'first', text: 'one', done: false };
  const todo = ws.createReferCard(root.id, { type: 'todo', items: [first] });
  await ctl.reloadSnapshot();
  for (const id of ['second', 'third']) {
    const items = canvas.board.cards[todo.id].items;
    const next = [...items, { id, text: '', done: false }];
    assert.equal(canvas.saveTodoItems(todo.id, next, next.length - 1), true);
    assert.equal(w.document.querySelectorAll('.referTodoInput').length, next.length);
    assert.equal(w.document.activeElement.dataset.itemId, id);
  }
  assert.equal(ws.requireReferBoard(root.id).cards[todo.id].items.length, 3);
  const remaining = canvas.board.cards[todo.id].items.slice(0, 2);
  assert.equal(canvas.saveTodoItems(todo.id, remaining, 1), true);
  assert.equal(w.document.querySelectorAll('.referTodoInput').length, 2);
  assert.equal(ws.requireReferBoard(root.id).cards[todo.id].items.length, 2);
  assert.equal(w.document.activeElement.dataset.itemId, 'second');
  await ctl.reloadSnapshot();
  const board = ws.snapshot().boards[0];
  const sticky = ws.createCard(board.id, { title: 'Keep me', columnId: board.columns[0].id }).note;
  ws.deleteBoard(board.id);
  assert.ok(ws.snapshot().unassignedNotes.some(n => n.id === sticky.id));
  assert.ok(store.read(sticky.id).content.includes('Keep me'));
});
