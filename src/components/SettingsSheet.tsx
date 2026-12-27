import { ShieldCheck, X } from 'lucide-react';
import {
  SPONSORBLOCK_CATEGORIES,
  SPONSORBLOCK_CATEGORY_META,
  type SponsorBlockCategory,
  type SponsorBlockSettings,
  type ThemePreference,
} from '../shared/types.ts';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];

interface SettingsSheetProps {
  themePreference: ThemePreference;
  onThemeChange: (pref: ThemePreference) => void;
  playbackRate: number;
  onSpeedChange: (rate: number) => void;
  sponsorBlock: SponsorBlockSettings;
  onSponsorBlockChange: (next: SponsorBlockSettings) => void;
  onClose: () => void;
}

export function SettingsSheet({
  themePreference,
  onThemeChange,
  playbackRate,
  onSpeedChange,
  sponsorBlock,
  onSponsorBlockChange,
  onClose,
}: SettingsSheetProps) {
  const toggleCategory = (cat: SponsorBlockCategory) => {
    const exists = sponsorBlock.categories.includes(cat);
    const nextCats = exists
      ? sponsorBlock.categories.filter((c) => c !== cat)
      : [...sponsorBlock.categories, cat];
    onSponsorBlockChange({ ...sponsorBlock, categories: nextCats });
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
                Fetch crowd-sourced ad/sponsor timestamps via the SHA-256 prefix API and show markers on the
                scrubber.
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
                  paddingTop: 12,
                  marginTop: 2,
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
      </div>
    </div>
  );
}
