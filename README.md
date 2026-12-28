# MONTRA — Public Web Version 🎙️

Voice-first personal wealth manager. **Mic direct kaj kore iPhone Safari-te** (HTTPS lagbe).
Know your money. Control your spending. Build your wealth.

## Features
- Talk to MONTRA: big mic, live transcript, Bangla / Banglish / English, text alternative, spoken summary
- Multi-intent parsing: “আজ ১৫০০ টাকা ইনকাম হয়েছে, ২০০ টাকা খাবারে খরচ করেছি, আর এই মাসে ১৫ হাজার টাকা সেভ করতে চাই।” → 3 actions, grouped review, confirm na korle kichui save hoy na
- Dashboard, smart daily budget, savings goals, accounts (bank/cash/bKash/Nagad/credit), investments, XAUUSD trading journal, analytics, CSV export
- Assistant answers only from your stored records (follow-up shoho)
- Email + password accounts, per-user private data. No banking passwords/PINs, ever.

## ⚠️ iPhone mic rules (important)
- Page-ta **Safari browser-e** kholo. Muse app / Facebook / onno app-er bhetorer browser-e mic kaj korbe na.
- **Home Screen-e add kora app (PWA) theke mic kaj kore na** — iOS eta block kore. Safari thekei kholo, bookmark rakho.
- Mic permission chaile **Allow** dao (Settings → Safari → Microphone).
- HTTPS chara mic kaj korbe na (Render-e HTTPS automatic).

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
5. iPhone Safari-te site kholo → Sign up → mic chepe bolo 🎙️

Tables (`montra_users`, `montra_transactions`, …) first boot-e automatic toiri hoy.
Free Render service ghumiye gele first load-e 30–60 second lagte pare.

## Local run
```bash
npm install
npm start          # http://localhost:3000 (DATABASE_URL na thakle in-memory, data restart-e muche jabe)
npm test           # automated API tests
```

## Notes / limits
- Speech recognition browser-er nijer (Web Speech API) — kono external API key nai, voice data MONTRA server-e jay na.
- Bangla recognition bn-BD, na thakle bn-IN fallback.
- Alerts in-app (push notification nai).
- Parsing in-app intent engine, external LLM na. Amount kokhono guess kore na.
