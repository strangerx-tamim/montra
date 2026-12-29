# MONTRA — Public Web Version

Dashboard-first personal wealth manager. **App-er bhetore voice system nai** —
tumi Muse-ke chat-e voice note bolo, Muse analysis kore সরাসরি ei app-e update
kore dey, tumi shudhu app khule check korlei hobe.
Know your money. Control your spending. Build your wealth.

## Features
- Dashboard-first Home: today income/expense/net, daily limit, net worth, remaining budget, savings progress, breakdown, recent transactions
- Muse connection: Settings (More tab) → **Generate token** → token-ta copy kore Muse-ke secure entry diye dao. Erpor chat-e voice note bollei Muse সরাসরি update kore debe, password lagbe na. Token ekbar-i dekhabe, server-e shudhu hash thake. Regenerate/revoke korle ager token sathe sathe bondho.
- Text command-o ache: Bangla/Banglish/English likhe Send, review + confirm na korle kichui save hoy na. Multi-intent parsing: “আজ ১৫০০ টাকা ইনকাম হয়েছে, ২০০ টাকা খাবারে খরচ করেছি, আর এই মাসে ১৫ হাজার টাকা সেভ করতে চাই।” → 3 actions
- Manual quick-add, smart daily budget, savings goals, accounts (bank/cash/bKash/Nagad/credit), investments, XAUUSD trading journal, analytics, CSV export
- Assistant answers only from your stored records (follow-up shoho)
- Email + password accounts, per-user private data. No banking passwords/PINs, ever.

## Muse agent API
Token Settings theke generate hoy (`montra_agent_…`), shudhu hash store hoy, kokhono log hoy na.

```http
POST /api/agent/update
Authorization: Bearer <token>
Content-Type: application/json

{ "text": "আজকে ইনকাম এক হাজার টাকা", "today": "2026-12-29", "idempotencyKey": "unique-per-note" }
```
- Parse kore action-gulo সরাসরি execute kore (yes/no confirm nai), response-e summary + dashboard totals (today/month income-expense, remaining budget, savings).
- Same `idempotencyKey` abar pathale duplicate hobe na (`alreadyApplied: true`).
- Amount bujha na gele `422`, kichui save hoy na — amount guess kore na.
- Delete/update-er jonno `confirmDestructive: true` lagbe, na hole `422`.
- Vul/revoke kora token → `401`. Rate limit: 60 request/minute/token.

```http
GET /api/agent/state
Authorization: Bearer <token>
```
Dashboard totals + recent 20 transactions (read-only).

Token manage (login kora thakte hobe): `POST /api/agent-token` generate/regenerate,
`GET /api/agent-token` status, `DELETE /api/agent-token` revoke.

## Deploy (Render free + Neon free)

### 1. Neon Postgres
1. neon.tech → sign up → new project.
2. Connection string copy koro (postgresql://...).

### 2. Render Web Service
1. render.com → New → Web Service → ei repo connect koro.
2. Settings:
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance: Free
3. Environment variables:
   - `DATABASE_URL` = Neon connection string
   - (PORT Render nije dey, set kora lagbe na)
4. Deploy → `https://your-app.onrender.com/api/health` khule dekho `{"ok":true,"db":"postgres"}` ashe kina.
5. Browser-e site kholo → Sign up/Log in → More tab → Muse connection → Generate token.

Tables (`montra_users`, `montra_transactions`, `montra_agent_tokens`, …) first boot-e automatic toiri hoy.
Free Render service ghumiye gele first load-e 30–60 second lagte pare.

## Local run
```bash
npm install
npm start          # http://localhost:3000 (DATABASE_URL na thakle in-memory, data restart-e muche jabe)
npm test           # automated API tests
```

## Notes / limits
- Kono in-app mic/voice nai, external speech API key-o nai — voice note Muse chat-e jay.
- Alerts in-app (push notification nai).
- Parsing in-app intent engine, external LLM na. Amount kokhono guess kore na.
