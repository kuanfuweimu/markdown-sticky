import { Editor } from '@tiptap/core';
import { richExtensions } from './editors.js';
import { clampTone, palette, flipTone } from './tone.js';
import { foldAll, getFolds, outlineKey } from './outline.js';
import { MindmapView } from './mindmap-view.js';
import { SHARE_TOKEN_RE, SHARE_ASSET_FILE_RE, extractTitle } from './share-protocol.js';

const $ = id => document.getElementById(id);

function parseToken() {
  const pathMatch = location.pathname.match(/^\/s\/([A-Za-z0-9_-]{16,64})\/?$/);
  if (pathMatch && SHARE_TOKEN_RE.test(pathMatch[1])) return pathMatch[1];
  const queryToken = new URLSearchParams(location.search).get('t') || '';
  return SHARE_TOKEN_RE.test(queryToken) ? queryToken : '';
}

function initialView() {
  const v = new URLSearchParams(location.search).get('view');
  return v === 'mindmap' ? 'mindmap' : 'outline';
}

function formatSnapshotDate(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  try {
    return 'Updated ' + new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

let currentTone = 0;
let editor = null;
let mindmap = null;
let view = initialView();
let snapshotMarkdown = '';
let snapshotTitle = 'Shared note';
let mapFrame = 0;

function applyTone(tone) {
  currentTone = clampTone(tone);
  const { dark, vars } = palette(currentTone);
  for (const [k, v] of Object.entries(vars)) document.body.style.setProperty('--' + k, v);
  document.body.style.colorScheme = dark ? 'dark' : 'light';
  const themeBtn = $('shareTheme');
  if (themeBtn) {
    themeBtn.classList.toggle('isDark', dark);
    themeBtn.setAttribute('aria-pressed', String(dark));
    themeBtn.title = dark ? 'Light mode' : 'Dark mode';
    themeBtn.setAttribute('aria-label', dark ? 'Light mode' : 'Dark mode');
  }
}

function setStateMessage(title, body = '') {
  $('shareState').hidden = false;
  $('shareStateTitle').textContent = title;
  $('shareStateBody').textContent = body;
  $('rich').hidden = true;
  $('mindmap').hidden = true;
  $('shareControls').hidden = true;
}

function updateFoldButton() {
  const btn = $('shareFoldAll');
  if (!btn || !editor) return;
  const st = outlineKey.getState(editor.state);
  const hasItems = (st?.items?.length || 0) > 0;
  btn.hidden = !hasItems;
  if (!hasItems) return;
  const anyOpen = st.items.some(it => !st.folded.has(it.pos));
  btn.textContent = anyOpen ? 'Fold all' : 'Expand all';
}

function updateChrome() {
  const map = view === 'mindmap';
  $('shareViewOutline').classList.toggle('active', !map);
  $('shareViewOutline').setAttribute('aria-selected', String(!map));
  $('shareViewMindmap').classList.toggle('active', map);
  $('shareViewMindmap').setAttribute('aria-selected', String(map));
  $('shareOutlineTools').hidden = map;
  $('shareMapTools').hidden = !map;
  $('rich').hidden = map;
  $('mindmap').hidden = !map;
  $('shareHint').textContent = map
    ? 'Wheel or pinch to zoom · Drag background to pan · Click badges to fold'
    : 'Switch between Outline and Mind Map · Click arrows to fold branches';
  updateFoldButton();
}

function scheduleMap() {
  if (!mapFrame) {
    mapFrame = requestAnimationFrame(() => {
      mapFrame = 0;
      if (view === 'mindmap') drawMindmap();
    });
  }
}

function drawMindmap() {
  if (!editor) return;
  mindmap ||= new MindmapView($('mindmap'), {
    editor: () => editor,
    readOnly: () => true,
    title: snapshotTitle,
    onOpen: pos => setView('outline', pos),
  });
  mindmap.title = snapshotTitle;
  mindmap.render();
}

function setView(next, pos = null) {
  if (!editor) return;
  const target = next === 'mindmap' ? 'mindmap' : 'outline';
  if (target === view && pos == null) return;
  view = target;
  updateChrome();
  try {
    const u = new URL(location.href);
    if (view === 'mindmap') u.searchParams.set('view', 'mindmap');
    else u.searchParams.delete('view');
    history.replaceState(null, '', u.pathname + u.search);
  } catch {}
  if (view === 'mindmap') {
    drawMindmap();
    $('mindmap').focus({ preventScroll: true });
  } else {
    $('mindmap').replaceChildren();
    if (pos != null) {
      const limit = editor.state.doc.content.size;
      editor.commands.setTextSelection(Math.min(pos + 1, limit));
      requestAnimationFrame(() => editor.commands.scrollIntoView());
    }
  }
}

function installReadOnlyImageResolver(token) {
  window.notes = {
    resolveImage(raw) {
      if (typeof raw !== 'string') return '';
      const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      const match = cleaned.match(/^assets\/([a-f0-9-]{36}\.(?:png|jpe?g|gif|webp|bmp|avif))$/i);
      if (!match || !SHARE_ASSET_FILE_RE.test(match[1])) return '';
      return `/api/share/${encodeURIComponent(token)}/assets/${encodeURIComponent(match[1])}`;
    },
  };
}

function mountSnapshot(token, data) {
  snapshotMarkdown = typeof data.content === 'string' ? data.content : '';
  snapshotTitle = (typeof data.title === 'string' && data.title.trim()) ? data.title.trim() : extractTitle(snapshotMarkdown);
  applyTone(data.tone ?? 0);
  $('shareTitle').textContent = snapshotTitle;
  document.title = `${snapshotTitle} · MulaNotes`;
  $('shareMeta').textContent = formatSnapshotDate(data.publishedAt || data.updated);
  $('shareStatus').textContent = 'Read-only snapshot';
  $('shareState').hidden = true;
  $('shareControls').hidden = false;

  installReadOnlyImageResolver(token);

  if (editor) {
    editor.destroy();
    $('rich').replaceChildren();
  }
  editor = new Editor({
    element: $('rich'),
    extensions: richExtensions(),
    content: snapshotMarkdown,
    contentType: 'markdown',
    editable: false,
    editorProps: {
      attributes: { 'aria-label': snapshotTitle, 'aria-readonly': 'true', spellcheck: 'false' },
    },
    onTransaction: ({ transaction }) => {
      if (transaction.getMeta(outlineKey)) {
        updateFoldButton();
        if (view === 'mindmap') scheduleMap();
      }
    },
  });

  updateChrome();
  if (view === 'mindmap') drawMindmap();
}

function bindEvents() {
  $('shareViewOutline').onclick = () => setView('outline');
  $('shareViewMindmap').onclick = () => setView('mindmap');
  $('shareTheme').onclick = () => applyTone(flipTone(currentTone));
  $('shareZoomIn').onclick = () => mindmap?.zoomBy(1.2);
  $('shareZoomOut').onclick = () => mindmap?.zoomBy(1 / 1.2);
  $('shareZoomReset').onclick = () => mindmap?.setZoom(1);
  $('shareFoldAll').onclick = () => {
    if (!editor) return;
    const st = outlineKey.getState(editor.state);
    const anyOpen = (st?.items || []).some(it => !st.folded.has(it.pos));
    foldAll(editor, anyOpen);
    updateFoldButton();
  };
  $('shareCopyMd').onclick = async () => {
    const btn = $('shareCopyMd');
    try {
      await navigator.clipboard.writeText(snapshotMarkdown);
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy MD'; }, 1600);
    } catch {
      btn.textContent = 'Copy failed';
      setTimeout(() => { btn.textContent = 'Copy MD'; }, 1600);
    }
  };
  $('rich').addEventListener('click', e => {
    const img = e.target.closest?.('img.note-image');
    if (img && img.src) {
      $('imagePreview').src = img.src;
      $('imagePreview').alt = img.alt || '';
      $('imageDialog').showModal();
      return;
    }
    const link = e.target.closest?.('a');
    if (link) {
      const href = link.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      } else {
        e.preventDefault();
      }
    }
  });
  $('imageDialogClose').onclick = () => $('imageDialog').close();
  $('imageDialog').addEventListener('click', e => { if (e.target === $('imageDialog')) $('imageDialog').close(); });
  document.addEventListener('keydown', e => {
    if (!editor) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      setView(view === 'mindmap' ? 'outline' : 'mindmap');
    } else if (view === 'mindmap' && (e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
      e.preventDefault();
      if (e.key === '0') mindmap?.setZoom(1);
      else mindmap?.zoomBy(e.key === '-' ? 1 / 1.2 : 1.2);
    }
  });
}

async function boot() {
  applyTone(0);
  bindEvents();
  const token = parseToken();
  if (!token) {
    setStateMessage('MulaNotes Share', 'Open a shared note link (/s/…) to read its Outline and Mind Map.');
    $('shareStatus').textContent = 'No note selected';
    return;
  }
  try {
    const response = await fetch(`/api/share/${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (!response.ok) {
      setStateMessage('Link unavailable', 'This shared note does not exist or sharing has been stopped.');
      $('shareStatus').textContent = 'Link unavailable';
      return;
    }
    const data = await response.json();
    mountSnapshot(token, data);
  } catch {
    setStateMessage('Could not load shared note', 'Check your connection and try reloading.');
    $('shareStatus').textContent = 'Load failed';
  }
}

window.__shareDebug = {
  getView: () => view,
  getFolds: () => editor ? getFolds(editor.state) : [],
  getMarkdown: () => snapshotMarkdown,
};

boot();
