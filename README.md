# Sonora: lock-screen podcast player

Follow podcasts by name and listen with headphones in iPhone Safari while the screen is locked. Keep your existing YouTube channel upload feed alongside it, with zero API keys, cookies, logins, or paid add-ons.

- **Shows:** search podcasts directly via the public iTunes Search API (`https://itunes.apple.com/search?media=podcast&term=...`). Tap **Follow** to keep shows in the browser's `localStorage`. Each show's page lists its **latest 10 episodes**, even if older than 3 days.
- **Feed:** fetches podcast RSS episodes through `GET /api/episodes?ids=<collectionIds>`. Only public `https://` hosts (including after redirects) are allowed, with strict timeouts, byte size caps, and a 5-minute server cache. Episodes from the **last 3 days** appear newest-first.
- **Player:** one persistent `<audio>` element playing each episode's direct RSS enclosure URL. Sets `.src` and calls `.play()` synchronously on tap and on `ended` for lock-screen auto-next, with MediaSession metadata, play/pause, next/previous, `-15s`/`+30s` seek, speed control, sleep timer, and saved resume position.
- **Channels:** preserves saved YouTube channels and their 3-day upload feed. Auto-suggests a matching podcast via iTunes Search for you to confirm; unmatched channels are labeled **"No podcast version"** with only **"Open in YouTube"**.
- **Storage & API:** no unauthenticated write endpoints—subscriptions, heard state, queue, and resume positions live in `localStorage`. Active routes: `GET /api/episodes`, `GET /api/feed`, `POST /api/channels/resolve`, `GET /api/health`.
- **Service Worker:** caches only the app shell (`sonora-shell-v2`) and never intercepts audio destinations, audio file extensions, cross-origin URLs, `/api/*`, or HTTP `Range` requests.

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
