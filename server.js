'use strict';
/* MONTRA public web version — Node http + pg (only dependency).
   Dashboard-first: no in-app voice. Tamim sends voice notes to Muse in chat;
   Muse updates this app directly via the agent-token API (see /api/agent/*).
   Finance data is per-user, email+password auth. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL || '';
const TABLES = ['accounts','transactions','categories','goals','contributions','settings','vocab','investments','trades','batches','agent_tokens'];
const DEFAULT_CATEGORIES = ['Food','Transportation','Shopping','Bills','Rent','Entertainment','Health','Education','Family','Personal','Other'];
const INCOME_CATEGORIES = ['Salary','Business','Freelancing','Trading Profit','Other Income'];

/* ---------------- Store: Postgres or in-memory ---------------- */
let pool = null, dbMode = 'memory';
const mem = { users: [], sessions: [] };
for (const t of TABLES) mem[t] = [];
let memId = 1;

async function initDb() {
  if (!DATABASE_URL) {
    console.warn('[MONTRA] WARNING: DATABASE_URL is not set — running with IN-MEMORY store. Data will be lost on restart. Set DATABASE_URL (Neon Postgres) for production.');
    return;
  }
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: DATABASE_URL, ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false } });
  await pool.query(`CREATE TABLE IF NOT EXISTS montra_users (
    id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS montra_sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES montra_users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT now())`);
  for (const t of TABLES) {
    await pool.query(`CREATE TABLE IF NOT EXISTS montra_${t} (
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES montra_users(id) ON DELETE CASCADE,
      data JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ DEFAULT now())`);
    await pool.query(`CREATE INDEX IF NOT EXISTS montra_${t}_user_idx ON montra_${t}(user_id)`);
  }
  dbMode = 'postgres';
  console.log('[MONTRA] Postgres connected, tables ready (montra_*).');
}

const store = {
  async createUser(email, passHash) {
    if (pool) { const r = await pool.query('INSERT INTO montra_users(email,pass_hash) VALUES($1,$2) RETURNING id,email', [email, passHash]); return r.rows[0]; }
    if (mem.users.some(u => u.email === email)) { const e = new Error('exists'); e.code = '23505'; throw e; }
    const u = { id: memId++, email, pass_hash: passHash }; mem.users.push(u); return { id: u.id, email };
  },
  async userByEmail(email) {
    if (pool) { const r = await pool.query('SELECT * FROM montra_users WHERE email=$1', [email]); return r.rows[0] || null; }
    return mem.users.find(u => u.email === email) || null;
  },
  async createSession(token, userId) {
    if (pool) await pool.query('INSERT INTO montra_sessions(token,user_id) VALUES($1,$2)', [token, userId]);
    else mem.sessions.push({ token, user_id: userId });
  },
  async sessionUser(token) {
    if (!token) return null;
    if (pool) { const r = await pool.query('SELECT u.id,u.email FROM montra_sessions s JOIN montra_users u ON u.id=s.user_id WHERE s.token=$1', [token]); return r.rows[0] || null; }
    const s = mem.sessions.find(x => x.token === token); if (!s) return null;
    const u = mem.users.find(x => x.id === s.user_id); return u ? { id: u.id, email: u.email } : null;
  },
  async deleteSession(token) {
    if (pool) await pool.query('DELETE FROM montra_sessions WHERE token=$1', [token]);
    else mem.sessions = mem.sessions.filter(s => s.token !== token);
  },
  async list(table, userId) {
    if (pool) { const r = await pool.query(`SELECT id,data FROM montra_${table} WHERE user_id=$1 ORDER BY id`, [userId]); return r.rows.map(r => ({ id: r.id, ...r.data })); }
    return mem[table].filter(r => r.user_id === userId).map(r => ({ id: r.id, ...structuredClone(r.data) }));
  },
  async insert(table, userId, data) {
    if (pool) { const r = await pool.query(`INSERT INTO montra_${table}(user_id,data) VALUES($1,$2) RETURNING id`, [userId, JSON.stringify(data)]); return { id: r.rows[0].id, ...data }; }
    const row = { id: memId++, user_id: userId, data: structuredClone(data) }; mem[table].push(row); return { id: row.id, ...structuredClone(data) };
  },
  async update(table, userId, id, data) {
    if (pool) { const r = await pool.query(`UPDATE montra_${table} SET data=$3 WHERE id=$1 AND user_id=$2 RETURNING id`, [id, userId, JSON.stringify(data)]); return r.rowCount ? { id, ...data } : null; }
    const row = mem[table].find(r => r.id === id && r.user_id === userId); if (!row) return null;
    row.data = structuredClone(data); return { id, ...structuredClone(data) };
  },
  async remove(table, userId, id) {
    if (pool) { const r = await pool.query(`DELETE FROM montra_${table} WHERE id=$1 AND user_id=$2`, [id, userId]); return r.rowCount > 0; }
    const before = mem[table].length; mem[table] = mem[table].filter(r => !(r.id === id && r.user_id === userId)); return mem[table].length < before;
  },
  async agentTokenByHash(hash) {
    if (pool) { const r = await pool.query("SELECT id,user_id,data FROM montra_agent_tokens WHERE data->>'tokenHash'=$1", [hash]);
      return r.rows[0] ? { id: r.rows[0].id, userId: r.rows[0].user_id, ...r.rows[0].data } : null; }
    const row = mem.agent_tokens.find(r => r.data.tokenHash === hash);
    return row ? { id: row.id, userId: row.user_id, ...structuredClone(row.data) } : null;
  },
  async wipeUser(userId) {
    for (const t of TABLES) {
      if (pool) await pool.query(`DELETE FROM montra_${t} WHERE user_id=$1`, [userId]);
      else mem[t] = mem[t].filter(r => r.user_id !== userId);
    }
  }
};

/* ---------------- helpers ---------------- */
const nowISO = () => new Date().toISOString();
function todayDhaka() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }); }
function addDays(dateStr, n) { const d = new Date(dateStr + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  const [, salt, hash] = String(stored).split(':'); if (!salt || !hash) return false;
  const calc = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}
function parseCookies(req) {
  const out = {}; for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  } return out;
}
function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''; req.on('data', c => { data += c; if (data.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = v => Math.round(num(v) * 100) / 100;

async function getSettings(userId) {
  const rows = await store.list('settings', userId);
  if (rows.length) return rows[0];
  return store.insert('settings', userId, {
    name: '', currency: 'BDT', monthlyIncome: 0, savingsTarget: 6500, spendingBudget: 0,
    emergencyTarget: 0, dailyLimit: 0, weeklyLimit: 0, onboarded: false,
    alerts: { budget: true, savings: true, daily: true, weekly: true }
  });
}
async function ensureCategories(userId) {
  let cats = await store.list('categories', userId);
  if (!cats.length) {
    for (const name of DEFAULT_CATEGORIES) await store.insert('categories', userId, { name, kind: 'expense', budget: 0, custom: false });
    for (const name of INCOME_CATEGORIES) await store.insert('categories', userId, { name, kind: 'income', budget: 0, custom: false });
    cats = await store.list('categories', userId);
  }
  return cats;
}
async function loadState(userId) {
  const [settings, categories, accounts, transactions, goals, contributions, vocab, investments, trades] = await Promise.all([
    getSettings(userId), ensureCategories(userId), store.list('accounts', userId), store.list('transactions', userId),
    store.list('goals', userId), store.list('contributions', userId), store.list('vocab', userId),
    store.list('investments', userId), store.list('trades', userId)
  ]);
  transactions.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.id - a.id);
  return { settings, categories, accounts, transactions, goals, contributions, vocab, investments, trades };
}

/* ---------------- finance calculations ---------------- */
function accountBalances(state) {
  const bal = {};
  for (const a of state.accounts) bal[a.id] = num(a.openingBalance);
  for (const t of state.transactions) {
    const amt = num(t.amount);
    if (t.type === 'income' && bal[t.accountId] !== undefined) bal[t.accountId] += amt;
    else if (t.type === 'expense' && bal[t.accountId] !== undefined) bal[t.accountId] -= amt;
    else if (t.type === 'transfer') {
      if (bal[t.accountId] !== undefined) bal[t.accountId] -= amt;
      if (bal[t.toAccountId] !== undefined) bal[t.toAccountId] += amt;
    }
  }
  return bal;
}
function computeDashboard(state, today = todayDhaka()) {
  const month = today.slice(0, 7);
  const lastMonthDate = addDays(month + '-01', -1), lastMonth = lastMonthDate.slice(0, 7);
  const tx = state.transactions;
  const sum = (list, type) => money(list.filter(t => t.type === type).reduce((s, t) => s + num(t.amount), 0));
  const todayTx = tx.filter(t => t.date === today), monthTx = tx.filter(t => String(t.date).startsWith(month));
  const lastTx = tx.filter(t => String(t.date).startsWith(lastMonth));
  const bal = accountBalances(state);
  const availableBalance = money(state.accounts.reduce((s, a) => s + (a.type === 'credit' ? -Math.abs(bal[a.id] || 0) : (bal[a.id] || 0)), 0));
  const invested = money(state.investments.reduce((s, i) => s + num(i.invested), 0));
  const portfolioValue = money(state.investments.reduce((s, i) => s + num(i.currentValue), 0));
  const goalSaved = {};
  for (const c of state.contributions) goalSaved[c.goalId] = money((goalSaved[c.goalId] || 0) + num(c.amount));
  const totalSavings = money(Object.values(goalSaved).reduce((s, v) => s + v, 0));
  const monthContrib = money(state.contributions.filter(c => String(c.date).startsWith(month)).reduce((s, c) => s + num(c.amount), 0));
  const s = state.settings;
  const spendingBudget = num(s.spendingBudget) > 0 ? num(s.spendingBudget)
    : Math.max(0, num(s.monthlyIncome) - num(s.savingsTarget));
  const monthExpense = sum(monthTx, 'expense'), monthIncome = sum(monthTx, 'income');
  const remainingBudget = money(spendingBudget - monthExpense);
  const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const dayOfMonth = Number(today.slice(8, 10));
  const remainingDays = Math.max(1, daysInMonth - dayOfMonth + 1);
  const dailyLimit = num(s.dailyLimit) > 0 ? num(s.dailyLimit) : money(Math.max(0, remainingBudget) / remainingDays);
  const todayExpense = sum(todayTx, 'expense'), todayIncome = sum(todayTx, 'income');
  const byCategory = {};
  for (const t of monthTx.filter(t => t.type === 'expense')) byCategory[t.category || 'Other'] = money((byCategory[t.category || 'Other'] || 0) + num(t.amount));
  const categoryBreakdown = Object.entries(byCategory).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
  const goals = state.goals.map(g => {
    const saved = goalSaved[g.id] || 0, target = num(g.target);
    const monthsLeft = g.targetDate ? Math.max(1, Math.ceil((new Date(g.targetDate) - new Date(today)) / 2629746000)) : null;
    return { ...g, saved, progress: target > 0 ? Math.min(100, Math.round(saved / target * 100)) : 0,
      suggestedMonthly: monthsLeft && target > saved ? money((target - saved) / monthsLeft) : 0 };
  });
  const closedTrades = state.trades.filter(t => t.pnl !== null && t.pnl !== undefined && t.pnl !== '');
  const tradePnl = money(closedTrades.reduce((x, t) => x + num(t.pnl), 0));
  const wins = closedTrades.filter(t => num(t.pnl) > 0).length;
  let peak = 0, run = 0, maxDd = 0;
  for (const t of [...closedTrades].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    run += num(t.pnl); peak = Math.max(peak, run); maxDd = Math.max(maxDd, peak - run);
  }
  const insights = [], alerts = [];
  if (categoryBreakdown.length) insights.push(`Most spending this month: ${categoryBreakdown[0].category} (${categoryBreakdown[0].amount}).`);
  if (spendingBudget > 0 && monthExpense > spendingBudget * 0.8 && s.alerts?.budget !== false)
    alerts.push({ kind: 'budget', text: monthExpense > spendingBudget ? 'Monthly spending budget exceeded.' : 'You are approaching your monthly spending limit.' });
  if (num(s.savingsTarget) > 0 && monthContrib >= num(s.savingsTarget))
    alerts.push({ kind: 'savings', text: 'Congratulations! You reached your monthly savings goal.' });
  else if (num(s.savingsTarget) > 0 && dayOfMonth > 20 && monthContrib < num(s.savingsTarget) * 0.5 && s.alerts?.savings !== false)
    alerts.push({ kind: 'savings', text: 'Your savings target is behind schedule this month.' });
  const lastFood = money(lastTx.filter(t => t.type === 'expense' && t.category === 'Food').reduce((x, t) => x + num(t.amount), 0));
  const food = byCategory['Food'] || 0;
  if (lastFood > 0 && food > lastFood * 1.25) insights.push('Food expenses increased compared with last month.');
  if (!tx.length) insights.push('No records yet — Muse-ke voice note-e bolo, ba manually add koro. Figures here come only from your records.');
  // analytics: last 6 months
  const monthly = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - i);
    const m = d.toISOString().slice(0, 7), list = tx.filter(t => String(t.date).startsWith(m));
    monthly.push({ month: m, income: sum(list, 'income'), expense: sum(list, 'expense') });
  }
  return {
    today, month, todayIncome, todayExpense, todayNet: money(todayIncome - todayExpense),
    monthIncome, monthExpense, lastMonthIncome: sum(lastTx, 'income'), lastMonthExpense: sum(lastTx, 'expense'),
    availableBalance, netWorth: money(availableBalance + portfolioValue + totalSavings),
    totalSavings, monthSavings: monthContrib, savingsTarget: num(s.savingsTarget),
    savingsProgress: num(s.savingsTarget) > 0 ? Math.min(100, Math.round(monthContrib / num(s.savingsTarget) * 100)) : 0,
    spendingBudget: money(spendingBudget), remainingBudget, remainingDays, dailyLimit,
    todayRemaining: money(dailyLimit - todayExpense), accountBalances: bal, categoryBreakdown,
    goals, invested, portfolioValue, unrealizedPnl: money(portfolioValue - invested),
    trading: { pnl: tradePnl, trades: closedTrades.length, winRate: closedTrades.length ? Math.round(wins / closedTrades.length * 100) : 0, maxDrawdown: money(maxDd) },
    insights, alerts, monthly
  };
}

/* ---------------- intent parser (Bangla / Banglish / English) ---------------- */
const BN_DIGITS = { '০':'0','১':'1','২':'2','৩':'3','৪':'4','৫':'5','৬':'6','৭':'7','৮':'8','৯':'9' };
const toEnDigits = s => String(s).replace(/[০-৯]/g, d => BN_DIGITS[d]);
const CATEGORY_WORDS = [
  ['Transportation', 'Rickshaw', ['রিকশা','rickshaw','riksha']],
  ['Transportation', '', ['বাস','bus','ট্রেন','train','uber','pathao','যাতায়াত','transport','cng','সিএনজি','fuel','তেল']],
  ['Food', '', ['খাবার','খাবারে','khabar','food','lunch','dinner','breakfast','নাস্তা','চা','tea','coffee','restaurant','biryani','বিরিয়ানি','bazar','বাজার','groceries']],
  ['Shopping', '', ['shopping','শপিং','কেনাকাটা','জামা','clothes','shoes','জুতা']],
  ['Bills', '', ['bill','বিল','electricity','বিদ্যুৎ','internet','ইন্টারনেট','mobile recharge','recharge','রিচার্জ','gas bill']],
  ['Rent', '', ['বাসা ভাড়া','house rent','rent','ভাড়া দিলাম','basa bhara']],
  ['Health', '', ['health','doctor','ডাক্তার','medicine','ওষুধ','hospital','হাসপাতাল','pharmacy']],
  ['Education', '', ['education','school','স্কুল','college','কলেজ','course','কোর্স','book','বই','tuition','টিউশন']],
  ['Family', '', ['family','পরিবার','মা','বাবা','amma','abba']],
  ['Entertainment', '', ['movie','সিনেমা','game','গেম','entertainment','netflix']],
  ['Personal', '', ['personal','salon','সেলুন','haircut','চুল']],
  ['Salary', '', ['salary','বেতন','beton']],
  ['Business', '', ['business','ব্যবসা','bebsa']],
  ['Freelancing', '', ['freelancing','freelance','client','ক্লায়েন্ট','fiverr','upwork']],
  ['Trading Profit', '', ['trading profit','trade profit','ট্রেডিং লাভ']]
];
function findCategory(text, vocab) {
  const low = text.toLowerCase();
  for (const v of vocab || []) {
    if (v.phrase && low.includes(String(v.phrase).toLowerCase()))
      return { category: v.category, subcategory: v.subcategory || '', phrase: v.phrase };
  }
  for (const [cat, sub, words] of CATEGORY_WORDS)
    for (const w of words) if (low.includes(w)) return { category: cat, subcategory: sub, phrase: w };
  return null;
}
function extractAmount(clause) {
  const s = toEnDigits(clause);
  const m = s.match(/(\d[\d,]*(?:\.\d+)?)\s*(হাজার|hajar|thousand|লাখ|lakh|lac|কোটি|crore|k\b)?/i);
  if (!m) {
    const wordNums = { 'এক':1,'দুই':2,'তিন':3,'চার':4,'পাঁচ':5,'ছয়':6,'সাত':7,'আট':8,'নয়':9,'দশ':10,'পনের':15,'বিশ':20,'পঁচিশ':25,'ত্রিশ':30,'চল্লিশ':40,'পঞ্চাশ':50,'ষাট':60,'সত্তর':70,'আশি':80,'নব্বই':90,'একশ':100,'একশত':100,'দুইশ':200,'তিনশ':300,'চারশ':400,'পাঁচশ':500,'ek':1,'dui':2,'tin':3,'char':4,'pach':5,'dosh':10,'ponero':15,'bish':20,'trish':30,'chollish':40,'ponchash':50,'shat':60,'shottor':70,'ashi':80,'nobboi':90 };
    const words = Object.keys(wordNums).sort((a, b) => b.length - a.length).join('|');
    const re = new RegExp('(' + words + ')\\s*(হাজার|hajar|লাখ|lakh)?', 'g');
    let total = 0, found = false, mm;
    while ((mm = re.exec(s)) !== null) {
      found = true;
      total += wordNums[mm[1]] * (mm[2] ? (/লাখ|lakh/.test(mm[2]) ? 100000 : 1000) : 1);
    }
    return found ? total : null;
  }
  let v = parseFloat(m[1].replace(/,/g, ''));
  const unit = (m[2] || '').toLowerCase();
  if (['হাজার','hajar','thousand','k'].includes(unit)) v *= 1000;
  else if (['লাখ','lakh','lac'].includes(unit)) v *= 100000;
  else if (['কোটি','crore'].includes(unit)) v *= 10000000;
  return v;
}
function clauseDate(clause, today) {
  const s = clause.toLowerCase();
  if (/গতকাল|gotokal|yesterday/.test(s)) return addDays(today, -1);
  if (/আগামীকাল|agamikal|tomorrow/.test(s)) return addDays(today, 1);
  return today;
}
let actionSeq = 0;
function parseCommand(text, state, today = todayDhaka()) {
  const original = String(text || '').trim();
  const lowAll = original.toLowerCase();
  // questions -> assistant
  if (/\?|কত|how much|koto|balance|ব্যালেন্স|report|রিপোর্ট|analysis|compare|তুলনা/.test(lowAll) &&
      !/খরচ করেছি|খরচ করলাম|khoroch kor|spent|income হয়েছে|income hoiche|সেভ করতে চাই|save korte chai/.test(lowAll)) {
    return { kind: 'question', actions: [] };
  }
  const clauses = original.split(/[,;।]|\s+আর\s+|\s+and\s+|\s+tarpor\s+|\s+তারপর\s+/i).map(c => c.trim()).filter(Boolean);
  const actions = [];
  for (const clause of clauses) {
    const low = clause.toLowerCase();
    const amount = extractAmount(clause);
    const date = clauseDate(clause, today);
    const cat = findCategory(clause, state.vocab);
    const base = { id: 'a' + (++actionSeq) + Date.now().toString(36), amount, currency: state.settings.currency || 'BDT',
      category: cat?.category || 'Other', subcategory: cat?.subcategory || '', newCategory: false, date,
      note: clause, description: clause, accountId: null, toAccountId: null, paymentMethod: '', goalName: '',
      field: '', targetTxId: null, targetLabel: '', candidates: [], confidence: 'high', clarification: '' };
    const isDelete = /delete|মুছে|বাদ দাও|remove|muche|bad dao/.test(low);
    const isUpdate = /update|change|বদলে|bodle|edit/.test(low);
    const isSavingsGoal = /(সেভ|save|savings|জমাতে|jomate)/.test(low) && /(চাই|chai|want|target|goal|লক্ষ্য|মাসে|mashe|month)/.test(low);
    const isGoalContrib = /(সেভ করলাম|সেভ করবো|save korlam|save korbo|জমা দিলাম|joma dilam|goal.?e dilam|গোলে দিলাম)/.test(low);
    const isIncomeTarget = /(ইনকাম|income)/.test(low) && /(টার্গেট|target|লক্ষ্য)/.test(low);
    const isDailyBudget = /(খরচ করবো|khoroch korbo|daily limit|প্রতিদিন.*খরচ|আজকের বাজেট|ajker budget)/.test(low);
    const isIncome = /ইনকাম|income|আয়|পেয়েছি|peyechi|pelam|পেলাম|salary|বেতন|earned|earn/.test(low);
    const isTransfer = /transfer|ট্রান্সফার|পাঠালাম.*(bkash|nagad|bank)|pathalam/.test(low);
    const isBudget = /budget|বাজেট/.test(low);
    const accMatch = low.match(/rocket|রকেট|bkash|বিকাশ|nagad|নগদ|bank|ব্যাংক|cash|ক্যাশ/);
    const isAccountBalance = accMatch && /(জমা আছে|আছে|balance|ব্যালেন্স|ache)/.test(low) && !/খরচ|khoroch|পাঠালাম|pathalam|transfer/.test(low);
    const isCategory = /category|ক্যাটাগরি/.test(low) && /create|add|বানাও|banao|নতুন|notun/.test(low);
    if (isDelete || isUpdate) {
      const matches = state.transactions.filter(t =>
        (amount === null || num(t.amount) === amount) &&
        (!cat || t.category === cat.category)).slice(0, 5);
      const target = matches[0] || null;
      actions.push({ ...base, intent: isDelete ? 'delete_transaction' : 'update_transaction',
        title: isDelete ? 'Delete transaction' : 'Update transaction',
        targetTxId: target ? target.id : null,
        targetLabel: target ? `${target.date} · ${target.type} · ${target.category} · ${target.amount}` : '',
        candidates: matches.map(t => ({ id: t.id, label: `${t.date} · ${t.type} · ${t.category} · ${t.amount}` })),
        confidence: target ? 'medium' : 'low',
        clarification: target ? 'Exact record shown — confirm explicitly before this happens.' : 'No matching record found. Nothing will be changed.' });
    } else if (isCategory) {
      const name = clause.replace(/.*(?:category|ক্যাটাগরি)\s*/i, '').replace(/create|add|বানাও|banao|নতুন|notun/gi, '').trim() || 'New Category';
      actions.push({ ...base, intent: 'create_category', title: 'Create category', category: name, newCategory: true, amount: null });
    } else if (isSavingsGoal) {
      actions.push({ ...base, intent: 'create_monthly_goal', title: 'Monthly savings target', category: 'Savings',
        goalName: /emergency|জরুরি/.test(low) ? 'Emergency Fund' : '',
        clarification: amount === null ? 'Amount bujhte parini — amount likhe dao.' : '' });
    } else if (isAccountBalance) {
      const names = { rocket: 'Rocket', 'রকেট': 'Rocket', bkash: 'bKash', 'বিকাশ': 'bKash', nagad: 'Nagad', 'নগদ': 'Nagad', bank: 'Bank', 'ব্যাংক': 'Bank', cash: 'Cash', 'ক্যাশ': 'Cash' };
      actions.push({ ...base, intent: 'set_account_balance', title: 'Account balance', category: names[accMatch[0]] || 'Account', goalName: names[accMatch[0]] || 'Account' });
    } else if (isIncomeTarget) {
      actions.push({ ...base, intent: 'update_income_target', title: 'Monthly income target', field: 'monthlyIncome', category: 'Target' });
    } else if (isDailyBudget) {
      actions.push({ ...base, intent: 'create_daily_goal', title: 'Daily spending limit', field: 'dailyLimit', category: 'Budget' });
    } else if (isGoalContrib) {
      actions.push({ ...base, intent: 'contribute_goal', title: 'Savings goal contribution', category: 'Savings',
        goalName: /emergency|জরুরি/.test(low) ? 'Emergency Fund' : '' });
    } else if (isBudget) {
      actions.push({ ...base, intent: 'update_budget', title: 'Update monthly spending budget', field: 'spendingBudget', category: 'Budget' });
    } else if (isTransfer) {
      actions.push({ ...base, intent: 'create_transfer', title: 'Internal transfer', category: 'Transfer' });
    } else if (isIncome) {
      actions.push({ ...base, intent: 'create_income', title: 'Income',
        category: cat && INCOME_CATEGORIES.includes(cat.category) ? cat.category : 'Other Income' });
    } else if (/খরচ|khoroch|spent|spend|কিনলাম|kinlam|দিলাম|dilam|paid|expense/.test(low) || cat) {
      let category = cat?.category, newCategory = false;
      if (!category) {
        // dynamic category suggestion: first meaningful word
        const stop = new Set(['aj','আজ','taka','টাকা','tk','khoroch','খরচ','korchi','করেছি','korlam','করলাম','e','te','তে','এ','diye','দিয়ে','for','on','the','a','spent','expense']);
        const words = low.replace(/[\d০-৯,.\-]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !stop.has(w));
        if (words.length) { category = words[0][0].toUpperCase() + words[0].slice(1); newCategory = true; }
        else category = 'Other';
      }
      actions.push({ ...base, intent: 'create_expense', title: 'Expense', category, newCategory,
        learnPhrase: cat?.phrase || '' });
    } else if (amount !== null) {
      actions.push({ ...base, intent: 'create_expense', title: 'Expense (check category)', confidence: 'low',
        clarification: 'Income na expense bujha jayni — review te thik kore nao.' });
    }
    const last = actions[actions.length - 1];
    if (last && amount === null && !['create_category','delete_transaction','update_transaction'].includes(last.intent)) {
      last.confidence = 'low'; last.clarification = last.clarification || 'Amount pawa jayni — amount likhe dao, guess kora hobe na.';
    }
  }
  return { kind: 'actions', actions };
}

/* ---------------- execute confirmed actions / undo ---------------- */
async function executeActions(userId, body) {
  const { idempotencyKey, sourceText, actions } = body;
  if (!idempotencyKey || !Array.isArray(actions) || !actions.length) throw Object.assign(new Error('actions required'), { status: 400 });
  const batches = await store.list('batches', userId);
  const existing = batches.find(b => b.key === idempotencyKey && !b.undone);
  if (existing) return { ok: true, alreadyApplied: true, batchId: existing.id, summary: existing.summary };
  const state = await loadState(userId);
  const undo = { created: [], deleted: [], settingsBefore: null, vocabCreated: [] };
  const summary = [];
  for (const a of actions) {
    const amount = a.amount === null || a.amount === undefined ? null : money(a.amount);
    if (['create_expense','create_income','create_transfer','create_monthly_goal','create_daily_goal','contribute_goal','update_budget','update_income_target','set_account_balance'].includes(a.intent) && !(amount > 0))
      throw Object.assign(new Error('Every action needs a positive amount. Nothing was saved.'), { status: 400 });
    if (a.intent === 'create_expense' || a.intent === 'create_income' || a.intent === 'create_transfer') {
      if (a.newCategory && a.category && !state.categories.some(c => c.name.toLowerCase() === a.category.toLowerCase())) {
        const c = await store.insert('categories', userId, { name: a.category, kind: 'expense', budget: 0, custom: true });
        undo.created.push({ table: 'categories', id: c.id }); state.categories.push(c);
      }
      const tx = await store.insert('transactions', userId, {
        type: a.intent === 'create_expense' ? 'expense' : a.intent === 'create_income' ? 'income' : 'transfer',
        amount, category: a.category || 'Other', subcategory: a.subcategory || '', date: a.date || todayDhaka(),
        note: a.note || sourceText || '', accountId: a.accountId || null, toAccountId: a.toAccountId || null,
        paymentMethod: a.paymentMethod || '', currency: a.currency || state.settings.currency || 'BDT', source: body.source || 'command'
      });
      undo.created.push({ table: 'transactions', id: tx.id });
      summary.push(`${tx.type} ${amount} (${tx.category})`);
      // learn vocab only after execution
      const phrase = a.learnPhrase || (a.subcategory ? a.subcategory.toLowerCase() : '');
      if (phrase && !state.vocab.some(v => String(v.phrase).toLowerCase() === phrase.toLowerCase())) {
        const v = await store.insert('vocab', userId, { phrase, category: a.category, subcategory: a.subcategory || '' });
        undo.vocabCreated.push(v.id); state.vocab.push(v);
      }
    } else if (a.intent === 'create_monthly_goal' || a.intent === 'create_savings_goal' || a.intent === 'create_daily_goal') {
      if (!undo.settingsBefore) undo.settingsBefore = { ...state.settings };
      const patch = a.intent === 'create_daily_goal' ? { dailyLimit: amount } : { savingsTarget: amount };
      const { id, ...rest } = state.settings;
      state.settings = await store.update('settings', userId, id, { ...rest, ...patch });
      if (a.goalName) {
        const g = await store.insert('goals', userId, { name: a.goalName, target: amount, targetDate: '', monthlyContribution: 0 });
        undo.created.push({ table: 'goals', id: g.id });
      }
      summary.push(a.intent === 'create_daily_goal' ? `daily limit ${amount}` : `savings target ${amount}`);
    } else if (a.intent === 'contribute_goal') {
      let goal = state.goals.find(g => a.goalName && g.name.toLowerCase() === a.goalName.toLowerCase()) || state.goals[0];
      if (!goal) {
        goal = await store.insert('goals', userId, { name: a.goalName || 'Savings Goal', target: num(state.settings.savingsTarget) || amount, targetDate: '', monthlyContribution: 0 });
        undo.created.push({ table: 'goals', id: goal.id }); state.goals.push(goal);
      }
      const c = await store.insert('contributions', userId, { goalId: goal.id, amount, date: a.date || todayDhaka(), note: a.note || '' });
      undo.created.push({ table: 'contributions', id: c.id });
      summary.push(`goal contribution ${amount} → ${goal.name}`);
    } else if (a.intent === 'set_account_balance') {
      const name = a.goalName || a.category || 'Account';
      const type = /rocket|bkash|nagad/i.test(name) ? 'mobile banking' : name.toLowerCase();
      const existing = state.accounts.find(x => x.name.toLowerCase() === name.toLowerCase());
      const txDelta = state.transactions.reduce((sum, t) => {
        if (!existing) return sum;
        if (t.type === 'income' && t.accountId === existing.id) return sum + num(t.amount);
        if (t.type === 'expense' && t.accountId === existing.id) return sum - num(t.amount);
        if (t.type === 'transfer' && t.accountId === existing.id) return sum - num(t.amount);
        if (t.type === 'transfer' && t.toAccountId === existing.id) return sum + num(t.amount);
        return sum;
      }, 0);
      if (existing) {
        const { id, ...rest } = existing;
        const updated = await store.update('accounts', userId, id, { ...rest, openingBalance: money(amount - txDelta) });
        Object.assign(existing, updated);
      } else {
        const acc = await store.insert('accounts', userId, { name, type, currency: a.currency || 'BDT', openingBalance: amount });
        undo.created.push({ table: 'accounts', id: acc.id }); state.accounts.push(acc);
      }
      summary.push(`${name} balance ${amount}`);
    } else if (a.intent === 'update_income_target') {
      if (!undo.settingsBefore) undo.settingsBefore = { ...state.settings };
      const { id, ...rest } = state.settings;
      state.settings = await store.update('settings', userId, id, { ...rest, monthlyIncome: amount });
      summary.push(`monthly income target ${amount}`);
    } else if (a.intent === 'update_budget') {
      if (!undo.settingsBefore) undo.settingsBefore = { ...state.settings };
      const { id, ...rest } = state.settings;
      state.settings = await store.update('settings', userId, id, { ...rest, spendingBudget: amount });
      summary.push(`spending budget ${amount}`);
    } else if (a.intent === 'create_category') {
      if (!state.categories.some(c => c.name.toLowerCase() === String(a.category).toLowerCase())) {
        const c = await store.insert('categories', userId, { name: a.category, kind: 'expense', budget: 0, custom: true });
        undo.created.push({ table: 'categories', id: c.id });
      }
      summary.push(`category ${a.category}`);
    } else if (a.intent === 'delete_transaction') {
      const target = state.transactions.find(t => t.id === a.targetTxId);
      if (!target) throw Object.assign(new Error('Delete target not found. Nothing was changed.'), { status: 400 });
      const { id, ...data } = target; undo.deleted.push({ table: 'transactions', data });
      await store.remove('transactions', userId, id);
      summary.push(`deleted ${target.category} ${target.amount}`);
    } else if (a.intent === 'update_transaction') {
      const target = state.transactions.find(t => t.id === a.targetTxId);
      if (!target) throw Object.assign(new Error('Update target not found. Nothing was changed.'), { status: 400 });
      undo.deleted.push({ table: 'transactions', data: (({ id, ...d }) => d)(target), replaceId: target.id });
      const { id, ...data } = target;
      await store.update('transactions', userId, id, { ...data, amount: amount ?? data.amount, category: a.category || data.category });
      summary.push(`updated ${target.category}`);
    }
  }
  const batch = await store.insert('batches', userId, { key: idempotencyKey, sourceText: sourceText || '', summary, undo, undone: false, at: nowISO() });
  return { ok: true, alreadyApplied: false, batchId: batch.id, summary };
}
async function undoBatch(userId, batchId) {
  const batches = await store.list('batches', userId);
  const batch = batchId ? batches.find(b => b.id === batchId) : [...batches].reverse().find(b => !b.undone);
  if (!batch || batch.undone) return { ok: false, error: 'Nothing to undo.' };
  const u = batch.undo || {};
  for (const c of [...(u.created || [])].reverse()) await store.remove(c.table, userId, c.id);
  for (const vid of u.vocabCreated || []) await store.remove('vocab', userId, vid);
  for (const d of u.deleted || []) {
    if (d.replaceId) await store.update(d.table, userId, d.replaceId, d.data);
    else await store.insert(d.table, userId, d.data);
  }
  if (u.settingsBefore) { const { id, ...rest } = u.settingsBefore; await store.update('settings', userId, id, rest); }
  const { id, ...rest } = batch; await store.update('batches', userId, id, { ...rest, undone: true });
  return { ok: true, undone: batch.summary };
}

/* ---------------- assistant (records only, follow-up context) ---------------- */
const assistantCtx = new Map();
function answerAssistant(userId, question, state, today = todayDhaka()) {
  const dash = computeDashboard(state, today);
  const q = String(question || '').toLowerCase();
  const ctx = assistantCtx.get(userId) || {};
  const cur = state.settings.currency === 'BDT' ? '৳' : (state.settings.currency || '৳') + ' ';
  const fmt = v => cur + Number(v).toLocaleString('en-IN');
  const catMatch = findCategory(q, state.vocab);
  let answer, next = { ...ctx };
  const monthTx = state.transactions.filter(t => String(t.date).startsWith(dash.month));
  const lastMonth = addDays(dash.month + '-01', -1).slice(0, 7);
  const lastTx = state.transactions.filter(t => String(t.date).startsWith(lastMonth));
  const catSum = (list, cat) => money(list.filter(t => t.type === 'expense' && t.category === cat).reduce((s, t) => s + num(t.amount), 0));
  if (/compare|তুলনা|last month|গত মাস/.test(q) && (ctx.category || catMatch)) {
    const cat = catMatch?.category || ctx.category;
    answer = `${cat}: this month ${fmt(catSum(monthTx, cat))}, last month ${fmt(catSum(lastTx, cat))}. (From your records only.)`;
    next = { category: cat, period: 'month' };
  } else if (catMatch && /food|খাবার|khabar|what about|আর/.test(q) || (catMatch && ctx.period === 'month' && q.length < 40)) {
    const cat = catMatch.category;
    answer = `This month you spent ${fmt(catSum(monthTx, cat))} on ${cat}.`;
    next = { category: cat, period: 'month' };
  } else if (/today|আজ|ajke/.test(q) && /spend|খরচ|khoroch|koto|কত/.test(q)) {
    answer = `Today: income ${fmt(dash.todayIncome)}, expenses ${fmt(dash.todayExpense)}, net ${fmt(dash.todayNet)}.`;
    next = { period: 'today' };
  } else if (/balance|ব্যালেন্স|account|অ্যাকাউন্ট/.test(q)) {
    answer = state.accounts.length
      ? 'Account balances: ' + state.accounts.map(a => `${a.name} ${fmt(dash.accountBalances[a.id] || 0)}`).join(', ') + `. Available balance ${fmt(dash.availableBalance)} (budget remaining is separate: ${fmt(dash.remainingBudget)}).`
      : 'No accounts added yet, so I cannot show a balance. Add an account first.';
  } else if (/save|সেভ|savings|জমা/.test(q)) {
    answer = `This month you set aside ${fmt(dash.monthSavings)} toward your ${fmt(dash.savingsTarget)} target (${dash.savingsProgress}%). Total in goals: ${fmt(dash.totalSavings)}.`;
  } else if (/where|কোথায়|most|বেশি|breakdown/.test(q)) {
    answer = dash.categoryBreakdown.length
      ? 'This month by category: ' + dash.categoryBreakdown.map(c => `${c.category} ${fmt(c.amount)}`).join(', ') + '.'
      : 'No expenses recorded this month yet.';
    next = { period: 'month' };
  } else if (/month|মাস|mashe/.test(q) || /spend|খরচ|khoroch/.test(q)) {
    answer = `This month: income ${fmt(dash.monthIncome)}, expenses ${fmt(dash.monthExpense)}, remaining budget ${fmt(dash.remainingBudget)}, daily limit about ${fmt(dash.dailyLimit)}.`;
    next = { period: 'month' };
  } else if (/report|রিপোর্ট|summary|সারাংশ/.test(q)) {
    answer = `Summary — Today net ${fmt(dash.todayNet)}. This month income ${fmt(dash.monthIncome)}, expenses ${fmt(dash.monthExpense)}, saved ${fmt(dash.monthSavings)}. Net worth ${fmt(dash.netWorth)}.`;
  } else if (!state.transactions.length) {
    answer = 'I answer only from your MONTRA records, and there are none yet. Add an income or expense first, then ask me again.';
  } else {
    answer = `From your records: this month income ${fmt(dash.monthIncome)}, expenses ${fmt(dash.monthExpense)}. Ask me about today, a category like food, balance, savings, or say "compare with last month".`;
    next = { period: 'month' };
  }
  assistantCtx.set(userId, next);
  return { answer, context: next };
}

/* ---------------- Muse connection (agent token) ----------------
   The signed-in user generates a personal token in Settings. Only its
   SHA-256 hash is stored; the raw token is shown once and never logged.
   Muse sends it as Authorization: Bearer <token> to update the account
   directly from chat voice notes — no password needed. */
const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const agentRate = new Map(); // tokenHash -> {windowStart, count}
function agentRateOk(key) {
  const now = Date.now(), w = agentRate.get(key);
  if (!w || now - w.windowStart > 60000) { agentRate.set(key, { windowStart: now, count: 1 }); return true; }
  return ++w.count <= 60;
}
async function agentAuth(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const rec = await store.agentTokenByHash(hashToken(m[1].trim()));
  if (!rec) return null;
  // best-effort last-used stamp; never block the request on it
  const { id, userId, ...data } = rec;
  store.update('agent_tokens', userId, id, { ...data, lastUsedAt: nowISO() }).catch(() => {});
  return rec;
}
function dashboardTotals(dash) {
  return { today: dash.today, month: dash.month, todayIncome: dash.todayIncome, todayExpense: dash.todayExpense,
    todayNet: dash.todayNet, monthIncome: dash.monthIncome, monthExpense: dash.monthExpense,
    remainingBudget: dash.remainingBudget, dailyLimit: dash.dailyLimit, todayRemaining: dash.todayRemaining,
    monthSavings: dash.monthSavings, savingsTarget: dash.savingsTarget, savingsProgress: dash.savingsProgress,
    availableBalance: dash.availableBalance, netWorth: dash.netWorth };
}

/* ---------------- HTTP routes ---------------- */
const CRUD = {
  accounts: ['name','type','currency','openingBalance'],
  transactions: ['type','amount','category','subcategory','date','note','accountId','toAccountId','paymentMethod','currency'],
  categories: ['name','kind','budget','custom'],
  goals: ['name','target','targetDate','monthlyContribution'],
  contributions: ['goalId','amount','date','note'],
  vocab: ['phrase','category','subcategory'],
  investments: ['name','type','invested','currentValue','date','note'],
  trades: ['instrument','date','entry','exit','stopLoss','takeProfit','lot','risk','pnl','strategy','note','emotion']
};
function pick(body, fields) { const o = {}; for (const f of fields) if (body[f] !== undefined) o[f] = body[f]; return o; }

async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') return sendJson(res, 200, { ok: true, db: dbMode });
  const body = req.method === 'POST' ? await readBody(req).catch(() => ({})) : {};
  if (p === '/api/signup' || p === '/api/login') {
    const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || pw.length < 6)
      return sendJson(res, 400, { error: 'Valid email and a password of at least 6 characters are required.' });
    let user;
    if (p === '/api/signup') {
      try { user = await store.createUser(email, hashPassword(pw)); }
      catch (e) { if (e.code === '23505') return sendJson(res, 409, { error: 'Account already exists. Please log in.' }); throw e; }
      await getSettings(user.id); await ensureCategories(user.id);
    } else {
      user = await store.userByEmail(email);
      if (!user || !verifyPassword(pw, user.pass_hash)) return sendJson(res, 401, { error: 'Wrong email or password.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    await store.createSession(token, user.id);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return sendJson(res, 200, { ok: true, email }, { 'Set-Cookie': `montra_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60*60*24*30}${secure}` });
  }
  if (p === '/api/agent/update' || p === '/api/agent/state') {
    const rec = await agentAuth(req);
    if (!rec) return sendJson(res, 401, { error: 'Invalid or revoked agent token.' });
    if (!agentRateOk(rec.tokenHash)) return sendJson(res, 429, { error: 'Too many agent requests. Try again in a minute.' });
    if (p === '/api/agent/state') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Use GET.' });
      const state = await loadState(rec.userId);
      const dash = computeDashboard(state);
      return sendJson(res, 200, { ok: true, currency: state.settings.currency || 'BDT',
        dashboard: dashboardTotals(dash),
        recentTransactions: state.transactions.slice(0, 20).map(t => ({ id: t.id, date: t.date, type: t.type,
          category: t.category, subcategory: t.subcategory || '', amount: num(t.amount),
          currency: t.currency || 'BDT', note: t.note || '' })) });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST.' });
    const text = String(body.text || '').trim();
    const idempotencyKey = String(body.idempotencyKey || '').trim();
    const today = /^\d{4}-\d{2}-\d{2}$/.test(body.today || '') ? body.today : todayDhaka();
    if (!text) return sendJson(res, 400, { error: 'text is required.' });
    if (!idempotencyKey) return sendJson(res, 400, { error: 'idempotencyKey is required so a retry never duplicates.' });
    const state = await loadState(rec.userId);
    const parsed = parseCommand(text, state, today);
    if (parsed.kind === 'question')
      return sendJson(res, 200, { ok: true, kind: 'question', ...answerAssistant(rec.userId, text, state, today) });
    const actions = parsed.actions;
    const unclear = actions.filter(a => a.amount === null || a.amount === undefined || a.confidence === 'low');
    if (!actions.length || unclear.length)
      return sendJson(res, 422, { ok: false, error: 'Could not parse confidently — nothing was saved. Amount shoho abar bolo.',
        actions: actions.map(a => ({ intent: a.intent, amount: a.amount, category: a.category, clarification: a.clarification || '' })) });
    const destructive = actions.some(a => ['delete_transaction','update_transaction'].includes(a.intent));
    if (destructive && body.confirmDestructive !== true)
      return sendJson(res, 422, { ok: false, error: 'Delete/update needs confirmDestructive:true with the exact record. Nothing was changed.',
        actions: actions.map(a => ({ intent: a.intent, targetTxId: a.targetTxId, targetLabel: a.targetLabel })) });
    try {
      const r = await executeActions(rec.userId, { idempotencyKey, sourceText: text, actions, source: 'agent' });
      const fresh = await loadState(rec.userId);
      return sendJson(res, 200, { ok: true, alreadyApplied: r.alreadyApplied, batchId: r.batchId, summary: r.summary,
        actions: actions.map(a => ({ intent: a.intent, amount: a.amount, category: a.category, subcategory: a.subcategory || '', date: a.date })),
        dashboard: dashboardTotals(computeDashboard(fresh, today)) });
    } catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
  }
  const user = await store.sessionUser(parseCookies(req).montra_session);
  if (!user) return sendJson(res, 401, { error: 'Please log in.' });
  if (p === '/api/logout') { await store.deleteSession(parseCookies(req).montra_session);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'montra_session=; HttpOnly; Path=/; Max-Age=0' }); }
  if (p === '/api/me') return sendJson(res, 200, { email: user.email });
  if (p === '/api/state') {
    const state = await loadState(user.id);
    const toks = await store.list('agent_tokens', user.id);
    const agentToken = toks.length ? { connected: true, createdAt: toks[0].createdAt || '', lastUsedAt: toks[0].lastUsedAt || '' } : { connected: false };
    return sendJson(res, 200, { email: user.email, ...state, agentToken, dashboard: computeDashboard(state) });
  }
  if (p === '/api/agent-token') {
    if (req.method === 'GET') {
      const toks = await store.list('agent_tokens', user.id);
      return sendJson(res, 200, toks.length
        ? { connected: true, createdAt: toks[0].createdAt || '', lastUsedAt: toks[0].lastUsedAt || '' }
        : { connected: false });
    }
    if (req.method === 'POST') { // generate or regenerate: old token stops working immediately
      for (const t of await store.list('agent_tokens', user.id)) await store.remove('agent_tokens', user.id, t.id);
      const token = 'montra_agent_' + crypto.randomBytes(32).toString('base64url');
      await store.insert('agent_tokens', user.id, { tokenHash: hashToken(token), createdAt: nowISO(), lastUsedAt: '' });
      return sendJson(res, 200, { ok: true, token, note: 'Shown once. Copy it now and give it to Muse through the secure entry — never share it with anyone else.' });
    }
    if (req.method === 'DELETE') {
      for (const t of await store.list('agent_tokens', user.id)) await store.remove('agent_tokens', user.id, t.id);
      return sendJson(res, 200, { ok: true, connected: false });
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  if (p === '/api/settings') {
    const cur = await getSettings(user.id); const { id, ...rest } = cur;
    const allowed = pick(body, ['name','currency','monthlyIncome','savingsTarget','spendingBudget','emergencyTarget','dailyLimit','weeklyLimit','onboarded','alerts']);
    const saved = await store.update('settings', user.id, id, { ...rest, ...allowed });
    return sendJson(res, 200, { ok: true, settings: saved });
  }
  if (p === '/api/parse') {
    const state = await loadState(user.id);
    const parsed = parseCommand(body.text || '', state, body.today || todayDhaka());
    if (parsed.kind === 'question') return sendJson(res, 200, { kind: 'question', ...answerAssistant(user.id, body.text, state) });
    return sendJson(res, 200, { kind: 'actions', actions: parsed.actions,
      idempotencyKey: 'batch-' + crypto.createHash('sha256').update(user.id + ':' + String(body.text).trim() + ':' + (body.nonce || '')).digest('hex').slice(0, 24) });
  }
  if (p === '/api/execute') {
    try { return sendJson(res, 200, await executeActions(user.id, body)); }
    catch (e) { return sendJson(res, e.status || 500, { error: e.message }); }
  }
  if (p === '/api/undo') return sendJson(res, 200, await undoBatch(user.id, body.batchId || null));
  if (p === '/api/assistant') {
    const state = await loadState(user.id);
    return sendJson(res, 200, answerAssistant(user.id, body.question || '', state));
  }
  if (p === '/api/export.csv') {
    const state = await loadState(user.id);
    const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const csv = ['date,type,category,subcategory,amount,currency,note',
      ...state.transactions.map(t => [t.date, t.type, t.category, t.subcategory || '', t.amount, t.currency || 'BDT', t.note || ''].map(esc).join(','))].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="montra-transactions.csv"' });
    return res.end(csv);
  }
  if (p === '/api/delete-all') { await store.wipeUser(user.id); await getSettings(user.id); await ensureCategories(user.id);
    return sendJson(res, 200, { ok: true }); }
  const m = p.match(/^\/api\/(accounts|transactions|categories|goals|contributions|vocab|investments|trades)(?:\/(\d+))?$/);
  if (m) {
    const table = m[1], id = m[2] ? Number(m[2]) : null;
    if (req.method === 'POST' && !id) {
      const data = pick(body, CRUD[table]);
      if (table === 'transactions' && !(num(data.amount) > 0)) return sendJson(res, 400, { error: 'Amount must be positive.' });
      return sendJson(res, 200, { ok: true, record: await store.insert(table, user.id, data) });
    }
    if (req.method === 'POST' && id) {
      const existing = (await store.list(table, user.id)).find(r => r.id === id);
      if (!existing) return sendJson(res, 404, { error: 'Not found.' });
      const { id: _id, ...rest } = existing;
      return sendJson(res, 200, { ok: true, record: await store.update(table, user.id, id, { ...rest, ...pick(body, CRUD[table]) }) });
    }
    if (req.method === 'DELETE' && id) return sendJson(res, 200, { ok: await store.remove(table, user.id, id) });
  }
  return sendJson(res, 404, { error: 'Not found.' });
}

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png' };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(__dirname, 'public', path.normalize(file));
    if (!full.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(fs.readFileSync(full));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error.' });
  }
});
initDb().then(() => server.listen(PORT, () => console.log(`[MONTRA] listening on :${PORT} (db=${dbMode})`)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
