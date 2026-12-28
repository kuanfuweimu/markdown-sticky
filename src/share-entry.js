import { decide } from './decision.js';
import { Editor } from '@tiptap/core';
import { richExtensions, requiresSource } from './editors.js';
import { clampTone, palette, flipTone } from './tone.js';
import { foldAll, outlineKey } from './outline.js';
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

let shareToken = '';
let currentTone = 0;
let editor = null;
let mindmap = null;
let view = initialView();
let snapshotVersion = null;
let snapshotMarkdown = '';
let draftMarkdown = '';
let snapshotTitle = 'Shared note';
let noteRequiresSource = false;
let mapFrame = 0;

let authConfig = { googleEnabled: false, googleClientId: '', keyAuthEnabled: false, signedIn: false, user: null };
let editMode = false;
let dirty = false;
let saving = false;
let gisLoaded = false;

function setFooterStatus(text, isError = false) {
  const el = $('shareStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function setAuthNotice(msg = '') {
  const el = $('authNotice');
  if (!el) return;
  el.textContent = msg;
  el.hidden = !msg;
}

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

function updateAuthUI() {
  const signedIn = Boolean(authConfig.signedIn && authConfig.user);
  if ($('shareSignInBtn')) $('shareSignInBtn').hidden = signedIn || !(authConfig.keyAuthEnabled || authConfig.googleEnabled);
  if ($('shareUserBadge')) $('shareUserBadge').hidden = !signedIn;
  if ($('shareEditToggle')) $('shareEditToggle').hidden = !signedIn || noteRequiresSource;
  if ($('shareSaveBtn')) {
    $('shareSaveBtn').hidden = !signedIn || !editMode;
    $('shareSaveBtn').disabled = saving || !dirty;
    $('shareSaveBtn').textContent = saving ? 'Saving…' : dirty ? 'Save' : 'Saved';
  }
  if ($('shareSignOutBtn')) $('shareSignOutBtn').hidden = !signedIn;

  if (signedIn && authConfig.user) {
    const nameEl = $('shareUserName');
    if (nameEl) nameEl.textContent = authConfig.user.name || authConfig.user.email || 'Owner';
    const avatarEl = $('shareUserAvatar');
    if (avatarEl) {
      if (authConfig.user.picture) {
        avatarEl.src = authConfig.user.picture;
        avatarEl.hidden = false;
      } else {
        avatarEl.hidden = true;
      }
    }
  }
  if ($('shareEditToggle')) {
    $('shareEditToggle').textContent = editMode ? 'Preview' : 'Edit';
    $('shareEditToggle').classList.toggle('editing', editMode);
  }
  if ($('rich')) $('rich').classList.toggle('is-editing', editMode);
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
  $('shareHint').textContent = editMode
    ? (map ? 'Double-click to rename / Tab to add a child / Ctrl+S to save' : 'Ctrl+S to save / Ctrl+Click to open a link')
    : (map ? 'Scroll to zoom / Drag to pan / Select branches to fold' : 'Use the arrows to fold branches');
  updateFoldButton();
  updateAuthUI();
}

function setEditMode(next) {
  if (!authConfig.signedIn || noteRequiresSource) next = false;
  editMode = Boolean(next);
  if (editor) {
    editor.setEditable(editMode);
    const el = editor.view?.dom;
    if (el) el.setAttribute('aria-readonly', String(!editMode));
  }
  if (view === 'mindmap') drawMindmap();
  setFooterStatus(!editMode && dirty ? 'Unsaved changes' : editMode ? (dirty ? 'Unsaved changes (Ctrl+S)' : 'Editing enabled') : 'Read-only snapshot');
  updateChrome();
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
    readOnly: () => !editMode,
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
  shareToken = token;
  snapshotVersion = data.publishedAt ?? null;
  snapshotMarkdown = typeof data.content === 'string' ? data.content : '';
  draftMarkdown = snapshotMarkdown;
  dirty = false;
  noteRequiresSource = requiresSource(snapshotMarkdown);
  snapshotTitle = (typeof data.title === 'string' && data.title.trim()) ? data.title.trim() : extractTitle(snapshotMarkdown);
  applyTone(data.tone ?? 0);
  $('shareTitle').textContent = snapshotTitle;
  document.title = `${snapshotTitle} — MulaNotes`;
  $('shareMeta').textContent = formatSnapshotDate(data.publishedAt || data.updated);
  setFooterStatus(noteRequiresSource ? 'Read-only preview. Use Edit source in MulaNotes.' : 'Read-only snapshot');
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
    onUpdate: ({ editor: ed, transaction }) => {
      if (!editMode || !transaction.docChanged) return;
      draftMarkdown = ed.getMarkdown();
      dirty = draftMarkdown !== snapshotMarkdown;
      snapshotTitle = extractTitle(draftMarkdown);
      $('shareTitle').textContent = snapshotTitle;
      setFooterStatus(dirty ? 'Unsaved changes (Ctrl+S)' : 'Saved online');
      updateAuthUI();
    },
    onTransaction: ({ transaction }) => {
      if (transaction.getMeta(outlineKey) || (editMode && transaction.docChanged)) {
        updateFoldButton();
        if (view === 'mindmap') scheduleMap();
      }
    },
  });

  updateChrome();
  if (view === 'mindmap') drawMindmap();
}

async function saveRemoteEdits() {
  if (!editMode || !editor || !shareToken || saving) return;
  if (mindmap?.editing) mindmap.finishEdit(true, null, false);
  const content = editor.getMarkdown();
  const title = extractTitle(content);
  saving = true;
  setFooterStatus('Saving…');
  updateAuthUI();
  try {
    const res = await fetch(`/api/share/${encodeURIComponent(shareToken)}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ content, title, tone: currentTone, expectedVersion: snapshotVersion }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 409) throw Error('Another device updated this note. Copy your draft before reloading.');
      if (res.status === 401) {
        authConfig = { ...authConfig, signedIn: false, user: null };
        setEditMode(false);
        openAuthDialog('Session expired. Sign in again.');
        return;
      }
      throw new Error(payload?.error || `HTTP ${res.status}`);
    }
    snapshotMarkdown = payload?.share?.content ?? content;
    snapshotVersion = payload?.share?.publishedAt ?? snapshotVersion;
    draftMarkdown = editor.getMarkdown();
    dirty = draftMarkdown !== snapshotMarkdown;
    snapshotTitle = dirty ? extractTitle(draftMarkdown) : payload?.share?.title || title;
    $('shareTitle').textContent = snapshotTitle;
    $('shareMeta').textContent = formatSnapshotDate(payload?.share?.updated || Date.now());
    setFooterStatus(dirty ? 'More changes to save (Ctrl+S)' : 'Saved online');
  } catch (err) {
    setFooterStatus('Save failed / ' + (err.message || String(err)), true);
  } finally {
    saving = false;
    updateAuthUI();
  }
}

async function loadAuthConfig() {
  try {
    const res = await fetch('/api/auth/config', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) authConfig = await res.json();
  } catch {}
  updateAuthUI();
}

function loadGoogleIdentityScript() {
  if (gisLoaded || window.google?.accounts?.id) {
    gisLoaded = true;
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => { gisLoaded = true; resolve(true); };
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

async function handleGoogleCredential(response) {
  if (!response?.credential) return;
  setAuthNotice('Checking Google account…');
  try {
    const res = await fetch('/api/auth/google', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ credential: response.credential }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Google sign-in failed');
    authConfig = { ...authConfig, signedIn: true, user: data.user };
    setAuthNotice('');
    $('authDialog')?.close();
    setEditMode(true);
  } catch (err) {
    setAuthNotice(err.message || 'Google sign-in failed');
  }
}

async function openAuthDialog(notice = '') {
  const dlg = $('authDialog');
  if (!dlg) return;
  setAuthNotice(notice);
  if ($('authKeySection')) $('authKeySection').hidden = !authConfig.keyAuthEnabled;
  const host = $('googleBtnHost');
  const hint = $('authGoogleHint');
  if (host) host.replaceChildren();
  if (authConfig.googleEnabled && authConfig.googleClientId) {
    if (hint) { hint.hidden = true; hint.textContent = ''; }
    dlg.showModal();
    const ok = await loadGoogleIdentityScript();
    if (ok && window.google?.accounts?.id && host) {
      window.google.accounts.id.initialize({
        client_id: authConfig.googleClientId,
        callback: handleGoogleCredential,
        auto_select: false,
      });
      window.google.accounts.id.renderButton(host, {
        type: 'standard',
        theme: currentTone >= 50 ? 'filled_black' : 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        width: 320,
      });
    } else if (hint) {
      hint.textContent = 'Google sign-in is unavailable. Try the owner key.';
      hint.hidden = false;
    }
  } else {
    if (hint) {
      hint.textContent = 'Use the owner key to edit this note.';
      hint.hidden = false;
    }
    dlg.showModal();
  }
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
    const md = editMode && editor ? editor.getMarkdown() : snapshotMarkdown;
    try {
      await navigator.clipboard.writeText(md);
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy MD'; }, 1600);
    } catch {
      btn.textContent = 'Copy failed';
      setTimeout(() => { btn.textContent = 'Copy MD'; }, 1600);
    }
  };
  $('shareSignInBtn').onclick = () => openAuthDialog('');
  $('shareEditToggle').onclick = () => setEditMode(!editMode);
  $('shareSaveBtn').onclick = () => saveRemoteEdits();
  $('shareSignOutBtn').onclick = async () => {
    if (saving || (dirty && !await decide('Sign out with an unsaved draft?', { accept: 'Sign out' }))) return;
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    authConfig = { ...authConfig, signedIn: false, user: null };
    setEditMode(false);
    setFooterStatus(dirty ? 'Draft unsaved. Sign in to continue.' : 'Signed out');
  };
  $('authDialogClose').onclick = () => $('authDialog').close();
  $('authDialog').addEventListener('click', e => { if (e.target === $('authDialog')) $('authDialog').close(); });
  $('authKeyForm').addEventListener('submit', async e => {
    e.preventDefault();
    const key = ($('authKeyInput').value || '').trim();
    if (!key) return;
    $('authKeySubmit').disabled = true;
    setAuthNotice('Checking…');
    try {
      const res = await fetch('/api/auth/key', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error === 'invalid_key' ? 'Incorrect access key' : (data?.error || 'Sign-in failed'));
      $('authKeyInput').value = '';
      authConfig = { ...authConfig, signedIn: true, user: data.user };
      setAuthNotice('');
      $('authDialog').close();
      setEditMode(true);
    } catch (err) {
      setAuthNotice(err.message || 'Sign-in failed');
    } finally {
      $('authKeySubmit').disabled = false;
    }
  });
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
      if (editMode && !(e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        return;
      }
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
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && editMode) {
      e.preventDefault();
      saveRemoteEdits();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      setView(view === 'mindmap' ? 'outline' : 'mindmap');
    } else if (view === 'mindmap' && (e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
      e.preventDefault();
      if (e.key === '0') mindmap?.setZoom(1);
      else mindmap?.zoomBy(e.key === '-' ? 1 / 1.2 : 1.2);
    }
  });
  window.addEventListener('beforeunload', e => {
    if (dirty || saving || mindmap?.editing) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

async function boot() {
  applyTone(0);
  bindEvents();
  const token = parseToken();
  if (!token) {
    setStateMessage('MulaNotes Share', 'Open a shared note link (/s/…) to view or edit it here.');
    return;
  }
  try {
    const [res] = await Promise.all([
      fetch(`/api/share/${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' }),
      loadAuthConfig(),
    ]);
    if (res.status === 404) {
      setStateMessage('Note not found', 'This share link may have been stopped or rotated by its owner.');
      return;
    }
    if (!res.ok) {
      setStateMessage('Unable to load shared note', `The share server responded with HTTP ${res.status}.`);
      return;
    }
    const data = await res.json();
    mountSnapshot(token, data);
  } catch {
    setStateMessage('Offline or unreachable', 'Check your connection and reload to view this shared note.');
  }
}

boot();
