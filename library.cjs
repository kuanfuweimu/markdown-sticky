// The workspace is the source of truth. Derive paths at read time so moving or
// renaming a parent never writes child files or creates a second sync record.
function libraryRows(notes, data = {}) {
  const { items = {}, boards = {} } = data;
  const names = new Map(notes.map(n => [n.id, n.title?.trim() || 'Untitled']));
  return notes.map(n => {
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
}
function nextInSection(rows, kind, excluded = new Set()) {
  return rows.find(n => n.kind === kind && !n.archived && !excluded.has(n.id)) || null;
}
function nextSticky(rows, excluded) {
  return nextInSection(rows, 'sticky', excluded);
}
module.exports = { libraryRows, nextSticky, nextInSection };
