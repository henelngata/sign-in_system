# Parliament Daily Register

A sign-in and sign-out register for directors and officers, built with **Next.js 16** (App Router, Server Functions) and SQLite (a local file, or hosted Turso on Vercel).

It runs either on your **own server** (`npm start`) or on **Vercel**. See [Deploying on Vercel](#deploying-on-vercel).

It **only works from the parliament network**. Requests from any other IP address get an "Access restricted" page, and each blocked attempt is logged. That covers pages, the admin area, static files and Server Function calls.

## How it works

- **Sign-in screen (`/`)**: an officer enters their staff number and PIN, then taps **Sign In** when they arrive or **Sign Out** when they leave. The time and IP address are recorded.
  - Each officer gets **one sign-in and one sign-out per day**. Signing in again is refused, including after signing out.
  - The database enforces this, so a double tap or two devices at once still produce exactly one entry.
- **Who's in (`/whos-in`)**: a live list of who is signed in now, who has signed out and who hasn't signed in today. It refreshes every 30 seconds.
  - Directors log in with their own staff number and PIN. Only officers with **"Can view who is signed in"** ticked by the admin get access. Directors already in the database get it automatically when you upgrade.
  - The director login lasts 1 hour, in case it's opened on a shared tablet. Admins can see the list too.
- **Admin (`/admin`)**:
  - See the register for any day: who is present, who has signed out, who hasn't signed in.
  - Export a date range to CSV (opens in Excel).
  - Add, edit or deactivate officers. Reset a PIN or unlock an account.
  - The **Security** page lists the allowed networks and the latest blocked attempts.
- PINs and passwords are stored as salted scrypt hashes. Five wrong PINs lock the account for 15 minutes. Admin sessions are signed, httpOnly, SameSite=strict cookies.

### Why there is a custom server (`server.mjs`)

Next.js on its own can't reliably tell you the visitor's IP. With `next start`, `X-Forwarded-For` is only filled in when the client hasn't sent one, so an outsider could send `X-Forwarded-For: 10.x.x.x` and pass an IP check made in `proxy.ts`. To prevent that:

1. **`server.mjs`** (Next's documented custom-server setup) reads the IP from the TCP connection and blocks anything outside `ALLOWED_NETWORKS` before Next.js runs. It removes any client-supplied `x-client-ip`, then passes the verified IP to the app in that header, along with a random token generated each time the server starts.
2. **`proxy.ts`** rejects any request that doesn't carry that token. If someone starts the app with plain `next start` by mistake, everything returns 403 instead of running without the IP check.

**On your own server, always start the app with `npm start` or `npm run dev`, never `next start`.** On Vercel there is no `server.mjs`. There, `proxy.ts` does the IP check itself using the IP that Vercel's edge reports (see below).

## Setup

Requires Node.js 22.13 or later. Locally the database is a SQLite file (`data/register.db`), so there is no separate database server.

```bash
npm install
cp .env.example .env              # edit ALLOWED_NETWORKS, TIMEZONE, ORG_NAME, SESSION_SECRET
npm run create-admin -- clerk     # prompts for a password (min 10 chars)
npm run build
npm start                         # http://<server-ip>:3000
```

For development, run `npm run dev`. It goes through the same IP guard.

Log in at `/admin/login`, add the officers with their staff numbers and PINs, and the register is ready.

`npm test` builds the app and runs the end-to-end tests in [test/e2e.test.mjs](test/e2e.test.mjs). They cover:

- blocking outside addresses and forged headers
- the fail-closed `next start` check
- the full sign-in and sign-out flow
- the PIN lockout
- the CSV export
- rejecting Server Function calls from other sites

## Project layout

| Path | What it is |
| --- | --- |
| `server.mjs` | Entry point: IP guard in front of Next.js |
| `proxy.ts` | Rejects requests that didn't pass through `server.mjs` |
| `app/page.tsx`, `app/actions.ts` | Sign-in screen and its Server Function |
| `app/admin/(panel)/…` | Register, officers and security pages (login required) |
| `app/admin/actions.ts` | Admin Server Functions (each checks the login itself) |
| `app/admin/export/route.ts` | CSV download |
| `lib/register.ts` | Sign-in rules and database queries |
| `lib/network.mjs`, `lib/schema.mjs`, `lib/hash.mjs` | Shared by `server.mjs`, scripts and the app |

## Recommended rollout: an internal web app, installed on entrance tablets

There's no need for a native (App Store or Play Store) app. The register is a website on the parliament intranet that **installs like an app**:

- **Entrance tablets (main way to sign).** Mount one or two tablets at the staff entrance. Open the register, choose "Add to Home screen" / "Install app", and it opens full-screen with its own icon. Lock the tablet to that app:
  - Android: Screen pinning, or a kiosk/MDM tool
  - iPad: Guided Access
  This is the strongest setup, because people have to physically be at the door to sign.
- **Directors' "Who's in" list.** Directors open `/whos-in` on their office PC or phone while on the parliament network. They can install it to their home screen too.
- **Admin.** Use a normal browser on a clerk's PC.

Why not a native app:

- Store apps need publishing, updates on every device, and developer accounts.
- The network restriction works the same way for a website, because the device has to be on parliament Wi-Fi or the LAN either way.
- One server update reaches everyone at once.

**Decide whether officers may sign from their own phones.** It's allowed today if the phone is on parliament Wi-Fi. That's convenient, but anyone within Wi-Fi range (car park, nearby café) can sign, and an officer could sign for a colleague who shared their PIN. If that matters, give the entrance tablets a fixed IP or their own network segment, and set `ALLOWED_NETWORKS` to only those addresses. Then signing is only possible at the door. Directors and admins would also need to be on those addresses, so if you want to separate the two, raise it and the app can be given a separate kiosk-only rule.

## Deploying on Vercel

Vercel runs only the Next.js part, not `server.mjs`. The app detects this (`VERCEL=1`) and switches to Vercel mode:

- **IP check.** `proxy.ts` reads the visitor's IP from `x-real-ip` / `x-forwarded-for`. Vercel's edge sets these itself and [overwrites anything the visitor sends](https://vercel.com/docs/headers/request-headers#x-forwarded-for), so they can't be faked. Outsiders get the "Access restricted" page, and attempts are logged.
- **Database.** Vercel's filesystem is temporary and not shared between instances, so a SQLite file would lose data. Use a hosted **Turso** (libSQL) database. It speaks SQLite, so the code is the same.

### Steps

1. **Create the database.** In the Vercel dashboard, open **Storage / Marketplace**, choose **Turso**, and connect it to this project. That sets `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. (Or create it at turso.tech and add both variables yourself.)
2. **Set environment variables** (Project → Settings → Environment Variables):
   | Variable | Value |
   | --- | --- |
   | `ALLOWED_NETWORKS` | The parliament's **public** IP address(es) (see below) |
   | `SESSION_SECRET` | A long random string: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `TIMEZONE` | `Africa/Nairobi` |
   | `ORG_NAME` | e.g. `Parliament` |
   | `SECURE_COOKIES` | `true` |
3. **Redeploy** so the new variables take effect. Tables are created automatically on the first request.
4. **Create the first admin** in the hosted database, from your computer:
   ```bash
   TURSO_DATABASE_URL=libsql://… TURSO_AUTH_TOKEN=… npm run create-admin -- clerk
   ```

### The IP rule changes on Vercel: use the parliament's public IP

On your own server inside the building, the app sees internal addresses like `10.10.4.20`. On Vercel the app is on the internet, so it sees the address the parliament's traffic **leaves the building from**: its public IP, shared by everyone inside through the router/NAT. Internal ranges like `10.x` or `192.168.x` will never match on Vercel.

- Ask ICT for the parliament's **static public IP(s)**, or check from inside the building at a site like ifconfig.me. Put those in `ALLOWED_NETWORKS`, for example `41.90.12.34` or `41.90.12.32/29`.
- **The public IP must be static.** If it's dynamic, it will change and lock everyone out until the setting is updated.
- **Everything behind that public IP is allowed**, including guest Wi-Fi if it shares the same internet connection. Ask ICT to give guest Wi-Fi a different public IP, or accept that risk.
- Staff on mobile data (not parliament Wi-Fi) are blocked, which is what you want.

If the parliament can't provide a static public IP, or guest Wi-Fi can't be separated, host the app on an internal server instead (the setup above). There, the check uses internal addresses and the app isn't reachable from the internet at all.

## Passkeys: stopping officers signing in for each other

A staff PIN can be shared with a colleague who is already in the building. A **passkey** ties the account to the officer's own phone: after the PIN, the phone asks for its own screen lock (PIN, fingerprint or face) and signs a one-time challenge. A colleague's phone doesn't hold that key, so it can't sign in for them, even with the right PIN. The app never sees the fingerprint or phone PIN.

- **Setting up (in person):** the admin clicks **Issue setup code** on the Officers page and gives the officer the 6-digit code at their desk. The officer enters their staff number and PIN on their own phone, types the code, and taps **Set up passkey on this phone**. The code works once, expires after 30 minutes, and is cancelled after 5 wrong tries. Without it, a colleague holding a shared PIN could set up the passkey on their own phone first.
- **One device, one officer:** each phone/browser gets a long-lived device id. A phone that belongs to one officer can't set up a passkey for, or sign in, another officer, even with that officer's PIN. Clearing the browser's data gets a new id, so this is a deterrent plus an audit trail rather than a lock: a second device for the same officer is allowed but flagged.
- **Signing in/out on their own phone:** once a phone has a passkey it remembers its officer. Opening the register shows "Good morning, Brian", today's times, and one button. The phone asks for its fingerprint, face or screen PIN, and that's it: no staff number or PIN to type. The passkey (this phone + its screen lock) is the proof. The status stays on screen all day ("Signed in at 08:02"). "Not Brian?" switches to the staff number and PIN form.
- **Directors:** a **View who’s in today** button on their sign-in screen, and on their registered phone the Who's in page offers **Continue as Grace** with the passkey, instead of logging in with staff number and PIN.
- **New or lost phone:** an admin clicks **Reset passkey** on the Officers page, and the officer sets it up again on the new phone.
- **Audit:** Admin → Security lists every set-up, use, failure, reset and expiry.

Settings (`.env`):

| Setting | Values | Use |
| --- | --- | --- |
| `PASSKEYS` | `required` (default), `optional`, `off` | `required`: nobody signs in without a passkey on their own phone; officers without one are shown how to set it up. `optional`: offered to everyone, required for an officer once they have one (useful while enrolling). |
| `PASSKEY_EXPIRY_MINUTES` | `0` (default) or minutes | Demo: forget passkeys after this long so officers are asked again. Use `0` for real use. |
| `PASSKEY_REQUIRE_SETUP_CODE` | `true` (default), `false` | Setting up a passkey needs a one-time code from an admin. |
| `PASSKEY_ONE_DEVICE` | `true` (default), `false` | A phone belongs to one officer. |
| `PASSKEY_DEMO_SIMULATE` | `false` (default), `true` | Demo over plain http: a simulated phone prompt. The phone still keeps its own secret, so other phones are rejected, but there is no hardware key. |
| `PASSKEY_SELF_RESET` | `false` (default), `true` | Demo: officers can reset their own passkey. Anyone with the PIN could then replace it, so keep it `false` for real use. |

**Go-live checklist:** Admin → Security shows whether the register really enforces what it promises (staff network only, passkeys required, set up in person, no demo shortcuts, HTTPS, late flagging). The Register page shows a banner until every item is green.

**Late arrivals:** sign-ins after `REPORTING_TIME` (default 08:00) plus `LATE_GRACE_MINUTES` are tagged "Late" on the register, the Who's in list and the CSV export.

**What it can't prove:** a passkey proves the officer's own phone is inside Parliament and was unlocked. It can't prove who is holding the phone: an officer who hands over their phone and its screen PIN for the day defeats any phone-based system. The building's biometric system remains the strongest proof of identity.

**Passkeys need HTTPS.** Browsers only allow them on `https://` addresses, or on `http://localhost` for testing, and never on a bare IP address such as `http://10.10.4.20:3000`. For a phone demo, use the Vercel deployment (already HTTPS) or ask ICT for an internal name with a certificate (e.g. `https://attendance.parliament.local`).

## Getting the network restriction right

1. **Current setting: any device on the private network.** `ALLOWED_NETWORKS` defaults to every private address range (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`, plus localhost). Anyone connected to the parliament's internal network can use the register from any device: no parliament PC or particular Wi-Fi needed. Public internet addresses are still blocked. To tighten it later (for example, to exclude guest Wi-Fi), ask ICT for the exact LAN, Wi-Fi and VPN ranges, such as `10.10.0.0/16` or `192.168.20.0/24`, and list only those.
2. **Host the app on an internal server.** Ideally it isn't reachable from the internet at all. The IP allowlist is the second layer of protection, not the only one.
3. **If it sits behind nginx, IIS or a load balancer**, every request will appear to come from the proxy's IP. In that case:
   - set `TRUST_PROXY_HOPS=1` (one proxy),
   - make sure the proxy sets `X-Forwarded-For` (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`),
   - firewall the Node port so that **only the proxy** can reach it.
   Leave `TRUST_PROXY_HOPS=0` if users connect straight to Node.
4. **Check NAT.** If the parliament's internet traffic and internal traffic share a public IP, don't allowlist that public IP. Anyone coming in through that gateway would pass. Use the internal ranges instead.
5. **IPv6.** `HOST=0.0.0.0` listens on IPv4 only. Use `HOST=::` to accept IPv6 as well, and add the IPv6 ranges to `ALLOWED_NETWORKS`.
6. After changing `.env`, restart the app. The **Security** page shows the ranges currently in force.

## Running it permanently (Linux, systemd)

```ini
# /etc/systemd/system/register.service
[Unit]
Description=Parliament Daily Register
After=network.target

[Service]
WorkingDirectory=/opt/register
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.mjs
Restart=always
User=register

[Install]
WantedBy=multi-user.target
```

Run `npm run build` first, then `sudo systemctl enable --now register`.

## Backups

On Vercel, the data lives in Turso, which has its own backups and point-in-time restore (see the Turso dashboard). On your own server:

All data is in `data/register.db`. Back it up regularly, for example with a nightly copy using `sqlite3 data/register.db ".backup backup.db"`.
