# Sonora — Ad-Free YouTube Audio PWA

Zero-account, cookie-free YouTube audio PWA optimized for iPhone 17 (iOS Safari standalone mode), built with a hybrid playback architecture and pure Node.js 22 backend (zero `yt-dlp`, `ffmpeg`, `python`, or `bgutil` binaries).

- **Engine 1 (Primary):** Multi-network hedged audio pool racing **Piped**, **Invidious**, and configurable **Cobalt** instances via `Promise.any` (top 3 healthy, 6s timeout each, aborting losing requests, CORS/Range `audio/mp4` check, cached until `expire=`). Health scores (EWMA latency + exponential backoff quarantine) and custom instance URLs live in `localStorage`.
- **Engine 2 (Fallback):** Lazy-loaded client-side Onesie/SABR v2 (`youtubei.js`, `bgutils-js`, `googlevideo`, `shaka-player` targeting `ManagedMediaSource` with `bufferingGoal: 180s` and optional OPFS "Cache Audio First"). All upstream traffic routes through the locked-down stateless `ALL /api/relay` requiring `RELAY_SECRET` (`X-Sonora-Key`, constant-time check), same-origin `Origin` check, HTTPS port-443 YouTube allowlist, DNS private-IP SSRF blocking, per-IP rate limit, streaming passthrough, and a hard daily egress cap (`RELAY_DAILY_MB_CAP=250`).
- **Feed & Search:** Stateless `GET /api/feed?ids=UC...,UC...` (max 20 channels, `UULF` long-form Atom RSS by default, drops undated / >72h items, newest-first), read-only `GET /api/channels/resolve?input=...` (localStorage subscriptions with JSON export/import), and `GET /api/search?q=...&recency=all|today|week|month` (`ytInitialData` HTML parser sorted strictly newest-first).
- **SponsorBlock:** Privacy-preserving client-side 4-char SHA-256 prefix lookup via `https://sponsor.ajay.app/api/skipSegments`, scrubber markers, and auto-skip with Undo toast.
- **Lock-Screen Controls:** Single persistent `<audio playsInline preload="auto">`, pre-resolved synchronous `ended` auto-next, OPFS active-track cache, per-video resume positions, sleep timer, speed control, and a Settings toggle between **±15s Skip** and **Previous / Next** (iOS shows one pair).
- **Outage Fallback:** Clean **"Open in YouTube"** link whenever all engines fail.
- **API Routes:** `GET /api/health`, `GET /api/instances` (24h cached), `GET /api/channels/resolve`, `GET /api/feed`, `GET /api/search`, `GET /api/resolve`, `ALL /api/relay` (`503` if `RELAY_SECRET` unset).
- **Service Worker:** `sonora-shell-v3` caches only the app shell and bypasses `/api/*`, cross-origin requests, `audio`/`video` destinations, media extensions, and `Range` headers.

## Environment Variables
- `NODE_ENV=production`
- `FEED_MAX_AGE_HOURS=72`
- `FEED_POLL_INTERVAL_MS=300000`
- `RELAY_SECRET=<random-secret>` *(optional; omit to disable `/api/relay` with `503`)*
- `RELAY_DAILY_MB_CAP=250`
- `NODE_OPTIONS=--max-old-space-size=256`
