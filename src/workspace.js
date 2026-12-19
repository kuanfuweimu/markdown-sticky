import { Editor } from '@tiptap/core';
import { richExtensions, requiresSource, indentRich, outdentRich } from './editors.js';
import { autoHeadingLevel } from './outline.js';
import { MindmapView } from './mindmap-view.js';

const api = window.workspace;
const $ = id => document.getElementById(id);

let snap = { boards: [], items: {}, pages: [], unassignedNotes: [] };
let activeMode = 'board'; // 'board' | 'page'
let activeBoardId = null;
let activePageId = null;
let activePeekId = null;
let boardFilter = '';
let dragCardId = null;
const collapsedPages = new Set();

function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode;
  try { localStorage.setItem('mulanotes:workspace-theme', mode); } catch {}
}

function initTheme() {
  const q = new URLSearchParams(location.search).get('theme');
  let saved = null;
  try { saved = localStorage.getItem('mulanotes:workspace-theme'); } catch {}
  applyTheme(saved || q || 'dark');
}

function openPrompt({ title, label, placeholder = '', defaultValue = '', confirmLabel = 'Create' }) {
  return new Promise(resolve => {
    const dlg = $('promptDialog');
    $('promptTitle').textContent = title;
    const input = $('promptInput');
    $('promptLabel').firstChild.textContent = label;
    input.placeholder = placeholder;
    input.value = defaultValue;
    dlg.querySelector('button[type="submit"]').textContent = confirmLabel;

    const done = val => {
      cleanup();
      if (dlg.open) dlg.close();
      resolve(val);
    };
    const onSubmit = e => { e.preventDefault(); done(input.value.trim() || null); };
    const onCancel = e => { e.preventDefault(); done(null); };
    const onCloseBtn = () => done(null);
    const onBackdrop = e => { if (e.target === dlg) done(null); };
    const cleanup = () => {
      $('promptForm').removeEventListener('submit', onSubmit);
      dlg.removeEventListener('cancel', onCancel);
      $('promptClose').removeEventListener('click', onCloseBtn);
      $('promptCancel').removeEventListener('click', onCloseBtn);
      dlg.removeEventListener('click', onBackdrop);
    };

    $('promptForm').addEventListener('submit', onSubmit);
    dlg.addEventListener('cancel', onCancel);
    $('promptClose').addEventListener('click', onCloseBtn);
    $('promptCancel').addEventListener('click', onCloseBtn);
    dlg.addEventListener('click', onBackdrop);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

function markdownToTitle(content) {
  const firstLine = String(content || '').split(/\r?\n/).find(l => l.trim());
  if (!firstLine) return '';
  return firstLine.startsWith('# ') ? firstLine.slice(2).trim() : firstLine.replace(/^#+\s*/, '').trim();
}

function setLeadingH1(editor, rawTitle) {
  if (!editor) return;
  const clean = String(rawTitle || '').replace(/[\r\n]+/g, ' ').trim();
  const first = editor.state.doc.firstChild;
  const hasH1 = first && first.type.name === 'heading' && first.attrs.level === 1;
  const tr = editor.state.tr;
  if (clean) {
    const node = editor.state.schema.nodes.heading.create({ level: 1 }, editor.state.schema.text(clean));
    if (hasH1) tr.replaceWith(0, first.nodeSize, node);
    else tr.insert(0, node);
  } else if (hasH1) {
    tr.delete(0, first.nodeSize);
  }
  editor.view.dispatch(tr);
}

class NoteEditorPanel {
  constructor({ titleInput, propsHost, richHost, mindmapHost, statusEl, viewToggleBtn, insertImageBtn, formatSelector, subpagesHost = null, breadcrumbHost = null }) {
    Object.assign(this, {
      titleInput, propsHost, richHost, mindmapHost, statusEl,
      viewToggleBtn, insertImageBtn, formatSelector, subpagesHost, breadcrumbHost,
    });
    this.noteId = null;
    this.revision = null;
    this.readOnly = false;
    this.view = 'outline';
    this.dirty = false;
    this.saving = false;
    this.saveTimer = null;
    this.editor = null;
    this.mindmap = null;
    this.applying = false;

    this.titleInput.addEventListener('input', () => {
      if (!this.editor || this.readOnly || this.applying) return;
      this.applying = true;
      try { setLeadingH1(this.editor, this.titleInput.value); }
      finally { this.applying = false; }
      this.markDirty();
    });
    this.titleInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.editor?.commands.focus('start');
      }
    });

    this.viewToggleBtn?.addEventListener('click', () => {
      this.setView(this.view === 'mindmap' ? 'outline' : 'mindmap');
    });

    this.insertImageBtn?.addEventListener('click', async () => {
      if (!this.editor || this.readOnly) return;
      const picked = await api.pickImage();
      if (!picked?.length) return;
      for (const img of picked) {
        this.editor.chain().focus().insertContent({ type: 'image', attrs: { src: img.src, alt: img.alt || '' } }).run();
      }
      this.markDirty();
    });

    document.querySelectorAll(this.formatSelector).forEach(btn => {
      btn.addEventListener('click', () => this.applyFormat(btn.dataset.format || btn.dataset.peekFormat));
    });

    this.richHost.addEventListener('paste', e => {
      if (this.readOnly || !this.editor) return;
      const files = [...(e.clipboardData?.files || [])].filter(f => f.type?.startsWith('image/'));
      if (!files.length) return;
      if ((e.clipboardData?.getData?.('text/plain') || '').trim()) return;
      e.preventDefault();
      e.stopPropagation();
      this.importImages(files);
    }, true);
  }

  async importImages(files) {
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await api.saveImage({ bytes, mime: file.type, name: file.name });
      this.editor?.chain().focus().insertContent({ type: 'image', attrs: { src: saved.src, alt: '' } }).run();
    }
    this.markDirty();
  }

  applyFormat(kind) {
    if (!this.editor || this.readOnly) return;
    const ch = this.editor.chain().focus();
    if (kind === 'heading') {
      const level = autoHeadingLevel(this.editor.state);
      ch.toggleHeading({ level }).run();
    } else if (kind === 'bullet') ch.toggleBulletList().run();
    else if (kind === 'ordered') ch.toggleOrderedList().run();
    else if (kind === 'task') ch.toggleTaskList().run();
  }

  setView(next) {
    this.view = next === 'mindmap' ? 'mindmap' : 'outline';
    this.richHost.hidden = this.view === 'mindmap';
    this.mindmapHost.hidden = this.view !== 'mindmap';
    if (this.viewToggleBtn) {
      this.viewToggleBtn.textContent = this.view === 'mindmap' ? 'Outline' : 'Mind map';
    }
    if (this.view === 'mindmap' && this.editor) {
      if (!this.mindmap) {
        this.mindmap = new MindmapView(this.mindmapHost, {
          editor: () => this.editor,
          readOnly: () => this.readOnly,
          onOpen: () => this.setView('outline'),
        });
      }
      this.mindmap.render();
    }
  }

  setStatus(text) {
    if (this.statusEl) this.statusEl.textContent = text;
  }

  markDirty() {
    this.dirty = true;
    this.setStatus('Saving…');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 350);
  }

  async flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.dirty || !this.noteId || !this.editor || this.readOnly) return true;
    if (this.saving) return true;
    this.saving = true;
    try {
      const md = this.editor.getMarkdown();
      const res = await api.saveNote(this.noteId, md, this.revision);
      if (res?.ok) {
        this.revision = res.revision;
        this.dirty = false;
        this.setStatus('Saved · auto-syncing');
        return true;
      }
      this.setStatus(res?.error || 'Save failed');
      return false;
    } catch (err) {
      this.setStatus(err.message || 'Save failed');
      return false;
    } finally {
      this.saving = false;
    }
  }

  destroy() {
    clearTimeout(this.saveTimer);
    this.editor?.destroy();
    this.editor = null;
    this.mindmap = null;
    this.mindmapHost.innerHTML = '';
    this.richHost.innerHTML = '';
    this.noteId = null;
    this.revision = null;
    this.dirty = false;
  }

  async load(noteId, { preserveView = false } = {}) {
    if (this.noteId && this.noteId !== noteId) await this.flush();
    const note = await api.readNote(noteId);
    this.noteId = note.id;
    this.revision = note.revision;
    this.readOnly = requiresSource(note.content);
    this.dirty = false;
    this.applying = true;
    try {
      this.titleInput.value = markdownToTitle(note.content);
      this.titleInput.disabled = this.readOnly;
      this.editor?.destroy();
      this.editor = new Editor({
        element: this.richHost,
        extensions: richExtensions(),
        editable: !this.readOnly,
        content: note.content,
        contentType: 'markdown',
        editorProps: {
          handleKeyDown: (_view, e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              return e.shiftKey ? outdentRich(this.editor) : indentRich(this.editor);
            }
            return false;
          },
        },
        onUpdate: ({ editor }) => {
          if (this.applying) return;
          const first = editor.state.doc.firstChild;
          if (first && first.type.name === 'heading' && first.attrs.level === 1) {
            if (document.activeElement !== this.titleInput) this.titleInput.value = first.textContent;
          }
          if (this.view === 'mindmap') this.mindmap?.render();
          this.markDirty();
        },
      });
    } finally {
      this.applying = false;
    }
    if (!preserveView) this.setView('outline');
    else if (this.view === 'mindmap') this.mindmap?.render();
    this.setStatus(this.readOnly ? 'Read-only (tables/HTML)' : 'Synced');
    this.renderProperties();
    this.renderExtras();
  }

  async refreshIfClean() {
    if (!this.noteId || this.dirty || this.saving) return;
    try {
      const latest = await api.readNote(this.noteId);
      if (latest.revision !== this.revision) {
        await this.load(this.noteId, { preserveView: true });
      } else {
        this.renderProperties();
        this.renderExtras();
      }
    } catch {}
  }

  renderExtras() {
    if (!this.noteId) return;
    const item = snap.items[this.noteId];
    if (this.breadcrumbHost) {
      this.breadcrumbHost.replaceChildren();
      const chain = [];
      let cur = item;
      const seen = new Set();
      while (cur && !seen.has(cur.noteId)) {
        seen.add(cur.noteId);
        chain.unshift(cur);
        cur = cur.parentId ? snap.items[cur.parentId] : null;
      }
      if (item?.boardId) {
        const board = snap.boards.find(b => b.id === item.boardId);
        if (board) {
          const btn = document.createElement('button');
          btn.textContent = `${board.icon || '▦'} ${board.name}`;
          btn.onclick = () => showBoard(board.id);
          this.breadcrumbHost.append(btn);
          const sep = document.createElement('span'); sep.textContent = '/';
          this.breadcrumbHost.append(sep);
        }
      }
      chain.forEach((node, idx) => {
        if (idx > 0) {
          const sep = document.createElement('span'); sep.textContent = '/';
          this.breadcrumbHost.append(sep);
        }
        const btn = document.createElement('button');
        btn.textContent = node.title || 'Untitled';
        if (idx < chain.length - 1) btn.onclick = () => showPage(node.noteId);
        this.breadcrumbHost.append(btn);
      });
    }

    if (this.subpagesHost) {
      const children = snap.pages.filter(p => p.parentId === this.noteId);
      this.subpagesHost.replaceChildren();
      this.subpagesHost.hidden = !children.length;
      for (const child of children) {
        const chip = document.createElement('button');
        chip.className = 'subpageChip';
        chip.textContent = `📄 ${child.title || 'Untitled'}`;
        chip.onclick = () => showPage(child.noteId);
        this.subpagesHost.append(chip);
      }
    }
  }

  renderProperties() {
    if (!this.propsHost || !this.noteId) return;
    const item = snap.items[this.noteId];
    this.propsHost.replaceChildren();
    if (!item) return;

    const board = item.boardId ? snap.boards.find(b => b.id === item.boardId) : null;

    // Board assignment row (lets any Page join or switch a Board cleanly)
    const boardRow = document.createElement('div');
    boardRow.className = 'propRow';
    const bKey = document.createElement('div'); bKey.className = 'propKey'; bKey.textContent = 'Board';
    const bVal = document.createElement('div'); bVal.className = 'propVal';
    const bSel = document.createElement('select');
    const noneOpt = document.createElement('option'); noneOpt.value = ''; noneOpt.textContent = 'None (Page only)';
    bSel.append(noneOpt);
    for (const b of snap.boards) {
      const opt = document.createElement('option');
      opt.value = b.id; opt.textContent = b.name;
      if (b.id === item.boardId) opt.selected = true;
      bSel.append(opt);
    }
    bSel.onchange = async () => {
      if (bSel.value) await api.attachToBoard(this.noteId, bSel.value);
      else await api.detachFromBoard(this.noteId);
      await reloadSnapshot();
    };
    bVal.append(bSel);
    boardRow.append(bKey, bVal);
    this.propsHost.append(boardRow);

    if (!board) return;

    for (const prop of board.properties || []) {
      const row = document.createElement('div');
      row.className = 'propRow';
      const keyEl = document.createElement('div');
      keyEl.className = 'propKey';
      keyEl.textContent = prop.name;
      const valEl = document.createElement('div');
      valEl.className = 'propVal';
      const currentVal = item.props?.[prop.id];

      if (prop.type === 'select') {
        const sel = document.createElement('select');
        if (prop.id !== board.groupBy) {
          const empty = document.createElement('option'); empty.value = ''; empty.textContent = '—';
          sel.append(empty);
        }
        for (const opt of prop.options || []) {
          const o = document.createElement('option');
          o.value = opt.id; o.textContent = opt.name;
          if (currentVal === opt.id) o.selected = true;
          sel.append(o);
        }
        sel.onchange = async () => {
          await api.updateProps(this.noteId, { [prop.id]: sel.value });
          await reloadSnapshot();
        };
        valEl.append(sel);
      } else if (prop.type === 'multi_select') {
        const selected = Array.isArray(currentVal) ? currentVal : [];
        for (const tag of selected) {
          const chip = document.createElement('span');
          chip.className = 'tagChip';
          chip.textContent = tag;
          const rm = document.createElement('button');
          rm.type = 'button'; rm.textContent = '×'; rm.title = 'Remove tag';
          rm.onclick = async () => {
            const next = selected.filter(t => t !== tag);
            await api.updateProps(this.noteId, { [prop.id]: next.length ? next : null });
            await reloadSnapshot();
          };
          chip.append(rm);
          valEl.append(chip);
        }
        const addIn = document.createElement('input');
        addIn.type = 'text';
        addIn.className = 'tagAddInput';
        addIn.placeholder = '+ Tag';
        addIn.addEventListener('keydown', async e => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const v = addIn.value.trim();
          if (!v) return;
          addIn.value = '';
          const next = selected.includes(v) ? selected : [...selected, v];
          await api.addPropertyOption(board.id, { propId: prop.id, name: v });
          await api.updateProps(this.noteId, { [prop.id]: next });
          await reloadSnapshot();
        });
        valEl.append(addIn);
      } else if (prop.type === 'date') {
        const dateIn = document.createElement('input');
        dateIn.type = 'date';
        dateIn.value = typeof currentVal === 'string' ? currentVal : '';
        dateIn.onchange = async () => {
          await api.updateProps(this.noteId, { [prop.id]: dateIn.value || null });
          await reloadSnapshot();
        };
        valEl.append(dateIn);
      } else if (prop.type === 'checkbox') {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!currentVal;
        cb.onchange = async () => {
          await api.updateProps(this.noteId, { [prop.id]: cb.checked });
          await reloadSnapshot();
        };
        valEl.append(cb);
      } else {
        const txt = document.createElement('input');
        txt.type = 'text';
        txt.value = typeof currentVal === 'string' ? currentVal : '';
        txt.placeholder = 'Empty';
        txt.onchange = async () => {
          await api.updateProps(this.noteId, { [prop.id]: txt.value.trim() || null });
          await reloadSnapshot();
        };
        valEl.append(txt);
      }

      row.append(keyEl, valEl);
      this.propsHost.append(row);
    }
  }
}

const fullPanel = new NoteEditorPanel({
  titleInput: $('pageTitleInput'),
  propsHost: $('pageProps'),
  richHost: $('pageRich'),
  mindmapHost: $('pageMindmap'),
  statusEl: $('pageSaveStatus'),
  viewToggleBtn: $('fullViewToggle'),
  insertImageBtn: $('pageInsertImage'),
  formatSelector: '[data-format]',
  subpagesHost: $('pageSubpages'),
  breadcrumbHost: $('pageBreadcrumb'),
});

const peekPanel = new NoteEditorPanel({
  titleInput: $('peekTitleInput'),
  propsHost: $('peekProps'),
  richHost: $('peekRich'),
  mindmapHost: $('peekMindmap'),
  statusEl: $('peekSaveStatus'),
  viewToggleBtn: $('peekViewToggle'),
  insertImageBtn: $('peekInsertImage'),
  formatSelector: '[data-peek-format]',
});

function currentBoard() {
  return snap.boards.find(b => b.id === activeBoardId) || snap.boards[0] || null;
}

function renderSidebar() {
  const bNav = $('boardNav');
  bNav.replaceChildren();
  for (const b of snap.boards) {
    const row = document.createElement('div');
    row.className = 'navRow' + (activeMode === 'board' && b.id === currentBoard()?.id ? ' active' : '');
    row.dataset.boardId = b.id;
    const icon = document.createElement('span'); icon.textContent = b.icon || '▦';
    const label = document.createElement('span'); label.className = 'navLabel'; label.textContent = b.name;
    row.append(icon, label);
    row.onclick = () => showBoard(b.id);
    bNav.append(row);
  }

  const pNav = $('pageNav');
  pNav.replaceChildren();
  const byParent = new Map();
  for (const p of snap.pages) {
    const key = p.parentId && snap.items[p.parentId]?.isPage ? p.parentId : '__root__';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(p);
  }

  const renderTree = (parentKey, depth) => {
    const children = byParent.get(parentKey) || [];
    for (const p of children) {
      const kids = byParent.get(p.noteId) || [];
      const row = document.createElement('div');
      row.className = 'navRow' + (activeMode === 'page' && activePageId === p.noteId ? ' active' : '');
      row.style.paddingLeft = `${8 + depth * 14}px`;
      row.dataset.pageId = p.noteId;

      const toggle = document.createElement('button');
      toggle.className = 'navToggle';
      toggle.type = 'button';
      if (kids.length) {
        const isCollapsed = collapsedPages.has(p.noteId);
        toggle.textContent = isCollapsed ? '▸' : '▾';
        toggle.onclick = e => {
          e.stopPropagation();
          if (collapsedPages.has(p.noteId)) collapsedPages.delete(p.noteId);
          else collapsedPages.add(p.noteId);
          renderSidebar();
        };
      } else {
        toggle.textContent = '·';
        toggle.disabled = true;
      }

      const label = document.createElement('span');
      label.className = 'navLabel';
      label.textContent = p.title || 'Untitled';

      const addChild = document.createElement('button');
      addChild.className = 'navAddChild';
      addChild.type = 'button';
      addChild.title = 'Add subpage';
      addChild.textContent = '＋';
      addChild.onclick = async e => {
        e.stopPropagation();
        const title = await openPrompt({ title: 'New subpage', label: 'Page title', placeholder: 'Untitled subpage' });
        if (!title) return;
        const created = await api.createPage({ parentId: p.noteId, title });
        collapsedPages.delete(p.noteId);
        await reloadSnapshot();
        await showPage(created.note.id);
      };

      row.append(toggle, label, addChild);
      row.onclick = () => showPage(p.noteId);
      pNav.append(row);

      if (kids.length && !collapsedPages.has(p.noteId)) renderTree(p.noteId, depth + 1);
    }
  };
  renderTree('__root__', 0);
  if (!snap.pages.length) {
    const empty = document.createElement('div');
    empty.className = 'navEmpty';
    empty.textContent = 'No pages yet';
    pNav.append(empty);
  }
}

function optionLabel(board, propId, value) {
  const prop = (board.properties || []).find(p => p.id === propId);
  if (!prop) return String(value || '');
  if (prop.type === 'select') {
    return (prop.options || []).find(o => o.id === value)?.name || '';
  }
  return String(value || '');
}

function renderBoard() {
  const board = currentBoard();
  if (!board) return;
  activeBoardId = board.id;

  const ctx = $('topContext');
  ctx.replaceChildren();
  const titleIn = document.createElement('input');
  titleIn.className = 'boardTitleInput';
  titleIn.value = board.name;
  titleIn.setAttribute('aria-label', 'Board name');
  titleIn.onchange = async () => {
    const clean = titleIn.value.trim();
    if (!clean) { titleIn.value = board.name; return; }
    await api.updateBoard(board.id, { name: clean });
    await reloadSnapshot();
  };
  ctx.append(titleIn);

  const gSel = $('groupBySelect');
  gSel.replaceChildren();
  for (const prop of (board.properties || []).filter(p => p.type === 'select')) {
    const opt = document.createElement('option');
    opt.value = prop.id; opt.textContent = prop.name;
    if (prop.id === board.groupBy) opt.selected = true;
    gSel.append(opt);
  }

  const host = $('boardColumns');
  host.replaceChildren();
  const q = boardFilter.trim().toLowerCase();

  for (const col of board.columns || []) {
    const colEl = document.createElement('section');
    colEl.className = 'kanbanCol';
    colEl.dataset.columnId = col.id;

    const head = document.createElement('div');
    head.className = 'colHead';

    const nameIn = document.createElement('input');
    nameIn.className = 'colName';
    nameIn.value = col.name;
    nameIn.setAttribute('aria-label', 'Column name');
    nameIn.onchange = async () => {
      const next = nameIn.value.trim();
      if (!next) { nameIn.value = col.name; return; }
      await api.renameColumn(board.id, { propId: board.groupBy, optionId: col.id, name: next });
      await reloadSnapshot();
    };

    const visibleIds = col.cardIds.filter(nid => {
      const it = snap.items[nid];
      if (!it) return false;
      if (!q) return true;
      return (it.title || '').toLowerCase().includes(q)
        || (it.preview || '').toLowerCase().includes(q)
        || JSON.stringify(it.props || {}).toLowerCase().includes(q);
    });

    const countEl = document.createElement('span');
    countEl.className = 'colCount';
    countEl.textContent = String(visibleIds.length);

    const addTopBtn = document.createElement('button');
    addTopBtn.className = 'iconBtn';
    addTopBtn.type = 'button';
    addTopBtn.title = `Add card to ${col.name}`;
    addTopBtn.textContent = '＋';
    addTopBtn.onclick = () => promptAndCreateCard(board.id, col.id);

    const delColBtn = document.createElement('button');
    delColBtn.className = 'iconBtn';
    delColBtn.type = 'button';
    delColBtn.title = 'Delete column';
    delColBtn.textContent = '×';
    delColBtn.hidden = (board.columns || []).length <= 1;
    delColBtn.onclick = async () => {
      await api.deleteColumn(board.id, { propId: board.groupBy, optionId: col.id });
      await reloadSnapshot();
    };

    head.append(nameIn, countEl, addTopBtn, delColBtn);

    const cardsEl = document.createElement('div');
    cardsEl.className = 'colCards';

    colEl.addEventListener('dragover', e => {
      if (!dragCardId) return;
      e.preventDefault();
      colEl.classList.add('dropTarget');
    });
    colEl.addEventListener('dragleave', e => {
      if (!colEl.contains(e.relatedTarget)) colEl.classList.remove('dropTarget');
    });
    colEl.addEventListener('drop', async e => {
      if (!dragCardId) return;
      e.preventDefault();
      colEl.classList.remove('dropTarget');
      const cardId = dragCardId;
      dragCardId = null;
      await api.moveCard(board.id, { noteId: cardId, toColumnId: col.id, toIndex: -1 });
      await reloadSnapshot();
    });

    visibleIds.forEach((nid, index) => {
      const it = snap.items[nid];
      if (!it) return;
      const card = document.createElement('article');
      card.className = 'kCard';
      card.draggable = true;
      card.dataset.noteId = nid;

      card.addEventListener('dragstart', e => {
        dragCardId = nid;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', nid);
      });
      card.addEventListener('dragend', () => {
        dragCardId = null;
        card.classList.remove('dragging');
        document.querySelectorAll('.dropBefore,.dropTarget').forEach(el => el.classList.remove('dropBefore', 'dropTarget'));
      });
      card.addEventListener('dragover', e => {
        if (!dragCardId || dragCardId === nid) return;
        e.preventDefault();
        e.stopPropagation();
        card.classList.add('dropBefore');
      });
      card.addEventListener('dragleave', () => card.classList.remove('dropBefore'));
      card.addEventListener('drop', async e => {
        if (!dragCardId || dragCardId === nid) return;
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('dropBefore');
        colEl.classList.remove('dropTarget');
        const moving = dragCardId;
        dragCardId = null;
        await api.moveCard(board.id, { noteId: moving, toColumnId: col.id, toIndex: index });
        await reloadSnapshot();
      });

      const title = document.createElement('div');
      title.className = 'kCardTitle';
      title.textContent = it.title || 'Untitled';
      card.append(title);

      if (it.preview) {
        const prev = document.createElement('div');
        prev.className = 'kCardPreview';
        prev.textContent = it.preview;
        card.append(prev);
      }

      const meta = document.createElement('div');
      meta.className = 'kCardMeta';
      for (const prop of board.properties || []) {
        if (prop.id === board.groupBy) continue;
        const val = it.props?.[prop.id];
        if (val === undefined || val === null || val === '' || val === false) continue;
        if (prop.type === 'multi_select' && Array.isArray(val)) {
          for (const t of val.slice(0, 3)) {
            const p = document.createElement('span'); p.className = 'pill'; p.textContent = t; meta.append(p);
          }
        } else if (prop.type === 'select') {
          const lbl = optionLabel(board, prop.id, val);
          if (lbl) { const p = document.createElement('span'); p.className = 'pill'; p.textContent = lbl; meta.append(p); }
        } else if (prop.type === 'checkbox') {
          const p = document.createElement('span'); p.className = 'pill'; p.textContent = `✓ ${prop.name}`; meta.append(p);
        } else {
          const p = document.createElement('span'); p.className = 'pill'; p.textContent = String(val); meta.append(p);
        }
      }
      if (it.todoTotal > 0) {
        const todo = document.createElement('span');
        todo.className = 'pill todoDone';
        todo.textContent = it.todoDone === it.todoTotal ? `✓ ${it.todoTotal}/${it.todoTotal}` : `${it.todoDone}/${it.todoTotal}`;
        meta.append(todo);
      }
      if (meta.children.length) card.append(meta);

      card.onclick = () => openPeek(nid);
      cardsEl.append(card);
    });

    const addBottomBtn = document.createElement('button');
    addBottomBtn.className = 'colAddCard';
    addBottomBtn.type = 'button';
    addBottomBtn.textContent = '＋ New card';
    addBottomBtn.onclick = () => promptAndCreateCard(board.id, col.id);

    colEl.append(head, cardsEl, addBottomBtn);
    host.append(colEl);
  }
}

async function promptAndCreateCard(boardId, columnId) {
  const title = await openPrompt({ title: 'New card', label: 'Card title', placeholder: 'Write a task or note title…' });
  if (!title) return;
  const created = await api.createCard(boardId, { columnId, title });
  await reloadSnapshot();
  await openPeek(created.note.id);
}

async function showBoard(boardId) {
  await fullPanel.flush();
  activeMode = 'board';
  activeBoardId = boardId || currentBoard()?.id || null;
  $('boardView').hidden = false;
  $('pageView').hidden = true;
  $('boardControls').hidden = false;
  $('pageControls').hidden = true;
  renderSidebar();
  renderBoard();
}

async function showPage(noteId) {
  await closePeek();
  activeMode = 'page';
  activePageId = noteId;
  $('boardView').hidden = true;
  $('pageView').hidden = false;
  $('boardControls').hidden = true;
  $('pageControls').hidden = false;
  $('topContext').replaceChildren();
  renderSidebar();
  await fullPanel.load(noteId);
}

async function openPeek(noteId) {
  activePeekId = noteId;
  $('peekDrawer').hidden = false;
  await peekPanel.load(noteId);
}

async function closePeek() {
  if (!activePeekId) return;
  await peekPanel.flush();
  activePeekId = null;
  $('peekDrawer').hidden = true;
  peekPanel.destroy();
}

function renderPropertyDialog() {
  const board = currentBoard();
  if (!board) return;
  const list = $('propList');
  list.replaceChildren();
  for (const prop of board.properties || []) {
    const row = document.createElement('div');
    row.className = 'propItemRow';
    const info = document.createElement('span');
    info.textContent = `${prop.name} · ${prop.type}`;
    const del = document.createElement('button');
    del.className = 'pillBtn dangerText';
    del.type = 'button';
    del.textContent = 'Remove';
    del.disabled = prop.id === board.groupBy && (board.properties || []).filter(p => p.type === 'select').length <= 1;
    del.onclick = async () => {
      await api.deleteProperty(board.id, prop.id);
      await reloadSnapshot();
      renderPropertyDialog();
    };
    row.append(info, del);
    list.append(row);
  }
}

function openStickyPicker() {
  const destSel = $('pickerDestSelect');
  destSel.replaceChildren();
  const pageOpt = document.createElement('option');
  pageOpt.value = 'pages'; pageOpt.textContent = 'Pages (root)';
  destSel.append(pageOpt);
  for (const b of snap.boards) {
    for (const col of b.columns || []) {
      const opt = document.createElement('option');
      opt.value = `board:${b.id}:${col.id}`;
      opt.textContent = `${b.name} → ${col.name}`;
      if (activeMode === 'board' && b.id === currentBoard()?.id && col === b.columns[0]) opt.selected = true;
      destSel.append(opt);
    }
  }
  const list = $('stickyPickerList');
  list.replaceChildren();
  if (!snap.unassignedNotes.length) {
    const empty = document.createElement('div');
    empty.className = 'navEmpty';
    empty.textContent = 'All active sticky notes are already in your Workspace.';
    list.append(empty);
  } else {
    for (const n of snap.unassignedNotes) {
      const btn = document.createElement('button');
      btn.className = 'stickyPickItem';
      btn.type = 'button';
      const strong = document.createElement('strong'); strong.textContent = n.title || 'Untitled';
      const sub = document.createElement('span'); sub.textContent = n.preview || 'Empty note';
      btn.append(strong, sub);
      btn.onclick = async () => {
        const dest = destSel.value;
        if (dest === 'pages') {
          await api.attachToPages(n.id, null);
          $('stickyPickerDialog').close();
          await reloadSnapshot();
          await showPage(n.id);
        } else if (dest.startsWith('board:')) {
          const [, boardId, colId] = dest.split(':');
          await api.attachToBoard(n.id, boardId, colId);
          $('stickyPickerDialog').close();
          await reloadSnapshot();
          await showBoard(boardId);
          await openPeek(n.id);
        }
      };
      list.append(btn);
    }
  }
  $('stickyPickerDialog').showModal();
}

async function reloadSnapshot() {
  snap = await api.snapshot();
  if (!activeBoardId || !snap.boards.some(b => b.id === activeBoardId)) {
    activeBoardId = snap.boards[0]?.id || null;
  }
  renderSidebar();
  if (activeMode === 'board') {
    renderBoard();
    if (activePeekId) {
      if (snap.items[activePeekId]) await peekPanel.refreshIfClean();
      else await closePeek();
    }
  } else if (activeMode === 'page') {
    if (activePageId && snap.items[activePageId]) {
      await fullPanel.refreshIfClean();
    } else {
      await showBoard(activeBoardId);
    }
  }
}

// Wire toolbar & dialog events
$('themeToggle').onclick = () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
$('sidebarToggle').onclick = () => {
  const collapsed = $('sidebar').classList.toggle('collapsed');
  $('sidebarToggle').setAttribute('aria-expanded', String(!collapsed));
};
$('newBoardBtn').onclick = async () => {
  const name = await openPrompt({ title: 'New Board', label: 'Board name', placeholder: 'e.g. Q1 Projects' });
  if (!name) return;
  const created = await api.createBoard({ name });
  await reloadSnapshot();
  await showBoard(created.id);
};
$('newPageBtn').onclick = async () => {
  const title = await openPrompt({ title: 'New Page', label: 'Page title', placeholder: 'e.g. Design System Notes' });
  if (!title) return;
  const created = await api.createPage({ parentId: null, title });
  await reloadSnapshot();
  await showPage(created.note.id);
};
$('pullStickyBtn').onclick = openStickyPicker;
$('stickyPickerClose').onclick = () => $('stickyPickerDialog').close();

$('groupBySelect').onchange = async e => {
  const board = currentBoard();
  if (!board) return;
  await api.updateBoard(board.id, { groupBy: e.target.value });
  await reloadSnapshot();
};
$('boardSearch').oninput = e => {
  boardFilter = e.target.value;
  renderBoard();
};
$('addColumnBtn').onclick = async () => {
  const board = currentBoard();
  if (!board) return;
  const name = await openPrompt({ title: 'Add column', label: 'Column name', placeholder: 'e.g. Review, Blocked' });
  if (!name) return;
  await api.addColumn(board.id, { propId: board.groupBy, name });
  await reloadSnapshot();
};
$('deleteBoardBtn').onclick = async () => {
  const board = currentBoard();
  if (!board) return;
  await closePeek();
  await api.deleteBoard(board.id);
  activeBoardId = null;
  await reloadSnapshot();
};

$('managePropsBtn').onclick = () => {
  renderPropertyDialog();
  $('propDialog').showModal();
};
$('propDialogClose').onclick = () => $('propDialog').close();
$('newPropType').onchange = e => {
  const showOpts = e.target.value === 'select' || e.target.value === 'multi_select';
  $('newPropOptsRow').hidden = !showOpts;
};
$('addPropForm').onsubmit = async e => {
  e.preventDefault();
  const board = currentBoard();
  if (!board) return;
  const name = $('newPropName').value.trim();
  const type = $('newPropType').value;
  const options = $('newPropOpts').value.split(',').map(s => s.trim()).filter(Boolean);
  await api.addProperty(board.id, { name, type, options });
  $('newPropName').value = '';
  $('newPropOpts').value = '';
  await reloadSnapshot();
  renderPropertyDialog();
};

// Side Peek actions
$('peekCloseBtn').onclick = closePeek;
$('peekExpandBtn').onclick = () => { if (activePeekId) showPage(activePeekId); };
$('peekPopoutBtn').onclick = async () => {
  if (!activePeekId) return;
  await peekPanel.flush();
  await api.popoutSticky(activePeekId);
};
$('peekDetachBtn').onclick = async () => {
  if (!activePeekId) return;
  const id = activePeekId;
  await closePeek();
  await api.detachFromBoard(id);
  await reloadSnapshot();
};
$('peekDeleteBtn').onclick = async () => {
  if (!activePeekId) return;
  const id = activePeekId;
  await closePeek();
  await api.deleteNote(id);
  await reloadSnapshot();
};

// Full Page actions
$('fullPopoutBtn').onclick = async () => {
  if (!activePageId) return;
  await fullPanel.flush();
  await api.popoutSticky(activePageId);
};
$('fullAddSubpageBtn').onclick = async () => {
  if (!activePageId) return;
  const title = await openPrompt({ title: 'New subpage', label: 'Page title', placeholder: 'Untitled subpage' });
  if (!title) return;
  const created = await api.createPage({ parentId: activePageId, title });
  await reloadSnapshot();
  await showPage(created.note.id);
};
$('fullRemoveBtn').onclick = async () => {
  if (!activePageId) return;
  const id = activePageId;
  await fullPanel.flush();
  await api.detachFromBoard(id);
  await api.removeFromPages(id);
  await reloadSnapshot();
  await showBoard(activeBoardId);
};
$('fullDeleteBtn').onclick = async () => {
  if (!activePageId) return;
  const id = activePageId;
  await fullPanel.flush();
  await api.deleteNote(id);
  await reloadSnapshot();
  await showBoard(activeBoardId);
};

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && activePeekId && !document.querySelector('dialog[open]')) {
    closePeek();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
    if (activePeekId) { e.preventDefault(); peekPanel.setView(peekPanel.view === 'mindmap' ? 'outline' : 'mindmap'); }
    else if (activeMode === 'page') { e.preventDefault(); fullPanel.setView(fullPanel.view === 'mindmap' ? 'outline' : 'mindmap'); }
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (activePeekId) peekPanel.flush();
    if (activeMode === 'page') fullPanel.flush();
  }
});

window.addEventListener('beforeunload', () => {
  fullPanel.flush();
  peekPanel.flush();
});

async function handleOpenTarget(target) {
  if (!target) return;
  await reloadSnapshot();
  if (target.noteId && snap.items[target.noteId]) {
    const it = snap.items[target.noteId];
    if (it.isPage && !it.boardId) await showPage(target.noteId);
    else if (it.boardId) { await showBoard(it.boardId); await openPeek(target.noteId); }
    else await showPage(target.noteId);
  } else if (target.boardId) {
    await showBoard(target.boardId);
  }
}

initTheme();
api.onChanged?.(() => reloadSnapshot());
api.onOpenTarget?.(handleOpenTarget);
reloadSnapshot().then(() => {
  const params = new URLSearchParams(location.search);
  const targetNote = params.get('noteId');
  const targetBoard = params.get('boardId');
  if (targetNote) handleOpenTarget({ noteId: targetNote });
  else if (targetBoard) showBoard(targetBoard);
  else showBoard(activeBoardId);
});
