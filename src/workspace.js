import { installSearch } from './global-search.js';
import { decide, inform, deletionError } from './decision.js';
import { Editor } from '@tiptap/core';
import { richExtensions, requiresSource, indentRich, outdentRich } from './editors.js';
import { autoHeadingLevel } from './outline.js';
import { MindmapView } from './mindmap-view.js';
import { ReferCanvas } from './refer-canvas.js';

const api = window.workspace;
const $ = id => document.getElementById(id);

let snap = { boards: [], items: {}, pages: [], unassignedNotes: [], referBoards: [] };
let activeMode = 'board'; // 'refer' | 'board' | 'page'
let activeBoardId = null;
let activeReferId = null;
let activePageId = null;
let activePeekId = null;
let boardFilter = '';
let dragCardId = null;
let dragBoardId = null;
let dragReferId = null;
let dragPageId = null;
const collapsedPages = new Set();
const collapsedRefers = new Set();

function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode;
  try { localStorage.setItem('mulanotes:workspace-theme', mode); } catch {}
  try { api?.setTheme?.(mode); } catch {}
}

function initTheme() {
  const q = new URLSearchParams(location.search).get('theme');
  let saved = null;
  try { saved = localStorage.getItem('mulanotes:workspace-theme'); } catch {}
  applyTheme(saved || q || 'dark');
}

const PLUS_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

const SYNC_ICONS = {
  local: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
  saving: '<svg class="spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  readonly: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  error: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/></svg>',
};

function statusTone(opt) {
  const raw = `${opt?.id || ''} ${opt?.name || ''}`.toLowerCase();
  if (/\b(done|complete|completed|finished)\b|已完成|完成/.test(raw)) return 'done';
  if (/\b(doing|progress|in progress|active|working)\b|进行中/.test(raw)) return 'doing';
  if (/\b(todo|not started|backlog|planned|open)\b|未开始|待办/.test(raw)) return 'todo';
  return 'neutral';
}

function isStatusProp(prop) {
  return !!prop && (prop.id === 'status' || String(prop.name || '').trim().toLowerCase() === 'status');
}

function makeStatusDot(opt) {
  const dot = document.createElement('span');
  dot.className = `statusDot status-${statusTone(opt)}`;
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

function closeAllStatusMenus(except = null) {
  document.querySelectorAll('.statusMenu:not([hidden])').forEach(menu => {
    if (menu !== except) {
      menu.hidden = true;
      menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
    }
  });
}

document.addEventListener('click', e => {
  if (!e.target?.closest?.('.statusPicker')) closeAllStatusMenus();
});

function openConfirm({ title = 'Confirm', message = '', confirmLabel = 'Delete' }) {
  return new Promise(resolve => {
    const dlg = $('confirmDialog');
    if (!dlg) return resolve(true);
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    $('confirmOk').textContent = confirmLabel;
    const done = ok => {
      cleanup();
      if (dlg.open) dlg.close();
      resolve(ok);
    };
    const onOk = () => done(true);
    const onCancel = e => { if (e?.preventDefault) e.preventDefault(); done(false); };
    const onBackdrop = e => { if (e.target === dlg) done(false); };
    const cleanup = () => {
      $('confirmOk').removeEventListener('click', onOk);
      $('confirmCancel').removeEventListener('click', onCancel);
      $('confirmClose').removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onCancel);
      dlg.removeEventListener('click', onBackdrop);
    };
    $('confirmOk').addEventListener('click', onOk);
    $('confirmCancel').addEventListener('click', onCancel);
    $('confirmClose').addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onCancel);
    dlg.addEventListener('click', onBackdrop);
    dlg.showModal();
  });
}

function openPrompt({ title, label, allowEmpty = false, placeholder = '', defaultValue = '', confirmLabel = 'Create' }) {
  return new Promise(resolve => {
    const dlg = $('promptDialog');
    $('promptTitle').textContent = title;
    const input = $('promptInput');
    $('promptLabel').firstChild.textContent = label;
    input.required = !allowEmpty;
    input.placeholder = placeholder;
    input.value = defaultValue;
    dlg.querySelector('button[type="submit"]').textContent = confirmLabel;

    const done = val => {
      cleanup();
      if (dlg.open) dlg.close();
      resolve(val);
    };
    const onSubmit = e => { e.preventDefault(); done(input.value.trim() || (allowEmpty ? '' : null)); };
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

function setLeadingH1InMarkdown(md, rawTitle) {
  const clean = String(rawTitle || '').replace(/[\r\n]+/g, ' ').trim();
  const text = String(md || '');
  const match = text.match(/^# [^\r\n]*(\r?\n|$)/);
  if (clean) {
    if (match) return `# ${clean}${match[1] || ''}${text.slice(match[0].length)}`;
    return `# ${clean}\n\n${text}`;
  }
  if (match) return text.slice(match[0].length).replace(/^\r?\n/, '');
  return text;
}

class NoteEditorPanel {
  constructor({ titleInput, propsHost, richHost, sourceEl = null, sourceToggleBtn = null, mindmapHost, statusEl, viewToggleBtn, insertImageBtn, formatSelector, mapSelector = null, mapToolsEl = null, containerEl = null, subpagesHost = null, breadcrumbHost = null, onNoteIdChanged = null }) {
    Object.assign(this, {
      titleInput, propsHost, richHost, sourceEl, sourceToggleBtn, mindmapHost, statusEl,
      viewToggleBtn, insertImageBtn, formatSelector, mapSelector, mapToolsEl, containerEl, subpagesHost, breadcrumbHost, onNoteIdChanged,
    });
    this.noteId = null;
    this.revision = null;
    this.readOnly = false;
    this.rawContent = '';
    this.cleanDoc = null;
    this.view = 'outline'; // 'outline' | 'source' | 'mindmap'
    this.dirty = false;
    this.dirtySeq = 0;
    this.generation = 0;
    this.request = 0;
    this.saving = false;
    this.saveTimer = null;
    this.editor = null;
    this.mindmap = null;
    this.applying = false;
    this.lastCompositionEndAt = 0;

    this.richHost.addEventListener('compositionend', () => {
      this.lastCompositionEndAt = Date.now();
    });

    this.titleInput.addEventListener('input', () => {
      if (this.applying) return;
      if (this.view === 'source' && this.sourceEl) {
        this.applying = true;
        try {
          this.rawContent = setLeadingH1InMarkdown(this.sourceEl.value, this.titleInput.value);
          this.sourceEl.value = this.rawContent;
        } finally { this.applying = false; }
        this.markDirty();
        return;
      }
      if (!this.editor || this.readOnly) return;
      this.applying = true;
      try { setLeadingH1(this.editor, this.titleInput.value); }
      finally { this.applying = false; }
      this.markDirty();
    });
    this.titleInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.view === 'source') this.sourceEl?.focus();
        else this.editor?.commands.focus('start');
      }
    });

    this.sourceEl?.addEventListener('input', () => {
      if (this.applying) return;
      this.rawContent = this.sourceEl.value;
      if (document.activeElement !== this.titleInput) {
        this.titleInput.value = markdownToTitle(this.rawContent);
      }
      this.markDirty();
    });

    this.sourceEl?.addEventListener('keydown', e => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const el = this.sourceEl;
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const val = el.value;
        el.value = val.slice(0, start) + '  ' + val.slice(end);
        el.selectionStart = el.selectionEnd = start + 2;
        el.dispatchEvent(new Event('input'));
      }
    });

    this.sourceToggleBtn?.addEventListener('click', () => {
      this.setView(this.view === 'source' ? 'outline' : 'source');
    });

    this.viewToggleBtn?.addEventListener('click', () => {
      this.setView(this.view === 'mindmap' ? 'outline' : 'mindmap');
    });

    this.insertImageBtn?.addEventListener('click', async () => {
      if (!this.editor || this.readOnly) return;
      const target = this.editor;
      const picked = await api.pickImage();
      if (this.editor !== target || this.view !== 'outline') return;
      if (!picked?.length) return;
      for (const img of picked) {
        this.editor.chain().focus().insertContent({ type: 'image', attrs: { src: img.src, alt: img.alt || '' } }).run();
      }
      this.markDirty();
    });

    document.querySelectorAll(this.formatSelector).forEach(btn => {
      btn.addEventListener('click', () => this.applyFormat(btn.dataset.format || btn.dataset.peekFormat));
    });

    if (this.mapSelector) {
      document.querySelectorAll(this.mapSelector).forEach(btn => {
        btn.addEventListener('click', () => {
          if (!this.mindmap) return;
          const act = btn.dataset.pageMap || btn.dataset.peekMap;
          if (act === 'child' || act === 'sibling') this.mindmap.add(act);
          else if (act === 'edit') this.mindmap.startEdit(this.mindmap.current()?.n.pos);
          else if (act === 'delete') this.mindmap.remove();
        });
      });
    }

    this.richHost.addEventListener('click', e => {
      const a = e.target.closest('a');
      if (!a) return;
      e.preventDefault();
      if (e.altKey || e.shiftKey || !window.getSelection()?.isCollapsed) return;
      if (/^https?:\/\//i.test(a.href)) api.external?.(a.href);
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
    const target = this.editor;
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await api.saveImage({ bytes, mime: file.type, name: file.name });
      if (target !== this.editor || this.view !== 'outline') return;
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

  currentMarkdown() {
    if (this.view === 'source' && this.sourceEl) return this.sourceEl.value;
    if (this.readOnly || this.keepSource) return this.rawContent;
    return this.editor ? this.editor.getMarkdown() : this.rawContent;
  }

  syncRichFromRaw() {
    if (!this.editor) return;
    this.readOnly = requiresSource(this.rawContent);
    this.applying = true;
    try {
      this.editor.setEditable(!this.readOnly);
      this.editor.commands.setContent(this.rawContent, { contentType: 'markdown', emitUpdate: false });
      this.cleanDoc = this.editor.state.doc;
      this.titleInput.value = markdownToTitle(this.rawContent);
    } finally {
      this.applying = false;
    }
  }

  updateSourceToggleUi() {
    if (!this.sourceToggleBtn) return;
    const isSource = this.view === 'source';
    const isMap = this.view === 'mindmap';
    this.sourceToggleBtn.hidden = isMap;
    this.sourceToggleBtn.classList.toggle('active', isSource);
    this.sourceToggleBtn.classList.toggle('recommended', !isSource && this.readOnly);
    this.sourceToggleBtn.textContent = isSource ? (this.readOnly ? 'Preview' : 'Outline') : (this.readOnly ? 'Edit source' : 'Source');
    this.sourceToggleBtn.title = isSource
      ? 'Return to formatted view'
      : (this.readOnly ? 'Contains tables/HTML — click to edit Markdown source' : 'Edit raw Markdown source');
  }

  setView(next) {
    const prev = this.view;
    const target = next === 'mindmap' ? 'mindmap' : next === 'source' ? 'source' : 'outline';
    if (prev === 'source' && target !== 'source' && this.sourceEl) {
      this.rawContent = this.sourceEl.value;
      this.keepSource = true;
      this.syncRichFromRaw();
    } else if (prev !== 'source' && target === 'source') {
      if (!this.readOnly && !this.keepSource && this.editor) this.rawContent = this.editor.getMarkdown();
      if (this.sourceEl) {
        this.applying = true;
        try { this.sourceEl.value = this.rawContent; }
        finally { this.applying = false; }
      }
    }
    this.view = target;
    const isMap = this.view === 'mindmap';
    const isSource = this.view === 'source';
    this.richHost.hidden = isMap || isSource;
    if (this.sourceEl) this.sourceEl.hidden = !isSource;
    this.mindmapHost.hidden = !isMap;
    this.titleInput.disabled = !isSource && this.readOnly;
    for (const selector of [this.formatSelector, this.mapSelector].filter(Boolean)) {
      document.querySelectorAll(selector).forEach(b => { b.disabled = this.readOnly; });
    }
    if (this.insertImageBtn) this.insertImageBtn.disabled = this.readOnly || isMap || isSource;
    this.containerEl?.classList.toggle('mindmap-mode', isMap);
    const fmtWrap = this.mapToolsEl?.previousElementSibling;
    if (fmtWrap?.classList.contains('wsFormatTools')) fmtWrap.hidden = isMap || isSource;
    if (this.mapToolsEl) this.mapToolsEl.hidden = !isMap;
    if (this.viewToggleBtn) {
      this.viewToggleBtn.textContent = isMap ? 'Outline' : 'Mind map';
    }
    this.updateSourceToggleUi();
    if (isSource) {
      this.sourceEl?.focus({ preventScroll: true });
      if (!this.dirty) this.setStatus('Saved locally');
    } else if (isMap && this.editor) {
      if (!this.mindmap) {
        this.mindmap = new MindmapView(this.mindmapHost, {
          editor: () => this.editor,
          readOnly: () => this.readOnly,
          onOpen: () => this.setView('outline'),
          title: this.titleInput?.value?.trim() || 'Untitled',
        });
      } else {
        this.mindmap.title = this.titleInput?.value?.trim() || 'Untitled';
      }
      this.mindmap.render();
      this.mindmapHost.focus({ preventScroll: true });
    } else if (!this.dirty) {
      this.setStatus(this.readOnly ? 'Preview (contains tables/HTML — click Edit source to edit)' : 'Saved locally');
    }
  }

  setStatus(text, failed = false) {
    if (!this.statusEl) return;
    const raw = String(text || '');
    const lower = raw.toLowerCase();
    const kind = failed ? 'error' : lower.startsWith('saving') ? 'saving'
      : lower.startsWith('read-only') || lower.startsWith('preview') ? 'readonly'
      : lower.includes('fail') || lower.includes('error') ? 'error'
      : 'local';
    this.statusEl.dataset.state = kind;
    this.statusEl.title = raw || 'Saved locally';
    this.statusEl.setAttribute('aria-label', raw || 'Saved locally');
    if (failed) this.statusEl.textContent = raw;
    else this.statusEl.innerHTML = SYNC_ICONS[kind];
  }

  markDirty() {
    if (this.view !== 'source') this.keepSource = false;
    this.dirty = true;
    this.dirtySeq++;
    this.setStatus('Saving…');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 350);
  }

  finishLabel() {
    if (this.mindmap?.editing) this.mindmap.finishEdit(true, null, false);
  }

  acceptSave(res, md, seq) {
    if (!res?.ok) {
      this.setStatus(res?.error || 'Save failed', true);
      return false;
    }
    if (res.id && res.id !== this.noteId) {
      this.noteId = res.id;
      this.onNoteIdChanged?.(res.id);
      markEditing();
    }
    this.revision = res.revision;
    if (this.dirtySeq === seq) {
      this.rawContent = md;
      this.cleanDoc = this.editor?.state.doc || null;
      this.dirty = false;
      this.setStatus(res.conflict ? 'External edit kept. Saved a separate note.' : 'Saved locally');
    }
    return true;
  }

  flushSync() {
    this.finishLabel();
    clearTimeout(this.saveTimer);
    if (!this.dirty && this.noteId && !this.readOnly && !this.keepSource && this.view !== 'source' && this.editor && this.cleanDoc && !this.editor.state.doc.eq(this.cleanDoc)) {
      this.dirty = true;
      this.dirtySeq++;
    }
    if (!this.dirty || !this.noteId) return true;
    if (this.saving || !api.saveNoteSync) {
      void this.flush();
      return false;
    }
    try {
      const md = this.currentMarkdown();
      return this.acceptSave(api.saveNoteSync(this.noteId, md, this.revision), md, this.dirtySeq);
    } catch (err) {
      this.setStatus(err.message, true);
      return false;
    }
  }

  async flush() {
    clearTimeout(this.saveTimer);
    while (this.dirty && this.noteId) {
      if (!this.saving) {
        const generation = this.generation, seq = this.dirtySeq;
        const id = this.noteId, rev = this.revision, md = this.currentMarkdown();
        this.saving = (async () => {
          try {
            const res = await api.saveNote(id, md, rev);
            if (this.generation !== generation || this.noteId !== id) return false;
            return this.acceptSave(res, md, seq);
          } catch (err) {
            this.setStatus(err.message || 'Save failed', true);
            return false;
          }
        })().finally(() => { this.saving = null; });
      }
      if (!await this.saving) return false;
    }
    return true;
  }

  destroy() {
    this.request++;
    this.generation++;
    clearTimeout(this.saveTimer);
    this.editor?.destroy();
    this.editor = null;
    this.mindmap = null;
    this.mindmapHost.innerHTML = '';
    this.richHost.innerHTML = '';
    if (this.sourceEl) { this.sourceEl.value = ''; this.sourceEl.hidden = true; }
    this.noteId = null;
    markEditing();
    this.revision = null;
    this.rawContent = '';
    this.cleanDoc = null;
    this.dirty = false;
  }

  async load(noteId, { preserveView = false, refresh = false } = {}) {
    const request = ++this.request;
    if (this.noteId === noteId && !refresh) return true;
    if (!refresh) {
      this.finishLabel();
      if (!await this.flush() || request !== this.request) return false;
    }
    const seq = this.dirtySeq;
    const note = await api.readNote(noteId);
    if (request !== this.request || this.dirty || this.saving || this.dirtySeq !== seq ||
        this.editor?.view.composing || this.mindmap?.editing) return false;
    this.generation++;
    this.view = preserveView ? this.view : 'outline';
    this.noteId = note.id;
    markEditing();
    this.revision = note.revision;
    this.rawContent = note.content || '';
    this.keepSource = true;
    this.readOnly = requiresSource(this.rawContent);
    this.dirty = false;
    this.applying = true;
    try {
      this.titleInput.value = markdownToTitle(this.rawContent);
      if (this.sourceEl) this.sourceEl.value = this.rawContent;
      this.editor?.destroy();
      this.editor = new Editor({
        element: this.richHost,
        extensions: richExtensions(),
        editable: !this.readOnly,
        content: this.rawContent,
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
      this.cleanDoc = this.editor.state.doc;
    } finally {
      this.applying = false;
    }
    // New source is authoritative, never serialize the previous editor into it.
    this.setView(this.view);
    this.setStatus(this.readOnly && this.view !== 'source' ? 'Preview (contains tables/HTML — click Edit source to edit)' : 'Saved locally');
    this.renderProperties();
    this.renderExtras();
    return true;
  }

  async refreshIfClean() {
    if (!this.noteId || this.dirty || this.saving || this.editor?.view.composing || this.mindmap?.editing) return;
    if (Date.now() - this.lastCompositionEndAt < 320) return;
    if (!this.readOnly && !this.keepSource && this.view !== 'source' && this.editor && this.cleanDoc && !this.editor.state.doc.eq(this.cleanDoc)) {
      this.markDirty();
      return;
    }
    const id = this.noteId, seq = this.dirtySeq, req = this.request;
    try {
      const latest = await api.readNote(id);
      if (id !== this.noteId || seq !== this.dirtySeq || this.dirty || this.saving || req !== this.request || Date.now() - this.lastCompositionEndAt < 320) return;
      if (!this.readOnly && !this.keepSource && this.view !== 'source' && this.editor && this.cleanDoc && !this.editor.state.doc.eq(this.cleanDoc)) {
        this.markDirty();
        return;
      }
      if (latest.revision !== this.revision) {
        await this.load(id, { preserveView: true, refresh: true });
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
      const rootLabel = document.createElement('span');
      rootLabel.textContent = 'Notes /';
      this.breadcrumbHost.append(rootLabel);
      if (item?.boardId && !item.isPage) {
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

      if (prop.type === 'select' && isStatusProp(prop)) {
        const options = prop.options || [];
        const activeOpt = options.find(o => o.id === currentVal) || options[0] || { id: '', name: '—' };
        const picker = document.createElement('div');
        picker.className = 'statusPicker';
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'statusTrigger';
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        const labelSpan = document.createElement('span');
        labelSpan.className = 'statusLabel';
        labelSpan.textContent = activeOpt.name;
        const chev = document.createElement('span');
        chev.className = 'statusChev';
        chev.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
        trigger.append(makeStatusDot(activeOpt), labelSpan, chev);

        const menu = document.createElement('div');
        menu.className = 'statusMenu';
        menu.setAttribute('role', 'listbox');
        menu.hidden = true;
        for (const opt of options) {
          const itemBtn = document.createElement('button');
          itemBtn.type = 'button';
          itemBtn.className = 'statusOpt' + (opt.id === currentVal ? ' selected' : '');
          itemBtn.setAttribute('role', 'option');
          itemBtn.setAttribute('aria-selected', String(opt.id === currentVal));
          const optText = document.createElement('span');
          optText.textContent = opt.name;
          itemBtn.append(makeStatusDot(opt), optText);
          if (opt.id === currentVal) {
            const chk = document.createElement('span');
            chk.className = 'statusCheck';
            chk.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>';
            itemBtn.append(chk);
          }
          itemBtn.onclick = async e => {
            e.stopPropagation();
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            if (opt.id !== currentVal) {
              await api.updateProps(this.noteId, { [prop.id]: opt.id });
              await reloadSnapshot();
            }
          };
          menu.append(itemBtn);
        }
        trigger.onclick = e => {
          e.stopPropagation();
          const willOpen = menu.hidden;
          closeAllStatusMenus(willOpen ? menu : null);
          menu.hidden = !willOpen;
          trigger.setAttribute('aria-expanded', String(willOpen));
        };
        picker.append(trigger, menu);
        valEl.append(picker);
      } else if (prop.type === 'select') {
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
  sourceEl: $('pageSource'),
  sourceToggleBtn: $('pageSourceToggle'),
  mindmapHost: $('pageMindmap'),
  statusEl: $('pageSaveStatus'),
  viewToggleBtn: $('fullViewToggle'),
  insertImageBtn: $('pageInsertImage'),
  formatSelector: '[data-format]',
  mapSelector: '[data-page-map]',
  mapToolsEl: $('pageMapTools'),
  containerEl: $('pageView'),
  subpagesHost: $('pageSubpages'),
  breadcrumbHost: $('pageBreadcrumb'),
  onNoteIdChanged: id => { activePageId = id; },
});

const peekPanel = new NoteEditorPanel({
  titleInput: $('peekTitleInput'),
  propsHost: $('peekProps'),
  richHost: $('peekRich'),
  sourceEl: $('peekSource'),
  sourceToggleBtn: $('peekSourceToggle'),
  mindmapHost: $('peekMindmap'),
  statusEl: $('peekSaveStatus'),
  viewToggleBtn: $('peekViewToggle'),
  insertImageBtn: $('peekInsertImage'),
  formatSelector: '[data-peek-format]',
  mapSelector: '[data-peek-map]',
  mapToolsEl: $('peekMapTools'),
  containerEl: $('peekDrawer'),
  onNoteIdChanged: id => { activePeekId = id; },
});

function markEditing() {
  api.markEditing?.([fullPanel.noteId, peekPanel.noteId].filter(Boolean));
}

function currentBoard() {
  return snap.boards.find(b => b.id === activeBoardId) || snap.boards[0] || null;
}

function currentReferBoard() {
  const list = snap.referBoards || [];
  return list.find(b => b.id === activeReferId) || list[0] || null;
}

const referCanvas = new ReferCanvas({
  rootEl: $('referView'),
  viewportEl: $('referViewport'),
  worldEl: $('referWorld'),
  linesSvgEl: $('referLinesSvg'),
  guidesSvgEl: $('referGuidesSvg'),
  marqueeEl: $('referMarquee'),
  dockEl: $('referDock'),
  zoomLabelEl: $('referZoomLabel'),
  statusEl: $('referStatus'),
  lightboxEl: $('referLightbox'),
  contextMenuEl: $('referContextMenu'),
  api,
  openPrompt,
  onOpenBoard: id => showRefer(id),
  onMutated: () => reloadSnapshot(),
});

function renderReferHeader() {
  const rb = currentReferBoard();
  const topCtx = $('topContext');
  topCtx.replaceChildren();
  if (!rb) return;
  const list = snap.referBoards || [];
  const byId = new Map(list.map(b => [b.id, b]));
  const chain = [];
  let cur = rb;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    chain.unshift(cur);
    seen.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  const crumbs = document.createElement('div');
  crumbs.className = 'referBreadcrumbs';
  chain.forEach((b, idx) => {
    if (idx > 0) {
      const sep = document.createElement('span');
      sep.className = 'referCrumbSep';
      sep.textContent = '/';
      crumbs.append(sep);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'referCrumbBtn' + (idx === chain.length - 1 ? ' current' : '');
    btn.textContent = b.name;
    if (idx < chain.length - 1) btn.onclick = () => showRefer(b.id);
    crumbs.append(btn);
  });
  topCtx.append(crumbs);
}

function renderSidebar() {
  const rNav = $('referNav');
  if (rNav) {
    rNav.replaceChildren();
    const list = snap.referBoards || [];
    const byId = new Map(list.map(b => [b.id, b]));
    const byParent = new Map();
    for (const b of list) {
      const key = b.parentId && byId.has(b.parentId) ? b.parentId : '__root__';
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(b);
    }
    const clearNavDrops = () => document.querySelectorAll('.navRow.dropBefore,.navRow.dropAfter,.navRow.dragging').forEach(el => el.classList.remove('dropBefore', 'dropAfter', 'dragging'));
    const renderReferTree = (parentKey, depth) => {
      const children = byParent.get(parentKey) || [];
      for (const b of children) {
        const kids = byParent.get(b.id) || [];
        const row = document.createElement('div');
        row.className = 'navRow' + (activeMode === 'refer' && b.id === currentReferBoard()?.id ? ' active' : '');
        row.style.paddingLeft = `${8 + depth * 14}px`;
        row.dataset.referId = b.id;
        row.draggable = true;
        row.addEventListener('dragstart', e => {
          dragReferId = b.id;
          dragBoardId = null;
          dragPageId = null;
          row.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', b.id);
        });
        row.addEventListener('dragend', () => { dragReferId = null; clearNavDrops(); });
        row.addEventListener('dragover', e => {
          if (!dragReferId || dragReferId === b.id) return;
          e.preventDefault();
          const r = row.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          row.classList.toggle('dropBefore', !after);
          row.classList.toggle('dropAfter', after);
        });
        row.addEventListener('dragleave', () => row.classList.remove('dropBefore', 'dropAfter'));
        row.addEventListener('drop', async e => {
          if (!dragReferId || dragReferId === b.id) return;
          e.preventDefault();
          const r = row.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          const moving = dragReferId;
          dragReferId = null;
          clearNavDrops();
          const targetParent = parentKey === '__root__' ? null : parentKey;
          const siblings = (byParent.get(parentKey) || []).map(x => x.id).filter(id => id !== moving);
          const targetIdx = siblings.indexOf(b.id);
          siblings.splice(after ? targetIdx + 1 : targetIdx, 0, moving);
          await api.referReorderBoards?.(siblings, targetParent);
          await reloadSnapshot();
        });

        const toggle = document.createElement('button');
        toggle.className = 'navToggle';
        toggle.type = 'button';
        if (kids.length) {
          const isCollapsed = collapsedRefers.has(b.id);
          toggle.classList.toggle('expanded', !isCollapsed);
          toggle.setAttribute('aria-label', isCollapsed ? 'Expand sub-boards' : 'Collapse sub-boards');
          toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
          toggle.onclick = e => {
            e.stopPropagation();
            if (collapsedRefers.has(b.id)) collapsedRefers.delete(b.id);
            else collapsedRefers.add(b.id);
            renderSidebar();
          };
        } else {
          toggle.classList.add('leaf');
          toggle.disabled = true;
          toggle.setAttribute('aria-hidden', 'true');
        }
        const label = document.createElement('span');
        label.className = 'navLabel';
        label.textContent = b.name;
        const addChild = document.createElement('button');
        addChild.className = 'navAddChild';
        addChild.type = 'button';
        addChild.title = 'New sub-board';
        addChild.setAttribute('aria-label', 'New sub-board');
        addChild.innerHTML = PLUS_ICON_SVG;
        addChild.onclick = async e => {
          e.stopPropagation();
          const name = await openPrompt({ title: 'New Sub-board', label: 'Board name', placeholder: 'e.g. References' });
          if (!name) return;
          const created = await api.referCreateBoard({ name, parentId: b.id });
          collapsedRefers.delete(b.id);
          await reloadSnapshot();
          await showRefer(created.id);
        };
        row.append(toggle, label, addChild);
        row.onclick = () => showRefer(b.id);
        rNav.append(row);
        if (kids.length && !collapsedRefers.has(b.id)) renderReferTree(b.id, depth + 1);
      }
    };
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'navEmpty';
      empty.textContent = 'No Refer boards yet';
      rNav.append(empty);
    } else {
      renderReferTree('__root__', 0);
    }
  }

  const bNav = $('boardNav');
  bNav.replaceChildren();
  const clearNavDrops = () => document.querySelectorAll('.navRow.dropBefore,.navRow.dropAfter,.navRow.dragging').forEach(el => el.classList.remove('dropBefore', 'dropAfter', 'dragging'));
  for (const b of snap.boards) {
    const row = document.createElement('div');
    row.className = 'navRow' + (activeMode === 'board' && b.id === currentBoard()?.id ? ' active' : '');
    row.dataset.boardId = b.id;
    row.draggable = true;
    row.addEventListener('dragstart', e => {
      dragBoardId = b.id;
      dragPageId = null;
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', b.id);
    });
    row.addEventListener('dragend', () => { dragBoardId = null; clearNavDrops(); });
    row.addEventListener('dragover', e => {
      if (!dragBoardId || dragBoardId === b.id) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      row.classList.toggle('dropBefore', !after);
      row.classList.toggle('dropAfter', after);
    });
    row.addEventListener('dragleave', () => row.classList.remove('dropBefore', 'dropAfter'));
    row.addEventListener('drop', async e => {
      if (!dragBoardId || dragBoardId === b.id) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      const moving = dragBoardId;
      dragBoardId = null;
      clearNavDrops();
      const ids = snap.boards.map(x => x.id).filter(id => id !== moving);
      const targetIdx = ids.indexOf(b.id);
      ids.splice(after ? targetIdx + 1 : targetIdx, 0, moving);
      await api.reorderBoards?.(ids);
      await reloadSnapshot();
    });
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
      row.draggable = true;
      row.addEventListener('dragstart', e => {
        dragPageId = p.noteId;
        dragBoardId = null;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', p.noteId);
      });
      row.addEventListener('dragend', () => { dragPageId = null; clearNavDrops(); });
      row.addEventListener('dragover', e => {
        if (!dragPageId || dragPageId === p.noteId) return;
        e.preventDefault();
        const r = row.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        row.classList.toggle('dropBefore', !after);
        row.classList.toggle('dropAfter', after);
      });
      row.addEventListener('dragleave', () => row.classList.remove('dropBefore', 'dropAfter'));
      row.addEventListener('drop', async e => {
        if (!dragPageId || dragPageId === p.noteId) return;
        e.preventDefault();
        const r = row.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        const moving = dragPageId;
        dragPageId = null;
        clearNavDrops();
        const targetParent = parentKey === '__root__' ? null : parentKey;
        const siblings = (byParent.get(parentKey) || []).map(x => x.noteId).filter(id => id !== moving);
        const targetIdx = siblings.indexOf(p.noteId);
        siblings.splice(after ? targetIdx + 1 : targetIdx, 0, moving);
        await api.reorderPages?.(siblings, targetParent);
        await reloadSnapshot();
      });

      const toggle = document.createElement('button');
      toggle.className = 'navToggle';
      toggle.type = 'button';
      if (kids.length) {
        const isCollapsed = collapsedPages.has(p.noteId);
        toggle.classList.toggle('expanded', !isCollapsed);
        toggle.setAttribute('aria-label', isCollapsed ? 'Expand subpages' : 'Collapse subpages');
        toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
        toggle.onclick = e => {
          e.stopPropagation();
          if (collapsedPages.has(p.noteId)) collapsedPages.delete(p.noteId);
          else collapsedPages.add(p.noteId);
          renderSidebar();
        };
      } else {
        toggle.classList.add('leaf');
        toggle.disabled = true;
        toggle.setAttribute('aria-hidden', 'true');
      }

      const label = document.createElement('span');
      label.className = 'navLabel';
      label.textContent = p.title || 'Untitled';

      const addChild = document.createElement('button');
      addChild.className = 'navAddChild';
      addChild.type = 'button';
      addChild.title = 'Add subpage';
      addChild.setAttribute('aria-label', 'Add subpage');
      addChild.innerHTML = PLUS_ICON_SVG;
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
  if (!board) {
    activeBoardId = null;
    const ctx = $('topContext');
    ctx.replaceChildren();
    const emptyLabel = document.createElement('span');
    emptyLabel.className = 'crumb';
    emptyLabel.textContent = 'No boards yet';
    ctx.append(emptyLabel);
    $('groupBySelect').replaceChildren();
    const host = $('boardColumns');
    host.replaceChildren();
    const box = document.createElement('div');
    box.className = 'navEmpty';
    box.style.padding = '28px';
    const msg = document.createElement('p');
    msg.textContent = 'No boards yet. Create a board to organize notes in columns.';
    const btn = document.createElement('button');
    btn.className = 'pillBtn';
    btn.type = 'button';
    btn.textContent = '＋ New board';
    btn.onclick = async () => {
      const name = await openPrompt({ title: 'New Board', label: 'Board name', placeholder: 'e.g. Tasks, Reading List' });
      if (!name) return;
      const created = await api.createBoard({ name });
      await reloadSnapshot();
      await showBoard(created.id);
    };
    box.append(msg, btn);
    host.append(box);
    return;
  }
  activeBoardId = board.id;

  const ctx = $('topContext');
  ctx.replaceChildren();
  const titleIn = document.createElement('input');
  titleIn.className = 'boardTitleInput';
  titleIn.value = board.name;
  titleIn.title = 'Rename board';
  titleIn.maxLength = 80;
  titleIn.onchange = async () => {
    const name = titleIn.value.trim();
    if (!name || name === board.name) { titleIn.value = board.name; return; }
    try {
      await api.updateBoard(board.id, { name });
      await reloadSnapshot();
    } catch (err) { titleIn.value = board.name; await inform(err.message); }
  };
  titleIn.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') titleIn.value = board.name;
    if (e.key === 'Escape' || e.key === 'Enter') { e.stopPropagation(); titleIn.blur(); }
  };
  titleIn.setAttribute('aria-label', 'Board name');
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
        || (col.name || '').toLowerCase().includes(q)
        || (board.properties || []).some(prop => {
          const value = it.props?.[prop.id];
          return value != null && [value].flat().some(v => optionLabel(board, prop.id, v).toLowerCase().includes(q));
        });
    });

    const countEl = document.createElement('span');
    countEl.className = 'colCount';
    countEl.textContent = String(visibleIds.length);

    const addTopBtn = document.createElement('button');
    addTopBtn.className = 'iconBtn sideAddBtn';
    addTopBtn.type = 'button';
    addTopBtn.title = `Add card to ${col.name}`;
    addTopBtn.setAttribute('aria-label', `Add card to ${col.name}`);
    addTopBtn.innerHTML = PLUS_ICON_SVG;
    addTopBtn.onclick = () => promptAndCreateCard(board.id, col.id);

    const delColBtn = document.createElement('button');
    delColBtn.className = 'iconBtn';
    delColBtn.type = 'button';
    delColBtn.title = `Delete column "${col.name}"`;
    delColBtn.setAttribute('aria-label', `Delete column ${col.name}`);
    delColBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>';
    delColBtn.hidden = (board.columns || []).length <= 1;
    delColBtn.onclick = async () => {
      const ok = await openConfirm({
        title: `Delete column "${col.name}"?`,
        message: 'Cards in this column will move to the first column (no notes will be deleted).',
        confirmLabel: 'Delete column',
      });
      if (!ok) return;
      await api.deleteColumn(board.id, { propId: board.groupBy, optionId: col.id });
      await reloadSnapshot();
    };

    const groupProp = (board.properties || []).find(p => p.id === board.groupBy);
    if (isStatusProp(groupProp) || statusTone(col) !== 'neutral') {
      head.append(makeStatusDot(col));
    }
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

async function showRefer(referId) {
  if (activeMode === 'refer' && !referCanvas.canLeave()) return;
  if (!await closePeek()) return;
  fullPanel.finishLabel();
  if (!await fullPanel.flush() || fullPanel.dirty) return;
  if (fullPanel.noteId) fullPanel.destroy();
  fullPanel.request++;
  activeMode = 'refer';
  if (referId) activeReferId = referId;
  else if (!activeReferId || !(snap.referBoards || []).some(b => b.id === activeReferId)) {
    activeReferId = (snap.referBoards || [])[0]?.id || null;
  }
  if (!activeReferId) {
    const created = await api.referCreateBoard({ name: 'Refer' });
    activeReferId = created.id;
    snap = await api.snapshot();
  }
  $('referView').hidden = false;
  $('boardView').hidden = true;
  $('pageView').hidden = true;
  $('referControls').hidden = false;
  $('boardControls').hidden = true;
  $('pageControls').hidden = true;
  renderSidebar();
  renderReferHeader();
  referCanvas.setData(currentReferBoard(), snap.referBoards || []);
}

async function showBoard(boardId) {
  if (activeMode === 'refer' && !referCanvas.canLeave()) return;
  fullPanel.finishLabel();
  if (!await fullPanel.flush() || fullPanel.dirty) return;
  if (fullPanel.noteId) fullPanel.destroy();
  fullPanel.request++;
  activeMode = 'board';
  activeBoardId = boardId || currentBoard()?.id || null;
  $('referView').hidden = true;
  $('boardView').hidden = false;
  $('pageView').hidden = true;
  $('referControls').hidden = true;
  $('boardControls').hidden = false;
  $('pageControls').hidden = true;
  renderSidebar();
  renderBoard();
}

async function showPage(noteId) {
  if (activeMode === 'refer' && !referCanvas.canLeave()) return;
  if (!await closePeek()) return;
  if (!await fullPanel.load(noteId)) return;
  activeMode = 'page';
  activePageId = noteId;
  $('movePageBtn').hidden = !snap.items[noteId]?.isPage;
  $('referView').hidden = true;
  $('boardView').hidden = true;
  $('pageView').hidden = false;
  $('referControls').hidden = true;
  $('boardControls').hidden = true;
  $('pageControls').hidden = false;
  $('topContext').replaceChildren();
  renderSidebar();

}

async function openPeek(noteId) {
  if (!await peekPanel.load(noteId)) return;
  activePeekId = noteId;
  $('peekDrawer').hidden = false;
}

async function closePeek() {
  if (!activePeekId) { peekPanel.request++; return true; }
  const request = ++peekPanel.request;
  peekPanel.finishLabel();
  if (!await peekPanel.flush() || peekPanel.dirty || request !== peekPanel.request) return false;
  activePeekId = null;
  $('peekDrawer').hidden = true;
  peekPanel.destroy();
  return true;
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
    info.textContent = `${prop.name} (${prop.type})`;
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
    empty.textContent = 'No sticky notes to move.';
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
  if (!activeReferId || !(snap.referBoards || []).some(b => b.id === activeReferId)) {
    activeReferId = (snap.referBoards || [])[0]?.id || null;
  }
  renderSidebar();
  if (activeMode === 'refer') {
    const rb = currentReferBoard();
    if (rb) {
      renderReferHeader();
      referCanvas.setData(rb, snap.referBoards || []);
    } else {
      await showBoard(activeBoardId);
    }
  } else if (activeMode === 'board') {
    renderBoard();
    if (activePeekId) {
      if (snap.items[activePeekId]) await peekPanel.refreshIfClean();
      else if (!peekPanel.dirty) await closePeek();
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
$('newReferBtn').onclick = async () => {
  const name = await openPrompt({ title: 'New Refer Board', label: 'Board name', placeholder: 'e.g. Moodboard, Film Refs, Visual Direction' });
  if (!name) return;
  const created = await api.referCreateBoard({ name, parentId: null });
  await reloadSnapshot();
  await showRefer(created.id);
};
$('referRenameBtn').onclick = async () => {
  const rb = currentReferBoard();
  if (!rb) return;
  const name = await openPrompt({ title: 'Rename Refer Board', label: 'Board name', defaultValue: rb.name, confirmLabel: 'Save' });
  if (!name) return;
  await api.referUpdateBoard(rb.id, { name });
  await reloadSnapshot();
};
$('referTidyBtn').onclick = () => referCanvas.tidySelection();
$('referFitBtn').onclick = () => referCanvas.fitToContent(true);
$('referZoomIn').onclick = () => referCanvas.zoomBy(1.18);
$('referZoomOut').onclick = () => referCanvas.zoomBy(1 / 1.18);
$('referZoomReset').onclick = () => referCanvas.resetZoom();
$('deleteReferBtn').onclick = async () => {
  const rb = currentReferBoard();
  if (!rb) return;
  const ok = await openConfirm({
    title: `Delete Refer board "${rb.name}"?`,
    message: 'This deletes all cards and connector lines on this Refer board. Sub-boards move up one level.',
    confirmLabel: 'Delete Refer board',
  });
  if (!ok) return;
  const parentId = rb.parentId || null;
  await api.referDeleteBoard(rb.id);
  activeReferId = parentId;
  await reloadSnapshot();
  if (currentReferBoard()) await showRefer(currentReferBoard().id);
  else await showBoard(activeBoardId);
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
  const ok = await openConfirm({
    title: `Delete board "${board.name}"?`,
    message: 'This removes the board and detaches its cards from the board view. Your underlying Markdown notes stay intact.',
    confirmLabel: 'Delete board',
  });
  if (!ok) return;
  if (!await closePeek()) return;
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
  peekPanel.finishLabel();
  if (!await peekPanel.flush() || peekPanel.dirty) return;
  await api.popoutSticky(activePeekId);
};
$('peekDetachBtn').onclick = async () => {
  if (!activePeekId) return;
  const id = activePeekId;
  if (!await closePeek()) return;
  await api.detachFromBoard(id);
  await reloadSnapshot();
};
$('peekDeleteBtn').onclick = async () => {
  if (!activePeekId) return;
  const id = activePeekId;
  const title = snap.items[id]?.title || 'Untitled';
  const ok = await openConfirm({
    title: `Delete "${title}"?`,
    message: 'This moves the note file to the Recycle Bin. Shared links remain active until you stop sharing.',
    confirmLabel: 'Delete note',
  });
  if (!ok) return;
  peekPanel.finishLabel();
  if (!await peekPanel.flush() || peekPanel.noteId !== id || !await closePeek()) return;
  try { await api.deleteNote(id); } catch (err) { await deletionError(api, id, err); return; }
  await reloadSnapshot();
};

// Full Page actions
$('fullPopoutBtn').onclick = async () => {
  if (!activePageId) return;
  fullPanel.finishLabel();
  if (!await fullPanel.flush() || fullPanel.dirty) return;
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
$('movePageBtn').onclick = async () => {
  const id = activePageId;
  if (!id || !await fullPanel.flush() || fullPanel.noteId !== id) return;
  const valid = page => {
    const seen = new Set([id]);
    for (let cursor = page.noteId; cursor; cursor = snap.items[cursor]?.parentId) {
      if (seen.has(cursor)) return false;
      seen.add(cursor);
    }
    return true;
  };
  const options = [['root','Top level'], ...snap.pages.filter(valid).map(p => [p.noteId, p.title || 'Untitled'])];
  const parent = await decide('Move page to', { options, input: snap.items[id]?.parentId || 'root', accept: 'Move' });
  if (!parent || fullPanel.noteId !== id) return;
  try {
    await api.movePage(id, parent === 'root' ? null : parent);
    await reloadSnapshot();
  } catch (err) { await inform(err.message); }
};
$('fullRemoveBtn').onclick = async () => {
  if (!activePageId) return;
  const id = activePageId;
  fullPanel.finishLabel();
  if (!await fullPanel.flush() || fullPanel.dirty) return;
  await api.detachFromBoard(id);
  await api.removeFromPages(id);
  await reloadSnapshot();
  await showBoard(activeBoardId);
};
$('fullDeleteBtn').onclick = async () => {
  if (!activePageId) return;
  const id = activePageId;
  const title = snap.items[id]?.title || 'Untitled';
  const ok = await openConfirm({
    title: `Delete "${title}"?`,
    message: 'This moves the note file to the Recycle Bin. Shared links remain active until you stop sharing.',
    confirmLabel: 'Delete note',
  });
  if (!ok) return;
  fullPanel.finishLabel();
  if (!await fullPanel.flush() || fullPanel.dirty || fullPanel.noteId !== id) return;
  try { await api.deleteNote(id); } catch (err) { await deletionError(api, id, err); return; }
  await reloadSnapshot();
  await showBoard(activeBoardId);
};

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog.decision[open]')) return;
  if (e.key === 'Escape') {
    const openMenu = document.querySelector('.statusMenu:not([hidden])');
    if (openMenu) {
      closeAllStatusMenus();
      return;
    }
    if (activePeekId && !document.querySelector('dialog[open]')) {
      closePeek();
      return;
    }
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

window.addEventListener('beforeunload', e => {
  const page = fullPanel.flushSync(), peek = peekPanel.flushSync();
  if (!page || !peek || !referCanvas.canLeave()) { e.preventDefault(); e.returnValue = false; }
});

async function handleOpenTarget(target) {
  if (!target) return;
  await reloadSnapshot();
  if (target.fromSearch) {
    if (!await closePeek()) return;
    boardFilter = $('boardSearch').value = '';
    if (target.page) {
      const visited = new Set();
      for (let id = target.noteId; id && !visited.has(id); id = snap.items[id]?.parentId) {
        collapsedPages.delete(id);
        visited.add(id);
      }
    }
  }
  if (target.referId) {
    if (!snap.referBoards.some(b => b.id === target.referId)) return;
    await showRefer(target.referId);
    if (target.cardId) requestAnimationFrame(() => {
      if (activeReferId === target.referId) referCanvas.focusSearchCard(target.cardId);
    });
  } else if (target.noteId && snap.items[target.noteId]) {
    const it = snap.items[target.noteId];
    if (it.isPage && (target.page || !it.boardId)) {
      await showPage(target.noteId);
      if (target.fromSearch) [...document.querySelectorAll('[data-page-id]')].find(el => el.dataset.pageId === target.noteId)?.scrollIntoView?.({block:'nearest'});
    } else if (it.boardId) {
      await showBoard(it.boardId);
      if (activeMode !== 'board' || activeBoardId !== it.boardId) return;
      if (target.fromSearch) [...$('boardColumns').querySelectorAll('[data-note-id]')].find(el => el.dataset.noteId === target.noteId)?.scrollIntoView?.({block:'center',inline:'center'});
      await openPeek(target.noteId);
    }
    else await showPage(target.noteId);
  } else if (target.boardId) {
    await showBoard(target.boardId);
  }
}

// Subtle pointer-following caustic refraction on glass cards & columns
document.addEventListener('pointermove', e => {
  const el = e.target?.closest?.('.kCard, .kanbanCol, .pillBtn, .statusTrigger');
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width * 100).toFixed(1)}%`);
  el.style.setProperty('--my', `${((e.clientY - r.top) / r.height * 100).toFixed(1)}%`);
}, { passive: true });

initTheme();
api.onChanged?.(() => reloadSnapshot());
api.onOpenTarget?.(handleOpenTarget);
reloadSnapshot().then(() => {
  const params = new URLSearchParams(location.search);
  const targetRefer = params.get('referId');
  const targetNote = params.get('noteId');
  const targetBoard = params.get('boardId');
  if (params.get('fromSearch')) handleOpenTarget({fromSearch:true, page:params.has('page'), referId:targetRefer,
    cardId:params.get('cardId'), boardId:targetBoard, noteId:targetNote });
  else if (targetRefer) showRefer(targetRefer);
  else if (targetNote) handleOpenTarget({ noteId: targetNote });
  else if (targetBoard) showBoard(targetBoard);
  else showBoard(activeBoardId);
});

installSearch({
  getData: api.searchData,
  prepare: async () => {
    if (activeMode === 'refer' && !referCanvas.canLeave()) return false;
    for (const panel of [fullPanel,peekPanel]) {
      if (!panel.noteId) continue;
      panel.finishLabel();
      if (!await panel.flush() || panel.dirty) return false;
    }
    return true;
  },
  navigate: target => target.loose ? api.searchOpen(target) : handleOpenTarget({...target,fromSearch:true}),
});
