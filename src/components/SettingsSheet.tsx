import { X } from 'lucide-react';
import type { FeedSettings, FeedWindowOption, ThemePreference } from '../shared/types.ts';

const FEED_WINDOWS: Array<{ value: FeedWindowOption; label: string }> = [
  { value: 72, label: '3 days' },
  { value: 168, label: '7 days' },
  { value: 0, label: 'Keep' },
];

interface SettingsSheetProps {
  themePreference: ThemePreference;
  onThemeChange: (pref: ThemePreference) => void;
  feedSettings: FeedSettings;
  onFeedSettingsChange: (next: FeedSettings) => void;
  onClose: () => void;
}

export function SettingsSheet({
  themePreference,
  onThemeChange,
  feedSettings,
  onFeedSettingsChange,
  onClose,
}: SettingsSheetProps) {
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
      </div>
    </div>
  );
}
