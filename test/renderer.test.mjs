import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
for (const mode of ['source','rich']) test('bundled renderer opens '+mode+' notes in the instant editor', async () => {
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError',e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html','utf8'),{runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost',virtualConsole:vc});
  const w=dom.window;
  w.Range.prototype.getClientRects=()=>[];
  w.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0,width:0,height:0});
  w.notes={load:async()=>({id:'test',mode,color:'sage',content:'# 测试\n\n1. 第一\n2. 第二',pinned:false}),save:()=>({ok:true})};
  w.eval(fs.readFileSync('dist/renderer.js','utf8'));
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(w.document.getElementById('status').textContent,'Saved locally');
  assert.ok(w.document.querySelector('.tiptap[contenteditable=true]'));
  assert.equal(w.document.querySelector('.tiptap h1').textContent,'测试');
  assert.deepEqual(errors,[]);
  w.close();
});
test('popover opens and animates closed before hiding', async () => {
  const dom = new JSDOM(fs.readFileSync('index.html','utf8'),{runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost'});
  const w=dom.window, menu=w.document.getElementById('menu'), more=w.document.getElementById('more');
  w.notes={load:async()=>({id:'test',mode:'source',tone:18,content:'',pinned:false}),save:()=>({ok:true})};
  w.eval(fs.readFileSync('dist/renderer.js','utf8'));
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(w.document.querySelector('[data-tone="18"]').getAttribute('aria-pressed'),'true');
  assert.equal(w.document.getElementById('toneValue').textContent,'18%');
  more.click(); await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(menu.hidden,false);
  more.click(); await new Promise(resolve=>setTimeout(resolve,0));
  assert.ok(menu.classList.contains('leaving'));
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(menu.hidden,true); assert.ok(!menu.classList.contains('leaving'));
  w.close();
});
test('notes with tables open read-only so the file is not rewritten', async () => {
  let saves=0;
  const dom = new JSDOM(fs.readFileSync('index.html','utf8'),{runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost'});
  const w=dom.window;
  w.notes={load:async()=>({id:'test',mode:'source',color:'sage',content:'| a | b |\n|---|---|\n| 1 | 2 |',pinned:false}),save:()=>{saves++;return{ok:true};}};
  w.eval(fs.readFileSync('dist/renderer.js','utf8'));
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(w.document.querySelector('.tiptap[contenteditable=false]'));
  assert.ok(w.document.querySelector('[data-format=heading]').disabled);
  w.dispatchEvent(new w.Event('blur'));
  assert.equal(saves,0);
  w.close();
});
test('light/dark button and Ctrl+Shift+L flip the note and save the tone', async () => {
  const metas=[];
  const w = new JSDOM(fs.readFileSync('index.html','utf8'),{runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost'}).window;
  w.Range.prototype.getClientRects=()=>[];
  w.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0,width:0,height:0});
  w.notes={load:async()=>({id:'test',mode:'rich',tone:18,content:'# Hi',pinned:false}),save:()=>({ok:true}),meta:async p=>{metas.push(p);return p;}};
  w.eval(fs.readFileSync('dist/renderer.js','utf8'));
  await new Promise(resolve=>setTimeout(resolve,50));
  const theme=w.document.getElementById('theme'), body=w.document.body;
  assert.equal(theme.getAttribute('aria-pressed'),'false');
  theme.click(); await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(body.style.colorScheme,'dark'); assert.equal(theme.getAttribute('aria-pressed'),'true');
  assert.equal(w.document.getElementById('toneValue').textContent,'82%');
  w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'L',ctrlKey:true,shiftKey:true,bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(body.style.colorScheme,'light');
  assert.equal(JSON.stringify(metas),'[{"tone":82},{"tone":18}]');
  w.close();
});
test('dark tones switch the whole window to light ink', async () => {
  const metas=[];
  const dom = new JSDOM(fs.readFileSync('index.html','utf8'),{runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost'});
  const w=dom.window;
  w.Range.prototype.getClientRects=()=>[];
  w.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0,width:0,height:0});
  w.notes={load:async()=>({id:'test',mode:'rich',content:'# Hi',pinned:false}),save:()=>({ok:true}),meta:async p=>{metas.push(p);return p;}};
  w.eval(fs.readFileSync('dist/renderer.js','utf8'));
  await new Promise(resolve=>setTimeout(resolve,50));
  const body=w.document.body;
  assert.equal(body.style.getPropertyValue('--paper'),'hsl(0 0% 100%)');
  w.document.querySelector('[data-tone="100"]').click();
  assert.equal(body.style.getPropertyValue('--paper'),'hsl(0 0% 0%)');
  assert.equal(body.style.getPropertyValue('--ink'),'#f2f2f2');
  assert.equal(body.style.colorScheme,'dark');
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(JSON.stringify(metas),'[{"tone":100}]');
  w.close();
});
test('All notes card right-click menu deletes and archives notes, and ⋯ menu deletes the current note', async () => {
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  const items = [
    { id: '11111111-1111-1111-1111-111111111111', tone: 100, mode: 'rich', pinned: false, updated: 3, title: 'Current', preview: 'First', content: '# Current\n\nFirst', revision: 'r1' },
    { id: '22222222-2222-2222-2222-222222222222', tone: 0, mode: 'rich', pinned: false, updated: 2, title: 'Second', preview: 'Other', content: '# Second\n\nOther', revision: 'r2' },
    { id: '33333333-3333-3333-3333-333333333333', tone: 18, mode: 'rich', pinned: false, updated: 1, title: 'Third', preview: 'Keep', content: '# Third\n\nKeep', revision: 'r3' },
  ];
  w.confirm = () => true;
  let activeId = items[0].id, saves = 0;
  const deleted = [], archived = [], opened = [], switched = [];
  w.notes = {
    load: async () => items.find(n => n.id === activeId),
    list: async () => items.map(({ content, revision, ...meta }) => meta),
    save: () => { saves++; return { ok: true }; },
    open: async id => { opened.push(id); },
    switch: async id => { switched.push(id); activeId = id; return items.find(n => n.id === id); },
    archive: async (id, flag = true) => {
      archived.push([id, flag]);
      const target = items.find(n => n.id === id);
      if (target) target.archived = flag;
      return { id, archived: flag, next: null };
    },
    delete: async id => {
      deleted.push(id);
      const idx = items.findIndex(n => n.id === id);
      if (idx >= 0) items.splice(idx, 1);
      let next = null;
      if (id === activeId) {
        const candidate = items.find(n => !n.archived) || { id: '44444444-4444-4444-4444-444444444444', tone: 100, mode: 'rich', pinned: false, updated: 4, title: 'Untitled', preview: '', content: '', revision: 'r4' };
        if (!items.includes(candidate)) items.unshift(candidate);
        activeId = candidate.id;
        next = candidate;
      }
      return { id, trashed: true, next };
    },
  };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  const tick = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
  await tick(70);

  d.getElementById('library').click(); await tick(40);
  assert.equal(d.getElementById('drawer').hidden, false);
  assert.equal(d.querySelectorAll('.noteCard').length, 3);

  // Right-click second card -> Escape closes only the context menu, keeping the drawer open.
  let cards = [...d.querySelectorAll('.noteCard')];
  cards[1].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }));
  await tick(10);
  const cardMenu = d.getElementById('cardMenu');
  assert.equal(cardMenu.hidden, false);
  assert.ok(cards[1].classList.contains('menu-target'));
  assert.deepEqual([...cardMenu.querySelectorAll('button')].map(b => b.id), ['cardOpenWindow', 'cardMoveFolder', 'cardArchive', 'cardDelete']);
  assert.equal(d.getElementById('cardOpenWindow').hidden, false);
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tick(260);
  assert.equal(cardMenu.hidden, true);
  assert.equal(d.getElementById('drawer').hidden, false, 'first Escape closes only the card context menu');

  // Right-click second card -> Open in new window calls api.open without switching current note.
  cards[1].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }));
  await tick(10);
  d.getElementById('cardOpenWindow').click();
  await tick(260);
  assert.deepEqual(opened, ['22222222-2222-2222-2222-222222222222']);
  assert.deepEqual(switched, []);
  assert.equal(d.getElementById('docTitle').value, 'Current');
  assert.equal(d.getElementById('drawer').hidden, true);

  // Reopen drawer -> Ctrl+click and middle-click open in a new window too.
  d.getElementById('library').click(); await tick(40);
  cards = [...d.querySelectorAll('.noteCard')];
  cards[2].dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
  await tick(260);
  assert.equal(opened.at(-1), '33333333-3333-3333-3333-333333333333');
  assert.deepEqual(switched, []);
  d.getElementById('library').click(); await tick(40);
  cards = [...d.querySelectorAll('.noteCard')];
  cards[1].dispatchEvent(new w.MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
  await tick(260);
  assert.equal(opened.at(-1), '22222222-2222-2222-2222-222222222222');
  assert.deepEqual(switched, []);

  // Reopen drawer -> Right-click second card -> Delete removes it and keeps drawer open on the current note.
  d.getElementById('library').click(); await tick(40);
  cards = [...d.querySelectorAll('.noteCard')];
  cards[1].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 180 }));
  await tick(10);
  d.getElementById('cardDelete').click();
  await tick(60);
  assert.deepEqual(deleted, ['22222222-2222-2222-2222-222222222222']);
  assert.equal(d.getElementById('drawer').hidden, false);
  assert.equal(d.querySelectorAll('.noteCard').length, 2);
  assert.equal(d.getElementById('status').textContent, 'Moved to Recycle Bin');

  // Right-click current card -> Open is hidden; Delete switches to the next note without saving dirty text.
  const heading = d.querySelector('.tiptap h1');
  heading.textContent = 'Unsaved before delete';
  heading.dispatchEvent(new w.InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Unsaved before delete' }));
  await tick(20);
  cards = [...d.querySelectorAll('.noteCard')];
  cards[0].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
  await tick(10);
  assert.equal(d.getElementById('cardOpenWindow').hidden, true, 'Open in new window is hidden for the current active note');
  const savesBefore = saves;
  d.getElementById('cardDelete').click();
  w.dispatchEvent(new w.Event('blur'));
  await tick(60);
  assert.equal(saves, savesBefore + 1, 'save the latest edits exactly once before recycling the note');
  assert.equal(d.getElementById('docTitle').value, 'Third');
  assert.equal(d.querySelectorAll('.noteCard').length, 1);

  // Close drawer, open ⋯ menu, click Delete this note -> switches to fresh note.
  d.getElementById('drawerClose').click(); await tick(260);
  d.getElementById('more').click(); await tick(20);
  d.getElementById('deleteNote').click(); await tick(60);
  assert.equal(deleted.at(-1), '33333333-3333-3333-3333-333333333333');
  assert.equal(d.getElementById('docTitle').value, '');
  assert.equal(d.getElementById('status').textContent, 'Moved to Recycle Bin');

  // Right-click card -> Archive archives it via card menu.
  d.getElementById('library').click(); await tick(40);
  cards = [...d.querySelectorAll('.noteCard')];
  cards[0].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 100 }));
  await tick(10);
  d.getElementById('cardArchive').click(); await tick(40);
  assert.equal(archived.length, 1);
  assert.equal(archived[0][1], true);

  assert.deepEqual(errors, []);
  w.close();
});
test('pasting, dropping and picking images inserts standard Markdown images and renders note-asset://', async () => {
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  const savedMd = [], savedImages = [];
  let seq = 0;
  w.notes = {
    load: async () => ({ id: 'img-note', mode: 'rich', tone: 100, content: '# 图文\n\n第一行', pinned: false, revision: 'r1' }),
    save: md => { savedMd.push(md); return { ok: true, id: 'img-note', revision: 'r' + (savedMd.length + 1) }; },
    saveImage: async payload => {
      savedImages.push(payload);
      return { src: `assets/00000000-0000-4000-8000-00000000000${++seq}.png` };
    },
    pickImage: async () => [{ src: 'assets/00000000-0000-4000-8000-000000000099.png', alt: '' }],
  };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  const tick = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
  await tick(70);

  // 1. Redundant toolbar insertImage button stays removed (images enter via drop or paste)
  assert.equal(d.getElementById('insertImage'), null);

  // 2. Drop an image file onto #editorArea
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const fakeFile = { name: 'shot.png', type: 'image/png', arrayBuffer: async () => pngBytes.buffer };
  const dropEv = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(dropEv, 'dataTransfer', { value: { files: [fakeFile], items: [], types: ['Files'] } });
  d.getElementById('editorArea').dispatchEvent(dropEv);
  await tick(60);
  assert.equal(savedImages.length, 1);
  assert.equal(savedImages[0].name, 'shot.png');
  let imgs = [...d.querySelectorAll('img.note-image')];
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].getAttribute('data-md-src'), 'assets/00000000-0000-4000-8000-000000000001.png');

  // 3. Paste a screenshot into .tiptap via clipboardData.items
  const pasteFile = { name: '', type: 'image/png', arrayBuffer: async () => pngBytes.buffer };
  const pasteEv = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(pasteEv, 'clipboardData', {
    value: { files: [], items: [{ kind: 'file', type: 'image/png', getAsFile: () => pasteFile }] },
  });
  d.querySelector('.tiptap').dispatchEvent(pasteEv);
  await tick(60);
  assert.equal(savedImages.length, 2);
  imgs = [...d.querySelectorAll('img.note-image')];
  assert.equal(imgs.length, 2);
  assert.equal(imgs[1].getAttribute('data-md-src'), 'assets/00000000-0000-4000-8000-000000000002.png');

  // Flush and verify standard Markdown image syntax is saved
  w.dispatchEvent(new w.Event('blur'));
  assert.ok(savedMd.length >= 1);
  assert.match(savedMd.at(-1), /!\[\]\(assets\/00000000-0000-4000-8000-000000000001\.png\)/);
  assert.match(savedMd.at(-1), /!\[\]\(assets\/00000000-0000-4000-8000-000000000002\.png\)/);

  assert.deepEqual(errors, []);
  w.close();
});
test('pasting or dropping an image exposed in both files and items inserts it only once', async () => {
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  const savedImages = [];
  let seq = 0;
  w.notes = {
    load: async () => ({ id: 'dedupe-note', mode: 'rich', tone: 100, content: '# 去重\n\n正文', pinned: false, revision: 'r1' }),
    save: () => ({ ok: true, id: 'dedupe-note', revision: 'r2' }),
    saveImage: async payload => {
      savedImages.push(payload);
      return { src: `assets/11111111-1111-4000-8000-00000000000${++seq}.png` };
    },
  };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  const tick = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
  await tick(70);

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeFile = (name, size = 8, lastModified = 1700000000000) => ({
    name, size, type: 'image/png', lastModified, arrayBuffer: async () => pngBytes.buffer,
  });

  // 1. Chromium/Electron paste: both clipboardData.files and clipboardData.items expose distinct File wrappers for the same image
  const pasteEv = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(pasteEv, 'clipboardData', {
    value: {
      files: [makeFile('image.png')],
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => makeFile('image.png') }],
      getData: () => '',
    },
  });
  d.querySelector('.tiptap').dispatchEvent(pasteEv);
  await tick(60);
  assert.equal(savedImages.length, 1, 'paste must save only one image');
  assert.equal(d.querySelectorAll('img.note-image').length, 1, 'paste must insert only one image node');

  // 2. Chromium/Electron drop: both dataTransfer.files and dataTransfer.items expose distinct File wrappers for the same dropped image
  const dropEv = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(dropEv, 'dataTransfer', {
    value: {
      files: [makeFile('drop.png', 16)],
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => makeFile('drop.png', 16) }],
      types: ['Files'],
    },
  });
  d.getElementById('editorArea').dispatchEvent(dropEv);
  await tick(60);
  assert.equal(savedImages.length, 2, 'drop must save only one additional image');
  assert.equal(d.querySelectorAll('img.note-image').length, 2, 'drop must insert only one additional image node');

  // 3. Dropping two distinct images keeps both
  const multiDropEv = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(multiDropEv, 'dataTransfer', {
    value: {
      files: [makeFile('a.png', 24), makeFile('b.png', 32)],
      items: [
        { kind: 'file', type: 'image/png', getAsFile: () => makeFile('a.png', 24) },
        { kind: 'file', type: 'image/png', getAsFile: () => makeFile('b.png', 32) },
      ],
      types: ['Files'],
    },
  });
  d.getElementById('editorArea').dispatchEvent(multiDropEv);
  await tick(60);
  assert.equal(savedImages.length, 4, 'dropping two distinct images saves both once each');
  assert.equal(d.querySelectorAll('img.note-image').length, 4, 'dropping two distinct images inserts both once each');

  assert.deepEqual(errors, []);
  w.close();
});

test('clicking a link in an editable note opens it externally, while Alt+Click lets you edit without opening', async () => {
  const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  const openedUrls = [];
  w.notes = {
    load: async () => ({ id: 'link-note', mode: 'rich', tone: 100, content: '# Links\n\nCheck [Figma Config](https://config.figma.com/) now.', pinned: false, revision: 'r1' }),
    meta: async () => ({}),
    list: async () => [],
    save: () => ({ revision: 'r2' }),
    onChanged: () => () => {},
    external: async url => { openedUrls.push(url); },
  };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await tick(40);
  const anchor = d.querySelector('.tiptap a');
  assert.ok(anchor, 'rendered markdown link anchor');

  anchor.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
  await tick(10);
  assert.deepEqual(openedUrls, [], 'Alt+Click should not open external browser');

  anchor.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  await tick(10);
  assert.deepEqual(openedUrls, ['https://config.figma.com/'], 'plain click should open external browser');

  assert.deepEqual(errors, []);
  w.close();
});

test('maximize button toggles expanded icon state and folder bar switches pages in the same folder', async () => {
  const tick = (ms = 25) => new Promise(r => setTimeout(r, ms));
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });

  let expanded = false;
  let windowStateCb = null;
  const pages = [
    { id: 'p1', title: 'Page One', folder: '设计调研', created: 1000, updated: 2000, archived: false, content: '# Page One\n\nAlpha' },
    { id: 'p2', title: 'Page Two', folder: '设计调研', created: 2000, updated: 3000, archived: false, content: '# Page Two\n\nBeta' },
  ];
  let current = pages[0];
  w.notes = {
    load: async () => ({ ...current, mode: 'rich', tone: 100, pinned: false, revision: 'r1' }),
    meta: async () => ({}),
    list: async () => pages.map(p => ({ ...p, preview: '' })),
    folders: async () => ['设计调研'],
    createFolder: async name => ['设计调研', name],
    switch: async id => { current = pages.find(p => p.id === id); return { ...current, mode: 'rich', tone: 100, pinned: false, revision: 'r2' }; },
    save: () => ({ ok: true, id: current.id, revision: 'r3' }),
    maximize: async () => { expanded = !expanded; windowStateCb?.({ expanded }); return { expanded }; },
    windowState: async () => ({ expanded }),
    onWindowState: cb => { windowStateCb = cb; return () => {}; },
    onChanged: () => () => {},
  };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await tick(60);

  const maxBtn = d.getElementById('maximize');
  assert.equal(maxBtn.classList.contains('is-expanded'), false);
  maxBtn.click();
  await tick(20);
  assert.equal(maxBtn.classList.contains('is-expanded'), true);
  assert.equal(maxBtn.getAttribute('aria-pressed'), 'true');
  maxBtn.click();
  await tick(20);
  assert.equal(maxBtn.classList.contains('is-expanded'), false);

  const folderBar = d.getElementById('folderBar');
  assert.equal(folderBar.hidden, false, 'folderBar must show for a note in a folder');
  const tabs = [...folderBar.querySelectorAll('.folderPageTab')];
  assert.deepEqual(tabs.map(t => t.textContent), ['Page One', 'Page Two']);
  assert.equal(tabs[0].classList.contains('active'), true);

  tabs[1].click();
  await tick(50);
  assert.equal(d.getElementById('docTitle').value, 'Page Two');
  assert.equal(d.querySelector('#folderBar .folderPageTab.active')?.dataset.pageId, 'p2');

  assert.deepEqual(errors, []);
  w.close();
});

test('titlebar #docTitle stays directly clickable and supports inline rename', () => {
  const css = fs.readFileSync('style.css', 'utf8');
  const rule = css.match(/#docTitle\{[^}]+\}/)?.[0] || '';
  assert.ok(rule.includes('-webkit-app-region:no-drag'), '#docTitle must not be an OS drag region');
  assert.ok(rule.includes('pointer-events:auto'), '#docTitle must accept pointer clicks');
  assert.ok(!rule.includes('pointer-events:none'), '#docTitle must never disable pointer events');
  assert.ok(rule.includes('cursor:text'), '#docTitle should show text cursor');
  const h1Rule = css.match(/\.prose h1\{[^}]+\}/)?.[0] || '';
  const h2Rule = css.match(/\.prose h2\{[^}]+\}/)?.[0] || '';
  assert.ok(!/border-(top|bottom)/.test(h1Rule), '.prose h1 must not draw decorative divider lines');
  assert.ok(!/border-(top|bottom)/.test(h2Rule), '.prose h2 must not draw decorative divider lines');
  const proseRule = css.match(/\.prose\{[^}]+\}/)?.[0] || '';
  const quoteRule = css.match(/\.prose blockquote\{[^}]+\}/)?.[0] || '';
  assert.ok(proseRule.includes('86%'), '.prose body text should use balanced 86% soft contrast to prevent dark-mode glare while keeping hierarchy');
  assert.ok(!proseRule.includes('var(--muted)'), '.prose body text must not drop to muted quote gray');
  assert.ok(quoteRule.includes('color:var(--muted)'), '.prose blockquote should remain clearly muted gray');
  const listCardRule = css.match(/#noteList\.list-view \.noteCard\{[^}]+\}/)?.[0] || '';
  const gridCardRule = css.match(/(?:^|\n)\.noteCard\{[^}]+\}/)?.[0] || '';
  assert.ok(listCardRule.includes('border-radius:0'), 'All notes list rows must have sharp 0px corners');
  assert.ok(gridCardRule.includes('border-radius:0'), 'All notes cards must have sharp 0px corners');
});

test('titlebar #titleFolder displays synced Board/Folder and switches or opens Board', async () => {
  const tick = (ms = 25) => new Promise(r => setTimeout(r, ms));
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });

  const boards = ['Triportal', 'Marketing'];
  const items = [
    { id: 'n1', title: 'Triportal 调研', folder: 'Triportal', boardId: 'board-triportal', boardName: 'Triportal', inWorkspace: true, created: 1000, updated: 2000, archived: false, content: '# Triportal 调研\n\nBody' },
    { id: 'n2', title: 'Triportal KV', folder: 'Triportal', boardId: 'board-triportal', boardName: 'Triportal', inWorkspace: true, created: 2000, updated: 3000, archived: false, content: '# Triportal KV\n\nKV' },
  ];
  let current = items[0];
  let openedWorkspaceTarget = null;
  w.notes = {
    load: async () => ({ ...current, mode: 'rich', tone: 100, pinned: false, revision: 'r1' }),
    meta: async (patch, id) => {
      const target = items.find(x => x.id === (id || current.id));
      if (target && 'folder' in patch) {
        const clean = String(patch.folder || '').trim();
        target.folder = clean;
        target.boardId = clean ? `board-${clean.toLowerCase()}` : null;
        target.boardName = clean;
        if (clean && !boards.includes(clean)) boards.push(clean);
      }
      return { ...target };
    },
    list: async () => items.map(p => ({ ...p, preview: '' })),
    folders: async () => [...boards],
    createFolder: async name => { if (!boards.includes(name)) boards.push(name); return [...boards]; },
    showWorkspace: async target => { openedWorkspaceTarget = target; },
    switch: async id => { current = items.find(p => p.id === id); return { ...current, mode: 'rich', tone: 100, pinned: false, revision: 'r2' }; },
    save: () => ({ ok: true, id: current.id, revision: 'r3' }),
    onChanged: () => () => {},
  };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await tick(60);

  const folderBtn = d.getElementById('titleFolder');
  const folderName = d.getElementById('titleFolderName');
  const folderSep = d.getElementById('titleFolderSep');
  assert.equal(folderName.textContent, 'Triportal', 'titlebar should display synced Board/Folder name');
  assert.equal(folderBtn.classList.contains('is-empty'), false);
  assert.equal(folderSep.hidden, false);

  // Clicking #titleFolder opens synced Board/Folder picker
  folderBtn.click();
  await tick(40);
  const menu = d.getElementById('titleFolderMenu');
  assert.equal(menu.hidden, false, 'titleFolderMenu should open');
  const openBoardBtn = [...menu.querySelectorAll('button')].find(b => b.textContent.includes('Open "Triportal" Board'));
  assert.ok(openBoardBtn, 'menu should include direct Open Board action');
  openBoardBtn.click();
  await tick(20);
  assert.deepEqual({ ...openedWorkspaceTarget }, { boardId: 'board-triportal', noteId: 'n1' });

  // Switch folder to Marketing via picker
  folderBtn.click();
  await tick(40);
  const mktBtn = [...menu.querySelectorAll('.tfmItem')].find(b => b.textContent.includes('Marketing'));
  assert.ok(mktBtn, 'synced Boards should appear in folder picker');
  mktBtn.click();
  await tick(40);
  assert.equal(d.getElementById('titleFolderName').textContent, 'Marketing');
  assert.equal(current.boardId, 'board-marketing');

  assert.deepEqual(errors, []);
  w.close();
});
