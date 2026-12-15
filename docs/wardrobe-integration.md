# Wardrobe backend — external architecture proposal

Status: **Worker deployed and live** at
`https://dice-wardrobe-api.johneverkirby2004.workers.dev` (D1 `dice-wardrobe`,
R2 `dice-wardrobe-skins`; source in `worker/`). The frontend's
`DICE_API_BASE` points there. Verified end-to-end in the browser: account
linking, free-cosmetic equipping, and skin upload/apply all work against
the live API (local + deployed test suites: 26/26 and 11/11 checks passed).

**Scope: website-only.** This is a website preview/wardrobe system — there
is intentionally **no** Minecraft server synchronization (no plugin polling,
no SkinsRestorer integration, no in-game apply). Uploaded skins and wardrobe
selections persist in D1/R2 and drive the on-site character preview only.
Remaining optional work: populate `users.discord_id` from the existing
Discord linking flow so link codes can be DM'd automatically (until then
codes are logged Worker-side for Dice Bot relay). See `worker/README.md`.

## Recommended architecture: Cloudflare Worker + R2 + D1

Why: the site is static and low-traffic; a Worker is serverless (nothing
to keep running), R2 stores skin PNGs cheaply, D1 (SQLite) stores
accounts/entitlements, and secrets live in Worker env vars — never in
this repo. Supabase is a fine alternative if you prefer its Auth/UI, but
its auth model is built for email/OAuth identities, while DiceSMP
identities are Minecraft usernames linked via Discord — a small custom
link-code flow (below) fits better and avoids forcing accounts into
Supabase Auth. R2 also works standalone if you keep D1/KV for data.

Keep the backend in its **own private repo**. This Pages repo should only
ever contain the static site plus `wardrobe-config.js`.

## Frontend configuration

`wardrobe-config.js` (loaded before `cosmetics.js`) holds one public,
secret-free setting:

```js
window.DICE_API_BASE = ''; // e.g. 'https://api.dicesmp.online' once deployed
```

Empty = probe page-relative `api/health`, fail gracefully, show the
offline state. The page never assumes a backend exists and contains no
localhost or credential references.

## API contract (implement exactly this)

Base URL = `DICE_API_BASE`. All JSON; errors are `{ "error": "..." }`
with the matching HTTP status. Session = HttpOnly cookie set by verify.

| Method & path | Auth | Body / notes |
| --- | --- | --- |
| `GET /api/health` | — | `{ ok: true, service, version }` — page probe. |
| `POST /api/link/start` | — | `{ username }` → 6-digit code, 10-min expiry. Rate-limit per IP. |
| `POST /api/link/verify` | — | `{ username, code }` → user object + `Set-Cookie`. |
| `POST /api/link/logout` | cookie | Clears cookie. |
| `GET /api/me` | cookie | `{ username, equippedCosmetic, entitlements: { premium, vip, limited[] }, hasSkin, skinUpdatedAt }` |
| `PUT /api/me/equipped` | cookie | `{ cosmeticId }` equip / `{ cosmeticId: null }` unequip. Server re-validates ownership. |
| `POST /api/me/skin` | cookie | `{ imageBase64 }` — PNG magic bytes + IHDR size must be 64×64 or 128×128, ≤ 512 KB. Store in R2. |
| `GET /api/me/skin` | cookie | The user's PNG from R2 (for the studio preview). |

Cosmetic categories come from the catalogue embedded in
`cosmetics.html` (`free`, `premium`, `vip`, `limited`, `unreleased` per
set id). Keep the Worker's copy generated from the same source so rules
can't drift from the page.

## Ownership rules (enforced server-side, never in the browser)

- **Free** — any linked account.
- **Premium** — `entitlements.premium === true`.
- **VIP Premium** — `entitlements.vip === true`.
- **Limited Edition** — cosmetic id ∈ `entitlements.limited`.
- **Unreleased** — always 403 from the website, for every account.

Grant entitlements from your real sources of truth (store purchases,
LuckPerms groups, crate rewards) via Worker admin tooling — never from
the browser, and never commit entitlement data or secrets to this repo.
Limited Edition entitlements may carry an expiry: check it at equip
time and store the expiry with the entitlement; expired entitlements
stop matching immediately on the website.

## Account linking (no passwords on the website)

1. Player enters Minecraft username on the Cosmetics page.
2. `link/start` issues a one-time code. Deliver it by DMing the player's
   **linked Discord account via Dice Bot** — players already proved name
   ownership through the existing in-game Discord linking flow. (The
   in-game nLogin password is never collected on the web.)
3. `link/verify` exchanges username + code for the session cookie.

Requirements for the Worker implementation:

- **Codes are single-use and short-lived**: 6 digits, 10-minute expiry,
  stored only as a hash in D1, deleted on successful verify and after
  **5 failed attempts** (then the player must request a new code).
  Rate-limit `link/start` and `link/verify` per IP and per username
  (e.g. 5 requests/minute) to stop brute-forcing — a 6-digit code is
  only safe with attempt limits.
- **Sessions**: HttpOnly, `Secure`, `SameSite=None` cookies (the site and
  the Worker are cross-site, so Lax cookies would never be sent); signed
  tokens (HMAC with the Worker secret) or opaque tokens stored in D1.
  ~30-day expiry, a server-side token version so logout/password-equivalent
  events can revoke all sessions, and `POST /api/link/logout` clearing
  the cookie. Never accept credentials in URLs or request bodies beyond
  the one-time code itself.
- **Username validation** everywhere: `^[A-Za-z0-9_]{3,16}$`, normalized
  to lowercase for storage, original casing kept for display. Reject
  anything else before lookup/storage.

## Out of scope: Minecraft server synchronization

By design there is **no** server/plugin integration: no DiceCustomPlugin
polling, no SkinsRestorer sync, no in-game cosmetic/skin application, and
no plugin-facing API endpoints or shared sync secret. Wardrobe state
(`equippedCosmetic`, uploaded skin) exists solely to power the website's
own preview and persistence. If that ever changes, it should be designed
as a separate, explicitly-scoped feature.

Skin upload hardening (Worker side):

- Validate by **content, not headers**: PNG signature + IHDR dimensions
  (64×64 or 128×128), decoded size ≤ 512 KB, then **fully decode and
  re-encode** the image server-side, dropping all ancillary chunks
  (text, embedded profiles, trailing payloads). Reject anything that
  doesn't decode cleanly.
- R2 bucket is **private**: no public `r2.dev` URLs and no guessable
  keys. Skins are served only via authenticated `GET /api/me/skin`
  (owner session). Each user can only write/replace their own key
  (`skins/<username>.png`).

## Deployment checklist

1. Create the Worker + R2 bucket + D1 database in a separate private repo.
2. Set Worker secrets (env vars, never files): session-signing secret.
   Configure CORS for the Pages origin
   (`https://web.dicesmp.online` and/or the `github.io` origin) with
   credentials allowed.
3. Implement the contract above; verify with the same scenarios:
   link → equip Free (200), equip Premium without entitlement (403),
   grant entitlement → equip (200), Unreleased (403), skin PNG
   validation (good/bad size, non-PNG).
4. Set `window.DICE_API_BASE` in `wardrobe-config.js` to the Worker
   origin and push. The page's health probe then flips Equip/Apply on.
5. Wire Dice Bot code delivery (DM the code to the linked Discord
   account), test with a real account in the browser, then announce.

## What stays static forever

Browsing, search, filters, Cosmetic View, artwork, and the skin
*preview* are 100% static and must keep working if the Worker is down.
Only Equip/Apply depend on it, and they degrade to a clear explanation.
