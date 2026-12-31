const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
const join = parts => parts.filter(Boolean).join(' / ');

// Paths are derived from the same live workspace snapshot as the navigation targets.
export function makeIndex({ notes, boards, items, referBoards = [] }) {
  const entries = [];
  const columns = new Map();
  const add = (title, paths, body, updated, versions = []) => {
    const content = clean(body);
    const pathText = paths.map(p => p.path).join(' ');
    entries.push({ title, paths, body, content, updated: updated || 0,
      name: normalize(title), locations: normalize(pathText), text: normalize(content),
      versions: versions.map(v => ({ ...v, normalized: normalize(v.text) })) });
  };
  for (const board of boards) {
    const path = join(['Boards', board.name]);
    add(board.name, [{ path, boardId: board.id }], '', board.updatedAt);
    for (const col of board.columns || []) {
      for (const id of col.cardIds || []) columns.set(id, { board, col });
    }
  }
  for (const n of notes) {
    const title = clean(n.title) || 'Untitled';
    const paths = [];
    let place = columns.get(n.id);
    // Archived cards are absent from the live column lists but retain their filing.
    const item = items?.[n.id];
    if (!place && n.archived && item && !item.deleted) {
      const board = boards.find(b => b.id === item.boardId);
      const col = board?.columns.find(c => c.id === item.props?.[board.groupBy]) || board?.columns[0];
      if (col) place = { board, col };
    }
    if (n.isPage) paths.push({ path: n.notePath || join(['Notes',title]), noteId:n.id, page:true });
    if (place) {
      const {board,col} = place;
      paths.push({ path: join(['Boards',board.name,col.name,title]), boardId:board.id, noteId:n.id });
    }
    if (!paths.length) paths.push({ path: n.notePath || join(['Sticky',title]), noteId:n.id, loose:true });
    if (n.archived) {
      for (const p of paths) { p.path = 'Archive / ' + p.path; p.archive = true; }
    }
    const body = n.searchText ?? n.content ?? n.preview ?? '';
    add(title, paths, body, n.updated, n.versions);
  }
  const byId = new Map(referBoards.map(b => [b.id,b]));
  for (const b of referBoards) {
    const trail = [], seen = new Set();
    for (let a = b; a && !seen.has(a.id); a = byId.get(a.parentId)) {
      seen.add(a.id);
      trail.unshift(a.name);
    }
    const root = join(['Refer',...trail]);
    add(b.name,[{path:root, referId:b.id}], '', b.updatedAt);
    for (const c of Object.values(b.cards || {})) {
      if (!c || c.deleted) continue;
      const title = clean(c.title || c.caption || c.label || c.hex || c.host || byId.get(c.targetBoardId)?.name || c.body?.split('\n')[0] || c.type);
      const body = [c.body,c.description,c.url,c.siteName,c.hex,...(c.items || []).map(i => i.text)].filter(Boolean).join(' ');
      const column = b.cards[c.columnId];
      const path = join([root,column?.title,title]);
      add(title,[{path, referId:b.id, cardId:c.id}],body,b.updatedAt);
    }
  }
  return entries;
}

export function lookup(index, query) {
  const q = normalize(query);
  const words = q.split(/\s+|\//).filter(Boolean);
  if (q && !words.length) words.push(q);
  const hits = [];
  for (const row of index) {
    const matches = text => words.every(w => row.name.includes(w) || row.locations.includes(w) || text.includes(w));
    let version;
    if (!matches(row.text)) {
      version = row.versions.find(v => matches(v.normalized));
      if (!version) continue;
    }
    const score = !q ? 0 : row.name === q ? 100 : row.name.startsWith(q) ? 85 : row.name.includes(q) ? 75 :
      words.every(w => row.locations.includes(w)) ? 60 : version ? 15 : 35;
    const best = row.paths.findIndex(p => words.every(w => normalize(p.path).includes(w)));
    const paths = best > 0 ? [row.paths[best],...row.paths.filter((_,i) => i !== best)] : row.paths;
    const body = version ? clean(version.text) : row.content;
    const pos = words.length ? Math.max(0,(version?.normalized || row.text).indexOf(words.find(w => !row.locations.includes(w)) || words[0]) - 22) : 0;
    hits.push({row,version,score,paths,excerpt: (pos ? '…' : '') + body.slice(pos,pos+130)});
  }
  return hits.sort((a,b) => b.score-a.score || b.row.updated-a.row.updated);
}
