import { makeIndex, lookup } from './search-index.js';

const styles = `
#quickFind{--q-ink:var(--ink,#171717);width:min(640px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:86vh;max-height:86dvh;margin:auto;padding:0;overflow:hidden;box-sizing:border-box;color:var(--q-ink);background:color-mix(in srgb,var(--q-ink) 5%,white);border:1px solid color-mix(in srgb,var(--q-ink) 20%,transparent);border-radius:12px;box-shadow:0 12px 56px #0003;text-align:left;-webkit-app-region:no-drag;letter-spacing:normal}
#quickFind[data-dark]{background:#191a1c;color:#f3f3f3;--q-ink:#f3f3f3}
#quickFind::backdrop{background:#0005}
#quickFind[open]{display:flex;flex-direction:column}
#quickFind [hidden]{display:none!important}
#quickFind header{display:flex;flex:none;align-items:center;padding:10px 14px;gap:9px;background:none;position:static;border:0;border-bottom:1px solid #8884;height:auto;-webkit-app-region:no-drag}
#quickFind button,#quickFind input{font:inherit;color:inherit;letter-spacing:normal;border:0;background:transparent;text-align:left;box-shadow:none;cursor:pointer}
#quickFind input{width:0;min-width:0;flex:1;font-size:16px;cursor:text;padding:6px 0;outline:none}
#quickFind button{padding:6px 9px;font-size:13px;border-radius:6px;white-space:normal;height:auto}
#quickFind button:hover,#quickFind button:focus-visible,#quickFind .qHit[data-active]{background:#8882}
#quickFind .qCount{font-size:12px;opacity:.7;padding:9px 16px 5px}
#quickFind .qResults{overflow:auto;overscroll-behavior:contain;max-height:58vh;max-height:58dvh;min-height:60px;padding:3px 7px 9px}
#quickFind .qHit{display:flex;align-items:stretch;flex-direction:column;gap:4px;width:100%;padding:10px;line-height:1.4;white-space:normal;overflow-wrap:anywhere;min-height:0}
#quickFind .qHit[data-active]{box-shadow:inset 3px 0 0 currentColor}
#quickFind .qHit strong{font-size:14px;font-weight:600}
#quickFind .qPath{font-size:12px;line-height:1.5;opacity:.84;white-space:normal;overflow-wrap:anywhere}
#quickFind .qExcerpt{font-size:12px;opacity:.66;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#quickFind .qMore{display:block;width:100%;text-align:center;padding:10px}
#quickFind .qRead{padding:12px 16px 18px;overflow:auto}
#quickFind .qRead h3{font-size:13px;font-weight:500;overflow-wrap:anywhere;margin:0 0 12px}
#quickFind .qRead textarea{background:transparent;color:inherit;width:100%;box-sizing:border-box;resize:none;font:inherit;height:45vh;height:45dvh;line-height:1.6;padding:12px;border:1px solid #8885;user-select:text}
[data-find-all]{cursor:pointer;color:inherit;border:none;background:none;font:inherit;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;border-radius:5px;padding:6px 9px;-webkit-app-region:no-drag}
[data-find-all]:hover{background:#8882}
[data-find-all] kbd{font:inherit;opacity:.7;font-size:11px}
#sidebar [data-find-all]{margin:3px 12px 9px;background:#8881;text-align:left}
#drawer [data-find-all]{width:100%;margin-bottom:8px;background:#8881}
@media(max-height:420px){#quickFind .qResults{max-height:55dvh}#quickFind header{padding:4px 10px}}
`;

export function installSearch({ getData, prepare, navigate }) {
  if (!getData) return;
  const style = document.createElement('style');
  style.textContent = styles;
  document.head.append(style);
  const dialog = document.createElement('dialog');
  dialog.id = 'quickFind';
  dialog.setAttribute('aria-label','Global search');
  dialog.innerHTML = `<header><button type="button" class="qBack" hidden>Back</button>
    <input type="search" placeholder="Search everything…" aria-label="Search everything" autocomplete="off" spellcheck="false">
    <button type="button" class="qClose" aria-label="Close search">Esc</button></header>
    <div class="qCount" role="status"></div><div class="qResults"></div>
    <div class="qRead" hidden><h3></h3><textarea readonly aria-label="Saved text"></textarea><button type="button" class="qOriginal">Open original</button></div>`;
  document.body.append(dialog);
  const $ = s => dialog.querySelector(s);
  const field = $('input'), results = $('.qResults'), status = $('.qCount'), reader = $('.qRead');
  let index = [], buttons = [], active = -1, limit = 40, ticket = 0, busy = false;
  function choose(i, scroll = false) {
    buttons[active]?.removeAttribute('data-active');
    active = i;
    const b = buttons[i];
    if (!b) return;
    b.dataset.active = '';
    field.setAttribute('aria-activedescendant', b.id);
    if (scroll) b.scrollIntoView?.({ block:'nearest' });
  }
  function reading(yes) {
    reader.hidden = $('.qBack').hidden = !yes;
    results.hidden = status.hidden = field.hidden = yes;
    if (!yes) field.focus();
  }
  function close() {
    ticket++;
    dialog.close();
    index = []; buttons = []; results.replaceChildren();
    $('textarea').value = field.value = $('h3').textContent = '';
    $('.qOriginal').onclick = null;
  }
  async function go(target) {
    if (busy) return;
    busy = true;
    try {
      close();
      await navigate(target);
    } catch (err) {
      dialog.showModal();
      reading(false);
      status.textContent = err.message || 'Could not open result';
    } finally { busy = false; }
  }
  function render() {
    const hits = lookup(index,field.value);
    results.replaceChildren();
    field.removeAttribute('aria-activedescendant');
    buttons = []; active = -1;
    status.textContent = hits.length ? hits.length + (hits.length === 1 ? ' result' : ' results') : 'No matches';
    for (const {row,paths,version,excerpt} of hits.slice(0,limit)) {
      const group = document.createElement('div');
      group.setAttribute('role','group');
      group.setAttribute('aria-label',row.title);
      results.append(group);
      paths.forEach((target, pos) => {
        const b = document.createElement('button');
        b.className = 'qHit'; b.type = 'button';
        const i = buttons.length;
        buttons.push(b); b.id = 'qHit' + i;
        const title = document.createElement('strong');
        title.textContent = row.title;
        const line = document.createElement('span');
        line.className = 'qPath';
        line.textContent = target.path + (version ? ' / Versions / ' + new Date(version.updated).toLocaleString() : '');
        if (!pos) b.append(title);
        b.append(line);
        if (excerpt && !pos && excerpt !== row.title && excerpt !== '# ' + row.title) {
          const preview = document.createElement('span');
          preview.className = 'qExcerpt'; preview.textContent = excerpt; b.append(preview);
        }
        b.onfocus = () => choose(i);
        b.onclick = () => {
          if (!version && !target.archive) return go(target);
          reading(true);
          $('h3').textContent = line.textContent;
          $('textarea').value = version?.text ?? row.body;
          $('.qOriginal').hidden = !version;
          $('.qOriginal').onclick = () => go(target);
          $('textarea').focus();
        };
        group.append(b);
      });
    }
    if (hits.length > limit) {
      const more = document.createElement('button');
      more.className = 'qMore'; more.textContent = 'Show more';
      more.onclick = () => { const next = buttons.length; limit += 40; render(); choose(next,true); field.focus(); };
      results.append(more);
    }
    if (buttons.length) choose(0);
  }
  async function open() {
    if (dialog.open) { reading(false); field.select(); return; }
    if (busy || document.querySelector('dialog[open]')) return;
    const previous = document.activeElement;
    const token = ++ticket;
    dialog.toggleAttribute('data-dark', document.documentElement.dataset.theme === 'dark');
    field.value = ''; limit = 40; results.scrollTop = 0;
    dialog.showModal(); reading(false); status.textContent = 'Searching…';
    try {
      const ready = await prepare?.();
      if (token !== ticket) return;
      if (ready === false) { close(); previous?.focus(); return; }
      const data = await getData();
      if (token !== ticket) return;
      index = makeIndex(data);
      render();
    } catch (err) { if (token === ticket) status.textContent = err.message || 'Search unavailable'; }
  }
  field.oninput = () => { limit = 40; results.scrollTop = 0; render(); };
  $('.qClose').onclick = close;
  $('.qBack').onclick = () => reading(false);
  dialog.oncancel = e => { e.preventDefault(); close(); };
  dialog.onclick = e => { if (e.target === dialog) close(); };
  document.addEventListener('click', e => { if (e.target.closest?.('[data-find-all]')) open(); });
  document.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) {
      if (dialog.open) e.stopImmediatePropagation();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault(); e.stopImmediatePropagation(); open(); return;
    }
    if (!dialog.open) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (!reader.hidden || !buttons.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = active + (e.key === 'ArrowDown' ? 1 : -1);
      if (next === buttons.length && $('.qMore')) $('.qMore').click();
      else { field.focus(); choose((next+buttons.length)%buttons.length,true); }
    } else if (e.key === 'Enter' && e.target === field) {
      e.preventDefault(); buttons[active]?.click();
    }
  }, true);
}
