import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { NoteStore } from '../store.cjs';
import { WorkspaceStore } from '../workspace-store.cjs';
import { BrowserStore } from '../src/browser-store.js';
import { BrowserWorkspace } from '../src/browser-workspace.js';
import { preserveReferEdits } from '../src/github-sync.js';

function browser(t) {
  const w = new JSDOM('', { url: 'https://mobile.test/', runScripts: 'outside-only' }).window;
  t.after(() => w.close());
  const store = new BrowserStore(w.localStorage);
  return { store, ws: new BrowserWorkspace(w.localStorage, store), w };
}

test('Mobile canvas sync keeps competing versions / 移动画板同步保留两版', t => {
  const { ws, store, w } = browser(t);
  const board = ws.createReferBoard({ name: 'References' });
  const card = ws.createReferCard(board.id, { type: 'note', body: 'initial', x: 9, y: 14 });
  const base = ws.exportCloudJson();
  ws.updateReferCards(board.id, { [card.id]: { body: 'local' } });
  const incoming = JSON.parse(base);
  incoming.referBoards[board.id].cards[card.id].body = 'remote';
  incoming.referBoards[board.id].updatedAt = Date.now() + 100;
  ws.importCloudJson(preserveReferEdits(ws.exportCloudJson(), JSON.stringify(incoming), base));
  const restored = new BrowserWorkspace(w.localStorage, store).snapshot().referBoards;
  assert.deepEqual(restored.map(b => b.cards[card.id].body).sort(), ['local','remote']);
  assert.ok(restored.every(b => b.cards[card.id].x === 9));
});

test('Folder operations keep notes and pages / 文件夹改名移除保留笔记和页面', t => {
  fs.mkdirSync('work', { recursive: true });
  const root = fs.mkdtempSync('work/neon-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const desk = new NoteStore(root);
  for (const { ws, store } of [browser(t), { store: desk, ws: new WorkspaceStore(desk) }]) {
    const board = ws.createBoard({ name: 'Before' });
    const { note } = ws.createCard(board.id, { title: 'Keep' });
    ws.attachNoteToPages(note.id);
    const payload = store.read(note.id).content;
    ws.changeFolder('Before', 'After');
    assert.equal(store.read(note.id).folder, 'After');
    assert.ok(!store.listFolders().includes('Before'));
    ws.changeFolder('After', null);
    assert.equal(store.read(note.id).content, payload);
    assert.ok(!store.read(note.id).folder);
    assert.ok(ws.snapshot().pages.some(p => p.noteId === note.id));
    assert.ok(!store.listFolders().includes('After'));
  }
});

test('Source round trip on a sticky note / 便签源码往返保存', async t => {
  const dom = new JSDOM(fs.readFileSync('index.html','utf8'), { url:'https://local.test', runScripts:'outside-only', pretendToBeVisual:true });
  const w = dom.window;
  t.after(() => w.close());
  const store = new BrowserStore(w.localStorage);
  const text = '# Title\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n';
  const n = store.create(text);
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ top:0,left:0,width:0,height:0 });
  w.notes = { platform: 'web', load: async () => store.read(n.id), list: async () => store.list(),
    save: (md, rev, id) => store.save(id, md, rev) };
  const js = fs.readFileSync('dist/renderer.js','utf8'), end = js.lastIndexOf('})();');
  w.eval(js.slice(0,end) + '\nwindow.qa={switchSource,prepareClose};\n' + js.slice(end));
  await new Promise(r => setTimeout(r, 60));
  const source = w.document.getElementById('noteSource');
  w.qa.switchSource(true);
  assert.equal(source.hidden, false);
  source.value += 'last line  \n';
  source.oninput();
  w.qa.switchSource(false);
  assert.equal(store.read(n.id).content, text + 'last line  \r\n');
  assert.ok(source.hidden);
});

test('Page moves reject cycles and unknown parents / 页面移动拒绝循环与无效父级', t => {
  const { ws, store, w } = browser(t);
  const a = ws.createPage({ title: 'A' }).note.id, b = ws.createPage({ title: 'B' }).note.id;
  ws.movePage(b, a);
  assert.throws(() => ws.movePage(a, b), /inside itself/);
  assert.throws(() => ws.movePage(a, 'missing'), /not found/);
  assert.equal(new BrowserWorkspace(w.localStorage, store).data.items[b].parentId, a);
  ws.movePage(b, null);
  assert.equal(ws.data.items[b].parentId, null);
});

test('Refer keeps ordering, style and latest URL on reload / 画布重载保留排序、样式和新链接', async t => {
  const { ws, store, w } = browser(t);
  const id = ws.createReferBoard({ name: 'Inspiration' }).id;
  const col = ws.createReferCard(id, { type: 'column' }).id;
  const a = ws.createReferCard(id, { type: 'note', body: 'My sketch' }).id;
  const b = ws.createReferCard(id, { type: 'link', url: 'https://old.example' }).id;
  const line = ws.createReferLine(id, { fromId: a, toId: b });
  ws.updateReferLine(id, line.id, { style: 'dashed' });
  for (const cardId of [a,b]) ws.moveReferCardToColumn(id, { columnId: col, cardId, index: 0 });
  ws.updateReferCards(id, { [a]: { tint: '#ffeedd' }, [b]: { url: 'https://new.example', title: 'New' } });
  ws.updateReferCards(id, { [b]: { expectedUrl: 'https://old.example', title: 'Stale' } });
  const board = new BrowserWorkspace(w.localStorage, store).requireReferBoard(id);
  assert.deepEqual(board.cards[col].cardIds, [b,a]);
  assert.equal(board.cards[b].title, 'New');
  assert.equal(board.cards[a].tint, '#ffeedd');
  assert.equal(board.lines[line.id].style, 'dashed');
  const { buildSync } = await import('esbuild');
  const { outputFiles } = buildSync({ entryPoints: [fileURLToPath(new URL('../src/mobile-refer.js', import.meta.url))], bundle: true, write: false, globalName: 'Mobile' });
  w.eval(outputFiles[0].text);
  const stage = w.document.body;
  w.Mobile.createMobileRefer(ws, stage, () => {})([board]);
  assert.match(stage.textContent, /My sketch/);
  assert.equal(stage.querySelector('.mReferLine').style.borderTopStyle, 'dashed');
});

test('One-sided canvas updates survive clock skew / 单端画布修改不受设备时差影响', t => {
  const { ws } = browser(t);
  const id = ws.createReferBoard({ name: 'Draft' }).id;
  const base = ws.exportCloudJson();
  const remote = JSON.parse(base);
  remote.referBoards[id].name = 'Edited';
  remote.referBoards[id].updatedAt = 10;
  const edited = JSON.stringify(remote);
  ws.importCloudJson(preserveReferEdits(base, edited, base));
  assert.equal(ws.requireReferBoard(id).name, 'Edited');
  assert.equal(JSON.parse(preserveReferEdits(edited, base, base)).referBoards[id].name, 'Edited');
});
