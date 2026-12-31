import { decide, inform } from './decision.js';
import { createMobileRefer } from './mobile-refer.js';
import { dayKey, atDay, offset, monday, clock, minute, rangeOf, segments } from './schedule-layout.js';

const $ = id => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function statusTone(opt) {
  const raw = `${opt?.id || ''} ${opt?.name || ''}`.toLowerCase();
  if (/\b(done|complete|completed|finished)\b|已完成|完成/.test(raw)) return 'done';
  if (/\b(doing|progress|in progress|active|working)\b|进行中/.test(raw)) return 'doing';
  if (/\b(todo|not started|backlog|planned|open)\b|未开始|待办/.test(raw)) return 'todo';
  return 'neutral';
}

function makeStatusDot(opt) {
  const dot = el('span', `mStatusDot status-${statusTone(opt)}`);
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

const ICON_NOTES = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a1 1 0 0 1 1 1v11l-4 4H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z"/><path d="M15 20v-4a1 1 0 0 1 1-1h4"/><path d="M8 9h8M8 13h5"/></svg>';
const ICON_BOARD = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="5" height="16" rx="1.2"/><rect x="10" y="4" width="5" height="11" rx="1.2"/><rect x="17" y="4" width="4" height="14" rx="1.2"/></svg>';
const ICON_CALENDAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M7 3v4m10-4v4M3 10h18M7.5 14h2m2.5 0h2m-6.5 3.5h2"/></svg>';
const ICON_SYNC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-1.6 4.8M20 4v7h-7"/></svg>';
const ICON_CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

function fmtDate(key, opts) {
  return atDay(key).toLocaleDateString('en-US', opts);
}

function formatEventPeriod(event) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (event.start.length === 10) {
    const end = offset(event.end, -1);
    const nice = k => fmtDate(k, { weekday: 'short', month: 'short', day: 'numeric' });
    return nice(event.start) + (end === event.start ? '' : ' – ' + nice(end)) + ' / All day';
  }
  const start = new Date(event.start);
  const end = new Date(event.end);
  const nice = k => fmtDate(k, { weekday: 'short', month: 'short', day: 'numeric' });
  return nice(dayKey(start)) + ' / ' + clock(start) + ' – ' +
    (dayKey(start) === dayKey(end) ? '' : nice(dayKey(end)) + ' / ') + clock(end) + '\n' + zone;
}

function formatRelativeTime(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function initMobileViews({ workspace, calendar, store, prepareClose = () => true, openNote, syncNow, openCloudDialog, getCloudStatus }) {
  let activeTab = 'notes'; // 'notes' | 'board' | 'calendar'
  let returnContext = null; // { tab: 'board' | 'calendar', label: string, boardId?: string }

  // Board / Workspace state
  let wsSubMode = 'board'; // 'board' | 'pages'
  let activeBoardId = null;
  let boardFilter = '';
  let pageFilter = '';
  let activeColumnId = null;
  let activeCardNoteId = null;
  const collapsedPages = new Set();

  // Calendar state
  const today = () => dayKey(new Date());
  let calView = 'agenda'; // 'agenda' | 'day' | '3day'
  let calFocus = today();
  let calMonth = calFocus.slice(0, 7) + '-01';
  let calOnlyLinked = false;
  let selectedEvent = null;

  // Build mobile DOM shells dynamically so desktop index.html stays completely untouched
  const backStrip = el('div', 'mBackStrip');
  backStrip.id = 'mobileBackStrip';
  backStrip.hidden = true;
  const backBtn = el('button', 'mBackBtn');
  backBtn.id = 'mobileBackBtn';
  backBtn.type = 'button';
  const backContext = el('span', 'mBackContext');
  backContext.id = 'mobileBackContext';
  backStrip.append(backBtn, backContext);
  const editorArea = $('editorArea');
  if (editorArea?.parentNode) editorArea.parentNode.insertBefore(backStrip, editorArea);

  // Mobile Workspace (Boards & Pages) container
  const wsRoot = el('section', 'mView');
  wsRoot.id = 'mobileWorkspace';
  wsRoot.setAttribute('aria-label', 'Boards and Pages');
  wsRoot.hidden = true;
  wsRoot.innerHTML = `
    <header class="mViewHead">
      <div class="mPillScroll" id="mBoardTabs" role="tablist" aria-label="Boards and Pages"></div>
      <div class="mHeadActions">
        <button data-find-all class="mIconBtn" type="button" aria-label="Search everything"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></button>
        <button id="mWsAddBoard" class="mIconBtn" type="button" title="New board" aria-label="New board">＋</button>
        <button id="mWsSync" class="mIconBtn" type="button" title="Sync now" aria-label="Sync now">${ICON_SYNC}</button>
      </div>
    </header>
    <div id="mReferStage" hidden></div>
    <div id="mBoardControls" class="mSubBar">
      <input id="mBoardSearch" class="mSearchInput" type="search" placeholder="Filter cards…" aria-label="Filter cards">
      <select id="mGroupBySelect" class="mSelect" aria-label="Group board by property"></select>
      <button id="mManageBoard" class="mPrimaryChip" type="button">Manage</button>
      <button id="mQuickAddCard" class="mPrimaryChip" type="button">＋ Card</button>
    </div>
    <div id="mColJumpBar" class="mColJumpBar" aria-label="Board columns"></div>
    <div id="mBoardStage" class="mBoardStage"></div>
    <div id="mPagesStage" class="mPagesStage" hidden>
      <div class="mSubBar">
        <input id="mPageSearch" class="mSearchInput" type="search" placeholder="Filter pages…" aria-label="Filter pages">
        <button id="mNewPageBtn" class="mPrimaryChip" type="button">＋ Page</button>
      </div>
      <div id="mPagesList" class="mPagesList"></div>
    </div>
  `;

  // Mobile Calendar container
  const calRoot = el('section', 'mView');
  calRoot.id = 'mobileCalendar';
  calRoot.setAttribute('aria-label', 'Calendar');
  calRoot.hidden = true;
  calRoot.innerHTML = `
    <header class="mViewHead mCalHead">
      <div class="mCalTitleRow">
        <strong id="mCalTitle" class="mCalTitle"></strong>
        <div class="mCalNav">
          <button id="mCalToday" class="mGlassChip" type="button">Today</button>
          <button id="mCalPrev" class="mIconBtn" type="button" aria-label="Previous">‹</button>
          <button id="mCalNext" class="mIconBtn" type="button" aria-label="Next">›</button>
          <button data-find-all class="mIconBtn" type="button" aria-label="Search everything"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></button>
        <button id="mCalSync" class="mIconBtn" type="button" title="Sync calendar" aria-label="Sync calendar">${ICON_SYNC}</button>
        </div>
      </div>
      <div class="mCalBar">
        <div class="mSegControl" role="group" aria-label="Calendar view">
          <button data-cal-view="agenda" type="button" aria-pressed="true">Agenda</button>
          <button data-cal-view="day" type="button" aria-pressed="false">Day</button>
          <button data-cal-view="3day" type="button" aria-pressed="false">3 Days</button>
        </div>
        <button id="mCalFilterLinked" class="mGlassChip" type="button" aria-pressed="false">Linked</button>
      </div>
    </header>
    <div id="mCalBanner" class="mCalBanner" hidden></div>
    <div id="mCalAgendaWrap" class="mCalAgendaWrap">
      <div id="mCalMini" class="mCalMini" aria-label="Month"></div>
      <section class="mCalAgenda">
        <div class="mCalAgendaHead">
          <h3 id="mCalFocusLabel"></h3>
          <span id="mCalDayCount" class="mMutedMeta"></span>
        </div>
        <div id="mCalAgendaList" class="mCalAgendaList"></div>
      </section>
    </div>
    <div id="mCalGridWrap" class="mCalGridWrap" hidden>
      <div id="mCalGrid" class="mCalGrid">
        <div id="mCalHeads" class="mCalHeads">
          <div id="mCalDates" class="mCalDates"></div>
          <div id="mCalAllDays" class="mCalAllDays"></div>
        </div>
        <div id="mCalHours" class="mCalHours"></div>
      </div>
    </div>
    <div id="mCalMeta" class="mCalMeta"></div>
  `;

  // Mobile Card Detail Dialog
  const cardDialog = el('dialog', 'mSheetDialog');
  cardDialog.id = 'mobileCardDialog';
  cardDialog.setAttribute('aria-labelledby', 'mCardDialogTitle');
  cardDialog.innerHTML = `
    <header class="mSheetHead">
      <h2 id="mCardDialogTitle"></h2>
      <button id="mCardDialogClose" class="mIconBtn" type="button" aria-label="Close">×</button>
    </header>
    <div class="mSheetBody">
      <div class="mSheetSection">
        <div class="mSheetLabel" id="mCardColLabel">Status</div>
        <div id="mCardColChips" class="mStatusChips"></div>
      </div>
      <div id="mCardProps" class="mPropsList"></div>
      <div class="mSheetSection">
        <div class="mSheetLabel">Content</div>
        <div id="mCardPreview" class="mCardPreviewBox"></div>
      </div>
    </div>
    <footer class="mSheetActions">
      <button id="mCardEditNote" class="mPrimaryChip" type="button">Edit Note / Mind Map</button>
      <button id="mCardDetach" class="mGlassChip" type="button">Remove</button>
      <button id="mCardDelete" class="mDangerChip" type="button">Delete</button>
    </footer>
  `;

  // Mobile Event Detail Dialog
  const eventDialog = el('dialog', 'mSheetDialog');
  eventDialog.id = 'mobileEventDialog';
  eventDialog.setAttribute('aria-labelledby', 'mEventDialogTitle');
  eventDialog.innerHTML = `
    <header class="mSheetHead">
      <h2 id="mEventDialogTitle"></h2>
      <button id="mEventDialogClose" class="mIconBtn" type="button" aria-label="Close">×</button>
    </header>
    <div class="mSheetBody">
      <p id="mEventDialogPeriod" class="mEventPeriod"></p>
      <label class="mSheetField" for="mEventContent">
        <span>Content</span>
        <textarea id="mEventContent" rows="6" maxlength="8000" placeholder="Add notes or content… (syncs via Desktop to Google Calendar)"></textarea>
      </label>
      <p id="mEventNotice" class="mMutedMeta" role="status" hidden></p>
    </div>
    <footer class="mSheetActions">
      <button id="mEventSave" class="mPrimaryChip" type="button">Save</button>
      <button id="mEventOpenNote" class="mGlassChip" type="button" hidden>Open Note</button>
    </footer>
  `;

  // Mobile Prompt Dialog (Create Board / Column / Card / Page)
  const promptDialog = el('dialog', 'mSheetDialog mPromptDialog');
  promptDialog.id = 'mobilePromptDialog';
  promptDialog.setAttribute('aria-labelledby', 'mPromptTitle');
  promptDialog.innerHTML = `
    <header class="mSheetHead">
      <h2 id="mPromptTitle">New</h2>
      <button id="mPromptClose" class="mIconBtn" type="button" aria-label="Close">×</button>
    </header>
    <form id="mPromptForm" class="mPromptForm">
      <label class="mSheetField">
        <span id="mPromptLabel">Name</span>
        <input id="mPromptInput" type="text" required maxlength="80" autocomplete="off">
      </label>
      <div class="mSheetActions">
        <button id="mPromptCancel" class="mGlassChip" type="button">Cancel</button>
        <button id="mPromptSubmit" class="mPrimaryChip" type="submit">Create</button>
      </div>
    </form>
  `;

  // Bottom iOS Liquid Glass Tab Bar
  const tabBar = el('nav', 'mTabBar');
  tabBar.id = 'mobileTabBar';
  tabBar.setAttribute('aria-label', 'Main navigation');
  tabBar.innerHTML = `
    <button id="mTabNotes" data-mobile-tab="notes" type="button" aria-pressed="true">${ICON_NOTES}<span>Notes</span></button>
    <button id="mTabBoard" data-mobile-tab="board" type="button" aria-pressed="false">${ICON_BOARD}<span>Board</span></button>
    <button id="mTabCalendar" data-mobile-tab="calendar" type="button" aria-pressed="false">${ICON_CALENDAR}<span>Calendar</span></button>
  `;

  document.body.append(wsRoot, calRoot, cardDialog, eventDialog, promptDialog, tabBar);

  function askText({ title, label = 'Name', placeholder = '', submitLabel = 'Create', initial = '' }) {
    return new Promise(resolve => {
      $('mPromptTitle').textContent = title;
      $('mPromptLabel').textContent = label;
      $('mPromptSubmit').textContent = submitLabel;
      const input = $('mPromptInput');
      input.value = initial;
      input.placeholder = placeholder;
      const finish = value => {
        cleanup();
        if (promptDialog.open) promptDialog.close();
        resolve(value);
      };
      const onSubmit = e => {
        e.preventDefault();
        const v = input.value.trim();
        if (!v) return;
        finish(v);
      };
      const onCancel = e => { if (e?.preventDefault) e.preventDefault(); finish(null); };
      const onBackdrop = e => { if (e.target === promptDialog) finish(null); };
      const cleanup = () => {
        $('mPromptForm').removeEventListener('submit', onSubmit);
        $('mPromptCancel').removeEventListener('click', onCancel);
        $('mPromptClose').removeEventListener('click', onCancel);
        promptDialog.removeEventListener('cancel', onCancel);
        promptDialog.removeEventListener('click', onBackdrop);
      };
      $('mPromptForm').addEventListener('submit', onSubmit);
      $('mPromptCancel').addEventListener('click', onCancel);
      $('mPromptClose').addEventListener('click', onCancel);
      promptDialog.addEventListener('cancel', onCancel);
      promptDialog.addEventListener('click', onBackdrop);
      promptDialog.showModal();
      input.focus();
    });
  }

  function updateBackStrip() {
    if (activeTab !== 'notes' || !returnContext) {
      backStrip.hidden = true;
      return;
    }
    backStrip.hidden = false;
    backBtn.textContent = `‹ ${returnContext.label}`;
    backContext.textContent = returnContext.detail || '';
  }

  function openTab(tab, target = null) {
    if (!['notes', 'board', 'calendar'].includes(tab)) return;
    if (tab !== 'notes') {
      if (!prepareClose()) return;
      const drawer = $('drawer'); if (drawer) drawer.hidden = true;
      const menu = $('menu'); if (menu) menu.hidden = true;
      const tfMenu = $('titleFolderMenu'); if (tfMenu) tfMenu.hidden = true;
      const cMenu = $('cardMenu'); if (cMenu) cMenu.hidden = true;
      $('titleFolder')?.setAttribute('aria-expanded', 'false');
    }
    if (target?.fromSearch) {
      returnContext = null;
      boardFilter = $('mBoardSearch').value = '';
      if (cardDialog.open) cardDialog.close();
    }
    activeTab = tab;
    document.documentElement.dataset.mobileTab = tab;
    wsRoot.hidden = tab !== 'board';
    calRoot.hidden = tab !== 'calendar';
    tabBar.querySelectorAll('[data-mobile-tab]').forEach(btn => {
      const on = btn.dataset.mobileTab === tab;
      btn.setAttribute('aria-pressed', String(on));
      btn.classList.toggle('active', on);
    });
    updateBackStrip();
    if (tab === 'board') {
      if (target?.referId) {
        wsSubMode = 'refer';
        renderWorkspace();
        renderRefer(workspace.snapshot().referBoards, target.referId);
        if (target.cardId) requestAnimationFrame(() => {
          const card = [...$('mReferStage').querySelectorAll('[data-find-refer]')].find(el => el.dataset.findRefer === target.cardId);
          card?.scrollIntoView({block:'center',inline:'center'});
          card?.focus({ preventScroll:true });
        });
        return;
      }
      if (target?.boardId) {
        activeBoardId = target.boardId;
        wsSubMode = 'board';
      }
      renderWorkspace();
      if (target?.noteId) {
        const snap = workspace.snapshot();
        const item = snap.items[target.noteId];
        if (item?.boardId) {
          activeBoardId = item.boardId;
          wsSubMode = 'board';
          if (target.fromSearch) activeColumnId = currentBoard(snap)?.columns.find(c => c.cardIds.includes(target.noteId))?.id;
          renderWorkspace();
          if (target.fromSearch) {
            const card = [...$('mBoardStage').querySelectorAll('[data-note-id]')].find(el => el.dataset.noteId === target.noteId);
            card?.scrollIntoView({block:'center',inline:'center'});
          }
          openCardSheet(target.noteId);
        } else if (item?.isPage) {
          wsSubMode = 'pages';
          renderWorkspace();
        }
      }
    } else if (tab === 'calendar') {
      renderCalendar(true);
    }
  }

  async function triggerSync(btn) {
    if (!syncNow) return;
    btn?.classList.add('spinning');
    try { await syncNow(); } catch {}
    finally { btn?.classList.remove('spinning'); }
  }

  // ==================== BOARD & PAGES VIEW ====================

  function currentBoard(snap) {
    if (!snap.boards.length) return null;
    const match = snap.boards.find(b => b.id === activeBoardId);
    if (match) return match;
    activeBoardId = snap.boards[0].id;
    return snap.boards[0];
  }

  const renderRefer = createMobileRefer(workspace, $('mReferStage'), () => renderWorkspace());
  function renderWorkspace() {
    const snap = workspace.snapshot();
    const tabsEl = $('mBoardTabs');
    tabsEl.replaceChildren();

    for (const b of snap.boards) {
      const btn = el('button', 'mTopTab' + (wsSubMode === 'board' && activeBoardId === b.id ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(wsSubMode === 'board' && activeBoardId === b.id));
      btn.textContent = `${b.icon || '▦'} ${b.name}`;
      btn.onclick = () => {
        wsSubMode = 'board';
        activeBoardId = b.id;
        activeColumnId = null;
        renderWorkspace();
      };
      tabsEl.append(btn);
    }

    const pagesBtn = el('button', 'mTopTab' + (wsSubMode === 'pages' ? ' active' : ''));
    pagesBtn.id = 'mPagesTabBtn';
    pagesBtn.type = 'button';
    pagesBtn.setAttribute('role', 'tab');
    pagesBtn.setAttribute('aria-selected', String(wsSubMode === 'pages'));
    pagesBtn.textContent = snap.pages.length ? `Pages (${snap.pages.length})` : 'Pages';
    pagesBtn.onclick = () => {
      wsSubMode = 'pages';
      renderWorkspace();
    };
    const referBtn = el('button', 'mTopTab' + (wsSubMode === 'refer' ? ' active' : ''), 'Refer');
    referBtn.onclick = () => { wsSubMode = 'refer'; renderWorkspace(); };
    tabsEl.append(pagesBtn, referBtn);
    $('mReferStage').hidden = wsSubMode !== 'refer';

    const isBoardMode = wsSubMode === 'board';
    $('mBoardControls').hidden = !isBoardMode || !snap.boards.length;
    $('mColJumpBar').hidden = !isBoardMode || !snap.boards.length;
    $('mBoardStage').hidden = !isBoardMode;
    $('mPagesStage').hidden = wsSubMode !== 'pages';

    if (wsSubMode === 'refer') renderRefer(snap.referBoards);
    else if (isBoardMode) {
      renderBoard(snap);
    } else {
      renderPages(snap);
    }

    if (cardDialog.open && activeCardNoteId) {
      if (snap.items[activeCardNoteId]) renderCardSheet(snap, activeCardNoteId);
      else cardDialog.close();
    }
  }

  function renderBoard(snap) {
    const stage = $('mBoardStage');
    const jumpBar = $('mColJumpBar');
    stage.replaceChildren();
    jumpBar.replaceChildren();

    const board = currentBoard(snap);
    if (!board) {
      const cloud = getCloudStatus?.();
      const empty = el('div', 'mEmptyCard');
      empty.append(
        el('h3', '', 'No Boards yet'),
        el('p', '', cloud?.configured
          ? 'Your synced Boards from Desktop will appear here automatically, or you can create a new Board right on your phone.'
          : 'Connect your private GitHub repository under ⋯ → Cloud sync to bring in your Desktop Boards, or create one here.')
      );
      const actions = el('div', 'mEmptyActions');
      const createBtn = el('button', 'mPrimaryChip', '＋ Create Board');
      createBtn.type = 'button';
      createBtn.onclick = createBoardFlow;
      actions.append(createBtn);
      if (cloud?.configured) {
        const syncBtn = el('button', 'mGlassChip', 'Sync now');
        syncBtn.type = 'button';
        syncBtn.onclick = () => triggerSync($('mWsSync'));
        actions.append(syncBtn);
      } else if (openCloudDialog) {
        const cloudBtn = el('button', 'mGlassChip', 'Open Cloud sync');
        cloudBtn.type = 'button';
        cloudBtn.onclick = () => { openTab('notes'); openCloudDialog(); };
        actions.append(cloudBtn);
      }
      empty.append(actions);
      stage.append(empty);
      return;
    }

    // Group-by select
    const groupSel = $('mGroupBySelect');
    groupSel.replaceChildren();
    for (const p of (board.properties || []).filter(p => p.type === 'select')) {
      const opt = el('option', '', p.name);
      opt.value = p.id;
      if (p.id === board.groupBy) opt.selected = true;
      groupSel.append(opt);
    }

    const filterTerm = boardFilter.trim().toLowerCase();
    const track = el('div', 'mKanbanTrack');
    const colElements = new Map();

    if (!activeColumnId || !board.columns.some(c => c.id === activeColumnId)) {
      activeColumnId = board.columns[0]?.id || null;
    }

    const cardMatchesFilter = (item, colName) => {
      if (!filterTerm) return true;
      if (`${item.title || ''} ${item.preview || ''} ${colName || ''}`.toLowerCase().includes(filterTerm)) return true;
      for (const prop of board.properties || []) {
        const val = item.props?.[prop.id];
        if (val === undefined || val === null || val === '' || val === false) continue;
        if (prop.type === 'select') {
          const opt = (prop.options || []).find(o => o.id === val);
          if (opt && opt.name.toLowerCase().includes(filterTerm)) return true;
        } else if (prop.type === 'multi_select' && Array.isArray(val)) {
          if (val.some(tag => String(tag).toLowerCase().includes(filterTerm))) return true;
        } else if (prop.type === 'checkbox' && val === true) {
          if (prop.name.toLowerCase().includes(filterTerm)) return true;
        } else if (String(val).toLowerCase().includes(filterTerm)) {
          return true;
        }
      }
      return false;
    };

    for (const col of board.columns) {
      const cardIds = col.cardIds.filter(nid => {
        const item = snap.items[nid];
        if (!item) return false;
        return cardMatchesFilter(item, col.name);
      });

      // Jump pill
      const pill = el('button', 'mColJumpPill' + (activeColumnId === col.id ? ' active' : ''));
      pill.type = 'button';
      pill.dataset.colId = col.id;
      pill.append(makeStatusDot(col), el('span', '', col.name), el('small', '', String(cardIds.length)));
      pill.onclick = () => {
        activeColumnId = col.id;
        jumpBar.querySelectorAll('.mColJumpPill').forEach(p => p.classList.toggle('active', p.dataset.colId === col.id));
        colElements.get(col.id)?.scrollIntoView?.({ behavior: 'smooth', inline: 'start', block: 'nearest' });
      };
      jumpBar.append(pill);

      // Column panel
      const colEl = el('section', 'mKanbanCol');
      colEl.dataset.colId = col.id;
      const head = el('div', 'mKanbanColHead');
      head.append(makeStatusDot(col), el('strong', '', col.name), el('span', 'mColCount', String(cardIds.length)));
      colEl.append(head);

      const list = el('div', 'mKanbanCards');
      for (const nid of cardIds) {
        const item = snap.items[nid];
        const card = el('button', 'mCard');
        card.type = 'button';
        card.dataset.noteId = nid;
        card.append(el('div', 'mCardTitle', item.title || 'Untitled'));
        if (item.preview) card.append(el('div', 'mCardPreview', item.preview));

        const meta = el('div', 'mCardMeta');
        for (const prop of board.properties || []) {
          if (prop.id === board.groupBy) continue;
          const val = item.props?.[prop.id];
          if (val === undefined || val === null || val === '' || val === false) continue;
          if (prop.type === 'select') {
            const opt = (prop.options || []).find(o => o.id === val);
            if (opt) meta.append(el('span', 'mPill', opt.name));
          } else if (prop.type === 'multi_select' && Array.isArray(val)) {
            for (const tag of val.slice(0, 3)) meta.append(el('span', 'mPill', String(tag)));
          } else if (prop.type === 'date') {
            meta.append(el('span', 'mPill', String(val)));
          } else if (prop.type === 'checkbox' && val === true) {
            meta.append(el('span', 'mPill', `✓ ${prop.name}`));
          } else if (prop.type === 'text') {
            meta.append(el('span', 'mPill', String(val).slice(0, 24)));
          }
        }
        if (item.todoTotal > 0) {
          const doneAll = item.todoDone === item.todoTotal;
          meta.append(el('span', 'mPill' + (doneAll ? ' done' : ''), `${doneAll ? '✓ ' : ''}${item.todoDone}/${item.todoTotal}`));
        }
        if (meta.childElementCount) card.append(meta);
        card.onclick = () => openCardSheet(nid);
        list.append(card);
      }

      if (!cardIds.length) {
        list.append(el('div', 'mColEmpty', filterTerm ? 'No matching cards' : 'No cards'));
      }

      const addCardBtn = el('button', 'mColAddBtn', '＋ New card');
      addCardBtn.type = 'button';
      addCardBtn.onclick = () => createCardFlow(board.id, col.id);
      colEl.append(list, addCardBtn);

      colElements.set(col.id, colEl);
      track.append(colEl);
    }

    const addColWrap = el('div', 'mAddColWrap');
    const addColBtn = el('button', 'mAddColBtn', '＋ Add column');
    addColBtn.type = 'button';
    addColBtn.onclick = async () => {
      const name = await askText({ title: 'New column', label: 'Column name', placeholder: 'e.g. Review, Waiting' });
      if (!name) return;
      workspace.addColumn(board.id, { name });
      renderWorkspace();
    };
    addColWrap.append(addColBtn);
    track.append(addColWrap);

    stage.append(track);
  }

  function renderPages(snap) {
    const list = $('mPagesList');
    list.replaceChildren();
    const term = pageFilter.trim().toLowerCase();

    if (!snap.pages.length) {
      const empty = el('div', 'mEmptyCard');
      empty.append(
        el('h3', '', 'No Pages yet'),
        el('p', '', 'Pages organize your notes in a nested tree, synced with Desktop Workspace.')
      );
      const btn = el('button', 'mPrimaryChip', '＋ New page');
      btn.type = 'button';
      btn.onclick = () => createPageFlow(null);
      empty.append(btn);
      list.append(empty);
      return;
    }

    const byParent = new Map();
    for (const p of snap.pages) {
      const pid = p.parentId && snap.items[p.parentId]?.isPage ? p.parentId : null;
      if (!byParent.has(pid)) byParent.set(pid, []);
      byParent.get(pid).push(p);
    }

    const appendTree = (parentId, depth) => {
      const children = byParent.get(parentId) || [];
      for (const page of children) {
        const sub = byParent.get(page.noteId) || [];
        const matches = !term || `${page.title || ''} ${page.preview || ''}`.toLowerCase().includes(term);
        if (matches) {
          const row = el('div', 'mPageRow');
          row.style.setProperty('--depth', String(Math.min(depth, 5)));
          const toggle = el('button', 'mPageToggle' + (sub.length ? (collapsedPages.has(page.noteId) ? '' : ' expanded') : ' leaf'));
          toggle.type = 'button';
          toggle.disabled = !sub.length;
          toggle.innerHTML = sub.length ? ICON_CHEVRON : '<span class="mLeafDot"></span>';
          toggle.onclick = e => {
            e.stopPropagation();
            if (collapsedPages.has(page.noteId)) collapsedPages.delete(page.noteId);
            else collapsedPages.add(page.noteId);
            renderWorkspace();
          };
          const mainBtn = el('button', 'mPageMain');
          mainBtn.type = 'button';
          mainBtn.append(el('strong', '', page.title || 'Untitled'));
          if (page.preview) mainBtn.append(el('span', '', page.preview));
          mainBtn.onclick = () => {
            returnContext = { tab: 'board', label: 'Pages', detail: page.title || 'Untitled' };
            openNote(page.noteId);
            openTab('notes');
          };
          const addSub = el('button', 'mIconBtn mPageSubBtn', '＋');
          addSub.type = 'button';
          addSub.title = 'Add subpage';
          addSub.setAttribute('aria-label', 'Add subpage');
          addSub.onclick = e => { e.stopPropagation(); createPageFlow(page.noteId); };
          const move = el('button', 'mPrimaryChip', 'Move');
          move.onclick = async () => {
            const options = [['root', 'Top level'], ...snap.pages
              .filter(x => x.noteId !== page.noteId && !workspace.isAncestor(page.noteId, x.noteId))
              .map(x => [x.noteId, x.title || 'Untitled'])];
            const target = await decide('Move page to', { options, input: page.parentId || 'root', accept: 'Move' });
            if (target) {
              try { workspace.movePage(page.noteId, target === 'root' ? null : target); }
              catch (err) { inform(err.message); }
            }
          };
          const managePage = el('button', 'mIconBtn mPageSubBtn', '⋯');
          managePage.type = 'button';
          managePage.title = 'Manage page';
          managePage.setAttribute('aria-label', 'Manage page');
          managePage.onclick = async e => {
            e.stopPropagation();
            const choice = await decide(page.title || 'Untitled', { options: [
              ['remove', 'Remove from Pages (keeps note)'],
              ['delete', 'Delete note'],
            ] });
            if (choice === 'remove') {
              workspace.removeFromPages(page.noteId);
              renderWorkspace();
            } else if (choice === 'delete') {
              if (await decide('Delete this note?', { message: 'This removes the note from Pages and Notes.', accept: 'Delete note' })) {
                await window.notes.delete(page.noteId);
                renderWorkspace();
              }
            }
          };
          row.append(toggle, mainBtn, move, addSub, managePage);
          list.append(row);
        }
        if (sub.length && (term || !collapsedPages.has(page.noteId))) {
          appendTree(page.noteId, depth + 1);
        }
      }
    };

    appendTree(null, 0);
    if (!list.childElementCount) {
      list.append(el('p', 'mColEmpty', 'No matching pages'));
    }
  }

  async function createBoardFlow() {
    const name = await askText({ title: 'New Board', label: 'Board name', placeholder: 'e.g. Tasks, Content Plan' });
    if (!name) return;
    const b = workspace.createBoard({ name });
    wsSubMode = 'board';
    activeBoardId = b.id;
    renderWorkspace();
  }

  async function createCardFlow(boardId, columnId) {
    const title = await askText({ title: 'New Card', label: 'Card title', placeholder: 'What needs to be done?' });
    if (!title) return;
    const { note } = workspace.createCard(boardId, { columnId, title });
    renderWorkspace();
    openCardSheet(note.id);
  }

  async function createPageFlow(parentId) {
    const title = await askText({ title: parentId ? 'New Subpage' : 'New Page', label: 'Page title', placeholder: 'Untitled page' });
    if (!title) return;
    const { note } = workspace.createPage({ parentId, title });
    wsSubMode = 'pages';
    renderWorkspace();
    returnContext = { tab: 'board', label: 'Pages', detail: title };
    openNote(note.id);
    openTab('notes');
  }

  function openCardSheet(noteId) {
    const snap = workspace.snapshot();
    if (!snap.items[noteId]) return;
    activeCardNoteId = noteId;
    renderCardSheet(snap, noteId);
    if (!cardDialog.open) cardDialog.showModal();
  }

  function renderCardSheet(snap, noteId) {
    const item = snap.items[noteId];
    if (!item) return;
    const board = snap.boards.find(b => b.id === item.boardId) || null;
    const rawNote = store.read(noteId);

    $('mCardDialogTitle').textContent = item.title || 'Untitled';

    // Quick status/column switcher chips
    const colChips = $('mCardColChips');
    colChips.replaceChildren();
    if (board) {
      const gp = (board.properties || []).find(p => p.id === board.groupBy) || board.properties?.[0];
      $('mCardColLabel').textContent = gp?.name || 'Column';
      const currentVal = item.props?.[board.groupBy] || board.columns[0]?.id;
      for (const col of board.columns) {
        const chip = el('button', 'mStatusChip' + (col.id === currentVal ? ' active' : ''));
        chip.type = 'button';
        chip.append(makeStatusDot(col), el('span', '', col.name));
        chip.onclick = () => {
          workspace.moveCard(board.id, { noteId, toColumnId: col.id });
          renderWorkspace();
        };
        colChips.append(chip);
      }
    }

    // Other properties editor
    const propsEl = $('mCardProps');
    propsEl.replaceChildren();
    if (board) {
      for (const prop of board.properties || []) {
        if (prop.id === board.groupBy) continue;
        const row = el('div', 'mPropRow');
        row.append(el('span', 'mPropKey', prop.name));
        const valWrap = el('div', 'mPropVal');
        const cur = item.props?.[prop.id];

        if (prop.type === 'select') {
          const sel = el('select', 'mSelect');
          sel.append(el('option', '', '—'));
          sel.firstChild.value = '';
          for (const opt of prop.options || []) {
            const o = el('option', '', opt.name);
            o.value = opt.id;
            if (cur === opt.id) o.selected = true;
            sel.append(o);
          }
          sel.onchange = () => { workspace.updateItemProps(noteId, { [prop.id]: sel.value || null }); renderWorkspace(); };
          const addOptBtn = el('button', 'mIconBtn', '＋');
          addOptBtn.type = 'button';
          addOptBtn.title = `Add ${prop.name} option`;
          addOptBtn.setAttribute('aria-label', `Add ${prop.name} option`);
          addOptBtn.onclick = async () => {
            const optName = await decide(`New ${prop.name} option`, { input: '', limit: 40, accept: 'Add' });
            if (!optName) return;
            const added = workspace.addPropertyOption(board.id, { propId: prop.id, name: optName });
            workspace.updateItemProps(noteId, { [prop.id]: added.id });
            renderWorkspace();
            openCardSheet(noteId);
          };
          valWrap.append(sel, addOptBtn);
        } else if (prop.type === 'multi_select') {
          const tags = Array.isArray(cur) ? cur : [];
          for (const tag of tags) {
            const chip = el('span', 'mTagChip', String(tag));
            const rm = el('button', '', '×');
            rm.type = 'button';
            rm.onclick = () => { workspace.updateItemProps(noteId, { [prop.id]: tags.filter(t => t !== tag) }); renderWorkspace(); };
            chip.append(rm);
            valWrap.append(chip);
          }
          const addInput = el('input', 'mTagInput');
          addInput.type = 'text';
          addInput.placeholder = '+ tag';
          addInput.onkeydown = e => {
            if (e.key === 'Enter' && addInput.value.trim()) {
              e.preventDefault();
              const nextTag = addInput.value.trim().slice(0, 32);
              if (!tags.includes(nextTag)) {
                workspace.addPropertyOption(board.id, { propId: prop.id, name: nextTag });
                workspace.updateItemProps(noteId, { [prop.id]: [...tags, nextTag] });
                renderWorkspace();
              }
              addInput.value = '';
            }
          };
          valWrap.append(addInput);
        } else if (prop.type === 'date') {
          const inp = el('input', 'mPropInput');
          inp.type = 'date';
          inp.value = typeof cur === 'string' ? cur : '';
          inp.onchange = () => { workspace.updateItemProps(noteId, { [prop.id]: inp.value || null }); renderWorkspace(); };
          valWrap.append(inp);
        } else if (prop.type === 'checkbox') {
          const chk = el('input');
          chk.type = 'checkbox';
          chk.checked = !!cur;
          chk.onchange = () => { workspace.updateItemProps(noteId, { [prop.id]: chk.checked }); renderWorkspace(); };
          valWrap.append(chk);
        } else {
          const inp = el('input', 'mPropInput');
          inp.type = 'text';
          inp.value = typeof cur === 'string' ? cur : '';
          inp.placeholder = 'Empty';
          inp.onchange = () => { workspace.updateItemProps(noteId, { [prop.id]: inp.value.trim() || null }); renderWorkspace(); };
          valWrap.append(inp);
        }
        row.append(valWrap);
        propsEl.append(row);
      }
    }

    // Content preview
    const previewBox = $('mCardPreview');
    const bodyLines = String(rawNote?.content || '').split(/\r?\n/);
    const firstNonEmptyIdx = bodyLines.findIndex(l => l.trim());
    const withoutH1 = firstNonEmptyIdx >= 0 && /^#\s+/.test(bodyLines[firstNonEmptyIdx])
      ? bodyLines.slice(firstNonEmptyIdx + 1).join('\n').trim()
      : bodyLines.join('\n').trim();
    previewBox.textContent = withoutH1 || 'No content yet. Tap "Edit Note / Mind Map" to write.';
    previewBox.classList.toggle('empty', !withoutH1);

    $('mCardEditNote').onclick = () => {
      if (cardDialog.open) cardDialog.close();
      returnContext = { tab: 'board', label: board?.name || 'Board', detail: item.title || 'Untitled', boardId: board?.id };
      openNote(noteId);
      openTab('notes');
    };
    $('mCardDetach').onclick = () => {
      workspace.detachFromBoard(noteId);
      if (cardDialog.open) cardDialog.close();
      renderWorkspace();
    };
    $('mCardDelete').onclick = async () => {
      if (!await decide('Delete this card and its note?', { message: 'Shared links remain active until revoked.', accept: 'Delete' }) || !prepareClose()) return;
      store.remove(noteId);
      workspace.onNoteDeleted(noteId);
      if (cardDialog.open) cardDialog.close();
      renderWorkspace();
    };
  }

  // ==================== CALENDAR VIEW ====================

  function openEventSheet(event) {
    selectedEvent = event;
    $('mEventDialogTitle').textContent = event.title || 'Untitled';
    $('mEventDialogPeriod').textContent = formatEventPeriod(event);
    const textarea = $('mEventContent');
    textarea.value = event.description || '';
    const editable = event.editable !== false;
    textarea.readOnly = !editable;
    textarea.placeholder = editable
      ? 'Add notes or content… (syncs via Desktop to Google Calendar)'
      : 'Read-only event in Google Calendar';
    $('mEventSave').hidden = !editable;
    $('mEventOpenNote').hidden = !event.noteId;
    const notice = $('mEventNotice');
    if (!editable) {
      notice.textContent = 'Read-only calendar event. Edit it in Google Calendar or copy the text here.';
      notice.hidden = false;
    } else if (event.pendingSync) {
      notice.textContent = 'Edit saved locally / will sync to Google Calendar via Desktop';
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }
    if (!eventDialog.open) eventDialog.showModal();
  }

  function renderCalendar(scrollToAnchor = false) {
    const allEvs = calendar.allEvents();
    const visibleEvs = calOnlyLinked ? allEvs.filter(e => e.linked) : allEvs;
    const meta = calendar.meta();

    // View buttons state
    calRoot.querySelectorAll('[data-cal-view]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.calView === calView));
    });
    $('mCalFilterLinked').setAttribute('aria-pressed', String(calOnlyLinked));

    // Title
    if (calView === 'agenda') {
      $('mCalTitle').textContent = fmtDate(calMonth, { month: 'long', year: 'numeric' });
    } else {
      const count = calView === 'day' ? 1 : 3;
      const range = rangeOf(calFocus, count);
      const first = range.days[0], last = range.days.at(-1);
      $('mCalTitle').textContent = first.slice(0, 7) === last.slice(0, 7)
        ? fmtDate(first, { month: 'long', year: 'numeric' })
        : fmtDate(first, { month: 'short' }) + ' – ' + fmtDate(last, { month: 'short', year: 'numeric' });
    }

    // Banner if no events synced yet
    const banner = $('mCalBanner');
    const cloud = getCloudStatus?.();
    if (!meta.hasSnapshot && !meta.eventCount) {
      banner.hidden = false;
      banner.textContent = cloud?.configured
        ? 'Waiting for Desktop MulaNotes (v1.20+) to sync your Google Calendar snapshot via GitHub.'
        : 'Connect GitHub Cloud Sync under ⋯ → Cloud sync to view your synced Calendar here.';
    } else {
      banner.hidden = true;
    }

    $('mCalAgendaWrap').hidden = calView !== 'agenda';
    $('mCalGridWrap').hidden = calView === 'agenda';

    if (calView === 'agenda') {
      renderCalendarAgenda(visibleEvs);
    } else {
      renderCalendarGrid(visibleEvs, calView === 'day' ? 1 : 3, scrollToAnchor);
    }

    // Meta footer
    const parts = [];
    if (meta.email) parts.push(meta.email);
    if (meta.updatedAt) parts.push('Synced ' + formatRelativeTime(meta.updatedAt));
    else if (meta.linkCount) parts.push(`${meta.linkCount} linked notes`);
    if (meta.pendingCount) parts.push(`${meta.pendingCount} pending edit${meta.pendingCount > 1 ? 's' : ''}`);
    $('mCalMeta').textContent = parts.join(' / ') || Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  function renderCalendarAgenda(events) {
    // Build day->eventType dot map for the 42-day month grid
    const mini = $('mCalMini');
    mini.replaceChildren(...'MTWTFSS'.split('').map(l => el('span', 'mCalWeekday', l)));
    const start = monday(calMonth);
    const todayKey = today();

    for (let i = 0; i < 42; i++) {
      const key = offset(start, i);
      const parts = segments(events, key);
      const hasAny = parts.all.length > 0 || parts.timed.length > 0;
      const hasLinked = parts.all.some(e => e.linked) || parts.timed.some(t => t.event.linked);
      const cell = el('button', 'mCalCell');
      cell.type = 'button';
      cell.dataset.day = key;
      cell.classList.toggle('outside', key.slice(0, 7) !== calMonth.slice(0, 7));
      cell.classList.toggle('selected', key === calFocus);
      if (key === todayKey) cell.setAttribute('aria-current', 'date');
      cell.setAttribute('aria-pressed', String(key === calFocus));
      cell.append(el('span', 'mCalDayNum', String(atDay(key).getDate())));
      const dot = el('i', 'mCalDot' + (hasLinked ? ' linked' : hasAny ? ' has' : ''));
      cell.append(dot);
      cell.onclick = () => {
        calFocus = key;
        calMonth = key.slice(0, 7) + '-01';
        renderCalendar(false);
      };
      mini.append(cell);
    }

    // Agenda list for focused day
    const parts = segments(events, calFocus);
    const entries = [
      ...parts.all.map(event => ({ event, time: 'All day' })),
      ...parts.timed.map(t => ({ event: t.event, time: t.label })),
    ];
    $('mCalFocusLabel').textContent = fmtDate(calFocus, { weekday: 'long', month: 'short', day: 'numeric' });
    $('mCalDayCount').textContent = entries.length ? `${entries.length} event${entries.length > 1 ? 's' : ''}` : '';

    const list = $('mCalAgendaList');
    list.replaceChildren();

    for (const entry of entries) {
      const card = el('button', 'mEventCard' + (entry.event.linked ? ' linked' : ''));
      card.type = 'button';
      card.dataset.eventId = entry.event.id;
      const accent = el('span', 'mEventAccent');
      const body = el('div', 'mEventBody');
      const top = el('div', 'mEventTop');
      top.append(el('strong', '', entry.event.title || 'Untitled'));
      if (entry.event.linked) top.append(el('span', 'mLinkedTag', 'Note'));
      body.append(top, el('small', 'mEventTime', entry.time));
      if (entry.event.description) {
        body.append(el('p', 'mEventSnippet', entry.event.description.split(/\r?\n/)[0].slice(0, 120)));
      }
      card.append(accent, body);
      card.onclick = () => openEventSheet(entry.event);
      list.append(card);
    }

    if (!entries.length) {
      list.append(el('p', 'mCalEmpty', 'No events on this day.'));
      // Show upcoming events in next 14 days as helpful preview
      const upcoming = [];
      for (let d = 1; d <= 14 && upcoming.length < 4; d++) {
        const k = offset(calFocus, d);
        const p = segments(events, k);
        for (const ev of p.all) {
          if (upcoming.length < 4) upcoming.push({ key: k, event: ev, time: 'All day' });
        }
        for (const t of p.timed) {
          if (upcoming.length < 4) upcoming.push({ key: k, event: t.event, time: t.label });
        }
      }
      if (upcoming.length) {
        list.append(el('div', 'mUpcomingTitle', 'Upcoming'));
        for (const u of upcoming) {
          const card = el('button', 'mEventCard upcoming' + (u.event.linked ? ' linked' : ''));
          card.type = 'button';
          card.append(
            el('span', 'mEventAccent'),
            (() => {
              const b = el('div', 'mEventBody');
              b.append(
                el('strong', '', u.event.title || 'Untitled'),
                el('small', 'mEventTime', `${fmtDate(u.key, { weekday: 'short', month: 'short', day: 'numeric' })} / ${u.time}`)
              );
              return b;
            })()
          );
          card.onclick = () => openEventSheet(u.event);
          list.append(card);
        }
      }
    }
  }

  function renderCalendarGrid(events, count, scrollToAnchor) {
    const range = rangeOf(calFocus, count);
    const days = range.days;
    const grid = $('mCalGrid');
    grid.style.setProperty('--m-days', String(count));

    const utcOffset = () => {
      const m = -new Date().getTimezoneOffset();
      return 'GMT' + (m >= 0 ? '+' : '−') + Math.floor(Math.abs(m) / 60);
    };

    const datesEl = $('mCalDates');
    const allDaysEl = $('mCalAllDays');
    const hoursEl = $('mCalHours');
    datesEl.replaceChildren(el('span', 'mCalGutter', utcOffset()));
    allDaysEl.replaceChildren(el('span', 'mCalGutter', 'All'));

    const axis = el('div', 'mCalAxis');
    for (let h = 1; h < 24; h++) {
      const tick = el('span', '', String(h).padStart(2, '0') + ':00');
      tick.style.top = h * 60 + 'px';
      axis.append(tick);
    }
    hoursEl.replaceChildren(axis);

    const todayKey = today();
    let hasAllDay = false;
    for (const key of days) {
      const date = atDay(key);
      const head = el('button', 'mCalDayHead' + (key === calFocus ? ' selected' : ''));
      head.type = 'button';
      if (key === todayKey) head.setAttribute('aria-current', 'date');
      head.append(el('span', '', fmtDate(key, { weekday: 'short' })), el('strong', '', String(date.getDate())));
      head.onclick = () => { calFocus = key; calMonth = key.slice(0, 7) + '-01'; calView = 'day'; renderCalendar(true); };
      datesEl.append(head);

      const parts = segments(events, key);
      const allCol = el('div', 'mCalAllCol');
      for (const ev of parts.all) {
        hasAllDay = true;
        const b = el('button', 'mGridEvent allDay' + (ev.linked ? ' linked' : ''), ev.title || 'Untitled');
        b.type = 'button';
        b.onclick = () => openEventSheet(ev);
        allCol.append(b);
      }
      allDaysEl.append(allCol);

      const col = el('div', 'mCalCol');
      if ([0, 6].includes(date.getDay())) col.classList.add('weekend');
      for (const { event, y, bottom, lane, columns, label } of parts.timed) {
        const h = Math.max(22, bottom - y - 2);
        const node = el('button', 'mGridEvent' + (event.linked ? ' linked' : '') + (h < 38 ? ' compact' : ''));
        node.type = 'button';
        Object.assign(node.style, {
          top: y + 'px',
          height: h + 'px',
          left: `calc(${(100 * lane) / columns}% + 2px)`,
          width: `calc(${100 / columns}% - 4px)`,
        });
        if (h < 38) node.append(el('span', '', event.title || 'Untitled'));
        else node.append(el('small', '', label), el('span', '', event.title || 'Untitled'));
        node.onclick = () => openEventSheet(event);
        col.append(node);
      }
      if (key === todayKey) {
        const nowLine = el('div', 'mCalNow');
        nowLine.style.top = minute(new Date()) + 'px';
        col.append(nowLine);
      }
      hoursEl.append(col);
    }

    allDaysEl.hidden = !hasAllDay;

    if (scrollToAnchor) {
      const wrap = $('mCalGridWrap');
      const firstEv = events.filter(e => e.start.length > 10 && dayKey(new Date(e.start)) === calFocus)
        .map(e => minute(new Date(e.start))).sort((a, b) => a - b)[0];
      const anchor = calFocus === todayKey ? minute(new Date()) : (firstEv ?? 540);
      requestAnimationFrame(() => {
        wrap.scrollTop = Math.max(0, anchor - Math.max(120, wrap.clientHeight * 0.3));
      });
    }
  }

  // ==================== EVENT BINDINGS ====================

  tabBar.querySelectorAll('[data-mobile-tab]').forEach(btn => {
    btn.onclick = () => {
      if (btn.dataset.mobileTab === 'notes') returnContext = null;
      openTab(btn.dataset.mobileTab);
    };
  });

  backBtn.onclick = () => {
    const ctx = returnContext;
    returnContext = null;
    if (ctx?.tab === 'board') openTab('board', ctx.boardId ? { boardId: ctx.boardId } : null);
    else if (ctx?.tab === 'calendar') openTab('calendar');
    else openTab('notes');
  };
  $('new')?.addEventListener('click', () => { returnContext = null; updateBackStrip(); });

  $('mManageBoard').onclick = async () => {
    const board = currentBoard(workspace.snapshot());
    if (!board) return;
    const id = board.id;
    const choice = await decide('Manage board', { options: [
      ['rename', 'Rename board'], ['column', 'Rename column'], ['remove', 'Remove column'],
      ['addProp', 'Add property'], ['removeProp', 'Remove property'], ['delete', 'Delete board'],
    ] });
    try {
      if (choice === 'rename') {
        const name = await decide('Rename board', { input: board.name, limit: 60, accept: 'Rename' });
        if (name) workspace.changeFolder(board.name, name, id);
      } else if (choice === 'delete') {
        if (await decide('Delete this board?', { message: 'Notes and attachments stay. Columns and properties will no longer be shown.', accept: 'Delete board' }))
          workspace.changeFolder(board.name, null, id);
      } else if (choice === 'column' || choice === 'remove') {
        const optionId = await decide('Choose a column', { options: board.columns.map(c => [c.id, c.name]) });
        if (!optionId) return;
        if (choice === 'remove') {
          if (await decide('Move cards to the first remaining column?', { accept: 'Remove column' })) workspace.deleteColumn(id, { optionId });
        } else {
          const name = await decide('Rename column', { input: board.columns.find(c => c.id === optionId).name, limit: 48, accept: 'Rename' });
          if (name) workspace.renameColumn(id, { optionId, name });
        }
      } else if (choice === 'addProp') {
        const type = await decide('Property type', { options: [['text','Text'], ['checkbox','Checkbox'], ['date','Date'], ['select','Select'], ['multi_select','Tags']] });
        if (!type) return;
        const name = await decide('New property', { input: '', limit: 40, accept: 'Add' });
        if (!name) return;
        let options = [];
        if (type === 'select') {
          const raw = await decide('Options (comma separated, optional)', { input: '', limit: 200, accept: 'Save', empty: true });
          if (raw === null) return;
          options = raw.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        }
        workspace.addProperty(id, { name, type, options });
      } else if (choice === 'removeProp') {
        const options = board.properties.filter(p => p.id !== board.groupBy && p.id !== 'status').map(p => [p.id, p.name]);
        if (!options.length) return inform('No removable properties.');
        const prop = await decide('Remove property and its card values?', { options, accept: 'Remove' });
        if (prop) workspace.deleteProperty(id, prop);
      }
      renderWorkspace();
    } catch (err) { inform(err.message); }
  };
  $('mWsAddBoard').onclick = createBoardFlow;
  $('mWsSync').onclick = () => triggerSync($('mWsSync'));
  $('mBoardSearch').oninput = () => { boardFilter = $('mBoardSearch').value; renderWorkspace(); };
  $('mPageSearch').oninput = () => { pageFilter = $('mPageSearch').value; renderWorkspace(); };
  $('mGroupBySelect').onchange = () => {
    if (!activeBoardId) return;
    workspace.updateBoard(activeBoardId, { groupBy: $('mGroupBySelect').value });
    activeColumnId = null;
    renderWorkspace();
  };
  $('mQuickAddCard').onclick = () => {
    const snap = workspace.snapshot();
    const b = currentBoard(snap);
    if (!b) return createBoardFlow();
    createCardFlow(b.id, activeColumnId || b.columns[0]?.id);
  };
  $('mNewPageBtn').onclick = () => createPageFlow(null);

  $('mCardDialogClose').onclick = () => cardDialog.close();
  cardDialog.addEventListener('click', e => { if (e.target === cardDialog) cardDialog.close(); });
  cardDialog.addEventListener('close', () => { activeCardNoteId = null; });

  // Calendar controls
  $('mCalToday').onclick = () => {
    calFocus = today();
    calMonth = calFocus.slice(0, 7) + '-01';
    renderCalendar(true);
  };
  $('mCalPrev').onclick = () => {
    if (calView === 'agenda') {
      const d = atDay(calMonth);
      d.setMonth(d.getMonth() - 1);
      calMonth = dayKey(d);
      calFocus = calMonth;
    } else {
      calFocus = offset(calFocus, -(calView === 'day' ? 1 : 3));
      calMonth = calFocus.slice(0, 7) + '-01';
    }
    renderCalendar(true);
  };
  $('mCalNext').onclick = () => {
    if (calView === 'agenda') {
      const d = atDay(calMonth);
      d.setMonth(d.getMonth() + 1);
      calMonth = dayKey(d);
      calFocus = calMonth;
    } else {
      calFocus = offset(calFocus, calView === 'day' ? 1 : 3);
      calMonth = calFocus.slice(0, 7) + '-01';
    }
    renderCalendar(true);
  };
  $('mCalSync').onclick = () => triggerSync($('mCalSync'));
  calRoot.querySelectorAll('[data-cal-view]').forEach(btn => {
    btn.onclick = () => {
      calView = btn.dataset.calView;
      renderCalendar(true);
    };
  });
  $('mCalFilterLinked').onclick = () => {
    calOnlyLinked = !calOnlyLinked;
    renderCalendar(false);
  };

  async function closeEvent() {
    const field = $('mEventContent');
    if (!field.readOnly && selectedEvent && field.value !== (selectedEvent.description || '') &&
        !await decide('Discard unsaved event text?', { accept: 'Discard' })) return false;
    eventDialog.close();
    return true;
  }
  $('mEventDialogClose').onclick = closeEvent;
  eventDialog.addEventListener('cancel', e => { e.preventDefault(); closeEvent(); });
  eventDialog.addEventListener('click', e => { if (e.target === eventDialog) closeEvent(); });
  eventDialog.addEventListener('close', () => { selectedEvent = null; });
  $('mEventSave').onclick = () => {
    if (!selectedEvent) return;
    try {
      const res = calendar.saveEventContent(selectedEvent.id, $('mEventContent').value);
      selectedEvent.description = res.description;
      selectedEvent.pendingSync = true;
      const notice = $('mEventNotice');
      notice.textContent = 'Saved / will sync to Google Calendar via Desktop';
      notice.hidden = false;
      renderCalendar(false);
    } catch (err) {
      const notice = $('mEventNotice');
      notice.textContent = err.message || 'Could not save event content.';
      notice.hidden = false;
    }
  };
  $('mEventOpenNote').onclick = async () => {
    if (!selectedEvent?.noteId) return;
    const noteId = selectedEvent.noteId;
    const title = selectedEvent.title || 'Calendar';
    if (eventDialog.open && !await closeEvent()) return;
    returnContext = { tab: 'calendar', label: 'Calendar', detail: title };
    openNote(noteId);
    openTab('notes');
  };

  // Live re-render whenever workspace, calendar, or notes update (including GitHub cloud pulls!)
  workspace.onChanged(() => { if (activeTab === 'board') renderWorkspace(); });
  calendar.onChanged(() => { if (activeTab === 'calendar') renderCalendar(false); });
  store.onChanged(() => {
    if (activeTab === 'board') renderWorkspace();
    else if (activeTab === 'calendar') renderCalendar(false);
  });

  document.documentElement.dataset.mobileTab = 'notes';
  return { openTab, renderWorkspace, renderCalendar };
}
