import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';

const LOCAL_STORAGE_KEY = 'pandharpur_yatra_local_v1';

const state = {
  mode: isFirebaseConfigured() ? 'firebase' : 'local',
  members: [],
  journeys: [],
  tickets: [],
  expenses: [],
  inwardCash: [],
  activeStatementMemberId: null,
  expandedJourneys: new Set()
};

let fb = null;
let unsubscribers = [];

// ---------- Helpers ----------
const $ = (id) => document.getElementById(id);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(amount) {
  const num = Number(amount || 0);
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  });
  return `${num < 0 ? '-' : ''}₹${formatted}`;
}

function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.includes('T') ? iso : `${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function genId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

// ---------- Data Persistence Layer (Firestore or LocalStorage) ----------
function loadLocalData() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.members = parsed.members || [];
    state.journeys = parsed.journeys || [];
    state.tickets = parsed.tickets || [];
    state.expenses = parsed.expenses || [];
    state.inwardCash = parsed.inwardCash || [];
  } catch (e) {
    console.error('Failed to read local storage', e);
  }
}

function saveLocalData() {
  localStorage.setItem(
    LOCAL_STORAGE_KEY,
    JSON.stringify({
      members: state.members,
      journeys: state.journeys,
      tickets: state.tickets,
      expenses: state.expenses,
      inwardCash: state.inwardCash
    })
  );
  renderAll();
}

async function dbSave(colName, id, data) {
  const payload = { ...data, updatedAt: Date.now() };
  if (!id) payload.createdAt = Date.now();

  if (state.mode === 'firebase' && fb) {
    const docId = id || genId();
    await fb.setDoc(fb.doc(fb.db, colName, docId), payload, { merge: true });
    return docId;
  }

  const list = state[colName];
  if (id) {
    const idx = list.findIndex((item) => item.id === id);
    if (idx >= 0) list[idx] = { ...list[idx], ...payload, id };
  } else {
    const newId = genId();
    list.push({ id: newId, ...payload });
  }
  saveLocalData();
  return id;
}

async function dbDelete(colName, id) {
  if (state.mode === 'firebase' && fb) {
    await fb.deleteDoc(fb.doc(fb.db, colName, id));
    return;
  }
  state[colName] = state[colName].filter((item) => item.id !== id);
  saveLocalData();
}

// ---------- Firebase Initialization ----------
async function initFirebase() {
  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js')
    ]);

    const app = appMod.initializeApp(firebaseConfig);
    const auth = authMod.getAuth(app);

    let db;
    try {
      db = fsMod.initializeFirestore(app, {
        localCache: fsMod.persistentLocalCache({
          tabManager: fsMod.persistentMultipleTabManager()
        })
      });
    } catch {
      db = fsMod.getFirestore(app);
    }

    fb = {
      auth,
      db,
      signInWithEmailAndPassword: authMod.signInWithEmailAndPassword,
      signOut: authMod.signOut,
      onAuthStateChanged: authMod.onAuthStateChanged,
      collection: fsMod.collection,
      doc: fsMod.doc,
      setDoc: fsMod.setDoc,
      deleteDoc: fsMod.deleteDoc,
      onSnapshot: fsMod.onSnapshot
    };

    $('logout-btn').classList.remove('hidden');

    fb.onAuthStateChanged(fb.auth, (user) => {
      if (user) {
        $('auth-screen').classList.add('hidden');
        startFirestoreListeners();
      } else {
        stopFirestoreListeners();
        $('auth-screen').classList.remove('hidden');
      }
    });
  } catch (err) {
    console.error('Firebase init failed:', err);
    showToast('Could not load Firebase SDK. Check connection.');
  }
}

function stopFirestoreListeners() {
  unsubscribers.forEach((u) => u());
  unsubscribers = [];
}

function startFirestoreListeners() {
  stopFirestoreListeners();
  const collections = ['members', 'journeys', 'tickets', 'expenses', 'inwardCash'];
  collections.forEach((colName) => {
    const unsub = fb.onSnapshot(
      fb.collection(fb.db, colName),
      (snapshot) => {
        state[colName] = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderAll();
      },
      (error) => {
        console.error(`Firestore error on ${colName}:`, error);
        showToast(`Sync error (${colName}): ${error.code || error.message}`);
      }
    );
    unsubscribers.push(unsub);
  });
}

// ---------- Balance Calculations ----------
function computeLedger() {
  const memberStats = {};
  state.members.forEach((m) => {
    memberStats[m.id] = {
      member: m,
      inward: 0,
      share: 0,
      balance: 0,
      inwardItems: [],
      expenseItems: []
    };
  });

  let totalInward = 0;
  state.inwardCash.forEach((entry) => {
    const amt = Number(entry.amount || 0);
    totalInward += amt;
    if (memberStats[entry.memberId]) {
      memberStats[entry.memberId].inward += amt;
      memberStats[entry.memberId].inwardItems.push(entry);
    }
  });

  let totalExpenses = 0;
  state.expenses.forEach((exp) => {
    const amt = Number(exp.amount || 0);
    totalExpenses += amt;
    const ids = Array.isArray(exp.memberIds) ? exp.memberIds : [];
    const validIds = ids.filter((id) => memberStats[id]);
    if (validIds.length > 0) {
      const perHead = amt / validIds.length;
      validIds.forEach((id) => {
        memberStats[id].share += perHead;
        memberStats[id].expenseItems.push({
          ...exp,
          perHead,
          splitCount: validIds.length
        });
      });
    }
  });

  Object.values(memberStats).forEach((s) => {
    s.balance = s.inward - s.share;
    s.inwardItems.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    s.expenseItems.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  });

  return {
    totalInward,
    totalExpenses,
    totalBalance: totalInward - totalExpenses,
    memberStats
  };
}

function sortedMembers() {
  return [...state.members].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

function memberNameById(id) {
  const m = state.members.find((x) => x.id === id);
  return m ? m.name : 'Unknown Yatri';
}

// ---------- Renderers ----------
function renderAll() {
  const ledger = computeLedger();
  renderHome(ledger);
  renderTrains();
  renderExpenseChecklist();
  renderExpensesList();
  renderCashDropdowns();
  renderCashList();
  renderMembersList(ledger);

  if (state.activeStatementMemberId) {
    renderStatementModal(state.activeStatementMemberId, ledger);
  }
}

function renderHome(ledger) {
  const now = Date.now();
  const sortedJourneys = [...state.journeys].sort((a, b) =>
    (a.departure || '').localeCompare(b.departure || '')
  );
  const upcoming =
    sortedJourneys.find((j) => new Date(j.departure).getTime() >= now - 3600000) ||
    sortedJourneys[sortedJourneys.length - 1];

  const heroEl = $('home-upcoming-journey');
  if (!upcoming) {
    heroEl.innerHTML = `
      <div class="empty-state" style="padding:10px 0;">
        No train journeys added yet. Tap <strong>All Trains →</strong> to add your Pandharpur train details.
      </div>`;
  } else {
    const jTickets = state.tickets.filter((t) => t.journeyId === upcoming.id);
    const cnfCount = jTickets.filter((t) => t.status === 'CNF').length;
    heroEl.innerHTML = `
      <div class="journey-route">${esc(upcoming.from)} → ${esc(upcoming.to)}</div>
      <div class="journey-meta">
        <strong>${esc(upcoming.trainNumber)}</strong> • ${esc(upcoming.trainName)}
      </div>
      <div class="journey-meta">${esc(fmtDateTime(upcoming.departure))}</div>
      <div class="journey-meta" style="margin-top:6px;">
        <span class="pill pill-saffron">${jTickets.length} Tickets</span>
        <span class="pill pill-muted">${cnfCount} CNF</span>
      </div>`;
  }

  $('kpi-inward').textContent = fmtMoney(ledger.totalInward);
  $('kpi-spent').textContent = fmtMoney(ledger.totalExpenses);
  const balEl = $('kpi-balance');
  balEl.textContent = fmtMoney(ledger.totalBalance);
  balEl.className = `kpi-value ${ledger.totalBalance < 0 ? 'bal-neg' : ''}`;

  const members = sortedMembers();
  $('home-member-count').textContent = `${members.length} Yatris`;
  const listEl = $('home-balances-list');

  if (members.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Add your 20 yatris in the <strong>Yatris</strong> tab to begin tracking balances.</div>`;
    return;
  }

  listEl.innerHTML = members
    .map((m) => {
      const s = ledger.memberStats[m.id];
      const balClass = s.balance > 0.01 ? 'bal-pos' : s.balance < -0.01 ? 'bal-neg' : 'bal-zero';
      const balLabel = s.balance > 0.01 ? 'Advance left' : s.balance < -0.01 ? 'Due to pay' : 'Settled';
      return `
        <div class="row-card clickable" data-open-statement="${esc(m.id)}">
          <div class="row-main">
            <div class="row-title">${esc(m.name)} <span class="muted-small">(${esc(m.age)}y)</span></div>
            <div class="row-sub">In: ${fmtMoney(s.inward)} • Share: ${fmtMoney(s.share)}</div>
          </div>
          <div class="row-right">
            <div class="${balClass}">${fmtMoney(s.balance)}</div>
            <div class="row-sub">${balLabel}</div>
          </div>
        </div>`;
    })
    .join('');
}

function renderTrains() {
  const container = $('journeys-container');
  const query = ($('train-search').value || '').trim().toLowerCase();
  const journeys = [...state.journeys].sort((a, b) =>
    (a.departure || '').localeCompare(b.departure || '')
  );

  if (journeys.length === 0) {
    container.innerHTML = `<div class="card empty-state">No train journeys yet. Tap <strong>+ Add Train</strong> to add onward and return trains.</div>`;
    return;
  }

  container.innerHTML = journeys
    .map((j) => {
      const allTickets = state.tickets.filter((t) => t.journeyId === j.id);
      let jTickets = allTickets;
      let autoExpandForSearch = false;

      if (query) {
        const trainMatch =
          (j.trainNumber || '').toLowerCase().includes(query) ||
          (j.trainName || '').toLowerCase().includes(query) ||
          (j.from || '').toLowerCase().includes(query) ||
          (j.to || '').toLowerCase().includes(query);
        if (!trainMatch) {
          jTickets = allTickets.filter((t) => {
            const name = memberNameById(t.memberId).toLowerCase();
            return (
              name.includes(query) ||
              (t.pnr || '').toLowerCase().includes(query) ||
              (t.coach || '').toLowerCase().includes(query) ||
              (t.seat || '').toLowerCase().includes(query) ||
              (t.status || '').toLowerCase().includes(query)
            );
          });
          if (jTickets.length === 0) return '';
          autoExpandForSearch = true;
        }
      }

      const cnfCount = allTickets.filter((t) => t.status === 'CNF').length;
      const isExpanded = autoExpandForSearch || state.expandedJourneys.has(j.id);

      let paxSectionHtml = '';
      if (isExpanded) {
        const byPnr = {};
        jTickets.forEach((t) => {
          const key = (t.pnr || 'No PNR').trim();
          if (!byPnr[key]) byPnr[key] = [];
          byPnr[key].push(t);
        });

        paxSectionHtml = Object.keys(byPnr).length
          ? Object.entries(byPnr)
              .map(([pnr, items]) => {
                items.sort((a, b) => memberNameById(a.memberId).localeCompare(memberNameById(b.memberId)));
                const sampleCoach = items.find((x) => x.coach)?.coach || '';
                return `
                  <div class="pnr-group">
                    <div class="pnr-header">
                      <span>PNR: ${esc(pnr)} (${items.length})</span>
                      <button class="btn-chip" data-add-to-pnr="${esc(j.id)}" data-pnr="${esc(pnr)}" data-coach="${esc(sampleCoach)}">+ Add to PNR</button>
                    </div>
                    ${items
                      .map(
                        (t) => `
                      <div class="ticket-row">
                        <div class="row-main">
                          <div class="row-title">${esc(memberNameById(t.memberId))}</div>
                          <div class="ticket-seat">
                            ${t.coach ? `Coach ${esc(t.coach)}` : 'Coach —'} • ${t.seat ? `Seat ${esc(t.seat)}` : 'Seat —'}
                          </div>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;">
                          <span class="status-badge status-${esc(t.status || 'CNF')}">${esc(t.status || 'CNF')}</span>
                          <button class="action-link" data-edit-ticket="${esc(t.id)}">Edit</button>
                          <button class="action-link danger" data-delete-ticket="${esc(t.id)}">Del</button>
                        </div>
                      </div>`
                      )
                      .join('')}
                  </div>`;
              })
              .join('')
          : `<div class="empty-state" style="padding:12px 0;">No passenger tickets added for this train yet.</div>`;
      }

      return `
        <div class="card">
          <div class="card-header-row" style="margin-bottom:4px;">
            <div>
              <div class="journey-route">${esc(j.from)} → ${esc(j.to)}</div>
              <div class="journey-meta"><strong>${esc(j.trainNumber)}</strong> • ${esc(j.trainName)}</div>
              <div class="journey-meta">${esc(fmtDateTime(j.departure))}</div>
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end;">
              <button class="btn btn-primary btn-sm" data-add-pnr="${esc(j.id)}">+ Add PNR</button>
              <div>
                <button class="action-link" data-copy-train="${esc(j.id)}">Copy</button>
                <button class="action-link" data-edit-journey="${esc(j.id)}">Edit</button>
                <button class="action-link danger" data-delete-journey="${esc(j.id)}">Del</button>
              </div>
            </div>
          </div>

          <div class="journey-summary-bar">
            <div class="journey-pills">
              <span class="pill pill-saffron">${allTickets.length} Yatris</span>
              <span class="pill pill-muted">${cnfCount} CNF</span>
            </div>
            <button class="toggle-pax-btn ${isExpanded ? 'open' : ''}" data-toggle-pax="${esc(j.id)}">
              ${isExpanded ? 'Hide Passenger List ▲' : `View Passenger List (${jTickets.length}) ▼`}
            </button>
          </div>

          ${paxSectionHtml}
        </div>`;
    })
    .join('');

  if (!container.innerHTML.trim()) {
    container.innerHTML = `<div class="card empty-state">No matching train tickets found.</div>`;
  }
}

// ---------- Multi-Yatri PNR Modal Helpers ----------
function getAvailableMembersForJourney(journeyId) {
  const bookedIds = new Set(
    state.tickets.filter((t) => t.journeyId === journeyId).map((t) => t.memberId)
  );
  return sortedMembers().filter((m) => !bookedIds.has(m.id));
}

function createPnrRowElement(journeyId, defaultCoach, defaultStatus) {
  const available = getAvailableMembersForJourney(journeyId);
  const alreadyPicked = new Set(
    Array.from($('pnr-rows-container').querySelectorAll('select.pnr-row-member'))
      .map((s) => s.value)
      .filter(Boolean)
  );

  const row = document.createElement('div');
  row.className = 'pnr-yatri-row';

  const optionsHtml =
    `<option value="">Select yatri...</option>` +
    available
      .map((m) => {
        const disabled = alreadyPicked.has(m.id) ? 'disabled' : '';
        return `<option value="${esc(m.id)}" ${disabled}>${esc(m.name)}</option>`;
      })
      .join('');

  row.innerHTML = `
    <div class="pnr-row-top">
      <select class="pnr-row-member" required>${optionsHtml}</select>
      <button type="button" class="pnr-row-remove" title="Remove row" aria-label="Remove row">&times;</button>
    </div>
    <div class="pnr-row-bottom">
      <input type="text" class="pnr-row-coach" placeholder="Coach (S4)" value="${esc(defaultCoach)}" />
      <input type="text" class="pnr-row-seat" placeholder="Seat (42 LB)" />
      <select class="pnr-row-status">
        <option value="CNF" ${defaultStatus === 'CNF' ? 'selected' : ''}>CNF</option>
        <option value="RAC" ${defaultStatus === 'RAC' ? 'selected' : ''}>RAC</option>
        <option value="WL" ${defaultStatus === 'WL' ? 'selected' : ''}>WL</option>
      </select>
    </div>
  `;

  row.querySelector('.pnr-row-remove').addEventListener('click', () => {
    const container = $('pnr-rows-container');
    if (container.children.length > 1) {
      row.remove();
      refreshPnrRowDropdowns();
    } else {
      showToast('Keep at least 1 yatri row');
    }
  });

  row.querySelector('.pnr-row-member').addEventListener('change', refreshPnrRowDropdowns);
  return row;
}

function refreshPnrRowDropdowns() {
  const selects = Array.from($('pnr-rows-container').querySelectorAll('select.pnr-row-member'));
  const selectedValues = new Set(selects.map((s) => s.value).filter(Boolean));
  selects.forEach((sel) => {
    const current = sel.value;
    Array.from(sel.options).forEach((opt) => {
      if (!opt.value) return;
      opt.disabled = opt.value !== current && selectedValues.has(opt.value);
    });
  });
}

function openPnrModal(journeyId, presetPnr = '', presetCoach = '') {
  if (state.members.length === 0) {
    showToast('Add yatris first before adding tickets');
    return;
  }
  const available = getAvailableMembersForJourney(journeyId);
  if (available.length === 0) {
    showToast('All yatris already have tickets on this train');
    return;
  }

  $('pnr-form').reset();
  $('pnr-journey-id').value = journeyId;
  $('pnr-number').value = presetPnr;
  $('pnr-default-coach').value = presetCoach;
  $('pnr-default-status').value = 'CNF';
  $('pnr-modal-title').textContent = presetPnr ? `Add Yatris to PNR ${presetPnr}` : 'Add PNR & Yatris';

  const container = $('pnr-rows-container');
  container.innerHTML = '';
  container.appendChild(createPnrRowElement(journeyId, presetCoach, 'CNF'));
  $('pnr-modal').classList.remove('hidden');
}

// ---------- Expense & Cash Renderers ----------
function renderExpenseChecklist(preserveSelection = true) {
  const box = $('expense-members-checklist');
  const members = sortedMembers();
  const prevChecked = new Set(
    Array.from(box.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value)
  );
  const hadInputs = box.querySelectorAll('input[type="checkbox"]').length > 0;

  if (members.length === 0) {
    box.innerHTML = `<div class="muted-small">Add yatris first to split expenses.</div>`;
    updateSplitPreview();
    return;
  }

  box.innerHTML = members
    .map((m) => {
      const checked = preserveSelection && hadInputs ? prevChecked.has(m.id) : true;
      return `
        <label class="check-pill">
          <input type="checkbox" name="exp-member" value="${esc(m.id)}" ${checked ? 'checked' : ''} />
          <span>${esc(m.name)}</span>
        </label>`;
    })
    .join('');
  updateSplitPreview();
}

function updateSplitPreview() {
  const checked = $('expense-members-checklist').querySelectorAll('input[type="checkbox"]:checked').length;
  const amt = Number($('expense-amount').value || 0);
  const preview = $('split-preview');
  if (checked === 0) {
    preview.textContent = 'Select at least 1 yatri';
  } else if (amt > 0) {
    preview.textContent = `${checked} selected • ${fmtMoney(amt / checked)} per yatri`;
  } else {
    preview.textContent = `${checked} of ${state.members.length} selected`;
  }
}

function renderExpensesList() {
  const list = $('expenses-list');
  const sorted = [...state.expenses].sort((a, b) =>
    (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0)
  );
  const total = sorted.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  $('expense-total-pill').textContent = fmtMoney(total);

  if (sorted.length === 0) {
    list.innerHTML = `<div class="empty-state">No expenses recorded yet.</div>`;
    return;
  }

  const totalMembers = state.members.length;
  list.innerHTML = sorted
    .map((e) => {
      const ids = Array.isArray(e.memberIds) ? e.memberIds : [];
      const perHead = ids.length ? Number(e.amount || 0) / ids.length : 0;
      let splitText = '';
      if (ids.length === 1) {
        splitText = `Personal: ${memberNameById(ids[0])}`;
      } else if (ids.length === totalMembers && totalMembers > 0) {
        splitText = `All ${ids.length} yatris (${fmtMoney(perHead)} each)`;
      } else {
        const excluded = state.members.filter((m) => !ids.includes(m.id)).map((m) => m.name);
        splitText = `${ids.length} yatris (${fmtMoney(perHead)} each)`;
        if (excluded.length > 0 && excluded.length <= 4) {
          splitText += ` • Excl: ${excluded.join(', ')}`;
        }
      }

      return `
        <div class="row-card">
          <div class="row-main">
            <div class="row-title">${esc(e.description)}</div>
            <div class="row-sub">${esc(fmtDate(e.date))} • ${esc(splitText)}</div>
          </div>
          <div class="row-right">
            <div class="row-title">${fmtMoney(e.amount)}</div>
            <div>
              <button class="action-link" data-edit-expense="${esc(e.id)}">Edit</button>
              <button class="action-link danger" data-delete-expense="${esc(e.id)}">Del</button>
            </div>
          </div>
        </div>`;
    })
    .join('');
}

function renderCashDropdowns() {
  const members = sortedMembers();
  const sel = $('cash-member');
  const prevVal = sel.value;
  sel.innerHTML =
    `<option value="">Select yatri...</option>` +
    members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  if (prevVal && members.some((m) => m.id === prevVal)) sel.value = prevVal;

  const filter = $('cash-filter-member');
  const prevFilter = filter.value;
  filter.innerHTML =
    `<option value="">All Yatris</option>` +
    members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  if (prevFilter && members.some((m) => m.id === prevFilter)) filter.value = prevFilter;
}

function renderCashList() {
  const list = $('cash-list');
  const filterId = $('cash-filter-member').value;
  let items = [...state.inwardCash];
  if (filterId) items = items.filter((c) => c.memberId === filterId);
  items.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state">No inward cash entries recorded yet.</div>`;
    return;
  }

  list.innerHTML = items
    .map(
      (c) => `
      <div class="row-card">
        <div class="row-main">
          <div class="row-title">${esc(memberNameById(c.memberId))}</div>
          <div class="row-sub">${esc(fmtDate(c.date))}${c.note ? ` • ${esc(c.note)}` : ''}</div>
        </div>
        <div class="row-right">
          <div class="bal-pos">+${fmtMoney(c.amount)}</div>
          <div>
            <button class="action-link" data-edit-cash="${esc(c.id)}">Edit</button>
            <button class="action-link danger" data-delete-cash="${esc(c.id)}">Del</button>
          </div>
        </div>
      </div>`
    )
    .join('');
}

function renderMembersList(ledger) {
  const list = $('members-list');
  const members = sortedMembers();
  $('members-subtitle').textContent = `${members.length} yatri${members.length === 1 ? '' : 's'} registered`;

  if (members.length === 0) {
    list.innerHTML = `<div class="card empty-state">No yatris added yet. Tap <strong>+ Add Yatri</strong> to add tour members.</div>`;
    return;
  }

  list.innerHTML = members
    .map((m) => {
      const s = ledger.memberStats[m.id];
      const balClass = s.balance > 0.01 ? 'bal-pos' : s.balance < -0.01 ? 'bal-neg' : 'bal-zero';
      const details = [
        `Age ${m.age}`,
        m.phone ? `📞 ${m.phone}` : '',
        m.idProof ? `ID: ${m.idProof}` : '',
        m.emergencyContact ? `SOS: ${m.emergencyContact}` : ''
      ]
        .filter(Boolean)
        .join(' • ');

      return `
        <div class="card" style="padding:12px;">
          <div class="card-header-row" style="margin-bottom:4px;">
            <div>
              <div class="row-title">${esc(m.name)}</div>
              <div class="row-sub">${esc(details)}</div>
            </div>
            <div class="row-right">
              <div class="${balClass}">${fmtMoney(s.balance)}</div>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;border-top:1px solid #F5EFE6;padding-top:6px;">
            <button class="action-link" data-open-statement="${esc(m.id)}">Live Receipt</button>
            <button class="action-link" data-edit-member="${esc(m.id)}">Edit</button>
            <button class="action-link danger" data-delete-member="${esc(m.id)}">Delete</button>
          </div>
        </div>`;
    })
    .join('');
}

// ---------- Live Statement & WhatsApp Receipt ----------
function buildStatementText(memberId, ledger) {
  const s = ledger.memberStats[memberId];
  if (!s) return '';
  const m = s.member;
  const statusLine =
    s.balance > 0.01
      ? `Advance Balance Remaining: ${fmtMoney(s.balance)}`
      : s.balance < -0.01
      ? `Balance Due to Operator: ${fmtMoney(Math.abs(s.balance))}`
      : `Balance: Settled (₹0)`;

  const lines = [
    `🙏 *Jai Hari Vitthal — Pandharpur Yatra* 🙏`,
    `*Live Account Statement* (${fmtDate(todayISO())})`,
    `Yatri: *${m.name}* (Age ${m.age})`,
    ``,
    `Total Inward Paid: ${fmtMoney(s.inward)}`,
    `Total Expense Share: ${fmtMoney(s.share)}`,
    `*${statusLine}*`
  ];

  const myTickets = state.tickets.filter((t) => t.memberId === memberId);
  if (myTickets.length > 0) {
    lines.push(``, `*Train Tickets:*`);
    myTickets.forEach((t) => {
      const j = state.journeys.find((x) => x.id === t.journeyId);
      const jLabel = j ? `${j.trainNumber} ${j.from}→${j.to} (${fmtDate(j.departure)})` : 'Train';
      lines.push(`• ${jLabel} | PNR: ${t.pnr} | ${t.coach || '-'}/${t.seat || '-'} (${t.status})`);
    });
  }

  if (s.inwardItems.length > 0) {
    lines.push(``, `*Inward Cash Received:*`);
    s.inwardItems.forEach((c) => {
      lines.push(`• ${fmtDate(c.date)}: ${fmtMoney(c.amount)}${c.note ? ` (${c.note})` : ''}`);
    });
  }

  if (s.expenseItems.length > 0) {
    lines.push(``, `*Expense Breakdown:*`);
    s.expenseItems.forEach((e) => {
      lines.push(`• ${fmtDate(e.date)} ${e.description}: ${fmtMoney(e.perHead)} (1/${e.splitCount} of ${fmtMoney(e.amount)})`);
    });
  }

  lines.push(``, `॥ श्री विठ्ठल रखुमाई ॥`);
  return lines.join('\n');
}

function renderStatementModal(memberId, ledger = computeLedger()) {
  const s = ledger.memberStats[memberId];
  if (!s) return;
  const m = s.member;
  state.activeStatementMemberId = memberId;
  $('statement-title').textContent = `${m.name} — Live Settlement`;

  const balClass = s.balance > 0.01 ? 'bal-pos' : s.balance < -0.01 ? 'bal-neg' : 'bal-zero';
  const myTickets = state.tickets.filter((t) => t.memberId === memberId);

  const ticketsHtml = myTickets.length
    ? myTickets
        .map((t) => {
          const j = state.journeys.find((x) => x.id === t.journeyId);
          return `
            <div class="ledger-line">
              <span>${j ? `${esc(j.trainNumber)} ${esc(j.from)}→${esc(j.to)}` : 'Train'} • PNR ${esc(t.pnr)}</span>
              <strong>${esc(t.coach || '-')}/${esc(t.seat || '-')} (${esc(t.status)})</strong>
            </div>`;
        })
        .join('')
    : `<div class="muted-small">No train tickets linked yet.</div>`;

  const inwardHtml = s.inwardItems.length
    ? s.inwardItems
        .map(
          (c) => `
        <div class="ledger-line">
          <span>${esc(fmtDate(c.date))}${c.note ? ` • ${esc(c.note)}` : ''}</span>
          <strong class="bal-pos">+${fmtMoney(c.amount)}</strong>
        </div>`
        )
        .join('')
    : `<div class="muted-small">No inward cash recorded.</div>`;

  const expenseHtml = s.expenseItems.length
    ? s.expenseItems
        .map(
          (e) => `
        <div class="ledger-line">
          <span>${esc(fmtDate(e.date))} • ${esc(e.description)} <small class="muted-small">(1/${e.splitCount})</small></span>
          <strong>-${fmtMoney(e.perHead)}</strong>
        </div>`
        )
        .join('')
    : `<div class="muted-small">No expense shares yet.</div>`;

  $('statement-body').innerHTML = `
    <div class="statement-summary">
      <div class="statement-box"><small>Inward Paid</small><strong>${fmtMoney(s.inward)}</strong></div>
      <div class="statement-box"><small>Expense Share</small><strong>${fmtMoney(s.share)}</strong></div>
      <div class="statement-box"><small>Net Balance</small><strong class="${balClass}">${fmtMoney(s.balance)}</strong></div>
    </div>
    <div class="statement-section-title">Train Tickets</div>
    ${ticketsHtml}
    <div class="statement-section-title">Inward Cash</div>
    ${inwardHtml}
    <div class="statement-section-title">Expense Shares</div>
    ${expenseHtml}
  `;
  $('statement-modal').classList.remove('hidden');
}

// ---------- Navigation & Modals ----------
function switchTab(tabName) {
  document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
  const target = $(`tab-${tabName}`);
  if (target) target.classList.add('active');
  const navBtn = document.querySelector(`.nav-item[data-tab="${tabName}"]`);
  if (navBtn) navBtn.classList.add('active');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'statement-modal') state.activeStatementMemberId = null;
}

// ---------- Event Listeners ----------
function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.addEventListener('click', (e) => {
    const goto = e.target.closest('[data-goto]');
    if (goto) switchTab(goto.dataset.goto);

    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) closeModal(closeBtn.dataset.closeModal);

    const stmt = e.target.closest('[data-open-statement]');
    if (stmt) renderStatementModal(stmt.dataset.openStatement);
  });

  document.querySelectorAll('.modal').forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modal.id);
    });
  });

  // Auth login & logout
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!fb) return;
    const errEl = $('login-error');
    errEl.classList.add('hidden');
    $('login-btn').disabled = true;
    try {
      await fb.signInWithEmailAndPassword(fb.auth, $('login-email').value.trim(), $('login-password').value);
      showToast('Jai Hari Vitthal! Signed in.');
    } catch (err) {
      errEl.textContent = err.message || 'Sign-in failed. Check email and password.';
      errEl.classList.remove('hidden');
    } finally {
      $('login-btn').disabled = false;
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    if (fb && confirm('Sign out of Pandharpur Yatra?')) {
      await fb.signOut(fb.auth);
    }
  });

  // Export JSON Backup
  $('backup-btn').addEventListener('click', () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            tour: 'Pandharpur Yatra',
            members: state.members,
            journeys: state.journeys,
            tickets: state.tickets,
            expenses: state.expenses,
            inwardCash: state.inwardCash
          },
          null,
          2
        )
      ],
      { type: 'application/json' }
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pandharpur-yatra-backup-${todayISO()}.json`;
    a.click();
    showToast('Backup JSON downloaded');
  });

  // Members modal & CRUD
  $('open-member-modal-btn').addEventListener('click', () => {
    $('member-form').reset();
    $('member-id').value = '';
    $('member-modal-title').textContent = 'Add Yatri';
    $('member-modal').classList.remove('hidden');
  });

  $('member-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('member-id').value;
    await dbSave('members', id, {
      name: $('member-name').value.trim(),
      age: Number($('member-age').value),
      phone: $('member-phone').value.trim(),
      emergencyContact: $('member-emergency').value.trim(),
      idProof: $('member-idproof').value.trim()
    });
    closeModal('member-modal');
    showToast(id ? 'Yatri updated' : 'Yatri added');
  });

  $('members-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-member]');
    if (editBtn) {
      const m = state.members.find((x) => x.id === editBtn.dataset.editMember);
      if (!m) return;
      $('member-id').value = m.id;
      $('member-name').value = m.name || '';
      $('member-age').value = m.age || '';
      $('member-phone').value = m.phone || '';
      $('member-emergency').value = m.emergencyContact || '';
      $('member-idproof').value = m.idProof || '';
      $('member-modal-title').textContent = 'Edit Yatri';
      $('member-modal').classList.remove('hidden');
    }
    const delBtn = e.target.closest('[data-delete-member]');
    if (delBtn && confirm('Delete this yatri from the directory?')) {
      await dbDelete('members', delBtn.dataset.deleteMember);
      showToast('Yatri deleted');
    }
  });

  // Journeys & Tickets CRUD
  $('open-journey-modal-btn').addEventListener('click', () => {
    $('journey-form').reset();
    $('journey-id').value = '';
    $('journey-modal-title').textContent = 'Add Train Journey';
    $('journey-modal').classList.remove('hidden');
  });

  $('journey-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('journey-id').value;
    await dbSave('journeys', id, {
      trainNumber: $('journey-number').value.trim(),
      trainName: $('journey-name').value.trim(),
      from: $('journey-from').value.trim(),
      to: $('journey-to').value.trim(),
      departure: $('journey-datetime').value
    });
    closeModal('journey-modal');
    showToast(id ? 'Train updated' : 'Train journey added');
  });

  $('train-search').addEventListener('input', renderTrains);

  // Multi-Yatri PNR Modal controls
  $('add-pnr-row-btn').addEventListener('click', () => {
    const jId = $('pnr-journey-id').value;
    const availableCount = getAvailableMembersForJourney(jId).length;
    const currentRows = $('pnr-rows-container').children.length;
    if (currentRows >= availableCount) {
      showToast('All unbooked yatris are already listed');
      return;
    }
    const coach = $('pnr-default-coach').value.trim().toUpperCase();
    const status = $('pnr-default-status').value;
    $('pnr-rows-container').appendChild(createPnrRowElement(jId, coach, status));
  });

  $('pnr-default-coach').addEventListener('input', (e) => {
    const val = e.target.value.trim().toUpperCase();
    $('pnr-rows-container').querySelectorAll('.pnr-row-coach').forEach((input) => {
      if (!input.dataset.edited) input.value = val;
    });
  });

  $('pnr-default-status').addEventListener('change', (e) => {
    const val = e.target.value;
    $('pnr-rows-container').querySelectorAll('.pnr-row-status').forEach((sel) => {
      if (!sel.dataset.edited) sel.value = val;
    });
  });

  $('pnr-rows-container').addEventListener('input', (e) => {
    if (e.target.classList.contains('pnr-row-coach')) e.target.dataset.edited = '1';
  });
  $('pnr-rows-container').addEventListener('change', (e) => {
    if (e.target.classList.contains('pnr-row-status')) e.target.dataset.edited = '1';
  });

  $('pnr-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const jId = $('pnr-journey-id').value;
    const pnr = $('pnr-number').value.trim();
    const rows = Array.from($('pnr-rows-container').querySelectorAll('.pnr-yatri-row'));

    const entries = [];
    const seen = new Set();
    for (const row of rows) {
      const memberId = row.querySelector('.pnr-row-member').value;
      if (!memberId) {
        showToast('Please select a yatri in every row');
        return;
      }
      if (seen.has(memberId)) {
        showToast('Duplicate yatri selected in the same PNR');
        return;
      }
      seen.add(memberId);
      entries.push({
        journeyId: jId,
        memberId,
        pnr,
        coach: row.querySelector('.pnr-row-coach').value.trim().toUpperCase(),
        seat: row.querySelector('.pnr-row-seat').value.trim().toUpperCase(),
        status: row.querySelector('.pnr-row-status').value
      });
    }

    $('pnr-submit-btn').disabled = true;
    try {
      for (const item of entries) {
        await dbSave('tickets', '', item);
      }
      state.expandedJourneys.add(jId);
      closeModal('pnr-modal');
      showToast(`Saved ${entries.length} yatri${entries.length > 1 ? 's' : ''} under PNR ${pnr}`);
      renderTrains();
    } finally {
      $('pnr-submit-btn').disabled = false;
    }
  });

  $('journeys-container').addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('[data-toggle-pax]');
    if (toggleBtn) {
      const jId = toggleBtn.dataset.togglePax;
      if (state.expandedJourneys.has(jId)) {
        state.expandedJourneys.delete(jId);
      } else {
        state.expandedJourneys.add(jId);
      }
      renderTrains();
      return;
    }

    const addPnrBtn = e.target.closest('[data-add-pnr]');
    if (addPnrBtn) {
      openPnrModal(addPnrBtn.dataset.addPnr);
      return;
    }

    const addToPnrBtn = e.target.closest('[data-add-to-pnr]');
    if (addToPnrBtn) {
      openPnrModal(addToPnrBtn.dataset.addToPnr, addToPnrBtn.dataset.pnr, addToPnrBtn.dataset.coach || '');
      return;
    }

    const editJ = e.target.closest('[data-edit-journey]');
    if (editJ) {
      const j = state.journeys.find((x) => x.id === editJ.dataset.editJourney);
      if (!j) return;
      $('journey-id').value = j.id;
      $('journey-number').value = j.trainNumber || '';
      $('journey-name').value = j.trainName || '';
      $('journey-from').value = j.from || '';
      $('journey-to').value = j.to || '';
      $('journey-datetime').value = j.departure || '';
      $('journey-modal-title').textContent = 'Edit Train Journey';
      $('journey-modal').classList.remove('hidden');
    }

    const delJ = e.target.closest('[data-delete-journey]');
    if (delJ && confirm('Delete this train journey and its tickets?')) {
      const jId = delJ.dataset.deleteJourney;
      const related = state.tickets.filter((t) => t.journeyId === jId);
      for (const t of related) await dbDelete('tickets', t.id);
      await dbDelete('journeys', jId);
      state.expandedJourneys.delete(jId);
      showToast('Train journey deleted');
    }

    const copyJ = e.target.closest('[data-copy-train]');
    if (copyJ) {
      const j = state.journeys.find((x) => x.id === copyJ.dataset.copyTrain);
      if (!j) return;
      const jTickets = state.tickets
        .filter((t) => t.journeyId === j.id)
        .sort((a, b) => (a.pnr || '').localeCompare(b.pnr || ''));
      const lines = [
        `🙏 *Pandharpur Yatra — Train Seat Chart*`,
        `*${j.trainNumber} ${j.trainName}*`,
        `${j.from} → ${j.to} | ${fmtDateTime(j.departure)}`,
        ``
      ];
      jTickets.forEach((t) => {
        lines.push(`• ${memberNameById(t.memberId)}: ${t.coach || '-'}/${t.seat || '-'} (${t.status}) | PNR ${t.pnr}`);
      });
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast('Train seat chart copied for WhatsApp');
    }

    const editT = e.target.closest('[data-edit-ticket]');
    if (editT) {
      const t = state.tickets.find((x) => x.id === editT.dataset.editTicket);
      if (!t) return;
      $('ticket-id').value = t.id;
      $('ticket-journey-id').value = t.journeyId;
      $('ticket-member').innerHTML = sortedMembers()
        .map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`)
        .join('');
      $('ticket-member').value = t.memberId;
      $('ticket-pnr').value = t.pnr || '';
      $('ticket-coach').value = t.coach || '';
      $('ticket-seat').value = t.seat || '';
      $('ticket-status').value = t.status || 'CNF';
      $('ticket-modal-title').textContent = 'Edit Train Ticket';
      $('ticket-modal').classList.remove('hidden');
    }

    const delT = e.target.closest('[data-delete-ticket]');
    if (delT && confirm('Delete this ticket?')) {
      await dbDelete('tickets', delT.dataset.deleteTicket);
      showToast('Ticket deleted');
    }
  });

  $('ticket-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('ticket-id').value;
    await dbSave('tickets', id, {
      journeyId: $('ticket-journey-id').value,
      memberId: $('ticket-member').value,
      pnr: $('ticket-pnr').value.trim(),
      coach: $('ticket-coach').value.trim().toUpperCase(),
      seat: $('ticket-seat').value.trim().toUpperCase(),
      status: $('ticket-status').value
    });
    closeModal('ticket-modal');
    showToast('Ticket updated');
  });

  // Expenses form & CRUD
  $('expense-date').value = todayISO();
  $('expense-amount').addEventListener('input', updateSplitPreview);
  $('expense-members-checklist').addEventListener('change', updateSplitPreview);

  $('select-all-members').addEventListener('click', () => {
    $('expense-members-checklist').querySelectorAll('input').forEach((cb) => (cb.checked = true));
    updateSplitPreview();
  });

  $('clear-all-members').addEventListener('click', () => {
    $('expense-members-checklist').querySelectorAll('input').forEach((cb) => (cb.checked = false));
    updateSplitPreview();
  });

  $('cancel-expense-edit').addEventListener('click', resetExpenseForm);

  $('expense-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const memberIds = Array.from(
      $('expense-members-checklist').querySelectorAll('input[type="checkbox"]:checked')
    ).map((el) => el.value);

    if (memberIds.length === 0) {
      showToast('Please select at least 1 yatri');
      return;
    }

    const id = $('expense-id').value;
    await dbSave('expenses', id, {
      description: $('expense-desc').value.trim(),
      amount: Number($('expense-amount').value),
      date: $('expense-date').value,
      memberIds
    });
    resetExpenseForm();
    showToast(id ? 'Expense updated' : 'Expense saved');
  });

  $('expenses-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-expense]');
    if (editBtn) {
      const exp = state.expenses.find((x) => x.id === editBtn.dataset.editExpense);
      if (!exp) return;
      $('expense-id').value = exp.id;
      $('expense-desc').value = exp.description || '';
      $('expense-amount').value = exp.amount || '';
      $('expense-date').value = exp.date || todayISO();
      $('expense-form-title').textContent = 'Edit Expense';
      $('expense-submit-btn').textContent = 'Update Expense';
      $('cancel-expense-edit').classList.remove('hidden');
      const idSet = new Set(exp.memberIds || []);
      $('expense-members-checklist').querySelectorAll('input').forEach((cb) => {
        cb.checked = idSet.has(cb.value);
      });
      updateSplitPreview();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    const delBtn = e.target.closest('[data-delete-expense]');
    if (delBtn && confirm('Delete this expense?')) {
      await dbDelete('expenses', delBtn.dataset.deleteExpense);
      showToast('Expense deleted');
    }
  });

  // Inward Cash form & CRUD
  $('cash-date').value = todayISO();
  $('cash-filter-member').addEventListener('change', renderCashList);
  $('cancel-cash-edit').addEventListener('click', resetCashForm);

  $('cash-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('cash-id').value;
    await dbSave('inwardCash', id, {
      memberId: $('cash-member').value,
      amount: Number($('cash-amount').value),
      date: $('cash-date').value,
      note: $('cash-note').value.trim()
    });
    resetCashForm();
    showToast(id ? 'Inward cash updated' : 'Inward cash recorded');
  });

  $('cash-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-cash]');
    if (editBtn) {
      const c = state.inwardCash.find((x) => x.id === editBtn.dataset.editCash);
      if (!c) return;
      $('cash-id').value = c.id;
      $('cash-member').value = c.memberId || '';
      $('cash-amount').value = c.amount || '';
      $('cash-date').value = c.date || todayISO();
      $('cash-note').value = c.note || '';
      $('cash-form-title').textContent = 'Edit Inward Cash';
      $('cash-submit-btn').textContent = 'Update Inward Cash';
      $('cancel-cash-edit').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    const delBtn = e.target.closest('[data-delete-cash]');
    if (delBtn && confirm('Delete this inward cash entry?')) {
      await dbDelete('inwardCash', delBtn.dataset.deleteCash);
      showToast('Inward cash deleted');
    }
  });

  // Statement Share / Copy
  $('copy-statement-btn').addEventListener('click', async () => {
    if (!state.activeStatementMemberId) return;
    const text = buildStatementText(state.activeStatementMemberId, computeLedger());
    await navigator.clipboard.writeText(text);
    showToast('Statement copied to clipboard');
  });

  $('whatsapp-statement-btn').addEventListener('click', () => {
    if (!state.activeStatementMemberId) return;
    const ledger = computeLedger();
    const text = buildStatementText(state.activeStatementMemberId, ledger);
    const m = state.members.find((x) => x.id === state.activeStatementMemberId);
    const digits = (m?.phone || '').replace(/\D/g, '');
    const phonePrefix = digits.length === 10 ? `91${digits}` : digits;
    const url = phonePrefix
      ? `https://wa.me/${phonePrefix}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener');
  });

  // Online/Offline indicator
  const updateOnlineStatus = () => {
    const badge = $('sync-badge');
    if (navigator.onLine) {
      badge.textContent = state.mode === 'firebase' ? 'Cloud Sync' : 'Local Mode';
      badge.classList.remove('offline');
    } else {
      badge.textContent = 'Offline';
      badge.classList.add('offline');
    }
  };
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  updateOnlineStatus();
}

function resetExpenseForm() {
  $('expense-form').reset();
  $('expense-id').value = '';
  $('expense-date').value = todayISO();
  $('expense-form-title').textContent = 'Add Expense';
  $('expense-submit-btn').textContent = 'Save Expense';
  $('cancel-expense-edit').classList.add('hidden');
  renderExpenseChecklist(false);
}

function resetCashForm() {
  $('cash-form').reset();
  $('cash-id').value = '';
  $('cash-date').value = todayISO();
  $('cash-form-title').textContent = 'Record Inward Cash';
  $('cash-submit-btn').textContent = 'Save Inward Cash';
  $('cancel-cash-edit').classList.add('hidden');
}

// ---------- Service Worker Registration ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update())
      .catch((err) => console.warn('SW registration skipped:', err));
  });
}

// ---------- Boot ----------
bindEvents();
if (state.mode === 'firebase') {
  initFirebase();
} else {
  $('local-mode-banner').classList.remove('hidden');
  loadLocalData();
  renderAll();
}
