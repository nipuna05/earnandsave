'use strict';
/* Earn and Save - personal, offline-first PWA. Data lives in IndexedDB on the device. */

const APP_VERSION = '1.4.0';
const SITE = 'https://nipuna05.github.io/earnandsave/';
const APK_URL = 'https://github.com/nipuna05/earnandsave/releases/latest/download/EarnAndSave.apk';
const NATIVE = !!(window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()); // running inside the Android APK
const isStandalone = () => NATIVE || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; // installed app, not a browser tab
const plug = n => window.Capacitor && Capacitor.Plugins && Capacitor.Plugins[n];
const hashId = k => { let h = 0; for (const c of String(k)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2147483647 || 1; }; // keep in sync with version.json when releasing

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => { const n = parseFloat(v); return isNaN(n) ? d : n; };
const sum = (a, f) => (a || []).reduce((t, x) => t + (+f(x) || 0), 0);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const D = s => new Date(s + 'T00:00:00');
const daysBetween = (a, b) => Math.round((D(b) - D(a)) / 864e5);
const addDays = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return ymd(d); };
const addMonths = (s, n) => { const d = D(s); d.setMonth(d.getMonth() + n); return ymd(d); };
const atTime = (s, hm) => { const [h, m] = (hm || '09:00').split(':'); const d = D(s); d.setHours(+h, +m, 0, 0); return d; };
const fmtDate = s => s ? D(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '-';
const money = n => `${st.settings.currency} ${(+n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const find = (c, id) => st[c].find(x => x.id === id);

/* ---------- built-in database (IndexedDB) ---------- */
const DB = {
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('earnandsave', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  },
  async get(k) {
    const db = await this.open();
    return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  },
  async set(k, v) {
    const db = await this.open();
    return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); });
  }
};

/* ---------- state ---------- */
const OLD_KEY = 'earnandsave.v1';
let st;
const defaults = () => ({
  settings: { currency: 'LKR', business: '', phone: '', email: '', dial: '94', remindDays: 2, notify: false, pin: '', autoCal: true, onboarded: false, created: Date.now(), lastBackup: 0, backupSnooze: 0 },
  customers: [], earnings: [], savings: [], loans: [], tasks: [], quotes: [], expenses: [], recurring: [], log: [],
  templates: defaultTemplates(), fired: {}, seq: { quote: 0 }
});
let saveTimer;
function save(rerender = true) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { DB.set('state', st).catch(() => toast('⚠ Could not save to device storage')); syncQueue(); checkNotifications(); }, 150);
  if (rerender) render();
}
async function load() {
  let data;
  try { data = await DB.get('state'); } catch (e) { }
  if (!data) { // one-time migration from older localStorage versions
    try { const old = localStorage.getItem(OLD_KEY); if (old) data = JSON.parse(old); } catch (e) { }
  }
  st = Object.assign(defaults(), data || {});
  st.settings = Object.assign(defaults().settings, st.settings);
  if (!st.settings.created) st.settings.created = Date.now();
  if (!data) await DB.set('state', st).catch(() => { });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { });
}

/* ---------- default message templates ---------- */
function defaultTemplates() {
  const t = (name, channel, subject, body) => ({ id: uid(), name, channel, subject, body });
  return [
    t('Payment reminder', 'sms', '', 'Hi {customer}, friendly reminder from {business}: balance {balance} for "{title}" is due on {due_date}. Thank you!'),
    t('Payment received', 'sms', '', 'Hi {customer}, we received {last_payment} for "{title}". Total paid {paid}, balance {balance}. Thank you! - {business}'),
    t('Payment receipt (email)', 'email', 'Payment receipt - {title}', 'Dear {customer},\n\nThank you. We have received your payment of {last_payment} for "{title}".\n\nTotal amount: {amount}\nTotal paid: {paid}\nBalance: {balance}\n\nKind regards,\n{business}\n{my_phone}'),
    t('Payment due (email)', 'email', 'Payment reminder - {title}', 'Dear {customer},\n\nThis is a kind reminder that the balance of {balance} for "{title}" is due on {due_date}.\n\nPlease let us know if you have any questions.\n\nKind regards,\n{business}\n{my_phone}'),
    t('Quotation (email)', 'email', 'Quotation {quote_no} from {business}', 'Dear {customer},\n\nThank you for your interest. Please find our quotation below.\n\n{quote_details}\n\nWe look forward to working with you.\n\nKind regards,\n{business}\n{my_phone}'),
    t('Quotation (SMS)', 'sms', '', 'Hi {customer}, quotation {quote_no} from {business}: total {quote_total}, valid until {valid_until}. Reply to confirm. {my_phone}'),
    t('Thank you / job done', 'email', 'Thank you - {business}', 'Dear {customer},\n\nThank you for choosing {business}. It was a pleasure working with you.\n\nKind regards,\n{business}'),
    t('Loan installment reminder', 'sms', '', 'Hi {customer}, reminder: loan installment {installment} is due on {due_date}. Remaining balance {balance}. - {business}'),
    t('General message', 'sms', '', 'Hi {customer}, ')
  ];
}

/* ---------- calculations ---------- */
const eTotal = e => (+e.actual > 0 ? +e.actual : +e.planned) || 0;
const ePaid = e => sum(e.payments, p => p.amount);
const eBal = e => Math.max(0, eTotal(e) - ePaid(e));
const eStatus = e => eBal(e) <= 0 && eTotal(e) > 0 ? 'paid' : ePaid(e) > 0 ? 'partial' : 'unpaid';
const lPayable = l => (+l.payable > 0 ? +l.payable : +l.principal) || 0;
const lPaid = l => sum(l.payments, p => p.amount);
const lBal = l => Math.max(0, lPayable(l) - lPaid(l));
const sTotal = g => sum(g.entries, x => x.amount);
const cust = id => find('customers', id);
const custName = id => (cust(id) || {}).name || '';
const qSub = q => sum(q.items, i => i.qty * i.price);
const qTotal = q => { const base = Math.max(0, qSub(q) - (+q.discount || 0)); return base + base * (+q.tax || 0) / 100; };

function dueLabel(due) {
  const d = daysBetween(today(), due);
  if (d < 0) return [`overdue ${-d}d`, 'overdue'];
  if (d === 0) return ['due today', 'today'];
  return [`in ${d}d`, 'soon'];
}

/* ---------- reminders ---------- */
function reminders() {
  const now = new Date(), T = today(), out = [], s = st.settings;
  const add = o => { if (o.fireAt <= now) out.push(o); };
  st.earnings.forEach(e => {
    if (eBal(e) <= 0 || !e.dueDate) return;
    const rd = num(e.remindDays, s.remindDays);
    add({ key: `e${e.id}${e.dueDate}${rd}`, icon: '💰', kind: 'Payment due', title: e.title, sub: `${custName(e.customerId) || 'No customer'} · balance ${money(eBal(e))}`, due: e.dueDate, fireAt: atTime(addDays(e.dueDate, -rd), '09:00'), view: 'earnings' });
  });
  st.loans.forEach(l => {
    if (lBal(l) <= 0 || !l.dueDate) return;
    const rd = num(l.remindDays, s.remindDays);
    add({ key: `l${l.id}${l.dueDate}${rd}`, icon: '🏦', kind: l.type === 'lent' ? 'Loan to collect' : 'Loan payment due', title: `${custName(l.customerId) || 'Loan'}`, sub: `installment ${money(l.installment || lBal(l))} · balance ${money(lBal(l))}`, due: l.dueDate, fireAt: atTime(addDays(l.dueDate, -rd), '09:00'), view: 'loans' });
  });
  st.tasks.forEach(t => {
    if (t.done) return;
    const rm = num(t.remind, -1);
    let fire;
    if (rm < 0) { if (t.date >= T) return; fire = atTime(t.date, '23:59'); }
    else fire = new Date(atTime(t.date, t.time || '09:00').getTime() - rm * 60000);
    add({ key: `t${t.id}${t.date}${t.time}${rm}`, icon: '✅', kind: 'Task', title: t.title, sub: (t.time ? t.time + ' · ' : '') + (t.desc || ''), due: t.date, fireAt: fire, view: 'tasks' });
  });
  return out.sort((a, b) => a.due.localeCompare(b.due));
}
async function notifyNow(title, body, tag) { // show a notification right now (web or Android app)
  if (NATIVE) { try { await plug('LocalNotifications').schedule({ notifications: [{ id: hashId(tag), title, body, schedule: { at: new Date(Date.now() + 1500) } }] }); } catch (e) { } }
  else notify(title, body, tag);
}
async function notify(title, body, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) reg.showNotification(title, { body, tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' });
    else new Notification(title, { body, tag });
  } catch (e) { }
}
/* Notification schedule: built from data, mirrored into IndexedDB so the service worker can fire it in the background. */
function notifItems() {
  const out = [], s = st.settings, DAY = 864e5;
  const push = (key, title, body, at) => out.push({ key, title, body, at: at.getTime() });
  const dueBased = (id, due, rd, title, what) => {
    const before = atTime(addDays(due, -rd), '09:00');
    if (rd > 0) push(`${id}:${due}:b${rd}`, `⏰ ${title}`, `${what} · due in ${rd} day${rd > 1 ? 's' : ''} (${fmtDate(due)})`, before);
    push(`${id}:${due}:d0`, `🔔 ${title}`, `${what} · due TODAY`, atTime(due, '09:00'));
    push(`${id}:${due}:o1`, `❗ ${title}`, `${what} · OVERDUE since ${fmtDate(due)}`, atTime(addDays(due, 1), '09:00'));
  };
  st.earnings.forEach(e => { if (eBal(e) > 0 && e.dueDate) dueBased('e' + e.id, e.dueDate, num(e.remindDays, s.remindDays), `Payment due: ${e.title}`, `${custName(e.customerId) || 'Customer'} owes ${money(eBal(e))}`); });
  st.loans.forEach(l => { if (lBal(l) > 0 && l.dueDate) dueBased('l' + l.id, l.dueDate, num(l.remindDays, s.remindDays), `${l.type === 'lent' ? 'Loan to collect' : 'Loan payment due'}: ${custName(l.customerId) || 'Loan'}`, `Installment ${money(l.installment || lBal(l))} · balance ${money(lBal(l))}`); });
  st.tasks.forEach(t => {
    if (t.done) return;
    const rm = num(t.remind, -1), when = atTime(t.date, t.time || '09:00');
    push(`t${t.id}:${t.date}:${t.time}:${rm}`, `✅ Task: ${t.title}`, `${t.time ? 'at ' + t.time + ' · ' : ''}${t.desc || fmtDate(t.date)}`, new Date(when.getTime() - Math.max(0, rm) * 6e4));
  });
  return out;
}
async function checkNotifications() {
  if (!st) return;
  let sent = (await DB.get('sent').catch(() => null)) || {}, changed = false;
  const now = Date.now();
  notifItems().forEach(i => {
    if (i.at > now || sent[i.key]) return;
    sent[i.key] = now; changed = true;
    if (now - i.at < 2 * 864e5 && !NATIVE) notify(i.title, i.body, i.key); // skip stale ones (e.g. after a long gap)
  });
  if (changed) {
    const k = Object.keys(sent); if (k.length > 600) k.sort((a, b) => sent[a] - sent[b]).slice(0, 300).forEach(x => delete sent[x]);
    await DB.set('sent', sent).catch(() => { }); updateBadge();
  }
}
async function syncQueue() { // lets the service worker (web) or Android alarms (APK) fire reminders while the app is closed
  try { await DB.set('queue', notifItems().filter(i => i.at > Date.now() - 2 * 864e5)); } catch (e) { }
  if (NATIVE) nativeSchedule();
}
async function nativeSchedule() {
  const LN = plug('LocalNotifications'); if (!LN || !st.settings.notify) return;
  try {
    const pend = await LN.getPending(); if (pend.notifications.length) await LN.cancel({ notifications: pend.notifications });
    const now = Date.now(), items = notifItems().filter(i => i.at > now).sort((a, b) => a.at - b.at).slice(0, 200);
    if (items.length) await LN.schedule({ notifications: items.map(i => ({ id: hashId(i.key), title: i.title, body: i.body, schedule: { at: new Date(i.at), allowWhileIdle: true } })) });
  } catch (e) { }
}
async function registerBackground() {
  if (NATIVE) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (reg.periodicSync && Notification.permission === 'granted') await reg.periodicSync.register('eas-check', { minInterval: 60 * 60 * 1000 });
  } catch (e) { }
}
function updateBadge() {
  const n = reminders().length, a = $('#nav a[data-r=home] .bd'), el = $('#nav a[data-r=home]');
  if (!el) return;
  if (a) a.remove();
  if (n) el.insertAdjacentHTML('beforeend', `<span class="bd">${n}</span>`);
  if (updState()) ['a[data-r=updates]', 'a.more'].forEach(q => { const x = $('#nav ' + q); if (x && !$('.bd', x)) x.insertAdjacentHTML('beforeend', `<span class="bd">${updState() === 'mandatory' ? '!' : '1'}</span>`); });
  if (navigator.setAppBadge) { n ? navigator.setAppBadge(n).catch(() => { }) : navigator.clearAppBadge().catch(() => { }); }
}

/* ---------- UI primitives ---------- */
function toast(msg) { const t = $('#toast'); t.classList.remove('act'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }
function F(name, label, o = {}) {
  const v = o.value ?? ''; let inp;
  if (o.type === 'select') inp = `<select name="${name}" ${o.chg ? `data-chg="${o.chg}"` : ''}>${o.options.map(x => { const [val, txt] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(txt)}</option>`; }).join('')}</select>`;
  else if (o.type === 'textarea') inp = `<textarea name="${name}" rows="${o.rows || 3}" placeholder="${esc(o.ph || '')}">${esc(v)}</textarea>`;
  else inp = `<input name="${name}" type="${o.type || 'text'}" value="${esc(v)}" ${o.req ? 'required' : ''} ${o.type === 'number' ? 'step="any" min="0" inputmode="decimal"' : ''} placeholder="${esc(o.ph || '')}">`;
  return `<label class="fld ${o.half ? 'half' : ''}"><span>${label}${o.req ? ' *' : ''}</span>${inp}</label>`;
}
function modal({ title, body, okText = 'Save', onSubmit, hideOk }) {
  const root = $('#modal');
  root.innerHTML = `<div class="backdrop" data-act="closeModal"></div><form class="sheet"><header><h3>${esc(title)}</h3><button type="button" class="x" data-act="closeModal">✕</button></header><div class="body">${body}</div><footer>${hideOk ? '' : `<button type="button" class="btn ghost" data-act="closeModal">Cancel</button><button class="btn primary">${okText}</button>`}</footer></form>`;
  root.classList.add('open');
  const form = $('form', root);
  form.onsubmit = e => { e.preventDefault(); if (onSubmit && onSubmit(Object.fromEntries(new FormData(form)), form) === false) return; closeModal(); };
  setTimeout(() => { const i = form.querySelector('input:not([type=hidden]):not([type=checkbox]),select,textarea'); i && i.focus(); }, 60);
  return form;
}
function closeModal() { const r = $('#modal'); r.classList.remove('open'); r.innerHTML = ''; }
const custOptions = () => [['', '— none —'], ...st.customers.map(c => [c.id, c.name])];
function resolveCustomer(d) {
  if (d.newCustomer && d.newCustomer.trim()) {
    const c = { id: uid(), name: d.newCustomer.trim(), phone: '', email: '' };
    st.customers.push(c); return c.id;
  }
  return d.customerId || '';
}
const custFields = (cur) => F('customerId', 'Customer', { type: 'select', options: custOptions(), value: cur, half: true }) + F('newCustomer', '…or new customer name', { half: true });
const empty = m => `<div class="empty">${m}</div>`;
const bar = (p) => `<div class="bar"><i style="width:${Math.max(0, Math.min(100, p))}%"></i></div>`;

/* ---------- actions registry ---------- */
const A = {};
document.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const fn = A[t.dataset.act];
  if (fn) { if (t.tagName === 'A' && t.getAttribute('href') === '#') e.preventDefault(); fn(t.dataset, t, e); }
});
document.addEventListener('change', e => { const t = e.target.closest('[data-chg]'); if (t && A[t.dataset.chg]) A[t.dataset.chg](t.dataset, t, e); });
document.addEventListener('input', e => { const t = e.target.closest('[data-inp]'); if (t) compose[t.dataset.inp] = t.value; });
A.closeModal = closeModal;

/* ---------- views ---------- */
const V = {};
const NAV = [['home', '🏠', 'Home'], ['earnings', '💰', 'Earnings'], ['loans', '🏦', 'Loans'], ['tasks', '✅', 'Tasks'], ['expenses', '💸', 'Expenses'], ['recurring', '🔁', 'Recurring'], ['reports', '📊', 'Profit'], ['savings', '🐷', 'Savings'], ['customers', '👥', 'Customers'], ['messages', '💬', 'Messages'], ['quotes', '🧾', 'Quotations'], ['updates', '⬆️', 'Updates'], ['help', '❓', 'Help'], ['settings', '⚙️', 'Settings']];
const MAIN = ['home', 'earnings', 'loans', 'tasks'];
let route = 'home', filter = 'all';

function render() {
  if (!st) return;
  const h = location.hash.replace(/^#\/?/, '').split('?')[0] || 'home';
  route = V[h] ? h : 'home';
  $('#nav').innerHTML = NAV.filter(n => n[0] !== 'updates' || isStandalone()).map(([k, em, lb]) => `<a href="#/${k}" data-r="${k}" class="${k === route || (k === 'more' && !MAIN.includes(route)) ? 'on' : ''} ${MAIN.includes(k) ? '' : 'nsec'}"><span class="em">${em}</span>${lb}</a>`).join('') +
    `<a href="#/more" class="more ${!MAIN.includes(route) ? 'on' : ''}"><span class="em">☰</span>More</a>`;
  $('#view').innerHTML = V[route]();
  updateBadge();
}
window.addEventListener('hashchange', () => { filter = 'all'; render(); window.scrollTo(0, 0); });

V.more = () => `<div class="top"><h1>More</h1></div><div class="more-grid">${NAV.filter(n => !MAIN.includes(n[0]) && (n[0] !== 'updates' || isStandalone())).map(([k, em, lb]) => `<a href="#/${k}"><span class="em">${em}</span>${lb}</a>`).join('')}</div>`;

/* Home */
V.home = () => {
  const T = today(), ym = T.slice(0, 7), s = st.settings;
  const mE = st.earnings.filter(e => (e.date || '').startsWith(ym));
  const planned = sum(mE, e => e.planned), actual = sum(mE, eTotal);
  const received = sum(st.earnings.flatMap(e => e.payments), p => (p.date || '').startsWith(ym) ? p.amount : 0);
  const toCollect = sum(st.earnings, eBal);
  const monthExp = sum(st.expenses, x => (x.date || '').startsWith(ym) ? x.amount : 0);
  const owe = sum(st.loans.filter(l => l.type === 'borrowed'), lBal), lent = sum(st.loans.filter(l => l.type === 'lent'), lBal);
  const saved = sum(st.savings, sTotal);
  const rem = reminders();
  const tt = st.tasks.filter(t => !t.done && t.date === T);
  const pct = planned ? actual / planned * 100 : 0;
  return `
  <div class="top"><div class="grow"><h1>${s.business ? esc(s.business) : 'Earn & Save'}</h1><div class="sub">${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</div></div>
    <button class="btn primary" data-act="addEarning">+ Earning</button><button class="btn" data-act="addTask">+ Task</button></div>
  <div class="grid">
    <div class="card stat"><div class="k">Received this month</div><div class="v good">${money(received)}</div><div class="s">cash actually paid to you</div></div>
    <div class="card stat"><div class="k">Expenses this month</div><div class="v bad">${money(monthExp)}</div><div class="s">money spent</div></div>
    <div class="card stat"><div class="k">Profit this month</div><div class="v ${received - monthExp >= 0 ? 'good' : 'bad'}">${money(received - monthExp)}</div><div class="s">received − expenses</div></div>
    <div class="card stat"><div class="k">To collect</div><div class="v warn">${money(toCollect)}</div><div class="s">unpaid customer balances</div></div>
    <div class="card stat"><div class="k">Savings</div><div class="v info">${money(saved)}</div><div class="s">${st.savings.length} goal(s)</div></div>
    <div class="card stat"><div class="k">I owe (loans)</div><div class="v bad">${money(owe)}</div><div class="s">${lent ? 'others owe me ' + money(lent) : 'borrowed balance'}</div></div>
  </div>
  <div class="card" style="margin-top:12px"><h3>This month: planned vs actual</h3>
    <div class="kv"><span>Planned <b>${money(planned)}</b></span><span>Actual <b>${money(actual)}</b></span><span>Difference <b class="${actual >= planned ? 'good' : 'bad'}">${actual >= planned ? '+' : ''}${money(actual - planned)}</b></span></div>${bar(pct)}<div class="sub">${planned ? Math.round(pct) + '% of plan' : 'Add earnings with a planned amount to see progress'}</div></div>
  ${(NATIVE ? !st.settings.notify : ('Notification' in window && Notification.permission === 'default')) ? `<div class="card row sp" style="margin-top:12px"><div class="grow"><div class="ttl">🔔 Get notified before due dates</div><div class="sub">Enable notifications for payment, loan and task reminders.</div></div><button class="btn primary small" data-act="enableNotif">Enable</button></div>` : ''}
  ${updState() ? `<a class="alert ${updState() === 'mandatory' ? 'overdue' : ''}" href="#/updates" style="text-decoration:none;color:inherit;margin-top:12px"><span class="em">⬆️</span><div class="grow"><div class="ttl">Update ${upd.info.version} available</div><div class="sub">${updState() === 'mandatory' ? 'Mandatory update' : 'Optional update'} · tap to view</div></div></a>` : ''}
  ${backupDue() ? `<div class="card row sp" style="margin-top:12px;border-left:4px solid var(--acc)"><div class="grow"><div class="ttl">💾 Back up your data</div><div class="sub">Last backup: ${backupAge()}. Your data lives only on this device.</div></div><button class="btn primary small" data-act="backup">Back up</button><button class="btn small" data-act="snoozeBackup">Later</button></div>` : ''}
  <div class="sec">🔔 Reminders (${rem.length})</div>
  <div class="list">${rem.length ? rem.map(r => { const [l, c] = dueLabel(r.due); return `<a class="alert ${c}" href="#/${r.view}" style="text-decoration:none;color:inherit"><span class="em">${r.icon}</span><div class="grow"><div class="ttl">${esc(r.title)}</div><div class="sub">${esc(r.kind)} · ${esc(r.sub)}</div></div><span class="pill ${c}">${l}</span></a>`; }).join('') : empty('Nothing due. You are all caught up 🎉')}</div>
  <div class="sec">Today's tasks</div>
  <div class="list">${tt.length ? tt.map(taskCard).join('') : empty('No tasks for today')}</div>`;
};

/* Earnings */
V.earnings = () => {
  let list = [...st.earnings].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  if (filter !== 'all') list = list.filter(e => eStatus(e) === filter);
  const chips = ['all', 'unpaid', 'partial', 'paid'].map(f => `<button class="chip ${filter === f ? 'on' : ''}" data-act="setFilter" data-f="${f}">${f[0].toUpperCase() + f.slice(1)}</button>`).join('');
  return `<div class="top"><h1>Earnings</h1><button class="btn primary" data-act="addEarning">+ New earning</button></div>
  <div class="chips">${chips}</div>
  <div class="grid two">${list.length ? list.map(earningCard).join('') : `<div style="grid-column:1/-1">${empty('No earnings yet. Add a job or sale, set the planned amount, then record payments as customers pay.')}</div>`}</div>`;
};
function earningCard(e) {
  const tot = eTotal(e), paid = ePaid(e), bal = eBal(e), s = eStatus(e);
  const diff = (+e.actual > 0) ? e.actual - e.planned : null;
  const due = e.dueDate && bal > 0 ? dueLabel(e.dueDate) : null;
  return `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${esc(e.title)}</div><div class="sub">${esc(custName(e.customerId) || 'No customer')} · ${fmtDate(e.date)}</div></div><span class="pill ${s}">${s}</span></div>
  <div class="kv" style="margin-top:8px"><span>Planned <b>${money(e.planned)}</b></span><span>Actual <b>${+e.actual > 0 ? money(e.actual) : '—'}</b></span>${diff !== null ? `<span class="${diff >= 0 ? 'good' : 'bad'}"><b>${diff >= 0 ? '+' : ''}${money(diff)}</b></span>` : ''}</div>
  ${bar(tot ? paid / tot * 100 : 0)}
  <div class="kv"><span>Paid <b class="good">${money(paid)}</b></span><span>Balance <b class="${bal ? 'bad' : ''}">${money(bal)}</b></span>${due ? `<span>Due ${fmtDate(e.dueDate)} <span class="pill ${due[1]}">${due[0]}</span></span>` : ''}</div>
  ${e.notes ? `<div class="sub" style="margin-top:6px">${esc(e.notes)}</div>` : ''}
  <div class="acts">${bal > 0 ? `<button class="btn small primary" data-act="receive" data-id="${e.id}">💵 Receive payment</button>` : ''}
  ${bal > 0 && e.dueDate ? `<button class="btn small" data-act="addCal" data-k="earning" data-id="${e.id}">📅 Calendar</button>` : ''}
  <button class="btn small" data-act="msgEarning" data-id="${e.id}">💬 Message</button>
  <button class="btn small" data-act="hist" data-c="earnings" data-id="${e.id}">History</button>
  <button class="btn small" data-act="editEarning" data-id="${e.id}">Edit</button>
  <button class="btn small danger" data-act="del" data-c="earnings" data-id="${e.id}">Delete</button></div></div>`;
}
A.addEarning = () => earningForm();
A.editEarning = d => earningForm(d.id);
A.setFilter = d => { filter = d.f; render(); };
function earningForm(id, preset) {
  const e = id ? find('earnings', id) : Object.assign({ date: today(), remindDays: st.settings.remindDays }, preset || {});
  modal({
    title: id ? 'Edit earning' : 'New earning',
    body: F('title', 'What is it for? (job / sale / service)', { req: true, value: e.title }) + custFields(e.customerId) +
      F('date', 'Date', { type: 'date', value: e.date, req: true, half: true }) + F('dueDate', 'Payment due date', { type: 'date', value: e.dueDate, half: true }) +
      F('planned', 'Planned amount', { type: 'number', value: e.planned, req: true, half: true }) + F('actual', 'Actual amount (when known)', { type: 'number', value: e.actual, half: true }) +
      F('remindDays', 'Remind me (days before due)', { type: 'number', value: e.remindDays, half: true }) + F('notes', 'Notes', { type: 'textarea', value: e.notes, rows: 2 }),
    onSubmit: d => {
      const rec = { title: d.title.trim(), customerId: resolveCustomer(d), date: d.date, dueDate: d.dueDate, planned: num(d.planned), actual: d.actual === '' ? '' : num(d.actual), remindDays: num(d.remindDays, st.settings.remindDays), notes: d.notes };
      const rid = id || uid();
      if (id) Object.assign(e, rec); else st.earnings.push(Object.assign({ id: rid, payments: [] }, rec));
      save(); toast('Saved'); offerCal('earning', rid, rec.dueDate);
    }
  });
}
A.receive = d => {
  const e = find('earnings', d.id), bal = eBal(e);
  const f = modal({
    title: 'Receive payment', okText: 'Record payment',
    body: `<div class="help"><b>${esc(e.title)}</b> · total ${money(eTotal(e))} · paid ${money(ePaid(e))} · <b>balance ${money(bal)}</b></div>
    <div class="quick"><button type="button" class="btn" data-act="qp" data-v="${bal}">Full ${money(bal)}</button><button type="button" class="btn" data-act="qp" data-v="${+(bal / 2).toFixed(2)}">Half</button><button type="button" class="btn" data-act="qp" data-v="${+(bal / 4).toFixed(2)}">25%</button></div>` +
      F('amount', 'Amount received', { type: 'number', req: true, value: bal, half: true }) + F('date', 'Date', { type: 'date', value: today(), half: true }) + F('note', 'Note (cash / bank / ...)') +
      `<label class="help"><input type="checkbox" name="receipt" checked> Prepare a receipt message for the customer</label>`,
    onSubmit: v => {
      const amt = num(v.amount);
      if (amt <= 0) { toast('Enter an amount'); return false; }
      e.payments.push({ id: uid(), date: v.date, amount: amt, note: v.note });
      save(); toast(eBal(e) <= 0 ? '✔ Fully paid' : 'Partial payment recorded');
      if (v.receipt) setTimeout(() => startCompose({ customerId: e.customerId, ctx: { type: 'earning', id: e.id }, tpl: 'Payment received' }), 50);
    }
  });
};
A.qp = (d, t) => { const i = $('input[name=amount]', t.closest('form')); if (i) i.value = d.v; };
A.msgEarning = d => { const e = find('earnings', d.id); startCompose({ customerId: e.customerId, ctx: { type: 'earning', id: e.id }, tpl: eBal(e) > 0 ? 'Payment reminder' : 'Payment received' }); };

/* history (payments / entries) */
const FIELD = { earnings: 'payments', loans: 'payments', savings: 'entries' };
A.hist = d => {
  const it = find(d.c, d.id), arr = it[FIELD[d.c]];
  modal({
    title: 'History', hideOk: true,
    body: (arr.length ? `<div class="quick"><button type="button" class="btn" data-act="emailHist" data-ch="email" data-c="${d.c}" data-id="${d.id}">✉️ Email this history</button><button type="button" class="btn" data-act="emailHist" data-ch="sms" data-c="${d.c}" data-id="${d.id}">📱 SMS</button></div>` : '') + (arr.length ? [...arr].reverse().map(p => `<div class="hrow"><div><b class="${p.amount < 0 ? 'bad' : 'good'}">${money(p.amount)}</b><div class="sub">${fmtDate(p.date)} ${esc(p.note || '')}</div></div><span class="row">${d.c === 'earnings' ? `<button type="button" class="btn small" data-act="receipt" data-id="${d.id}" data-eid="${p.id}">🧾 Receipt</button>` : ''}<button type="button" class="btn small danger" data-act="delEntry" data-c="${d.c}" data-id="${d.id}" data-eid="${p.id}">Remove</button></span></div>`).join('') : '<div class="help">Nothing recorded yet.</div>')
  });
};
A.emailHist = d => {
  const it = find(d.c, d.id), arr = it[FIELD[d.c]];
  const name = d.c === 'earnings' ? it.title : d.c === 'loans' ? (custName(it.customerId) || 'Loan') : it.name;
  const lines = arr.map(p => `${fmtDate(p.date)}   ${money(p.amount)}   ${p.note || ''}`.trim());
  let tot = '';
  if (d.c === 'earnings') tot = `\nTotal amount: ${money(eTotal(it))}\nTotal paid: ${money(ePaid(it))}\nBalance: ${money(eBal(it))}`;
  if (d.c === 'loans') tot = `\nTotal to repay: ${money(lPayable(it))}\nTotal paid: ${money(lPaid(it))}\nBalance: ${money(lBal(it))}`;
  if (d.c === 'savings') tot = `\nTotal saved: ${money(sTotal(it))}`;
  const who = custName(it.customerId);
  const body = `${who ? 'Dear ' + who + ',\n\n' : ''}${d.c === 'savings' ? 'Savings' : 'Payment'} history for "${name}":\n\n${lines.join('\n')}\n${tot}\n\n${st.settings.business || ''} ${st.settings.phone || ''}`.trim();
  closeModal();
  startCompose({ customerId: it.customerId || '', channel: d.ch, subject: `Payment history - ${name}`, body });
};
A.delEntry = d => { const it = find(d.c, d.id), k = FIELD[d.c]; it[k] = it[k].filter(x => x.id !== d.eid); save(); A.hist(d); };
A.del = d => { if (!confirm('Delete this item? This cannot be undone.')) return; st[d.c] = st[d.c].filter(x => x.id !== d.id); save(); toast('Deleted'); };

/* Loans */
V.loans = () => {
  const list = [...st.loans].sort((a, b) => (a.dueDate || '9').localeCompare(b.dueDate || '9'));
  return `<div class="top"><h1>Loans</h1><button class="btn primary" data-act="addLoan">+ New loan</button></div>
  <div class="grid two">${list.length ? list.map(l => {
    const bal = lBal(l), pay = lPayable(l), due = l.dueDate && bal > 0 ? dueLabel(l.dueDate) : null;
    return `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${esc(custName(l.customerId) || 'Loan')}</div><div class="sub">${l.type === 'lent' ? 'I lent (they owe me)' : 'I borrowed (I owe)'} · from ${fmtDate(l.date)}</div></div><span class="pill ${bal <= 0 ? 'paid' : l.type === 'lent' ? 'info' : 'unpaid'}">${bal <= 0 ? 'settled' : l.type}</span></div>
    ${bar(pay ? lPaid(l) / pay * 100 : 0)}
    <div class="kv"><span>Total <b>${money(pay)}</b></span><span>Paid <b class="good">${money(lPaid(l))}</b></span><span>Balance <b class="bad">${money(bal)}</b></span></div>
    <div class="kv" style="margin-top:4px">${+l.installment ? `<span>Installment <b>${money(l.installment)}</b> ${l.freq === 'monthly' ? '/ month' : ''}</span>` : ''}${due ? `<span>Next due ${fmtDate(l.dueDate)} <span class="pill ${due[1]}">${due[0]}</span></span>` : ''}</div>
    ${l.notes ? `<div class="sub" style="margin-top:6px">${esc(l.notes)}</div>` : ''}
    <div class="acts">${bal > 0 ? `<button class="btn small primary" data-act="payLoan" data-id="${l.id}">Record payment</button>` : ''}${l.type === 'lent' && l.customerId ? `<button class="btn small" data-act="msgLoan" data-id="${l.id}">💬 Remind</button>` : ''}${bal > 0 && l.dueDate ? `<button class="btn small" data-act="addCal" data-k="loan" data-id="${l.id}">📅 Calendar</button>` : ''}<button class="btn small" data-act="hist" data-c="loans" data-id="${l.id}">History</button><button class="btn small" data-act="editLoan" data-id="${l.id}">Edit</button><button class="btn small danger" data-act="del" data-c="loans" data-id="${l.id}">Delete</button></div></div>`;
  }).join('') : `<div style="grid-column:1/-1">${empty('No loans tracked. Add money you borrowed or lent, set the installment and due date.')}</div>`}</div>`;
};
A.addLoan = () => loanForm(); A.editLoan = d => loanForm(d.id);
function loanForm(id) {
  const l = id ? find('loans', id) : { type: 'borrowed', date: today(), freq: 'monthly', remindDays: st.settings.remindDays };
  modal({
    title: id ? 'Edit loan' : 'New loan',
    body: F('type', 'Type', { type: 'select', options: [['borrowed', 'I borrowed (I owe)'], ['lent', 'I lent (they owe me)']], value: l.type }) +
      F('customerId', 'Person / company', { type: 'select', options: custOptions(), value: l.customerId, half: true }) + F('newCustomer', '…or new name', { half: true, req: !id && !st.customers.length }) +
      F('principal', 'Amount', { type: 'number', req: true, value: l.principal, half: true }) + F('payable', 'Total to repay (with interest)', { type: 'number', value: l.payable, half: true }) +
      F('date', 'Loan date', { type: 'date', value: l.date, half: true }) + F('installment', 'Installment amount', { type: 'number', value: l.installment, half: true }) +
      F('freq', 'Repeats', { type: 'select', options: [['monthly', 'Monthly'], ['once', 'One time']], value: l.freq, half: true }) + F('dueDate', 'Next due date', { type: 'date', value: l.dueDate, half: true }) +
      F('remindDays', 'Remind me (days before due)', { type: 'number', value: l.remindDays, half: true }) + F('notes', 'Notes', { type: 'textarea', rows: 2, value: l.notes }),
    onSubmit: d => {
      const cid = resolveCustomer(d);
      const rec = { type: d.type, customerId: cid, principal: num(d.principal), payable: d.payable === '' ? '' : num(d.payable), date: d.date, installment: num(d.installment), freq: d.freq, dueDate: d.dueDate, remindDays: num(d.remindDays, st.settings.remindDays), notes: d.notes };
      const rid = id || uid();
      if (id) Object.assign(l, rec); else st.loans.push(Object.assign({ id: rid, payments: [] }, rec));
      save(); toast('Saved'); offerCal('loan', rid, rec.dueDate);
    }
  });
}
A.payLoan = d => {
  const l = find('loans', d.id);
  modal({
    title: 'Record loan payment', okText: 'Record',
    body: `<div class="help">Balance ${money(lBal(l))}${l.dueDate ? ' · due ' + fmtDate(l.dueDate) : ''}</div>` + F('amount', 'Amount', { type: 'number', req: true, value: l.installment || lBal(l), half: true }) + F('date', 'Date', { type: 'date', value: today(), half: true }) + F('note', 'Note') +
      (l.freq === 'monthly' && l.dueDate ? `<label class="help"><input type="checkbox" name="adv" checked> Move next due date forward 1 month</label>` : ''),
    onSubmit: v => {
      const a = num(v.amount); if (a <= 0) { toast('Enter an amount'); return false; }
      l.payments.push({ id: uid(), date: v.date, amount: a, note: v.note });
      if (v.adv && lBal(l) > 0) l.dueDate = addMonths(l.dueDate, 1);
      save(); toast(lBal(l) <= 0 ? '✔ Loan settled' : 'Payment recorded');
    }
  });
};
A.msgLoan = d => { const l = find('loans', d.id); startCompose({ customerId: l.customerId, ctx: { type: 'loan', id: l.id }, tpl: 'Loan installment reminder' }); };

/* Tasks */
function taskCard(t) {
  const [lbl, c] = t.done ? ['done', 'done'] : dueLabel(t.date);
  const rm = { '-1': 'no reminder', 0: 'at time', 15: '15 min before', 60: '1 hour before', 1440: '1 day before' }[num(t.remind, -1)] || '';
  return `<div class="card task ${t.done ? 'done' : ''}"><input type="checkbox" ${t.done ? 'checked' : ''} data-chg="toggleTask" data-id="${t.id}"><div class="grow"><div class="row sp"><div class="ttl">${esc(t.title)}</div><span class="pill ${c}">${lbl}</span></div>
  <div class="sub">${fmtDate(t.date)}${t.time ? ' · ' + t.time : ''}${rm && num(t.remind, -1) >= 0 ? ' · 🔔 ' + rm : ''}</div>${t.desc ? `<div style="margin-top:4px">${esc(t.desc)}</div>` : ''}
  <div class="acts">${t.done ? '' : `<button class="btn small" data-act="addCal" data-k="task" data-id="${t.id}">📅 Calendar</button>`}<button class="btn small" data-act="editTask" data-id="${t.id}">Edit</button><button class="btn small danger" data-act="del" data-c="tasks" data-id="${t.id}">Delete</button></div></div></div>`;
}
V.tasks = () => {
  const T = today(), open = st.tasks.filter(t => !t.done).sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  const g = [['Overdue', open.filter(t => t.date < T)], ['Today', open.filter(t => t.date === T)], ['Upcoming', open.filter(t => t.date > T)], ['Done', st.tasks.filter(t => t.done).slice(-20).reverse()]];
  return `<div class="top"><h1>Tasks / To-do</h1><button class="btn primary" data-act="addTask">+ New task</button></div>` +
    (st.tasks.length ? g.filter(x => x[1].length).map(([n, a]) => `<div class="sec">${n} (${a.length})</div><div class="list">${a.map(taskCard).join('')}</div>`).join('') : empty('No tasks yet. Add a task with a date, description and reminder.'));
};
A.addTask = () => taskForm(); A.editTask = d => taskForm(d.id);
A.toggleTask = (d, t) => { find('tasks', d.id).done = t.checked; save(); };
function taskForm(id) {
  const t = id ? find('tasks', id) : { date: today(), remind: 60 };
  modal({
    title: id ? 'Edit task' : 'New task',
    body: F('title', 'Task', { req: true, value: t.title }) + F('date', 'Date', { type: 'date', req: true, value: t.date, half: true }) + F('time', 'Time (optional)', { type: 'time', value: t.time, half: true }) +
      F('desc', 'Description', { type: 'textarea', value: t.desc }) +
      F('remind', 'Reminder', { type: 'select', value: num(t.remind, -1), options: [[-1, 'No reminder'], [0, 'At the time'], [15, '15 minutes before'], [60, '1 hour before'], [1440, '1 day before']] }) +
      `<div class="help">Without a time, the reminder uses 9:00 AM. Alerts show in the app and as notifications if you enable them in Settings. Use Settings → Export to calendar for alarms even when the app is closed.</div>`,
    onSubmit: d => {
      const rec = { title: d.title.trim(), date: d.date, time: d.time, desc: d.desc, remind: num(d.remind, -1) };
      const rid = id || uid();
      if (id) Object.assign(t, rec); else st.tasks.push(Object.assign({ id: rid, done: false }, rec));
      save(); toast('Saved'); offerCal('task', rid, rec.date);
    }
  });
}

/* Expenses & Profit */
const CATS = ['Materials / stock', 'Transport', 'Rent', 'Utilities / bills', 'Labour / salary', 'Food', 'Marketing', 'Tools / equipment', 'Loan interest / fees', 'Other'];
let period = 'month';
const inP = d => period === 'all' || (d || '').startsWith(period === 'month' ? today().slice(0, 7) : today().slice(0, 4));
const periodChips = () => `<div class="chips">${[['month', 'This month'], ['year', 'This year'], ['all', 'All time']].map(([k, l]) => `<button class="chip ${period === k ? 'on' : ''}" data-act="setPeriod" data-p="${k}">${l}</button>`).join('')}</div>`;
A.setPeriod = d => { period = d.p; render(); };
V.expenses = () => {
  const list = st.expenses.filter(x => inP(x.date)).sort((a, b) => b.date.localeCompare(a.date));
  return `<div class="top"><h1>Expenses</h1><button class="btn primary" data-act="addExp">+ New expense</button></div>${periodChips()}
  <div class="card stat" style="margin-bottom:12px"><div class="k">Total expenses</div><div class="v bad">${money(sum(list, x => x.amount))}</div></div>
  <div class="list">${list.length ? list.map(x => `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${esc(x.title)}</div><div class="sub">${fmtDate(x.date)} · ${esc(x.category)}${x.notes ? ' · ' + esc(x.notes) : ''}</div></div><b class="bad">${money(x.amount)}</b></div>
  <div class="acts"><button class="btn small" data-act="editExp" data-id="${x.id}">Edit</button><button class="btn small danger" data-act="del" data-c="expenses" data-id="${x.id}">Delete</button></div></div>`).join('') : empty('No expenses recorded for this period. Add materials, transport, rent, bills… so profit is accurate.')}</div>`;
};
A.addExp = () => expForm(); A.editExp = d => expForm(d.id);
function expForm(id) {
  const x = id ? find('expenses', id) : { date: today(), category: CATS[0] };
  modal({
    title: id ? 'Edit expense' : 'New expense',
    body: F('title', 'What did you spend on?', { req: true, value: x.title }) + F('amount', 'Amount', { type: 'number', req: true, value: x.amount, half: true }) + F('date', 'Date', { type: 'date', req: true, value: x.date, half: true }) +
      F('category', 'Category', { type: 'select', options: CATS, value: x.category }) + F('notes', 'Notes', { value: x.notes }),
    onSubmit: d => { const rec = { title: d.title.trim(), amount: num(d.amount), date: d.date, category: d.category, notes: d.notes }; if (id) Object.assign(x, rec); else st.expenses.push(Object.assign({ id: uid() }, rec)); save(); toast('Saved'); }
  });
}
function reportData() {
  const pays = st.earnings.flatMap(e => e.payments.map(p => ({ date: p.date, amount: p.amount }))).filter(p => inP(p.date));
  const exps = st.expenses.filter(x => inP(x.date)), jobs = st.earnings.filter(e => inP(e.date));
  const income = sum(pays, p => p.amount), expense = sum(exps, x => x.amount), billed = sum(jobs, eTotal), planned = sum(jobs, e => e.planned);
  const months = {};
  pays.forEach(p => { const m = p.date.slice(0, 7); (months[m] = months[m] || { i: 0, x: 0 }).i += p.amount; });
  exps.forEach(x => { const m = x.date.slice(0, 7); (months[m] = months[m] || { i: 0, x: 0 }).x += x.amount; });
  const cats = {}; exps.forEach(x => cats[x.category] = (cats[x.category] || 0) + x.amount);
  return { income, expense, profit: income - expense, billed, planned, expected: billed - expense, outstanding: sum(jobs, eBal), months, cats };
}
const periodName = () => period === 'month' ? new Date().toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : period === 'year' ? 'Year ' + today().slice(0, 4) : 'All time';
V.reports = () => {
  const r = reportData(), margin = r.income ? r.profit / r.income * 100 : 0;
  const ms = Object.keys(r.months).sort().reverse();
  return `<div class="top"><h1>Income &amp; Profit</h1><button class="btn" data-act="emailReport">✉️ Email report</button></div>${periodChips()}
  <div class="grid">
    <div class="card stat"><div class="k">Total income (received)</div><div class="v good">${money(r.income)}</div><div class="s">payments collected</div></div>
    <div class="card stat"><div class="k">Total expenses</div><div class="v bad">${money(r.expense)}</div><div class="s">all money spent</div></div>
    <div class="card stat"><div class="k">Net profit</div><div class="v ${r.profit >= 0 ? 'good' : 'bad'}">${money(r.profit)}</div><div class="s">income − expenses · margin ${Math.round(margin)}%</div></div>
    <div class="card stat"><div class="k">Expected profit</div><div class="v info">${money(r.expected)}</div><div class="s">if all ${money(r.outstanding)} outstanding is collected</div></div>
  </div>
  ${chart6()}
  <div class="card" style="margin-top:12px"><h3>Planned vs actual earnings</h3><div class="kv"><span>Planned <b>${money(r.planned)}</b></span><span>Billed (actual) <b>${money(r.billed)}</b></span><span>Collected <b class="good">${money(r.income)}</b></span><span>Outstanding <b class="warn">${money(r.outstanding)}</b></span></div></div>
  <div class="sec">By month</div>
  <div class="list">${ms.length ? ms.map(m => { const x = r.months[m], p = x.i - x.x; return `<div class="card row sp"><b>${new Date(m + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b><div class="kv"><span>In <b class="good">${money(x.i)}</b></span><span>Out <b class="bad">${money(x.x)}</b></span><span>Profit <b class="${p >= 0 ? 'good' : 'bad'}">${money(p)}</b></span></div></div>`; }).join('') : empty('No income or expenses in this period yet')}</div>
  <div class="sec">Expenses by category</div>
  <div class="list">${Object.keys(r.cats).length ? Object.entries(r.cats).sort((a, b) => b[1] - a[1]).map(([c, v]) => `<div class="card"><div class="row sp"><span>${esc(c)}</span><b>${money(v)}</b></div>${bar(r.expense ? v / r.expense * 100 : 0)}</div>`).join('') : empty('No expenses')}</div>`;
};
A.emailReport = () => {
  const r = reportData(), s = st.settings;
  const months = Object.keys(r.months).sort().map(m => `${m}:  In ${money(r.months[m].i)}  |  Out ${money(r.months[m].x)}  |  Profit ${money(r.months[m].i - r.months[m].x)}`);
  const body = `INCOME & PROFIT REPORT - ${periodName()}\n${s.business || ''}\n\nTotal income (received): ${money(r.income)}\nTotal expenses: ${money(r.expense)}\nNET PROFIT: ${money(r.profit)}\n\nBilled: ${money(r.billed)}  |  Outstanding: ${money(r.outstanding)}\nExpected profit when all collected: ${money(r.expected)}\n\nBy month:\n${months.join('\n') || '-'}\n\nExpenses by category:\n${Object.entries(r.cats).map(([c, v]) => `${c}: ${money(v)}`).join('\n') || '-'}`;
  startCompose({ channel: 'email', subject: `Income & profit report - ${periodName()}`, body });
};

/* Savings */
V.savings = () => `<div class="top"><h1>Savings</h1><button class="btn primary" data-act="addGoal">+ New goal</button></div>
  <div class="card stat" style="margin-bottom:12px"><div class="k">Total saved</div><div class="v info">${money(sum(st.savings, sTotal))}</div></div>
  <div class="grid two">${st.savings.length ? st.savings.map(g => {
  const tot = sTotal(g), p = g.target ? tot / g.target * 100 : 0;
  return `<div class="card"><div class="row sp"><div class="ttl">${esc(g.name)}</div>${g.target ? `<span class="pill ${p >= 100 ? 'paid' : ''}">${Math.round(p)}%</span>` : ''}</div>
    <div class="v" style="font-size:22px;font-weight:700;margin-top:4px">${money(tot)}</div>${g.target ? bar(p) + `<div class="sub">Target ${money(g.target)}${g.targetDate ? ' by ' + fmtDate(g.targetDate) : ''} · ${money(Math.max(0, g.target - tot))} to go</div>` : ''}
    <div class="acts"><button class="btn small primary" data-act="saveIn" data-id="${g.id}" data-s="1">+ Deposit</button><button class="btn small" data-act="saveIn" data-id="${g.id}" data-s="-1">− Withdraw</button><button class="btn small" data-act="hist" data-c="savings" data-id="${g.id}">History</button><button class="btn small" data-act="editGoal" data-id="${g.id}">Edit</button><button class="btn small danger" data-act="del" data-c="savings" data-id="${g.id}">Delete</button></div></div>`;
}).join('') : `<div style="grid-column:1/-1">${empty('Create a savings goal (emergency fund, new phone, ...) and add deposits as you save.')}</div>`}</div>`;
A.addGoal = () => goalForm(); A.editGoal = d => goalForm(d.id);
function goalForm(id) {
  const g = id ? find('savings', id) : {};
  modal({
    title: id ? 'Edit goal' : 'New savings goal',
    body: F('name', 'Goal name', { req: true, value: g.name }) + F('target', 'Target amount (optional)', { type: 'number', value: g.target, half: true }) + F('targetDate', 'Target date', { type: 'date', value: g.targetDate, half: true }),
    onSubmit: d => { const rec = { name: d.name.trim(), target: num(d.target), targetDate: d.targetDate }; if (id) Object.assign(g, rec); else st.savings.push(Object.assign({ id: uid(), entries: [] }, rec)); save(); toast('Saved'); }
  });
}
A.saveIn = d => {
  const g = find('savings', d.id), sign = +d.s;
  modal({
    title: (sign > 0 ? 'Deposit to ' : 'Withdraw from ') + g.name, okText: sign > 0 ? 'Add' : 'Withdraw',
    body: F('amount', 'Amount', { type: 'number', req: true, half: true }) + F('date', 'Date', { type: 'date', value: today(), half: true }) + F('note', 'Note'),
    onSubmit: v => { const a = num(v.amount); if (a <= 0) return false; g.entries.push({ id: uid(), date: v.date, amount: sign * a, note: v.note }); save(); toast('Updated'); }
  });
};

/* Customers */
V.customers = () => `<div class="top"><h1>Customers</h1><button class="btn primary" data-act="addCust">+ New customer</button></div>
  <div class="grid two">${st.customers.length ? [...st.customers].sort((a, b) => a.name.localeCompare(b.name)).map(c => {
  const owed = sum(st.earnings.filter(e => e.customerId === c.id), eBal);
  return `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${esc(c.name)}</div><div class="sub">${esc(c.phone || '')} ${c.email ? '· ' + esc(c.email) : ''}</div></div>${owed > 0 ? `<span class="pill unpaid">owes ${money(owed)}</span>` : ''}</div>
    <div class="acts">${c.phone ? `<a class="btn small" href="tel:${esc(c.phone)}">📞 Call</a>` : ''}${owed > 0 ? `<button class="btn small" data-act="stmt" data-id="${c.id}">📄 Statement</button>` : ''}<button class="btn small" data-act="msgCust" data-id="${c.id}">💬 Message</button><button class="btn small" data-act="editCust" data-id="${c.id}">Edit</button><button class="btn small danger" data-act="del" data-c="customers" data-id="${c.id}">Delete</button></div></div>`;
}).join('') : `<div style="grid-column:1/-1">${empty('Add your customers so you can message them and attach earnings and quotations.')}</div>`}</div>`;
A.addCust = () => custForm(); A.editCust = d => custForm(d.id);
A.msgCust = d => startCompose({ customerId: d.id, tpl: 'General message' });
function custForm(id) {
  const c = id ? find('customers', id) : {};
  modal({
    title: id ? 'Edit customer' : 'New customer',
    body: F('name', 'Name', { req: true, value: c.name }) + F('phone', 'Mobile number', { type: 'tel', value: c.phone, half: true }) + F('email', 'Email', { type: 'email', value: c.email, half: true }) + F('notes', 'Notes', { type: 'textarea', rows: 2, value: c.notes }),
    onSubmit: d => { const rec = { name: d.name.trim(), phone: d.phone.trim(), email: d.email.trim(), notes: d.notes }; if (id) Object.assign(c, rec); else st.customers.push(Object.assign({ id: uid() }, rec)); save(); toast('Saved'); }
  });
}

/* Messages */
let compose = { channel: 'sms', customerId: '', ctx: null, tplId: '', to: '', subject: '', body: '' };
function startCompose(o) {
  const t = o.tpl ? st.templates.find(x => x.name === o.tpl) : null;
  compose = { channel: o.channel || (t ? t.channel : 'sms'), customerId: o.customerId || '', ctx: o.ctx || null, tplId: t ? t.id : '', to: '', subject: o.subject || '', body: o.body || '' };
  applyCompose(); location.hash = '#/messages'; render();
}
function msgVars() {
  const s = st.settings, c = cust(compose.customerId), x = compose.ctx;
  const v = { customer: c ? c.name : '', business: s.business || '', my_phone: s.phone || '', date: fmtDate(today()) };
  if (x && x.type === 'earning') { const e = find('earnings', x.id); if (e) { const lp = e.payments[e.payments.length - 1]; Object.assign(v, { title: e.title, amount: money(eTotal(e)), planned: money(e.planned), paid: money(ePaid(e)), balance: money(eBal(e)), due_date: e.dueDate ? fmtDate(e.dueDate) : '-', last_payment: money(lp ? lp.amount : 0) }); } }
  if (x && x.type === 'loan') { const l = find('loans', x.id); if (l) Object.assign(v, { title: 'Loan', amount: money(lPayable(l)), paid: money(lPaid(l)), balance: money(lBal(l)), installment: money(l.installment || lBal(l)), due_date: l.dueDate ? fmtDate(l.dueDate) : '-' }); }
  if (x && x.type === 'quote') { const q = find('quotes', x.id); if (q) Object.assign(v, { quote_no: q.no, quote_total: money(qTotal(q)), valid_until: q.validUntil ? fmtDate(q.validUntil) : '-', quote_details: quoteText(q), title: 'Quotation ' + q.no }); }
  return v;
}
const fill = (t, v) => (t || '').replace(/\{(\w+)\}/g, (m, k) => k in v ? v[k] : m);
function applyCompose() {
  const c = cust(compose.customerId), t = st.templates.find(x => x.id === compose.tplId), v = msgVars();
  compose.to = c ? (compose.channel === 'email' ? c.email : c.phone) || '' : '';
  if (t) { compose.subject = fill(t.subject, v); compose.body = fill(t.body, v); }
}
V.messages = () => {
  const c = compose, tpls = st.templates.filter(t => t.channel === c.channel);
  const ctxOpts = [['', '— none —']]
    .concat(st.earnings.filter(e => !c.customerId || e.customerId === c.customerId).map(e => [`earning:${e.id}`, `Earning: ${e.title} (bal ${money(eBal(e))})`]))
    .concat(st.loans.filter(l => !c.customerId || l.customerId === c.customerId).map(l => [`loan:${l.id}`, `Loan: ${custName(l.customerId) || ''} (bal ${money(lBal(l))})`]))
    .concat(st.quotes.filter(q => !c.customerId || q.customerId === c.customerId).map(q => [`quote:${q.id}`, `Quotation ${q.no} (${money(qTotal(q))})`]));
  return `<div class="top"><h1>Messages</h1><button class="btn" data-act="addTpl">+ Template</button></div>
  <div class="card"><div class="seg" style="margin-bottom:12px">${[['sms', '📱 SMS'], ['email', '✉️ Email'], ['whatsapp', '🟢 WhatsApp']].map(([k, l]) => `<button type="button" class="${c.channel === k ? 'on' : ''}" data-act="chan" data-v="${k}">${l}</button>`).join('')}</div>
  <div class="body" style="display:flex;flex-wrap:wrap;gap:12px;padding:0">
  ${F('customerId', 'Customer', { type: 'select', options: custOptions(), value: c.customerId, chg: 'cpChange', half: true })}
  ${F('ctx', 'Fill details from', { type: 'select', options: ctxOpts, value: c.ctx ? `${c.ctx.type}:${c.ctx.id}` : '', chg: 'cpChange', half: true })}
  ${F('tplId', 'Template', { type: 'select', options: [['', '— write my own —'], ...tpls.map(t => [t.id, t.name])], value: c.tplId, chg: 'cpChange' })}
  <label class="fld"><span>${c.channel === 'email' ? 'To (email)' : 'To (mobile number)'}</span><input data-inp="to" value="${esc(c.to)}" inputmode="${c.channel === 'email' ? 'email' : 'tel'}" placeholder="${c.channel === 'email' ? 'name@example.com' : '07XXXXXXXX'}"></label>
  ${c.channel === 'email' ? `<label class="fld"><span>Subject</span><input data-inp="subject" value="${esc(c.subject)}"></label>` : ''}
  <label class="fld"><span>Message</span><textarea data-inp="body" rows="9">${esc(c.body)}</textarea></label></div>
  <div class="acts"><button class="btn primary" data-act="send">🚀 Send via ${c.channel === 'sms' ? 'SMS app' : c.channel === 'email' ? 'email app' : 'WhatsApp'}</button><button class="btn" data-act="copyMsg">Copy</button></div>
  <div class="help" style="margin-top:8px">Opens your phone's own app with this message ready. Needs internet only for email / WhatsApp (SMS uses your mobile plan). The rest of the app works fully offline.</div></div>
  <div class="sec">Templates</div>
  <div class="list">${st.templates.map(t => `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${esc(t.name)} <span class="pill">${t.channel}</span></div><div class="sub" style="white-space:pre-wrap">${esc(t.body.slice(0, 140))}${t.body.length > 140 ? '…' : ''}</div></div><div class="acts" style="margin:0"><button class="btn small" data-act="editTpl" data-id="${t.id}">Edit</button><button class="btn small danger" data-act="del" data-c="templates" data-id="${t.id}">✕</button></div></div></div>`).join('')}</div>
  <div class="sec">Recently sent</div>
  <div class="list">${st.log.length ? [...st.log].reverse().slice(0, 10).map(l => `<div class="card sub"><b>${esc(l.channel)}</b> → ${esc(l.to)} · ${new Date(l.at).toLocaleString()}<br>${esc(l.preview)}</div>`).join('') : empty('Nothing sent yet')}</div>`;
};
A.chan = d => { compose.channel = d.v; if (!st.templates.find(t => t.id === compose.tplId && (t.channel === d.v))) { compose.tplId = ''; } applyCompose(); render(); };
A.cpChange = (d, t) => {
  const n = t.name;
  if (n === 'customerId') { compose.customerId = t.value; compose.ctx = null; }
  if (n === 'ctx') { const [ty, id] = t.value.split(':'); compose.ctx = t.value ? { type: ty, id } : null; const x = t.value ? (ty === 'earning' ? find('earnings', id) : ty === 'loan' ? find('loans', id) : find('quotes', id)) : null; if (x && x.customerId && !compose.customerId) compose.customerId = x.customerId; }
  if (n === 'tplId') compose.tplId = t.value;
  applyCompose(); render();
};
A.copyMsg = () => { const txt = (compose.subject ? compose.subject + '\n\n' : '') + compose.body; (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => toast('Copied'), () => toast('Copy not available')); };
function intlNumber(n) { let d = String(n).replace(/[^\d+]/g, ''); if (d.startsWith('+')) return d.slice(1); if (d.startsWith('00')) return d.slice(2); if (d.startsWith('0')) return st.settings.dial + d.slice(1); return d; }
A.send = () => {
  const c = compose;
  if (!c.body.trim()) return toast('Write a message first');
  if (!c.to.trim()) return toast(c.channel === 'email' ? 'Enter an email address' : 'Enter a mobile number');
  const body = encodeURIComponent(c.body);
  if (c.channel === 'sms') location.href = `sms:${c.to.replace(/\s/g, '')}?body=${body}`;
  else if (c.channel === 'email') location.href = `mailto:${c.to.trim()}?subject=${encodeURIComponent(c.subject)}&body=${body}`;
  else window.open(`https://wa.me/${intlNumber(c.to)}?text=${body}`, '_blank');
  st.log.push({ at: Date.now(), channel: c.channel, to: c.to, preview: c.body.slice(0, 80) });
  if (st.log.length > 100) st.log.shift();
  if (c.ctx && c.ctx.type === 'quote') { const q = find('quotes', c.ctx.id); if (q && q.status === 'draft') q.status = 'sent'; }
  save(false);
};
A.addTpl = () => tplForm(); A.editTpl = d => tplForm(d.id);
function tplForm(id) {
  const t = id ? find('templates', id) : { channel: compose.channel };
  modal({
    title: id ? 'Edit template' : 'New template',
    body: F('name', 'Template name', { req: true, value: t.name }) + F('channel', 'Channel', { type: 'select', options: [['sms', 'SMS'], ['email', 'Email'], ['whatsapp', 'WhatsApp']], value: t.channel }) +
      F('subject', 'Subject (email only)', { value: t.subject }) + F('body', 'Message', { type: 'textarea', rows: 7, value: t.body }) +
      `<div class="help">Placeholders: {customer} {business} {my_phone} {title} {amount} {planned} {paid} {balance} {due_date} {last_payment} {installment} {quote_no} {quote_total} {valid_until} {quote_details}</div>`,
    onSubmit: d => { const rec = { name: d.name.trim(), channel: d.channel, subject: d.subject, body: d.body }; if (id) Object.assign(t, rec); else st.templates.push(Object.assign({ id: uid() }, rec)); save(); toast('Saved'); }
  });
}

/* Quotations */
function quoteText(q) {
  const lines = q.items.map((i, n) => `${n + 1}. ${i.desc}  ${i.qty} x ${money(i.price)} = ${money(i.qty * i.price)}`);
  let t = `QUOTATION ${q.no}\nDate: ${fmtDate(q.date)}${q.validUntil ? '\nValid until: ' + fmtDate(q.validUntil) : ''}\n\n${lines.join('\n')}\n\nSubtotal: ${money(qSub(q))}`;
  if (+q.discount) t += `\nDiscount: -${money(q.discount)}`;
  if (+q.tax) t += `\nTax (${q.tax}%): ${money((qSub(q) - q.discount) * q.tax / 100)}`;
  t += `\nTOTAL: ${money(qTotal(q))}`;
  if (q.notes) t += `\n\n${q.notes}`;
  return t;
}
V.quotes = () => `<div class="top"><h1>Quotations</h1><button class="btn primary" data-act="addQuote">+ New quotation</button></div>
  <div class="grid two">${st.quotes.length ? [...st.quotes].reverse().map(q => `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${esc(q.no)} · ${esc(custName(q.customerId) || 'No customer')}</div><div class="sub">${fmtDate(q.date)}${q.validUntil ? ' · valid until ' + fmtDate(q.validUntil) : ''}</div></div><span class="pill ${q.status}">${q.status}</span></div>
  <div class="v" style="font-size:21px;font-weight:700;margin:6px 0">${money(qTotal(q))}</div><div class="sub">${q.items.length} item(s)</div>
  <div class="acts"><button class="btn small primary" data-act="sendQuote" data-id="${q.id}">💬 Send</button><button class="btn small" data-act="printQuote" data-id="${q.id}">🖨 PDF / Print</button>
  ${q.status !== 'accepted' ? `<button class="btn small" data-act="acceptQuote" data-id="${q.id}">✔ Accepted → earning</button>` : ''}
  <button class="btn small" data-act="editQuote" data-id="${q.id}">Edit</button><button class="btn small danger" data-act="del" data-c="quotes" data-id="${q.id}">Delete</button></div></div>`).join('') : `<div style="grid-column:1/-1">${empty('Create a quotation with line items, then send it by SMS, email or WhatsApp, or save as PDF.')}</div>`}</div>`;
A.addQuote = () => quoteForm(); A.editQuote = d => quoteForm(d.id);
A.sendQuote = d => { const q = find('quotes', d.id); startCompose({ customerId: q.customerId, ctx: { type: 'quote', id: q.id }, tpl: 'Quotation (email)' }); };
A.acceptQuote = d => {
  const q = find('quotes', d.id); q.status = 'accepted';
  st.earnings.push({ id: uid(), title: `Quotation ${q.no}`, customerId: q.customerId, date: today(), dueDate: '', planned: qTotal(q), actual: '', remindDays: st.settings.remindDays, notes: q.items.map(i => i.desc).join(', '), payments: [] });
  save(); toast('Added to Earnings. Set a due date and record payments there.');
};
const itemRow = (i = {}) => `<div class="itm"><input name="i_desc" placeholder="Item / service" value="${esc(i.desc || '')}"><input name="i_qty" type="number" step="any" min="0" value="${i.qty ?? 1}" inputmode="decimal"><input name="i_price" type="number" step="any" min="0" placeholder="Price" value="${i.price ?? ''}" inputmode="decimal"><button type="button" class="btn small danger" data-act="rmRow">✕</button></div>`;
A.rmRow = (d, t) => t.closest('.itm').remove();
A.addRow = (d, t) => t.closest('form').querySelector('#items').insertAdjacentHTML('beforeend', itemRow());
function quoteForm(id) {
  const q = id ? find('quotes', id) : { date: today(), validUntil: addDays(today(), 14), items: [{}], discount: '', tax: '', status: 'draft' };
  modal({
    title: id ? 'Edit ' + q.no : 'New quotation',
    body: custFields(q.customerId) + F('date', 'Date', { type: 'date', value: q.date, half: true }) + F('validUntil', 'Valid until', { type: 'date', value: q.validUntil, half: true }) +
      `<div class="fld"><span>Items (description · qty · unit price)</span></div><div id="items" style="display:contents">${q.items.map(itemRow).join('')}</div><button type="button" class="btn small" data-act="addRow">+ Add item</button>` +
      F('discount', 'Discount amount', { type: 'number', value: q.discount, half: true }) + F('tax', 'Tax %', { type: 'number', value: q.tax, half: true }) + F('notes', 'Notes / terms', { type: 'textarea', rows: 2, value: q.notes, ph: 'e.g. 50% advance required' }),
    onSubmit: (d, form) => {
      const fd = new FormData(form), ds = fd.getAll('i_desc'), qs = fd.getAll('i_qty'), ps = fd.getAll('i_price');
      const items = ds.map((x, n) => ({ desc: x.trim(), qty: num(qs[n], 1), price: num(ps[n]) })).filter(i => i.desc);
      if (!items.length) { toast('Add at least one item'); return false; }
      const rec = { customerId: resolveCustomer(d), date: d.date, validUntil: d.validUntil, items, discount: num(d.discount), tax: num(d.tax), notes: d.notes };
      if (id) Object.assign(q, rec); else { st.seq.quote++; st.quotes.push(Object.assign({ id: uid(), no: 'Q-' + String(st.seq.quote).padStart(4, '0'), status: 'draft' }, rec)); }
      save(); toast('Saved');
    }
  });
}
A.printQuote = d => {
  const q = find('quotes', d.id), s = st.settings, c = cust(q.customerId) || {};
  const rows = q.items.map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.desc)}</td><td class="r">${i.qty}</td><td class="r">${money(i.price)}</td><td class="r">${money(i.qty * i.price)}</td></tr>`).join('');
  const base = Math.max(0, qSub(q) - (+q.discount || 0));
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(q.no)}</title><style>body{font:14px system-ui,Arial;margin:32px;color:#111}h1{margin:0;color:#0f766e}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}.tot td{font-weight:700;border:0}.top{display:flex;justify-content:space-between}small{color:#666}</style></head><body>
  <div class="top"><div><h1>${esc(s.business || 'Quotation')}</h1><small>${esc(s.phone)} ${esc(s.email)}</small></div><div style="text-align:right"><b>QUOTATION ${esc(q.no)}</b><br><small>Date: ${fmtDate(q.date)}<br>${q.validUntil ? 'Valid until: ' + fmtDate(q.validUntil) : ''}</small></div></div>
  <p><small>Prepared for</small><br><b>${esc(c.name || '')}</b><br>${esc(c.phone || '')} ${esc(c.email || '')}</p>
  <table><tr><th>#</th><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr>${rows}
  <tr class="tot"><td colspan="4" class="r">Subtotal</td><td class="r">${money(qSub(q))}</td></tr>
  ${+q.discount ? `<tr class="tot"><td colspan="4" class="r">Discount</td><td class="r">-${money(q.discount)}</td></tr>` : ''}
  ${+q.tax ? `<tr class="tot"><td colspan="4" class="r">Tax (${q.tax}%)</td><td class="r">${money(base * q.tax / 100)}</td></tr>` : ''}
  <tr class="tot"><td colspan="4" class="r">TOTAL</td><td class="r">${money(qTotal(q))}</td></tr></table>
  ${q.notes ? `<p><small>Notes / terms</small><br>${esc(q.notes).replace(/\n/g, '<br>')}</p>` : ''}<p><small>Thank you for your business.</small></p></body></html>`;
  printHtml(html, q.no + '.html');
};

/* ---- Documents: receipts, statements (printable / shareable as PDF) ---- */
const DOC_CSS = 'body{font:14px system-ui,Arial;margin:32px;color:#111}h1{margin:0;color:#0f766e}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}.tot td{font-weight:700;border:0}.top{display:flex;justify-content:space-between}small{color:#666}.stamp{display:inline-block;border:2px solid #16a34a;color:#16a34a;padding:2px 10px;border-radius:6px;font-weight:700;margin-top:8px}.stamp.part{border-color:#d97706;color:#d97706}';
const docShell = (title, inner) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${DOC_CSS}</style></head><body>${inner}</body></html>`;
const docHead = right => { const s = st.settings; return `<div class="top"><div><h1>${esc(s.business || 'Earn & Save')}</h1><small>${esc(s.phone)} ${esc(s.email)}</small></div><div style="text-align:right">${right}</div></div>`; };
function printHtml(html, name) {
  if (NATIVE) { nativeShareFile(name, html); return toast('Open the file in Chrome, then Print → Save as PDF'); }
  const fr = document.createElement('iframe');
  fr.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.appendChild(fr);
  fr.contentDocument.open(); fr.contentDocument.write(html); fr.contentDocument.close();
  setTimeout(() => { fr.contentWindow.focus(); fr.contentWindow.print(); setTimeout(() => fr.remove(), 4000); }, 300);
}
A.receipt = d => {
  const e = find('earnings', d.id), p = e.payments.find(x => x.id === d.eid), c = cust(e.customerId) || {}, no = 'R-' + p.id.slice(-5).toUpperCase(), full = eBal(e) <= 0;
  closeModal();
  printHtml(docShell('Receipt ' + no, `${docHead(`<b>PAYMENT RECEIPT</b><br><small>No: ${no}<br>Date: ${fmtDate(p.date)}</small>`)}
    <p><small>Received from</small><br><b>${esc(c.name || 'Customer')}</b><br>${esc(c.phone || '')} ${esc(c.email || '')}</p>
    <p><small>For</small><br><b>${esc(e.title)}</b></p>
    <table><tr><td>Amount received now</td><td class="r"><b>${money(p.amount)}</b></td></tr>
    <tr><td>Total amount</td><td class="r">${money(eTotal(e))}</td></tr><tr><td>Total paid so far</td><td class="r">${money(ePaid(e))}</td></tr>
    <tr class="tot"><td>Balance remaining</td><td class="r">${money(eBal(e))}</td></tr></table>
    ${p.note ? `<p><small>Note: ${esc(p.note)}</small></p>` : ''}<div class="stamp ${full ? '' : 'part'}">${full ? 'PAID IN FULL' : 'PART PAYMENT'}</div><p><small>Thank you for your payment.</small></p>`), `Receipt-${no}.html`);
};
function owedBy(cid) { return st.earnings.filter(e => e.customerId === cid && eBal(e) > 0).sort((a, b) => (a.dueDate || a.date).localeCompare(b.dueDate || b.date)); }
A.stmt = d => modal({
  title: 'Statement for ' + custName(d.id), hideOk: true,
  body: `<div class="help">Outstanding: <b>${money(sum(owedBy(d.id), eBal))}</b> across ${owedBy(d.id).length} item(s).</div><div class="quick"><button type="button" class="btn" data-act="stmtGo" data-id="${d.id}" data-m="email">✉️ Email</button><button type="button" class="btn" data-act="stmtGo" data-id="${d.id}" data-m="sms">📱 SMS</button><button type="button" class="btn" data-act="stmtGo" data-id="${d.id}" data-m="pdf">🖨 PDF</button></div>`
});
A.stmtGo = d => {
  const c = cust(d.id), list = owedBy(d.id), total = sum(list, eBal), s = st.settings;
  closeModal();
  if (d.m === 'pdf') return printHtml(docShell('Statement', `${docHead(`<b>STATEMENT OF ACCOUNT</b><br><small>Date: ${fmtDate(today())}</small>`)}<p><small>Customer</small><br><b>${esc(c.name)}</b></p>
    <table><tr><th>Date</th><th>Description</th><th class="r">Total</th><th class="r">Paid</th><th class="r">Balance</th><th>Due</th></tr>${list.map(e => `<tr><td>${fmtDate(e.date)}</td><td>${esc(e.title)}</td><td class="r">${money(eTotal(e))}</td><td class="r">${money(ePaid(e))}</td><td class="r">${money(eBal(e))}</td><td>${e.dueDate ? fmtDate(e.dueDate) : '-'}</td></tr>`).join('')}
    <tr class="tot"><td colspan="4" class="r">TOTAL OUTSTANDING</td><td class="r">${money(total)}</td><td></td></tr></table>`), `Statement-${c.name}.html`);
  const lines = list.map((e, n) => `${n + 1}. ${e.title} (${fmtDate(e.date)}): balance ${money(eBal(e))}${e.dueDate ? ', due ' + fmtDate(e.dueDate) : ''}`);
  if (d.m === 'sms') startCompose({ customerId: d.id, channel: 'sms', body: `Hi ${c.name}, your outstanding balance with ${s.business || 'us'} is ${money(total)} (${list.length} item(s)). ${lines.slice(0, 3).join('; ')}${list.length > 3 ? '; …' : ''}. Thank you.` });
  else startCompose({ customerId: d.id, channel: 'email', subject: `Statement of account - ${s.business || ''}`.trim(), body: `Dear ${c.name},\n\nHere is your statement as of ${fmtDate(today())}:\n\n${lines.join('\n')}\n\nTOTAL OUTSTANDING: ${money(total)}\n\nKind regards,\n${s.business || ''}\n${s.phone || ''}` });
};

/* ---- CSV export ---- */
const csvCell = v => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toCsv = rows => '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
A.csvEarnings = () => download(`earnings-${today()}.csv`, toCsv([['Date', 'Title', 'Customer', 'Planned', 'Actual/Total', 'Paid', 'Balance', 'Status', 'Due date', 'Notes'], ...st.earnings.map(e => [e.date, e.title, custName(e.customerId), e.planned, eTotal(e), ePaid(e), eBal(e), eStatus(e), e.dueDate || '', e.notes || ''])]), 'text/csv');
A.csvExpenses = () => download(`expenses-${today()}.csv`, toCsv([['Date', 'Title', 'Category', 'Amount', 'Notes'], ...st.expenses.map(x => [x.date, x.title, x.category, x.amount, x.notes || ''])]), 'text/csv');
A.csvPayments = () => download(`payments-${today()}.csv`, toCsv([['Date', 'Earning', 'Customer', 'Amount', 'Note'], ...st.earnings.flatMap(e => e.payments.map(p => [p.date, e.title, custName(e.customerId), p.amount, p.note || '']))]), 'text/csv');

/* ---- Chart: income vs expenses, last 6 months ---- */
function chart6() {
  const now = new Date(), data = [];
  for (let i = 5; i >= 0; i--) {
    const x = new Date(now.getFullYear(), now.getMonth() - i, 1), m = `${x.getFullYear()}-${pad(x.getMonth() + 1)}`;
    data.push({ m, label: x.toLocaleDateString(undefined, { month: 'short' }), i: sum(st.earnings.flatMap(e => e.payments), p => (p.date || '').startsWith(m) ? p.amount : 0), x: sum(st.expenses, e => (e.date || '').startsWith(m) ? e.amount : 0) });
  }
  const max = Math.max(1, ...data.flatMap(r => [r.i, r.x])), W = 340, H = 170, base = 140, top = 12, gw = (W - 16) / 6, bw = gw * 0.3;
  const h = v => (v / max) * (base - top);
  const bars = data.map((r, n) => { const x0 = 8 + n * gw + gw * 0.18;
    return `<g><title>${r.label}: income ${money(r.i)}, expenses ${money(r.x)}, profit ${money(r.i - r.x)}</title>
    <rect x="${x0}" y="${base - h(r.i)}" width="${bw}" height="${h(r.i)}" rx="3" style="fill:var(--good)"/><rect x="${x0 + bw + 3}" y="${base - h(r.x)}" width="${bw}" height="${h(r.x)}" rx="3" style="fill:var(--bad)"/>
    <text x="${x0 + bw}" y="${base + 16}" text-anchor="middle" font-size="11" style="fill:var(--mute)">${r.label}</text>
    <text x="${x0 + bw}" y="${base + 30}" text-anchor="middle" font-size="10" font-weight="700" style="fill:${r.i - r.x >= 0 ? 'var(--good)' : 'var(--bad)'}">${r.i - r.x >= 0 ? '+' : '−'}${Math.abs(Math.round(r.i - r.x)).toLocaleString()}</text></g>`; }).join('');
  return `<div class="card" style="margin-top:12px"><h3>Last 6 months: income vs expenses</h3>
    <svg viewBox="0 0 ${W} ${H + 24}" width="100%" role="img" aria-label="Bar chart of monthly income and expenses for the last six months"><line x1="8" x2="${W - 8}" y1="${base}" y2="${base}" style="stroke:var(--line)"/>${bars}</svg>
    <div class="kv"><span><b style="color:var(--good)">■</b> Income</span><span><b style="color:var(--bad)">■</b> Expenses</span><span>Number under month = profit</span></div></div>`;
}

/* ---- Recurring expenses / earnings ---- */
const nextMonth = (s, anchor) => { const d = D(s), y = d.getFullYear(), m = d.getMonth() + 1, last = new Date(y, m + 1, 0).getDate(); return ymd(new Date(y, m, Math.min(anchor, last))); };
function runRecurring() {
  let n = 0; const T = today();
  st.recurring.forEach(r => {
    if (!r.active) return; let guard = 0;
    while (r.next <= T && guard++ < 24) {
      if (r.kind === 'expense') st.expenses.push({ id: uid(), title: r.title, amount: +r.amount, date: r.next, category: r.category || 'Other', notes: ((r.notes || '') + ' (recurring)').trim() });
      else st.earnings.push({ id: uid(), title: r.title, customerId: r.customerId || '', date: r.next, dueDate: addDays(r.next, num(r.dueDays, 7)), planned: +r.amount, actual: '', remindDays: st.settings.remindDays, notes: r.notes || '', payments: [] });
      n++; r.next = r.every === 'weekly' ? addDays(r.next, 7) : nextMonth(r.next, r.anchor || +r.next.slice(8, 10));
    }
  });
  return n;
}
V.recurring = () => `<div class="top"><h1>Recurring</h1><button class="btn primary" data-act="addRec">+ New recurring</button></div>
  <div class="help" style="margin-bottom:10px">Creates an expense (rent, bills) or an earning (monthly retainer) automatically on schedule.</div>
  <div class="list">${st.recurring.length ? st.recurring.map(r => `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${r.kind === 'expense' ? '💸' : '💰'} ${esc(r.title)}</div><div class="sub">${money(r.amount)} · ${r.every}${r.active ? ' · next ' + fmtDate(r.next) : ''}${r.kind === 'earning' && r.customerId ? ' · ' + esc(custName(r.customerId)) : ''}</div></div><span class="pill ${r.active ? 'paid' : ''}">${r.active ? 'active' : 'paused'}</span></div>
  <div class="acts"><button class="btn small" data-act="toggleRec" data-id="${r.id}">${r.active ? 'Pause' : 'Resume'}</button><button class="btn small" data-act="editRec" data-id="${r.id}">Edit</button><button class="btn small danger" data-act="del" data-c="recurring" data-id="${r.id}">Delete</button></div></div>`).join('') : empty('Nothing recurring yet. Add rent, subscriptions or a monthly customer.')}</div>`;
A.addRec = () => recForm(); A.editRec = d => recForm(d.id);
A.toggleRec = d => { const r = find('recurring', d.id); r.active = !r.active; if (r.active && r.next < today()) r.next = today(); save(); };
function recForm(id) {
  const r = id ? find('recurring', id) : { kind: 'expense', every: 'monthly', next: today(), dueDays: 7, category: CATS[0] };
  modal({
    title: id ? 'Edit recurring' : 'New recurring',
    body: F('kind', 'Type', { type: 'select', options: [['expense', 'Expense (money out)'], ['earning', 'Earning (money in)']], value: r.kind }) + F('title', 'Title', { req: true, value: r.title, ph: 'e.g. Shop rent / Monthly retainer' }) +
      F('amount', 'Amount', { type: 'number', req: true, value: r.amount, half: true }) + F('every', 'Repeats', { type: 'select', options: [['monthly', 'Every month'], ['weekly', 'Every week']], value: r.every, half: true }) +
      F('next', 'Next date', { type: 'date', req: true, value: r.next }) + F('category', 'Category (expenses)', { type: 'select', options: CATS, value: r.category, half: true }) + F('dueDays', 'Payment due after … days (earnings)', { type: 'number', value: r.dueDays, half: true }) +
      custFields(r.customerId) + F('notes', 'Notes', { value: r.notes }) + `<div class="help">If the date is in the past, the missed entries are created now (up to 24).</div>`,
    onSubmit: d => {
      const rec = { kind: d.kind, title: d.title.trim(), amount: num(d.amount), every: d.every, next: d.next, anchor: +d.next.slice(8, 10), category: d.category, dueDays: num(d.dueDays, 7), customerId: d.kind === 'earning' ? resolveCustomer(d) : '', notes: d.notes };
      if (id) Object.assign(r, rec); else st.recurring.push(Object.assign({ id: uid(), active: true }, rec));
      const n = runRecurring(); save(); toast(n ? `${n} entr${n > 1 ? 'ies' : 'y'} created` : 'Saved');
    }
  });
}

/* Help */
/* Feedback: opens the user's own email app or a pre-filled GitHub issue. No personal records are included. */
const FEEDBACK_EMAIL = ''; // set to the address that should receive reports
const ISSUES_URL = 'https://github.com/nipuna05/earnandsave/issues/new';
function openExternal(url) { const B = NATIVE && plug('Browser'); if (B) B.open({ url }); else if (/^mailto:/.test(url)) location.href = url; else window.open(url, '_blank'); }
function feedbackText(msg) {
  const where = NATIVE ? 'Android app' : isStandalone() ? 'installed web app' : 'web browser';
  return `${msg}\n\n---\nEarn and Save ${APP_VERSION} (${where})\nDevice: ${navigator.userAgent}`;
}
A.feedback = () => modal({
  title: 'Report a problem / send feedback', okText: FEEDBACK_EMAIL ? '✉️ Send by email' : '🐙 Open GitHub issue',
  body: F('kind', 'Type', { type: 'select', options: ['Problem', 'Idea / feature request', 'Question'] }) +
    F('msg', 'What happened? What did you expect?', { type: 'textarea', rows: 5, ph: 'Describe it in a few lines. Mention which screen you were on.' }) +
    `<div class="help">Only the app version and phone type are added. <b>Your records are never included.</b></div>` +
    (FEEDBACK_EMAIL ? `<button type="button" class="btn small" data-act="fbGithub">🐙 Use GitHub instead</button>` : ''),
  onSubmit: d => { if (!d.msg.trim()) { toast('Please describe it first'); return false; } FEEDBACK_EMAIL ? sendFeedbackEmail(d) : sendFeedbackGithub(d); }
});
function sendFeedbackEmail(d) { openExternal(`mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(`[Earn&Save ${APP_VERSION}] ${d.kind}`)}&body=${encodeURIComponent(feedbackText(d.msg))}`); }
function sendFeedbackGithub(d) { openExternal(`${ISSUES_URL}?title=${encodeURIComponent(`${d.kind}: ${d.msg.trim().slice(0, 60)}`)}&body=${encodeURIComponent(feedbackText(d.msg))}`); }
A.fbGithub = (d, t) => { const v = Object.fromEntries(new FormData(t.closest('form'))); if (!(v.msg || '').trim()) return toast('Please describe it first'); sendFeedbackGithub(v); closeModal(); };

V.help = () => `<div class="top"><h1>Help</h1></div>
  <div class="help" style="margin-bottom:10px">Tap a topic to open it.</div>
  <div class="list">
  <details class="card" open><summary>🚀 Getting started</summary><ul>
    <li><b>Earnings</b>: add each job or sale with a planned amount. When the customer pays, tap <i>Receive payment</i> (full, half or any amount). The app tracks the balance.</li>
    <li><b>Expenses</b>: record what you spend. <b>Profit</b> = money received − expenses.</li>
    <li><b>Loans, Tasks, Savings</b>: track money you owe or lent, to-dos with reminders, and savings goals.</li>
    <li><b>Customers</b>: save contacts once, then message them or attach them to earnings and quotations.</li></ul></details>
  <details class="card"><summary>🔔 Reminders</summary><ul>
    <li>Set a due date and "remind me N days before" on earnings and loans, or a reminder time on tasks.</li>
    <li>Tap <b>Enable</b> on the Home banner (or Settings) to allow notifications. You get one before the due date, one on the due day and one when overdue.</li>
    <li>In the Android app, reminders are scheduled on the phone, so they work even when the app is closed. In a browser or installed web app, notifications can be delayed when the app is closed. For extra safety tap <b>📅 Calendar</b> on an item to add a calendar alarm.</li></ul></details>
  <details class="card"><summary>💬 Messages &amp; quotations</summary><ul>
    <li>Pick SMS, Email or WhatsApp, a customer and a template, edit the text, then tap Send. The app opens <b>your phone's own app</b> with the message ready; you tap send there.</li>
    <li>Quotations: add items, then send, save as PDF or turn it into an earning when accepted.</li>
    <li>The Send step needs internet for email and WhatsApp (SMS uses your mobile plan). Everything else works offline.</li></ul></details>
  <details class="card"><summary>💾 Backup &amp; restore</summary><ul>
    <li>Your data is stored <b>only on this device</b>. Uninstalling the app or clearing browser data deletes it.</li>
    <li><b>Back up</b>: Settings → Backup. Send the file to yourself on WhatsApp, email or Google Drive.</li>
    <li><b>New phone</b>: install the app, open Settings → Restore and pick the backup file.</li></ul></details>
  <details class="card"><summary>📲 Installing</summary><ul>
    <li><b>Android app (APK)</b>: download the file, allow "install unknown apps" when asked, then open it.</li>
    <li><b>Web version</b>: open the link in Chrome → menu ⋮ → Install app (iPhone: Safari → Share → Add to Home Screen).</li>
    <li>The installed app shows an <b>Updates</b> tab. When you are online it tells you if an update is available (optional or mandatory).</li></ul></details>
  <details class="card"><summary>🔒 Privacy</summary><ul>
    <li>No account, no sign-up, nothing is uploaded. Your records never leave your device.</li>
    <li>The app only goes online to check for updates and when you choose to send a message or email.</li></ul></details>
  <details class="card"><summary>🛠 Report a problem / feedback</summary><p style="margin:8px 0">Found a bug or have an idea? Send it to the developer and it will be fixed in a future update.</p><button class="btn primary small" data-act="feedback">Send feedback</button></details>
  <details class="card"><summary>ℹ️ About</summary><p style="margin:8px 0 0">Earn &amp; Save · version ${APP_VERSION}<br>Questions or problems? Contact the person who shared this app with you.</p></details></div>`;

/* First-run setup */
const COUNTRIES = [['Sri Lanka', 'LKR', '94'], ['India', 'INR', '91'], ['Pakistan', 'PKR', '92'], ['Bangladesh', 'BDT', '880'], ['Nepal', 'NPR', '977'], ['Maldives', 'MVR', '960'], ['United Arab Emirates', 'AED', '971'], ['Saudi Arabia', 'SAR', '966'], ['Qatar', 'QAR', '974'], ['Kuwait', 'KWD', '965'], ['Malaysia', 'MYR', '60'], ['Singapore', 'SGD', '65'], ['United Kingdom', 'GBP', '44'], ['United States', 'USD', '1'], ['Canada', 'CAD', '1'], ['Australia', 'AUD', '61'], ['Other', '', '']];
function onboarding() {
  const s = st.settings, cur = COUNTRIES.find(c => c[1] === s.currency && c[2] === s.dial) || COUNTRIES[COUNTRIES.length - 1];
  const r = $('#modal'); r.classList.add('open');
  r.innerHTML = `<div class="backdrop" style="z-index:60"></div><form class="sheet" style="z-index:61"><header><h3>👋 Welcome to Earn &amp; Save</h3></header><div class="body"><div class="help">A quick setup. You can change everything later in Settings.</div>
    ${F('business', 'Your name or business', { value: s.business, ph: 'e.g. Nimal Designs' })}
    ${F('country', 'Country', { type: 'select', options: COUNTRIES.map(c => c[0]), value: cur[0], chg: 'obCountry' })}
    ${F('currency', 'Currency code', { value: s.currency, half: true })}${F('dial', 'Phone dial code', { value: s.dial, half: true })}
    ${F('phone', 'Your phone number (shown in messages)', { value: s.phone, half: true })}${F('remindDays', 'Remind me days before due', { type: 'number', value: s.remindDays, half: true })}
    <div class="help">🔒 Your data stays on this device. Nothing is uploaded.<br>💾 <b>Back up regularly</b> (Settings → Backup): uninstalling the app erases your data.</div></div>
    <footer><button type="button" class="btn ghost" data-act="obSkip">Skip</button><button class="btn primary">Get started</button></footer></form>`;
  const f = $('form', r);
  f.onsubmit = e => { e.preventDefault(); const v = Object.fromEntries(new FormData(f)); Object.assign(st.settings, { business: v.business.trim(), currency: (v.currency || 'LKR').trim().toUpperCase(), dial: (v.dial || '').replace(/\D/g, ''), phone: v.phone.trim(), remindDays: num(v.remindDays, 2), onboarded: true }); closeModal(); save(); toast('All set. Open Help any time for tips.'); };
}
A.obCountry = (d, t) => { const c = COUNTRIES.find(x => x[0] === t.value), f = t.closest('form'); if (c && c[1]) { f.elements.currency.value = c[1]; f.elements.dial.value = c[2]; } };
A.obSkip = () => { st.settings.onboarded = true; closeModal(); save(false); };

/* Backup reminder */
function backupDue() {
  const s = st.settings, has = st.earnings.length + st.expenses.length + st.loans.length + st.tasks.length + st.savings.length + st.customers.length > 0;
  if (!has || Date.now() < (s.backupSnooze || 0)) return false;
  return s.lastBackup ? Date.now() - s.lastBackup > 14 * 864e5 : Date.now() - s.created > 3 * 864e5;
}
const backupAge = () => st.settings.lastBackup ? (() => { const d = Math.floor((Date.now() - st.settings.lastBackup) / 864e5); return d <= 0 ? 'today' : d + ' day(s) ago'; })() : 'never';
A.snoozeBackup = () => { st.settings.backupSnooze = Date.now() + 7 * 864e5; save(); };

/* Settings */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; const b = $('#installBtn'); if (b) b.hidden = false; updateInstallCard(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; toast('Installed 🎉'); $('#installBtn').hidden = true; });
A.install = async () => { if (!deferredInstall) return toast('Use the browser menu → Install app / Add to Home screen'); deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('#installBtn').hidden = true; };
function updateInstallCard() { const b = $('#instNow'); if (b) b.hidden = !deferredInstall; }
V.settings = () => {
  const s = st.settings, perm = NATIVE ? (s.notify ? 'granted' : 'default') : ('Notification' in window ? Notification.permission : 'unsupported');
  const standalone = isStandalone();
  return `<div class="top"><h1>Settings</h1></div>
  <div class="card"><h3>Your details (used in messages and quotations)</h3><form data-form="profile"><div class="body" style="display:flex;flex-wrap:wrap;gap:12px;padding:0">
    ${F('business', 'Business / your name', { value: s.business })}${F('phone', 'Phone', { value: s.phone, half: true })}${F('email', 'Email', { value: s.email, half: true })}
    ${F('currency', 'Currency', { value: s.currency, half: true })}${F('dial', 'Country dial code (for WhatsApp)', { value: s.dial, half: true })}${F('remindDays', 'Default reminder: days before due', { type: 'number', value: s.remindDays })}
  </div><div class="acts"><button class="btn primary" data-act="saveProfile">Save</button></div></form></div>
  <div class="sec">App</div><div class="card">
    <div class="row sp"><div>📲 Install<div class="sub">${standalone ? 'Running as an installed app ✔' : 'Install to use offline from your home screen'}</div></div>${standalone ? '' : `<button class="btn primary small" id="instNow" data-act="install" ${deferredInstall ? '' : 'hidden'}>Install</button>`}</div>
    ${standalone || deferredInstall ? '' : '<div class="help" style="margin-top:6px">Android Chrome: menu ⋮ → <b>Install app</b> (or Add to Home screen). iPhone Safari: Share → Add to Home Screen.</div>'}
    <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
    <div class="row sp"><div>🔔 Notifications<div class="sub">Status: ${perm}${s.notify ? ' · enabled' : ''}. They fire while the app is open or running in the background.</div></div><button class="btn small" data-act="enableNotif">Enable</button></div>
    <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
    <div class="row sp"><div>📅 Calendar alarms<div class="sub">Alarms before the due date, on the due day and 1 hour before. They ring even when the app is closed.</div></div><button class="btn small" data-act="exportIcs">Add all to calendar</button></div>
    <label class="help" style="display:flex;gap:8px;margin-top:8px"><input type="checkbox" data-chg="toggleAutoCal" ${s.autoCal ? 'checked' : ''}> Offer a calendar alarm every time I save something with a due date</label>
    <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
    <div class="row sp"><div>🔒 App PIN<div class="sub">${s.pin ? 'PIN lock is ON' : 'Optional lock when opening the app'}</div></div><div class="row"><button class="btn small" data-act="setPin">${s.pin ? 'Change' : 'Set PIN'}</button>${s.pin ? '<button class="btn small danger" data-act="clearPin">Remove</button>' : ''}</div></div></div>
  <div class="sec">About</div><div class="card row sp"><div>Earn &amp; Save<div class="sub">Version ${APP_VERSION}${standalone ? '' : ' · web version, always the latest'}</div></div>${standalone ? '<a class="btn small" href="#/updates">Check for updates</a>' : ''}</div>
  <div class="card row sp" style="margin-top:10px"><div>Something wrong?<div class="sub">Tell the developer</div></div><button class="btn small" data-act="feedback">Report a problem</button></div>
  <div class="sec">Data (stored only on this device)</div><div class="card">
    <div class="sub" style="margin-bottom:10px">Everything is saved in the app's built-in database on this device and works offline. Take a backup now and then, because clearing browser data or uninstalling deletes it. <b>Last backup: ${backupAge()}.</b> Tip: send the backup file to yourself on WhatsApp, email or Google Drive. On a new phone: install the app → Settings → Restore.</div>
    <div class="acts" style="margin:0"><button class="btn" data-act="backup">⬇ Backup (JSON)</button><label class="btn">⬆ Restore<input type="file" accept=".json,application/json" id="restoreFile" hidden></label><button class="btn danger" data-act="wipe">Erase all data</button></div>
    <div class="sub" style="margin:12px 0 6px">Export for Excel / Google Sheets</div><div class="acts" style="margin:0"><button class="btn small" data-act="csvEarnings">⬇ Earnings</button><button class="btn small" data-act="csvExpenses">⬇ Expenses</button><button class="btn small" data-act="csvPayments">⬇ Payments</button></div></div>`;
};
A.saveProfile = (d, t) => { const f = t.closest('form'), v = Object.fromEntries(new FormData(f)); Object.assign(st.settings, { business: v.business, phone: v.phone, email: v.email, currency: v.currency || 'LKR', dial: (v.dial || '94').replace(/\D/g, ''), remindDays: num(v.remindDays, 2) }); save(); toast('Saved'); };
A.enableNotif = async () => {
  if (NATIVE) {
    try { const r = await plug('LocalNotifications').requestPermissions(); st.settings.notify = r.display === 'granted'; } catch (e) { }
    save(); toast(st.settings.notify ? 'Notifications enabled' : 'Permission not granted');
    if (st.settings.notify) { nativeSchedule(); notifyNow('Earn & Save', 'Reminders are on 🔔', 'welcome'); }
    return;
  }
  if (!('Notification' in window)) return toast('Notifications not supported here');
  const p = await Notification.requestPermission(); st.settings.notify = p === 'granted'; save(); toast(p === 'granted' ? 'Notifications enabled' : 'Permission not granted');
  if (p === 'granted') { notify('Earn & Save', 'Reminders are on 🔔', 'welcome'); syncQueue(); registerBackground(); }
};
A.backup = () => { st.settings.lastBackup = Date.now(); save(); download(`earnandsave-backup-${today()}.json`, JSON.stringify(st, null, 1), 'application/json'); toast('Backup downloaded'); };
document.addEventListener('change', e => {
  if (e.target.id !== 'restoreFile') return;
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => { try { const d = JSON.parse(r.result); if (!d.settings || !Array.isArray(d.earnings)) throw 0; if (!confirm('Replace ALL current data with this backup?')) return; st = Object.assign(defaults(), d); save(); toast('Restored'); } catch (x) { toast('Not a valid backup file'); } };
  r.readAsText(f);
});
A.wipe = () => { if (confirm('Erase ALL data on this device? Make a backup first!') && confirm('Really erase everything?')) { st = defaults(); save(); toast('All data erased'); } };
async function nativeShareFile(name, text) {
  try { const w = await plug('Filesystem').writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' }); await plug('Share').share({ title: name, url: w.uri, dialogTitle: name }); }
  catch (e) { toast('Could not share the file'); }
}
function download(name, text, type) { if (NATIVE) return nativeShareFile(name, text); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
const e2 = t => String(t ?? '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
const d8 = x => x.replace(/-/g, '');
const localStamp = d => `${ymd(d).replace(/-/g, '')}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
function icsEvents(only) {
  const ev = [], stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z', want = (k, id) => !only || (only.k === k && only.id === id);
  const alarm = (txt, trig) => `BEGIN:VALARM\nACTION:DISPLAY\nDESCRIPTION:${e2(txt)}\nTRIGGER:${trig}\nEND:VALARM`;
  const add = (uid_, title, desc, start, alarms) => ev.push(`BEGIN:VEVENT\nUID:${uid_}@earnandsave\nDTSTAMP:${stamp}\nDTSTART:${localStamp(start)}\nDTEND:${localStamp(new Date(start.getTime() + 30 * 6e4))}\nSUMMARY:${e2(title)}\nDESCRIPTION:${e2(desc)}\n${alarms.join('\n')}\nEND:VEVENT`);
  const dueAlarms = (title, rd) => [...(rd > 0 ? [alarm(title + ` (due in ${rd} day${rd > 1 ? 's' : ''})`, `-P${rd}D`)] : []), alarm(title + ' (due today)', 'PT0M'), alarm(title + ' (1 hour left)', '-PT1H')];
  st.earnings.forEach(e => { if (want('earning', e.id) && eBal(e) > 0 && e.dueDate) { const t = `💰 Payment due: ${e.title} ${custName(e.customerId)} (${money(eBal(e))})`; add('e' + e.id, t, `Balance ${money(eBal(e))}`, atTime(e.dueDate, '09:00'), dueAlarms(t, num(e.remindDays, st.settings.remindDays))); } });
  st.loans.forEach(l => { if (want('loan', l.id) && lBal(l) > 0 && l.dueDate) { const t = `🏦 Loan due: ${custName(l.customerId) || 'Loan'} (${money(l.installment || lBal(l))})`; add('l' + l.id, t, `Balance ${money(lBal(l))}`, atTime(l.dueDate, '09:00'), dueAlarms(t, num(l.remindDays, st.settings.remindDays))); } });
  st.tasks.forEach(t => { if (want('task', t.id) && !t.done) { const rm = num(t.remind, -1); add('t' + t.id, '✅ ' + t.title, t.desc || '', atTime(t.date, t.time || '09:00'), [alarm(t.title, rm > 0 ? `-PT${rm}M` : 'PT0M')]); } });
  return ev;
}
function downloadIcs(ev, name) {
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//EarnAndSave//EN', ...ev, 'END:VCALENDAR'].join('\n').split('\n').join('\r\n');
  download(name, body, 'text/calendar');
}
A.exportIcs = () => { const ev = icsEvents(); if (!ev.length) return toast('Nothing to export yet'); downloadIcs(ev, 'earnandsave-reminders.ics'); toast('Open the file to add all alarms to your calendar'); };
A.addCal = d => { const ev = icsEvents({ k: d.k, id: d.id }); if (!ev.length) return toast('Nothing to add (already paid or done)'); downloadIcs(ev, 'earnandsave-alarm.ics'); toast('Open the downloaded file → Add to calendar'); };
function offerCal(k, id, has) {
  if (!st.settings.autoCal || !has) return;
  setTimeout(() => { const t = $('#toast'); t.innerHTML = `📅 Add a calendar alarm? <button class="btn small primary" data-act="addCal" data-k="${k}" data-id="${id}">Add</button>`; t.classList.add('show', 'act'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show', 'act'), 9000); }, 700);
}
A.toggleAutoCal = (d, t) => { st.settings.autoCal = t.checked; save(false); toast(t.checked ? 'Calendar prompt on' : 'Calendar prompt off'); };

/* Updates: the app compares its own version with version.json on the server. */
let upd = { info: null, at: 0, err: '' };
const vcmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; } return 0; };
function updState() { // null | 'optional' | 'mandatory' (only the installed app shows updates; the web version refreshes itself)
  if (!isStandalone()) return null;
  const i = upd.info; if (!i || vcmp(i.version, APP_VERSION) <= 0) return null;
  // mandatory if the minimum supported version is higher than ours, or ANY skipped release is mandatory
  return vcmp(APP_VERSION, i.minVersion || '0.0.0') < 0 || pending().some(h => h.type === 'mandatory') ? 'mandatory' : 'optional';
}
function pending() { // every release newer than the installed one, newest first (all are installed together)
  const i = upd.info; if (!i) return [];
  const h = (i.history || []).filter(x => vcmp(x.version, APP_VERSION) > 0).sort((a, b) => vcmp(b.version, a.version));
  return h.length ? h : [{ version: i.version, type: 'optional', notes: [] }];
}
const pendingList = () => pending().map(h => `<div class="hrow" style="text-align:left"><div><b>v${esc(h.version)}</b>${h.title ? ' · ' + esc(h.title) : ''}<div class="sub">${(h.notes || []).map(esc).join(' · ')}</div></div><span class="pill ${h.type === 'mandatory' ? 'overdue' : 'partial'}">${h.type === 'mandatory' ? 'mandatory' : 'optional'}</span></div>`).join('');
async function checkUpdate(manual) {
  try {
    const r = await fetch((NATIVE ? SITE : '') + 'version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('bad status');
    upd.info = await r.json(); upd.at = Date.now(); upd.err = '';
    DB.set('upd', upd).catch(() => { });
    if (manual) toast(updState() ? 'Update available' : 'You are on the latest version ✔');
  } catch (e) {
    upd.err = navigator.onLine ? 'Could not reach the update server' : 'You are offline. Connect to the internet to check';
    if (manual) toast(upd.err);
  }
  if (!isStandalone() && upd.info && vcmp(upd.info.version, APP_VERSION) > 0 && !sessionStorage.easAuto) { sessionStorage.easAuto = 1; return A.doUpdate(); } // plain web: just refresh to the newest files
  const s = updState();
  if (s && !upd.err) { // installed app: tell the user once per version, even when the app is closed on next connect
    const key = upd.info.version + ':' + s;
    if ((await DB.get('updNotified').catch(() => null)) !== key) {
      DB.set('updNotified', key).catch(() => { });
      notifyNow(`⬆️ Update ${upd.info.version} available`, s === 'mandatory' ? 'Mandatory update. Open Earn & Save → Updates to install it.' : 'Optional update. Open Earn & Save → Updates when you like.', 'upd' + upd.info.version);
    }
  }
  enforceUpdate(); updateBadge(); if (route === 'updates') render();
}
function enforceUpdate() {
  if (updState() !== 'mandatory' || $('#modal .force')) return;
  const r = $('#modal'); r.classList.add('open');
  r.innerHTML = `<div class="backdrop" style="background:var(--bg);opacity:.97;z-index:80"></div><div class="sheet force" style="z-index:81;text-align:center"><header><h3>⬆️ Update required</h3></header><div class="body"><div class="help" style="font-size:15px;color:var(--ink)">This is a <b>mandatory</b> update. You are on ${APP_VERSION}; the latest is <b>${esc(upd.info.version)}</b>. Updating installs <b>all ${pending().length} pending update(s)</b> below, including optional ones you skipped. Your data stays safe on this device.</div>${pendingList()}</div><footer><button class="btn primary" data-act="doUpdate">Update now</button></footer></div>`;
}
A.checkUpdate = () => checkUpdate(true);
A.doUpdate = async () => {
  if (!navigator.onLine) return toast('Connect to the internet to update');
  if (NATIVE) { toast('Downloading the new version… open the file to install it'); const B = plug('Browser'); if (B) B.open({ url: APK_URL }); else location.href = APK_URL; return; }
  toast('Updating…');
  try {
    const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update();
    await DB.set('state', st);
    for (const k of await caches.keys()) await caches.delete(k);
    await Promise.all(['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest'].map(f => fetch(f, { cache: 'reload' }).catch(() => { }))); // refresh the HTTP cache too
  } catch (e) { }
  location.reload();
};
V.updates = () => {
  const s = updState(), i = upd.info, hist = (i && i.history) || [];
  const head = s
    ? `<div class="card" style="border-left:4px solid ${s === 'mandatory' ? 'var(--bad)' : 'var(--acc)'}"><div class="row sp"><div class="grow"><div class="ttl">Version ${esc(i.version)} is available</div><div class="sub">You have ${APP_VERSION}${i.releasedOn ? ' · released ' + fmtDate(i.releasedOn) : ''}</div></div><span class="pill ${s === 'mandatory' ? 'overdue' : 'partial'}">${s}</span></div>
       <div class="sub" style="margin-top:8px">${s === 'mandatory' ? '<b>Mandatory:</b> required to keep using the app.' : '<b>Optional:</b> you can update now or keep using this version for the time being.'} Updating installs all ${pending().length} pending update(s) below (${pending().filter(h => h.type === 'mandatory').length} mandatory, ${pending().filter(h => h.type !== 'mandatory').length} optional). Your data is not affected.</div>
       <div style="margin-top:6px">${pendingList()}</div>
       <div class="acts"><button class="btn primary" data-act="doUpdate">⬇ Update now (install all)</button></div></div>`
    : `<div class="card"><div class="row sp"><div class="grow"><div class="ttl">${i ? 'You are up to date ✔' : 'Not checked yet'}</div><div class="sub">Installed version ${APP_VERSION}</div></div><span class="pill paid">${i ? 'latest' : '—'}</span></div></div>`;
  return `<div class="top"><h1>Updates</h1><button class="btn" data-act="checkUpdate">↻ Check now</button></div>
  ${head}
  <div class="sub" style="margin:8px 2px">${upd.at ? 'Last checked ' + new Date(upd.at).toLocaleString() : ''}${upd.err ? ' · <span class="bad">' + esc(upd.err) + '</span>' : ''}</div>
  <div class="sec">Release notes</div>
  <div class="list">${hist.length ? hist.map(h => { const av = vcmp(h.version, APP_VERSION) > 0, mand = h.type === 'mandatory'; return `<div class="card"><div class="row sp"><div class="ttl">v${esc(h.version)}${h.title ? ' · ' + esc(h.title) : ''}</div><div class="row"><span class="pill ${mand ? 'overdue' : 'partial'}">${mand ? 'mandatory' : 'optional'}</span><span class="pill ${av ? 'today' : 'paid'}">${av ? 'available' : vcmp(h.version, APP_VERSION) === 0 ? 'installed' : 'older'}</span></div></div><div class="sub">${h.date ? fmtDate(h.date) : ''}</div><ul style="margin:6px 0 0;padding-left:18px">${(h.notes || []).map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>`; }).join('') : empty('Connect to the internet and tap “Check now” to see release notes.')}</div>`;
};

/* PIN lock */
async function hash(p) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('eas:' + p)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
A.setPin = () => modal({
  title: 'Set app PIN', body: F('pin', 'New PIN (4-8 digits)', { type: 'password', req: true }) + F('pin2', 'Repeat PIN', { type: 'password', req: true }),
  onSubmit: v => { if (!/^\d{4,8}$/.test(v.pin) || v.pin !== v.pin2) { toast('PINs must match and be 4-8 digits'); return false; } hash(v.pin).then(h => { st.settings.pin = h; save(); toast('PIN set'); }); }
});
A.clearPin = () => { if (confirm('Remove PIN lock?')) { st.settings.pin = ''; save(); } };
function lockScreen() {
  return new Promise(res => {
    const r = $('#modal'); r.classList.add('open');
    r.innerHTML = `<div class="backdrop" style="background:var(--bg);opacity:1"></div><form class="sheet" style="text-align:center"><header><h3>🔒 Earn &amp; Save</h3></header><div class="body">${F('pin', 'Enter PIN', { type: 'password' })}<div class="help" id="pinErr"></div></div><footer><button class="btn primary">Unlock</button></footer></form>`;
    const f = $('form', r); setTimeout(() => $('input', f).focus(), 50);
    f.onsubmit = async e => { e.preventDefault(); if (await hash(new FormData(f).get('pin')) === st.settings.pin) { closeModal(); res(); } else { $('#pinErr').textContent = 'Wrong PIN'; $('input', f).value = ''; } };
  });
}

/* ---------- boot ---------- */
(async function boot() {
  await load();
  runRecurring() && save(false);
  try { const c = await DB.get('upd'); if (c && c.info) upd = c; } catch (e) { }
  if (st.settings.pin) await lockScreen();
  if (NATIVE && 'serviceWorker' in navigator) { // the APK bundles its files: no service worker / stale cache
    navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(() => { });
    if (window.caches) caches.keys().then(ks => ks.forEach(k => caches.delete(k))).catch(() => { });
  } else if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller; // reload once when a new version takes over, so fixes show immediately
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !sessionStorage.easReloaded) { sessionStorage.easReloaded = 1; location.reload(); } });
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }
  if (NATIVE) { try { const r = await plug('LocalNotifications').checkPermissions(); st.settings.notify = r.display === 'granted'; } catch (e) { } }
  const q = location.hash.split('?')[1] || '';
  render();
  if (!st.settings.onboarded && !$('#modal .force')) onboarding();
  if (q.includes('new=1')) { const r = location.hash.replace(/^#\/?/, '').split('?')[0]; history.replaceState(null, '', '#/' + r); if (r === 'earnings') A.addEarning(); if (r === 'tasks') A.addTask(); }
  checkNotifications(); syncQueue(); registerBackground();
  enforceUpdate(); checkUpdate();
  setInterval(checkUpdate, 6 * 3600 * 1000);
  window.addEventListener('online', () => checkUpdate()); // back online: look for updates and notify
  setInterval(checkNotifications, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { const n = runRecurring(); if (n) { save(false); toast(`${n} recurring entr${n > 1 ? 'ies' : 'y'} added`); } checkNotifications(); checkUpdate(); render(); } });
  window.addEventListener('beforeunload', () => { DB.set('state', st); });
})();
