// ---------------------------------------------------------------------------
// logic.js — pure business logic. No DOM, no database.
// Reads the payment tracker workbook, builds one record per payment line,
// works out status, Cells/Containers grouping and LC due dates.
// ---------------------------------------------------------------------------

export const DEFAULT_SETTINGS = {
  groups: {
    cells: {
      label: 'Cells',
      include: [
        'LITHIUM ION (LFP) CELL', 'LITHIUM ION CELL', 'LFP CELL', 'PRISMATIC CELL',
        'BATTERY CELL', 'LFP BATTERY CELL', '314AH CELL',
      ],
      exclude: [
        'TEST', 'CERTIF', 'MACHIN', 'DUMMY', 'MICA', 'BMS', 'FREIGHT', 'LASER', 'SAMPLE',
        'DETENTION', 'LINER', 'CHARGES', 'REVALIDATION',
      ],
    },
    containers: {
      label: 'Containers',
      include: [
        'CONTAINER/20-FT', 'BESS CONTAINER', 'DC CONTAINER', 'DAFU CONTAINER',
        'INTEGRATED CONTAINER', 'ONLY CONTAINER', 'CONTAINER SOLUTION', 'MWH',
      ],
      exclude: [
        'FREIGHT', 'CERTIF', 'DOOR', 'LOCK', 'HINGE', 'GASKET', 'FABRICATION', 'MODEL',
        'CORNER', 'ROD', 'STRUCTURAL', 'MACHINE', 'PRESS', 'ANALYSIS', 'DESIGN', 'CABLE',
        'TESTING', 'UNIFORM', 'CHARGES', 'PLUMBING', 'REPORT', 'FORECAST', 'DETENTION', 'LINER',
      ],
    },
  },
  // What to assume when a row sits in the main sheet with an empty "Payment Status"
  // and it is NOT on the Pending sheet.
  statusRules: { advanceNoStatus: 'Issued', lcNoStatus: 'Pending' },
  banks: [],
  // Sheet names (case-insensitive). Leave as is unless your team renames tabs.
  sheetNames: { main: 'BESS', pending: 'Pending' },
};

export const STATUSES = ['Issued', 'Pending', 'On Hold'];

// ---------- header mapping ----------
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9%]+/g, '');

const FIELD_HEADERS = {
  sl_no: ['slno', 'srno', 'sno'],
  site_id: ['siteid'],
  requestor: ['requestor'],
  requested_date_raw: ['requesteddate'],
  entity: ['entity'],
  vendor_code: ['vendorcode'],
  vendor_name: ['vendorname'],
  req_type: ['type'],
  po_number: ['ponumber'],
  item_description: ['itemdiscerption', 'itemdescription'],
  category: ['category'],
  project: ['project'],
  po_value_raw: ['povaluebasicvalue', 'povalue'],
  payment_terms: ['paymentterms'],
  payment_type: ['paymenttype'],
  invoice_no: ['invoicenopino', 'invoiceno'],
  invoice_date_raw: ['invoicedate'],
  usd: ['usd'],
  cny: ['cny'],
  eur: ['eur'],
  exchange_rate: ['exchangerateasperpo'],
  inr_amount: ['inrorequivalentinr'],
  gross_value: ['grossvalue'],
  amount_requested: ['amountrequested'],
  pct_payment: ['%geofpayment', 'geofpayment'],
  remarks_finance: ['remarksfromfinance'],
  remarks_scm: ['requirementfromscm'],
  docs_link: ['docslink'],
  amount_paid: ['amountpaid'],
  sheet_status: ['paymentstatus'],
  utr_no: ['utrno'],
  payment_date_raw: ['dateofpayment'],
};

function mapHeaders(headerRow) {
  const map = {};
  headerRow.forEach((h, i) => {
    const n = norm(h);
    if (!n) return;
    for (const [field, aliases] of Object.entries(FIELD_HEADERS)) {
      if (map[field] === undefined && aliases.includes(n)) map[field] = i;
    }
  });
  return map;
}

// ---------- value parsing ----------
export function parseNum(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/[^0-9.\-]/g, '');
  if (!s || s === '-' || s === '.') return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

const pad = (n) => String(n).padStart(2, '0');
const isoUTC = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// Excel serial, Date, "25-08-2026", "25/08/2026", "25.08.2026", "2026-08-25" -> "YYYY-MM-DD"
export function parseDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    if (isNaN(v)) return null;
    // SheetJS dates can carry a few seconds of timezone drift; round to nearest day.
    const t = Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes());
    return isoUTC(new Date(Math.round(t / 86400000) * 86400000));
  }
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null;
    return isoUTC(new Date(Math.round((v - 25569) * 86400000)));
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    const d = +m[1], mo = +m[2];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  const num = Number(s);
  if (Number.isFinite(num)) return parseDate(num);
  return null;
}

const cleanText = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
};

// 24003404.0 -> "24003404"
const cleanId = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  const s = String(v).trim();
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, '');
  return s || null;
};

export function normPaymentType(v) {
  const s = cleanText(v);
  if (!s) return null;
  if (/^adv/i.test(s)) return 'Advance';
  if (/^(lc|l\/c|letter of credit)/i.test(s)) return 'LC';
  return s;
}

// ---------- LC usance from the payment terms text ----------
export function parseUsanceDays(terms) {
  if (!terms) return null;
  const t = String(terms).toUpperCase().replace(/\s+/g, ' ');
  const segs = t.split(/[,;&]| AND /);
  for (const s of segs) {
    if (/\bLC\b|L\/C|USAN/.test(s)) {
      const m = s.match(/(\d{2,3})\s*DAYS?/) || s.match(/DAYS?\s*(\d{2,3})/);
      if (m) return +m[1];
    }
  }
  const m = t.match(/(?:\bLC\b|USAN\w*)[^0-9]{0,40}(\d{2,3})\s*DAYS?/)
    || t.match(/(\d{2,3})\s*DAYS?[^.]{0,20}(?:\bLC\b|USAN)/);
  return m ? +m[1] : null;
}

export function addDays(iso, days) {
  if (!iso || days === null || days === undefined || days === '') return null;
  const [y, m, d] = iso.split('-').map(Number);
  return isoUTC(new Date(Date.UTC(y, m - 1, d) + Number(days) * 86400000));
}

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const a = Date.UTC(...fromIso.split('-').map((x, i) => (i === 1 ? x - 1 : +x)));
  const b = Date.UTC(...toIso.split('-').map((x, i) => (i === 1 ? x - 1 : +x)));
  return Math.round((b - a) / 86400000);
}

// Due date = (trigger date if entered, else BL date) + usance days
export function lcDue({ bl_date, trigger_date, usance_days }) {
  const basis = trigger_date ? 'Trigger date' : bl_date ? 'BL date' : null;
  const base = trigger_date || bl_date || null;
  const due = base && usance_days ? addDays(base, usance_days) : null;
  return { basis, base, due };
}

// ---------- grouping ----------
export function classifyItem(desc, groups = DEFAULT_SETTINGS.groups) {
  const d = String(desc || '').toUpperCase().replace(/\s+/g, ' ');
  if (!d) return 'other';
  for (const [key, g] of Object.entries(groups)) {
    const inc = (g.include || []).some((p) => p && d.includes(String(p).toUpperCase()));
    if (!inc) continue;
    const exc = (g.exclude || []).some((p) => p && d.includes(String(p).toUpperCase()));
    if (!exc) return key;
  }
  return 'other';
}

// ---------- status ----------
export function deriveStatus(r, { lc = null, override = null, rules = DEFAULT_SETTINGS.statusRules } = {}) {
  if (override) return override;
  const s = String(r.sheet_status || '').toLowerCase();
  const paid = /paid/.test(s) && !/unpaid|not paid/.test(s);
  const evidence = !!(r.utr_no || r.payment_date);
  const remarks = `${r.remarks_finance || ''} ${r.remarks_scm || ''}`;
  const hold = /hold/.test(s) || /^hold$/i.test(r.requested_date_raw || '') || /on hold/i.test(remarks);

  if (paid || evidence) return 'Issued';
  if (r.payment_type === 'LC') {
    if (lc && (lc.lc_number || lc.lc_issue_date)) return 'Issued';
    if (hold) return 'On Hold';
    if (/pending|clarity/.test(s) || r.in_pending_sheet) return 'Pending';
    return r.source === 'main' ? rules.lcNoStatus : 'Pending';
  }
  if (hold) return 'On Hold';
  if (/pending|clarity/.test(s) || r.in_pending_sheet) return 'Pending';
  return r.source === 'main' ? rules.advanceNoStatus : 'Pending';
}

// ---------- hashing (to tell new / changed / unchanged rows apart) ----------
const HASH_FIELDS = [
  'source', 'sl_no', 'po_number', 'vendor_code', 'vendor_name', 'item_description', 'category',
  'entity', 'project', 'site_id', 'req_type', 'payment_terms', 'payment_type', 'invoice_no',
  'invoice_date', 'requested_date', 'requested_date_raw', 'currency', 'fx_amount', 'exchange_rate',
  'inr_amount', 'amount_requested', 'pct_payment', 'sheet_status', 'amount_paid', 'utr_no',
  'payment_date', 'remarks_finance', 'remarks_scm', 'docs_link', 'in_pending_sheet', 'requestor',
];
export function recordHash(r) {
  const s = HASH_FIELDS.map((f) => (r[f] === null || r[f] === undefined ? '' : String(r[f]))).join('\u0001');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0') + ':' + s.length;
}

// ---------- workbook -> records ----------
function rowsFromSheet(XLSX, ws) {
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
  let hi = aoa.findIndex((row, i) => i < 15 && row.some((c) => norm(c) === 'ponumber'));
  if (hi < 0) return { headers: [], rows: [] };
  return { headers: aoa[hi], rows: aoa.slice(hi + 1) };
}

function toRecord(row, map, headers, source, sheetName) {
  const g = (f) => (map[f] === undefined ? null : row[map[f]]);
  const usd = parseNum(g('usd')), cny = parseNum(g('cny')), eur = parseNum(g('eur'));
  let currency = null, fx = null;
  if (usd) { currency = 'USD'; fx = usd; } else if (cny) { currency = 'CNY'; fx = cny; } else if (eur) { currency = 'EUR'; fx = eur; }
  const amount = parseNum(g('amount_requested')) ?? parseNum(g('inr_amount')) ?? parseNum(g('gross_value'));
  const reqRaw = g('requested_date_raw');
  const rec = {
    source,
    sheet_name: sheetName,
    sl_no: cleanId(g('sl_no')),
    requestor: cleanText(g('requestor')),
    po_number: cleanId(g('po_number')),
    vendor_code: cleanId(g('vendor_code')),
    vendor_name: cleanText(g('vendor_name')),
    item_description: cleanText(g('item_description')),
    category: cleanText(g('category')),
    entity: cleanText(g('entity')),
    project: cleanText(g('project')),
    site_id: cleanText(g('site_id')),
    req_type: cleanText(g('req_type')),
    payment_terms: cleanText(g('payment_terms')),
    payment_type: normPaymentType(g('payment_type')),
    invoice_no: cleanId(g('invoice_no')),
    invoice_date: parseDate(g('invoice_date_raw')),
    requested_date: parseDate(reqRaw),
    requested_date_raw: parseDate(reqRaw) ? null : cleanText(reqRaw),
    currency,
    fx_amount: fx,
    exchange_rate: parseNum(g('exchange_rate')),
    inr_amount: parseNum(g('inr_amount')),
    amount_requested: amount,
    pct_payment: parseNum(g('pct_payment')),
    sheet_status: cleanText(g('sheet_status')),
    amount_paid: parseNum(g('amount_paid')),
    utr_no: cleanText(g('utr_no')),
    payment_date: parseDate(g('payment_date_raw')),
    remarks_finance: cleanText(g('remarks_finance')),
    remarks_scm: cleanText(g('remarks_scm')),
    docs_link: cleanText(g('docs_link')),
    in_pending_sheet: false,
  };
  const raw = {};
  headers.forEach((h, i) => {
    const v = row[i];
    if (h !== null && h !== undefined && v !== null && v !== undefined && v !== '') raw[String(h).trim()] = v instanceof Date ? parseDate(v) : v;
  });
  rec.raw = raw;
  return rec;
}

const isRealRow = (r) => !!(r.po_number || r.vendor_name) && !!(r.payment_type || r.amount_requested || r.fx_amount);
const baseKey = (r) => `${r.po_number || 'NOPO'}|${(r.payment_type || 'NA').toUpperCase()}|${(r.invoice_no || 'NOINV').toUpperCase()}`;
const amtKey = (r) => Math.round(r.amount_requested || r.fx_amount || 0);

/**
 * Builds stable records. Row key = PO | payment type | invoice no # occurrence.
 * - The main sheet is the master log. Rows on the Pending sheet that are also in the
 *   main sheet just flag that main row as "on pending sheet" (no double counting).
 * - Pending-only rows get the key they will have once the team moves them to the
 *   main sheet, so they update in place instead of duplicating.
 */
export function buildRecords(mainRecs, pendingRecs) {
  const counts = {};
  const byBaseAmt = new Map();
  const byBase = new Map();
  for (const r of mainRecs) {
    const b = baseKey(r);
    counts[b] = (counts[b] || 0) + 1;
    r.row_key = `${b}#${counts[b]}`;
    const ka = `${b}|${amtKey(r)}`;
    if (!byBaseAmt.has(ka)) byBaseAmt.set(ka, []);
    byBaseAmt.get(ka).push(r);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(r);
  }
  const pendingOnly = [];
  let matched = 0;
  for (const p of pendingRecs) {
    const b = baseKey(p);
    let m = (byBaseAmt.get(`${b}|${amtKey(p)}`) || []).find((x) => !x.in_pending_sheet);
    if (!m) {
      const list = byBase.get(b) || [];
      if (list.length === 1 && !list[0].in_pending_sheet) m = list[0];
    }
    if (m) {
      m.in_pending_sheet = true;
      matched++;
    } else {
      counts[b] = (counts[b] || 0) + 1;
      p.row_key = `${b}#${counts[b]}`;
      p.in_pending_sheet = true;
      pendingOnly.push(p);
    }
  }
  const all = [...mainRecs, ...pendingOnly];
  for (const r of all) r.content_hash = recordHash(r);
  return { records: all, matched, pendingOnly: pendingOnly.length };
}

export function listSheets(XLSX, buf) {
  const wb = XLSX.read(buf, { type: 'array', bookSheets: true });
  return wb.SheetNames;
}

export function pickSheets(names, sheetNames = DEFAULT_SETTINGS.sheetNames) {
  const find = (want) => names.find((n) => n.trim().toLowerCase() === String(want).trim().toLowerCase());
  const main = find(sheetNames.main) || null;
  const pending = find(sheetNames.pending) || null;
  return { main, pending, ignored: names.filter((n) => n !== main && n !== pending) };
}

export function parseWorkbook(XLSX, buf, sheetNames = DEFAULT_SETTINGS.sheetNames) {
  const names = listSheets(XLSX, buf);
  const pick = pickSheets(names, sheetNames);
  if (!pick.main && !pick.pending) {
    throw new Error(`Couldn't find a sheet called "${sheetNames.main}" or "${sheetNames.pending}". Sheets in this file: ${names.join(', ')}`);
  }
  const wanted = [pick.main, pick.pending].filter(Boolean);
  const wb = XLSX.read(buf, { type: 'array', sheets: wanted, cellDates: false });
  const read = (name, source) => {
    if (!name) return [];
    const { headers, rows } = rowsFromSheet(XLSX, wb.Sheets[name]);
    const map = mapHeaders(headers);
    if (map.po_number === undefined) throw new Error(`Sheet "${name}" has no "PO Number" column.`);
    return rows.map((r) => toRecord(r, map, headers, source, name)).filter(isRealRow);
  };
  const mainRecs = read(pick.main, 'main');
  const pendingRecs = read(pick.pending, 'pending');
  const built = buildRecords(mainRecs, pendingRecs);
  return {
    sheets: { main: pick.main, pending: pick.pending, ignored: pick.ignored },
    mainCount: mainRecs.length,
    pendingCount: pendingRecs.length,
    ...built,
  };
}
