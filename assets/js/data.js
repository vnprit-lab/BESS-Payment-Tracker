// ---------------------------------------------------------------------------
// data.js — everything that talks to Supabase (login + database).
// ---------------------------------------------------------------------------
let sb = null;

// Checks config.js and explains exactly what is wrong. Throws an Error with .problems (list of strings).
export function readConfig() {
  const fail = (problems) => Object.assign(new Error('Setup needed'), { problems });
  const cfg = window.APP_CONFIG;
  if (!cfg) {
    return fail([
      'The file assets/js/config.js did not load (the browser could not find it).',
      'In your GitHub repo, index.html and a folder called "assets" must sit side by side at the top level, and config.js must be at assets/js/config.js. If you see a folder named "bess-lc-tracker" in the repo, the files went one level too deep: move them up, or re-upload the contents of that folder instead of the folder itself.',
    ]);
  }
  let url = String(cfg.SUPABASE_URL || '').trim();
  const key = String(cfg.SUPABASE_ANON_KEY || '').trim();
  const problems = [];

  // Accept the dashboard link and API paths by mistake: turn them into the project URL.
  const dash = url.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
  if (dash) url = `https://${dash[1]}.supabase.co`;
  url = url.replace(/\/(rest|auth)\/v1.*$/i, '').replace(/\/+$/, '');

  if (!url || /YOUR-PROJECT/i.test(url)) {
    problems.push('SUPABASE_URL in assets/js/config.js still says "YOUR-PROJECT-ID". Paste your Project URL (Supabase > Project Settings > API), for example https://abcdefgh.supabase.co');
  } else if (!/^https:\/\/[^\s'"]+$/i.test(url)) {
    problems.push(`SUPABASE_URL should look like https://abcdefgh.supabase.co, but it is "${url}".`);
  }
  if (!key || /YOUR-ANON/i.test(key)) {
    problems.push('SUPABASE_ANON_KEY in assets/js/config.js still says "YOUR-ANON-PUBLIC-KEY". Paste the "anon public" key (or the "Publishable" key starting with sb_publishable_).');
  } else if (/^sb_secret_/i.test(key) || jwtRole(key) === 'service_role') {
    problems.push('The key in config.js is the SECRET / service_role key. Never put that on a website. Replace it with the "anon public" or "Publishable" key, and in Supabase rotate the secret key you exposed.');
  } else if (!/^sb_publishable_/i.test(key) && !jwtRole(key)) {
    problems.push(`The key in config.js doesn't look like a Supabase key (it starts with "${key.slice(0, 12)}…"). Copy the "anon public" key again; it is one long line that starts with "eyJ", or with "sb_publishable_".`);
  }
  if (problems.length) return fail(problems);
  return { url, key };
}

function jwtRole(key) {
  try {
    const p = key.split('.')[1];
    return JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))).role || null;
  } catch {
    return null;
  }
}

export function initClient() {
  const cfg = readConfig();
  if (cfg instanceof Error) throw cfg;
  if (!window.supabase?.createClient) {
    throw Object.assign(new Error('Setup needed'), { problems: ['The Supabase library did not load from cdn.jsdelivr.net. Check your internet connection, or whether your office network blocks that site.'] });
  }
  sb = window.supabase.createClient(cfg.url, cfg.key, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  return sb;
}

const check = ({ data, error }) => {
  if (error) throw new Error(error.message || String(error));
  return data;
};

// ---------- auth ----------
export async function getSession() {
  const { data } = await sb.auth.getSession();
  return data.session;
}
export const onAuthChange = (cb) => sb.auth.onAuthStateChange((_e, session) => cb(session));
export async function signIn(email, password) {
  check(await sb.auth.signInWithPassword({ email, password }));
}
export async function signUp(email, password) {
  const data = check(await sb.auth.signUp({ email, password }));
  return data;
}
export const signOut = () => sb.auth.signOut();

export async function myRole(email) {
  const rows = check(await sb.from('app_users').select('email,role').eq('email', email.toLowerCase()));
  return rows[0]?.role || null;
}

// ---------- reads ----------
async function fetchAll(table, cols, orderCol) {
  const out = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const rows = check(await sb.from(table).select(cols).order(orderCol, { ascending: true }).range(from, from + size - 1));
    out.push(...rows);
    if (rows.length < size) break;
  }
  return out;
}

const REQUEST_COLS = [
  'row_key', 'source', 'sheet_name', 'sl_no', 'requestor', 'po_number', 'vendor_code', 'vendor_name',
  'item_description', 'category', 'entity', 'project', 'site_id', 'req_type', 'payment_terms', 'payment_type',
  'invoice_no', 'invoice_date', 'requested_date', 'requested_date_raw', 'currency', 'fx_amount', 'exchange_rate',
  'inr_amount', 'amount_requested', 'pct_payment', 'sheet_status', 'amount_paid', 'utr_no', 'payment_date',
  'remarks_finance', 'remarks_scm', 'docs_link', 'in_pending_sheet', 'in_latest_file', 'content_hash',
  'first_seen_at', 'updated_at',
].join(',');

export async function loadEverything() {
  const [requests, lcs, overrides, settingsRows, uploads, users] = await Promise.all([
    fetchAll('payment_requests', REQUEST_COLS, 'row_key'),
    fetchAll('lc_details', '*', 'id'),
    fetchAll('manual_updates', '*', 'row_key'),
    sb.from('settings').select('*').then(check),
    sb.from('uploads').select('*').order('id', { ascending: false }).limit(200).then(check),
    sb.from('app_users').select('*').order('email').then(check),
  ]);
  const settings = settingsRows.find((s) => s.key === 'app')?.value || null;
  return { requests, lcs, overrides, settings, uploads, users };
}

export async function fetchRaw(rowKey) {
  const rows = check(await sb.from('payment_requests').select('raw').eq('row_key', rowKey));
  return rows[0]?.raw || {};
}

export const fetchExistingHashes = () => fetchAll('payment_requests', 'row_key,content_hash,in_latest_file', 'row_key');

// ---------- writes ----------
export async function saveSettings(value) {
  check(await sb.from('settings').upsert({ key: 'app', value }, { onConflict: 'key' }));
}

export async function createUpload(meta) {
  const rows = check(await sb.from('uploads').insert(meta).select());
  return rows[0];
}
export async function finishUpload(id, patch) {
  check(await sb.from('uploads').update(patch).eq('id', id));
}

export async function upsertRequests(records, uploadId, onProgress) {
  const batch = 250;
  for (let i = 0; i < records.length; i += batch) {
    const chunk = records.slice(i, i + batch).map((r) => ({ ...r, in_latest_file: true, last_upload_id: uploadId }));
    check(await sb.from('payment_requests').upsert(chunk, { onConflict: 'row_key' }));
    onProgress?.(Math.min(i + batch, records.length), records.length);
  }
}

export async function markMissing(keys) {
  const batch = 100;
  for (let i = 0; i < keys.length; i += batch) {
    check(await sb.from('payment_requests').update({ in_latest_file: false, in_pending_sheet: false }).in('row_key', keys.slice(i, i + batch)));
  }
}

export async function saveLc(rec) {
  const rows = check(await sb.from('lc_details').upsert(rec, { onConflict: 'id' }).select());
  return rows[0];
}
export async function deleteLc(id) {
  check(await sb.from('lc_details').delete().eq('id', id));
}

export async function saveOverride(rowKey, status, note) {
  if (!status) {
    check(await sb.from('manual_updates').delete().eq('row_key', rowKey));
    return null;
  }
  const rows = check(await sb.from('manual_updates').upsert({ row_key: rowKey, status_override: status, note: note || null }, { onConflict: 'row_key' }).select());
  return rows[0];
}
export async function saveOverrides(rowKeys, status, note) {
  const payload = rowKeys.map((k) => ({ row_key: k, status_override: status, note }));
  return check(await sb.from('manual_updates').upsert(payload, { onConflict: 'row_key' }).select());
}

export async function addUser(email, role) {
  check(await sb.from('app_users').upsert({ email: email.toLowerCase().trim(), role }, { onConflict: 'email' }));
}
export async function setUserRole(email, role) {
  check(await sb.from('app_users').update({ role }).eq('email', email));
}
export async function removeUser(email) {
  check(await sb.from('app_users').delete().eq('email', email));
}
