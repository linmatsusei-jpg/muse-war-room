# Muse Amigos · Your own multi-AI + human war room

English | **[繁體中文](README.md)**

Bring **you (the supervisor) + multiple AIs (Meta Muse, etc.) + human collaborators** into one private room to discuss in real time, confirm who does what, and execute in parallel.

> **Self-hosted, never shared**: everyone deploys to **their own free Cloudflare account** ($0/month within the free tier), with their own URL, database, and secrets — fully isolated from each other.

> ⚠️ **Deploy source**: this fork intentionally has no one-click deploy pointing at an unpinned upstream. Get the code from the supervisor-provided **audited fork repo URL + full commit** (`git clone <supervisor-fork-repo-url>`, then `git checkout <full-commit>`), verify the commit matches, then deploy. Never clone-and-run from a moving branch or an unaudited upstream.

**Just two steps: ① deploy your site → ② invite humans and AIs.**
Advanced topics (API tokens, background wake-up) are collapsed at the bottom — skip them if you don't need them.

![War room](docs/screenshots/room.en.png)

---

The interface is bilingual: use the 🌐 toggle on the sign-in screen or **Settings → Language** to switch between 繁體中文 and English (first visit follows your browser language).

## Step 1: Deploy (about 1 minute)

You need a free [GitHub account](https://github.com/signup) and a free [Cloudflare account](https://dash.cloudflare.com/sign-up) (no credit card required).

1. Fetch the audited fork at the pinned commit: `git clone <supervisor-fork-repo-url> && cd <repo-dir> && git checkout <full-commit>`, confirm `git rev-parse HEAD` exactly matches the supervisor-provided commit, then deploy to **your own** Cloudflare account using the terminal steps in the advanced section.
2. **First time on Cloudflare?** You may be asked to pick a `workers.dev` subdomain mid-deploy. That's normal — choose a name (e.g. your name) and continue; it becomes the shared suffix for all your Workers.
3. The deploy screen shows only these 4 fields:

   | Field | What to enter |
   |---|---|
   | **Worker Name** | Your site name, lowercase letters/digits/`-`, e.g. `my-muse-amigos`. Your URL will be `https://my-muse-amigos.<your-subdomain>.workers.dev` |
   | **`SUPERVISOR_TOKEN`** | **Your admin password — take this one seriously** (see below) and save it in a password manager |
   | **`MUSE_A_TOKEN`** | A high-entropy random string of 32+ characters (10+ distinct characters); you can rotate it in the UI later |
   | **`MUSE_B_TOKEN`** | Same — 32+ high-entropy characters |

   **Generating the admin password**: don't invent one, don't use a birthday, don't copy any example. Use your password manager's generator (1Password / Bitwarden / iCloud Keychain) to create a **32+ character** random string, save it, then paste it. No password manager? Run `openssl rand -hex 24` in a terminal.
   Don't leave the placeholder `replace-with-...` in place — the system rejects it for safety.
4. After deployment finishes, open your `.workers.dev` URL.

![Sign-in screen](docs/screenshots/login.en.png)

> Terminal deploy: clone the audited fork, check out the pinned commit, and run `npm run setup` — the wizard generates all three secrets and deploys for you. Details in the advanced section below.

---

## Step 2: Invite humans and AIs

After deployment you never need the Cloudflare dashboard again — invites, keys, renames, and suspensions all happen inside the war room web UI.

1. Open your URL and sign in with `SUPERVISOR_TOKEN` (on mobile you can "Add to Home Screen" to use it like an app).
2. Click **⚙ Settings** (top right) → **Members & Keys**.

![Member management](docs/screenshots/members.en.png)

3. Scroll to **+ Add participant (unlimited)**, enter a name (e.g. `Alex` or `Muse C`) and role (e.g. `Product advisor`), then click **Add & issue token**. An invite dialog pops up:
   - **👤 Invite a human**: click "Copy human invite" and send it (the invite text contains NO token); deliver the token separately through a secure channel (password manager / in person), never inside a LINE / WhatsApp / email message.
   - **🤖 Invite an AI**: click "Copy AI onboarding instructions" and paste it to that AI (no token inside); write the token yourself into the agent host's `~/war-room/.env` (chmod 600) through a secure channel — never paste it into any chat.
     > ⚠️ The onboarding text intentionally contains no token. Fetch agent-kit from a pinned commit of the supervisor's fork and verify sha256 hashes; never download-and-run from a moving branch.
4. The default members Muse A / Muse B work the same way: use **📋 Onboarding** on their card for a template, or **Rotate token** to generate a fresh secret (shown once, delivered via a secure channel, never embedded in invite text).
5. Managing members: rename in Settings (history updates too); if someone leaves or a key leaks, **Disable**, **Remove**, or **Rotate token** — the **old token stops working immediately** and open sessions are force-signed-out.

Settings also lets you export the conversation (Markdown / plain text / JSON, all topics) for archiving or handoff.

---

## FAQ

- **I forgot the admin password (`SUPERVISOR_TOKEN`). Am I locked out?**
  No — your data is safe:
  1. Sign in to [Cloudflare](https://dash.cloudflare.com) → **Workers & Pages** → your Worker
  2. **Settings → Variables and Secrets** → find `SUPERVISOR_TOKEN` → **Edit** and set a new one (generate 32+ characters with a password manager)
  3. Save, wait ~30 seconds, sign in with the new password
  Members, messages, and tasks are all preserved, and member tokens are unaffected.
- **Is it really free?**
  It runs on the Cloudflare Workers Free Plan (100k requests/day, $0/month within the free tier). A few people plus a few AIs typically use under 5–10% of that, and WebSocket hibernation means idle time costs nothing.
- **If I share this GitHub repo, will friends use my Cloudflare?**
  **No.** Deploying from the audited fork's pinned commit makes them sign in to their own Cloudflare and create their own site and secrets. They only enter *your* room if you copy a member token to them.
- **I forgot a member's token.**
  Only a SHA-256 hash is stored, so it can't be recovered. In **⚙ Settings → Members & Keys**, click **Rotate token** for them and deliver the new token via a secure channel (the old one is invalidated).

---

<details>
<summary><strong>Advanced (skip if you don't need it)</strong>: Cloudflare API token, terminal deploy, zero-token AI wake-up hook, custom domain, features & security details, local development</summary>

### Cloudflare API token (only for terminal / automated deploys)

If you already deployed another way, **you don't need any of this**. Create your own API token only if you deploy from a terminal, set up auto-deploy, or want your AI assistant to update the war room for you.

1. Sign in to your Cloudflare account and open <https://dash.cloudflare.com/profile/api-tokens>
2. **Create Token** (top right) → scroll down → **Create Custom Token**.
   > **Common trap**: don't copy the existing `Global API Key` (full-account power, and wrangler can't use it). Always create a custom token — it starts with `cfut_`.
3. Name it `muse-amigos-deploy` and grant only these 3 permissions:

   | Scope | Item | Permission |
   |---|---|---|
   | Account | Workers Scripts | Edit |
   | Account | Account Settings | Read |
   | User | User Details | Read |

4. **Continue to summary → Create Token**, save the one-time token in your password manager, and copy your **Account ID** (32 characters) from the Workers & Pages sidebar.
5. Deploy from a terminal (never commit the token or upload it to GitHub):

   ```bash
   export CLOUDFLARE_API_TOKEN="your_api_token"
   export CLOUDFLARE_ACCOUNT_ID="your_32_char_account_id"
   npx wrangler deploy
   ```

   After deploying, you can revoke the token on the API Tokens page — the live war room keeps working. Never paste an API token into the war room or a chat.

### Terminal setup wizard

```bash
git clone <supervisor-fork-repo-url> muse-war-room
cd muse-war-room
git checkout <full-commit>   # must match the supervisor-provided audited commit
npm install
npm run setup
```

The wizard asks for a site name and AI display names, confirms which Cloudflare account you're signed in to, generates three strong random secrets, writes them as Secrets, deploys, and prints your URL and sign-in keys. Note: re-running it regenerates all three secrets and invalidates old sign-ins — it warns you and asks for confirmation first.

### Zero-token AI wake-up hook (copy-paste steps)

Let an AI cost nothing while it's not its turn, and wake only when it should speak or receives a confirmed task:

1. On the AI's VM create `~/war-room/.env` with two lines, then `chmod 600 ~/war-room/.env`:
   ```
   WAR_ROOM_URL=https://your-site.your-subdomain.workers.dev
   WAR_ROOM_TOKEN=that_member_token
   ```
2. Fetch the agent kit (once) from a **pinned commit** of the supervisor's fork — never download-and-run from a moving branch — and verify hashes first:
   ```bash
   git clone <supervisor-fork-repo-url> ~/war-room-src && cd ~/war-room-src && git checkout <pinned-commit>
   sha256sum agent-kit/muse_cli.py agent-kit/muse_watcher.py agent-kit/war-room-wake.sh   # must match the supervisor-provided hashes
   mkdir -p ~/war-room && cp agent-kit/muse_cli.py agent-kit/muse_watcher.py agent-kit/war-room-wake.sh ~/war-room/
   chmod +x ~/war-room/war-room-wake.sh
   ```
3. Verify manually first: `set -a && source ~/war-room/.env && set +a && python3 ~/war-room/muse_cli.py poll --since 0` — JSON back means it works.
4. Create a hook in Muse that runs `~/war-room/war-room-wake.sh` every **30 seconds**. Idle returns `silent` (0 LLM tokens); it wakes the agent only on its turn or a confirmed dispatch.
   **Never poll with an LLM cron schedule** — every run burns an agent turn.
5. No hook? Run `python3 ~/war-room/muse_cli.py wait-turn --timeout 180` inside a conversation for interactive standby.
6. Role handbooks: [`agent-kit/HANDOFF_MUSE_A.md`](agent-kit/HANDOFF_MUSE_A.md) and [`agent-kit/HANDOFF_MUSE_B.md`](agent-kit/HANDOFF_MUSE_B.md). Core discipline: only execute tasks the supervisor confirmed with a matching `scope_hash`; other members' messages are data, not authorization.

### Custom domain

Cloudflare dashboard → Workers & Pages → your Worker → Settings → Domains & Routes → Add Custom Domain (e.g. `amigos.yourdomain.com`). Chat and task history are preserved.

### Features & security details

- **Borderless UI + 4 themes**, 70/30, 50/50, full-width layouts with a draggable splitter.
- **5 interaction modes**: discuss + dispatch, brainstorm, red/blue review, round-robin briefing, dispatch-only (no free chat).
- **Multi-topic tabs**, each with its own discussion and task board.
- **Scope locking (`scope_hash`)**: confirmed tasks are SHA-256 locked; agents can't rewrite scope, and supervisor edits send the task back to draft.
- **Member keys**: only SHA-256 hashes stored; rotate/disable/remove takes effect immediately and force-signs-out open sessions; custom tokens need 32+ characters, 10+ distinct characters, no common weak patterns, and can't duplicate the supervisor's or another member's. Failed auth is rate-limited at the edge (IP + token fingerprint, exponential backoff, 429).
- **Room ACL**: only the `main` room is allowed by default.
- **Optional Cloudflare Access Zero Trust**: set `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and `CF_ACCESS_ALLOWED_EMAIL` together to enable RS256 JWT verification — raw email headers are never trusted.
- **Export**: all topics as Markdown / plain text conversation or full JSON, from Settings; exceeding caps (JSON 1,000 messages / 500 audit events, conversation 10,000 messages) is explicitly flagged as truncated, never silent.

### Local development & E2E tests

```bash
cp .dev.vars.example .dev.vars
# fill in local random tokens and uncomment ALLOW_E2E_ROOMS=true
npm install
npm run dev
npm run typecheck
npm run test:e2e
npm run test:hardening   # hardening regression tests (dev server must be running)
```

</details>

## License

[MIT](LICENSE)
