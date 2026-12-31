import { decide, inform } from './decision.js';

const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
};
const nameOf = c => (c.title || c.caption || c.body || c.host || c.label || c.hex || c.type).slice(0, 65);
const edit = (label, input = '', limit = 120, extra = {}) => decide(label, { input, limit, accept: 'Save', ...extra });

export function createMobileRefer(workspace, stage, refresh) {
  let id, scale = 0.8;
  const run = fn => async () => {
    try { await fn(); } catch (err) { await inform(err.message); }
  };
  const action = (label, fn) => {
    const button = node('button', label);
    button.onclick = run(fn);
    return button;
  };
  async function add(board) {
    const type = await decide('New card', { options: [['note','Note'],['todo','Task list'],['image','Image'],
      ['link','Link'],['column','Column'],['board','Sub-board'],['swatch','Color']] });
    if (!type) return;
    const spec = { type, x: 30, y: 30 };
    if (type === 'image') {
      const images = await window.notes.pickImage();
      if (!images?.length) return;
      for (const image of images) {
        spec.y = nextY(board);
        workspace.createReferCard(board.id, { ...spec, src: image.src });
      }
      return;
    }
    if (type === 'link') {
      const url = await edit('Link URL', 'https://', 2048);
      if (!url) return;
      Object.assign(spec, link(url));
    } else if (type === 'swatch') {
      spec.hex = await color('#808080');
      if (!spec.hex) return;
    } else {
      spec.title = await edit('Card title');
      if (!spec.title) return;
    }
    spec.y = nextY(board);
    workspace.createReferCard(board.id, spec);
  }
  function nextY(board) {
    return Math.max(30, ...Object.values(workspace.requireReferBoard(board.id).cards)
      .map(c => c.y + (c.h || 165) + 22));
  }
  function link(url) {
    const u = new URL(url);
    if (!['https:', 'http:'].includes(u.protocol)) throw Error('Use an HTTP or HTTPS link.');
    return { url: u.href, host: u.hostname, title: u.hostname, status: 'fallback', imageSrc: '', description: '', siteName: '' };
  }
  async function color(initial) {
    const value = await edit('Hex color', initial, 7);
    if (value && !/^#[a-f0-9]{6}$/i.test(value)) throw Error('Use a six-digit hex color.');
    return value;
  }
  async function manage(board, c) {
    const key = board.id, before = JSON.stringify(c);
    const active = () => {
      if (JSON.stringify(workspace.requireReferBoard(key).cards[c.id]) !== before)
        throw Error('This card changed on another device. Open it again before editing.');
    };
    const fields = { note: 'body', image: 'caption', link: 'url', swatch: 'hex', column: 'title', board: 'title', todo: 'title' };
    const options = [];
    if (c.type === 'board' || c.type === 'link') options.push(['open','Open']);
    if (c.type === 'todo') options.push(['tasks','Edit tasks']);
    if (fields[c.type]) options.push(['edit','Edit ' + fields[c.type]]);
    if (c.type === 'note') options.push(['title','Edit title']);
    options.push(['position','Move on canvas'], ['tint','Card color']);
    if (c.type !== 'column') options.push(['move','Move to column or canvas']);
    if (c.columnId) options.push(['up','Move up'], ['down','Move down']);
    if (Object.keys(board.cards).length > 1) options.push(['line','Connect to card']);
    options.push(['delete','Remove card']);
    const choice = await decide(nameOf(c), { options });
    if (!choice) return;
    const patch = changes => { active(); workspace.updateReferCards(key, { [c.id]: changes }); };
    if (choice === 'open') {
      if (c.type === 'link') return window.notes.external(c.url);
      workspace.requireReferBoard(c.targetBoardId);
      id = c.targetBoardId;
      refresh();
    } else if (choice === 'edit' || choice === 'title') {
      const f = choice === 'title' ? choice : fields[c.type];
      const value = f === 'hex' ? await color(c.hex) : await edit('Edit ' + f, c[f] || '',
        { body: 20000, caption: 300, url: 2048, title: 120 }[f], { multiline: f === 'body', empty: f === 'body' || f === 'caption' });
      if (value != null) {
        patch(f === 'url' ? link(value) : { [f]: value });
        if (c.type === 'board' && f === 'title' && c.targetBoardId && value.trim()) {
          try { workspace.updateReferBoard(c.targetBoardId, { name: value.trim() }); } catch {}
        }
      }
    } else if (choice === 'tasks') {
      const tasks = c.items || [];
      const target = await decide('Tasks', { options: [['add','Add task'], ...tasks.map(t => [t.id, (t.done ? 'Done / ' : '') + (t.text || 'Untitled')])] });
      if (!target) return;
      const task = tasks.find(t => t.id === target);
      if (!task && tasks.length >= 200) throw Error('This list already has 200 tasks.');
      const mode = task ? await decide('Update task', { options: [['toggle',task.done ? 'Reopen' : 'Complete'], ['edit','Edit text'], ['delete','Delete task']] }) : 'edit';
      if (!mode) return;
      if (mode === 'delete') {
        patch({ items: tasks.filter(t => t !== task) });
        return;
      }
      const text = mode === 'toggle' ? task.text : await edit('Task', task?.text || '', 400);
      if (text != null) patch({ items: task ? tasks.map(t => t === task ? { ...t, text, done: mode === 'toggle' ? !t.done : t.done } : t)
        : [...tasks, { id: crypto.randomUUID(), text, done: false }] });
    } else if (choice === 'position') {
      const raw = await edit('Canvas position (x, y)', [c.x, c.y].join(', '));
      if (!raw) return;
      if (!/^-?\d{1,5}\s*,\s*-?\d{1,5}$/.test(raw)) throw Error('Use two coordinates, for example 100, 200.');
      const [x, y] = raw.split(',').map(Number);
      patch({ x, y, columnId: null });
    } else if (choice === 'tint') {
      const tintChoice = c.tint
        ? await decide('Card color', { options: [['set', 'Set hex color'], ['clear', 'Clear color']] })
        : 'set';
      if (!tintChoice) return;
      if (tintChoice === 'clear') {
        patch({ tint: '' });
      } else {
        const tint = await color(c.tint || '#808080');
        if (tint) patch({ tint });
      }
    } else if (choice === 'line') {
      const toId = await decide('Connect to', { options: Object.values(board.cards).filter(x => x.id !== c.id).map(x => [x.id, nameOf(x)]) });
      if (toId) { active(); workspace.createReferLine(key, { fromId: c.id, toId }); }
    } else if (choice === 'delete') {
      if (await decide('Remove this card?', { accept: 'Remove' })) { active(); workspace.deleteReferCards(key, [c.id]); }
    } else {
      const columnId = choice === 'move' ? await decide('Move to', { options: [['free','Canvas'], ...Object.values(board.cards)
        .filter(x => x.type === 'column').map(x => [x.id, nameOf(x)])] }) : c.columnId;
      if (!columnId) return;
      const index = choice === 'move' ? -1 : Math.max(0, board.cards[columnId].cardIds.indexOf(c.id) + (choice === 'up' ? -1 : 1));
      active();
      workspace.moveReferCardToColumn(key, { cardId: c.id, columnId: columnId === 'free' ? null : columnId, index, x: c.x, y: c.y });
    }
  }

  return (boards, targetId) => {
    if (targetId) id = targetId;
    const board = boards.find(b => b.id === id) || boards[0];
    const old = stage.lastElementChild;
    const scroll = board && id === board.id ? [old?.scrollLeft || 0, old?.scrollTop || 0] : [0,0];
    stage.replaceChildren();
    const bar = node('div');
    bar.className = 'mSubBar';
    const choose = node('select');
    choose.setAttribute('aria-label', 'Refer board');
    for (const b of boards) choose.add(new Option(b.name, b.id));
    choose.onchange = () => { id = choose.value; refresh(); };
    const create = action('New board', async () => {
      const name = await edit('New Refer board');
      if (name) { id = workspace.createReferBoard({ name }).id; refresh(); }
    });
    stage.append(bar);
    if (!board) { bar.append(create); return; }
    id = choose.value = board.id;
    const manageLines = async () => {
      const lines = Object.values(workspace.requireReferBoard(board.id).lines || {});
      if (!lines.length) return inform('No connections on this board.');
      const lineOpts = lines.map(l => {
        const from = board.cards[l.fromId], to = board.cards[l.toId];
        const desc = `${from ? nameOf(from) : 'Card'} -> ${to ? nameOf(to) : 'Card'}${l.label ? ` (${l.label})` : ''}`;
        return [l.id, desc];
      });
      const lineId = await decide('Connections', { options: lineOpts });
      if (!lineId) return;
      const line = workspace.requireReferBoard(board.id).lines[lineId];
      if (!line) return;
      const op = await decide('Connection', { options: [
        ['label', 'Edit label'],
        ['style', line.style === 'dashed' ? 'Use solid line' : 'Use dashed line'],
        ['delete', 'Delete connection'],
      ] });
      if (!op) return;
      if (op === 'label') {
        const label = await edit('Line label (leave empty to clear)', line.label || '', 80, { empty: true });
        if (label != null) workspace.updateReferLine(board.id, lineId, { label });
      } else if (op === 'style') {
        workspace.updateReferLine(board.id, lineId, { style: line.style === 'dashed' ? 'solid' : 'dashed' });
      } else if (op === 'delete') {
        if (await decide('Delete this connection?', { accept: 'Delete' })) workspace.deleteReferLine(board.id, lineId);
      }
      refresh();
    };
    const deleteBoardAction = action('Delete', async () => {
      if (!await decide('Delete this Refer board?', { message: `Remove "${board.name}" and its cards from Refer.`, accept: 'Delete board' })) return;
      workspace.deleteReferBoard(board.id);
      id = null;
      refresh();
    });
    bar.append(choose, action('Add card', () => add(board)), create, action('Rename', async () => {
      const name = await edit('Rename Refer board', board.name, 80);
      if (name) workspace.updateReferBoard(board.id, { name });
    }));
    if (Object.keys(board.lines || {}).length) bar.append(action('Lines', manageLines));
    bar.append(deleteBoardAction);
    for (const [label, factor] of [['Zoom out',0.8], ['Zoom in',1.25]]) bar.append(action(label, () => {
      scale = Math.max(0.25, Math.min(1.5, scale * factor)); refresh();
    }));
    const viewport = node('div'), plane = node('div');
    viewport.className = 'mReferScroll';
    plane.className = 'mReferCanvas';
    plane.style.zoom = scale;
    viewport.append(plane);
    stage.append(viewport);
    const cards = Object.values(board.cards).filter(c => !board.cards[c.columnId]);
    const left = Math.min(0, ...cards.map(c => c.x)) - 24, top = Math.min(0, ...cards.map(c => c.y)) - 24;
    const elements = new Map();
    function renderCard(c, parent) {
      const card = action('', () => manage(board, c));
      card.className = 'mReferCard';
      card.dataset.findRefer = c.id;
      if (/^#[0-9a-f]{6}$/i.test(c.tint || c.hex)) card.style.boxShadow = 'inset 4px 0 ' + (c.tint || c.hex);
      if (c.src || c.imageSrc) {
        const src = window.notes.resolveImage(c.src || c.imageSrc);
        if (src) { const img = node('img'); img.src = src; img.alt = c.caption || 'Image'; card.append(img); }
      }
      card.append(node('strong', c.title || c.caption || c.host || c.label || c.hex || c.type));
      if (c.body || c.description) card.append(node('span', c.body || c.description));
      for (const item of c.items || []) card.append(node('span', (item.done ? '✓ ' : '') + item.text));
      parent.append(card);
      elements.set(c.id, card);
    }
    for (const c of cards.sort((a,b) => a.z - b.z)) {
      const group = node('div');
      group.style.cssText = 'position:absolute;left:' + (c.x - left) + 'px;top:' + (c.y - top) + 'px;width:' + Math.max(150, Number(c.w) || 240) + 'px';
      renderCard(c, group);
      for (const child of c.cardIds || []) if (board.cards[child]) renderCard(board.cards[child], group);
      plane.append(group);
    }
    for (const line of Object.values(board.lines)) {
      const a = elements.get(line.fromId), b = elements.get(line.toId);
      if (!a || !b) continue;
      const x = el => el.parentNode.offsetLeft + el.offsetWidth / 2;
      const y = el => el.parentNode.offsetTop + el.offsetTop + el.offsetHeight / 2;
      const dx = x(b) - x(a), dy = y(b) - y(a);
      const edge = node('div', line.label);
      edge.className = 'mReferLine';
      Object.assign(edge.style, { left: x(a) + 'px', top: y(a) + 'px', width: Math.hypot(dx,dy) + 'px',
        transform: 'rotate(' + Math.atan2(dy,dx) + 'rad)', borderTopStyle: line.style === 'dashed' ? 'dashed' : 'solid' });
      plane.prepend(edge);
    }
    [viewport.scrollLeft, viewport.scrollTop] = scroll;
  };
}
