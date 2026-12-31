import { installSearch } from './global-search.js';
import { decide, inform, deletionError } from './decision.js';
import { Editor } from '@tiptap/core';
import { richExtensions, requiresSource, indentRich, outdentRich } from './editors.js';
import { clampTone, palette, flipTone } from './tone.js';
import { autoHeadingLevel, getFolds, setFolds, outlineKey } from './outline.js';
import { MindmapView } from './mindmap-view.js';
import QRCode from 'qrcode';
import { calendarUI } from './calendar.js';

const $ = id => document.getElementById(id);
let note, rich, content = '', cleanDoc = null, dirty = false, saveTimer, list = [], escapeTab = false, readOnly = false;
let editVersion = 0, syncing = false, syncAgain = false, applyingFile = false, unsubscribe, unsubscribeUpdate, unsubscribeWindowState, updateState = null;
let lastCompositionEndAt = 0, postCompositionSyncTimer = null;
let view = 'outline', mapFrame = 0, deletingId = null, cardMenuTarget = null;
let folders = [], activeFolderFilter = '', libraryKind = 'sticky';
function currentRow() {
  return list.find(n => n.id === note?.id) || list.find(n => n.versions?.some(v => v.id === note?.id));
}
function setLibraryKind(kind) {
  libraryKind = kind;
  activeFolderFilter = '';
  closeCardMenu();
  $('choosePath').hidden = $('newFolderForm').hidden = true;
  $('search').value = '';
  $('showArchived').checked = false;
  const filed = kind === 'notes';
  $('kindSticky').setAttribute('aria-pressed', String(!filed));
  $('kindNotes').setAttribute('aria-pressed', String(filed));
  $('libraryNew').textContent = filed ? '+ Note' : '+ Sticky';
  $('search').placeholder = filed ? 'Search notes and paths…' : 'Search sticky notes…';
  $('search').setAttribute('aria-label', $('search').placeholder);
  renderFolderFilters();
  drawList();
}
function pageOptions(select, exclude = null) {
  const byId = new Map(list.map(n => [n.id, n]));
  const eligible = n => {
    if (!n.isPage || n.archived) return false;
    const seen = new Set();
    while (n) {
      if (n.id === exclude || seen.has(n.id)) return false;
      seen.add(n.id);
      n = byId.get(n.parentId);
    }
    return true;
  };
  for (const n of list.filter(eligible).sort((a,b) => a.notePath.localeCompare(b.notePath))) {
    select.append(new Option(n.notePath, 'page:' + n.id));
  }
}
const api = window.notes;
let editingSource = false;
function switchSource(enabled) {
  if (!note || !rich || !prepareClose()) return;
  const field = $('noteSource');
  if (enabled) {
    if (view === 'mindmap') setView('outline');
    editingSource = true;
    field.value = content;
    rich.setEditable(false);
    updateChrome();
    field.focus();
  } else {
    editingSource = false;
    rich.destroy();
    $('rich').replaceChildren();
    mindmap = null;
    renderEditor(false);
  }
}

const refreshCalendar = calendarUI(api, () => note && { id: note.id, title: $('docTitle').value.trim() }, () => {
  dismiss($('menu'));
  return prepareClose();
});
const EASE_OUT = 'cubic-bezier(.2,.9,.25,1)';
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
function play(el, frames, options) { if (el?.animate && !reducedMotion()) el.animate(frames, options); }
// Resolves on the element's own animationend, with a timeout because reduced motion, hidden windows and jsdom may never fire it.
function afterAnimation(el, ms) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (done) return; done = true; el.removeEventListener('animationend', onEnd); resolve(); };
    const onEnd = e => { if (e.target === el) finish(); };
    el.addEventListener('animationend', onEnd);
    setTimeout(finish, reducedMotion() ? 0 : ms);
  });
}
const isOpen = el => !el.hidden && !el.classList.contains('leaving');
function reveal(el) { el.classList.remove('leaving'); el.hidden = false; }
async function dismiss(el) {
  if (!isOpen(el)) return;
  el.classList.add('leaving');
  await afterAnimation(el, 240);
  if (el.classList.contains('leaving')) { el.hidden = true; el.classList.remove('leaving'); }
}
function shake(el) { play(el, [0, -6, 5, -3, 2, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 360, easing: 'ease-out' }); }
function status(message, error = false) {
  const el = $('status');
  if (el.textContent !== message) play(el, [{ opacity: .35 }, { opacity: 1 }], { duration: 200, easing: EASE_OUT });
  el.textContent = message; el.classList.toggle('error', error);
}
function applyTone(el, tone) {
  const { dark, vars } = palette(tone);
  for (const [k, v] of Object.entries(vars)) el.style.setProperty('--' + k, v);
  el.style.colorScheme = dark ? 'dark' : 'light';
}
function setTone(tone) {
  note.tone = clampTone(tone);
  applyTone(document.body, note.tone);
  $('tone').value = note.tone; $('toneValue').textContent = note.tone + '%';
  document.querySelectorAll('[data-tone]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.tone) === note.tone)));
  const dark = palette(note.tone).dark, theme = $('theme');
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  theme.classList.toggle('isDark', dark); theme.setAttribute('aria-pressed', String(dark));
  theme.title = dark ? 'Light mode / Ctrl+Shift+L' : 'Dark mode / Ctrl+Shift+L'; theme.setAttribute('aria-label', dark ? 'Light mode' : 'Dark mode');
}
function toggleTheme() {
  if (!note) return;
  setTone(flipTone(note.tone)); saveTone(0);
  play($('theme').firstElementChild, [{ transform: 'rotate(-90deg) scale(.6)', opacity: .3 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: EASE_OUT });
}
let toneTimer, toneVersion = 0;
function saveTone(delay) {
  clearTimeout(toneTimer);
  const { id, tone } = note, version = ++toneVersion;
  toneTimer = setTimeout(async () => {
    try { await api.meta({ tone }, id); }
    catch (err) { report(err); }
    finally { if (version === toneVersion) toneTimer = null; }
  }, delay);
}
function changed(md) { content = md; cleanDoc = rich?.state.doc || null; dirty = true; editVersion++; status('Saving…'); clearTimeout(saveTimer); saveTimer = setTimeout(flush, 350); }
// `force` is for closing and leaving: an IME composition (sometimes stuck after the window loses focus) must not
// block the save, so the text as currently shown is saved instead of waiting for the composition to end.
function flush(force = false) {
  clearTimeout(saveTimer);
  if (deletingId && note && deletingId === note.id) return false;
  if (!editingSource && !readOnly && rich) {
    if (rich.view.composing) {
      if (!force) { saveTimer = setTimeout(flush, 350); return false; }
      const md = rich.getMarkdown();
      if (md !== content) { content = md; cleanDoc = rich.state.doc; dirty = true; editVersion++; }
    } else if (force && cleanDoc && !rich.state.doc.eq(cleanDoc)) {
      const md = rich.getMarkdown();
      if (md !== content) { content = md; cleanDoc = rich.state.doc; dirty = true; editVersion++; }
    }
  }
  if (!dirty) return true;
  const result = api.save(content, note.revision, note.id);
  if (result.ok) {
    dirty = false; editVersion++;
    note.id = result.id || note.id; note.revision = result.revision || note.revision;
    const cached = list.find(n => n.id === note.id);
    if (cached) {
      cached.title = $('docTitle').value.trim() || 'Untitled';
      cached.searchText = content;
    }
    if (result.conflict) {
      refreshCalendar();
      const copyId = note.id;
      status('External edit kept; your changes saved as a separate note');
      refreshList().then(() => {
        if (!dirty && note?.id === copyId && currentRow()?.versions?.some(v => v.id === copyId)) {
          status('Both edits kept. Open Versions on the original note.');
        }
      }).catch(report);
    } else status('Saved locally');
    return true;
  }
  status('Save failed: ' + result.error, true); return false;
}
const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
function extractImageFiles(dataTransfer) {
  if (!dataTransfer) return [];
  const isImageFile = file => !!file && ((file.type && file.type.startsWith('image/')) || IMAGE_FILE_RE.test(file.name || ''));
  const collect = list => {
    const out = [];
    const seen = new Set();
    const seenKeys = new Set();
    for (const file of list) {
      if (!isImageFile(file) || seen.has(file)) continue;
      const key = file.size > 0 ? `${file.path || ''}|${file.name || ''}|${file.size}|${file.type || ''}|${file.lastModified || 0}` : '';
      if (key && seenKeys.has(key)) continue;
      seen.add(file);
      if (key) seenKeys.add(key);
      out.push(file);
    }
    return out;
  };
  // Chromium/Electron exposes the same pasted or dropped image in both dataTransfer.files and
  // dataTransfer.items, and item.getAsFile() creates a fresh File wrapper each call. Reading both
  // lists inserts every image twice; prefer files when present and fall back to items otherwise.
  const fromFiles = collect(dataTransfer.files || []);
  if (fromFiles.length) return fromFiles;
  const itemFiles = [];
  for (const item of dataTransfer.items || []) {
    if (item?.kind === 'file') itemFiles.push(item.getAsFile?.());
  }
  return collect(itemFiles);
}
async function readFileBytes(file) {
  if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Could not read image'));
    reader.readAsArrayBuffer(file);
  });
}
function insertImageNodes(items, dropPos = null) {
  if (!rich || editingSource || readOnly || view === 'mindmap' || !items?.length) return;
  const nodes = items.map(it => ({ type: 'image', attrs: { src: it.src, alt: it.alt || '' } }));
  const { selection } = rich.state;
  const chain = rich.chain().focus();
  if (Number.isInteger(dropPos)) chain.insertContentAt(dropPos, nodes);
  else if (selection.node) chain.insertContentAt(selection.$to.pos, nodes);
  else chain.insertContent(nodes);
  chain.run();
  // Move the caret right after the inserted image(s) so typing or inserting another image never overwrites the previous one.
  const { $to } = rich.state.selection;
  const after = $to.nodeAfter;
  if (after?.isTextblock) {
    rich.commands.setTextSelection($to.pos + 1);
  } else {
    const pos = $to.pos;
    rich.chain().insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1).run();
  }
}
async function importImageFiles(files, dropPos = null) {
  if (!files?.length) return;
  if (!rich || editingSource || readOnly || view === 'mindmap') { shake($('editorArea')); return; }
  if (!api.saveImage) throw new Error('Image storage is unavailable');
  const target = rich;
  const saved = [];
  for (const file of files) {
    const bytes = await readFileBytes(file);
    const res = await api.saveImage({ bytes, mime: file.type || '', name: file.name || '' });
    if (res?.src) saved.push({ src: res.src, alt: '' });
  }
  if (rich !== target || view === 'mindmap') { status('Note changed. Insert the image again.', true); return; }
  if (saved.length) insertImageNodes(saved, dropPos);
}
function renderEditor(focus = true) {
  // The editor cannot round-trip tables, raw HTML or footnotes, so such notes are shown read-only to keep the file intact.
  readOnly = requiresSource(content);
  if (editingSource) $('noteSource').value = content;
  applyingFile = true;
  try {
    rich = new Editor({ element: $('rich'), extensions: richExtensions(), content, contentType: 'markdown', editable: !readOnly && !editingSource,
      editorProps: {
        attributes: { 'aria-label': 'Note', spellcheck: 'false' },
        handleDrop: (view, event, _slice, moved) => {
          if (moved) return false;
          const files = extractImageFiles(event.dataTransfer);
          if (!files.length) return false;
          event.preventDefault();
          $('editorArea').classList.remove('drop-active');
          const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
          importImageFiles(files, pos).catch(report);
          return true;
        },
      },
      onUpdate: ({ editor, transaction }) => { if (!applyingFile && transaction.docChanged) changed(editor.getMarkdown()); },
      onTransaction: ({ transaction }) => {
        if (transaction.docChanged) syncTitle();
        if (view === 'mindmap' && (transaction.docChanged || transaction.getMeta(outlineKey))) scheduleMap();
      },
    });
    if (focus && !readOnly && view === 'outline' && api.platform !== 'web') rich.commands.focus('end');
    cleanDoc = rich.state.doc;
  } finally { applyingFile = false; }
  updateChrome();
  if (view === 'mindmap') drawMindmap();
}
function updateChrome() {
  const map = view === 'mindmap';
  $('noteSource').hidden = !editingSource;
  $('rich').hidden = map || editingSource;
  $('sourceToggle').textContent = editingSource ? 'Preview' : 'Edit source';
  $('sourceToggle').hidden = !editingSource && !readOnly;
  $('viewToggle').disabled = editingSource;
  document.querySelector('.formatTools').hidden = map || editingSource; document.querySelector('.mapTools').hidden = !map;
  const zoomTools = document.querySelector('.mapZoomTools');
  if (zoomTools) zoomTools.hidden = !map;
  document.querySelectorAll('[data-map]').forEach(b => b.disabled = readOnly);
  $('docTitle').readOnly = readOnly || editingSource;
  syncTitle();
  document.querySelectorAll('[data-format]').forEach(b => b.disabled = readOnly || map);
  const imgBtn = $('insertImage'); if (imgBtn) imgBtn.disabled = readOnly || map;
  $('viewToggle').setAttribute('aria-pressed', String(map)); $('viewToggle').classList.toggle('active', map);
  $('viewToggle').title = map ? 'Back to outline (Ctrl+Shift+M)' : 'Mind map (Ctrl+Shift+M)';
  $('hint').textContent = map ? (readOnly ? 'Read-only note / Wheel to zoom / Drag background to move' : 'Wheel zoom / Tab child / Enter sibling / Double-click edit')
    : editingSource ? 'Markdown source / Preview to return' : readOnly ? 'Preview only / Choose Edit source to make changes' : 'Tab to indent / Ctrl+↑↓ to fold / Paste images';
}
function scheduleMap() { if (!mapFrame) mapFrame = requestAnimationFrame(() => { mapFrame = 0; if (view === 'mindmap') drawMindmap(); }); }
let mindmap;
function drawMindmap() {
  if (!rich) return;
  mindmap ||= new MindmapView($('mindmap'), { editor: () => rich, readOnly: () => readOnly, onOpen: pos => setView('outline', pos) });
  mindmap.render();
}
// Switching views keeps one editor and one fold state, so the outline and the map always show the same branches.
function setView(next, pos) {
  if (!rich || editingSource) return;
  if (next === view && pos == null) return;
  view = next;
  const map = view === 'mindmap';
  $('mindmap').hidden = !map; $('rich').hidden = map;
  updateChrome();
  play(map ? $('mindmap') : $('rich'), [{ opacity: 0, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE_OUT });
  if (map) { drawMindmap(); $('mindmap').focus({ preventScroll: true }); }
  else {
    $('mindmap').replaceChildren();
    if (pos != null) {
      const limit = rich.state.doc.content.size;
      rich.commands.setTextSelection(Math.min(pos + 1, limit));
      // Moving the caret into a folded branch opens it; scroll after the decorations update.
      requestAnimationFrame(() => rich.commands.scrollIntoView());
    }
    if (!readOnly) rich.commands.focus(undefined, { scrollIntoView: pos != null });
  }
  if (note) api.meta?.({ view })?.catch?.(report);
}
async function synchronize() {
  if (!note) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  try {
    do {
      syncAgain = false;
      if (api.list) refreshList().catch(report);
      // An open map label edit or recent IME composition commit counts as unsaved typing.
      if (dirty || rich?.view.composing || mindmap?.editing || (deletingId && deletingId === note.id)) continue;
      if (Date.now() - lastCompositionEndAt < 320) {
        clearTimeout(postCompositionSyncTimer);
        postCompositionSyncTimer = setTimeout(() => { if (!dirty) synchronize(); }, 340);
        continue;
      }
      if (!editingSource && !readOnly && rich && cleanDoc && !rich.state.doc.eq(cleanDoc)) {
        changed(rich.getMarkdown());
        continue;
      }
      const version = editVersion, id = note.id, toneAtLoad = toneVersion, pendingTone = !!toneTimer;
      const latest = await api.load();
      // Input (including IME commits) can arrive while IPC is pending. A late reload must never discard it.
      if (dirty || rich?.view.composing || mindmap?.editing || version !== editVersion || id !== note.id || Date.now() - lastCompositionEndAt < 320) continue;
      if (!editingSource && !readOnly && rich && cleanDoc && !rich.state.doc.eq(cleanDoc)) {
        changed(rich.getMarkdown());
        continue;
      }
      const switched = latest.id !== note.id;
      if (!switched && (toneTimer || pendingTone || toneAtLoad !== toneVersion || document.body.classList.contains('scrubbing'))) latest.tone = note.tone;
      const toneChanged = latest.tone != null && String(latest.tone) !== $('tone').value;
      if (latest.content !== content) {
        const focused = rich.isFocused, selection = rich.state.selection, scroll = $('editorArea').scrollTop;
        // Keep folds whose position still starts a foldable block after an external edit.
        const folds = getFolds(rich.state);
        rich.destroy(); $('rich').replaceChildren();
        content = latest.content; note = latest;
        renderEditor(false);
        applyingFile = true;
        try {
          setFolds(rich, folds);
          if (focused && !readOnly) {
            const limit = rich.state.doc.content.size;
            rich.commands.setTextSelection({ from: Math.min(selection.from, limit), to: Math.min(selection.to, limit) });
            rich.commands.focus(undefined, { scrollIntoView: false });
          }
          cleanDoc = rich.state.doc;
        } finally { applyingFile = false; }
        $('editorArea').scrollTop = scroll;
        status('Updated from file');
      } else note = latest;
      if (toneChanged) setTone(note.tone);
      if (switched) refreshCalendar();
      renderTitleFolder();
      renderFolderBar();
    } while (syncAgain);
  } catch (error) {
    if (!dirty) status('File unavailable; your open text is kept. ' + (error.message || error), true);
  } finally { syncing = false; }
}
async function closeDialog(dialog) {
  if (!dialog?.open || dialog.classList.contains('leaving')) return;
  dialog.classList.add('leaving');
  await afterAnimation(dialog, 240);
  dialog.classList.remove('leaving'); dialog.close();
}
const closeHelp = () => closeDialog($('helpDialog'));
const closeImagePreview = () => closeDialog($('imageDialog'));
function format(kind) {
  if (!rich || editingSource || readOnly || view === 'mindmap') { shake($('editorArea')); return; }
  if (kind === 'indent' || kind === 'outdent') { rich.commands.focus(); (kind === 'indent' ? indentRich : outdentRich)(rich); return; }
  const chain = rich.chain().focus();
  ({ heading: () => rich.isActive('heading') ? chain.setParagraph().run() : chain.setHeading({ level: autoHeadingLevel(rich.state) }).run(), bold: () => chain.toggleBold().run(), bullet: () => chain.toggleBulletList().run(), ordered: () => chain.toggleOrderedList().run(), task: () => chain.toggleTaskList().run() })[kind]();
}
function applyWindowState(state) {
  const btn = $('maximize');
  if (!btn || !state) return;
  const expanded = !!state.expanded;
  btn.classList.toggle('is-expanded', expanded);
  btn.setAttribute('aria-pressed', String(expanded));
  btn.title = expanded ? 'Restore window' : 'Maximize window';
  btn.setAttribute('aria-label', expanded ? 'Restore compact window' : 'Maximize window');
}
async function refreshFolders() {
  const fromApi = await api.folders?.().catch(() => []) || [];
  const merged = new Set(fromApi.filter(Boolean));
  for (const n of list) if (n?.folder) merged.add(n.folder);
  if (note?.folder) merged.add(note.folder);
  folders = [...merged];
  if (activeFolderFilter && !folders.includes(activeFolderFilter)) activeFolderFilter = '';
  renderFolderFilters();
}
function renderTitleFolder() {
  const row = currentRow();
  const loc = $('noteLocation');
  loc.hidden = !row?.parentPath;
  const reviewing = row && row.id !== note?.id;
  if (reviewing) loc.hidden = false;
  loc.textContent = reviewing ? 'Saved version · ' + (row.notePath || row.title) : row?.parentPath || '';
  loc.title = row?.notePath || '';
  const newLabel = row?.kind === 'notes' ? 'New note' : 'New sticky';
  $('new').title = newLabel + ' / Ctrl+N';
  $('new').setAttribute('aria-label', newLabel);
  const btn = $('titleFolder');
  const label = $('titleFolderName');
  const sep = $('titleFolderSep');
  if (!btn || !label) return;
  const folderName = (note?.folder || '').trim();
  if (folderName) {
    label.textContent = folderName;
    btn.classList.remove('is-empty');
    btn.title = `${folderName} — click to switch folder or open Board`;
    if (sep) sep.hidden = false;
  } else {
    label.textContent = row?.isPage ? 'Notes' : 'Sticky';
    btn.classList.add('is-empty');
    btn.title = 'Assign to a Folder / Board (synced with Workspace)';
    if (sep) sep.hidden = true;
  }
}
function closeTitleFolderMenu() {
  const menu = $('titleFolderMenu');
  const btn = $('titleFolder');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  if (menu) dismiss(menu);
}
async function openTitleFolderMenu() {
  const menu = $('titleFolderMenu');
  const btn = $('titleFolder');
  if (!menu || !btn || !note) return;
  if (isOpen(menu)) { closeTitleFolderMenu(); return; }
  dismiss($('menu'));
  closeCardMenu();
  await refreshList();
  const folderName = (note?.folder || '').trim();
  menu.replaceChildren();

  const head = document.createElement('div');
  head.className = 'tfmHead';
  head.textContent = currentRow()?.kind === 'notes' ? 'Notes' : 'Move to Notes';
  menu.append(head);

  const listWrap = document.createElement('div');
  listWrap.className = 'tfmList';
  if (api.workspaceAttach) {
    const move = document.createElement('button');
    move.type = 'button';
    move.className = 'tfmItem';
    move.textContent = 'Choose page or board…';
    move.onclick = () => { closeTitleFolderMenu(); $('workspaceAttach').click(); };
    listWrap.append(move);
  }
  for (const f of folders) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'tfmItem' + (folderName === f ? ' active' : '');
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(folderName === f));
    const nameSpan = document.createElement('span');
    nameSpan.className = 'tfmItemName';
    nameSpan.textContent = (folderName === f ? '✓ ' : '') + f;
    const count = list.filter(n => !n.archived && (n.folder || '') === f).length;
    const metaSpan = document.createElement('span');
    metaSpan.className = 'tfmItemMeta';
    metaSpan.textContent = String(count);
    item.append(nameSpan, metaSpan);
    item.onclick = () => {
      closeTitleFolderMenu();
      assignNoteFolder(note.id, f).catch(report);
    };
    listWrap.append(item);
  }
  menu.append(listWrap);

  if (folderName) {
    const actions = document.createElement('div');
    actions.className = 'tfmActions';
    if (api.showWorkspace) {
      const openBoardBtn = document.createElement('button');
      openBoardBtn.type = 'button';
      openBoardBtn.className = 'tfmItem';
      openBoardBtn.textContent = `Open "${folderName}" Board`;
      openBoardBtn.onclick = () => {
        closeTitleFolderMenu();
        flush();
        api.showWorkspace(note.boardId ? { boardId: note.boardId, noteId: note.id } : { noteId: note.id }).catch(report);
      };
      actions.append(openBoardBtn);
    }
    const newSiblingBtn = document.createElement('button');
    newSiblingBtn.type = 'button';
    newSiblingBtn.className = 'tfmItem';
    newSiblingBtn.textContent = `+ New note in ${folderName}`;
    newSiblingBtn.onclick = () => {
      closeTitleFolderMenu();
      createPageInFolder(folderName).catch(report);
    };
    actions.append(newSiblingBtn);
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'tfmItem';
    removeBtn.textContent = currentRow()?.isPage ? 'Remove from board' : 'Move to Sticky';
    removeBtn.onclick = () => {
      closeTitleFolderMenu();
      assignNoteFolder(note.id, '').catch(report);
    };
    actions.append(removeBtn);
    menu.append(actions);
  }

  const form = document.createElement('form');
  form.className = 'tfmForm';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 60;
  input.placeholder = 'New folder / board…';
  input.setAttribute('aria-label', 'New folder or board name');
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = 'Create';
  form.append(input, submit);
  form.onsubmit = async e => {
    e.preventDefault();
    const clean = input.value.trim();
    if (!clean) return;
    closeTitleFolderMenu();
    await assignNoteFolder(note.id, clean);
  };
  menu.append(form);

  const rect = btn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.round(rect.left))}px`;
  menu.style.top = `${Math.round(rect.bottom + 4)}px`;
  btn.setAttribute('aria-expanded', 'true');
  reveal(menu);
  input.focus();
}
function renderFolderBar() {
  const bar = $('folderBar');
  if (!bar) return;
  const folderName = (note?.folder || '').trim();
  if (!folderName) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const pages = list.filter(n => !n.archived && (n.folder || '') === folderName);
  if (note && !note.archived && !pages.some(p => p.id === note.id || p.versions?.some(v => v.id === note.id))) {
    pages.push({ id: note.id, title: $('docTitle')?.value?.trim() || 'Untitled', created: note.created || Date.now(), folder: folderName });
  }
  pages.sort((a, b) => (a.created || 0) - (b.created || 0) || a.id.localeCompare(b.id));
  bar.replaceChildren();
  const label = document.createElement('button');
  label.type = 'button';
  label.className = 'folderBarLabel';
  label.title = api.showWorkspace ? `Open "${folderName}" Board` : folderName;
  label.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>';
  const labelText = document.createElement('span');
  labelText.textContent = folderName;
  label.append(labelText);
  label.onclick = () => {
    if (api.showWorkspace) {
      flush();
      api.showWorkspace(note?.boardId ? { boardId: note.boardId, noteId: note.id } : { noteId: note?.id }).catch(report);
    } else {
      openTitleFolderMenu().catch(report);
    }
  };
  bar.append(label);
  for (const p of pages) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'folderPageTab' + (note && p.id === note.id ? ' active' : '');
    tab.dataset.pageId = p.id;
    const tabTitle = note && p.id === note.id ? ($('docTitle')?.value?.trim() || p.title || 'Untitled') : (p.title || 'Untitled');
    tab.textContent = tabTitle;
    tab.title = tabTitle;
    tab.onclick = () => openFromList(p.id).catch(report);
    bar.append(tab);
  }
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'folderAddPageBtn';
  addBtn.textContent = '+ Note';
  addBtn.title = `New note in ${folderName}`;
  addBtn.onclick = () => createPageInFolder(folderName).catch(report);
  bar.append(addBtn);
  bar.hidden = false;
}
async function createPageInFolder(folderName) {
  if (!prepareClose()) return;
  const data = await api.new({ folder: folderName, sameWindow: true });
  if (data?.id) {
    await refreshList();
    showNote(data);
    dismiss($('drawer'));
  }
}
function renderFolderFilters() {
  const bar = $('folderFilterBar');
  if (!bar) return;
  bar.replaceChildren();
  bar.hidden = libraryKind !== 'notes';
  if (bar.hidden) return;
  const makeChip = (label, active, onClick, extraClass = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'folderChip' + (active ? ' active' : '') + (extraClass ? ' ' + extraClass : '');
    btn.textContent = label;
    btn.onclick = onClick;
    return btn;
  };
  bar.append(makeChip('All notes', activeFolderFilter === '', () => {
    activeFolderFilter = '';
    renderFolderFilters();
    drawList();
  }));
  for (const f of folders) {
    const count = list.filter(n => !!n.archived === $('showArchived').checked && (n.folder || '') === f && searchMatches(n)).length;
    bar.append(makeChip(`${f} (${count})`, activeFolderFilter === f, () => {
      activeFolderFilter = activeFolderFilter === f ? '' : f;
      renderFolderFilters();
      drawList();
    }));
  }
  if (activeFolderFilter) {
    if (api.changeFolder) {
      const name = activeFolderFilter;
      for (const [label, remove] of [['Rename', false], ['Delete folder', true]]) {
        bar.append(makeChip(label, false, () => manageFolder(name, remove).catch(report)));
      }
    }
    bar.append(makeChip('+ Note', false, () => createPageInFolder(activeFolderFilter).catch(report), 'folderChipAdd'));
  }
  bar.append(makeChip('+ Folder', false, () => {
    const form = $('newFolderForm');
    if (!form) return;
    form.hidden = !form.hidden;
    if (!form.hidden) $('newFolderInput')?.focus();
  }, 'folderChipAdd'));
}
async function manageFolder(name, remove) {
  if (!prepareClose()) return;
  const choice = await decide(remove ? 'Delete folder and board?' : 'Rename folder and board',
    remove ? { accept: 'Delete folder', message: name + ' will be removed. Notes, pages and attachments will stay. Board columns and properties will no longer be shown.' }
      : { input: name, limit: 60, accept: 'Rename' });
  if (choice == null || !prepareClose()) return;
  await api.changeFolder(name, remove ? null : choice);
  activeFolderFilter = remove ? '' : choice;
  await synchronize();
  await refreshList();
}
async function assignNoteFolder(targetId, folderName) {
  if (!targetId) return;
  closeCardMenu();
  const updated = await api.meta({ folder: folderName }, targetId);
  if (note && targetId === note.id) {
    note.folder = updated?.folder ?? folderName;
    note.boardId = updated?.boardId ?? null;
    note.boardName = updated?.boardName ?? '';
  }
  await refreshList();
  renderTitleFolder();
  renderFolderBar();
  status(note?.folder || folderName ? `Synced to ${updated?.folder || folderName}` : 'Removed from folder');
}
let listRequest = 0;
async function refreshList(animate = false) {
  const request = ++listRequest;
  const rows = await api.list();
  if (request !== listRequest) return;
  list = rows.map(n => n.kind ? n : { ...n, kind: n.inWorkspace || n.folder ? 'notes' : 'sticky' });
  await refreshFolders();
  renderTitleFolder();
  renderFolderBar();
  drawList(animate);
}
// Puts a note into this window: the first load, or switching notes from All notes without opening a new window.
function showNote(data, first = false) {
  if (note && note.id !== data.id && $('shareDialog')?.open) $('shareDialog').close();
  if (rich) { rich.destroy(); $('rich').replaceChildren(); }
  if (mindmap) { mindmap.editing = null; $('mindmap').replaceChildren(); mindmap.selected = null; }
  editingSource = false;
  note = data; content = note.content; dirty = false; editVersion++;
  setTone(note.tone); $('pin').classList.toggle('active', !!note.pinned); $('pin').setAttribute('aria-pressed', String(!!note.pinned));
  view = note.view === 'mindmap' ? 'mindmap' : 'outline';
  $('mindmap').hidden = view !== 'mindmap'; $('rich').hidden = view === 'mindmap';
  renderEditor(first || view === 'outline');
  refreshCalendar();
  renderTitleFolder();
  renderFolderBar();
  $('editorArea').classList.remove('swap-in'); void $('editorArea').offsetWidth; $('editorArea').classList.add('swap-in');
  status('Saved locally');
}
function closeCardMenu() {
  cardMenuTarget = null;
  if ($('cardFolderList')) $('cardFolderList').hidden = true;
  document.querySelectorAll('.noteCard.menu-target').forEach(el => el.classList.remove('menu-target'));
  dismiss($('cardMenu'));
}
function openCardMenu(target, card, clientX, clientY) {
  dismiss($('menu'));
  document.querySelectorAll('.noteCard.menu-target').forEach(el => el.classList.remove('menu-target'));
  card.classList.add('menu-target');
  cardMenuTarget = target;
  const openBtn = $('cardOpenWindow'), archiveBtn = $('cardArchive'), menu = $('cardMenu');
  if (openBtn) openBtn.hidden = !api.open || api.platform === 'web' || !!(note && target.id === note.id && !target.archived);
  const archiveLabel = archiveBtn.querySelector('span');
  if (archiveLabel) archiveLabel.textContent = target.archived ? 'Restore' : 'Archive';
  else archiveBtn.textContent = target.archived ? 'Restore' : 'Archive';
  reveal(menu);
  const pad = 8, w = menu.offsetWidth || 198, h = menu.offsetHeight || 124;
  const vw = window.innerWidth || 450, vh = window.innerHeight || 590;
  const flipX = clientX + w + pad > vw, flipY = clientY + h + pad > vh;
  const x = Math.max(pad, Math.min(clientX, vw - w - pad));
  const y = Math.max(pad, Math.min(clientY, vh - h - pad));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  menu.style.transformOrigin = `${flipY ? 'bottom' : 'top'} ${flipX ? 'right' : 'left'}`;
}
async function deleteNote(id) {
  if (!id || deletingId) return;
  closeCardMenu();
  dismiss($('menu'));
  const isCurrent = !!(note && id === note.id);
  if (!await decide(api.platform === 'web' ? 'Delete this note from synced devices?' : 'Move this note to the Recycle Bin?',
    { message: 'Shared links remain active until you stop sharing.', accept: 'Delete' })) return;
  if (isCurrent !== (id === note?.id)) return;
  if (isCurrent && !prepareClose()) return;
  if (isCurrent && note.id !== id) {
    status('Delete cancelled. Both versions are in All notes.', true);
    return;
  }
  deletingId = id;
  if (isCurrent) {
    rich?.setEditable(false);
    $('docTitle').disabled = true;
    $('noteSource').disabled = true;
    $('mindmap').inert = true;
  }
  try {
    const result = await api.delete(id);
    if (result?.next) showNote(result.next);
    await refreshList();
    status(result?.trashed ? 'Moved to Recycle Bin' : 'Note deleted');
  } catch (err) {
    await deletionError(api, id, err);
  } finally {
    if (isCurrent) {
      rich?.setEditable(!readOnly && !editingSource);
      $('docTitle').disabled = false;
      $('noteSource').disabled = false;
      $('mindmap').inert = false;
    }
    if (deletingId === id) deletingId = null;
  }
}
async function archiveFromCard(target) {
  if (!target) return;
  closeCardMenu();
  const nextArchived = !target.archived;
  if (nextArchived && note && target.id === note.id && !prepareClose()) { shake($('status')); return; }
  const result = await api.archive(target.id, nextArchived);
  if (result?.next) showNote(result.next);
  await refreshList();
  status(nextArchived ? 'Note archived' : 'Note restored');
}
async function openFromList(id) {
  closeCardMenu();
  if (note && id === note.id) { dismiss($('drawer')); return; }
  if (!prepareClose()) return;
  const data = await api.switch(id);
  dismiss($('drawer'));
  if (data) showNote(data);
}
async function openInNewWindow(id) {
  closeCardMenu();
  if (!id) return;
  if (note && id === note.id && !list.find(n => n.id === id)?.archived) { dismiss($('drawer')); return; }
  if (!api.open || api.platform === 'web') return openFromList(id);
  await api.open(id);
  dismiss($('drawer'));
}
function searchMatches(n) {
  const term = $('search').value.trim().toLowerCase();
  return !term || [n.title, n.searchText ?? n.content ?? n.preview, n.folder, n.notePath].join(' ').toLowerCase().includes(term)
    || n.versions?.some(v => v.text.toLowerCase().includes(term));
}
function showVersions(owner) {
  const dialog = $('versionsDialog');
  const choice = $('versionChoice');
  $('versionOwner').textContent = owner.notePath || owner.title;
  const rows = [...owner.versions].sort((a, b) => b.updated - a.updated);
  rows.unshift({ id: owner.id, updated: owner.updated, text: owner.searchText ?? owner.content });
  choice.replaceChildren();
  rows.forEach((v,i) => {
    const when = new Date(v.updated).toLocaleString();
    choice.append(new Option((i ? 'Saved' : 'Original') + ' · ' + when + ' · ' + v.text.length + ' chars', String(i)));
  });
  const term = $('search').value.trim().toLowerCase();
  const match = term ? rows.findIndex((v,i) => i && v.text.toLowerCase().includes(term)) : -1;
  choice.selectedIndex = match > 0 ? match : 1;
  choice.onchange = () => { $('versionText').value = rows[choice.selectedIndex].text; };
  choice.onchange();
  $('closeVersions').onclick = () => dialog.close();
  $('selectVersion').onclick = () => { $('versionText').focus(); $('versionText').select(); };
  $('openOriginal').onclick = () => { dialog.close(); openFromList(owner.id).catch(report); };
  dialog.showModal();
}
function drawList(animate = false) {
  const term = $('search').value.trim().toLowerCase();
  const items = list.filter(n => {
    if (n.kind !== libraryKind || !!n.archived !== $('showArchived').checked) return false;
    if (activeFolderFilter && n.folder !== activeFolderFilter) return false;
    return searchMatches(n);
  });
  if (cardMenuTarget && !items.some(n => n.id === cardMenuTarget.id)) closeCardMenu();
  $('noteList').replaceChildren();
  $('noteList').classList.toggle('stagger', animate);
  const canOpenWindow = !!(api.open && api.platform !== 'web');
  for (const [i, n] of items.entries()) {
    const button = document.createElement('button');
    button.className = 'noteCard' + (note && n.id === note.id ? ' current' : '') + (cardMenuTarget && cardMenuTarget.id === n.id ? ' menu-target' : '');
    button.dataset.id = n.id;
    button.style.setProperty('--i', i);
    const title = document.createElement('strong'); title.textContent = n.title;
    const preview = document.createElement('p'); preview.className = 'preview'; preview.textContent = n.preview ? n.preview.split(' \u00b7 ').join('\n') : 'Empty note';
    if (!n.preview) preview.classList.add('empty');
    const detail = document.createElement('span');
    const metaParts = [
      new Date(n.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      n.parentPath || '',
      note && n.id === note.id ? 'Open here' : '',
      n.archived ? 'Click to restore' : '',
    ].filter(Boolean);
    detail.textContent = n.parentPath ? [n.parentPath, metaParts[0], ...metaParts.slice(2)].join(' · ') : metaParts.join(' / ');
    if (n.notePath) {
      button.title = n.notePath;
      button.setAttribute('aria-label', n.notePath);
      detail.title = n.notePath;
    }
    button.append(title, preview, detail);
    button.onclick = e => (canOpenWindow && (e.ctrlKey || e.metaKey) ? openInNewWindow(n.id) : openFromList(n.id)).catch(report);
    if (canOpenWindow) {
      button.onmousedown = e => { if (e.button === 1) e.preventDefault(); };
      button.onauxclick = e => { if (e.button === 1) { e.preventDefault(); openInNewWindow(n.id).catch(report); } };
    }
    button.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); openCardMenu(n, button, e.clientX, e.clientY); };
    if (n.versions?.length) {
      const group = document.createElement('div');
      group.className = 'versionGroup';
      const versions = document.createElement('button');
      versions.className = 'versionCount';
      versions.type = 'button';
      versions.textContent = 'Versions (' + n.versions.length + ')';
      versions.setAttribute('aria-label', n.title + ' · ' + versions.textContent);
      versions.onclick = () => showVersions(n);
      group.append(button, versions);
      $('noteList').append(group);
    } else $('noteList').append(button);
  }
  if (!items.length) { const empty = document.createElement('p'); empty.className = 'emptyList'; empty.textContent = term ? 'No matches. Clear the search or change the filter.' : activeFolderFilter ? 'No notes in this folder.' : libraryKind === 'sticky' ? 'No sticky notes. Use + Sticky for a quick thought or a to-do.' : 'No notes here yet.'; $('noteList').append(empty); }
}
function report(error) { status(error.message || String(error), true); }
function applyUpdateState(state) {
  if (!state) return;
  updateState = state;
  if ($('autoUpdates')) $('autoUpdates').checked = state.autoUpdate !== false;
  const banner = $('updateBanner'), text = $('updateText'), action = $('updateAction');
  if (!banner || !text || !action) return;
  const dismissed = !!state.latestVersion && state.dismissedVersion === state.latestVersion;

  if (state.status === 'ready' && !dismissed) {
    text.textContent = `v${state.latestVersion} ready`;
    action.textContent = 'Restart to update';
    action.hidden = false;
    banner.hidden = false;
  } else if (state.status === 'available' && !dismissed && state.canInstall) {
    text.textContent = `v${state.latestVersion} available`;
    action.textContent = 'Download';
    action.hidden = false;
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
}
async function handleUpdatePrimaryAction() {
  if (!updateState) return api.updateCheck?.().then(s => applyUpdateState(s));
  if (updateState.status === 'ready') {
    if (!prepareClose()) { shake($('status')); return; }
    return api.updateInstall?.();
  }
  if (updateState.status === 'available') {
    if (updateState.canInstall) return api.updateDownload?.().then(s => applyUpdateState(s));
    if (updateState.releaseUrl) return api.external?.(updateState.releaseUrl);
  }
  return api.updateCheck?.().then(s => applyUpdateState(s));
}
function bind(id, fn) { $(id).onclick = () => { try { Promise.resolve(fn()).catch(report); } catch (error) { report(error); } }; }
async function newNote() { if (flush()) { const data = await api.new(); if (data?.id) showNote(data); } }
bind('new', async () => {
  if (!isOpen($('drawer'))) {
    if (currentRow()?.kind !== 'notes') return newNote();
    if (!flush()) return;
    await openLibrary();
  }
  $('libraryNew').click();
});
bind('kindSticky', () => setLibraryKind('sticky'));
bind('kindNotes', () => setLibraryKind('notes'));
bind('libraryNew', async () => {
  if (libraryKind === 'sticky') {
    dismiss($('drawer'));
    return newNote();
  }
  const dest = $('noteDestination');
  dest.replaceChildren(new Option('Notes', 'page'));
  pageOptions(dest);
  for (const folder of folders) dest.append(new Option('Notes / ' + folder, 'folder:' + folder));
  if (activeFolderFilter) dest.value = 'folder:' + activeFolderFilter;
  else if (currentRow()?.isPage && !currentRow().archived) dest.value = 'page:' + note.id;
  else if (currentRow()?.folder) dest.value = 'folder:' + currentRow().folder;
  if (dest.selectedIndex < 0) dest.selectedIndex = 0;
  $('choosePath').hidden = false;
  dest.focus();
});
bind('cancelPath', () => { $('choosePath').hidden = true; });
$('choosePath').onsubmit = async e => {
  e.preventDefault();
  if (!prepareClose()) return;
  const dest = $('noteDestination').value;
  const submit = e.currentTarget.querySelector('button[type=submit]');
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const target = dest.startsWith('folder:') ? { folder: dest.slice(7) } : { parentId: dest.slice(5) || null };
    const data = await api.new({ kind: 'notes', sameWindow: true, ...target });
    if (data?.id) {
      dismiss($('drawer'));
      showNote(data);
      await refreshList();
    }
  } catch (err) { report(err); }
  finally { submit.disabled = false; }
};
bind('pin', async () => {
  note.pinned = !note.pinned; await api.meta({ pinned: note.pinned });
  $('pin').classList.toggle('active', note.pinned); $('pin').setAttribute('aria-pressed', String(note.pinned));
  play($('pin').firstElementChild, [{ transform: 'scale(1)' }, { transform: 'scale(.78)', offset: .3 }, { transform: 'scale(1.1)', offset: .7 }, { transform: 'scale(1)' }], { duration: 340, easing: 'ease-out' });
});
bind('minimize', () => api.minimize());
if ($('maximize')) bind('maximize', async () => {
  const btn = $('maximize');
  const res = await api.maximize?.();
  if (res && typeof res.expanded === 'boolean') applyWindowState(res);
  btn?.blur?.();
});
bind('sourceToggle', () => switchSource(!editingSource));
bind('sourceMenu', () => { dismiss($('menu')); switchSource(!editingSource); });
$('noteSource').oninput = () => {
  if (!editingSource) return;
  const raw = $('noteSource').value;
  changed(content.includes('\r\n') ? raw.replace(/\n/g, '\r\n') : raw);
  syncTitle();
};
bind('viewToggle', () => setView(view === 'mindmap' ? 'outline' : 'mindmap'));
if ($('mapZoomIn')) bind('mapZoomIn', () => mindmap?.zoomBy(1.2));
if ($('mapZoomOut')) bind('mapZoomOut', () => mindmap?.zoomBy(1 / 1.2));
if ($('mapFit')) bind('mapFit', () => mindmap?.fitToView());
bind('theme', toggleTheme);
// Closing finishes any open map label edit and saves whatever is on screen; only a real save error keeps the window open.
export function prepareClose() { if (mindmap?.editing) mindmap.finishEdit(true, null, false); return flush(true); }
bind('close', () => { if (prepareClose()) return api.close(); shake($('status')); });
bind('more', () => { closeCardMenu(); closeTitleFolderMenu(); isOpen($('menu')) ? dismiss($('menu')) : reveal($('menu')); });
if ($('titleFolder')) bind('titleFolder', openTitleFolderMenu);
async function openLibrary() {
  dismiss($('menu')); closeTitleFolderMenu(); closeCardMenu();
  await refreshList(true);
  setLibraryKind(currentRow()?.kind || 'sticky');
  reveal($('drawer'));
  $('search').focus();
}
bind('library', async () => { if (flush()) await openLibrary(); });
bind('drawerClose', () => { closeCardMenu(); dismiss($('drawer')); });
bind('folder', () => api.folder());
bind('archive', async () => { if (prepareClose()) { const result = await api.archive(); if (result?.next) showNote(result.next); } });
bind('deleteNote', () => note && deleteNote(note.id));
bind('cardOpenWindow', () => cardMenuTarget && openInNewWindow(cardMenuTarget.id));
if ($('cardMoveFolder')) bind('cardMoveFolder', () => {
  if (!cardMenuTarget) return;
  const panel = $('cardFolderList');
  if (!panel) return;
  if (!panel.hidden) { panel.hidden = true; return; }
  panel.replaceChildren();
  const target = cardMenuTarget;
  for (const f of folders) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = (target.folder || '') === f ? 'active' : '';
    b.textContent = ((target.folder || '') === f ? '✓ ' : '') + f;
    b.onclick = () => assignNoteFolder(target.id, f).catch(report);
    panel.append(b);
  }
  if (!folders.length) {
    const hint = document.createElement('button');
    hint.type = 'button';
    hint.disabled = true;
    hint.textContent = 'Create a folder with + Folder first.';
    panel.append(hint);
  }
  if (target.folder) {
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'cardFolderRemove';
    rm.textContent = 'Remove from folder';
    rm.onclick = () => assignNoteFolder(target.id, '').catch(report);
    panel.append(rm);
  }
  panel.hidden = false;
});
bind('cardArchive', () => archiveFromCard(cardMenuTarget));
bind('cardDelete', () => cardMenuTarget && deleteNote(cardMenuTarget.id));
if ($('newFolderForm')) {
  $('newFolderForm').addEventListener('submit', async e => {
    e.preventDefault();
    const input = $('newFolderInput');
    const name = (input?.value || '').trim();
    if (!name) return;
    folders = await api.createFolder?.(name) || folders;
    input.value = '';
    $('newFolderForm').hidden = true;
    activeFolderFilter = folders.find(f => f.toLowerCase() === name.toLowerCase()) || name;
    renderFolderFilters();
    drawList();
  });
}
if ($('newFolderCancel')) {
  $('newFolderCancel').onclick = () => {
    $('newFolderForm').hidden = true;
    if ($('newFolderInput')) $('newFolderInput').value = '';
  };
}
bind('help', () => { dismiss($('menu')); $('helpDialog').showModal(); });
bind('helpClose', closeHelp);
bind('imageDialogClose', closeImagePreview);
$('imageDialog').addEventListener('cancel', e => { e.preventDefault(); closeImagePreview(); });
$('imageDialog').addEventListener('click', e => { if (e.target === $('imageDialog')) closeImagePreview(); });
$('rich').addEventListener('paste', e => {
  const files = extractImageFiles(e.clipboardData);
  if (!files.length) return;
  const plain = e.clipboardData?.getData?.('text/plain') || '';
  if (plain.trim()) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation?.();
  importImageFiles(files).catch(report);
}, true);
$('rich').addEventListener('dblclick', e => {
  const img = e.target.closest?.('img.note-image');
  if (!img || !img.src) return;
  $('imagePreview').src = img.src;
  $('imagePreview').alt = img.alt || '';
  $('imageDialog').showModal();
});
const editorArea = $('editorArea');
let dragDepth = 0;
editorArea.addEventListener('dragenter', e => {
  if (editingSource || readOnly || view === 'mindmap' || !e.dataTransfer?.types?.includes('Files')) return;
  dragDepth++;
  editorArea.classList.add('drop-active');
});
editorArea.addEventListener('dragover', e => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  if (!readOnly && view !== 'mindmap') editorArea.classList.add('drop-active');
});
editorArea.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) editorArea.classList.remove('drop-active');
});
editorArea.addEventListener('drop', e => {
  dragDepth = 0;
  editorArea.classList.remove('drop-active');
  const alreadyHandled = e.defaultPrevented;
  const files = extractImageFiles(e.dataTransfer);
  if (!files.length && !e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  if (alreadyHandled) return;
  if (files.length) importImageFiles(files).catch(report);
});
const insertImageBtn = $('insertImage');
if (insertImageBtn) {
  insertImageBtn.onmousedown = e => e.preventDefault();
  bind('insertImage', async () => {
    if (!rich || editingSource || readOnly || view === 'mindmap') { shake($('editorArea')); return; }
    const target = rich;
    const items = await api.pickImage?.();
    if (target !== rich) { status('Note changed. Insert the image again.', true); return; }
    if (items?.length) insertImageNodes(items);
  });
}
if (api.updateCheck && api.updateSetAuto) {
  $('updatePreferences').hidden = false;
  $('autoUpdates').onchange = async () => {
    const box = $('autoUpdates');
    box.disabled = true;
    try { applyUpdateState(await api.updateSetAuto(box.checked)); }
    catch (error) { box.checked = !box.checked; report(error); }
    finally { box.disabled = false; }
  };
  bind('checkNow', async () => {
    const button = $('checkNow');
    button.disabled = true;
    button.textContent = 'Checking…';
    try {
      const result = await api.updateCheck();
      applyUpdateState(result);
      if (result.status === 'ready' || (result.status === 'available' && result.canInstall)) {
        dismiss($('menu'));
        applyUpdateState({ ...result, dismissedVersion: null });
      } else if (result.status === 'available') {
        await inform(`v${result.latestVersion} is available. Download the latest release from GitHub.`);
      } else if (result.status === 'error') {
        await inform(result.error || result.message || 'Could not check for updates. Check your connection and try again.');
      } else if (result.status === 'up-to-date') {
        await inform('MulaNotes is up to date.');
      } else {
        await inform(result.error || result.message || 'Update check complete.');
      }
    } finally { button.disabled = false; button.textContent = 'Check for updates'; }
  });
}
bind('updateAction', handleUpdatePrimaryAction);
bind('updateDismiss', () => api.updateDismiss?.().then(s => applyUpdateState(s)));
$('helpDialog').addEventListener('cancel', e => { e.preventDefault(); closeHelp(); });
$('search').oninput = () => { renderFolderFilters(); drawList(); }; $('showArchived').onchange = () => refreshList(true).catch(report);
const applyNotesLayout = mode => {
  const isList = mode !== 'grid';
  $('noteList')?.classList.toggle('list-view', isList);
  $('layoutList')?.setAttribute('aria-pressed', String(isList));
  $('layoutGrid')?.setAttribute('aria-pressed', String(!isList));
  try { localStorage.setItem('mulanotes:notes-layout', isList ? 'list' : 'grid'); } catch {}
};
try { applyNotesLayout(localStorage.getItem('mulanotes:notes-layout') || 'list'); } catch { applyNotesLayout('list'); }
if ($('layoutList')) $('layoutList').onclick = () => applyNotesLayout('list');
if ($('layoutGrid')) $('layoutGrid').onclick = () => applyNotesLayout('grid');
document.querySelectorAll('[data-format]').forEach(b => { b.onmousedown = e => e.preventDefault(); b.onclick = () => format(b.dataset.format); });
document.querySelectorAll('[data-map]').forEach(b => {
  b.onmousedown = e => e.preventDefault();
  b.onclick = () => { if (!mindmap) return; ({ child: () => mindmap.add('child'), sibling: () => mindmap.add('sibling'), edit: () => mindmap.startEdit(mindmap.selected), delete: () => mindmap.remove() })[b.dataset.map](); };
});
// The title is the note's opening H1: typing here creates, renames or (when cleared) removes that heading.
function titleNode() { const first = rich?.state.doc.firstChild; return first?.type.name === 'heading' && first.attrs.level === 1 ? first : null; }
function sourceTitle(raw) {
  const firstLine = String(raw || '').split(/\r?\n/)[0] || '';
  const match = firstLine.match(/^#\s+(.+?)\s*#*\s*$/);
  return match ? match[1].trim() : '';
}
function syncTitle() {
  const input = $('docTitle');
  if (document.activeElement !== input) {
    input.value = editingSource ? sourceTitle($('noteSource')?.value ?? content) : (titleNode()?.textContent || '');
  }
  document.title = (input.value.trim() || 'Untitled') + ' — MulaNotes';
  const activeTab = $('folderBar')?.querySelector?.('.folderPageTab.active');
  if (activeTab) activeTab.textContent = input.value.trim() || 'Untitled';
}
function setTitle(text) {
  if (!rich || readOnly || editingSource) return;
  text = text.replace(/\s+/g, ' ').trim();
  const head = titleNode(), { state } = rich, tr = state.tr;
  if (head) {
    if (head.textContent === text) return;
    if (text) tr.insertText(text, 1, 1 + head.content.size); else tr.delete(0, head.nodeSize);
  } else if (text) tr.insert(0, state.schema.nodes.heading.create({ level: 1 }, state.schema.text(text)));
  if (tr.docChanged) rich.view.dispatch(tr);
}
let titleComposing = false;
$('docTitle').addEventListener('compositionstart', () => { titleComposing = true; });
$('docTitle').addEventListener('compositionend', () => {
  titleComposing = false;
  setTitle($('docTitle').value);
  syncTitle();
});
$('docTitle').addEventListener('input', () => {
  if (titleComposing) return;
  setTitle($('docTitle').value);
  syncTitle();
});
$('docTitle').addEventListener('keydown', e => {
  if (titleComposing || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' || e.key === 'Escape') {
    e.preventDefault();
    setTitle($('docTitle').value);
    syncTitle();
    if (view === 'mindmap') $('mindmap').focus();
    else rich?.commands.focus('start');
  }
});
$('docTitle').addEventListener('blur', () => {
  if (!titleComposing) setTitle($('docTitle').value);
  syncTitle();
});
document.querySelectorAll('[data-tone]').forEach(b => { b.style.background = palette(b.dataset.tone).vars.paper; b.onclick = () => { setTone(b.dataset.tone); saveTone(0); }; });
$('tone').oninput = () => { document.body.classList.add('scrubbing'); setTone($('tone').value); saveTone(250); };
$('tone').onchange = () => { document.body.classList.remove('scrubbing'); saveTone(0); };
$('drawer').addEventListener('scroll', closeCardMenu);
document.addEventListener('click', e => {
  if (!$('menu').contains(e.target) && !$('more').contains(e.target)) dismiss($('menu'));
  if ($('titleFolderMenu') && !$('titleFolderMenu').contains(e.target) && !$('titleFolder')?.contains(e.target)) closeTitleFolderMenu();
  if (!$('cardMenu').contains(e.target)) closeCardMenu();
  const link = e.target.closest('a');
  if (link) {
    e.preventDefault();
    const href = link.getAttribute('href');
    const sel = window.getSelection();
    const hasSelection = Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
    if (href && /^https?:\/\//i.test(href) && (readOnly || e.ctrlKey || e.metaKey || (!e.altKey && !e.shiftKey && !hasSelection))) {
      api.external(href).catch(report);
    }
  }
});
document.addEventListener('contextmenu', e => {
  if (!e.target.closest?.('.noteCard')) closeCardMenu();
});
document.addEventListener('keydown', e => {
  if ($('versionsDialog')?.open) return;
  if (document.querySelector('dialog.decision[open]')) return;
  if ($('calendarDialog').open || $('shareDialog')?.open || $('cloudDialog')?.open || $('workspaceDialog')?.open) return;
  if (e.key === 'Escape') {
    escapeTab = true;
    if (isOpen($('titleFolderMenu'))) { closeTitleFolderMenu(); return; }
    if (isOpen($('cardMenu'))) { closeCardMenu(); return; }
    dismiss($('menu'));
    dismiss($('drawer'));
    return;
  }
  if (e.key === 'Tab' && escapeTab) { escapeTab = false; e.preventDefault(); e.stopImmediatePropagation(); document.querySelector('[data-format]').focus(); return; }
  escapeTab = false;
  if (e.isComposing || !(e.ctrlKey || e.metaKey)) return;
  const key = e.key.toLowerCase();
  if (key === 'c' && e.altKey && api.showSchedule && !$('scheduleOpen').hidden) {
    e.preventDefault(); e.stopPropagation(); $('scheduleOpen').click(); return;
  }
  if (key === 'b' && e.altKey && api.showWorkspace && !$('workspaceOpen')?.hidden) {
    e.preventDefault(); e.stopPropagation(); $('workspaceOpen').click(); return;
  }
  if (key === 'n') { e.preventDefault(); $('new').click(); }
  else if (key === 's') { e.preventDefault(); flush(); }
  else if (key === 'b') { e.preventDefault(); e.stopPropagation(); format('bold'); }
  else if (key === 'm' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); setView(view === 'mindmap' ? 'outline' : 'mindmap'); }
  else if (key === 'l' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); toggleTheme(); }
  else if (view === 'mindmap' && (key === '=' || key === '+' || key === '-' || key === '0')) { e.preventDefault(); if (mindmap) { if (key === '0') mindmap.setZoom(1); else mindmap.zoomBy(key === '-' ? 1 / 1.2 : 1.2); } }
}, true);
window.addEventListener('beforeunload', e => { if (!prepareClose()) { e.preventDefault(); e.returnValue = false; } });
window.addEventListener('blur', () => flush(true));
window.addEventListener('pagehide', prepareClose);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') prepareClose(); });
window.addEventListener('focus', synchronize);
// Defer post-IME sync past ProseMirror's ~50ms endComposition flush so newly committed text is never wiped by a stale reload.
document.addEventListener('compositionend', () => {
  lastCompositionEndAt = Date.now();
  clearTimeout(postCompositionSyncTimer);
  postCompositionSyncTimer = setTimeout(() => {
    if (!dirty && !rich?.view.composing) synchronize();
  }, 340);
});
window.addEventListener('unload', () => { unsubscribe?.(); unsubscribeUpdate?.(); unsubscribeWindowState?.(); clearTimeout(saveTimer); clearTimeout(postCompositionSyncTimer); });
document.addEventListener('change', e => {
  if (e.target.matches?.('input[type=checkbox]')) play(e.target, e.target.checked
    ? [{ transform: 'scale(.7)' }, { transform: 'scale(1.18)', offset: .6 }, { transform: 'scale(1)' }]
    : [{ transform: 'scale(.85)' }, { transform: 'scale(1)' }], { duration: 280, easing: 'ease-out' });
});
window.addEventListener('mulanotes:open-note', e => {
  const data = e?.detail;
  if (!data || !data.id) return;
  if (note && data.id === note.id) return;
  if (!prepareClose()) return;
  showNote(data);
  refreshList().catch(report);
});
api.load().then(async data => {
  showNote(data, true);
  unsubscribe = api.onChanged?.(synchronize);
  unsubscribeUpdate = api.onUpdate?.(state => applyUpdateState(state));
  unsubscribeWindowState = api.onWindowState?.(applyWindowState);
  api.windowState?.().then(applyWindowState).catch(() => {});
  api.updateStatus?.().then(state => applyUpdateState(state, false)).catch(() => {});
  await refreshList().catch(() => {});
  synchronize();
}).catch(report);

// Both platforms use automatic cloud sync; credentials stay encrypted in the desktop main process.
const cloudButton = $('cloudSettings');
if (cloudButton && api.cloudStatus) {
  let cloudStatus = { configured: false, enabled: false, state: 'disabled', message: 'Not configured' };
  let pairExpiryTimer, editingCloudRepo = false, cloudBusy = false;

  const setCloudNotice = (msg = '', error = false) => {
    const el = $('cloudNotice');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', !!error);
  };

  const formatCloudTime = ts => {
    if (!Number.isFinite(ts) || ts <= 0) return '';
    return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };

  const displayCloud = state => {
    cloudStatus = { ...cloudStatus, ...state };
    const isWeb = api.platform === 'web';
    const isGitHub = cloudStatus.provider === 'github';
    const showSetup = !!api.cloudConfigure && (editingCloudRepo || !cloudStatus.configured);
    const when = formatCloudTime(cloudStatus.at);
    const shortLabel = cloudStatus.configured
      ? (cloudStatus.state === 'syncing' ? 'Syncing…' : cloudStatus.state === 'error' ? 'Sync issue' : cloudStatus.state === 'synced' ? 'Auto-synced' : 'Waiting to sync')
      : 'Not configured';
    const detailText = cloudStatus.configured
      ? (isGitHub
        ? `${cloudStatus.message || shortLabel}${when && cloudStatus.state === 'synced' ? ` / ${when}` : ''} / ${cloudStatus.repo} (${cloudStatus.branch || 'main'})`
        : `${cloudStatus.message || shortLabel}${when && cloudStatus.state === 'synced' ? ` / ${when}` : ''}`)
      : (cloudStatus.message || 'Not configured');

    $('cloudLabel').textContent = shortLabel;
    const cloudIcon = $('cloudStatusIcon');
    if (cloudIcon) {
      const iconKind = !cloudStatus.configured ? 'off'
        : cloudStatus.state === 'syncing' ? 'syncing'
        : cloudStatus.state === 'error' ? 'error'
        : cloudStatus.state === 'synced' ? 'synced' : 'pending';
      cloudIcon.dataset.state = iconKind;
      cloudIcon.title = shortLabel;
      cloudIcon.innerHTML = iconKind === 'synced'
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.4 2.4 4.8-5"/></svg>'
        : iconKind === 'syncing'
          ? '<svg class="spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>'
          : iconKind === 'error'
            ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/></svg>'
            : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M9 12h6"/></svg>';
    }
    if (cloudButton) cloudButton.title = detailText;
    $('cloudDetail').textContent = detailText;
    if ($('cloudSetup')) $('cloudSetup').hidden = !showSetup;
    if ($('cloudConfigCancel')) $('cloudConfigCancel').hidden = !cloudStatus.configured;
    if ($('cloudConnectedActions')) $('cloudConnectedActions').hidden = showSetup;
    if (showSetup) {
      if (!$('cloudRepo').value && cloudStatus.repo) $('cloudRepo').value = cloudStatus.repo;
      if (!$('cloudBranch').value) $('cloudBranch').value = cloudStatus.branch || 'main';
    }
    if ($('cloudOpen')) {
      $('cloudOpen').hidden = (isWeb && !isGitHub) || !cloudStatus.url;
      $('cloudOpen').textContent = isGitHub ? 'Open on GitHub' : 'Open on mobile';
    }
    if ($('cloudEditRepo')) $('cloudEditRepo').hidden = !api.cloudConfigure || !cloudStatus.configured;
    if ($('cloudPairStart')) $('cloudPairStart').hidden = !api.cloudPair || !cloudStatus.configured || isGitHub;
    if ($('cloudPairInput')) $('cloudPairInput').hidden = !api.cloudPairDevice || cloudStatus.configured || isGitHub;
    if ($('cloudDisconnect')) $('cloudDisconnect').hidden = !api.cloudDisconnect || !cloudStatus.configured;
    if ($('cloudDevices')) $('cloudDevices').hidden = !api.cloudDevices || !cloudStatus.configured || isGitHub;
    if ($('cloudConfigSave')) $('cloudConfigSave').disabled = cloudBusy;

    $('cloudDescription').textContent = cloudStatus.configured
      ? (isGitHub
        ? 'Notes and images sync automatically to your private GitHub repository whenever you edit. Conflicting edits are preserved as separate copies.'
        : 'Notes and images sync automatically to your private cloud whenever you edit. Conflicting edits are kept as separate notes.')
      : isWeb
        ? (api.cloudPairDevice && !isGitHub ? 'Pair with your computer using a compatible pairing server, or connect your private GitHub repository.'
          : 'Connect the same private GitHub repository and branch as your computer. Use a token with read and write access to repository contents.')
        : 'Connect a private GitHub repository to automatically sync all notes and images across sessions with full version history.';
  };

  bind('cloudSettings', async () => {
    dismiss($('menu'));
    editingCloudRepo = false;
    setCloudNotice('');
    displayCloud(await api.cloudStatus());
    $('cloudDialog').showModal();
  });
  bind('cloudClose', () => closeDialog($('cloudDialog')));
  $('cloudDialog').addEventListener('cancel', e => { e.preventDefault(); closeDialog($('cloudDialog')); });
  $('cloudDialog').addEventListener('click', e => { if (e.target === $('cloudDialog')) closeDialog($('cloudDialog')); });
  bind('cloudOpen', () => api.cloudOpen());
  if ($('cloudEditRepo')) bind('cloudEditRepo', () => {
    editingCloudRepo = true;
    $('cloudRepo').value = cloudStatus.repo || '';
    $('cloudBranch').value = cloudStatus.branch || 'main';
    $('cloudToken').value = '';
    setCloudNotice('');
    displayCloud(cloudStatus);
  });
  if ($('cloudConfigCancel')) bind('cloudConfigCancel', () => {
    editingCloudRepo = false;
    setCloudNotice('');
    displayCloud(cloudStatus);
  });
  if ($('cloudConfigSave') && api.cloudConfigure) bind('cloudConfigSave', async () => {
    if (cloudBusy || !prepareClose()) return;
    cloudBusy = true;
    const saveBtn = $('cloudConfigSave');
    const origText = saveBtn.textContent;
    saveBtn.textContent = 'Connecting…';
    setCloudNotice('Connecting to GitHub…');
    displayCloud(cloudStatus);
    try {
      const next = await api.cloudConfigure({
        repo: $('cloudRepo').value,
        branch: $('cloudBranch').value || 'main',
        token: $('cloudToken').value,
      });
      $('cloudToken').value = '';
      editingCloudRepo = false;
      setCloudNotice('Connected / syncing notes in background…');
      displayCloud(next);
    } catch (error) {
      setCloudNotice(error.message || String(error), true);
      $('cloudNotice')?.scrollIntoView?.({ block: 'nearest' });
    } finally {
      cloudBusy = false;
      saveBtn.textContent = origText;
      displayCloud(cloudStatus);
    }
  });
  if ($('cloudPairStart')) bind('cloudPairStart', async () => {
    $('cloudPairStart').disabled = true;
    try {
      const pairing = await api.cloudPair();
      $('cloudPairQR').src = await QRCode.toDataURL(pairing.url, { width: 256, margin: 2, errorCorrectionLevel: 'M' });
      $('cloudPairLink').value = pairing.url; $('cloudPairResult').hidden = false;
      $('cloudPairExpiry').textContent = 'Scan with your phone camera. One use only; expires in 5 minutes.';
      clearTimeout(pairExpiryTimer); pairExpiryTimer = setTimeout(() => { $('cloudPairResult').hidden = true; $('cloudPairLink').value = ''; $('cloudPairQR').removeAttribute('src'); }, Math.max(0, pairing.expires - Date.now()));
    } finally { $('cloudPairStart').disabled = false; }
  });
  if ($('cloudPairSubmit')) bind('cloudPairSubmit', async () => {
    if (!prepareClose()) return; $('cloudPairSubmit').disabled = true;
    try { await api.cloudPairDevice($('cloudPairCode').value); $('cloudPairCode').value = ''; } finally { displayCloud(await api.cloudStatus()); $('cloudPairSubmit').disabled = false; }
  });
  if ($('cloudDisconnect')) bind('cloudDisconnect', async () => {
    if (!prepareClose()) return;
    setCloudNotice('');
    await api.cloudDisconnect();
    editingCloudRepo = false;
    displayCloud(await api.cloudStatus());
  });
  if ($('cloudDevices')) bind('cloudDevices', async () => {
    const result = await api.cloudDevices(); $('cloudDeviceList').replaceChildren();
    for (const device of result.devices.filter(d => !d.revoked)) {
      const row = document.createElement('div'), name = document.createElement('span'), revoke = document.createElement('button');
      name.textContent = device.name + ' / ' + new Date(device.created).toLocaleDateString(); revoke.textContent = 'Disconnect';
      revoke.onclick = async () => { revoke.disabled = true; try { await api.cloudRevoke(device.id); row.remove(); } catch (e) { report(e); revoke.disabled = false; } };
      row.append(name, revoke); $('cloudDeviceList').append(row);
    }
    if (!$('cloudDeviceList').children.length) $('cloudDeviceList').textContent = 'No paired devices';
  });
  api.onCloud?.(displayCloud);
  api.cloudStatus().then(displayCloud).catch(report);
} else if (cloudButton) cloudButton.hidden = true;

const shareBtn = $('shareBtn'), shareMenuBtn = $('shareSettings'), shareDialog = $('shareDialog');
if (shareDialog && api.shareStatus) {
  if (shareBtn) shareBtn.hidden = false;
  if (shareMenuBtn) shareMenuBtn.hidden = false;
  let shareRequest = 0, shareNoteId = null;
  let shareState = { configured: false, url: '', share: null, dirty: false }, editingServer = false, shareBusy = false;

  const setShareNotice = (msg = '', error = false) => {
    const el = $('shareNotice');
    el.textContent = msg;
    el.classList.toggle('error', !!error);
  };

  const formatShareTime = ts => {
    if (!Number.isFinite(ts) || ts <= 0) return '';
    return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const renderShareDialog = () => {
    const showSetup = editingServer || !shareState.configured;
    $('shareSetup').hidden = !showSetup;
    $('shareUnpublished').hidden = showSetup || !!shareState.share;
    $('shareChoices').hidden = !shareState.conflict || showSetup;
    $('sharePublished').hidden = showSetup || !shareState.share;
    $('shareConfigCancel').hidden = !shareState.configured;
    if (showSetup) {
      if (!$('shareServiceUrl').value && shareState.url) $('shareServiceUrl').value = shareState.url;
    } else if (shareState.share) {
      $('shareUrlInput').value = shareState.share.url || '';
      const when = formatShareTime(shareState.share.publishedAt || shareState.share.updated);
      $('shareSnapshotMeta').textContent = shareState.conflict ? 'Waiting for a version choice.'
        : shareState.offline || shareState.dirty ? 'Local changes are waiting to be published.'
        : when
        ? `Public read-only link / Auto-synced ${when}. Edits update automatically on this link.`
        : 'Public read-only link / Edits update automatically on this link.';
    }
    for (const id of ['sharePublish', 'shareRevoke', 'shareConfigSave', 'shareCopyLink', 'shareOpenLink', 'shareUseLocal', 'shareUseRemote']) {
      const el = $(id); if (el) el.disabled = shareBusy;
    }
  };

  const copyShareUrl = async url => {
    if (!url) return false;
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      const input = $('shareUrlInput');
      if (input) { input.focus(); input.select(); }
      return false;
    }
  };

  const openShareDialog = async () => {
    if (!note) return;
    if (!prepareClose()) { shake($('status')); return; }
    dismiss($('menu'));
    const id = note.id, request = ++shareRequest;
    shareNoteId = id;
    const current = () => request === shareRequest && note?.id === id;
    shareState = { configured: false, url: '', share: null, dirty: false };
    $('shareUrlInput').value = '';
    $('shareSnapshotMeta').textContent = '';
    editingServer = false;
    setShareNotice('Checking share status…');
    shareBusy = true;
    renderShareDialog();
    $('shareSetup').hidden = true;
    shareDialog.showModal();
    try {
      const result = await api.shareGet(id);
      if (!current()) return;
      shareState = result;
      setShareNotice(result.warning || '', !!result.warning);
    } catch (error) {
      const st = await api.shareStatus().catch(() => ({ configured: false, url: '' }));
      if (!current()) return;
      shareState = { ...st, share: null, dirty: false };
      setShareNotice(error.message || String(error), true);
    } finally {
      if (current()) { shareBusy = false; renderShareDialog(); }
    }
  };

  const runShareAction = async fn => {
    if (shareBusy || note?.id !== shareNoteId) return;
    shareBusy = true;
    renderShareDialog();
    const request = shareRequest, id = shareNoteId;
    const current = () => request === shareRequest && note?.id === id;
    try { await fn(current, id); }
    catch (error) { if (current()) setShareNotice(error.message || String(error), true); }
    finally { if (current()) { shareBusy = false; renderShareDialog(); } }
  };

  if (shareBtn) bind('shareBtn', openShareDialog);
  if (shareMenuBtn) bind('shareSettings', openShareDialog);
  bind('shareClose', () => closeDialog(shareDialog));
  shareDialog.addEventListener('cancel', e => { e.preventDefault(); closeDialog(shareDialog); });
  shareDialog.addEventListener('click', e => { if (e.target === shareDialog) closeDialog(shareDialog); });

  const openServerConfig = () => {
    editingServer = true;
    $('shareServiceUrl').value = shareState.url || '';
    $('shareAccessKey').value = '';
    setShareNotice('');
    renderShareDialog();
  };
  bind('shareEditServerA', openServerConfig);
  bind('shareEditServerB', openServerConfig);
  bind('shareConfigCancel', () => { editingServer = false; setShareNotice(''); renderShareDialog(); });

  bind('shareConfigSave', () => runShareAction(async (current, id) => {
    const res = await api.shareConfigure({
      url: $('shareServiceUrl').value,
      adminKey: $('shareAccessKey').value,
    });
    if (!current()) return;
    $('shareAccessKey').value = '';
    editingServer = false;
    shareState = { ...shareState, ...res };
    const state = await api.shareGet(id);
    if (!current()) return;
    shareState = state;
    setShareNotice(state.warning || 'Share server saved', !!state.warning);
  }));

  for (const [button, resolve] of [['shareUseLocal', 'local'], ['shareUseRemote', 'remote']]) {
    bind(button, () => runShareAction(async (current, id) => {
      if (!shareState.conflict || !prepareClose()) return;
      if (!current()) return;
      const result = await api.sharePublish(id, { resolve, version: shareState.share.publishedAt });
      if (!current()) return;
      shareState = result;
      setShareNotice(result.warning || 'Both versions saved. Check All notes for the copy.', !!result.warning);
      await synchronize();
    }));
  }
  bind('sharePublish', () => runShareAction(async (current, id) => {
    if (!note || !prepareClose()) return;
    setShareNotice('Creating link…');
    if (!current()) return;
    const result = await api.sharePublish(id);
    if (!current()) return;
    shareState = result;
    if (shareState.conflict) { setShareNotice(shareState.warning, true); return; }
    const copied = await copyShareUrl(shareState.share?.url);
    if (current()) setShareNotice(copied ? 'Share link created and copied to clipboard' : 'Share link created');
  }));

  bind('shareCopyLink', async () => {
    if (shareBusy || shareNoteId !== note?.id) return;
    const request = shareRequest;
    const copied = await copyShareUrl(shareState.share?.url);
    if (request === shareRequest && shareNoteId === note?.id) setShareNotice(copied ? 'Link copied to clipboard' : 'Select and copy the link above');
  });

  bind('shareOpenLink', async () => {
    if (shareBusy || shareNoteId !== note?.id) return;
    if (shareState.share?.url) await api.external?.(shareState.share.url);
  });

  bind('shareRevoke', () => runShareAction(async (current, id) => {
    if (!note) return;
    setShareNotice('Stopping share…');
    const result = await api.shareRevoke(id);
    if (!current()) return;
    shareState = result;
    setShareNotice('Link stopped / visitors can no longer view this note');
  }));
}

const wsBtn = $('workspaceOpen'), wsMenuBtn = $('workspaceAttach'), wsDialog = $('workspaceDialog');
if (wsBtn && api.showWorkspace) {
  wsBtn.hidden = false;
  bind('workspaceOpen', () => { flush(); return api.showWorkspace(); });
}
if (wsMenuBtn && wsDialog && api.workspaceBoards && api.workspaceAttach) {
  wsMenuBtn.hidden = false;
  const openWsDialog = async () => {
    if (!note || !prepareClose()) return;
    dismiss($('menu'));
    const data = await api.workspaceBoards();
    const sel = $('workspaceDestSelect');
    sel.replaceChildren();
    const pageOpt = document.createElement('option');
    pageOpt.value = 'page'; pageOpt.textContent = 'Notes';
    sel.append(pageOpt);
    await refreshList();
    pageOptions(sel, note.id);
    if (data.currentItem?.parentId) sel.value = 'page:' + data.currentItem.parentId;
    for (const b of data.boards || []) {
      for (const col of b.columns || []) {
        const opt = document.createElement('option');
        opt.value = `board:${b.id}:${col.id}`;
        opt.textContent = `${b.name} → ${col.name}`;
        if (data.currentItem?.boardId === b.id && data.currentItem?.props?.[b.groupBy] === col.id) opt.selected = true;
        sel.append(opt);
      }
    }
    $('workspaceDialogDesc').textContent = data.currentItem
      ? 'Choose a page path or board for this note.'
      : 'Move this sticky into Notes. Choose its page or board.';
    wsDialog.showModal();
  };
  bind('workspaceAttach', openWsDialog);
  bind('workspaceDialogClose', () => closeDialog(wsDialog));
  wsDialog.addEventListener('cancel', e => { e.preventDefault(); closeDialog(wsDialog); });
  wsDialog.addEventListener('click', e => { if (e.target === wsDialog) closeDialog(wsDialog); });
  bind('workspaceAttachConfirm', async () => {
    if (!note || !prepareClose()) return;
    const val = $('workspaceDestSelect').value;
    if (val === 'page' || val.startsWith('page:')) {
      await api.workspaceAttach({ mode: 'page', parentId: val.slice(5) || null, open: true });
    } else if (val.startsWith('board:')) {
      const [, boardId, columnId] = val.split(':');
      await api.workspaceAttach({ mode: 'board', boardId, columnId, open: true });
    }
    closeDialog(wsDialog);
    await refreshList();
  });
  bind('workspaceOpenDirect', async () => {
    closeDialog(wsDialog);
    await api.showWorkspace({ noteId: note?.id });
  });
}

installSearch({
  getData: api.searchData,
  prepare: () => prepareClose(),
  navigate: async target => {
    closeTitleFolderMenu();
    closeCardMenu();
    dismiss($('drawer'));
    dismiss($('menu'));
    if (api.platform !== 'web' && target.loose) {
      if (note?.id !== target.noteId && prepareClose()) {
        const data = await api.switch(target.noteId, { fromSearch:true });
        if (data) showNote(data);
      }
      return;
    }
    await api.searchOpen(target);
  },
});
