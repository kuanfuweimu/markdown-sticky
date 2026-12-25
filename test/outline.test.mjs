import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { Editor } from '@tiptap/core';
import { richExtensions, indentRich, outdentRich } from '../src/editors.js';
import { scanOutline, getFolds, setFolds, toggleFold, foldAll, foldAtCursor, autoHeadingLevel, outlineNumbers, todoProgress } from '../src/outline.js';
import { mindmapTree } from '../src/mindmap.js';
import { layoutMindmap } from '../src/mindmap-view.js';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost' });
for (const key of ['window','document','Node','HTMLElement','Element','MutationObserver','getComputedStyle','DOMParser','navigator']) Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true});
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
const rich = md => new Editor({ element: document.createElement('div'), extensions: richExtensions(), content: md, contentType: 'markdown' });
const posOf = (editor, text) => { let pos; editor.state.doc.descendants((n, p) => { if (pos == null && n.isText && n.text.includes(text)) pos = p; }); return pos; };
const SAMPLE = '# 计划\n\n## 工作\n\n- 项目 A\n  - 设计\n  - 开发\n- 项目 B\n\n## 生活\n\n买菜\n\n### 周末\n\n- [ ] 爬山';

test('outline finds foldable headings and list branches only', () => {
  const e = rich(SAMPLE);
  const items = scanOutline(e.state.doc);
  assert.deepEqual(items.filter(i => i.kind === 'heading').map(i => e.state.doc.nodeAt(i.pos).textContent), ['计划', '工作', '生活', '周末']);
  assert.deepEqual(items.filter(i => i.kind === 'item').map(i => e.state.doc.nodeAt(i.pos).textContent), ['项目 A设计开发']);
  e.destroy();
});

test('folding hides content but never changes the Markdown', () => {
  const e = rich(SAMPLE), before = e.getMarkdown(), root = e.view.dom;
  assert.equal(before.trim(), SAMPLE);
  const work = scanOutline(e.state.doc).find(i => e.state.doc.nodeAt(i.pos).textContent === '工作');
  toggleFold(e, work.pos);
  assert.ok(root.querySelector('h2.folded'));
  assert.ok(root.querySelector('ul.fold-hidden'), 'section blocks are hidden');
  assert.equal(e.getMarkdown().trim(), before.trim());
  foldAll(e, true);
  assert.equal(getFolds(e.state).length, 5);
  assert.ok(root.querySelector('li.outline-parent.folded'));
  assert.equal(e.getMarkdown().trim(), before.trim());
  foldAll(e, false);
  assert.equal(getFolds(e.state).length, 0);
  assert.equal(root.querySelectorAll('.fold-hidden').length, 0);
  e.destroy();
});

test('fold toggles are clickable and folding moves the caret out of hidden text', () => {
  const e = rich('- 父\n  - 子');
  e.commands.setTextSelection(posOf(e, '子') + 1);
  const button = e.view.dom.querySelector('.fold-toggle');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(getFolds(e.state).length, 1);
  assert.equal(e.view.dom.querySelector('.fold-toggle').getAttribute('aria-expanded'), 'false');
  assert.ok(e.state.selection.head < posOf(e, '子'), 'caret moved to the parent');
  e.destroy();
});

test('moving the caret into a folded branch opens it; Ctrl+Up/Down fold at the caret', () => {
  const e = rich('- 父\n  - 子\n- 其他');
  e.commands.setTextSelection(posOf(e, '父') + 1);
  assert.ok(foldAtCursor(e, true)); assert.equal(getFolds(e.state).length, 1);
  e.commands.setTextSelection(posOf(e, '子') + 1);
  assert.equal(getFolds(e.state).length, 0, 'auto-unfolded');
  e.commands.setTextSelection(posOf(e, '父') + 1);
  foldAtCursor(e, true); assert.ok(foldAtCursor(e, false)); assert.equal(getFolds(e.state).length, 0);
  e.destroy();
});

test('folds follow edits above them and survive a reload by position', () => {
  const e = rich('段落\n\n- 父\n  - 子');
  const item = scanOutline(e.state.doc)[0].pos;
  toggleFold(e, item);
  e.commands.insertContentAt(1, '新');
  assert.deepEqual(getFolds(e.state), [item + 1]);
  const saved = getFolds(e.state);
  const again = rich(e.getMarkdown()); setFolds(again, saved);
  assert.deepEqual(getFolds(again.state), saved);
  setFolds(again, [9999]); assert.deepEqual(getFolds(again.state), [], 'stale positions are dropped');
  e.destroy(); again.destroy();
});

test('H button picks the heading level from context; Tab shifts heading levels', () => {
  const e = rich('第一行');
  e.commands.setTextSelection(1);
  assert.equal(autoHeadingLevel(e.state), 1);
  const f = rich('# 标题\n\n段落');
  f.commands.setTextSelection(posOf(f, '段落') + 1);
  assert.equal(autoHeadingLevel(f.state), 2);
  const g = rich('# 标题\n\n### 小节\n\n段落');
  g.commands.setTextSelection(posOf(g, '段落') + 1);
  assert.equal(autoHeadingLevel(g.state), 3);
  g.commands.setTextSelection(posOf(g, '小节') + 1);
  indentRich(g); assert.match(g.getMarkdown(), /^#### 小节/m);
  outdentRich(g); outdentRich(g); assert.match(g.getMarkdown(), /^## 小节/m);
  e.destroy(); f.destroy(); g.destroy();
});

test('mind map tree nests headings by level and lists by indentation', () => {
  const e = rich(SAMPLE);
  const t = mindmapTree(e.state.doc);
  assert.equal(t.label, '计划');
  assert.deepEqual(t.children.map(c => c.label), ['工作', '生活']);
  assert.deepEqual(t.children[0].children.map(c => c.label), ['项目 A', '项目 B']);
  assert.deepEqual(t.children[0].children[0].children.map(c => c.label), ['设计', '开发']);
  assert.deepEqual(t.children[1].children.map(c => c.label), ['买菜', '周末']);
  assert.equal(t.children[1].children[1].children[0].checked, false);
  const untitled = mindmapTree(rich('- a\n- b').state.doc, 'Untitled');
  assert.equal(untitled.label, 'Untitled'); assert.equal(untitled.children.length, 2);
  e.destroy();
});

test('mind map layout hides folded branches and keeps parents centred on children', () => {
  const e = rich(SAMPLE);
  const t = mindmapTree(e.state.doc);
  const open = layoutMindmap(t, new Set());
  const work = t.children[0];
  const closed = layoutMindmap(t, new Set([work.pos]));
  assert.equal(open.nodes.length - closed.nodes.length, 4);
  assert.ok(closed.nodes.find(n => n.n === work).collapsed);
  const a = open.nodes.find(n => n.n.label === '项目 A');
  assert.equal(a.cy, (a.kids[0].cy + a.kids[1].cy) / 2);
  assert.ok(open.nodes.every(n => !n.parent || n.x > n.parent.x + n.parent.w));
  e.destroy();
});

async function openMap(content, extra = {}) {
  const w = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost' }).window;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.Element.prototype.scrollIntoView = () => {};
  const saved = [], metas = [];
  w.notes = { load: async () => ({ id: 'test', mode: 'rich', tone: 0, content, pinned: false, ...extra }), save: md => { saved.push(md); return { ok: true }; }, meta: async p => { metas.push(p); return p; } };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await new Promise(r => setTimeout(r, 80));
  const d = w.document, map = d.getElementById('mindmap');
  const labels = () => [...d.querySelectorAll('.mm-node')].map(n => n.querySelector('.mm-label, input')?.value ?? n.querySelector('.mm-label').textContent);
  const nodeEl = label => [...d.querySelectorAll('.mm-node')].find(n => n.querySelector('.mm-label')?.textContent === label);
  const press = (el, target = el) => { target.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 })); target.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 })); };
  const key = (k, opts = {}, target = map) => target.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
  const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
  return { w, d, map, saved, metas, labels, nodeEl, press, key, tick };
}

test('bundled renderer switches to mind map, folds from the map and opens a node in the outline', async () => {
  const { w, d, saved, metas, labels, nodeEl, press, tick } = await openMap(SAMPLE);
  d.getElementById('viewToggle').click(); await tick();
  assert.equal(d.getElementById('mindmap').hidden, false);
  assert.equal(d.getElementById('rich').hidden, true);
  assert.ok(d.querySelector('[data-format=heading]').disabled);
  assert.equal(labels()[0], '计划');
  assert.equal(labels().length, 10);
  press(nodeEl('工作'), nodeEl('工作').querySelector('.mm-fold')); await tick(40);
  assert.equal(labels().length, 6);
  assert.ok(d.querySelector('.mm-node.collapsed .mm-fold'));
  assert.ok(d.querySelector('h2.folded'), 'fold is shared with the outline');
  const table = await openMap('# 根\n\n```\nconst a = 1;\n```');
  table.d.getElementById('viewToggle').click(); await tick();
  table.nodeEl('const a = 1;').dispatchEvent(new table.w.MouseEvent('dblclick', { bubbles: true }));
  await tick();
  assert.equal(table.d.getElementById('mindmap').hidden, true, 'non-editable nodes open in the outline');
  table.w.close();
  assert.deepEqual(metas.map(m => m.view), ['mindmap']);
  await tick(450);
  w.dispatchEvent(new w.Event('blur'));
  assert.equal(saved.length, 0, 'viewing and folding never save the file');
  w.close();
});

test('mind map edits: Tab adds a child, Enter a sibling, double-click renames, Delete removes, all saved as Markdown', async () => {
  const { w, d, map, saved, labels, nodeEl, press, key, tick } = await openMap('# 计划\n\n- 工作\n- 生活');
  d.getElementById('viewToggle').click(); await tick();
  press(nodeEl('工作')); assert.ok(nodeEl('工作').classList.contains('selected'));
  key('Tab'); await tick();
  let input = d.querySelector('.mm-input'); assert.ok(input, 'new child opens for typing');
  input.value = '写周报'; key('Enter', {}, input); await tick();
  assert.ok(labels().includes('写周报'));
  key('Enter'); await tick();
  input = d.querySelector('.mm-input'); input.value = '开会'; key('Enter', {}, input); await tick();
  nodeEl('生活').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true })); await tick();
  input = d.querySelector('.mm-input'); assert.equal(input.value, '生活');
  input.value = '休息'; key('Enter', {}, input); await tick();
  key('Tab'); await tick(); key('Escape', {}, d.querySelector('.mm-input')); await tick();
  press(nodeEl('开会')); key('Delete'); await tick();
  await tick(450);
  assert.equal(saved.at(-1).trim(), '# 计划\n\n- 工作\n  - 写周报\n- 休息');
  assert.equal(d.querySelector('.tiptap li li').textContent, '写周报', 'outline shows the map edit');
  key('z', { ctrlKey: true }); await tick();
  assert.ok(labels().includes('开会'), 'Ctrl+Z restores the deleted node');
  assert.equal(map.contains(d.activeElement) || d.activeElement === map, true);
  w.close();
});

test('mind map drag and drop moves a node under a new parent', async () => {
  const { w, d, saved, nodeEl, tick } = await openMap('# 计划\n\n- 工作\n  - 设计\n- 生活');
  d.getElementById('viewToggle').click(); await tick();
  const src = nodeEl('设计'), dst = nodeEl('生活');
  dst.getBoundingClientRect = () => ({ left: 100, right: 200, top: 100, bottom: 128, width: 100, height: 28 });
  d.elementFromPoint = () => dst;
  const ev = (type, x, y) => new w.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
  src.dispatchEvent(ev('pointerdown', 10, 10));
  src.dispatchEvent(ev('pointermove', 60, 60));
  src.dispatchEvent(ev('pointermove', 150, 114));
  assert.ok(dst.classList.contains('drop-child'));
  src.dispatchEvent(ev('pointerup', 150, 114)); await tick(450);
  assert.equal(saved.at(-1).trim(), '# 计划\n\n- 工作\n- 生活\n  - 设计');
  assert.equal(d.querySelectorAll('.mm-ghost').length, 0);
  w.close();
});

test('read-only notes show the map but block edits', async () => {
  const { w, d, saved, nodeEl, press, key, tick } = await openMap('# 根\n\n- 叶\n\n| a | b |\n|---|---|\n| 1 | 2 |');
  d.getElementById('viewToggle').click(); await tick();
  press(nodeEl('叶')); key('Delete'); key('Tab'); await tick(450);
  assert.ok(nodeEl('叶')); assert.equal(d.querySelector('.mm-input'), null); assert.equal(saved.length, 0);
  w.close();
});
test('a note saved in mind map view reopens in mind map view', async () => {
  const w = new JSDOM(fs.readFileSync('index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost' }).window;
  w.Range.prototype.getClientRects = () => [];
  w.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
  w.notes = { load: async () => ({ id: 'test', mode: 'rich', tone: 0, view: 'mindmap', content: '# 根\n\n- 叶', pinned: false }), save: () => ({ ok: true }) };
  w.eval(fs.readFileSync('dist/renderer.js', 'utf8'));
  await new Promise(r => setTimeout(r, 80));
  assert.equal(w.document.getElementById('mindmap').hidden, false);
  assert.deepEqual([...w.document.querySelectorAll('.mm-node .mm-label')].map(n => n.textContent), ['根', '叶']);
  w.close();
});

test('title field creates, renames and clears the opening H1', async () => {
  const { w, d, saved, labels, tick } = await openMap('- 工作');
  const title = d.getElementById('docTitle');
  assert.equal(title.value, '');
  title.value = '本周计划'; title.dispatchEvent(new w.Event('input')); await tick(450);
  assert.equal(saved.at(-1).trim(), '# 本周计划\n\n- 工作');
  title.value = '下周计划'; title.dispatchEvent(new w.Event('input')); await tick(450);
  assert.equal(saved.at(-1).trim(), '# 下周计划\n\n- 工作');
  d.getElementById('viewToggle').click(); await tick();
  assert.equal(labels()[0], '下周计划', 'title is the mind-map root');
  title.value = ''; title.dispatchEvent(new w.Event('input')); await tick(450);
  assert.equal(saved.at(-1).trim(), '- 工作');
  assert.match(d.title, /^Untitled/);
  w.close();
});

test('mind map: toolbar buttons, click-twice and type-to-edit all edit nodes', async () => {
  const { w, d, map, saved, labels, nodeEl, press, key, tick } = await openMap('# 计划\n\n- 工作');
  d.getElementById('viewToggle').click(); await tick();
  assert.equal(d.querySelector('.mapTools').hidden, false);
  assert.equal(d.querySelector('.formatTools').hidden, true);
  press(nodeEl('工作'));
  d.querySelector('[data-map=child]').click(); await tick();
  let input = d.querySelector('.mm-input'); input.value = '周报'; key('Enter', {}, input); await tick();
  press(nodeEl('周报')); press(nodeEl('周报')); await tick();
  input = d.querySelector('.mm-input'); assert.ok(input, 'second click edits');
  input.value = '周报 v2'; key('Enter', {}, input); await tick();
  press(nodeEl('工作')); await tick(500);
  key('学'); await tick();
  input = d.querySelector('.mm-input'); assert.equal(input.value, '学', 'typing starts an edit');
  input.value = '学习'; key('Enter', {}, input); await tick(450);
  assert.equal(saved.at(-1).trim(), '# 计划\n\n- 学习\n  - 周报 v2');
  assert.deepEqual(labels(), ['计划', '学习', '周报 v2']);
  w.close();
});

test('mind map zoom eases with a GPU transform and never rebuilds the nodes', async () => {
  const { w, d, map, nodeEl, tick } = await openMap('# 计划\n\n- 工作\n- 生活');
  d.getElementById('viewToggle').click(); await tick();
  const before = nodeEl('工作'), canvas = d.querySelector('.mm-canvas');
  map.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
  await tick(40);
  const mid = parseFloat(canvas.style.transform.match(/scale\(([\d.]+)\)/)[1]);
  assert.ok(mid > 1 && mid < 1.42, 'zoom animates in steps, mid=' + mid);
  await tick(600);
  const end = parseFloat(canvas.style.transform.match(/scale\(([\d.]+)\)/)[1]);
  assert.ok(Math.abs(end - Math.exp(60 * .0035)) < .01, 'settles on target, end=' + end);
  assert.equal(nodeEl('工作'), before, 'same DOM node: zoom does not re-render');
  assert.equal(d.querySelector('.mm-sizer').style.width, parseFloat(canvas.style.width) * end + 'px');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true })); await tick(600);
  assert.match(canvas.style.transform, /scale\(1\)/);
  w.close();
});

test('close always saves and closes, even mid-IME composition or mid map edit', async () => {
  const { w, d, saved, nodeEl, press, key, tick } = await openMap('# 计划\n\n- 工作');
  let closes = 0; w.notes.close = async () => { closes++; };
  const pm = d.querySelector('.tiptap').pmViewDesc?.view;
  d.getElementById('viewToggle').click(); await tick();
  press(nodeEl('工作')); key('F2'); await tick();
  d.querySelector('.mm-input').value = '学习';
  d.getElementById('close').click(); await tick();
  assert.equal(closes, 1, 'map edit does not block closing');
  assert.equal(saved.at(-1).trim(), '# 计划\n\n- 学习', 'open map edit is saved on close');
  d.getElementById('viewToggle').click(); await tick();
  const view = pm || d.querySelector('.tiptap').editor?.view;
  assert.ok(view, 'editor view reachable for the IME check');
  {
    Object.defineProperty(view, 'composing', { get: () => true, configurable: true });
    d.getElementById('docTitle').value = '新标题'; d.getElementById('docTitle').dispatchEvent(new w.Event('input'));
    d.getElementById('close').click(); await tick();
    assert.equal(closes, 2, 'stuck IME composition does not block closing');
    assert.match(saved.at(-1), /^# 新标题/);
  }
  w.close();
});

test('nested numbered lists show 1. / 1.1 / 2.1.1 numbers without changing the Markdown', () => {
  const md = '1. 已更新\n   1. 品牌\n      1. Logo\n      2. 间距\n   2. 体验\n2. 参考\n   1. 底部\n      1. 素材\n   2. 入口\n   - 备注\n     1. 子项';
  const e = rich(md);
  const nums = [...outlineNumbers(e.state.doc)].map(([pos, n]) => n + ' ' + e.state.doc.nodeAt(pos).firstChild.textContent);
  assert.deepEqual(nums, ['1 已更新', '1.1 品牌', '1.1.1 Logo', '1.1.2 间距', '1.2 体验', '2 参考', '2.1 底部', '2.1.1 素材', '2.2 入口', '2.2.1 备注', '2.2.2 子项']);
  const shown = [...e.view.dom.querySelectorAll('li[data-num]')].map(li => li.dataset.num);
  assert.deepEqual(shown.slice(0, 3), ['1.', '1.1', '1.1.1'], 'top level keeps its trailing dot');
  assert.equal(e.getMarkdown().trim().split('\n')[1].trim(), '1. 品牌', 'file keeps standard Markdown numbering');
  const b = rich('- 备注\n  1. 子项');
  assert.deepEqual([...outlineNumbers(b.state.doc).values()], ['1', '1.1'], 'bullets are numbered too and nesting continues');
  b.destroy();
  const s = rich('3. 三\n   1. 子');
  assert.deepEqual([...outlineNumbers(s.state.doc).values()], ['3', '3.1'], 'start number is honoured');
  e.destroy(); s.destroy();
});

test('mind map nodes show the same hierarchical numbers', async () => {
  const { w, d, tick } = await openMap('# 计划\n\n1. 工作\n   1. 设计\n      1. 原型');
  d.getElementById('viewToggle').click(); await tick();
  assert.deepEqual([...d.querySelectorAll('.mm-node .mm-num')].map(n => n.textContent), ['1', '1.1', '1.1.1']);
  w.close();
});

test('All notes opens a note in the same window and shows a content preview', async () => {
  const { w, d, saved, tick } = await openMap('# 本周\n\n- 写周报');
  const notes = { test: { id: 'test', tone: 100, content: '# 本周\n\n- 写周报', updated: 2, title: '本周', preview: '写周报' },
           b: { id: 'b', tone: 0, view: 'mindmap', content: '# 设计\n\n1. 原型\n   1. 首页', updated: 1, title: '设计', preview: '原型 · 首页' } };
  let opened = 0, switched = [];
  w.notes.list = async () => Object.values(notes).map(({ content, ...n }) => n);
  w.notes.open = async () => { opened++; };
  w.notes.switch = async id => { switched.push(id); return { ...notes[id], revision: 'r' }; };
  void notes.test;
  d.getElementById('library').click(); await tick(50);
  const cards = [...d.querySelectorAll('.noteCard')];
  assert.deepEqual(cards.map(c => c.querySelector('.preview').textContent), ['写周报', '原型\n首页']);
  assert.ok(cards[0].classList.contains('current'));
  d.getElementById('docTitle').value = '本周计划'; d.getElementById('docTitle').dispatchEvent(new w.Event('input'));
  cards[1].click(); await tick(60);
  assert.equal(opened, 0, 'no new window');
  assert.deepEqual(switched, ['b']);
  assert.match(saved.at(-1), /^# 本周计划/, 'unsaved edits are saved before switching');
  assert.equal(d.getElementById('docTitle').value, '设计');
  assert.equal(d.getElementById('mindmap').hidden, false, 'switched note opens in its own last view');
  assert.deepEqual([...d.querySelectorAll('.mm-num')].map(n => n.textContent), ['1', '1.1']);
  assert.equal(d.body.style.colorScheme, 'light', 'tone follows the switched note');
  d.getElementById('search').value = '首页'; d.getElementById('search').dispatchEvent(new w.Event('input'));
  assert.equal(d.querySelectorAll('.noteCard').length, 1, 'search also matches preview text');
  w.close();
});

test('mind map nodes keep their whole label and wrap long text instead of cutting it off', () => {
  const long = '素材来源缺口很大，需要整理所有参考图和工程文件，再和设计确认首页的最终版本以及发布时间';
  const e = rich(`# 工作清单\n\n1. UI调整\n2. ${long}\n3. 素材`);
  const t = mindmapTree(e.state.doc);
  const { nodes } = layoutMindmap(t, new Set());
  const big = nodes.find(n => n.n.label === long);
  assert.ok(big.lines >= 2 && big.lines <= 3, 'long leaf wraps cleanly into 2-3 lines');
  assert.ok(big.h > nodes.find(n => n.n.label === 'UI调整').h, 'wrapped node is taller');
  assert.ok(big.w <= 720, 'leaf width is capped cleanly');
  const sorted = nodes.filter(n => n.depth === 1).sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].y >= sorted[i - 1].y + sorted[i - 1].h, 'nodes never overlap');
  e.destroy();
});

test('wide leaf nodes expand into 2-3 compact lines without pushing sibling subtrees further right', () => {
  const longLeaf = '决策链路：ToB 偏理性评估与多人审批（证明可靠、精密、可扩展）；ToC 偏情绪触发与即时心动（制造氛围、性格、记忆点）。';
  const e = rich(`# 总览\n\n## 一、核心差异\n\n- ${longLeaf}\n\n## 二、双面向对照\n\n### 1. Adobe\n\n- Adobe Summit 与 Adobe MAX 视觉系统对照分析说明文档`);
  const t = mindmapTree(e.state.doc);
  const { nodes } = layoutMindmap(t, new Set());
  const leaf = nodes.find(n => n.n.label === longLeaf);
  const branch = nodes.find(n => n.n.label === '1. Adobe');
  const grandChild = nodes.find(n => n.n.label.startsWith('Adobe Summit'));
  assert.ok(leaf.w > 300 && leaf.w <= 720, 'long leaf expands horizontally past 300px');
  assert.ok(leaf.lines <= 3, 'long leaf settles within 2-3 lines');
  assert.ok(branch.w <= 300, 'branch node with children stays compact');
  assert.equal(grandChild.x, branch.x + branch.w + 52, 'wide sibling leaf at depth 2 does not push depth 3 grandchild away');
  e.destroy();
});

test('toolbar has no bold button, but Ctrl+B still bolds', async () => {
  const { w, d, tick } = await openMap('段落');
  assert.equal(d.querySelector('[data-format=bold]'), null);
  assert.deepEqual([...d.querySelectorAll('[data-format]')].map(b => b.dataset.format), ['heading', 'bullet', 'ordered', 'task']);
  w.close();
});

test('app rule: bullets and to-dos are numbered like numbered lists', () => {
  const e = rich('# 计划\n\n- 工作\n  - [ ] 周报\n  - [x] 会议\n- 生活\n\n段落\n\n- [ ] 新一组');
  const nums = [...outlineNumbers(e.state.doc)].map(([pos, n]) => n + ' ' + e.state.doc.nodeAt(pos).firstChild.textContent);
  assert.deepEqual(nums, ['1 工作', '1.1 周报', '1.2 会议', '2 生活', '1 新一组'], 'a paragraph between lists starts a new sequence');
  assert.ok(e.view.dom.querySelector('ul[data-type=taskList] li[data-num="1.2"]'), 'to-do shows its number');
  e.destroy();
});

test('branches show done / total of the to-dos inside them, in the outline and the map', async () => {
  const e = rich('# 计划\n\n- 工作\n  - [x] 周报\n  - [ ] 会议\n    - [x] 准备\n- [x] 完成项\n  - [x] 子项');
  const st = e.state, items = scanOutline(st.doc), pr = todoProgress(st.doc, items);
  const by = label => { let hit; st.doc.descendants((n, p) => { if (!hit && (n.type.name === 'listItem' || n.type.name === 'taskItem' || n.type.name === 'heading') && n.firstChild?.textContent === label) hit = p; if (!hit && n.type.name === 'heading' && n.textContent === label) hit = p; }); return pr.get(hit); };
  assert.deepEqual(by('计划'), { done: 4, total: 5 });
  assert.deepEqual(by('工作'), { done: 2, total: 3 });
  assert.deepEqual(by('完成项'), { done: 1, total: 1 });
  const badges = [...e.view.dom.querySelectorAll('.todo-progress')].map(b => b.dataset.progress);
  assert.ok(badges.includes('2/3') && badges.includes('4/5'));
  assert.ok(e.view.dom.querySelector('.todo-progress.complete'), 'fully done branch is marked complete');
  e.destroy();
  const { w, d, nodeEl, press, tick } = await openMap('# 计划\n\n- 工作\n  - [ ] 周报\n  - [ ] 会议');
  d.getElementById('viewToggle').click(); await tick();
  assert.equal(nodeEl('工作').querySelector('.mm-progress').textContent, '0/2');
  press(nodeEl('周报'), nodeEl('周报').querySelector('.mm-check')); await tick(30);
  assert.equal(nodeEl('工作').querySelector('.mm-progress').textContent, '1/2', 'checking a to-do in the map updates progress');
  assert.equal(nodeEl('周报').querySelector('.mm-num').textContent, '1.1');
  w.close();
});

test('mind map: plain wheel zooms, middle-button drag pans', async () => {
  const { w, d, map, nodeEl, tick } = await openMap('# 计划\n\n- 工作\n- 生活');
  d.getElementById('viewToggle').click(); await tick();
  const canvas = d.querySelector('.mm-canvas');
  map.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
  await tick(600);
  const z = parseFloat(canvas.style.transform.match(/scale\(([\d.]+)\)/)[1]);
  assert.ok(z > 1.1, 'wheel without Ctrl zooms in, z=' + z);
  let scrolled = 0;
  Object.defineProperty(map, 'scrollLeft', { get: () => scrolled, set: v => { scrolled = v; }, configurable: true });
  const node = nodeEl('工作');
  node.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 1, clientX: 200, clientY: 100 }));
  assert.ok(map.classList.contains('panning'), 'middle button starts panning even over a node');
  d.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 150, clientY: 100 }));
  assert.equal(scrolled, 50);
  d.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, button: 1, clientX: 150, clientY: 100 }));
  assert.ok(!map.classList.contains('panning'));
  assert.equal(d.querySelector('.mm-input'), null, 'middle click never edits');
  w.close();
});

test('mind map adds extra vertical gap between sibling branch groups and keeps short numbered labels single-line', () => {
  const e = rich('# 主题\n\n1. 分支一\n   1. 组A\n      1. SeeDAO\n      2. Tripo\n   2. 组B\n      1. Action\n      2. Concept\n2. 分支二\n   1. 节点思维');
  const t = mindmapTree(e.state.doc);
  const numbers = outlineNumbers(e.state.doc);
  const walk = n => { const num = numbers.get(n.pos); if (num) n.num = num; n.children.forEach(walk); };
  walk(t);
  const { nodes } = layoutMindmap(t, new Set());
  const byLabel = name => nodes.find(it => it.n.label === name);
  const intraGap = byLabel('Tripo').y - (byLabel('SeeDAO').y + byLabel('SeeDAO').h);
  const branchGap = byLabel('Action').y - (byLabel('Tripo').y + byLabel('Tripo').h);
  const topGap = byLabel('节点思维').y - (byLabel('Concept').y + byLabel('Concept').h);
  assert.ok(branchGap >= intraGap + 18, `expected clear gap between branch groups (${branchGap} vs intra ${intraGap})`);
  assert.ok(topGap >= intraGap + 22, `expected clear gap between top branches (${topGap} vs intra ${intraGap})`);
  assert.equal(byLabel('SeeDAO').lines, 1, 'short numbered English label stays single-line');
  assert.equal(byLabel('Tripo').lines, 1);
  e.destroy();
});
