# Sonora — Audio-Only YouTube PWA for iPhone 17

Sonora is a full-stack, audio-only Progressive Web App built for **iOS Safari standalone mode** (`Add to Home Screen`). It lets you search YouTube or paste video/playlist URLs inside the app, manage a persistent queue, skip sponsor/ad segments via **SponsorBlock**, and stream audio continuously while your iPhone screen is locked.

## Key Capabilities

- **Zero API Key Required**: Searches default to `yt-dlp --flat-playlist ytsearch` (with automatic Node.js JS runtime `--js-runtimes node`), and automatically switch to **YouTube Data API v3** (`search.list` + `videos.list`) when `YOUTUBE_API_KEY` is configured—falling back to `yt-dlp` on quota/API errors.
- **URL & Playlist Detection**: Paste YouTube video URLs (`youtu.be`, `watch?v=`, `shorts`, `music.youtube.com`) or playlists (capped at 50 tracks with a **Play All** / **Queue All** preview banner) directly into the search bar.
- **Background Lock-Screen Audio (iOS)**: Uses a single persistent native HTML5 `<audio playsInline preload="auto">` element (no `<video>`, no YouTube IFrame API, no `AudioContext`), backed by HTTP `206 Partial Content` Range proxying for native `m4a`/AAC streams and a progressive **ADTS AAC** (`audio/aac`) `ffmpeg` live fallback when no native `m4a` exists.
- **Full `MediaSession` Lock-Screen Controls**: Title, channel, high-res artwork, `play`, `pause`, `seekbackward`, `seekforward`, `seekto`, `previoustrack`, `nexttrack`, and synced `setPositionState`.
- **Auto-Advance & Stream Recovery**: Synchronously updates `.src` and calls `.play()` on the same `<audio>` element at track end; re-fetches expired streams on `error` / prolonged `stalled` and resumes at the saved `currentTime`.
- **SponsorBlock Integration**:
  - Backend `GET /api/segments/:videoId` uses SponsorBlock's privacy-preserving **SHA-256 4-hex prefix API** with in-memory TTL caching and graceful `404` / timeout fallbacks.
  - Configurable categories (`sponsor`, `selfpromo`, `interaction`, `intro`, `outro`, `music_offtopic`) persisted in `localStorage`, color-coded scrubber markers, and client-side auto-skip with an **Undo** toast.
  - Optional **Strict Lock-Screen Mode** in Settings uses `yt-dlp --sponsorblock-remove` + `ffmpeg` into an ephemeral `tmpfs`/temp directory with automatic TTL cleanup (never stored permanently) and serves the trimmed `m4a` with full HTTP `206` Range headers.
- **No DRM Bypass**: Clearly reports DRM-protected, private, unavailable, and live streams without attempting to bypass protection.

---

## Quick Start (Docker)

```bash
cp .env.example .env
# Optional: add YOUTUBE_API_KEY=... inside .env
docker compose up -d --build
```

Verify the server and bundled tools (`yt-dlp` + `ffmpeg`):

```bash
curl http://localhost:3000/api/health
```

## Local Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm start        # Production build on http://localhost:3000
# or:
npm run dev      # Express API (:3001) + Vite HMR (:5173)
```

---

## HTTPS Setup for iPhone 17 PWA Installation

iOS Safari requires **HTTPS** (a plain `http://<LAN-IP>:3000` URL will not register a Service Worker or run properly as a standalone PWA). Pick whichever option fits your setup:

### Option 1: Tailscale Serve (Recommended for private phone access)
Zero router port forwarding and automatic trusted TLS certificates for your `.ts.net` hostname:

```bash
tailscale serve --bg 3000
# Prints https://<machine>.<tailnet>.ts.net
```

### Option 2: Caddy Reverse Proxy (Public domain or local CA)
With a domain pointing to your server (automatic Let's Encrypt):

```caddyfile
sonora.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Or on a private LAN using `tls internal` (requires installing Caddy's root CA certificate on your iPhone under **Settings → General → VPN & Device Management** and trusting it in **About → Certificate Trust Settings**).

### Option 3: Cloudflare Tunnel (Quick public HTTPS)
```bash
cloudflared tunnel --url http://localhost:3000
```

### Installing on iPhone 17
1. Open the `https://...` URL in **Safari** on your iPhone 17.
2. You will see Sonora's **Add to Home Screen** banner at the top.
3. Tap the **Share** button → **Add to Home Screen** → **Add**.
4. Launch **Sonora** from your Home Screen (the banner disappears automatically in standalone mode).
5. Search a track, start playback, and lock your screen to verify continuous audio and lock-screen controls.

---

## Updating `yt-dlp`

YouTube occasionally changes extraction logic. Rebuild the container to pull the latest `yt-dlp[default]`:

```bash
docker compose build --no-cache && docker compose up -d
```

If a cloud/datacenter IP encounters YouTube bot verification, export a Netscape `cookies.txt` file, mount it read-only in `docker-compose.yml`, and set `YTDLP_COOKIES_FILE=/app/cookies.txt`.

## Architecture & Storage Notes

- **Service Worker (`public/sw.js`)**: Precaches only the app shell (`/`, `/index.html`, manifest, icons, static assets). Explicitly bypasses `/api/stream/*`, all `/api/*` paths, cross-origin requests, and any request carrying a `Range` header so iOS Safari AVFoundation streaming never deadlocks.
- **Zero permanent audio storage**: Default streaming caches only short-lived metadata/signed CDN URLs in memory (`STREAM_CACHE_TTL_MS`). When **Strict Lock-Screen Mode** is explicitly enabled, trimmed temp `.m4a` files are stored in `/tmp/sonora-sb-tmp` (mounted as RAM-backed `tmpfs` in Compose) and automatically purged after `SPONSORBLOCK_TMP_TTL_MS` (default 15 minutes) and on server shutdown.
