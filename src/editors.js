import { Extension, Node } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from '@tiptap/markdown';
import { Outline } from './outline.js';

export function resolveImageSrc(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  if (/^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,/i.test(s)) return s;
  if (/^note-asset:\/\/notes\//i.test(s)) return s;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) || s.startsWith('//')) return '';
  const cleaned = s.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  if (!cleaned) return '';
  const parts = cleaned.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) return '';
  if (typeof window !== 'undefined' && window.notes?.resolveImage) return window.notes.resolveImage(parts.join('/'));
  return 'note-asset://notes/' + parts.map(encodeURIComponent).join('/');
}

export const NoteImage = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      src: { default: null, parseHTML: el => el.getAttribute('data-md-src') || el.getAttribute('src') },
      alt: { default: '' },
      title: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: 'img[src]' }, { tag: 'img[data-md-src]' }];
  },
  renderHTML({ HTMLAttributes }) {
    const rawSrc = HTMLAttributes.src || '';
    const displaySrc = resolveImageSrc(rawSrc);
    const attrs = { class: 'note-image', 'data-md-src': rawSrc, alt: HTMLAttributes.alt || '', loading: 'lazy' };
    if (displaySrc) attrs.src = displaySrc;
    if (HTMLAttributes.title) attrs.title = HTMLAttributes.title;
    return ['img', attrs];
  },
  markdownTokenName: 'image',
  parseMarkdown: (token, helpers) => helpers.createNode('image', {
    src: token.href || '',
    alt: token.text || '',
    title: token.title || null,
  }),
  renderMarkdown: node => {
    const src = node.attrs?.src || '';
    const alt = String(node.attrs?.alt || '').replace(/([\[\]\\])/g, '\\$1');
    const title = node.attrs?.title ? ` "${String(node.attrs.title).replace(/"/g, '\\"')}"` : '';
    const href = /\s/.test(src) ? `<${src}>` : src;
    return `![${alt}](${href}${title})`;
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { selection } = this.editor.state;
        if (selection instanceof NodeSelection && selection.node.type.name === this.name) {
          const pos = selection.$to.pos;
          return this.editor.chain().insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1).run();
        }
        return false;
      },
    };
  },
});

// Tab / Shift+Tab on a heading moves it down / up one outline level, matching how they nest list items.
export function indentRich(editor) {
  if (editor.isActive('listItem')) { editor.commands.sinkListItem('listItem'); return true; }
  if (editor.isActive('taskItem')) { editor.commands.sinkListItem('taskItem'); return true; }
  if (editor.isActive('heading')) { const level = editor.getAttributes('heading').level; if (level < 6) editor.commands.setHeading({ level: level + 1 }); return true; }
  return editor.commands.insertContent('    ');
}
export function outdentRich(editor) {
  if (editor.isActive('listItem')) { editor.commands.liftListItem('listItem'); return true; }
  if (editor.isActive('taskItem')) { editor.commands.liftListItem('taskItem'); return true; }
  if (editor.isActive('heading')) { const level = editor.getAttributes('heading').level; if (level > 1) editor.commands.setHeading({ level: level - 1 }); return true; }
  const { $from } = editor.state.selection;
  const before = $from.parent.textBetween(0, $from.parentOffset);
  const spaces = before.match(/ {1,4}$/)?.[0].length || 0;
  if (spaces) editor.commands.deleteRange({ from: $from.pos - spaces, to: $from.pos });
  return true;
}
function ensureListItemParagraphs(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node.content)) {
    node.content = node.content.map(ensureListItemParagraphs);
  }
  if (node.type === 'listItem' || node.type === 'taskItem') {
    const children = Array.isArray(node.content) ? node.content : [];
    if (!children.length || children[0]?.type !== 'paragraph') {
      node.content = [{ type: 'paragraph', content: [] }, ...children];
    }
  }
  return node;
}

const normalizeListItemsKey = new PluginKey('normalizeListItems');
function buildListItemFixTransaction(state) {
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return null;
  const inserts = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'listItem' || node.type.name === 'taskItem') {
      if (node.childCount === 0 || node.firstChild.type.name !== 'paragraph') {
        inserts.push(pos + 1);
      }
    }
    return true;
  });
  if (!inserts.length) return null;
  const tr = state.tr;
  for (let i = inserts.length - 1; i >= 0; i--) {
    tr.insert(inserts[i], paragraph.create());
  }
  tr.setMeta('addToHistory', false);
  tr.setMeta('preventUpdate', true);
  tr.setMeta(normalizeListItemsKey, true);
  return tr;
}

// TipTap's Markdown parser can produce schema-invalid empty <li></li> or <li><ol>...</ol></li> nodes
// without a leading <p>, causing 0px height and misplacing the blinking caret on top of the "2." marker.
// Ensure every listItem/taskItem always starts with a real paragraph synchronously at parse time and on edits.
const SafeListItems = Extension.create({
  name: 'safeListItems',
  priority: 50,
  onBeforeCreate() {
    if (this.editor.options.content && typeof this.editor.options.content === 'object') {
      ensureListItemParagraphs(this.editor.options.content);
    }
    const md = this.editor.markdown;
    if (md && typeof md.parse === 'function' && !md.__safeListItemsWrapped) {
      const origParse = md.parse.bind(md);
      md.parse = (...args) => ensureListItemParagraphs(origParse(...args));
      md.__safeListItemsWrapped = true;
    }
  },
  onCreate() {
    const tr = buildListItemFixTransaction(this.editor.state);
    if (tr) this.editor.view.dispatch(tr);
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: normalizeListItemsKey,
        appendTransaction(trs, _old, state) {
          if (trs.some(t => t.getMeta(normalizeListItemsKey))) return null;
          if (!trs.some(t => t.docChanged)) return null;
          return buildListItemFixTransaction(state);
        },
      }),
    ];
  },
});

const StickyKeys = Extension.create({
  name: 'stickyKeys', priority: 1100,
  addKeyboardShortcuts() { return { Tab: () => indentRich(this.editor), 'Shift-Tab': () => outdentRich(this.editor) }; },
});
export function richExtensions() {
  return [StarterKit.configure({ link: { openOnClick: false }, underline: false }), NoteImage, TaskList, TaskItem.configure({ nested: true }), Markdown, Placeholder.configure({ placeholder: 'Write something…' }), StickyKeys, SafeListItems, Outline];
}
const STANDALONE_IMAGE_LINE = /^\s*(?:>+\s*)?!\[[^\]\n]*\]\((?:<[^>\n]+>|[^)\n]+)\)\s*$/;
function hasUnsupportedImage(md) {
  let inFence = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence || !line.includes('![')) continue;
    if (/!\[[^\]]*\]\[[^\]]*\]/.test(line)) return true;
    const matches = line.match(/!\[/g);
    if ((matches?.length || 0) !== 1 || !STANDALONE_IMAGE_LINE.test(line)) return true;
  }
  return false;
}
function stripCodeForDetection(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    // Strip inline code spans so mentions like `<div>` or `a | b` do not lock the note read-only.
    out.push(line.replace(/(`+)([^`]*?)\1/g, ''));
  }
  return out.join('\n');
}
export function requiresSource(md) {
  const cleaned = stripCodeForDetection(md);
  if (hasUnsupportedImage(cleaned)) return true;
  return /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*)?\/?>|^\s*\|.*\||^\s*\[\^|^---\s*\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)|^\s*[^\n]+\|[^\n]*\r?\n\s*[:| -]+\|/m.test(cleaned);
}
