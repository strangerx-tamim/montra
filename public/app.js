'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let S = null, tab = 'home', lang = 'auto', listening = false, recog = null, lastBatchId = null;
let txFilter = { q: '', type: 'all', category: 'all' };
let assistantLog = [];
const fmt = v => (S?.settings?.currency === 'BDT' || !S ? '৳' : S.settings.currency + ' ') + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
async function api(path, opts = {}) {
  const r = await fetch(path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Request failed');
  return data;
}
async function load() { S = await api('/api/state'); render(); }
function toast(msg, undo) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div'); t.className = 'toast';
  t.innerHTML = `<span>${esc(msg)}</span>` + (undo ? '<button class="btn small" id="undoBtn">Undo</button>' : '');
  document.body.appendChild(t);
  if (undo) $('#undoBtn').onclick = async () => { await api('/api/undo', { body: { batchId: lastBatchId } }); t.remove(); await load(); toast('Undone.'); };
  setTimeout(() => t.remove(), 9000);
}

/* ---------- auth ---------- */
function renderAuth(mode = 'login', err = '') {
  $('#app').innerHTML = `<div class="auth">
    <div class="logo">MONTRA<span>.</span></div>
    <h1>Know your money.<br>Control your spending.<br>Build your wealth.</h1>
    <p class="sub">Voice-first personal wealth manager. Bangla, Banglish or English — just speak, review, confirm.</p>
    <div class="card">
      <h3>${mode === 'login' ? 'Log in' : 'Create account'}</h3>
      <label>Email</label><input id="email" type="email" autocomplete="email" placeholder="you@example.com">
      <label>Password</label><input id="pw" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" placeholder="At least 6 characters">
      <div class="err">${esc(err)}</div>
      <button class="btn" style="width:100%" id="go">${mode === 'login' ? 'Log in' : 'Sign up'}</button>
      <p class="small" style="text-align:center">${mode === 'login' ? 'New here?' : 'Already have an account?'}
        <a href="#" id="switch" style="color:var(--accent)">${mode === 'login' ? 'Create account' : 'Log in'}</a></p>
      <p class="small">Your finance data is private to your account. MONTRA never asks for banking passwords or PINs.</p>
    </div></div>`;
  $('#switch').onclick = e => { e.preventDefault(); renderAuth(mode === 'login' ? 'signup' : 'login'); };
  $('#go').onclick = async () => {
    try { await api(mode === 'login' ? '/api/login' : '/api/signup', { body: { email: $('#email').value, password: $('#pw').value } }); await load(); }
    catch (e) { renderAuth(mode, e.message); }
  };
}

/* ---------- voice: direct mic via Web Speech API (iPhone Safari) ---------- */
const LANGS = { auto: 'bn-BD', bn: 'bn-BD', banglish: 'en-IN', en: 'en-US' };
function speechSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
function voiceGuide() {
  return `<div class="guide"><b style="color:var(--text)">Mic kaj korche na?</b><br>
    ১) Ei page-ta <b>Safari</b> browser-e kholo (Muse app / onno app-er bhetore mic kaj kore na).<br>
    ২) Mic permission chaile <b>Allow</b> dao. Settings → Safari → Microphone → Allow.<br>
    ৩) Home Screen-e add kora app (PWA) theke mic kaj kore na — Safari thekei kholo.<br>
    ৪) Tao na hole text box-e tap kore keyboard-er mic diye bolo, ba type koro — shob kaj hobe.</div>`;
}
function toggleVoice() {
  if (listening) { recog?.stop(); return; }
  if (!speechSupported()) { $('#voiceMsg').innerHTML = voiceGuide(); $('#cmd').focus(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  recog = new SR();
  recog.lang = LANGS[lang] || 'bn-BD';
  recog.interimResults = true; recog.continuous = false; recog.maxAlternatives = 1;
  let finalText = '';
  recog.onstart = () => { listening = true; updateMicUI('Shunchi… bolo'); };
  recog.onresult = e => {
    let interim = '';
    for (const r of e.results) { if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript; }
    $('#transcript').textContent = finalText + interim;
    if (finalText) $('#cmd').value = finalText.trim();
  };
  recog.onerror = e => {
    listening = false; updateMicUI('');
    if (e.error === 'language-not-supported' && recog.lang === 'bn-BD') {
      // fallback bn-IN once
      lang = 'bn'; const r2lang = 'bn-IN';
      $('#voiceMsg').innerHTML = '<div class="guide">Bangla (bn-BD) support nai, bn-IN diye abar try korchi…</div>';
      setTimeout(() => { LANGS.bn = r2lang; toggleVoice(); }, 400); return;
    }
    $('#voiceMsg').innerHTML = voiceGuide();
  };
  recog.onend = () => { listening = false; updateMicUI(finalText ? 'Bujhlam — review korte Send chap dao' : ''); };
  try { recog.start(); } catch { $('#voiceMsg').innerHTML = voiceGuide(); }
}
function updateMicUI(msg) {
  const m = $('#micBtn'); if (!m) return;
  m.classList.toggle('listening', listening); m.textContent = listening ? '■' : '🎙';
  $('#wave')?.classList.toggle('on', listening);
  if (msg !== undefined) $('#voiceStatus').textContent = msg;
}
function speakSummary() {
  const d = S.dashboard;
  const text = `Today income ${d.todayIncome} taka, expenses ${d.todayExpense} taka. This month remaining budget ${d.remainingBudget} taka. Daily limit about ${d.dailyLimit} taka. Savings progress ${d.savingsProgress} percent.`;
  try { const u = new SpeechSynthesisUtterance(text); u.lang = 'en-US'; speechSynthesis.cancel(); speechSynthesis.speak(u); }
  catch { toast(text); }
}
async function sendCommand() {
  const text = $('#cmd').value.trim(); if (!text) return;
  $('#voiceStatus').textContent = 'Bujhtechi…';
  try {
    const r = await api('/api/parse', { body: { text, nonce: Date.now().toString(36) } });
    if (r.kind === 'question') { assistantLog.push({ q: text, a: r.answer }); tab = 'more'; render(); return; }
    if (!r.actions.length) { $('#voiceMsg').innerHTML = '<div class="guide">Bujhte parini. Amount shoho bolo, jemon: “Aj 200 taka khabare khoroch korchi”.</div>'; return; }
    showReview(r.actions, r.idempotencyKey, text);
  } catch (e) { toast(e.message); }
  $('#voiceStatus').textContent = '';
}
function showReview(actions, key, sourceText) {
  const sheet = document.createElement('div'); sheet.className = 'sheet'; sheet.id = 'reviewSheet';
  sheet.innerHTML = `<div class="panel"><h3 style="margin-top:0">Review — confirm na korle kichui save hobe na</h3>
    <p class="sub">“${esc(sourceText)}”</p>
    ${actions.map((a, i) => `<div class="action">
      <div class="row spread"><b>${esc(a.title)}</b><span class="small">${esc(a.intent)}</span></div>
      ${a.targetLabel ? `<div class="small">Record: ${esc(a.targetLabel)}</div>` : ''}
      ${a.clarification ? `<div class="alert">${esc(a.clarification)}</div>` : ''}
      <div class="grid grid2" style="grid-template-columns:1fr 1fr">
        <div><label>Amount</label><input data-i="${i}" class="amt" type="number" inputmode="decimal" value="${a.amount ?? ''}"></div>
        <div><label>Category</label><input data-i="${i}" class="cat" value="${esc(a.category || '')}"></div>
      </div>
      <label class="row" style="gap:8px"><input type="checkbox" class="keep" data-i="${i}" checked style="width:auto"> Ei action-ta rakho</label>
      ${['delete_transaction','update_transaction'].includes(a.intent) ? `<label class="row" style="gap:8px;color:var(--red)"><input type="checkbox" class="ack" data-i="${i}" style="width:auto"> Ha, exact ei record-tai ${a.intent === 'delete_transaction' ? 'delete' : 'update'} koro</label>` : ''}
    </div>`).join('')}
    <div class="row"><button class="btn ghost" id="cancelReview">Cancel</button>
    <button class="btn" id="confirmReview" style="flex:1">Confirm ${actions.length} action${actions.length > 1 ? 's' : ''}</button></div></div>`;
  document.body.appendChild(sheet);
  $('#cancelReview').onclick = () => sheet.remove();
  $('#confirmReview').onclick = async () => {
    const chosen = [];
    actions.forEach((a, i) => {
      if (!sheet.querySelector(`.keep[data-i="${i}"]`).checked) return;
      const ack = sheet.querySelector(`.ack[data-i="${i}"]`);
      if (ack && !ack.checked) throw new Error('Delete/update-er jonno explicit confirm checkbox lagbe.');
      chosen.push({ ...a, amount: sheet.querySelector(`.amt[data-i="${i}"]`).value === '' ? null : Number(sheet.querySelector(`.amt[data-i="${i}"]`).value),
        category: sheet.querySelector(`.cat[data-i="${i}"]`).value });
    });
    try {
      const r = await api('/api/execute', { body: { idempotencyKey: key, sourceText, actions: chosen } });
      lastBatchId = r.batchId; sheet.remove(); $('#cmd') && ($('#cmd').value = '');
      await load(); toast(r.alreadyApplied ? 'Agei save hoyeche — duplicate hoyni.' : 'Save hoyeche: ' + r.summary.join(', '), true);
    } catch (e) { toast(e.message); }
  };
}

/* ---------- views ---------- */
function stat(label, value, cls = '') { return `<div class="stat"><div class="l">${label}</div><div class="v ${cls}">${value}</div></div>`; }
function txRow(t) {
  const sign = t.type === 'income' ? '+' : t.type === 'expense' ? '−' : '⇄';
  const cls = t.type === 'income' ? 'pos' : t.type === 'expense' ? 'neg' : '';
  return `<div class="tx"><div><b>${esc(t.category)}${t.subcategory ? ' › ' + esc(t.subcategory) : ''}</b>
    <div class="meta">${esc(t.date)} · ${esc(t.type)}${t.note ? ' · ' + esc(t.note) : ''}</div></div>
    <div style="text-align:right"><b class="${cls}">${sign}${fmt(t.amount)}</b>
    <div><button class="chip" onclick="editTx(${t.id})">Edit</button> <button class="chip" onclick="delTx(${t.id})">Delete</button></div></div></div>`;
}
function homeView() {
  const d = S.dashboard, s = S.settings;
  return `<div class="greet">Assalamu alaikum${s.name ? ', ' + esc(s.name) : ''}</div>
  <div class="sub">${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · Know your money. Build your wealth.</div>
  ${d.alerts.map(a => `<div class="alert">⚠ ${esc(a.text)}</div>`).join('')}
  <div class="card">
    <div class="row spread"><h3 style="margin:0">✦ Talk to MONTRA</h3><button class="chip" onclick="speakSummary()">🔊 Hear summary</button></div>
    <p class="sub">Bangla, Banglish or English — naturally bolo. Review + confirm na korle kichui record hobe na.</p>
    <div class="row wrapflex">${[['auto','Auto'],['bn','বাংলা'],['banglish','Banglish'],['en','English']].map(([k, l]) =>
      `<button class="chip ${lang === k ? 'on' : ''}" onclick="lang='${k}';render()">${l}</button>`).join('')}</div>
    <div class="wave" id="wave">${'<i></i>'.repeat(21)}</div>
    <div class="micwrap"><button class="mic" id="micBtn" onclick="toggleVoice()" aria-label="Microphone">🎙</button>
    <div class="transcript" id="transcript"></div><div class="small" id="voiceStatus">${speechSupported() ? 'Mic chepe bolo' : 'Ei browser-e mic nai — Safari-te kholo, ba niche type koro'}</div></div>
    <div id="voiceMsg">${speechSupported() ? '' : voiceGuide()}</div>
    <div class="row"><input id="cmd" placeholder="e.g. আজ ২০০ টাকা খাবারে খরচ করেছি" style="flex:1">
    <button class="btn" onclick="sendCommand()">Send</button></div>
    <div class="row wrapflex">
      <button class="chip" onclick="document.getElementById('cmd').value='আজ ১৫০০ টাকা ইনকাম হয়েছে, ২০০ টাকা খাবারে খরচ করেছি, আর এই মাসে ১৫ হাজার টাকা সেভ করতে চাই।'">Example sentence</button>
      <button class="chip" onclick="document.getElementById('cmd').value='rickshaw bhara 50 taka'">rickshaw bhara 50 taka</button>
    </div>
  </div>
  <div class="grid">
    ${stat("Today's income", fmt(d.todayIncome), 'pos')}${stat("Today's expenses", fmt(d.todayExpense), 'neg')}
    ${stat('Today net', fmt(d.todayNet), d.todayNet >= 0 ? 'pos' : 'neg')}${stat('Daily limit left', fmt(d.todayRemaining))}
    ${stat('Net worth', fmt(d.netWorth))}${stat('Available balance', fmt(d.availableBalance))}
    ${stat('Remaining budget', fmt(d.remainingBudget))}${stat('Daily limit', fmt(d.dailyLimit))}
  </div>
  <div class="card"><h3>Savings — ${fmt(d.monthSavings)} / ${fmt(d.savingsTarget)} (${d.savingsProgress}%)</h3>
    <div class="bar"><i style="width:${d.savingsProgress}%"></i></div>
    <p class="sub">Monthly income ${fmt(d.monthIncome)} · expenses ${fmt(d.monthExpense)} · budget ${fmt(d.spendingBudget)} · ${d.remainingDays} days left</p>
    ${d.insights.map(i => `<p class="sub">• ${esc(i)}</p>`).join('')}</div>
  <div class="card"><h3>Spending breakdown (this month)</h3>
    ${d.categoryBreakdown.length ? d.categoryBreakdown.map(c => `<div class="row spread"><span>${esc(c.category)}</span><b>${fmt(c.amount)}</b></div>
      <div class="bar"><i style="width:${d.monthExpense ? Math.round(c.amount / d.monthExpense * 100) : 0}%"></i></div>`).join('') : '<p class="sub">No expenses yet this month.</p>'}</div>
  <div class="card"><h3>Recent transactions</h3>
    ${S.transactions.length ? S.transactions.slice(0, 8).map(txRow).join('') : '<p class="sub">Nothing yet — mic chepe prothom khoroch-ta bolo.</p>'}</div>`;
}
function activityView() {
  let list = S.transactions.filter(t =>
    (txFilter.type === 'all' || t.type === txFilter.type) &&
    (txFilter.category === 'all' || t.category === txFilter.category) &&
    (!txFilter.q || JSON.stringify(t).toLowerCase().includes(txFilter.q.toLowerCase())));
  const cats = [...new Set(S.transactions.map(t => t.category))];
  return `<h2>Activity</h2><div class="card">
    <input placeholder="Search…" value="${esc(txFilter.q)}" oninput="txFilter.q=this.value;render();document.querySelector('input').focus()">
    <div class="row"><select onchange="txFilter.type=this.value;render()">
      ${['all','expense','income','transfer'].map(t => `<option ${txFilter.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <select onchange="txFilter.category=this.value;render()"><option value="all">All categories</option>
      ${cats.map(c => `<option ${txFilter.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
    ${list.length ? list.map(txRow).join('') : '<p class="sub">No matching transactions.</p>'}
    <p><a href="/api/export.csv" style="color:var(--accent)">⬇ Download CSV</a></p></div>`;
}
function planView() {
  const d = S.dashboard;
  return `<h2>Plan</h2>
  <div class="card"><h3>Savings goals</h3>
    ${d.goals.length ? d.goals.map(g => `<div class="tx"><div><b>${esc(g.name)}</b>
      <div class="meta">${fmt(g.saved)} / ${fmt(g.target)} · ${g.progress}%${g.suggestedMonthly ? ' · suggested ' + fmt(g.suggestedMonthly) + '/month' : ''}</div>
      <div class="bar"><i style="width:${g.progress}%"></i></div></div>
      <div><button class="chip" onclick="contribute(${g.id})">+ Add</button> <button class="chip" onclick="delRecord('goals',${g.id})">Delete</button></div></div>`).join('')
      : '<p class="sub">No goals yet.</p>'}
    <div class="row"><input id="goalName" placeholder="Goal name (Emergency Fund)"><input id="goalTarget" type="number" placeholder="Target"></div>
    <div class="row"><input id="goalDate" type="date"><button class="btn small" onclick="addGoal()">Add goal</button></div></div>
  <div class="card"><h3>Category budgets (monthly)</h3>
    ${S.categories.filter(c => c.kind === 'expense').map(c => {
      const spent = d.categoryBreakdown.find(x => x.category === c.name)?.amount || 0;
      return `<div class="row spread"><span>${esc(c.name)} <span class="small">${fmt(spent)}${c.budget ? ' / ' + fmt(c.budget) : ''}</span></span>
      <span class="row" style="width:170px"><input type="number" id="cb-${c.id}" value="${c.budget || ''}" placeholder="Limit">
      <button class="chip" onclick="saveCatBudget(${c.id})">Set</button></span></div>`; }).join('')}
    <div class="row"><input id="newCat" placeholder="New category name"><button class="btn small" onclick="addCategory()">Add</button></div></div>
  <div class="card"><h3>Accounts & wallets</h3>
    ${S.accounts.length ? S.accounts.map(a => `<div class="tx"><div><b>${esc(a.name)}</b><div class="meta">${esc(a.type)} · ${esc(a.currency || 'BDT')}</div></div>
      <div style="text-align:right"><b>${fmt(d.accountBalances[a.id] || 0)}</b>
      <div><button class="chip" onclick="delRecord('accounts',${a.id})">Delete</button></div></div></div>`).join('') : '<p class="sub">No accounts yet — bank, cash, bKash, Nagad add koro.</p>'}
    <div class="row"><input id="accName" placeholder="Name (bKash)"><select id="accType">
      ${['bank','cash','bkash','nagad','credit','other'].map(t => `<option>${t}</option>`).join('')}</select></div>
    <div class="row"><input id="accBal" type="number" placeholder="Current balance"><button class="btn small" onclick="addAccount()">Add account</button></div>
    <p class="small">Balance = opening + income − expense ± transfers. Transfers never count as income/expense.</p></div>
  <div class="card"><h3>Investments — invested ${fmt(d.invested)} · value ${fmt(d.portfolioValue)} · P/L ${fmt(d.unrealizedPnl)}</h3>
    ${S.investments.map(i => `<div class="tx"><div><b>${esc(i.name)}</b><div class="meta">${esc(i.type)} · invested ${fmt(i.invested)}</div></div>
      <div><b>${fmt(i.currentValue)}</b> <button class="chip" onclick="delRecord('investments',${i.id})">Delete</button></div></div>`).join('') || '<p class="sub">No investments yet.</p>'}
    <div class="row"><input id="invName" placeholder="Name"><select id="invType">${['FDR','DPS','Savings','Stocks','Crypto','Other'].map(t => `<option>${t}</option>`).join('')}</select></div>
    <div class="row"><input id="invIn" type="number" placeholder="Invested"><input id="invVal" type="number" placeholder="Current value">
    <button class="btn small" onclick="addInvestment()">Add</button></div></div>
  <div class="card"><h3>Trading journal — P/L ${fmt(d.trading.pnl)} · win rate ${d.trading.winRate}% · max drawdown ${fmt(d.trading.maxDrawdown)}</h3>
    ${S.trades.map(t => `<div class="tx"><div><b>${esc(t.instrument)}</b><div class="meta">${esc(t.date)} · entry ${esc(t.entry)} exit ${esc(t.exit)} lot ${esc(t.lot)} ${esc(t.strategy || '')}</div></div>
      <div><b class="${Number(t.pnl) >= 0 ? 'pos' : 'neg'}">${fmt(t.pnl)}</b> <button class="chip" onclick="delRecord('trades',${t.id})">Delete</button></div></div>`).join('') || '<p class="sub">No trades journaled yet.</p>'}
    <div class="row"><input id="trInst" placeholder="XAUUSD" value="XAUUSD"><input id="trDate" type="date"></div>
    <div class="row"><input id="trEntry" type="number" step="any" placeholder="Entry"><input id="trExit" type="number" step="any" placeholder="Exit">
    <input id="trLot" type="number" step="any" placeholder="Lot"><input id="trPnl" type="number" step="any" placeholder="P/L"></div>
    <div class="row"><input id="trStrategy" placeholder="Strategy / note"><button class="btn small" onclick="addTrade()">Add trade</button></div>
    <p class="small">Trading deposits/withdrawals are transfers, not profit. Journal only — MONTRA never places trades.</p></div>`;
}
function moreView() {
  const d = S.dashboard, s = S.settings;
  const maxM = Math.max(1, ...d.monthly.flatMap(m => [m.income, m.expense]));
  return `<h2>More</h2>
  <div class="card"><h3>Assistant — records thekei answer</h3>
    <div>${assistantLog.map(m => `<p><b>You:</b> ${esc(m.q)}</p><p class="sub"><b>MONTRA:</b> ${esc(m.a)}</p>`).join('') || '<p class="sub">Ask: “How much did I spend this month?” then “What about food?” then “Compare it with last month.”</p>'}</div>
    <div class="row"><input id="askQ" placeholder="Ask about your money…"><button class="btn" onclick="askAssistant()">Ask</button></div></div>
  <div class="card"><h3>Analytics — income vs expense</h3>
    ${d.monthly.map(m => `<div class="small">${m.month} · in ${fmt(m.income)} · out ${fmt(m.expense)}</div>
      <div class="bar"><i style="width:${Math.round(m.income / maxM * 100)}%"></i></div>
      <div class="bar"><i style="width:${Math.round(m.expense / maxM * 100)}%;background:var(--amber)"></i></div>`).join('')}
    <p><a href="/api/export.csv" style="color:var(--accent)">⬇ CSV export</a></p></div>
  <div class="card"><h3>Financial memory (vocab)</h3>
    ${S.vocab.length ? S.vocab.map(v => `<div class="tx"><span>“${esc(v.phrase)}” = ${esc(v.category)}${v.subcategory ? ' › ' + esc(v.subcategory) : ''}</span>
      <button class="chip" onclick="delRecord('vocab',${v.id})">Delete</button></div>`).join('') : '<p class="sub">Confirmed voice entries theke shikhbe, jemon rickshaw bhara = Transportation › Rickshaw.</p>'}</div>
  <div class="card"><h3>Settings</h3>
    <label>Name</label><input id="setName" value="${esc(s.name || '')}">
    <label>Currency</label><select id="setCur">${['BDT','USD','EUR','GBP','INR'].map(c => `<option ${s.currency === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
    <div class="grid grid2" style="grid-template-columns:1fr 1fr">
      <div><label>Monthly income</label><input id="setIncome" type="number" value="${s.monthlyIncome || ''}"></div>
      <div><label>Savings target</label><input id="setSave" type="number" value="${s.savingsTarget ?? 6500}"></div>
      <div><label>Spending budget (0 = income − savings)</label><input id="setBudget" type="number" value="${s.spendingBudget || ''}"></div>
      <div><label>Daily limit (0 = auto)</label><input id="setDaily" type="number" value="${s.dailyLimit || ''}"></div>
    </div>
    <button class="btn" onclick="saveSettings()">Save settings</button>
    <p class="small">Signed in as ${esc(S.email)}</p>
    <div class="row"><button class="btn ghost" onclick="logout()">Log out</button>
    <button class="btn ghost" style="color:var(--red)" onclick="deleteAll()">Delete all my data</button></div></div>`;
}
function onboardingSheet() {
  if (S.settings.onboarded) return '';
  return `<div class="sheet"><div class="panel"><h3 style="margin-top:0">Set up in a minute</h3>
    <p class="sub">Shob optional — skip kore poreo set kora jabe. Savings target-e ৳6,500 suggestion deya ache, change korte paro.</p>
    <label>Name</label><input id="obName" placeholder="Tamim">
    <div class="grid grid2" style="grid-template-columns:1fr 1fr">
      <div><label>Monthly income (৳)</label><input id="obIncome" type="number" placeholder="0"></div>
      <div><label>Monthly savings target (৳)</label><input id="obSave" type="number" value="6500"></div>
      <div><label>Spending budget (৳, optional)</label><input id="obBudget" type="number" placeholder="Auto"></div>
      <div><label>First account</label><select id="obAccType"><option>bkash</option><option>cash</option><option>bank</option><option>nagad</option><option>other</option></select></div>
    </div>
    <label>Account balance (৳)</label><input id="obBal" type="number" placeholder="0">
    <div class="row" style="position:sticky;bottom:0;background:var(--card2);padding-top:12px">
      <button class="btn ghost" onclick="finishOnboarding(true)">Skip</button>
      <button class="btn" style="flex:1" onclick="finishOnboarding(false)">Start</button></div></div></div>`;
}
function render() {
  if (!S) return renderAuth();
  const views = { home: homeView, activity: activityView, plan: planView, more: moreView };
  $('#app').innerHTML = `<div class="wrap">
    <div class="top"><div class="logo">MONTRA<span>.</span></div><div class="small">${esc(S.email)}</div></div>
    ${views[tab]()}
    </div>
    <nav class="nav">
      <button class="${tab === 'home' ? 'on' : ''}" onclick="tab='home';render()">⌂<br>Home</button>
      <button class="${tab === 'activity' ? 'on' : ''}" onclick="tab='activity';render()">☰<br>Activity</button>
      <button class="plus" onclick="quickAdd()">+</button>
      <button class="${tab === 'plan' ? 'on' : ''}" onclick="tab='plan';render()">◎<br>Plan</button>
      <button class="${tab === 'more' ? 'on' : ''}" onclick="tab='more';render()">⚙<br>More</button>
    </nav>${onboardingSheet()}`;
  const cmd = $('#cmd');
  if (cmd) cmd.addEventListener('keydown', e => { if (e.key === 'Enter') sendCommand(); });
  const ask = $('#askQ');
  if (ask) ask.addEventListener('keydown', e => { if (e.key === 'Enter') askAssistant(); });
}

/* ---------- actions ---------- */
async function finishOnboarding(skip) {
  const body = { onboarded: true };
  if (!skip) {
    body.name = $('#obName').value; body.monthlyIncome = Number($('#obIncome').value || 0);
    body.savingsTarget = Number($('#obSave').value || 6500); body.spendingBudget = Number($('#obBudget').value || 0);
    const bal = Number($('#obBal').value || 0), type = $('#obAccType').value;
    if (bal || type) await api('/api/accounts', { body: { name: type === 'bkash' ? 'bKash' : type[0].toUpperCase() + type.slice(1), type, currency: 'BDT', openingBalance: bal } });
  }
  await api('/api/settings', { body }); await load();
}
function quickAdd() {
  const sheet = document.createElement('div'); sheet.className = 'sheet';
  const accOpts = '<option value="">No account</option>' + S.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
  sheet.innerHTML = `<div class="panel"><h3 style="margin-top:0">Quick add</h3>
    <label>Type</label><select id="qaType"><option>expense</option><option>income</option><option>transfer</option></select>
    <label>Amount</label><input id="qaAmt" type="number" inputmode="decimal" placeholder="200">
    <label>Category</label><input id="qaCat" list="catList" placeholder="Food"><datalist id="catList">
      ${S.categories.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>
    <label>Account</label><select id="qaAcc">${accOpts}</select>
    <label>To account (transfer only)</label><select id="qaTo">${accOpts}</select>
    <label>Date</label><input id="qaDate" type="date" value="${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' })}">
    <label>Note</label><input id="qaNote" placeholder="Optional">
    <div class="row"><button class="btn ghost" onclick="this.closest('.sheet').remove()">Cancel</button>
    <button class="btn" style="flex:1" id="qaSave">Save</button></div></div>`;
  document.body.appendChild(sheet);
  $('#qaSave').onclick = async () => {
    try {
      await api('/api/transactions', { body: { type: $('#qaType').value, amount: Number($('#qaAmt').value),
        category: $('#qaCat').value || 'Other', accountId: $('#qaAcc').value ? Number($('#qaAcc').value) : null,
        toAccountId: $('#qaTo').value ? Number($('#qaTo').value) : null, date: $('#qaDate').value,
        note: $('#qaNote').value, currency: S.settings.currency } });
      sheet.remove(); await load(); toast('Saved.');
    } catch (e) { toast(e.message); }
  };
}
async function editTx(id) {
  const t = S.transactions.find(x => x.id === id); if (!t) return;
  const amount = prompt('Amount', t.amount); if (amount === null) return;
  const category = prompt('Category', t.category); if (category === null) return;
  await api('/api/transactions/' + id, { body: { amount: Number(amount), category } }); await load();
}
async function delTx(id) {
  const t = S.transactions.find(x => x.id === id);
  if (!confirm(`Delete this exact record?\n${t.date} · ${t.type} · ${t.category} · ${fmt(t.amount)}`)) return;
  await api('/api/transactions/' + id, { method: 'DELETE' }); await load(); toast('Deleted.');
}
async function delRecord(table, id) {
  if (!confirm('Delete this record?')) return;
  await api(`/api/${table}/${id}`, { method: 'DELETE' }); await load();
}
async function contribute(goalId) {
  const amount = prompt('Koto taka ei goal-e rakhle?'); if (!amount) return;
  await api('/api/contributions', { body: { goalId, amount: Number(amount), date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }) } });
  await load(); toast('Goal-e jog hoyeche.');
}
async function addGoal() {
  await api('/api/goals', { body: { name: $('#goalName').value || 'Savings Goal', target: Number($('#goalTarget').value || 0), targetDate: $('#goalDate').value, monthlyContribution: 0 } });
  await load();
}
async function saveCatBudget(id) { await api('/api/categories/' + id, { body: { budget: Number($('#cb-' + id).value || 0) } }); await load(); toast('Budget set.'); }
async function addCategory() {
  const name = $('#newCat').value.trim(); if (!name) return;
  await api('/api/categories', { body: { name, kind: 'expense', budget: 0, custom: true } }); await load();
}
async function addAccount() {
  await api('/api/accounts', { body: { name: $('#accName').value || 'Account', type: $('#accType').value, currency: S.settings.currency, openingBalance: Number($('#accBal').value || 0) } });
  await load();
}
async function addInvestment() {
  await api('/api/investments', { body: { name: $('#invName').value || 'Investment', type: $('#invType').value,
    invested: Number($('#invIn').value || 0), currentValue: Number($('#invVal').value || 0), date: new Date().toISOString().slice(0, 10) } });
  await load();
}
async function addTrade() {
  await api('/api/trades', { body: { instrument: $('#trInst').value || 'XAUUSD', date: $('#trDate').value || new Date().toISOString().slice(0, 10),
    entry: Number($('#trEntry').value || 0), exit: Number($('#trExit').value || 0), lot: Number($('#trLot').value || 0),
    pnl: Number($('#trPnl').value || 0), strategy: $('#trStrategy').value } });
  await load();
}
async function askAssistant() {
  const q = $('#askQ').value.trim(); if (!q) return;
  const r = await api('/api/assistant', { body: { question: q } });
  assistantLog.push({ q, a: r.answer }); render();
}
async function saveSettings() {
  await api('/api/settings', { body: { name: $('#setName').value, currency: $('#setCur').value,
    monthlyIncome: Number($('#setIncome').value || 0), savingsTarget: Number($('#setSave').value || 0),
    spendingBudget: Number($('#setBudget').value || 0), dailyLimit: Number($('#setDaily').value || 0), onboarded: true } });
  await load(); toast('Settings saved.');
}
async function logout() { await api('/api/logout', { body: {} }); S = null; renderAuth(); }
async function deleteAll() {
  if (!confirm('Shob MONTRA data permanently delete hobe. Sure?')) return;
  await api('/api/delete-all', { body: {} }); await load();
}
load().catch(() => renderAuth());
