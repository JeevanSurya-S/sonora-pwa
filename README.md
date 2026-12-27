# Sonora — Zero-Account Channel-Subscription Audio Feed PWA (iPhone 17)

Sonora is a self-hosted, **zero-Google / zero-API-key**, audio-only Progressive Web App built for **iOS Safari standalone mode** (`Add to Home Screen`). Follow YouTube channels using public `@handles`, channel URLs, video/Shorts links, or names, listen to a rolling **3-day audio feed**, skip sponsors with **SponsorBlock**, and keep playing continuously while your iPhone screen is locked.

## Key Capabilities

- **Zero Google / Zero API Key**: No OAuth, Gmail sign-in, or YouTube Data API keys anywhere.
- **Channel Subscriptions (`./data/channels.json` + `localStorage` mirror)**:
  - Add channels by `@handle`, `/channel/UC...`, `/c/...`, `/user/...`, video/Shorts URL (resolved to uploader), or channel name via `POST /api/channels`.
  - Automatically re-syncs from `localStorage` (`POST /api/channels/sync`) on startup or wake if the container slept or redeployed without a persistent volume.
- **Automatic Feed & 3-Day Rolling Window (`Feed` | `Channels` | `Search` | `Queue`)**:
  - Polls YouTube public Atom RSS (`channel_id=<UC_ID>` or `playlist_id=UULF<ID_WITHOUT_UC>` when **Exclude Shorts** is enabled) with automatic `yt-dlp --flat-playlist` fallback.
  - Polls on startup and every `FEED_POLL_INTERVAL_MS` (default `300000` ms / 5 min; minimum `60000` ms floor), plus refreshes on `visibilitychange`.
  - Purges items older than `FEED_MAX_AGE_HOURS` (`72` default; configurable in Settings to **3 days**, **7 days**, or **Keep until heard**).
  - Channel filter chips, **Play All Unheard**, **Refresh**, relative age, duration, and `New` / `Heard` badges (auto-marked `Heard` after **15s of real playback** or completion).
- **Datacenter IP Hardening (`yt-dlp`)**:
  - Centralized args pass `--js-runtimes node`, `-4` (force IPv4), `--sleep-requests 1`, and `--extractor-args "youtube:player_client=tv_embedded,web_safari,ios,mweb"`.
  - Optional `YTDLP_PROXY` (`--proxy`) and optional `cookies.txt` (via `YTDLP_COOKIES_FILE` or the Settings paste box saved to `./data/cookies.txt` with `0600` permissions; never echoed back).
- **Railway Free-Tier Efficiency**:
  - `railway.toml` enables `builder = "DOCKERFILE"`, `healthcheckPath = "/api/health"`, `restartPolicyType = "ON_FAILURE"`, and `sleepApplication = true`.
  - Caps Node heap via `NODE_OPTIONS=--max-old-space-size=256`, keeps in-memory LRU caches bounded, and kills child `yt-dlp`/`ffmpeg` processes immediately on client disconnect.
- **Audio Engine, SponsorBlock & iOS PWA Shell**:
  - Single persistent native HTML5 `<audio playsInline preload="auto">` element (no `<video>`, no YouTube IFrame API, no `AudioContext`).
  - HTTP `206 Partial Content` Range proxying for native `m4a`/`mp4a` (`Content-Type: audio/mp4`) and progressive **ADTS AAC** (`-f adts`, `Content-Type: audio/aac`, `Accept-Ranges: none`) `ffmpeg` fallback.
  - Full `navigator.mediaSession` lock-screen controls (metadata, 7 handlers, `setPositionState`), synchronous `ended` auto-advance, and `error`/`stalled` recovery.
  - SponsorBlock SHA-256 4-hex prefix API (`/api/segments/:videoId`), scrubber markers, auto-skip with Undo toast, and optional **Strict Lock-Screen Mode** (`--sponsorblock-remove` + `ffmpeg` in `/tmp` with TTL cleanup).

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
