// ---------------------------------------------------------------------------
// app.js — screens, interactions and rendering.
// ---------------------------------------------------------------------------
import {
  DEFAULT_SETTINGS, classifyItem, deriveStatus, parseUsanceDays, lcDue, daysBetween, todayISO,
  parseWorkbook,
} from './logic.js';
import * as db from './data.js';

// ============================== state ======================================
const state = {
  session: null,
  email: '',
  role: null,
  settings: structuredClone(DEFAULT_SETTINGS),
  requests: [],
  lcs: [],
  overrides: [],
  uploads: [],
  users: [],
  rows: [],
  byKey: new Map(),
  lcRows: [],
  view: 'overview',
  cur: 'INR',
  grids: {},
  charts: {},
  pendingUpload: null,
};
const canEdit = () => state.role === 'admin' || state.role === 'editor';
const isAdmin = () => state.role === 'admin';

// ============================== helpers ====================================
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const val = (el) => (el ? (el.value ?? el.getAttribute('value') ?? '') : '');
const uuid = () => (window.crypto?.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15); return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
// Shoelace option values can't contain spaces
const toOpt = (s) => (s === 'On Hold' ? 'OnHold' : s);
const fromOpt = (s) => (s === 'OnHold' ? 'On Hold' : s);
const encOpt = (s) => encodeURIComponent(s);
const decOpt = (s) => decodeURIComponent(s);
const nz = (v) => (v === '' || v === undefined ? null : v);

const COLORS = { Issued: '#257de0', Pending: '#f47230', 'On Hold': '#00b894' };
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const GROUP_LABEL = { cells: 'Cells', containers: 'Containers', other: 'Everything else' };
const STATUS_ICON = { Issued: 'check-circle-fill', Pending: 'clock-fill', 'On Hold': 'pause-circle-fill' };

function fmtFull(n, cur = state.cur) {
  if (n === null || n === undefined || n === '') return '—';
  return cur === 'USD' ? '$ ' + Math.round(n).toLocaleString('en-US') : '₹ ' + Math.round(n).toLocaleString('en-IN');
}
function fmtShort(n, cur = state.cur) {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  if (cur === 'USD') {
    if (a >= 1e6) return '$ ' + (v / 1e6).toFixed(2) + ' M';
    if (a >= 1e3) return '$ ' + (v / 1e3).toFixed(1) + ' K';
    return '$ ' + Math.round(v);
  }
  if (a >= 1e7) return '₹ ' + (v / 1e7).toFixed(2) + ' Cr';
  if (a >= 1e5) return '₹ ' + (v / 1e5).toFixed(2) + ' L';
  return '₹ ' + Math.round(v).toLocaleString('en-IN');
}
const fmtDate = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const fmtDateTime = (ts) => (ts ? new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const monthLabel = (ym) => new Date(ym + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
const weekday = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long' });

// Amount of a payment line in the selected currency
function amt(r, cur = state.cur) {
  if (cur === 'USD') return r.currency === 'USD' ? Number(r.fx_amount) || 0 : 0;
  return Number(r.amount_requested ?? r.inr_amount) || 0;
}
function lcAmt(r, cur = state.cur) {
  if (cur === 'USD') return r.currency === 'USD' ? Number(r.fx_amount) || 0 : 0;
  return Number(r.inr_amount) || 0;
}

function statusChip(s) {
  if (!s) return '';
  const cls = s === 'Issued' ? 'issued' : s === 'Pending' ? 'pending' : 'hold';
  return `<span class="chip"><span class="dot ${cls}"></span>${esc(s)}</span>`;
}
function dueChip(row) {
  if (row.dueState === 'settled') return `<span class="due settled"><sl-icon name="check2-all"></sl-icon>Settled</span>`;
  if (row.dueState === 'none') return `<span class="due none"><sl-icon name="dash-circle"></sl-icon>No date</span>`;
  if (row.dueState === 'overdue') return `<span class="due overdue"><sl-icon name="exclamation-triangle-fill"></sl-icon>${Math.abs(row.days)}d overdue</span>`;
  if (row.dueState === 'soon') return `<span class="due soon"><sl-icon name="hourglass-split"></sl-icon>${row.days === 0 ? 'Due today' : `In ${row.days}d`}</span>`;
  return `<span class="due ok"><sl-icon name="calendar-check"></sl-icon>In ${row.days}d</span>`;
}

function toast(message, variant = 'primary', ms = 4000) {
  const icon = { primary: 'info-circle', success: 'check2-circle', warning: 'exclamation-triangle', danger: 'exclamation-octagon' }[variant];
  const a = Object.assign(document.createElement('sl-alert'), { variant, closable: true, duration: ms });
  a.innerHTML = `<sl-icon slot="icon" name="${icon}"></sl-icon>${esc(message)}`;
  document.body.append(a);
  customElements.whenDefined('sl-alert').then(() => a.toast());
}

function legendHTML(items) {
  return items.map(([label, color]) => `<span><i style="background:${color}"></i>${esc(label)}</span>`).join('');
}

function exportXlsx(fileName, rows) {
  const ws = window.XLSX.utils.json_to_sheet(rows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Export');
  window.XLSX.writeFile(wb, fileName);
}

// ============================== grids & charts =============================
const numCol = (field, headerName, extra = {}) => ({
  field, headerName, type: 'rightAligned', width: 150, filter: 'agNumberColumnFilter',
  valueFormatter: (p) => (p.value === null || p.value === undefined ? '' : fmtFull(p.value)), ...extra,
});
const dateCol = (field, headerName, extra = {}) => ({
  field, headerName, width: 130, valueFormatter: (p) => (p.value ? fmtDate(p.value) : ''), filter: 'agDateColumnFilter',
  filterParams: { comparator: (d, v) => { if (!v) return -1; const t = new Date(v + 'T00:00:00'); return t < d ? -1 : t > d ? 1 : 0; } }, ...extra,
});

function mountGrid(id, opts) {
  const el = document.getElementById(id);
  let g = state.grids[id];
  if (!g) {
    g = window.agGrid.createGrid(el, {
      defaultColDef: { sortable: true, resizable: true, filter: true, minWidth: 90, suppressHeaderFilterButton: true },
      columnMenu: 'legacy',
      animateRows: false,
      suppressCellFocus: true,
      suppressMenuHide: false,
      tooltipShowDelay: 300,
      ...opts,
    });
    state.grids[id] = g;
  } else {
    if (opts.columnDefs) g.setGridOption('columnDefs', opts.columnDefs);
    g.setGridOption('rowData', opts.rowData || []);
    if ('pinnedBottomRowData' in opts) g.setGridOption('pinnedBottomRowData', opts.pinnedBottomRowData);
  }
  return g;
}

function mountChart(id, options) {
  state.charts[id]?.destroy();
  const el = document.getElementById(id);
  el.innerHTML = '';
  const chart = new window.ApexCharts(el, options);
  chart.render();
  state.charts[id] = chart;
}

function fmtAxis(n, cur = state.cur) {
  const v = Number(n) || 0, a = Math.abs(v);
  if (cur === 'USD') return a >= 1e6 ? '$' + +(v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + Math.round(v);
  return a >= 1e7 ? '₹' + Math.round(v / 1e7) + ' Cr' : a >= 1e5 ? '₹' + Math.round(v / 1e5) + ' L' : '₹' + Math.round(v);
}

function barChartBase({ horizontal = false, height = 320 } = {}) {
  return {
    chart: { type: 'bar', stacked: true, height, fontFamily: 'Inter, system-ui, sans-serif', toolbar: { show: false }, animations: { enabled: false }, foreColor: '#666666' },
    plotOptions: {
      bar: {
        horizontal, borderRadius: 4, borderRadiusApplication: 'end', borderRadiusWhenStacked: 'last',
        barHeight: '58%', columnWidth: '46%',
        dataLabels: { total: { enabled: true, formatter: (v) => fmtShort(v), style: { fontSize: '11px', fontWeight: 600, color: '#191919' }, offsetX: horizontal ? 6 : 0 } },
      },
    },
    stroke: { show: true, width: 2, colors: ['#ffffff'] },
    dataLabels: { enabled: false },
    legend: { show: false },
    grid: { borderColor: '#e7e7e7', strokeDashArray: 0, padding: { right: horizontal ? 40 : 10 }, xaxis: { lines: { show: horizontal } }, yaxis: { lines: { show: !horizontal } } },
    tooltip: { shared: true, intersect: false, y: { formatter: (v) => fmtFull(v) } },
    states: { hover: { filter: { type: 'darken', value: 0.9 } } },
  };
}

// ============================== boot & auth ================================
async function boot() {
  await Promise.race([
    Promise.all(['sl-input', 'sl-button', 'sl-select', 'sl-option', 'sl-radio-group', 'sl-radio-button', 'sl-icon', 'sl-alert'].map((t) => customElements.whenDefined(t))),
    new Promise((r) => setTimeout(r, 4000)),
  ]);
  try {
    db.initClient();
  } catch (e) {
    const cfg = window.APP_CONFIG;
    const loaded = !cfg ? 'config.js was not found'
      : `URL = "${esc(String(cfg.SUPABASE_URL || ''))}", key starts with "${esc(String(cfg.SUPABASE_ANON_KEY || '').slice(0, 14))}…"`;
    $('#boot').innerHTML = `
      <div class="card" style="max-width:620px;text-align:left">
        <h3 style="margin-bottom:10px"><sl-icon name="exclamation-triangle"></sl-icon> Setup needed</h3>
        <ol style="margin:0 0 12px;padding-left:20px;line-height:1.55">${(e.problems || [e.message]).map((p) => `<li>${esc(p)}</li>`).join('')}</ol>
        <p class="small muted" style="margin:0 0 6px">What this page loaded: ${loaded}</p>
        <p class="small muted" style="margin:0">Already fixed it on GitHub? GitHub Pages can take up to 10 minutes to publish. Then press Ctrl+Shift+R (Cmd+Shift+R on a Mac) to reload without the old cached copy.</p>
      </div>`;
    return;
  }
  wireAuth();
  wireApp();
  const session = await db.getSession();
  await handleSession(session);
  db.onAuthChange(async (s) => {
    if ((s?.user?.id || null) !== (state.session?.user?.id || null)) await handleSession(s);
  });
}

function show(id) {
  for (const v of ['boot', 'auth-view', 'noaccess-view', 'app-view']) $('#' + v).hidden = v !== id;
}

async function handleSession(session) {
  state.session = session;
  if (!session) { show('auth-view'); return; }
  state.email = (session.user.email || '').toLowerCase();
  show('boot');
  try {
    state.role = await db.myRole(state.email);
  } catch (e) {
    state.role = null;
  }
  if (!state.role) {
    $('#noaccess-email').textContent = state.email;
    show('noaccess-view');
    return;
  }
  document.body.classList.remove('role-admin', 'role-editor', 'role-viewer');
  document.body.classList.add('role-' + state.role);
  $('#me-email').textContent = state.email;
  $('#me-role').textContent = state.role;
  $('#me-avatar').textContent = state.email.slice(0, 1).toUpperCase();
  await reload();
  show('app-view');
  navigate((location.hash || '#overview').slice(1));
}

function wireAuth() {
  let mode = 'signin';
  const setMode = (m) => {
    mode = m;
    $('#auth-title').textContent = m === 'signin' ? 'Sign in' : 'Create your account';
    $('#auth-sub').textContent = m === 'signin'
      ? 'Use your work email. Only people your admin has added can see the data.'
      : 'Use the email your admin added. Pick a password of at least 8 characters.';
    $('#auth-password2').hidden = m === 'signin';
    $('#auth-submit').textContent = m === 'signin' ? 'Sign in' : 'Create account';
    $('#auth-switch-text').textContent = m === 'signin' ? 'First time here?' : 'Already have an account?';
    $('#auth-switch').textContent = m === 'signin' ? 'Create your account' : 'Sign in';
    $('#auth-error').open = false;
  };
  $('#auth-switch').addEventListener('click', (e) => { e.preventDefault(); setMode(mode === 'signin' ? 'signup' : 'signin'); });
  const fail = (msg) => { $('#auth-error span').textContent = msg; $('#auth-error').open = true; };
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#auth-error').open = false;
    const email = val($('#auth-email')).trim();
    const pw = val($('#auth-password'));
    if (!email || !pw) return fail('Enter your email and password.');
    const btn = $('#auth-submit');
    btn.loading = true;
    try {
      if (mode === 'signup') {
        if (pw.length < 8) throw new Error('Use at least 8 characters for the password.');
        if (pw !== val($('#auth-password2'))) throw new Error("The two passwords don't match.");
        const res = await db.signUp(email, pw);
        if (!res.session) {
          setMode('signin');
          toast('Account created. If your admin turned on email confirmation, check your inbox first, then sign in.', 'success', 8000);
        }
      } else {
        await db.signIn(email, pw);
      }
    } catch (err) {
      fail(/invalid login/i.test(err.message) ? 'Wrong email or password.' : err.message);
    } finally {
      btn.loading = false;
    }
  });
  $('#noaccess-signout').addEventListener('click', () => db.signOut());
}

// ============================== data =======================================
async function reload() {
  const d = await db.loadEverything();
  Object.assign(state, { requests: d.requests, lcs: d.lcs, overrides: d.overrides, uploads: d.uploads, users: d.users });
  state.settings = mergeSettings(d.settings);
  enrich();
  renderChrome();
}

function mergeSettings(saved) {
  const s = structuredClone(DEFAULT_SETTINGS);
  if (!saved) return s;
  return {
    ...s, ...saved,
    groups: { ...s.groups, ...(saved.groups || {}) },
    statusRules: { ...s.statusRules, ...(saved.statusRules || {}) },
    sheetNames: { ...s.sheetNames, ...(saved.sheetNames || {}) },
    banks: saved.banks || [],
  };
}

function enrich() {
  const S = state.settings;
  const lcByKey = new Map(state.lcs.filter((l) => l.row_key).map((l) => [l.row_key, l]));
  const ovByKey = new Map(state.overrides.map((o) => [o.row_key, o]));
  state.rows = state.requests.map((r) => {
    const lc = lcByKey.get(r.row_key) || null;
    const ov = ovByKey.get(r.row_key) || null;
    return {
      ...r, lc, override: ov,
      group: classifyItem(r.item_description, S.groups),
      status: deriveStatus(r, { lc, override: ov?.status_override, rules: S.statusRules }),
    };
  });
  state.byKey = new Map(state.rows.map((r) => [r.row_key, r]));
  state.lcRows = [
    ...state.rows.filter((r) => r.payment_type === 'LC').map((r) => lcRowFrom(r, r.lc)),
    ...state.lcs.filter((l) => !l.row_key || !state.byKey.has(l.row_key)).map((l) => lcRowFrom(null, l)),
  ];
  const banks = new Set([...(S.banks || []), ...state.lcs.map((l) => l.bank).filter(Boolean)]);
  $('#bank-list').innerHTML = [...banks].sort().map((b) => `<option value="${esc(b)}">`).join('');
}

function lcRowFrom(r, l) {
  l = l || {};
  const termsDays = r ? parseUsanceDays(r.payment_terms) : null;
  const usance = l.usance_days ?? termsDays;
  const { basis, due } = lcDue({ bl_date: l.bl_date, trigger_date: l.trigger_date, usance_days: usance });
  const days = due ? daysBetween(todayISO(), due) : null;
  const status = r ? r.status : (l.lc_number || l.lc_issue_date ? 'Issued' : 'Pending');
  const dueState = l.settled ? 'settled' : !due ? 'none' : days < 0 ? 'overdue' : days <= 30 ? 'soon' : 'ok';
  return {
    key: r?.row_key || 'manual:' + l.id,
    row_key: r?.row_key || null,
    manual: !r,
    lc: l.id ? l : null,
    vendor_name: r?.vendor_name ?? l.vendor_name,
    po_number: r?.po_number ?? l.po_number,
    item_description: r?.item_description || '',
    group: r ? r.group : l.item_group || 'other',
    entity: r?.entity || null,
    invoice_no: r?.invoice_no || null,
    payment_terms: r?.payment_terms || null,
    currency: l.currency || r?.currency || null,
    fx_amount: l.lc_amount ?? r?.fx_amount ?? null,
    inr_amount: l.inr_amount ?? r?.amount_requested ?? r?.inr_amount ?? null,
    lc_number: l.lc_number || null,
    bank: l.bank || null,
    lc_issue_date: l.lc_issue_date || null,
    bl_date: l.bl_date || null,
    trigger_date: l.trigger_date || null,
    usance_days: usance ?? null,
    terms_days: termsDays,
    due, basis, days, dueState,
    settled: !!l.settled,
    status,
    remarks: l.remarks || null,
  };
}

function entityOptions() {
  const ents = [...new Set(state.rows.map((r) => r.entity).filter(Boolean))].sort();
  return `<sl-option value="ALL">All entities</sl-option>` + ents.map((e) => `<sl-option value="${esc(encOpt(e))}">${esc(e)}</sl-option>`).join('');
}

function renderChrome() {
  for (const id of ['#ov-entity', '#grp-entity']) {
    const el = $(id);
    const keep = val(el) || 'ALL';
    el.innerHTML = entityOptions();
    el.value = keep;
  }
  const last = state.uploads.find((u) => u.status === 'done');
  $('#last-upload').innerHTML = last
    ? `<sl-icon name="clock-history"></sl-icon> Last upload ${esc(fmtDateTime(last.uploaded_at))} by ${esc(last.uploaded_by || '—')}`
    : 'No uploads yet';
}

// ============================== navigation =================================
const TITLES = {
  overview: ['Overview', 'Advances and LCs: requested, issued and pending'],
  groups: ['Cells & Containers', 'Vendor-wise view of advances and LCs'],
  lc: ['LC Tracker', 'Enter BL or trigger dates to see when each LC falls due, and with which bank'],
  requests: ['All Requests', 'Every payment line from every upload'],
  uploads: ['Upload & History', 'Add the latest payment tracker. Rows update in place.'],
  settings: ['Settings', 'Access, status rules and grouping'],
};

function navigate(view) {
  if (!TITLES[view]) view = 'overview';
  state.view = view;
  if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
  $$('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => (v.hidden = v.id !== 'view-' + view));
  $('#page-title').textContent = TITLES[view][0];
  $('#page-sub').textContent = TITLES[view][1];
  renderView();
}

function renderView() {
  const fn = { overview: renderOverview, groups: renderGroups, lc: renderLc, requests: renderRequests, uploads: renderUploads, settings: renderSettings }[state.view];
  try { fn(); } catch (e) { console.error(e); toast('Something went wrong drawing this page: ' + e.message, 'danger'); }
}

function wireApp() {
  $$('#nav button').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.view)));
  window.addEventListener('hashchange', () => navigate(location.hash.slice(1)));
  $('#signout').addEventListener('click', () => db.signOut());
  $('#currency').addEventListener('sl-change', (e) => { state.cur = e.target.value; renderView(); });
  $('#refresh').addEventListener('click', async () => {
    try { await reload(); renderView(); toast('Data reloaded', 'success', 2000); } catch (e) { toast(e.message, 'danger'); }
  });
  for (const id of ['#ov-entity', '#ov-group']) $(id).addEventListener('sl-change', renderOverview);
  for (const id of ['#grp-pick', '#grp-entity']) $(id).addEventListener('sl-change', renderGroups);
  $('#grp-export').addEventListener('click', exportGroups);
  for (const id of ['#lc-filter', '#lc-group']) $(id).addEventListener('sl-change', renderLc);
  $('#lc-search').addEventListener('sl-input', () => state.grids['lc-grid']?.setGridOption('quickFilterText', val($('#lc-search'))));
  $('#lc-add').addEventListener('click', () => openLcForm(null));
  $('#lc-export').addEventListener('click', exportLc);
  $('#lc-mark-issued').addEventListener('click', markSelectedIssued);
  for (const id of ['#calc-bl', '#calc-trigger', '#calc-usance']) $(id).addEventListener('sl-input', renderCalc);
  $('#calc-bank').addEventListener('input', renderCalc);
  for (const id of ['#rq-type', '#rq-status', '#rq-group']) $(id).addEventListener('sl-change', renderRequests);
  $('#rq-search').addEventListener('sl-input', () => state.grids['rq-grid']?.setGridOption('quickFilterText', val($('#rq-search'))));
  $('#rq-export').addEventListener('click', exportRequests);
  wireUpload();
  wireSettings();
}

// ============================== OVERVIEW ===================================
function scoped({ entity = 'ALL', group = 'ALL' } = {}) {
  return state.rows.filter((r) => (r.payment_type === 'Advance' || r.payment_type === 'LC')
    && (entity === 'ALL' || r.entity === entity) && (group === 'ALL' || r.group === group));
}

function sumBy(rows) {
  const out = { Requested: { n: 0, v: 0 }, Issued: { n: 0, v: 0 }, Pending: { n: 0, v: 0 }, 'On Hold': { n: 0, v: 0 } };
  for (const r of rows) {
    const a = amt(r);
    out.Requested.n++; out.Requested.v += a;
    out[r.status].n++; out[r.status].v += a;
  }
  return out;
}

function kpiCard(type, rows) {
  const s = sumBy(rows);
  const t = s.Requested.v || 1;
  const title = type === 'Advance' ? 'Advances' : 'Letters of Credit';
  const icon = type === 'Advance' ? 'cash-coin' : 'bank';
  const cell = (k) => `
    <div class="kpi-cell" data-type="${type}" data-status="${k}" title="${esc(fmtFull(s[k].v))}">
      <div class="label">${statusChip(k)}</div>
      <div class="value num">${fmtShort(s[k].v)}</div>
      <div class="count">${s[k].n} line${s[k].n === 1 ? '' : 's'}</div>
    </div>`;
  return `
  <div class="card kpi-card">
    <div class="kpi-top">
      <div class="kpi-title"><span class="ico"><sl-icon name="${icon}"></sl-icon></span>${title}</div>
      <div class="kpi-req"><div class="label">Requested</div><div class="value num" title="${esc(fmtFull(s.Requested.v))}">${fmtShort(s.Requested.v)}</div><div class="count">${s.Requested.n} lines</div></div>
    </div>
    <div class="bar" role="img" aria-label="Issued ${Math.round((s.Issued.v / t) * 100)}%, pending ${Math.round((s.Pending.v / t) * 100)}%">
      ${['Issued', 'Pending', 'On Hold'].map((k) => (s[k].v > 0 ? `<span style="width:${(s[k].v / t) * 100}%;background:${COLORS[k]}"></span>` : '')).join('')}
    </div>
    <div class="kpi-split">${cell('Issued')}${cell('Pending')}${cell('On Hold')}</div>
  </div>`;
}

function renderOverview() {
  const entity = decOpt(val($('#ov-entity')) || 'ALL');
  const group = val($('#ov-group')) || 'ALL';
  const rows = scoped({ entity, group });
  $('#ov-kpis').innerHTML = kpiCard('Advance', rows.filter((r) => r.payment_type === 'Advance')) + kpiCard('LC', rows.filter((r) => r.payment_type === 'LC'));
  $$('#ov-kpis .kpi-cell').forEach((c) => c.addEventListener('click', () => {
    $('#rq-type').value = c.dataset.type;
    $('#rq-status').value = toOpt(c.dataset.status);
    $('#rq-group').value = group;
    navigate('requests');
  }));

  // chart: cells vs containers
  const base = scoped({ entity });
  const cats = [['cells', 'Advance'], ['cells', 'LC'], ['containers', 'Advance'], ['containers', 'LC']];
  const labels = cats.map(([g, t]) => `${GROUP_LABEL[g]} · ${t === 'LC' ? 'LC' : 'Advance'}`);
  const series = ['Issued', 'Pending', 'On Hold'].map((st) => ({
    name: st,
    data: cats.map(([g, t]) => base.filter((r) => r.group === g && r.payment_type === t && r.status === st).reduce((a, r) => a + amt(r), 0)),
  }));
  mountChart('ov-chart-groups', {
    ...barChartBase({ horizontal: true, height: 300 }),
    series, colors: series.map((s) => COLORS[s.name]),
    xaxis: { categories: labels, labels: { formatter: (v) => fmtAxis(v) }, tickAmount: 4 },
    yaxis: { labels: { style: { fontSize: '12px', colors: '#191919' } } },
  });
  $('#ov-legend-groups').innerHTML = legendHTML(Object.entries(COLORS));

  // LC dues
  const dues = state.lcRows
    .filter((r) => r.due && !r.settled && r.days <= 90 && (entity === 'ALL' || r.entity === entity) && (group === 'ALL' || r.group === group))
    .sort((a, b) => a.due.localeCompare(b.due)).slice(0, 8);
  $('#ov-lc-due').innerHTML = dues.length
    ? dues.map((r) => `
      <div class="list-row" data-key="${esc(r.key)}">
        <div class="t">${esc(r.vendor_name || '—')}</div>
        <div class="r">${fmtShort(lcAmt(r))}</div>
        <div class="s">${fmtDate(r.due)} · ${esc(r.bank || 'Bank not set')} · ${r.lc_number ? 'LC ' + esc(r.lc_number) : 'PO ' + esc(r.po_number || '—')}</div>
        <div>${dueChip(r)}</div>
      </div>`).join('')
    : `<div class="empty">No LC due dates in the next 90 days.<br><span class="small">Add BL or trigger dates in the LC Tracker to see them here.</span></div>`;
  $$('#ov-lc-due .list-row').forEach((el) => el.addEventListener('click', () => openLcForm(state.lcRows.find((r) => r.key === el.dataset.key))));

  // largest pending
  const pend = rows.filter((r) => r.status === 'Pending').sort((a, b) => amt(b) - amt(a)).slice(0, 8);
  $('#ov-pending').innerHTML = pend.length
    ? pend.map((r) => `
      <div class="list-row" data-key="${esc(r.row_key)}">
        <div class="t">${esc(r.vendor_name || '—')}</div>
        <div class="r">${fmtShort(amt(r))}</div>
        <div class="s">${r.payment_type} · PO ${esc(r.po_number || '—')} · ${esc(r.item_description || '')}</div>
        <div>${statusChip(r.status)}</div>
      </div>`).join('')
    : `<div class="empty">Nothing pending. Nice.</div>`;
  $$('#ov-pending .list-row').forEach((el) => el.addEventListener('click', () => openRequest(el.dataset.key)));
}

// ============================== CELLS & CONTAINERS =========================
function vendorAgg(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = r.vendor_name || '(no vendor)';
    if (!m.has(k)) m.set(k, { vendor: k, pos: new Set(), advReq: 0, advIss: 0, advPen: 0, lcReq: 0, lcIss: 0, lcPen: 0, hold: 0, lines: 0 });
    const v = m.get(k);
    const a = amt(r);
    v.pos.add(r.po_number); v.lines++;
    const p = r.payment_type === 'LC' ? 'lc' : 'adv';
    v[p + 'Req'] += a;
    if (r.status === 'Issued') v[p + 'Iss'] += a;
    else if (r.status === 'Pending') v[p + 'Pen'] += a;
    else v.hold += a;
  }
  return [...m.values()].map((v) => ({ ...v, poCount: v.pos.size, totalPen: v.advPen + v.lcPen }));
}

function groupRows() {
  const group = val($('#grp-pick')) || 'cells';
  const entity = decOpt(val($('#grp-entity')) || 'ALL');
  return { group, rows: scoped({ entity, group }) };
}

function renderGroups() {
  const { group, rows } = groupRows();
  const adv = sumBy(rows.filter((r) => r.payment_type === 'Advance'));
  const lc = sumBy(rows.filter((r) => r.payment_type === 'LC'));
  const stat = (label, s, k, sep = '') => `
    <div class="stat ${sep}"><div class="label">${k === 'Requested' ? '' : `<span class="dot ${k === 'Issued' ? 'issued' : 'pending'}"></span>`}${label}</div>
    <div class="value num" title="${esc(fmtFull(s[k].v))}">${fmtShort(s[k].v)}</div><div class="count">${s[k].n} lines</div></div>`;
  $('#grp-stats').innerHTML = stat('Advance requested', adv, 'Requested') + stat('Advance issued', adv, 'Issued') + stat('Advance pending', adv, 'Pending')
    + stat('LC requested', lc, 'Requested', 'sep') + stat('LC issued', lc, 'Issued') + stat('LC pending', lc, 'Pending');
  $('#grp-table-title').textContent = `${GROUP_LABEL[group]} · vendor-wise`;

  const data = vendorAgg(rows).sort((a, b) => (b.advReq + b.lcReq) - (a.advReq + a.lcReq));
  const tot = data.reduce((t, v) => {
    for (const k of ['advReq', 'advIss', 'advPen', 'lcReq', 'lcIss', 'lcPen', 'hold', 'totalPen', 'poCount', 'lines']) t[k] += v[k];
    return t;
  }, { vendor: `Total · ${data.length} vendors`, advReq: 0, advIss: 0, advPen: 0, lcReq: 0, lcIss: 0, lcPen: 0, hold: 0, totalPen: 0, poCount: 0, lines: 0 });

  mountGrid('grp-grid', {
    columnDefs: [
      { field: 'vendor', headerName: 'Vendor', pinned: 'left', width: 300, cellClass: 'link', tooltipField: 'vendor' },
      { field: 'poCount', headerName: 'POs', width: 80, type: 'rightAligned' },
      { headerName: 'Advance', children: [numCol('advReq', 'Requested'), numCol('advIss', 'Issued'), numCol('advPen', 'Pending')] },
      { headerName: 'Letter of Credit', children: [numCol('lcReq', 'Requested'), numCol('lcIss', 'Issued'), numCol('lcPen', 'Pending')] },
      numCol('hold', 'On hold', { width: 120 }),
      numCol('totalPen', 'Total pending', { cellStyle: { fontWeight: 600 } }),
    ],
    rowData: data,
    pinnedBottomRowData: [tot],
    onRowClicked: (e) => { if (!e.rowPinned) openVendor(e.data.vendor, group); },
  });

  const top = data.slice(0, 12);
  const series = [
    { name: 'Issued', data: top.map((v) => v.advIss + v.lcIss) },
    { name: 'Pending', data: top.map((v) => v.advPen + v.lcPen) },
    { name: 'On Hold', data: top.map((v) => v.hold) },
  ];
  mountChart('grp-chart', {
    ...barChartBase({ horizontal: true, height: Math.max(220, top.length * 42 + 60) }),
    series, colors: series.map((s) => COLORS[s.name]),
    xaxis: { categories: top.map((v) => (v.vendor.length > 34 ? v.vendor.slice(0, 33) + '…' : v.vendor)), labels: { formatter: (v) => fmtAxis(v) }, tickAmount: 4 },
    yaxis: { labels: { maxWidth: 240, style: { fontSize: '12px', colors: '#191919' } } },
  });
  $('#grp-legend').innerHTML = legendHTML(Object.entries(COLORS)) + (data.length > 12 ? `<span class="muted">Top 12 of ${data.length} vendors. The table has all of them.</span>` : '');
}

function exportGroups() {
  const { group, rows } = groupRows();
  const cur = state.cur;
  const data = vendorAgg(rows).map((v) => ({
    Vendor: v.vendor, POs: v.poCount,
    [`Advance requested (${cur})`]: Math.round(v.advReq), [`Advance issued (${cur})`]: Math.round(v.advIss), [`Advance pending (${cur})`]: Math.round(v.advPen),
    [`LC requested (${cur})`]: Math.round(v.lcReq), [`LC issued (${cur})`]: Math.round(v.lcIss), [`LC pending (${cur})`]: Math.round(v.lcPen),
    [`On hold (${cur})`]: Math.round(v.hold),
  }));
  exportXlsx(`${GROUP_LABEL[group]}_vendor_wise_${todayISO()}.xlsx`, data);
}

function openVendor(vendor, group) {
  const lines = scoped({ group }).filter((r) => (r.vendor_name || '(no vendor)') === vendor)
    .sort((a, b) => String(b.requested_date || '').localeCompare(String(a.requested_date || '')));
  openDrawer(`${esc(vendor)} <span class="muted small">· ${GROUP_LABEL[group]}</span>`, `<div id="vendor-grid" class="ag-theme-quartz" style="height:calc(100vh - 140px)"></div>`, '');
  state.grids['vendor-grid']?.destroy();
  delete state.grids['vendor-grid'];
  mountGrid('vendor-grid', {
    columnDefs: [
      { field: 'status', headerName: 'Status', width: 120, cellRenderer: (p) => statusChip(p.value) },
      { field: 'payment_type', headerName: 'Type', width: 95 },
      { field: 'po_number', headerName: 'PO', width: 110 },
      { field: 'invoice_no', headerName: 'Invoice / PI', width: 170 },
      dateCol('requested_date', 'Requested'),
      { colId: 'amt', headerName: `Amount (${state.cur})`, type: 'rightAligned', width: 150, valueGetter: (p) => amt(p.data), valueFormatter: (p) => fmtFull(p.value) },
    ],
    rowData: lines,
    onRowClicked: (e) => openRequest(e.data.row_key),
  });
}

// ============================== LC TRACKER =================================
function lcFiltered() {
  const f = val($('#lc-filter')) || 'all';
  const g = val($('#lc-group')) || 'ALL';
  return state.lcRows.filter((r) => {
    if (g !== 'ALL' && r.group !== g) return false;
    switch (f) {
      case 'awaiting': return r.status !== 'Issued' && !r.settled;
      case 'nodates': return !r.due && !r.settled;
      case 'due30': return r.dueState === 'soon';
      case 'overdue': return r.dueState === 'overdue';
      case 'settled': return r.settled;
      default: return true;
    }
  });
}

function bankColors(banks) {
  const named = banks.filter((b) => b !== 'Bank not set' && b !== 'Other banks').sort();
  const map = {};
  named.forEach((b, i) => (map[b] = SERIES[i % SERIES.length]));
  map['Other banks'] = '#9ca3af';
  map['Bank not set'] = '#c2c2c2';
  return map;
}

function renderLc() {
  renderCalc();
  const g = val($('#lc-group')) || 'ALL';
  const open = state.lcRows.filter((r) => r.due && !r.settled && (g === 'ALL' || r.group === g));
  const today = todayISO();
  const thisMonth = today.slice(0, 7);

  // bank totals -> keep 7 biggest, fold the rest into "Other banks"
  const bankTot = {};
  for (const r of open) { const b = r.bank || 'Bank not set'; bankTot[b] = (bankTot[b] || 0) + lcAmt(r); }
  const named = Object.keys(bankTot).filter((b) => b !== 'Bank not set').sort((a, b) => bankTot[b] - bankTot[a]);
  const keep = new Set(named.slice(0, 7));
  const bankOf = (r) => (!r.bank ? 'Bank not set' : keep.has(r.bank) ? r.bank : 'Other banks');
  const banks = [...[...keep].sort(), ...(named.length > 7 ? ['Other banks'] : []), ...(bankTot['Bank not set'] !== undefined ? ['Bank not set'] : [])];
  const colors = bankColors(banks);

  const bucket = (r) => (r.due < today ? 'overdue' : r.due.slice(0, 7));
  const months = [...new Set(open.map(bucket))].sort((a, b) => (a === 'overdue' ? -1 : b === 'overdue' ? 1 : a.localeCompare(b)));
  const cell = {};
  for (const r of open) {
    const k = bucket(r) + '|' + bankOf(r);
    cell[k] = (cell[k] || 0) + lcAmt(r);
  }
  const mLabel = (m) => (m === 'overdue' ? 'Overdue' : monthLabel(m) + (m === thisMonth ? ' (this month)' : ''));

  if (!open.length) {
    state.charts['lc-chart']?.destroy(); delete state.charts['lc-chart'];
    $('#lc-chart').innerHTML = `<div class="empty">No due dates yet.<br><span class="small">Open an LC below and enter its BL date or trigger date. Usance days come from the payment terms automatically.</span></div>`;
    $('#lc-legend').innerHTML = '';
    $('#lc-pivot').innerHTML = `<div class="empty">Nothing to show yet.</div>`;
  } else {
    const series = banks.map((b) => ({ name: b, data: months.map((m) => cell[m + '|' + b] || 0) }));
    mountChart('lc-chart', {
      ...barChartBase({ height: 300 }),
      series, colors: banks.map((b) => colors[b]),
      xaxis: { categories: months.map((m) => (m === 'overdue' ? 'Overdue' : monthLabel(m))), labels: { style: { fontSize: '12px' } } },
      yaxis: { labels: { formatter: (v) => fmtAxis(v) }, tickAmount: 4 },
    });
    $('#lc-legend').innerHTML = legendHTML(banks.map((b) => [b, colors[b]]));

    const allBanks = [...new Set(open.map((r) => r.bank || 'Bank not set'))].sort((a, b) => (a === 'Bank not set') - (b === 'Bank not set') || a.localeCompare(b));
    const full = {};
    for (const r of open) { const k = bucket(r) + '|' + (r.bank || 'Bank not set'); full[k] = (full[k] || 0) + lcAmt(r); }
    const colTot = Object.fromEntries(allBanks.map((b) => [b, months.reduce((a, m) => a + (full[m + '|' + b] || 0), 0)]));
    $('#lc-pivot').innerHTML = `
      <table class="pivot">
        <thead><tr><th>Due month</th>${allBanks.map((b) => `<th>${esc(b)}</th>`).join('')}<th>Total</th></tr></thead>
        <tbody>
          ${months.map((m) => {
            const tot = allBanks.reduce((a, b) => a + (full[m + '|' + b] || 0), 0);
            return `<tr class="${m === 'overdue' ? 'overdue' : ''}"><td>${esc(mLabel(m))}</td>${allBanks.map((b) => { const v = full[m + '|' + b] || 0; return `<td class="${v ? '' : 'zero'}">${v ? fmtFull(v) : '—'}</td>`; }).join('')}<td><b>${fmtFull(tot)}</b></td></tr>`;
          }).join('')}
          <tr class="total"><td>Total</td>${allBanks.map((b) => `<td>${fmtFull(colTot[b])}</td>`).join('')}<td>${fmtFull(Object.values(colTot).reduce((a, b) => a + b, 0))}</td></tr>
        </tbody>
      </table>
      ${state.cur === 'USD' ? '<p class="muted small pad">USD view counts USD-priced lines only.</p>' : ''}`;
  }

  const grid = mountGrid('lc-grid', {
    columnDefs: [
      { field: 'vendor_name', headerName: 'Vendor', pinned: 'left', width: 250, cellClass: 'link', tooltipField: 'vendor_name' },
      { field: 'po_number', headerName: 'PO', width: 110 },
      { field: 'group', headerName: 'Item', width: 135, valueFormatter: (p) => GROUP_LABEL[p.value] || p.value },
      { field: 'status', headerName: 'LC status', width: 120, cellRenderer: (p) => statusChip(p.value) },
      { field: 'lc_number', headerName: 'LC no.', width: 130 },
      { field: 'bank', headerName: 'Bank', width: 140 },
      dateCol('bl_date', 'BL date'),
      dateCol('trigger_date', 'Trigger date'),
      { field: 'usance_days', headerName: 'Usance', width: 95, type: 'rightAligned', valueFormatter: (p) => (p.value ? p.value + ' d' : '') },
      dateCol('due', 'Due date', { cellStyle: { fontWeight: 600 } }),
      { colId: 'month', headerName: 'Due month', width: 120, valueGetter: (p) => (p.data.due ? p.data.due.slice(0, 7) : null), valueFormatter: (p) => (p.value ? monthLabel(p.value) : '') },
      { field: 'days', headerName: 'When', width: 140, cellRenderer: (p) => dueChip(p.data), comparator: (a, b) => (a ?? 1e9) - (b ?? 1e9) },
      { colId: 'fx', headerName: 'LC amount', type: 'rightAligned', width: 150, valueGetter: (p) => p.data.fx_amount, valueFormatter: (p) => (p.value ? `${p.data.currency || ''} ${Math.round(p.value).toLocaleString('en-US')}` : '') },
      { colId: 'inr', headerName: 'INR', type: 'rightAligned', width: 150, valueGetter: (p) => p.data.inr_amount, valueFormatter: (p) => fmtFull(p.value, 'INR') },
      { field: 'invoice_no', headerName: 'Invoice / PI', width: 170 },
      { field: 'payment_terms', headerName: 'Payment terms', width: 300, tooltipField: 'payment_terms' },
    ],
    rowData: lcFiltered(),
    getRowId: (p) => p.data.key,
    selectionColumnDef: { pinned: 'left', width: 48, maxWidth: 48, minWidth: 48 },
    rowSelection: { mode: 'multiRow', checkboxes: canEdit(), headerCheckbox: canEdit(), enableClickSelection: false, isRowSelectable: (n) => !n.data.manual && n.data.status !== 'Issued' },
    onRowClicked: (e) => {
      if (e.event?.target?.closest?.('.ag-selection-checkbox, .ag-checkbox-input')) return;
      openLcForm(e.data);
    },
    onSelectionChanged: (e) => { $('#lc-mark-issued').disabled = e.api.getSelectedRows().length === 0; },
  });
  grid.setGridOption('quickFilterText', val($('#lc-search')));
}

function renderCalc() {
  const bl = nz(val($('#calc-bl')));
  const trig = nz(val($('#calc-trigger')));
  const us = Number(val($('#calc-usance'))) || null;
  const bank = $('#calc-bank').value.trim();
  const { basis, base, due } = lcDue({ bl_date: bl, trigger_date: trig, usance_days: us });
  if (!due) {
    $('#calc-result').innerHTML = `<div class="muted">Enter a BL date or trigger date, and the usance days. The due date appears here.</div>`;
    return;
  }
  const days = daysBetween(todayISO(), due);
  const wd = weekday(due);
  const weekend = wd === 'Saturday' || wd === 'Sunday';
  $('#calc-result').innerHTML = `
    <div class="muted small">LC due on</div>
    <div class="big">${fmtDate(due)}</div>
    <div class="meta">
      <span>Month</span><span><b>${monthLabel(due.slice(0, 7))}</b></span>
      <span>Day</span><span>${wd}${weekend ? ' <span class="due soon">Weekend</span>' : ''}</span>
      <span>Bank</span><span>${esc(bank || '—')}</span>
      <span>Counted from</span><span>${basis} ${fmtDate(base)} + ${us} days</span>
      <span>From today</span><span>${days < 0 ? `<b style="color:#a11d1e">${Math.abs(days)} days overdue</b>` : days === 0 ? '<b>Due today</b>' : `${days} days to go`}</span>
    </div>
    ${weekend ? '<p class="small muted" style="margin:10px 0 0">Falls on a weekend. Check with the bank whether it moves to the next working day.</p>' : ''}`;
}

function openLcForm(row) {
  const manual = !row || row.manual;
  const l = row?.lc || {};
  const ro = !canEdit();
  const dis = ro ? 'disabled' : '';
  const v = (x) => esc(x ?? '');
  const title = row ? esc(row.vendor_name || 'LC') : 'Add an LC by hand';
  const info = row && !manual ? `
    <dl class="kv">
      <dt>PO</dt><dd>${v(row.po_number)}</dd>
      <dt>Invoice / PI</dt><dd>${v(row.invoice_no)}</dd>
      <dt>Item</dt><dd>${v(row.item_description)}</dd>
      <dt>LC amount</dt><dd>${row.fx_amount ? `${v(row.currency)} ${Math.round(row.fx_amount).toLocaleString('en-US')} · ` : ''}${fmtFull(row.inr_amount, 'INR')}</dd>
      <dt>Payment terms</dt><dd>${v(row.payment_terms)}</dd>
      <dt>Status</dt><dd>${statusChip(row.status)}</dd>
    </dl>` : '';
  const manualFields = manual ? `
      <sl-input id="f-vendor" label="Vendor" value="${v(row?.vendor_name)}" class="full" ${dis} required></sl-input>
      <sl-input id="f-po" label="PO number" value="${v(row?.po_number)}" ${dis}></sl-input>
      <sl-select id="f-group" label="Item group" value="${v(row?.group || 'cells')}" ${dis}>
        <sl-option value="cells">Cells</sl-option><sl-option value="containers">Containers</sl-option><sl-option value="other">Everything else</sl-option>
      </sl-select>
      <sl-select id="f-currency" label="Currency" value="${v(row?.currency || 'USD')}" ${dis}>
        <sl-option value="USD">USD</sl-option><sl-option value="CNY">CNY</sl-option><sl-option value="EUR">EUR</sl-option><sl-option value="INR">INR</sl-option>
      </sl-select>
      <sl-input id="f-amount" type="number" label="LC amount" value="${v(row?.fx_amount)}" ${dis}></sl-input>
      <sl-input id="f-inr" type="number" label="INR equivalent" value="${v(row?.inr_amount)}" class="full" ${dis}></sl-input>` : '';
  const body = `
    ${info}
    <h4 class="drawer-section">LC details</h4>
    <div class="form-grid">
      ${manualFields}
      <sl-input id="f-lcno" label="LC number" value="${v(l.lc_number)}" ${dis}></sl-input>
      <label class="field"><span class="field-label">Bank</span><input id="f-bank" class="native-input" list="bank-list" value="${v(l.bank)}" placeholder="Issuing bank" ${dis} /></label>
      <sl-input id="f-issue" type="date" label="LC issue date" value="${v(l.lc_issue_date)}" ${dis}></sl-input>
      <sl-input id="f-usance" type="number" label="Usance (days)" value="${v(row?.usance_days)}" ${dis}
        help-text="${row?.terms_days ? `From payment terms: ${row.terms_days} days` : 'Not found in payment terms'}"></sl-input>
      <sl-input id="f-bl" type="date" label="BL date" value="${v(l.bl_date)}" ${dis}></sl-input>
      <sl-input id="f-trigger" type="date" label="Trigger date" value="${v(l.trigger_date)}" ${dis} help-text="If filled, this wins over BL date"></sl-input>
      <div class="full due-box" id="f-due"></div>
      <sl-switch id="f-settled" ${l.settled ? 'checked' : ''} ${dis}>LC paid / settled</sl-switch>
      <sl-input id="f-settled-date" type="date" label="Settled on" value="${v(l.settled_date)}" ${dis}></sl-input>
      <sl-textarea id="f-remarks" label="Remarks" rows="2" class="full" value="${v(l.remarks)}" ${dis}></sl-textarea>
    </div>
    ${l.updated_by ? `<p class="muted small">Last edited by ${esc(l.updated_by)} on ${fmtDateTime(l.updated_at)}</p>` : ''}`;
  const footer = ro ? `<span class="muted small">View only. Ask an admin for editor access to change LCs.</span>` : `
    ${l.id ? `<sl-button id="f-delete" variant="danger" outline>${manual ? 'Delete LC' : 'Clear LC details'}</sl-button>` : ''}
    <span class="spacer"></span>
    <sl-button id="f-cancel">Cancel</sl-button>
    <sl-button id="f-save" variant="primary">Save</sl-button>`;
  openDrawer(title, body, footer);

  const refreshDue = () => {
    const { basis, base, due } = lcDue({ bl_date: nz(val($('#f-bl'))), trigger_date: nz(val($('#f-trigger'))), usance_days: Number(val($('#f-usance'))) || null });
    $('#f-due').innerHTML = due
      ? `<div><div class="muted small">Due date</div><div class="big">${fmtDate(due)}</div><div class="muted small">${basis} ${fmtDate(base)} + ${val($('#f-usance'))} days · ${weekday(due)}</div></div>
         <div style="text-align:right"><div class="muted small">Month</div><div><b>${monthLabel(due.slice(0, 7))}</b></div><div class="muted small">${esc($('#f-bank').value || 'Bank not set')}</div></div>`
      : `<span class="muted">Enter a BL date or trigger date, plus usance days, to see the due date.</span>`;
  };
  setTimeout(refreshDue, 0);
  for (const id of ['#f-bl', '#f-trigger', '#f-usance']) $(id)?.addEventListener('sl-input', refreshDue);
  $('#f-bank')?.addEventListener('input', refreshDue);
  $('#f-cancel')?.addEventListener('click', closeDrawer);

  $('#f-save')?.addEventListener('click', async () => {
    const btn = $('#f-save');
    const rec = {
      id: l.id || uuid(),
      row_key: manual ? null : row.row_key,
      lc_number: nz(val($('#f-lcno')).trim()),
      bank: nz($('#f-bank').value.trim()),
      lc_issue_date: nz(val($('#f-issue'))),
      bl_date: nz(val($('#f-bl'))),
      trigger_date: nz(val($('#f-trigger'))),
      usance_days: val($('#f-usance')) === '' ? null : Math.round(Number(val($('#f-usance')))),
      settled: !!$('#f-settled').checked,
      settled_date: nz(val($('#f-settled-date'))),
      remarks: nz(val($('#f-remarks')).trim()),
    };
    if (manual) {
      rec.vendor_name = nz(val($('#f-vendor')).trim());
      if (!rec.vendor_name) return toast('Add the vendor name.', 'warning');
      rec.po_number = nz(val($('#f-po')).trim());
      rec.item_group = val($('#f-group')) || 'other';
      rec.currency = val($('#f-currency')) || null;
      rec.lc_amount = val($('#f-amount')) === '' ? null : Number(val($('#f-amount')));
      rec.inr_amount = val($('#f-inr')) === '' ? null : Number(val($('#f-inr')));
    }
    btn.loading = true;
    try {
      const saved = await db.saveLc(rec);
      state.lcs = [...state.lcs.filter((x) => x.id !== saved.id), saved];
      enrich();
      closeDrawer();
      renderView();
      toast('LC saved', 'success', 2500);
    } catch (e) {
      toast(e.message, 'danger');
    } finally {
      btn.loading = false;
    }
  });

  $('#f-delete')?.addEventListener('click', async () => {
    if (!confirm(manual ? 'Delete this LC?' : 'Clear the LC number, bank and dates for this line?')) return;
    try {
      await db.deleteLc(l.id);
      state.lcs = state.lcs.filter((x) => x.id !== l.id);
      enrich();
      closeDrawer();
      renderView();
      toast('Done', 'success', 2000);
    } catch (e) { toast(e.message, 'danger'); }
  });
}

async function markSelectedIssued() {
  const sel = state.grids['lc-grid'].getSelectedRows().filter((r) => r.row_key);
  if (!sel.length) return;
  if (!confirm(`Mark ${sel.length} LC line(s) as issued? You can undo this per line from All Requests.`)) return;
  try {
    const saved = await db.saveOverrides(sel.map((r) => r.row_key), 'Issued', 'Marked issued in LC tracker');
    const keys = new Set(saved.map((s) => s.row_key));
    state.overrides = [...state.overrides.filter((o) => !keys.has(o.row_key)), ...saved];
    enrich();
    renderView();
    toast(`${saved.length} marked as issued`, 'success');
  } catch (e) { toast(e.message, 'danger'); }
}

function exportLc() {
  exportXlsx(`LC_tracker_${todayISO()}.xlsx`, lcFiltered().map((r) => ({
    Vendor: r.vendor_name, PO: r.po_number, Item: GROUP_LABEL[r.group], 'LC status': r.status, 'LC no.': r.lc_number, Bank: r.bank,
    'LC issue date': r.lc_issue_date, 'BL date': r.bl_date, 'Trigger date': r.trigger_date, 'Usance days': r.usance_days,
    'Due date': r.due, 'Due month': r.due ? monthLabel(r.due.slice(0, 7)) : null, 'Days to due': r.days, Settled: r.settled ? 'Yes' : 'No',
    Currency: r.currency, 'LC amount': r.fx_amount, 'INR': r.inr_amount, 'Invoice / PI': r.invoice_no, 'Payment terms': r.payment_terms, Remarks: r.remarks,
  })));
}

// ============================== ALL REQUESTS ===============================
function requestRows() {
  const t = val($('#rq-type')) || 'ADV_LC';
  const s = fromOpt(val($('#rq-status')) || 'ALL');
  const g = val($('#rq-group')) || 'ALL';
  return state.rows.filter((r) => {
    if (t === 'ADV_LC' && r.payment_type !== 'Advance' && r.payment_type !== 'LC') return false;
    if (t !== 'ADV_LC' && t !== 'ALL' && r.payment_type !== t) return false;
    if (s !== 'ALL' && r.status !== s) return false;
    if (g !== 'ALL' && r.group !== g) return false;
    return true;
  });
}

function renderRequests() {
  const rows = requestRows().sort((a, b) => String(b.requested_date || '').localeCompare(String(a.requested_date || '')));
  const grid = mountGrid('rq-grid', {
    columnDefs: [
      { field: 'status', headerName: 'Status', width: 120, pinned: 'left', cellRenderer: (p) => statusChip(p.value) + (p.data.override ? ' <sl-icon name="pencil-fill" title="Status set by hand" style="font-size:10px;color:#8a8f98"></sl-icon>' : '') },
      { field: 'payment_type', headerName: 'Type', width: 95 },
      { field: 'group', headerName: 'Item', width: 135, valueFormatter: (p) => GROUP_LABEL[p.value] || p.value },
      { field: 'vendor_name', headerName: 'Vendor', width: 250, tooltipField: 'vendor_name' },
      { field: 'po_number', headerName: 'PO', width: 110 },
      { field: 'invoice_no', headerName: 'Invoice / PI', width: 170 },
      { field: 'item_description', headerName: 'Item description', width: 260, tooltipField: 'item_description' },
      dateCol('requested_date', 'Requested'),
      { field: 'currency', headerName: 'Cur', width: 80 },
      { field: 'fx_amount', headerName: 'Foreign amt', type: 'rightAligned', width: 140, valueFormatter: (p) => (p.value ? Math.round(p.value).toLocaleString('en-US') : '') },
      { colId: 'inr', headerName: 'Amount (INR)', type: 'rightAligned', width: 150, valueGetter: (p) => amt(p.data, 'INR'), valueFormatter: (p) => fmtFull(p.value, 'INR') },
      { field: 'pct_payment', headerName: '%', width: 80, type: 'rightAligned', valueFormatter: (p) => (p.value === null || p.value === undefined ? '' : Math.round(p.value * 100) + '%') },
      { field: 'entity', headerName: 'Entity', width: 95 },
      { field: 'site_id', headerName: 'Site', width: 110 },
      { field: 'in_pending_sheet', headerName: 'On Pending sheet', width: 140, valueFormatter: (p) => (p.value ? 'Yes' : '') },
      { field: 'sheet_status', headerName: 'Sheet status', width: 130 },
      dateCol('payment_date', 'Paid on'),
      { field: 'remarks_finance', headerName: 'Finance remarks', width: 260, tooltipField: 'remarks_finance' },
      { field: 'in_latest_file', headerName: 'In latest file', width: 120, valueFormatter: (p) => (p.value === false ? 'No' : 'Yes') },
    ],
    rowData: rows,
    getRowId: (p) => p.data.row_key,
    onRowClicked: (e) => openRequest(e.data.row_key),
    onModelUpdated: (e) => { $('#rq-count').textContent = `${e.api.getDisplayedRowCount().toLocaleString('en-IN')} lines`; },
  });
  grid.setGridOption('quickFilterText', val($('#rq-search')));
}

function statusReason(r) {
  if (r.override) return `Set by hand by ${r.override.updated_by || 'someone'}${r.override.note ? ` (“${r.override.note}”)` : ''}.`;
  const s = String(r.sheet_status || '').toLowerCase();
  if (/paid/.test(s)) return `Payment Status on the sheet says “${r.sheet_status}”.`;
  if (r.utr_no || r.payment_date) return 'The sheet has a UTR number or payment date.';
  if (r.payment_type === 'LC' && r.lc && (r.lc.lc_number || r.lc.lc_issue_date)) return 'An LC number or issue date is entered in the LC tracker.';
  if (r.status === 'On Hold') return 'The sheet marks this line as on hold.';
  if (r.in_pending_sheet) return 'This line is on the Pending sheet.';
  if (/pending|clarity/.test(s)) return `Payment Status on the sheet says “${r.sheet_status}”.`;
  if (r.payment_type === 'LC') return `No LC details entered yet. Settings say an LC with an empty status counts as ${state.settings.statusRules.lcNoStatus}.`;
  if (r.source === 'main') return `On the main sheet, not on the Pending sheet, with an empty Payment Status. Settings say that counts as ${state.settings.statusRules.advanceNoStatus}.`;
  return 'Was on the Pending sheet in an earlier upload.';
}

async function openRequest(rowKey) {
  const r = state.byKey.get(rowKey);
  if (!r) return;
  const v = (x) => (x === null || x === undefined || x === '' ? '<span class="muted">—</span>' : esc(x));
  const body = `
    <dl class="kv">
      <dt>Status</dt><dd>${statusChip(r.status)}<div class="muted small" style="margin-top:4px">${esc(statusReason(r))}</div></dd>
      <dt>Payment type</dt><dd>${v(r.payment_type)}</dd>
      <dt>Item group</dt><dd>${v(GROUP_LABEL[r.group])}</dd>
      <dt>PO number</dt><dd>${v(r.po_number)}</dd>
      <dt>Invoice / PI</dt><dd>${v(r.invoice_no)} ${r.invoice_date ? '· ' + fmtDate(r.invoice_date) : ''}</dd>
      <dt>Item</dt><dd>${v(r.item_description)}</dd>
      <dt>Amount</dt><dd>${r.fx_amount ? `${v(r.currency)} ${Math.round(r.fx_amount).toLocaleString('en-US')} · ` : ''}${fmtFull(amt(r, 'INR'), 'INR')}${r.pct_payment !== null && r.pct_payment !== undefined ? ` · ${Math.round(r.pct_payment * 100)}% of PO` : ''}</dd>
      <dt>Payment terms</dt><dd>${v(r.payment_terms)}</dd>
      <dt>Requested</dt><dd>${r.requested_date ? fmtDate(r.requested_date) : v(r.requested_date_raw)} ${r.requestor ? '· ' + esc(r.requestor) : ''}</dd>
      <dt>Entity / site</dt><dd>${v(r.entity)} · ${v(r.site_id)} · ${v(r.project)}</dd>
      <dt>Sheet status</dt><dd>${v(r.sheet_status)}</dd>
      <dt>Paid</dt><dd>${r.payment_date ? fmtDate(r.payment_date) : '—'} ${r.utr_no ? '· UTR ' + esc(r.utr_no) : ''}</dd>
      <dt>Finance remarks</dt><dd>${v(r.remarks_finance)}</dd>
      <dt>SCM remarks</dt><dd>${v(r.remarks_scm)}</dd>
      <dt>Docs</dt><dd>${r.docs_link && /^https?:\/\//.test(r.docs_link) ? `<a href="${esc(r.docs_link)}" target="_blank" rel="noopener">Open folder</a>` : v(r.docs_link)}</dd>
      <dt>Source</dt><dd>${r.source === 'main' ? 'Main sheet' : 'Pending sheet only'}${r.in_pending_sheet ? ' · also on Pending sheet' : ''}${r.in_latest_file === false ? ' · <b>not in the latest file</b>' : ''}</dd>
      <dt>First seen</dt><dd>${fmtDateTime(r.first_seen_at)} · last changed ${fmtDateTime(r.updated_at)}</dd>
    </dl>
    ${canEdit() ? `
    <h4 class="drawer-section">Correct the status</h4>
    <div class="form-grid">
      <sl-select id="o-status" value="${toOpt(r.override?.status_override || 'auto')}" label="Status">
        <sl-option value="auto">Automatic (from the sheet)</sl-option>
        <sl-option value="Issued">Issued</sl-option>
        <sl-option value="Pending">Pending</sl-option>
        <sl-option value="OnHold">On Hold</sl-option>
      </sl-select>
      <sl-input id="o-note" label="Note" value="${esc(r.override?.note || '')}" placeholder="Why?"></sl-input>
    </div>` : ''}
    <sl-details summary="Every column from the sheet" class="drawer-section" id="raw-details"><div id="raw-box" class="muted">Loading…</div></sl-details>`;
  const footer = `
    ${r.payment_type === 'LC' ? '<sl-button id="o-lc"><sl-icon slot="prefix" name="calendar2-week"></sl-icon>Open in LC tracker</sl-button>' : ''}
    <span class="spacer"></span>
    <sl-button id="o-close">Close</sl-button>
    ${canEdit() ? '<sl-button id="o-save" variant="primary">Save status</sl-button>' : ''}`;
  openDrawer(`${esc(r.vendor_name || 'Payment line')}`, body, footer);
  $('#o-close').addEventListener('click', closeDrawer);
  $('#o-lc')?.addEventListener('click', () => openLcForm(state.lcRows.find((x) => x.row_key === r.row_key)));
  $('#o-save')?.addEventListener('click', async () => {
    const st = fromOpt(val($('#o-status')));
    try {
      const saved = await db.saveOverride(r.row_key, st === 'auto' ? null : st, nz(val($('#o-note')).trim()));
      state.overrides = state.overrides.filter((o) => o.row_key !== r.row_key);
      if (saved) state.overrides.push(saved);
      enrich();
      closeDrawer();
      renderView();
      toast('Status saved', 'success', 2000);
    } catch (e) { toast(e.message, 'danger'); }
  });
  $('#raw-details').addEventListener('sl-show', async () => {
    try {
      const raw = await db.fetchRaw(r.row_key);
      $('#raw-box').innerHTML = `<dl class="kv">${Object.entries(raw).map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x)}</dd>`).join('')}</dl>`;
    } catch (e) { $('#raw-box').textContent = e.message; }
  }, { once: true });
}

function exportRequests() {
  const rows = [];
  state.grids['rq-grid'].forEachNodeAfterFilterAndSort((n) => rows.push(n.data));
  exportXlsx(`payment_requests_${todayISO()}.xlsx`, rows.map((r) => ({
    Status: r.status, Type: r.payment_type, Item: GROUP_LABEL[r.group], Vendor: r.vendor_name, PO: r.po_number, 'Invoice / PI': r.invoice_no,
    'Item description': r.item_description, Requested: r.requested_date, Currency: r.currency, 'Foreign amount': r.fx_amount, 'Amount (INR)': amt(r, 'INR'),
    '% of PO': r.pct_payment, Entity: r.entity, Site: r.site_id, 'On Pending sheet': r.in_pending_sheet ? 'Yes' : 'No', 'Sheet status': r.sheet_status,
    'Paid on': r.payment_date, UTR: r.utr_no, 'Finance remarks': r.remarks_finance, 'Payment terms': r.payment_terms,
  })));
}

// ============================== UPLOAD =====================================
function wireUpload() {
  const dz = $('#dropzone');
  const input = $('#file-input');
  input.addEventListener('change', () => { if (input.files[0]) handleFile(input.files[0]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });
}

async function handleFile(file) {
  if (!canEdit()) return toast('Only editors and admins can upload.', 'warning');
  const box = $('#upload-preview');
  box.hidden = false;
  box.innerHTML = `<div class="preview"><div class="row-gap"><sl-spinner></sl-spinner> Reading <b>${esc(file.name)}</b>…</div></div>`;
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    await new Promise((r) => setTimeout(r, 30));
    const parsed = parseWorkbook(window.XLSX, buf, state.settings.sheetNames);
    const existing = await db.fetchExistingHashes();
    const ex = new Map(existing.map((e) => [e.row_key, e]));
    const fresh = [], changed = [];
    let unchanged = 0;
    for (const r of parsed.records) {
      const e = ex.get(r.row_key);
      if (!e) fresh.push(r);
      else if (e.content_hash !== r.content_hash || e.in_latest_file === false) changed.push(r);
      else unchanged++;
    }
    const inFile = new Set(parsed.records.map((r) => r.row_key));
    const missing = existing.filter((e) => !inFile.has(e.row_key) && e.in_latest_file !== false).map((e) => e.row_key);
    state.pendingUpload = { file, parsed, fresh, changed, unchanged, missing };
    const advLc = parsed.records.filter((r) => r.payment_type === 'Advance' || r.payment_type === 'LC').length;
    box.innerHTML = `
      <div class="preview">
        <div class="sheet-tags">
          <span class="muted small">Reading:</span>
          ${parsed.sheets.main ? `<sl-tag size="small" variant="primary">${esc(parsed.sheets.main)} · ${parsed.mainCount} rows</sl-tag>` : `<sl-tag size="small" variant="warning">No "${esc(state.settings.sheetNames.main)}" sheet</sl-tag>`}
          ${parsed.sheets.pending ? `<sl-tag size="small" variant="primary">${esc(parsed.sheets.pending)} · ${parsed.pendingCount} rows</sl-tag>` : `<sl-tag size="small" variant="warning">No "${esc(state.settings.sheetNames.pending)}" sheet</sl-tag>`}
          ${parsed.sheets.ignored.length ? `<span class="muted small">Ignoring: ${parsed.sheets.ignored.map(esc).join(', ')}</span>` : ''}
        </div>
        <div class="preview-stats">
          <div class="stat"><div class="label">Payment lines in file</div><div class="value num">${parsed.records.length.toLocaleString('en-IN')}</div><div class="count">${advLc} advances + LCs</div></div>
          <div class="stat"><div class="label"><sl-icon name="plus-circle"></sl-icon>New</div><div class="value num">${fresh.length}</div><div class="count">will be added</div></div>
          <div class="stat"><div class="label"><sl-icon name="arrow-repeat"></sl-icon>Changed</div><div class="value num">${changed.length}</div><div class="count">updated in place</div></div>
          <div class="stat"><div class="label"><sl-icon name="check2"></sl-icon>Unchanged</div><div class="value num">${unchanged}</div><div class="count">left as they are</div></div>
          <div class="stat"><div class="label"><sl-icon name="archive"></sl-icon>Not in this file</div><div class="value num">${missing.length}</div><div class="count">kept, flagged</div></div>
        </div>
        <p class="muted small" style="margin:0">${parsed.matched} lines on the Pending sheet were matched to the same line on the main sheet, so they aren't counted twice. Lines that disappear from the file stay in the tracker (cumulative) and are flagged “not in latest file”.</p>
        <div class="row-gap">
          <sl-button id="up-confirm" variant="primary" ${fresh.length + changed.length + missing.length === 0 ? 'disabled' : ''}><sl-icon slot="prefix" name="cloud-check"></sl-icon>${fresh.length + changed.length + missing.length === 0 ? 'Nothing new to save' : `Save ${fresh.length + changed.length} changes`}</sl-button>
          <sl-button id="up-cancel">Cancel</sl-button>
          <sl-progress-bar id="up-progress" value="0" style="flex:1;--height:8px" hidden></sl-progress-bar>
        </div>
      </div>`;
    $('#up-cancel').addEventListener('click', () => { state.pendingUpload = null; box.hidden = true; });
    $('#up-confirm').addEventListener('click', confirmUpload);
  } catch (e) {
    console.error(e);
    box.innerHTML = `<sl-alert variant="danger" open style="margin-top:16px"><sl-icon slot="icon" name="exclamation-octagon"></sl-icon><strong>Couldn't read that file.</strong><br>${esc(e.message)}</sl-alert>`;
  }
}

async function confirmUpload() {
  const p = state.pendingUpload;
  if (!p) return;
  const btn = $('#up-confirm');
  const bar = $('#up-progress');
  btn.loading = true; $('#up-cancel').disabled = true; bar.hidden = false;
  let upload = null;
  try {
    upload = await db.createUpload({
      file_name: p.file.name, rows_in_file: p.parsed.records.length, rows_new: p.fresh.length,
      rows_updated: p.changed.length, rows_unchanged: p.unchanged, rows_missing: p.missing.length,
    });
    const toWrite = [...p.fresh, ...p.changed];
    await db.upsertRequests(toWrite, upload.id, (done, total) => { bar.value = Math.round((done / total) * 90); });
    if (p.missing.length) await db.markMissing(p.missing);
    bar.value = 100;
    await db.finishUpload(upload.id, { status: 'done' });
    state.pendingUpload = null;
    await reload();
    $('#upload-preview').innerHTML = `<sl-alert variant="success" open style="margin-top:16px"><sl-icon slot="icon" name="check2-circle"></sl-icon><strong>Saved.</strong> ${p.fresh.length} new, ${p.changed.length} updated, ${p.unchanged} unchanged. Everyone who signs in now sees the same numbers.</sl-alert>`;
    renderUploads();
    toast('Upload saved', 'success');
  } catch (e) {
    console.error(e);
    if (upload) await db.finishUpload(upload.id, { status: 'failed' }).catch(() => {});
    toast('Upload failed: ' + e.message, 'danger', 10000);
    btn.loading = false; $('#up-cancel').disabled = false;
  }
}

function renderUploads() {
  $('#dropzone').classList.toggle('disabled', !canEdit());
  mountGrid('up-grid', {
    columnDefs: [
      { field: 'uploaded_at', headerName: 'When', width: 190, valueFormatter: (p) => fmtDateTime(p.value), sort: 'desc' },
      { field: 'file_name', headerName: 'File', width: 280 },
      { field: 'uploaded_by', headerName: 'By', width: 220 },
      { field: 'rows_in_file', headerName: 'Lines', width: 100, type: 'rightAligned' },
      { field: 'rows_new', headerName: 'New', width: 90, type: 'rightAligned' },
      { field: 'rows_updated', headerName: 'Changed', width: 100, type: 'rightAligned' },
      { field: 'rows_unchanged', headerName: 'Unchanged', width: 110, type: 'rightAligned' },
      { field: 'rows_missing', headerName: 'Not in file', width: 110, type: 'rightAligned' },
      { field: 'status', headerName: 'Result', width: 120, cellRenderer: (p) => (p.value === 'done' ? '<span class="due ok">Saved</span>' : p.value === 'failed' ? '<span class="due overdue">Failed</span>' : '<span class="due none">Incomplete</span>') },
    ],
    rowData: state.uploads,
  });
}

// ============================== SETTINGS ===================================
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

function settingsFromForm() {
  const S = structuredClone(state.settings);
  S.groups.cells.include = lines(val($('#cells-inc')));
  S.groups.cells.exclude = lines(val($('#cells-exc')));
  S.groups.containers.include = lines(val($('#cont-inc')));
  S.groups.containers.exclude = lines(val($('#cont-exc')));
  S.statusRules = { advanceNoStatus: val($('#rule-adv')) || 'Issued', lcNoStatus: val($('#rule-lc')) || 'Pending' };
  S.banks = lines(val($('#banks')));
  S.sheetNames = { main: val($('#sheet-main')).trim() || 'BESS', pending: val($('#sheet-pending')).trim() || 'Pending' };
  return S;
}

function renderSettings() {
  const S = state.settings;
  $('#settings-readonly').hidden = isAdmin();
  $('#cells-inc').value = S.groups.cells.include.join('\n');
  $('#cells-exc').value = S.groups.cells.exclude.join('\n');
  $('#cont-inc').value = S.groups.containers.include.join('\n');
  $('#cont-exc').value = S.groups.containers.exclude.join('\n');
  $('#rule-adv').value = S.statusRules.advanceNoStatus;
  $('#rule-lc').value = S.statusRules.lcNoStatus;
  $('#banks').value = (S.banks || []).join('\n');
  $('#sheet-main').value = S.sheetNames.main;
  $('#sheet-pending').value = S.sheetNames.pending;
  for (const id of ['#cells-inc', '#cells-exc', '#cont-inc', '#cont-exc', '#rule-adv', '#rule-lc', '#banks', '#sheet-main', '#sheet-pending']) $(id).disabled = !isAdmin();

  $('#users-list').innerHTML = state.users.map((u) => `
    <div class="user-row">
      <div class="avatar" style="width:28px;height:28px;font-size:12px">${esc(u.email[0].toUpperCase())}</div>
      <div class="email">${esc(u.email)}${u.email === state.email ? ' <span class="muted small">(you)</span>' : ''}</div>
      ${isAdmin() && u.email !== state.email ? `
        <sl-select size="small" value="${u.role}" data-email="${esc(u.email)}" class="w-140 role-pick">
          <sl-option value="viewer">Viewer</sl-option><sl-option value="editor">Editor</sl-option><sl-option value="admin">Admin</sl-option>
        </sl-select>
        <sl-icon-button name="trash" label="Remove" data-email="${esc(u.email)}" class="user-remove"></sl-icon-button>`
      : `<sl-tag size="small">${esc(u.role)}</sl-tag>`}
    </div>`).join('');
  $$('.role-pick').forEach((el) => el.addEventListener('sl-change', async () => {
    try { await db.setUserRole(el.dataset.email, el.value); toast('Role updated', 'success', 2000); } catch (e) { toast(e.message, 'danger'); }
  }));
  $$('.user-remove').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm(`Remove ${el.dataset.email}? They will lose access straight away.`)) return;
    try { await db.removeUser(el.dataset.email); state.users = state.users.filter((u) => u.email !== el.dataset.email); renderSettings(); } catch (e) { toast(e.message, 'danger'); }
  }));
}

function wireSettings() {
  $('#user-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = val($('#user-email')).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('That email looks wrong.', 'warning');
    try {
      await db.addUser(email, val($('#user-role')) || 'viewer');
      state.users = (await db.loadEverything()).users;
      $('#user-email').value = '';
      renderSettings();
      toast(`${email} added. They can now create their account on the sign-in page.`, 'success', 6000);
    } catch (err) { toast(err.message, 'danger'); }
  });

  $('#settings-save').addEventListener('click', async () => {
    const S = settingsFromForm();
    const btn = $('#settings-save');
    btn.loading = true;
    try {
      await db.saveSettings(S);
      state.settings = S;
      enrich();
      toast('Settings saved. Every page now uses them.', 'success');
    } catch (e) { toast(e.message, 'danger'); } finally { btn.loading = false; }
  });

  const preview = () => {
    const S = settingsFromForm();
    const pick = val($('#rules-preview-filter')) || 'cells';
    const m = new Map();
    for (const r of state.rows) {
      if (r.payment_type !== 'Advance' && r.payment_type !== 'LC') continue;
      const d = r.item_description || '(blank)';
      if (!m.has(d)) m.set(d, { description: d, lines: 0, vendors: new Set(), group: classifyItem(r.item_description, S.groups) });
      const x = m.get(d); x.lines++; x.vendors.add(r.vendor_name);
    }
    const data = [...m.values()].filter((x) => x.group === pick).map((x) => ({ ...x, vendors: [...x.vendors].join(', ') })).sort((a, b) => b.lines - a.lines);
    $('#rules-preview-box').hidden = false;
    mountGrid('rules-grid', {
      columnDefs: [
        { field: 'description', headerName: 'Item description', flex: 2, tooltipField: 'description' },
        { field: 'lines', headerName: 'Lines', width: 90, type: 'rightAligned' },
        { field: 'vendors', headerName: 'Vendors', flex: 1, tooltipField: 'vendors' },
      ],
      rowData: data,
    });
  };
  $('#rules-preview').addEventListener('click', preview);
  $('#rules-preview-filter').addEventListener('sl-change', preview);
}

// ============================== drawer =====================================
function openDrawer(labelHTML, bodyHTML, footerHTML) {
  $('#drawer-label').innerHTML = labelHTML;
  $('#drawer-body').innerHTML = bodyHTML;
  $('#drawer-footer').innerHTML = footerHTML;
  customElements.whenDefined('sl-drawer').then(() => $('#drawer').show());
}
function closeDrawer() { $('#drawer').hide(); }

boot();
