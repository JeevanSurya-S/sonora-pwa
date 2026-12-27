import { useEffect, useState } from 'react';
import { Cookie, ShieldCheck, X } from 'lucide-react';
import {
  SPONSORBLOCK_CATEGORIES,
  SPONSORBLOCK_CATEGORY_META,
  type CookiesStatusResponse,
  type FeedSettings,
  type FeedWindowOption,
  type SponsorBlockCategory,
  type SponsorBlockSettings,
  type ThemePreference,
} from '../shared/types.ts';
import { clearCookiesText, fetchCookiesStatus, saveCookiesText } from '../lib/api.ts';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];

const FEED_WINDOWS: Array<{ value: FeedWindowOption; label: string }> = [
  { value: 72, label: '3 days' },
  { value: 168, label: '7 days' },
  { value: 0, label: 'Keep' },
];

interface SettingsSheetProps {
  themePreference: ThemePreference;
  onThemeChange: (pref: ThemePreference) => void;
  playbackRate: number;
  onSpeedChange: (rate: number) => void;
  feedSettings: FeedSettings;
  onFeedSettingsChange: (next: FeedSettings) => void;
  sponsorBlock: SponsorBlockSettings;
  onSponsorBlockChange: (next: SponsorBlockSettings) => void;
  onNotify: (kind: 'info' | 'error', text: string) => void;
  onClose: () => void;
}

export function SettingsSheet({
  themePreference,
  onThemeChange,
  playbackRate,
  onSpeedChange,
  feedSettings,
  onFeedSettingsChange,
  sponsorBlock,
  onSponsorBlockChange,
  onNotify,
  onClose,
}: SettingsSheetProps) {
  const [cookiesStatus, setCookiesStatus] = useState<CookiesStatusResponse | null>(null);
  const [cookiesDraft, setCookiesDraft] = useState('');
  const [cookiesBusy, setCookiesBusy] = useState(false);

  useEffect(() => {
    fetchCookiesStatus()
      .then(setCookiesStatus)
      .catch(() => {});
  }, []);

  const toggleCategory = (cat: SponsorBlockCategory) => {
    const exists = sponsorBlock.categories.includes(cat);
    const nextCats = exists
      ? sponsorBlock.categories.filter((c) => c !== cat)
      : [...sponsorBlock.categories, cat];
    onSponsorBlockChange({ ...sponsorBlock, categories: nextCats });
  };

  const handleSaveCookies = async () => {
    if (!cookiesDraft.trim() || cookiesBusy) return;
    setCookiesBusy(true);
    try {
      const next = await saveCookiesText(cookiesDraft);
      setCookiesStatus(next);
      setCookiesDraft('');
      onNotify('info', `Saved cookies (${next.lineCount} entries).`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save cookies.');
    } finally {
      setCookiesBusy(false);
    }
  };

  const handleClearCookies = async () => {
    if (cookiesBusy) return;
    setCookiesBusy(true);
    try {
      const next = await clearCookiesText();
      setCookiesStatus(next);
      onNotify('info', 'Cleared saved cookies.txt.');
    } catch {
      onNotify('error', 'Failed to clear cookies.');
    } finally {
      setCookiesBusy(false);
    }
  };

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div id="settings-sheet" className="modal-card">
        <div className="section-header">
          <h2 className="setting-title" style={{ fontSize: '1.1rem' }}>
            Settings
          </h2>
          <button
            id="btn-close-settings"
            type="button"
            className="icon-btn compact"
            aria-label="Close settings"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        {/* Appearance */}
        <section className="setting-group" aria-label="Appearance">
          <p className="setting-title">Appearance</p>
          <div className="segmented-tabs">
            {(['system', 'light', 'dark'] as const).map((pref) => (
              <button
                key={pref}
                type="button"
                className={`segmented-tab ${themePreference === pref ? 'active' : ''}`}
                onClick={() => onThemeChange(pref)}
              >
                {pref[0]!.toUpperCase() + pref.slice(1)}
              </button>
            ))}
          </div>
        </section>

        {/* Feed Rolling Window */}
        <section className="setting-group" aria-label="Feed window settings">
          <div className="setting-row">
            <div>
              <p className="setting-title">Feed Rolling Window</p>
              <p className="setting-desc">
                Keep shows from the last 3 days, 7 days, or until marked heard.
              </p>
            </div>
          </div>
          <div className="segmented-tabs">
            {FEED_WINDOWS.map((opt) => (
              <button
                key={opt.value}
                id={`btn-feed-window-${opt.value}`}
                type="button"
                className={`segmented-tab ${feedSettings.maxAgeHours === opt.value ? 'active' : ''}`}
                onClick={() => onFeedSettingsChange({ ...feedSettings, maxAgeHours: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="setting-row" style={{ marginTop: 4 }}>
            <div>
              <p className="setting-title" style={{ fontSize: '0.88rem' }}>Exclude Shorts</p>
              <p className="setting-desc">Uses YouTube UULF long-form RSS feed.</p>
            </div>
            <button
              id="switch-exclude-shorts"
              type="button"
              role="switch"
              className="switch-btn"
              aria-checked={feedSettings.excludeShorts}
              aria-label="Toggle exclude Shorts"
              onClick={() =>
                onFeedSettingsChange({ ...feedSettings, excludeShorts: !feedSettings.excludeShorts })
              }
            >
              <span className="switch-knob" />
            </button>
          </div>
        </section>

        {/* Playback Speed */}
        <section className="setting-group" aria-label="Default playback speed">
          <p className="setting-title">Playback Speed</p>
          <div className="speed-row">
            {SPEED_OPTIONS.map((rate) => (
              <button
                key={rate}
                type="button"
                className={`chip tabular ${playbackRate === rate ? 'active' : ''}`}
                onClick={() => onSpeedChange(rate)}
              >
                {rate}×
              </button>
            ))}
          </div>
        </section>

        {/* SponsorBlock */}
        <section className="setting-group" aria-label="SponsorBlock settings">
          <div className="setting-row">
            <div>
              <p className="setting-title">SponsorBlock Skipping</p>
              <p className="setting-desc">
                Fetch skip timestamps via the SHA-256 prefix API and show scrubber markers.
              </p>
            </div>
            <button
              id="switch-sb-enabled"
              type="button"
              role="switch"
              className="switch-btn"
              aria-checked={sponsorBlock.enabled}
              aria-label="Toggle SponsorBlock skipping"
              onClick={() => onSponsorBlockChange({ ...sponsorBlock, enabled: !sponsorBlock.enabled })}
            >
              <span className="switch-knob" />
            </button>
          </div>

          {sponsorBlock.enabled && (
            <>
              <div className="category-grid">
                {SPONSORBLOCK_CATEGORIES.map((cat) => {
                  const meta = SPONSORBLOCK_CATEGORY_META[cat];
                  const selected = sponsorBlock.categories.includes(cat);
                  return (
                    <button
                      key={cat}
                      type="button"
                      className={`category-chip ${selected ? 'selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleCategory(cat)}
                    >
                      <span className="segment-dot" style={{ backgroundColor: meta.color, flexShrink: 0 }} />
                      <span>{meta.shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  borderTop: '1px solid var(--border-subtle)',
                  paddingTop: 10,
                }}
              >
                <div className="setting-row">
                  <div>
                    <p className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ShieldCheck size={16} color="var(--success)" />
                      Strict Lock-Screen Mode
                    </p>
                    <p className="setting-desc">
                      Server-side trim via <code>--sponsorblock-remove</code> + <code>ffmpeg</code> in a
                      TTL-cleaned temp folder so skips hold while locked.
                    </p>
                  </div>
                  <button
                    id="switch-sb-strict"
                    type="button"
                    role="switch"
                    className="switch-btn"
                    aria-checked={sponsorBlock.strictLockScreenMode}
                    aria-label="Toggle Strict Lock-Screen Mode"
                    onClick={() =>
                      onSponsorBlockChange({
                        ...sponsorBlock,
                        strictLockScreenMode: !sponsorBlock.strictLockScreenMode,
                      })
                    }
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        {/* Optional YouTube Cookies Paste Box */}
        <section className="setting-group" aria-label="YouTube Cookies">
          <div className="setting-row">
            <div>
              <p className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Cookie size={16} color="var(--accent)" />
                YouTube Cookies (Optional)
              </p>
              <p className="setting-desc">
                {cookiesStatus?.configured
                  ? `Active (${cookiesStatus.source}, ${cookiesStatus.lineCount} entries).`
                  : 'Not set.'}{' '}
                Paste Netscape <code>cookies.txt</code> only if YouTube flags your host&apos;s datacenter IP.
              </p>
            </div>
          </div>

          <textarea
            id="cookies-textarea"
            className="cookies-textarea"
            rows={3}
            value={cookiesDraft}
            onChange={(e) => setCookiesDraft(e.target.value)}
            placeholder="# Netscape HTTP Cookie File…"
            spellCheck={false}
            autoComplete="off"
            aria-label="Paste Netscape cookies.txt contents"
          />

          <div className="playlist-banner-actions">
            <button
              id="btn-save-cookies"
              type="button"
              className="btn-primary"
              disabled={!cookiesDraft.trim() || cookiesBusy}
              onClick={() => void handleSaveCookies()}
            >
              Save cookies.txt
            </button>
            {cookiesStatus?.source === 'data-file' && (
              <button
                id="btn-clear-cookies"
                type="button"
                className="btn-secondary"
                disabled={cookiesBusy}
                onClick={() => void handleClearCookies()}
              >
                Clear
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
