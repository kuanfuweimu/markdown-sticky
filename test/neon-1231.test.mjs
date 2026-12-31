import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

function mkTmp(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mulanotes-1231-${label}-`));
}

// =========================================================================
test('N2: a page and a board note never become the next sticky, even when archived or searched', () => {
  const { libraryRows, nextSticky } = require('../library.cjs');
  const { NoteStore } = require('../store.cjs');
  const { WorkspaceStore } = require('../workspace-store.cjs');
  const dir = mkTmp('n2');
  try {
    const store = new NoteStore(dir);
    const ws = new WorkspaceStore(store);
    const board = ws.createBoard({name:'Work'});
    const folder = store.create('rich','# Brief');
    ws.attachNoteToBoard(folder.id, board.id);
    const root = ws.createPage({title:'Writing'}).note;
    const page = ws.createPage({parentId:root.id,title:'Draft'}).note;
    const quick = store.create('rich','# Call');
    const rows = () => libraryRows(store.list(), ws.data);
    const pathOf = id => rows().find(n => n.id === id).notePath;
    assert.equal(pathOf(folder.id), 'Notes / Work / Brief');
    assert.equal(pathOf(page.id), 'Notes / Writing / Draft');
    assert.equal(pathOf(quick.id), '');
    assert.equal(nextSticky(rows()).id, quick.id);
    assert.equal(nextSticky(rows(), new Set([quick.id])), null);
    ws.attachNoteToPages(quick.id, page.id);
    assert.equal(pathOf(quick.id), 'Notes / Writing / Draft / Call');
    assert.equal(nextSticky(rows()), null);
    store.update(page.id, {archived:true});
    assert.equal(nextSticky(rows()), null);
    assert.equal(ws.snapshot().unassignedNotes.length, 0);
    store.update(page.id,{archived:false});
    ws.attachNoteToPages(page.id,null);
    assert.equal(pathOf(quick.id), 'Notes / Draft / Call');
    ws.attachNoteToBoard(quick.id,board.id);
    assert.equal(pathOf(quick.id), 'Notes / Draft / Call');
    assert.equal(rows().filter(n => n.id === quick.id).length, 1);
    assert.equal(libraryRows([{id:'old',title:'Legacy',folder:'Archive'}],{})[0].notePath,'Notes / Archive / Legacy');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

// =========================================================================
// N1: Preserve Desktop 1.22.2 toolbar; Mobile PWA gets #insertImage; README synced
// =========================================================================
test('N1: Desktop keeps 1.22.2 toolbar without #insertImage, Mobile PWA injects #insertImage, README is accurate', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'mobile-dist/index.html'), 'utf8');
  const pagesHtml = fs.readFileSync(path.join(ROOT, 'gh-pages-dist/index.html'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

  assert.equal(indexHtml.includes('id="insertImage"'), false, 'Desktop sticky keeps 1.22.2 toolbar design');
  assert.equal(mobileHtml.includes('id="insertImage"'), true, 'Mobile build includes #insertImage');
  assert.equal(pagesHtml.includes('id="insertImage"'), true, 'GitHub Pages build includes #insertImage');
  assert.equal(mobileHtml.includes('data-format="indent"'), true);
  assert.equal(mobileHtml.includes('id="maximize"'), false);
  assert.equal(readme.includes('or use the toolbar image button'), false, 'English README updated');
  assert.equal(readme.includes('或点击工具栏图片按钮'), false, 'Chinese README updated');
});

// =========================================================================
// N3: Refer To-do checkbox updates badge & .checked immediately even while focused
// =========================================================================
test('N3: ReferCanvas saveTodoItems updates badge and .checked while checkbox holds focus, and setData only guards text inputs', async () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="referView"><div id="referViewport"><div id="referWorld"></div>
    <svg id="referLinesSvg"></svg><svg id="referGuidesSvg"></svg><div id="referMarquee"></div></div>
    <aside id="referDock"></aside><span id="referStatus"></span><span id="referZoomLabel"></span>
    <div id="referContextMenu"></div><div id="referLightbox"></div></div>
  </body>`, { url: 'http://localhost/' });
  const prev = { window: globalThis.window, document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  try {
    const { ReferCanvas } = await import(new URL('../src/refer-canvas.js', import.meta.url));
    const doc = dom.window.document;
    let board = {
      id: 'rb-1', name: 'Ref',
      cards: {
        c1: {
          id: 'c1', type: 'todo', x: 20, y: 20, w: 260, z: 1, title: 'Tasks',
          items: [{ id: 't1', text: 'Task A', done: false }, { id: 't2', text: 'Task B', done: false }],
        },
      },
      lines: {},
    };
    let canvas;
    canvas = new ReferCanvas({
      rootEl: doc.getElementById('referView'), viewportEl: doc.getElementById('referViewport'),
      worldEl: doc.getElementById('referWorld'), linesSvgEl: doc.getElementById('referLinesSvg'),
      guidesSvgEl: doc.getElementById('referGuidesSvg'), marqueeEl: doc.getElementById('referMarquee'),
      dockEl: doc.getElementById('referDock'), statusEl: doc.getElementById('referStatus'),
      zoomLabelEl: doc.getElementById('referZoomLabel'), contextMenuEl: doc.getElementById('referContextMenu'),
      lightboxEl: doc.getElementById('referLightbox'),
      api: {
        referSaveDrafts: (_bid, patches) => {
          for (const [cid, patch] of Object.entries(patches)) board.cards[cid] = { ...board.cards[cid], ...patch };
          return { ok: true };
        },
      },
      onMutated: async () => { canvas.setData(structuredClone(board), [structuredClone(board)]); },
    });
    canvas.setData(structuredClone(board), [structuredClone(board)]);

    // Checkbox focused -> direct saveTodoItems updates badge & .checked immediately
    const cb = doc.querySelector('.referTodoRow input[type="checkbox"]');
    cb.focus();
    cb.checked = true;
    await canvas.saveTodoItems('c1', [{ id: 't1', text: 'Task A', done: true }, { id: 't2', text: 'Task B', done: false }]);
    assert.equal(doc.querySelector('.referTodoBadge').textContent, '1/2');
    assert.equal(doc.querySelector('.referTodoRow').classList.contains('checked'), true);

    // Complete all -> shows checkmark & .done
    await canvas.saveTodoItems('c1', [{ id: 't1', text: 'Task A', done: true }, { id: 't2', text: 'Task B', done: true }]);
    assert.equal(doc.querySelector('.referTodoBadge').textContent, '✓');
    assert.equal(doc.querySelector('.referTodoBadge').classList.contains('done'), true);

    // Focused text input is still protected from setData clobbering
    const txt = doc.querySelector('.referTodoInput');
    txt.focus();
    txt.value = 'Unsaved typing';
    canvas.setData(structuredClone(board), [structuredClone(board)]);
    assert.equal(doc.querySelector('.referTodoInput').value, 'Unsaved typing');
  } finally {
    Object.assign(globalThis, prev);
    dom.window.close();
  }
});

// =========================================================================
// N4: Manual Check for updates surfaces .error instead of swallowing it
// =========================================================================
test('N4: AutoUpdater error surfaces real message and renderer checks result.error & non-installable available', async () => {
  const { AutoUpdater } = require(path.join(ROOT, 'updater.cjs'));
  const dir = mkTmp('n4');
  try {
    const updater = new AutoUpdater({
      currentVersion: '1.23.1', runtimeDir: dir, installDir: dir, isPackaged: true,
      fetchImpl: async () => { throw new Error('Network offline'); },
    });
    const result = await updater.check({ manual: true });
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'Network offline');

    const rendererSrc = fs.readFileSync(path.join(ROOT, 'src/renderer.js'), 'utf8');
    assert.ok(rendererSrc.includes("else if (result.status === 'error')"), 'renderer handles status === error');
    assert.ok(rendererSrc.includes('result.error || result.message'), 'renderer reads result.error first');
    assert.ok(rendererSrc.includes("result.status === 'available' && result.canInstall"), 'renderer distinguishes non-installable available');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// N5: Deleting default/only folder "Board" does not resurrect "Board"
// =========================================================================
test('N5: Deleting the only/default board leaves 0 active boards and keeps notes intact', () => {
  const { NoteStore } = require(path.join(ROOT, 'store.cjs'));
  const { WorkspaceStore } = require(path.join(ROOT, 'workspace-store.cjs'));
  const dir = mkTmp('n5');
  try {
    const store = new NoteStore(dir);
    const ws = new WorkspaceStore(store);
    assert.deepEqual(ws.activeBoards().map(b => b.name), ['Board']);
    const n = store.create('rich', '# Keep\nbody', { folder: 'Board' });
    ws.attachNoteToBoard(n.id, ws.activeBoards()[0].id);

    ws.changeFolder('Board', null);
    assert.deepEqual(ws.activeBoards(), [], 'Board stays deleted and does not resurrect');
    assert.equal(store.read(n.id).folder || '', '');
    assert.ok(store.read(n.id).content.includes('body'));

    // Reload from disk: still 0 boards
    const ws2 = new WorkspaceStore(store);
    assert.deepEqual(ws2.activeBoards(), [], '0 boards persists across reload');

    const wsJs = fs.readFileSync(path.join(ROOT, 'src/workspace.js'), 'utf8');
    assert.ok(wsJs.includes("No boards yet"), 'Desktop workspace renders empty boards state');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// N6: Mobile hides #folderBar, #titleFolderMenu, #cardMenu on Board/Calendar tabs
// =========================================================================
test('N6: web/mobile.css and src/mobile-views.js hide folderBar and popovers on non-notes tabs', () => {
  const mobileCss = fs.readFileSync(path.join(ROOT, 'web/mobile.css'), 'utf8');
  const mvJs = fs.readFileSync(path.join(ROOT, 'src/mobile-views.js'), 'utf8');
  assert.ok(mobileCss.includes('.mobile-app[data-mobile-tab="board"] #folderBar'));
  assert.ok(mobileCss.includes('.mobile-app[data-mobile-tab="calendar"] #folderBar'));
  assert.ok(mobileCss.includes('.mobile-app[data-mobile-tab="board"] #titleFolderMenu'));
  assert.ok(mobileCss.includes('.mobile-app[data-mobile-tab="calendar"] #cardMenu'));
  const openTabFn = mvJs.slice(mvJs.indexOf('function openTab('), mvJs.indexOf('function openTab(') + 700);
  assert.ok(openTabFn.includes("$('titleFolderMenu')"));
  assert.ok(openTabFn.includes("$('cardMenu')"));
});

// =========================================================================
// N7: Case-insensitive folder matching prevents ghost duplicate chips
// =========================================================================
test('N7: ensureBoardForFolder matches case-insensitively before store.createFolder and deduplicates listUnifiedFolders', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.cjs'), 'utf8');
  const ensureBlock = mainSrc.slice(mainSrc.indexOf('const ensureBoardForFolder ='), mainSrc.indexOf('const resolveNoteBoard ='));
  assert.ok(ensureBlock.indexOf('findBoardByName(clean)') < ensureBlock.indexOf('store.createFolder'), 'checks existing board before store.createFolder');
  assert.ok(ensureBlock.includes('store.createFolder(existingBoard.name)'), 'reuses canonical board name');
  const unifiedBlock = mainSrc.slice(mainSrc.indexOf('const listUnifiedFolders ='), mainSrc.indexOf('const syncFolderToBoard ='));
  assert.ok(unifiedBlock.includes('seenLower'), 'listUnifiedFolders deduplicates case-insensitively');
});

// =========================================================================
// N8: Mobile Refer full management & Sub-board title sync
// =========================================================================
test('N8: Mobile Refer supports board deletion, line edit/style/delete, task delete, tint clear, and Sub-board title sync', async () => {
  const mrJs = fs.readFileSync(path.join(ROOT, 'src/mobile-refer.js'), 'utf8');
  assert.ok(mrJs.includes('workspace.deleteReferBoard('), 'mobile Refer can delete boards (including conflict boards)');
  assert.ok(mrJs.includes('workspace.updateReferLine('), 'mobile Refer can update line label/style');
  assert.ok(mrJs.includes('workspace.deleteReferLine('), 'mobile Refer can delete lines');
  assert.ok(mrJs.includes("['delete','Delete task']"), 'mobile Refer can delete tasks');
  assert.ok(mrJs.includes("['clear', 'Clear color']"), 'mobile Refer can clear card tint');
  assert.ok(mrJs.includes("c.type === 'board' && f === 'title' && c.targetBoardId"), 'Sub-board rename syncs target board name');

  // Verify data model operations on BrowserWorkspace
  const mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
  const { BrowserStore } = await import(new URL('../src/browser-store.js', import.meta.url));
  const { BrowserWorkspace } = await import(new URL('../src/browser-workspace.js', import.meta.url));
  const bs = new BrowserStore(storage);
  const bw = new BrowserWorkspace(storage, bs);
  const root = bw.createReferBoard({ name: 'Root' });
  const conflict = bw.createReferBoard({ name: 'Root (conflict)' });
  bw.deleteReferBoard(conflict.id);
  assert.equal(bw.activeReferBoards().some(b => b.id === conflict.id), false);

  const c1 = bw.createReferCard(root.id, { type: 'note', title: 'A', tint: '#f3d58d' });
  const c2 = bw.createReferCard(root.id, { type: 'board', title: 'Old Sub' });
  const line = bw.createReferLine(root.id, { fromId: c1.id, toId: c2.id, label: 'init', style: 'solid' });
  bw.updateReferLine(root.id, line.id, { label: '', style: 'dashed' });
  assert.equal(bw.requireReferBoard(root.id).lines[line.id].style, 'dashed');
  assert.equal(bw.requireReferBoard(root.id).lines[line.id].label, '');
  bw.deleteReferLine(root.id, line.id);
  assert.equal(bw.requireReferBoard(root.id).lines[line.id], undefined);
  bw.updateReferCards(root.id, { [c1.id]: { tint: '' } });
  assert.equal(bw.requireReferBoard(root.id).cards[c1.id].tint || '', '');
});

// =========================================================================
// N9: Mobile Board search, Select option editing, Pages management, Share auto-pull
// =========================================================================
test('N9: Mobile Board search covers columns & option labels, Select allows adding options, Pages supports remove/delete, Share tracks contentHash', async () => {
  const mvJs = fs.readFileSync(path.join(ROOT, 'src/mobile-views.js'), 'utf8');
  const beJs = fs.readFileSync(path.join(ROOT, 'src/browser-entry.js'), 'utf8');

  assert.ok(mvJs.includes('cardMatchesFilter(item, col.name)'), 'Mobile board search checks column & visible properties');
  assert.ok(mvJs.includes('workspace.removeFromPages(page.noteId)'), 'Mobile Pages supports removing page');
  assert.ok(mvJs.includes('window.notes.delete(page.noteId)'), 'Mobile Pages supports deleting page');
  const selectBranch = mvJs.slice(mvJs.indexOf("if (prop.type === 'select')"), mvJs.indexOf("} else if (prop.type === 'multi_select')"));
  assert.ok(selectBranch.includes('workspace.addPropertyOption('), 'Mobile Select property has add option button');
  assert.ok(mvJs.includes("if (type === 'select')"), 'Mobile addProp prompts optional Select options');
  assert.ok(beJs.includes('base.contentHash && base.contentHash === localHash'), 'Mobile shareGet auto-pulls clean single-side update');
});

// =========================================================================
// N10: Source live title, narrow titlebar safety, #movePageBtn pillBtn, offline SW fonts
// =========================================================================
test('N10: Source mode syncs live title, titlebar handles narrow widths, #movePageBtn has pillBtn, SW caches bundled fonts', () => {
  const renJs = fs.readFileSync(path.join(ROOT, 'src/renderer.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const wsHtml = fs.readFileSync(path.join(ROOT, 'workspace.html'), 'utf8');
  const swJs = fs.readFileSync(path.join(ROOT, 'web/sw.js'), 'utf8');
  const pagesSw = fs.readFileSync(path.join(ROOT, 'gh-pages-dist/sw.js'), 'utf8');

  assert.ok(renJs.includes('function sourceTitle(raw)'), 'renderer extracts live title in Source mode');
  assert.ok(css.includes('.titlebar{height:40px;min-height:40px;overflow:hidden;'), 'titlebar prevents horizontal overflow');
  assert.ok(css.includes('clamp(72px,28vw,156px)'), 'titleFolder shrinks smoothly on narrow windows');
  assert.ok(wsHtml.includes('<button id="movePageBtn" class="pillBtn"'), '#movePageBtn uses pillBtn styling');
  for (const font of ['GeistMono-Variable.ttf', 'InterVariable.ttf', 'Sk-Modernist-Bold.otf', 'Sk-Modernist-Mono.otf', 'Sk-Modernist-Regular.otf']) {
    assert.ok(swJs.includes(font), `web/sw.js caches ${font}`);
    assert.ok(pagesSw.includes(font), `gh-pages-dist/sw.js caches ${font}`);
  }
});

test('conflict grouping requires a live original and the same heading, never hides a separately filed page', () => {
  const { libraryRows, nextSticky } = require('../library.cjs');
  const row = (id, conflictOf, title='Draft') => ({ id, conflictOf, title, searchText:'# '+title+'\n\n'+id });
  const orig=row('a'), one=row('b','a'), two=row('c','b'), other=row('d'), renamed=row('e','a','Other');
  const data={items:{a:{boardId:'work'}},boards:{work:{name:'Work'}}};
  const rows=libraryRows([two,one,orig,other,renamed],data);
  assert.deepEqual(rows.map(n=>n.id),['a','d','e']);
  assert.deepEqual(rows[0].versions.map(n=>n.id),['c','b']);
  assert.equal(nextSticky(rows).id,'d');
  assert.equal(rows[0].notePath,'Notes / Work / Draft');
  assert.equal(libraryRows([one],data).length,1);
  assert.equal(libraryRows([{...orig,archived:true},one],data).length,2);
  assert.equal(libraryRows([{...orig,conflictOf:'b'},one],data).length,2);
  assert.equal(libraryRows([{...orig,searchText:'No heading'},one],data).length,2);
  assert.equal(libraryRows([orig,{...one,folder:'Separate'}],data).length,2);
  data.items.b={isPage:true};
  assert.equal(libraryRows([orig,one],data).length,2);
  assert.ok(!orig.versions);
});
