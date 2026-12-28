import { decide } from './decision.js';
const $ = id => document.getElementById(id);
const dayAfter = (day, count) => {
  const date = new Date(day + 'T00:00Z');
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};
const local = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function display(value) {
  if (value.start.length === 10) return { start: value.start, end: dayAfter(value.end, -1), all: true };
  return { start: local(new Date(value.start)), end: local(new Date(value.end)), all: false };
}
function when(value) {
  const { start, end, all } = display(value);
  if (all) return (start === end ? start : start + ' – ' + end) + ' / All day';
  const finish = start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end.replace('T', ' ');
  return start.replace('T', ' ') + ' – ' + finish;
}
const detail = value => (value.title || 'Untitled') + '\n' + when(value);
function instant(input, previous) {
  if (previous && local(new Date(previous)) === input) return previous;
  const date = new Date(input);
  if (!Number.isFinite(date.getTime()) || local(date) !== input) throw Error('Check the local time.');
  return date.toISOString();
}
export function calendarUI(api, current, prepare) {
  if (!api.calendar) return () => {};
  const dialog = $('calendarDialog'), notice = $('calNotice');
  let state, noteId, request = 0, busy = false, editing = false, creating = false;
  if (api.showSchedule) {
    $('scheduleOpen').hidden = false;
    $('scheduleOpen').onclick = async () => {
      if (!prepare() || busy) return;
      try {
        const result = await api.calendar(current().id, 'status');
        if (!result.state?.connected) return open();
        await api.showSchedule();
      } catch { await open(); notice.textContent = 'Could not open the calendar.'; }
    };
    $('scheduleOpen').oncontextmenu = e => { e.preventDefault(); open(); };
    $('calView').onclick = async () => {
      try { await api.showSchedule(); if (!editing && !creating) dialog.close(); }
      catch { notice.textContent = 'Could not open the calendar.'; }
    };
  }
  function strip() {
    const link = state?.link;
    $('calendarStrip').hidden = !link;
    if (!link) return;
    const label = link.missing ? 'Missing' : link.conflict ? 'Conflict' : state.otherAccount ? 'Paused' :
      state.error ? 'Retry' : link.pending ? 'Pending' : '';
    $('calendarWhen').textContent = (label ? label + ' / ' : '') + when(link.value);
    $('calendarSummary').textContent = link.value.title;
    $('calendarStrip').title = detail(link.value);
  }
  let originalStart;
  function inputs(all, start, end) {
    originalStart = start;
    $('calAll').checked = all;
    for (const [id, value] of [['calStart', start], ['calEnd', end]]) {
      $(id).type = all ? 'date' : 'datetime-local';
      $(id).value = value;
    }
    $('calZone').textContent = all ? 'Includes the end date.' : 'Local time / ' + Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  function form(value) {
    const { start, end, all } = display(value);
    $('calForm').hidden = false;
    $('calAllRow').hidden = !creating;
    $('calSave').textContent = creating ? 'Create & link' : 'Save & sync';
    $('calName').value = value.title;
    inputs(all, start, end);
    editing = false;
  }
  function render() {
    creating = editing = false;
    const { link, email, connected, configured, otherAccount, error } = state;
    const ready = connected && !otherAccount;
    $('calAccount').textContent = email ? email + ' / Primary calendar' : '';
    $('calSetup').hidden = connected;
    $('calView').hidden = !connected || !api.showSchedule;
    $('calImport').hidden = connected;
    $('calConnect').hidden = !configured;
    $('calConnect').textContent = connected ? 'Sign in again' : 'Sign in';
    $('calImport').classList.toggle('primary', !configured);
    $('calDisconnect').hidden = !connected;
    $('calChoose').hidden = !ready || !!link;
    $('calSearch').hidden = $('calForm').hidden = true;
    $('calResults').replaceChildren();
    $('calLinked').hidden = !link;
    $('calSync').hidden = !ready;
    $('calOpen').hidden = !ready || !link?.htmlLink || !!link.missing;
    $('calConflict').hidden = !ready || !link?.conflict;
    if (link?.conflict) {
      $('calLocalValue').textContent = detail(link.value);
      $('calRemoteValue').textContent = detail(link.conflict);
    }
    if (ready && link && !link.conflict && !link.missing) form(link.value);
    notice.textContent = error || (otherAccount ? 'Sign in as ' + state.requiredEmail + ' to resume.' :
      link?.missing ? 'Event unavailable. The local schedule is kept. Retry or unlink.' :
      link?.pending && !link.conflict ? 'Saved locally. Waiting to sync.' : '');
  }
  async function refresh(force = false) {
    const id = current()?.id, seq = ++request;
    if (noteId !== id) {
      if (dialog.open) dialog.close();
      noteId = id; state = null; strip();
    }
    if (!id || (busy && !force)) return;
    try {
      const result = await api.calendar(id, 'status');
      if (seq !== request || current()?.id !== id || !result.state) return;
      if (dialog.open && !force && (editing || creating)) {
        if (result.state.link?.version !== state.link?.version) notice.textContent = 'Schedule changed. Reopen to review it.';
        return;
      }
      state = result.state;
      strip();
      if (dialog.open) render();
    } catch { notice.textContent = 'Calendar unavailable.'; }
  }
  async function open() {
    if (busy || !prepare()) return;
    await refresh(true);
    if (!state || dialog.open) return;
    render(); dialog.showModal();
  }
  $('calendarSettings').onclick = $('calendarStrip').onclick = open;
  $('calClose').onclick = () => dialog.close();
  $('calCancel').onclick = () => refresh(true);
  async function run(action, payload = {}) {
    if (busy || noteId !== current()?.id) return;
    const id = noteId;
    ++request;
    busy = true;
    notice.textContent = ['connect','import'].includes(action) ? 'Complete sign-in in your browser…' :
      action === 'find' ? 'Finding events…' : 'Updating…';
    const controls = dialog.querySelectorAll('button:not(#calClose),input');
    controls.forEach(el => el.disabled = true);
    try {
      const result = await api.calendar(id, action, { ...payload, version: state.link?.version });
      if (current()?.id !== id) return;
      if (result.error) throw Error(result.error);
      notice.textContent = '';
      if (result.events) return results(result.events);
      if (!result.state) return;
      state = result.state;
      strip(); render();
      if (['save','link','local','remote'].includes(action) && !state.error && !state.link?.conflict && !state.link?.missing && dialog.open)
        dialog.close();
    } catch (e) { notice.textContent = e.message || 'Try again.'; }
    finally {
      busy = false; controls.forEach(el => el.disabled = false);
      if (id !== current()?.id || !dialog.open) refresh();
    }
  }
  for (const action of ['Import','Connect','Sync','Local','Remote','Disconnect','Unlink']) {
    $('cal' + action).onclick = async () => {
      if (action === 'Unlink' && !await decide('Remove the link and any pending local edits? The Google event will stay.')) return;
      if (action === 'Disconnect' && !await decide('Remove the local sign-in and pause all calendar links?')) return;
      run(action.toLowerCase());
    };
  }
  for (const [id, url] of Object.entries({
    calProject: 'projectcreate', calEnable: 'apis/library/calendar-json.googleapis.com', calBrand: 'auth/branding',
    calAudience: 'auth/audience', calClients: 'auth/clients',
  })) $(id).onclick = () => api.external('https://console.cloud.google.com/' + url);
  $('calOpen').onclick = () => api.external(state.link.htmlLink);
  $('calNew').onclick = () => {
    creating = true; $('calChoose').hidden = true; notice.textContent = '';
    const start = new Date(Math.ceil((Date.now() + 60000) / 1800000) * 1800000);
    form({ title: current().title, start: start.toISOString(), end: new Date(+start + 3600000).toISOString() });
    $('calName').focus();
  };
  $('calForm').oninput = () => { editing = true; $('calSync').hidden = true; };
  $('calStart').onchange = () => {
    const start = $('calStart').value, end = $('calEnd').value;
    if (!start || !end) return;
    if (originalStart && end >= originalStart) {
      const shifted = new Date(Date.parse(end) + Date.parse(start) - Date.parse(originalStart));
      if (Number.isFinite(+shifted)) $('calEnd').value = $('calAll').checked ? shifted.toISOString().slice(0, 10) : local(shifted);
    }
    originalStart = start;
  };
  $('calAll').onchange = () => {
    const start = $('calStart').value.slice(0, 10) || local(new Date()).slice(0, 10);
    if ($('calAll').checked) inputs(true, start, start);
    else inputs(false, start + 'T09:00', start + 'T10:00');
  };
  $('calForm').onsubmit = e => {
    e.preventDefault();
    try {
      const all = $('calAll').checked, previous = state.link?.value;
      const start = $('calStart').value, end = $('calEnd').value;
      const value = {
        title: $('calName').value.trim(),
        start: all ? start : instant(start, previous?.start),
        end: all ? dayAfter(end, 1) : instant(end, previous?.end),
      };
      if (!value.title) throw Error('Enter a title.');
      if (value.start >= value.end) throw Error('Check the end date and time.');
      run('save', { value });
    } catch (error) { notice.textContent = error.message; }
  };
  function results(items) {
    $('calResults').replaceChildren();
    if (!items.length) notice.textContent = 'No eligible events on this date.';
    for (const item of items) {
      const button = document.createElement('button');
      button.textContent = detail(item);
      button.onclick = () => run('link', { eventId: item.id });
      $('calResults').append(button);
    }
  }
  function find() {
    const day = $('calDay').value;
    $('calResults').replaceChildren();
    if (!day) return;
    run('find', { start: new Date(day + 'T00:00').toISOString(), end: new Date(dayAfter(day, 1) + 'T00:00').toISOString() });
  }
  $('calBrowse').onclick = () => {
    $('calSearch').hidden = false;
    $('calDay').value = local(new Date()).slice(0, 10); find();
  };
  $('calDay').onchange = find;
  const off = api.onCalendar?.(() => refresh());
  window.addEventListener('unload', () => off?.());
  return refresh;
}
