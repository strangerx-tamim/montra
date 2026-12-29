'use strict';
const { spawn } = require('child_process');
const PORT = 3457, BASE = `http://127.0.0.1:${PORT}`;
let cookie = '', pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
async function req(path, body, method, headers) {
  const r = await fetch(BASE + path, { method: method || (body ? 'POST' : 'GET'),
    headers: headers || { 'Content-Type': 'application/json', Cookie: cookie },
    body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}
async function main() {
  const env = { ...process.env, PORT: String(PORT) }; delete env.DATABASE_URL;
  const srv = spawn('node', ['server.js'], { cwd: __dirname + '/..', env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  try {
    for (let i = 0; i < 50; i++) { try { const h = await req('/api/health'); if (h.data.ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
    const health = await req('/api/health');
    check('health ok + memory db', health.data.ok === true && health.data.db === 'memory', JSON.stringify(health.data));
    const unauth = await req('/api/state');
    check('unauthenticated state blocked', unauth.status === 401);
    const su = await req('/api/signup', { email: 'tamim@test.local', password: 'secret123' });
    check('signup', su.status === 200 && !!cookie, JSON.stringify(su));
    const st = await req('/api/settings', { name: 'Tamim', currency: 'BDT', monthlyIncome: 50000, savingsTarget: 6500, spendingBudget: 0, onboarded: true });
    check('onboarding settings', st.data.settings.savingsTarget === 6500 && st.data.settings.currency === 'BDT');
    const acc1 = await req('/api/accounts', { name: 'bKash', type: 'bkash', currency: 'BDT', openingBalance: 10000 });
    const acc2 = await req('/api/accounts', { name: 'Cash', type: 'cash', currency: 'BDT', openingBalance: 1000 });
    check('accounts created', !!acc1.data.record.id && !!acc2.data.record.id);
    const example = 'আজ ১৫০০ টাকা ইনকাম হয়েছে, ২০০ টাকা খাবারে খরচ করেছি, আর এই মাসে ১৫ হাজার টাকা সেভ করতে চাই।';
    const parsed = await req('/api/parse', { text: example, nonce: 'test1' });
    const acts = parsed.data.actions || [];
    check('example parses to exactly 3 actions', acts.length === 3, JSON.stringify(acts));
    check('action1 income 1500', acts[0]?.intent === 'create_income' && acts[0]?.amount === 1500, JSON.stringify(acts[0]));
    check('action2 food expense 200', acts[1]?.intent === 'create_expense' && acts[1]?.amount === 200 && acts[1]?.category === 'Food', JSON.stringify(acts[1]));
    check('action3 savings target 15000', acts[2]?.intent === 'create_monthly_goal' && acts[2]?.amount === 15000, JSON.stringify(acts[2]));
    let state = (await req('/api/state')).data;
    check('nothing written before confirmation', state.transactions.length === 0 && state.settings.savingsTarget === 6500);
    const exec = await req('/api/execute', { idempotencyKey: parsed.data.idempotencyKey, sourceText: example, actions: acts });
    check('confirm batch', exec.data.ok === true && exec.data.alreadyApplied === false, JSON.stringify(exec.data));
    state = (await req('/api/state')).data;
    check('dashboard income 1500 expense 200 net 1300',
      state.dashboard.todayIncome === 1500 && state.dashboard.todayExpense === 200 && state.dashboard.todayNet === 1300,
      JSON.stringify(state.dashboard));
    check('savings target now 15000', state.settings.savingsTarget === 15000);
    const again = await req('/api/execute', { idempotencyKey: parsed.data.idempotencyKey, sourceText: example, actions: acts });
    state = (await req('/api/state')).data;
    check('idempotent repeat, no duplicates', again.data.alreadyApplied === true && state.transactions.length === 2);
    // rickshaw mapping
    const rp = await req('/api/parse', { text: 'rickshaw bhara 50 taka', nonce: 'test2' });
    check('rickshaw parses Transportation>Rickshaw 50',
      rp.data.actions[0]?.category === 'Transportation' && rp.data.actions[0]?.subcategory === 'Rickshaw' && rp.data.actions[0]?.amount === 50,
      JSON.stringify(rp.data.actions));
    const rexec = await req('/api/execute', { idempotencyKey: rp.data.idempotencyKey, sourceText: 'rickshaw bhara 50 taka', actions: rp.data.actions });
    state = (await req('/api/state')).data;
    check('vocab learned after confirmation', state.vocab.some(v => v.category === 'Transportation' && v.subcategory === 'Rickshaw'), JSON.stringify(state.vocab));
    // assistant follow-ups
    const a1 = await req('/api/assistant', { question: 'How much did I spend this month?' });
    check('assistant month spend 250', /250/.test(a1.data.answer), a1.data.answer);
    const a2 = await req('/api/assistant', { question: 'What about food?' });
    check('assistant follow-up food 200', /Food/.test(a2.data.answer) && /200/.test(a2.data.answer), a2.data.answer);
    const a3 = await req('/api/assistant', { question: 'Compare it with last month' });
    check('assistant compare food vs last month', /Food/.test(a3.data.answer) && /last month/.test(a3.data.answer), a3.data.answer);
    // transfer excluded
    const before = (await req('/api/state')).data.dashboard;
    await req('/api/transactions', { type: 'transfer', amount: 500, category: 'Transfer', accountId: acc1.data.record.id, toAccountId: acc2.data.record.id, date: before.today, currency: 'BDT' });
    state = (await req('/api/state')).data;
    check('transfer excluded from income/expense',
      state.dashboard.monthIncome === before.monthIncome && state.dashboard.monthExpense === before.monthExpense);
    check('transfer moved balances', state.dashboard.accountBalances[acc1.data.record.id] === 9500 && state.dashboard.accountBalances[acc2.data.record.id] === 1500,
      JSON.stringify(state.dashboard.accountBalances));
    // delete via text intent + undo batch
    const dp = await req('/api/parse', { text: 'rickshaw 50 taka delete koro', nonce: 'test3' });
    check('delete intent finds exact record', dp.data.actions[0]?.intent === 'delete_transaction' && !!dp.data.actions[0]?.targetTxId, JSON.stringify(dp.data.actions));
    const dexec = await req('/api/execute', { idempotencyKey: dp.data.idempotencyKey, sourceText: 'delete rickshaw', actions: dp.data.actions });
    state = (await req('/api/state')).data;
    check('delete executed', !state.transactions.some(t => t.subcategory === 'Rickshaw'));
    const undo = await req('/api/undo', { batchId: dexec.data.batchId });
    state = (await req('/api/state')).data;
    check('undo restores deleted record', undo.data.ok === true && state.transactions.some(t => t.subcategory === 'Rickshaw'));
    // goals/investments/trades smoke
    const goal = await req('/api/goals', { name: 'Emergency Fund', target: 100000, targetDate: '', monthlyContribution: 6500 });
    await req('/api/contributions', { goalId: goal.data.record.id, amount: 6500, date: state.dashboard.today });
    await req('/api/investments', { name: 'DPS', type: 'DPS', invested: 10000, currentValue: 10500 });
    await req('/api/trades', { instrument: 'XAUUSD', date: state.dashboard.today, entry: 2600, exit: 2612, lot: 0.01, pnl: 12 });
    state = (await req('/api/state')).data;
    check('goal contribution + savings progress', state.dashboard.totalSavings === 6500);
    check('investment P/L', state.dashboard.unrealizedPnl === 500);
    check('trading P/L + win rate', state.dashboard.trading.pnl === 12 && state.dashboard.trading.winRate === 100);
    const csvRes = await fetch(BASE + '/api/export.csv', { headers: { Cookie: cookie } });
    const csv = await csvRes.text();
    check('CSV export', csv.includes('date,type,category') && csv.includes('Food'));
    const home = await (await fetch(BASE + '/')).text();
    check('frontend served', home.includes('MONTRA') && home.includes('/app.js'));
    const appJs = await (await fetch(BASE + '/app.js')).text();
    const voiceStrings = ['SpeechRecognition','webkitSpeechRecognition','micBtn','toggleVoice','voiceGuide',
      'speakSummary','Talk to MONTRA','Voice-first','transcript','Hear summary','speechSynthesis','interimResults'];
    check('no in-app voice UI strings in frontend', voiceStrings.every(v => !appJs.includes(v) && !home.includes(v)),
      voiceStrings.filter(v => appJs.includes(v) || home.includes(v)).join(','));
    check('Bangla Muse voice-note card present', appJs.includes('খরচ বা ইনকাম Muse-কে voice note-এ বলো'));
    check('dashboard-first home (stats before note card)',
      appJs.indexOf("Today's income") < appJs.indexOf('খরচ বা ইনকাম Muse-কে'));
    // ---- Muse agent connection ----
    const noTok = await req('/api/agent/update', { text: 'income 5 taka', idempotencyKey: 'x1' }, 'POST',
      { 'Content-Type': 'application/json' });
    check('agent update without token 401', noTok.status === 401, JSON.stringify(noTok));
    const gen = await req('/api/agent-token', {});
    const agentToken = gen.data.token || '';
    check('agent token generated (shown once)', gen.status === 200 && agentToken.startsWith('montra_agent_'), JSON.stringify(gen.data).slice(0, 80));
    const tokStatus = await req('/api/agent-token');
    check('token status connected, raw token not returned again',
      tokStatus.data.connected === true && !JSON.stringify(tokStatus.data).includes(agentToken));
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + agentToken };
    const wrong = await req('/api/agent/update', { text: 'income 5 taka', idempotencyKey: 'x2' }, 'POST',
      { 'Content-Type': 'application/json', Authorization: 'Bearer montra_agent_wrong' });
    check('agent update wrong token 401', wrong.status === 401, JSON.stringify(wrong));
    const todayStr = state.dashboard.today;
    const incomeBefore = state.dashboard.todayIncome;
    const upd = await req('/api/agent/update',
      { text: 'আলহামদুলিল্লাহ আজকে এখন পর্যন্ত ইনকাম এক হাজার টাকা', today: todayStr, idempotencyKey: 'agent-test-1000' }, 'POST', auth);
    check('agent update executes income 1000 directly',
      upd.status === 200 && upd.data.ok === true && upd.data.alreadyApplied === false &&
      upd.data.dashboard.todayIncome === incomeBefore + 1000, JSON.stringify(upd.data));
    const updAgain = await req('/api/agent/update',
      { text: 'আলহামদুলিল্লাহ আজকে এখন পর্যন্ত ইনকাম এক হাজার টাকা', today: todayStr, idempotencyKey: 'agent-test-1000' }, 'POST', auth);
    check('agent idempotent repeat, no duplicate',
      updAgain.data.alreadyApplied === true && updAgain.data.dashboard.todayIncome === incomeBefore + 1000,
      JSON.stringify(updAgain.data));
    const plan = await req('/api/agent/update',
      { text: 'আজকে ৫০০ টাকা সেভ করবো, ৫০০ টাকা খরচ করবো, এই মাসের ইনকাম টার্গেট চল্লিশ হাজার টাকা', today: todayStr, idempotencyKey: 'agent-plan-500' }, 'POST', auth);
    check('agent plan: save 500 contribution, daily limit 500, income target 40000, no fake income/expense',
      plan.status === 200 && plan.data.summary.includes('monthly income target 40000') && plan.data.dashboard.dailyLimit === 500 &&
      plan.data.dashboard.monthSavings >= 500, JSON.stringify(plan.data));
    const rocket = await req('/api/agent/update',
      { text: 'পাঁচ হাজার একশত টাকা জমা আছে আলহামদুলিল্লাহ রকেটে', today: todayStr, idempotencyKey: 'agent-rocket-5100' }, 'POST', auth);
    check('agent Rocket balance 5100 from Bengali words, net worth includes it',
      rocket.status === 200 && rocket.data.summary.includes('Rocket balance 5100') &&
      rocket.data.dashboard.availableBalance >= 5100, JSON.stringify(rocket.data));
    const unclear = await req('/api/agent/update', { text: 'khoroch korchi', today: todayStr, idempotencyKey: 'agent-unclear' }, 'POST', auth);
    check('agent unclear amount 422, nothing guessed', unclear.status === 422 && unclear.data.ok === false, JSON.stringify(unclear.data));
    const agentState = await req('/api/agent/state', null, 'GET', auth);
    check('agent state totals + recent transactions',
      agentState.status === 200 && agentState.data.dashboard.todayIncome === incomeBefore + 1000 &&
      agentState.data.recentTransactions.some(t => t.type === 'income' && t.amount === 1000),
      JSON.stringify(agentState.data).slice(0, 200));
    const revoke = await req('/api/agent-token', null, 'DELETE');
    check('agent token revoked', revoke.data.ok === true && revoke.data.connected === false);
    const afterRevoke = await req('/api/agent/update', { text: 'income 5 taka', idempotencyKey: 'x3' }, 'POST', auth);
    check('revoked token blocked 401', afterRevoke.status === 401, JSON.stringify(afterRevoke));
    const gen2 = await req('/api/agent-token', {});
    const auth2 = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + gen2.data.token };
    const state2 = await req('/api/agent/state', null, 'GET', auth2);
    check('regenerated token works', gen2.data.token !== agentToken && state2.status === 200);
  } finally {
    srv.kill();
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) { console.log('--- server log ---\n' + log); process.exit(1); }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
