// The workspace is the source of truth. Derive paths at read time so moving or
// renaming a parent never writes child files or creates a second sync record.
function libraryRows(notes, data = {}) {
  const { items = {}, boards = {} } = data;
  const names = new Map(notes.map(n => [n.id, n.title?.trim() || 'Untitled']));
  const rows = notes.map(n => {
    const row = items[n.id];
    const item = row && !row.deleted ? row : null;
    const board = boards[item?.boardId];
    const folder = (board && !board.deleted ? board.name : n.folder || '').trim();
    const isPage = !!item?.isPage;
    const trail = [];
    if (isPage) {
      const seen = new Set([n.id]);
      let id = item.parentId;
      while (id && !seen.has(id) && items[id]?.isPage && !items[id].deleted && names.has(id)) {
        seen.add(id);
        trail.unshift(names.get(id));
        id = items[id].parentId;
      }
    } else if (folder) trail.push(folder);
    const filed = !!(isPage || folder || item?.boardId);
    const parentPath = filed ? ['Notes', ...trail].join(' / ') : '';
    return { ...n, folder, isPage, inWorkspace: filed, kind: filed ? 'notes' : 'sticky',
      parentId: isPage ? item.parentId || null : null, parentPath,
      notePath: filed ? parentPath + ' / ' + names.get(n.id) : '' };
  });
  // The sync engine still needs every individual record. Group only in the
  // presentation model, and never infer ownership from the display title.
  const byId = new Map(rows.map(n => [n.id, n]));
  const heading = n => /^#\s+(.+)$/.exec((n.searchText ?? n.content ?? '').split(/\r?\n/, 1)[0].trim())?.[1];
  const parentOf = n => {
    if (!n.conflictOf || n.archived || n.isPage || n.folder && n.folder !== byId.get(n.conflictOf)?.folder) return null;
    const item = items[n.id];
    if (item && !item.deleted && item.boardId) return null;
    const parent = byId.get(n.conflictOf);
    if (!parent || parent.archived || parent.deleted || n.deleted) return null;
    const title = heading(n);
    return title && title === heading(parent) ? parent : null;
  };
  const grouped = new Set();
  for (const row of rows) {
    if (!row.conflictOf) continue;
    const seen = new Set();
    let root = row;
    while (root && !seen.has(root.id)) {
      seen.add(root.id);
      if (seen.has(root.conflictOf)) { root = null; break; }
      const parent = parentOf(root);
      if (!parent) break;
      root = parent;
    }
    if (!root || root === row) continue;
    (root.versions ||= []).push({ id: row.id, updated: row.updated, text: row.searchText ?? row.content });
    grouped.add(row.id);
  }
  return rows.filter(row => !grouped.has(row.id));
}
// Search paths need the whole heading, including parents longer than the list preview.
function searchRows(notes, data) {
  return libraryRows(notes.map(n => {
    const first = (n.searchText ?? n.content ?? '').trimStart().split(/\r?\n/, 1)[0];
    const title = first.replace(/^#+\s*/, '').trim() || n.title;
    return { ...n, title: title?.replace(/&(?:lt|gt|amp|quot|#39);/g, s =>
      ({'&lt;':'<','&gt;':'>','&amp;':'&','&quot;':'"','&#39;':"'"}[s])) };
  }), data);
}
function nextInSection(rows, kind, excluded = new Set()) {
  return rows.find(n => n.kind === kind && !n.archived && !excluded.has(n.id)) || null;
}
function nextSticky(rows, excluded) {
  return nextInSection(rows, 'sticky', excluded);
}
module.exports = { libraryRows, searchRows, nextSticky, nextInSection };
