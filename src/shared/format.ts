export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTimeShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  return formatDuration(total);
}

/**
 * Parses YouTube Data API v3 ISO 8601 duration strings like "PT1H2M30S".
 */
export function parseIso8601Duration(iso: string | undefined | null): number {
  if (!iso) return 0;
  const match = iso.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

/**
 * Converts yt-dlp YYYYMMDD upload_date string into ISO date string.
 */
export function parseYtDlpUploadDate(uploadDate: string | undefined | null): string | null {
  if (!uploadDate || !/^\d{8}$/.test(uploadDate)) return null;
  const year = uploadDate.slice(0, 4);
  const month = uploadDate.slice(4, 6);
  const day = uploadDate.slice(6, 8);
  return `${year}-${month}-${day}T00:00:00.000Z`;
}

/**
 * Parses YouTube duration text like "1:05:48", "4:12", or "0:45" into seconds.
 */
export function parseDurationText(text: string | undefined | null): number {
  if (!text) return 0;
  const cleaned = text.trim();
  if (!/^\d+(?::\d{1,2}){1,2}$/.test(cleaned)) return 0;
  const parts = cleaned.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) {
    return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  }
  if (parts.length === 3) {
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }
  return 0;
}

const RELATIVE_UNIT_SECONDS: Record<string, number> = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86_400,
  day: 86_400,
  days: 86_400,
  w: 604_800,
  wk: 604_800,
  wks: 604_800,
  week: 604_800,
  weeks: 604_800,
  mo: 2_592_000,
  mos: 2_592_000,
  month: 2_592_000,
  months: 2_592_000,
  y: 31_536_000,
  yr: 31_536_000,
  yrs: 31_536_000,
  year: 31_536_000,
  years: 31_536_000,
};

/**
 * Converts YouTube relative publish strings (e.g. "2 hours ago", "13d ago", "Streamed 16h ago", "Just now")
 * into an ISO timestamp and ageSeconds. Returns null if unparseable.
 */
export function parseRelativePublishedTime(
  raw: string | undefined | null,
  nowMs = Date.now(),
): { publishedAt: string; ageSeconds: number } | null {
  if (!raw) return null;
  let cleaned = raw
    .trim()
    .replace(/^(streamed|premiered|published|updated)\s+(live\s+)?/i, '')
    .trim();

  if (!cleaned) return null;
  if (/^(just now|moments ago)$/i.test(cleaned)) {
    return { publishedAt: new Date(nowMs).toISOString(), ageSeconds: 0 };
  }

  const match = cleaned.match(
    /^(\d+)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mos?|months?|y|yrs?|years?)\s+ago$/i,
  );
  if (!match?.[1] || !match[2]) return null;

  const value = Number.parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const unitSeconds = RELATIVE_UNIT_SECONDS[unit];
  if (!Number.isFinite(value) || value < 0 || !unitSeconds) return null;

  const ageSeconds = value * unitSeconds;
  const publishedAt = new Date(nowMs - ageSeconds * 1000).toISOString();
  return { publishedAt, ageSeconds };
}

export function formatPublishedAt(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 0) return String(date.getUTCFullYear());
  const secs = Math.floor(diffMs / 1000);
  if (secs < 60) return 'Just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}
