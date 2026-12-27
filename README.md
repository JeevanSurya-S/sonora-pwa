# Sonora: channel feed for audio listening

Follow YouTube channels and see their new uploads (title and thumbnail). No Google account or API key.

- **Feed:** public YouTube RSS. Items older than 3 days (configurable) and items without a publish date are dropped. Reloads every 5 minutes while open and on return. Shorts hidden by default.
- **Listening:** tapping an item opens it in [ytify](https://github.com/n-ce/ytify) (`https://ytify.pp.ua/?s=<videoId>`), a third-party service. Sonora does not stream audio itself, because YouTube blocks extraction from cloud hosts. There is no auto-advance between feed items.
- **Storage:** the channel list is kept only in the browser's `localStorage`. The server stores nothing and has no write, cookie or stream endpoints.
- **API:** `GET /api/feed?ids=UC...,UC...`, `POST /api/channels/resolve`, `GET /api/search`, `/api/resolve`, `/api/playlist`, `/api/health`.

The sections below predate this design where they mention cookies, streaming, SponsorBlock or PO tokens.

---

## Deploying to Railway (`railway.toml`)

1. Connect `JeevanSurya-S/sonora-pwa` (`main`) in Railway (no persistent volumes or paid add-ons required).
2. Railway auto-detects `railway.toml` + `Dockerfile` (`sleepApplication = true` saves free credit when idle).
3. Set environment variables:
   - `NODE_ENV=production`
   - `YTDLP_JS_RUNTIME=node`
   - `FEED_MAX_AGE_HOURS=72`
   - `FEED_POLL_INTERVAL_MS=300000`
   - `SPONSORBLOCK_TMP_DIR=/tmp/sonora-sb-tmp`
   - `NODE_OPTIONS=--max-old-space-size=256`
   - *(Optional)* `YTDLP_PROXY=http://...` or `YTDLP_COOKIES_FILE=/app/cookies.txt` (or paste cookies in **Settings**).
4. Generate a public `https://*.up.railway.app` domain under **Settings → Networking**.
5. Open the HTTPS URL in Safari on iPhone 17 → **Share → Add to Home Screen**.

## Local Development

```bash
cp .env.example .env
npm install
npm run typecheck
npm test
npm run build
npm start        # Production build on http://localhost:3000
# or:
docker compose up -d --build
```
