import { installSearch } from './global-search.js';
import { decide } from './decision.js';
import { dayKey, atDay, offset, monday, clock, minute, rangeOf, segments } from './schedule-layout.js';

const $ = id => document.getElementById(id);
const api = window.schedule;
const root = document.documentElement;
root.dataset.theme = location.search === '?theme=dark' ? 'dark' : 'light';
const today = () => dayKey(new Date());
const fmt = (key, opts) => atDay(key).toLocaleDateString('en-US',opts);
const monthTitle = key => fmt(key,{month:'long',year:'numeric'});
const nice = key => fmt(key,{weekday:'short',month:'short',day:'numeric'});
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const utc = () => {
  const minutes = -new Date().getTimezoneOffset();
  return 'GMT' + (minutes >= 0 ? '+' : '−') + Math.floor(Math.abs(minutes)/60) +
    (minutes % 60 ? ':' + String(Math.abs(minutes)%60).padStart(2,'0') : '');
};
let focus = today(), month = focus.slice(0,7)+'-01', count = innerWidth < 950 ? 3 : 7;
let days = [], events = [], onlyLinked = false, selected, revision = 0, loadedRange, timer, savingContent = false, contentDirty = false;
let currentDay = today(), hydrated = false;
function el(tag, name, text) {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text != null) node.textContent = text;
  return node;
}
function button(name, title, action) {
  const node = el('button',name);
  node.title = title; node.setAttribute('aria-label',title); node.onclick = action;
  return node;
}
function sidebar(open) {
  document.body.classList.toggle('closed',!open);
  $('toggle').setAttribute('aria-expanded',String(open));
}
function collapseNarrow() { if (innerWidth <= 820) sidebar(false); }
function notice(message='') {
  $('message').hidden = !message;
  $('message').textContent = message;
}
function mini() {
  $('miniMonth').textContent = monthTitle(month);
  const grid = $('mini');
  grid.replaceChildren(...'MTWTFSS'.split('').map(label => el('span','',label)));
  const start = monday(month);
  for (let i=0;i<42;i++) {
    const key = offset(start,i);
    const cell = button('',nice(key),()=>{ collapseNarrow(); go(key); });
    cell.textContent = atDay(key).getDate();
    cell.classList.toggle('outside',key.slice(0,7)!==month.slice(0,7));
    cell.classList.toggle('inView',days.includes(key));
    cell.setAttribute('aria-pressed',String(key===focus));
    if (key===today()) cell.setAttribute('aria-current','date');
    grid.append(cell);
  }
}
function jumpMonth(step) {
  const date = atDay(month);
  date.setMonth(date.getMonth()+step);
  month = dayKey(date); mini();
}
function period(event) {
  if (event.start.length===10) {
    const end = offset(event.end,-1);
    return nice(event.start) + (end===event.start ? '' : ' – '+nice(end)) + ' / All day';
  }
  const start = new Date(event.start), end = new Date(event.end);
  return nice(dayKey(start)) + ' / ' + clock(start) + ' – ' +
    (dayKey(start)===dayKey(end) ? '' : nice(dayKey(end))+' / ') + clock(end) + '\n' + zone;
}
function describe(event, { keepInput = false } = {}) {
  selected = event;
  $('subject').textContent = event.title || 'Untitled';
  $('period').textContent = period(event);
  const editable = event.editable !== false;
  const textarea = $('eventContent');
  if (textarea && !keepInput) {
    textarea.value = event.description || '';
    contentDirty = false;
  }
  if (textarea) {
    textarea.disabled = !editable;
    textarea.placeholder = editable
      ? 'Add notes or content… (syncs to Google Calendar)'
      : 'Read-only event (cannot edit in Google Calendar)';
  }
  if ($('saveContent')) {
    $('saveContent').hidden = !editable;
    $('saveContent').disabled = savingContent;
  }
  $('note').hidden = !event.linked;
  if (!keepInput) $('detailMessage').hidden = true;
}
function details(event) {
  describe(event);
  $('details').showModal();
}
async function saveEventContent() {
  if (!selected || savingContent || selected.editable === false) return;
  const textarea = $('eventContent');
  const id = selected.id;
  const nextContent = textarea ? textarea.value : '';
  savingContent = true;
  if ($('saveContent')) $('saveContent').disabled = true;
  $('detailMessage').textContent = 'Syncing to Google Calendar…';
  $('detailMessage').hidden = false;
  try {
    const result = await api.saveContent(id, nextContent);
    if (result?.error) throw Error(result.error);
    const saved = typeof result?.description === 'string' ? result.description : nextContent;
    const match = events.find(e => e.id === id);
    if (match) match.description = saved;
    if (selected?.id !== id) return;
    if (!match) {
      contentDirty = true;
      $('detailMessage').textContent = 'Event unavailable. Copy your draft before closing.';
      $('detailMessage').hidden = false;
      return;
    }
    selected.description = saved;
    contentDirty = textarea.value !== nextContent;
    $('detailMessage').textContent = contentDirty ? 'New changes not yet saved' : 'Synced to Google Calendar';
    $('detailMessage').hidden = false;
  } catch (err) {
    if (selected?.id !== id) return;
    $('detailMessage').textContent = err.message || 'Could not sync content to Google Calendar.';
    $('detailMessage').hidden = false;
  } finally {
    savingContent = false;
    if ($('saveContent')) $('saveContent').disabled = false;
  }
}
async function follow(kind) {
  if (!selected || !await allowClose()) return;
  try {
    const result = await api[kind](selected.id);
    if (result.error) throw Error(result.error);
    $('details').close();
  } catch (err) {
    $('detailMessage').textContent = err.message || 'Refresh and try again.';
    $('detailMessage').hidden = false;
  }
}
function eventButton(event, name) {
  return button(name + (event.linked?' link':''),(event.title||'Untitled')+'\n'+period(event),()=>details(event));
}
function agenda({all,timed}) {
  $('focusDay').textContent = nice(focus);
  const list = $('dayList'); list.replaceChildren();
  for (const entry of [...all.map(event=>({event,label:'All day'})), ...timed]) {
    const item = eventButton(entry.event,'item');
    const label = el('span','',entry.event.title||'Untitled');
    label.append(el('small','',entry.label));
    item.append(el('i'),label);
    list.append(item);
  }
  if (!list.children.length) list.append(el('p','',hydrated ? 'No events' : '—'));
}
function showNow() {
  $('now')?.remove();
  const column = $('hours').children[days.indexOf(today())+1];
  if (!column?.classList.contains('column')) return;
  const line = el('div'); line.id='now';
  line.style.top = minute(new Date()) + 'px'; column.append(line);
}
function draw() {
  if (!days.length) return;
  const scroll = $('scroll'), prevY = scroll.scrollTop, prevX = scroll.scrollLeft;
  const first = days[0], last = days.at(-1);
  $('rangeTitle').textContent = first.slice(0,7) === last.slice(0,7) ? monthTitle(first) :
    fmt(first,{month:'short',...(first.slice(0,4)!==last.slice(0,4) && {year:'numeric'})})+' – '+fmt(last,{month:'short',year:'numeric'});
  root.style.setProperty('--days',count);
  $('all').setAttribute('aria-pressed',String(!onlyLinked));
  $('linked').setAttribute('aria-pressed',String(onlyLinked));
  document.querySelectorAll('[data-days]').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.days===count)));
  mini();
  $('zone').textContent = zone + ' / ' + utc();
  $('dates').replaceChildren(el('span','gutter',utc()));
  $('allDays').replaceChildren(el('span','gutter','All day'));
  const axis = el('div','axis');
  for(let h=1;h<24;h++) {
    const tick=el('span','',String(h).padStart(2,'0')+':00');
    tick.style.top=h*60+'px'; axis.append(tick);
  }
  $('hours').replaceChildren(axis);
  const items = onlyLinked ? events.filter(e=>e.linked) : events;
  for (const key of days) {
    const date=atDay(key);
    const head=button(key===focus?'selected':'',nice(key),()=>go(key,1));
    if(key===today()) head.setAttribute('aria-current','date');
    head.append(el('span','',fmt(key,{weekday:'short'})),el('strong','',date.getDate()));
    $('dates').append(head);
    const parts=segments(items,key);
    if(key===focus) agenda(parts);
    const all=el('div');
    for(const event of parts.all) {
      const node=eventButton(event,'event');
      node.textContent=event.title||'Untitled'; all.append(node);
    }
    $('allDays').append(all);
    const column=el('div','column');
    if([0,6].includes(date.getDay())) column.classList.add('weekend');
    for(const {event,y,bottom,lane,columns,label} of parts.timed) {
      const height=bottom-y-2;
      const node=eventButton(event,'event');
      Object.assign(node.style,{top:y+'px',height:height+'px',left:'calc('+100*lane/columns+'% + 2px)',width:'calc('+100/columns+'% - 4px)'});
      const title=el('span','',event.title||'Untitled');
      if(height<40) {
        node.classList.add('compact'); node.append(title);
      } else node.append(el('small','',label),title);
      column.append(node);
    }
    $('hours').append(column);
  }
  showNow();
  scroll.scrollTop=prevY; scroll.scrollLeft=prevX;
}
function position() {
  const scroll=$('scroll');
  const available=Math.max(120,scroll.clientHeight-$('heads').offsetHeight);
  const firstEvent=events.filter(e=>e.start.length>10 && (!onlyLinked||e.linked))
    .map(e=>new Date(e.start)).filter(d=>dayKey(d)===focus).sort((a,b)=>a-b)[0];
  const anchor=focus===today()?minute(new Date()):firstEvent?minute(firstEvent):540;
  scroll.scrollTop=Math.max(0,anchor-available*0.32);
  const cell=$('dates').querySelector('.selected');
  if(cell && cell.offsetLeft+cell.offsetWidth>scroll.clientWidth) scroll.scrollLeft=cell.offsetLeft-scroll.clientWidth/2;
  else scroll.scrollLeft=0;
}
async function load(center=false, clear=false) {
  const seq=++revision;
  center ||= !hydrated;
  const range=rangeOf(focus,count);
  days=range.days;
  const stamp=range.start+'/'+range.end;
  if (clear || loadedRange!==stamp) {
    events=[]; hydrated=false; loadedRange=undefined;
    if ($('details').open && !contentDirty && !savingContent) $('details').close();
    draw(); notice('Loading calendar…');
  }
  $('reload').setAttribute('aria-busy','true');
  try {
    const result=await api.range(range.start,range.end);
    if (seq!==revision||result.stale) return;
    if (result.error) throw Error(result.error);
    const changed=JSON.stringify(events)!==JSON.stringify(result.events);
    events=result.events; loadedRange=stamp;
    const redraw=!hydrated || changed || center;
    hydrated=true;
    notice();
    if (redraw) draw();
    if (center) position();
    if ($('details').open) {
      const next=events.find(e=>e.id===selected?.id);
      if (next) describe(next, { keepInput: contentDirty || savingContent });
      else if (contentDirty || savingContent) {
        $('detailMessage').hidden = false;
        $('detailMessage').textContent = 'Event unavailable. Copy your draft before closing.';
      } else $('details').close();
    }
  } catch (error) {
    if(seq===revision) notice((hydrated?'Showing the last available schedule. ':'')+(error.message||'Could not load events.'));
  } finally {
    if(seq===revision) $('reload').setAttribute('aria-busy','false');
  }
}
function go(key,n=count) {
  focus=key; count=n; month=key.slice(0,7)+'-01';
  load(true);
}
function filter(linked) { onlyLinked=linked; draw(); collapseNarrow(); }
$('monthBack').onclick=()=>jumpMonth(-1);
$('monthNext').onclick=()=>jumpMonth(1);
$('back').onclick=()=>go(offset(focus,-count));
$('next').onclick=()=>go(offset(focus,count));
$('today').onclick=()=>go(today());
$('toggle').onclick=()=>sidebar(document.body.classList.contains('closed'));
$('reload').onclick=()=>load();
$('all').onclick=()=>filter(false);
$('linked').onclick=()=>filter(true);
let askingToClose = false;
async function allowClose() {
  if (!contentDirty && !savingContent) return true;
  if (askingToClose || savingContent) return false;
  askingToClose = true;
  try { return await decide('Discard unsaved changes?', { accept: 'Discard' }); }
  finally { askingToClose = false; }
}
async function closeDetails() {
  if (!await allowClose()) return false;
  contentDirty = false;
  $('details').close();
  return true;
}
$('dismiss').onclick = closeDetails;
$('details').addEventListener('cancel', e => { e.preventDefault(); closeDetails(); });
window.addEventListener('beforeunload', e => {
  if ($('details').open && (contentDirty || savingContent)) {
    e.preventDefault();
    e.returnValue = false;
    closeDetails().then(ok => { if (ok) window.close(); });
  }
});
$('saveContent').onclick=()=>saveEventContent();
$('eventContent').oninput=()=>{ contentDirty = true; };
$('eventContent').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 's' || e.key === 'Enter')) {
    e.preventDefault();
    saveEventContent();
  }
});
$('note').onclick=()=>follow('note');
$('details').onclose=()=>{selected=null; contentDirty=false;};
document.querySelectorAll('[data-days]').forEach(b=>b.onclick=()=>go(focus,+b.dataset.days));
document.querySelector('main').addEventListener('pointerdown',e=>{if(!e.target.closest('#toggle'))collapseNarrow();});
document.addEventListener('keydown', e=>{
  if (e.ctrlKey||e.altKey||e.metaKey||e.isComposing||$('details').open) return;
  const action={t:()=>go(today()),d:()=>go(focus,1),3:()=>go(focus,3),w:()=>go(focus,7),
    arrowleft:()=>$('back').click(),arrowright:()=>$('next').click(),escape:()=>sidebar(false)}[e.key.toLowerCase()];
  if (action) { e.preventDefault(); action(); }
});
collapseNarrow();
function resetSelection() {
  if (today()!==currentDay) {
    const follow=focus===currentDay;
    currentDay=today();
    if(follow) { go(currentDay); return; }
    draw();
  }
  showNow(); load();
}
const off=api.onChange(()=>{
  ++revision;
  clearTimeout(timer);
  timer=setTimeout(()=>load(false,true),180);
});
const poll=setInterval(()=>{
  if (document.hidden) return;
  resetSelection();
},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)resetSelection();});
window.addEventListener('unload',()=>{off?.(); clearInterval(poll); clearTimeout(timer);});
load(true);

installSearch({ getData:api.searchData, navigate:api.searchOpen });
