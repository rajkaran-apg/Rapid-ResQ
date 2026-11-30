# RapidResQ — Real Emergency Response Platform (Web + Android app)

Report → Verify → Assign → Respond → Notify → Resolve. Ye prototype nahi hai: real database, real email OTP,
backend-enforced roles, audit trail, live WebSocket updates, GPS + map, aur Android APK.

## Slides ke hisaab se kya-kya real hai

| Slide requirement | Implementation |
|---|---|
| Citizen report + tracking | Public form (GPS / map pin / photo / short video), unguessable ID `RR-XXXXXXXX`, live tracking page, review after resolve; retry-safe request IDs prevent duplicate reports |
| One-tap SOS | Shares current or last known GPS location, appears first in dispatch, and lets the sender add details using a private edit token |
| Offline recovery | Reports and responder status changes queue on the device only after network failures; they sync in order when connectivity returns, with a local reference until a real tracking ID exists |
| Smart dispatch | Recommends available teams by incident type and configured base distance; optional auto-dispatch runs only after human verification |
| Dispatch escalation | An unacknowledged assignment returns to the queue after `ESCALATION_SECONDS`; when auto-dispatch is on, the system tries a team that has not already been used for that incident |
| Duplicate warning | Same-type reports within 500 m and 120 minutes are linked for dispatcher review; reports are never auto-rejected |
| Verify → Assign → Respond → Resolve | Server-side state machine; invalid jumps rejected; team double-booking impossible (atomic claim) |
| Real-time updates | Socket.IO with JWT auth; rooms per role/team/incident; dashboards, dispatch, tracking update without refresh |
| MFA + email | Password → 6-digit email OTP (HMAC-hashed, 10 min, 5 tries); email verification; password reset; SMTP, Brevo HTTPS, and the configured mail script provider |
| RBAC | Admin / Dispatcher / Responder / Viewer checked in backend on every route; viewers never get reporter contact; responders only see their team's incidents |
| Drill-down filters | Date, location, type, severity, status, team, text search; KPI cards click-through |
| Audit trail | Actor, action, time, incident, IP, outcome; denied permissions + failed logins also logged |
| Drag-and-drop dispatch | HTML5 drag-drop (desktop) + tap-to-assign (phone) |
| Dashboards / graphs | Live KPIs, response & resolution time, resolution rate, ratings, Recharts graphs, team performance |
| AI triage | Naive-Bayes NLP model (type + priority + confidence); admin reviews; suggestion and final decision logged |
| Optional Gemini triage | Background second opinion with summary, recommended unit and spam score; strict enum validation; falls back to Naive Bayes |
| Operations assistant | Authenticated local briefing with role-scoped incident and team context; no incident data is sent to an AI provider |
| Audit integrity | SHA-256 hash chain for new audit rows; admins can verify the chain from the Audit trail |
| Cloud deployment | Postgres (Neon/Supabase), Render single service (API + WebSocket + web), env-based secrets, HTTPS |
| Mobile app | Capacitor Android app from the same code; native tokens use Android secure storage, push notifications are optional, and network changes trigger offline sync |

Security: bcrypt passwords, JWT (8h), account lock after 5 failed logins, rate limiting, Zod validation, Helmet headers, CORS allow-list.

## 1. Local run (2 minutes)
    npm install
    cp .env.example .env      # fill ADMIN_EMAIL / ADMIN_PASSWORD
    npm run dev               # web: http://localhost:5173  api: :4000
Bina DATABASE_URL ke temporary in-memory DB chalta hai (restart pe data jata hai). Bina SMTP ke OTP/email server console me print hote hain.
Pehla admin automatically ban jata hai (.env ke ADMIN_EMAIL/PASSWORD se), login pe OTP milega.

## 2. Real services (free)
1. **Database** — neon.tech → new project → copy connection string → `DATABASE_URL`. Tables auto-create hote hain.
2. **Email** — Gmail: 2-Step Verification ON → Google Account → App passwords → 16-char password.
   `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<app password>`, `SMTP_FROM=RapidResQ <you@gmail.com>`
3. **Optional Gemini triage** — Set `GEMINI_API_KEY` and `GEMINI_MODEL` to enable the background second opinion. Both are unset by default, so no incident data is sent to Google and no Gemini API usage occurs. Requests include only incident type, description, and address text; reporter name, phone, email, GPS coordinates, and photos are excluded. Gemini usage may incur provider charges; set a quota before enabling it.
4. **Optional push alerts** — For browser notifications, generate VAPID keys with `npx web-push generate-vapid-keys --json` and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` on Render. For Android, create a Firebase project for package `in.rapidresq.app`, place its `google-services.json` in `android/app/` locally, and set the Firebase service-account JSON in Render as `FIREBASE_SERVICE_ACCOUNT_JSON`. Keep the service-account JSON private; do not commit it. Push is opt-in per staff device. Without these settings, in-app and email alerts continue to work.

## 3. Deploy (Render)
1. Code GitHub pe push karo (`.env` commit mat karo).
2. Render → New → Blueprint (render.yaml) ya Web Service: build `npm install && npm run build`, start `npm start`.
3. Env vars: `DATABASE_URL`, `ADMIN_*`, `SMTP_*`, `CLIENT_URL=https://<your-app>.onrender.com`. (`JWT_SECRET` auto-generate.)
   `ESCALATION_SECONDS` defaults to 60 locally; Render Blueprint uses 180 seconds. For real operations, use 180–300 seconds.
4. Open `https://<your-app>.onrender.com` — web app live. Free plan idle pe sleep hota hai: demo se 1 min pehle URL khol lo.

## 4. Android app (APK)
Prerequisite: Android Studio + Node 20.19–22. `npm run cap:sync` also copies the RapidResQ launcher icon resources into the generated Android project.
    echo "VITE_API_URL=https://<your-app>.onrender.com" > .env.production
    npm run cap:add        # pehli baar
    npm run cap:sync
    npm run cap:open       # Android Studio
`android/app/src/main/AndroidManifest.xml` me add karo (<manifest> ke andar):

    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>
    <uses-permission android:name="android.permission.CAMERA"/>
Build → Build APK(s) → phone me install. (Bina Android Studio ke: Chrome me app URL kholo → "Add to Home screen".)

## 5. Teacher demo flow
1. Admin login (OTP email aayega) → Users & teams: 2 teams banao, unka response unit aur base coordinates set karo, ek Dispatcher aur ek Responder invite karo (email me code → "Forgot password" se password set). Auto-dispatch defaults to Off.
2. Phone 1 (citizen): Report → GPS + photo → tracking ID.
3. Admin: incident kholo → AI suggestion dikhao → priority set karke Verify.
4. Dispatcher: Dispatch board → drag/tap se team assign (responder ko email + live alert).
5. Responder phone: Accept → En route → On site → Resolve. Citizen ka Track page live badalta hai.
6. Admin: Audit trail (AI decision + sab actions), Analytics, Map, filters.
7. Viewer account se RBAC dikhao: contact hidden, admin pages blocked. (API se bhi 403 aata hai.)

## Tests / AI evaluation
    npm test            # API tests (auth, MFA, RBAC, lifecycle, audit, SOS, retry safety)
    npm run eval:ai     # cross-validation accuracy of triage model

## Assistant and audit integrity
- The operations assistant is a deterministic local briefing, not a generative AI model. Its data is built on the server: dispatchers see active incidents and available teams, responders see only their own team's active incidents, and admins see aggregate counts and audit status.
- Each account can make 20 assistant requests per 10 minutes. Queries are recorded in the audit log with the first 60 characters.
- New audit rows are linked by SHA-256 hashes. Older unhashed records are reported as legacy. The integrity check detects edits within the stored chain; it is not an external backup or signed timestamp.
- Gemini triage runs after the citizen receives a response. It has an 8-second timeout, validates the returned type/severity/unit against allowed values, and leaves the Naive-Bayes suggestion in place if configuration, network, or response validation fails. It never dispatches a team automatically.

## Honest limitations (viva me bata sakte ho)
- AI model chhote hand-written dataset (70 samples) pe train hai: 5-fold CV me type ≈ 76%, priority ≈ 44%. Isliye sirf *suggestion* hai, final decision human ka. Real labelled reports add karke `npm run eval:ai` dobara chalao.
- The operations assistant uses fixed local summaries. A generative AI integration is not enabled in this release.
- Optional Gemini triage sends report type, description and address text to Google when both Gemini settings are configured; keep it disabled if that transfer or provider usage is not wanted.
- Photos (max 1.5 MB) and short video clips (max 6 MB) are stored in Postgres and shown only to authorized staff; for high-volume production, move media to object storage.
- Offline queue IndexedDB me isi device par rehti hai jab tak request send ya permanently rejected na ho; queued items ko uninstall/app-data clear karne se pehle internet par sync kar lo.
- Team distance recommendations and optional auto-dispatch depend on correct team base coordinates. A responder can opt in to share GPS while an incident is en route; citizens see the fresh location on the tracking page and staff see it on the live map. Sharing stops when the responder arrives or ends the incident.
- Push alerts use Web Push in supported browsers and Firebase Cloud Messaging in the Android app; staff must opt in on each device and configure VAPID/Firebase credentials. In-app live updates and email remain available as fallback.
- Render free plan sleep karta hai; Gmail SMTP daily limit hai.
