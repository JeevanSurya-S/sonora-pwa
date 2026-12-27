import { useEffect, useState } from 'react';
import { Download, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import {
  SPONSORBLOCK_CATEGORIES,
  SPONSORBLOCK_CATEGORY_META,
  type ChannelSubscription,
  type CustomInstancesConfig,
  type FeedSettings,
  type FeedWindowOption,
  type HealthResponse,
  type InstanceHealthRecord,
  type InstanceKind,
  type PlayerSettings,
  type PoolInstanceCandidate,
  type SponsorBlockSettings,
  type ThemePreference,
} from '../shared/types.ts';
import { loadCandidatePool, getHealthSnapshot, resetInstanceHealth } from '../lib/poolResolver.ts';
import { clearOpfsAudioCache } from '../lib/opfsCache.ts';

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
  playerSettings: PlayerSettings;
  onPlayerSettingsChange: (next: PlayerSettings) => void;
  sponsorBlockSettings: SponsorBlockSettings;
  onSponsorBlockChange: (next: SponsorBlockSettings) => void;
  customInstances: CustomInstancesConfig;
  onCustomInstancesChange: (next: CustomInstancesConfig) => void;
  channels: ChannelSubscription[];
  onImportChannels: (channels: ChannelSubscription[]) => void;
  healthInfo: HealthResponse | null;
  onPushToast: (msg: { kind: 'info' | 'success' | 'error'; text: string }) => void;
  onClose: () => void;
}

export function SettingsSheet(props: SettingsSheetProps) {
  const {
    themePreference,
    onThemeChange,
    playbackRate,
    onSpeedChange,
    feedSettings,
    onFeedSettingsChange,
    playerSettings,
    onPlayerSettingsChange,
    sponsorBlockSettings,
    onSponsorBlockChange,
    customInstances,
    onCustomInstancesChange,
    channels,
    onImportChannels,
    healthInfo,
    onPushToast,
    onClose,
  } = props;

  const [poolList, setPoolList] = useState<PoolInstanceCandidate[]>([]);
  const [healthMap, setHealthMap] = useState<Record<string, InstanceHealthRecord>>({});
  const [newKind, setNewKind] = useState<InstanceKind>('piped');
  const [newUrl, setNewUrl] = useState('');
  const [importText, setImportText] = useState('');

  const refreshPoolView = async (force = false) => {
    setHealthMap(getHealthSnapshot());
    const list = await loadCandidatePool(force);
    setPoolList(list);
  };

  useEffect(() => {
    void refreshPoolView(false);
  }, [customInstances]);

  const handleAddInstance = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newUrl.trim().replace(/\/+$/, '');
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') throw new Error('HTTPS only');
      const normalized = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
      if (customInstances[newKind].includes(normalized)) return;
      onCustomInstancesChange({
        ...customInstances,
        [newKind]: [...customInstances[newKind], normalized],
      });
      setNewUrl('');
      onPushToast({ kind: 'success', text: `Added ${newKind} instance.` });
    } catch {
      onPushToast({ kind: 'error', text: 'Enter a valid https:// instance URL.' });
    }
  };

  const handleRemoveCustom = (kind: InstanceKind, url: string) => {
    onCustomInstancesChange({
      ...customInstances,
      [kind]: customInstances[kind].filter((u) => u !== url),
    });
  };

  const handleExportChannels = () => {
    const json = JSON.stringify(channels, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sonora-channels.json';
    a.click();
    URL.revokeObjectURL(url);
    onPushToast({ kind: 'success', text: `Exported ${channels.length} channels.` });
  };

  const handleImportChannels = () => {
    try {
      const parsed = JSON.parse(importText) as unknown;
      if (!Array.isArray(parsed)) throw new Error('Expected JSON array');
      const valid = parsed.filter(
        (c): c is ChannelSubscription =>
          Boolean(
            c &&
              typeof c === 'object' &&
              typeof (c as ChannelSubscription).channelId === 'string' &&
              (c as ChannelSubscription).channelId.startsWith('UC'),
          ),
      );
      if (valid.length === 0) throw new Error('No valid UC channel entries found');
      onImportChannels(valid);
      setImportText('');
      onPushToast({ kind: 'success', text: `Imported ${valid.length} channels.` });
    } catch (err) {
      onPushToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Invalid JSON backup.',
      });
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
      <div id="settings-sheet" className="modal-card" style={{ maxHeight: '88vh', overflowY: 'auto' }}>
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

        {/* Appearance & Speed */}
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

        <section className="setting-group" aria-label="Playback speed">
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

        {/* iOS Lock-Screen Controls & OPFS */}
        <section className="setting-group" aria-label="Lock screen and buffer">
          <p className="setting-title">iOS Lock-Screen Controls</p>
          <p className="setting-desc">iOS displays only one pair of secondary buttons on the lock screen.</p>
          <div className="segmented-tabs">
            <button
              type="button"
              className={`segmented-tab ${playerSettings.lockScreenMode === 'skip' ? 'active' : ''}`}
              onClick={() => onPlayerSettingsChange({ ...playerSettings, lockScreenMode: 'skip' })}
            >
              ±15s Skip
            </button>
            <button
              type="button"
              className={`segmented-tab ${playerSettings.lockScreenMode === 'track' ? 'active' : ''}`}
              onClick={() => onPlayerSettingsChange({ ...playerSettings, lockScreenMode: 'track' })}
            >
              Prev / Next
            </button>
          </div>

          <div className="setting-row" style={{ marginTop: 6 }}>
            <div>
              <p className="setting-title" style={{ fontSize: '0.88rem' }}>OPFS Audio Cache</p>
              <p className="setting-desc">Caches active track locally to avoid brief drop stalls.</p>
            </div>
            <button
              type="button"
              role="switch"
              className="switch-btn"
              aria-checked={playerSettings.opfsEnabled}
              onClick={() =>
                onPlayerSettingsChange({ ...playerSettings, opfsEnabled: !playerSettings.opfsEnabled })
              }
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="setting-row">
            <div>
              <p className="setting-title" style={{ fontSize: '0.88rem' }}>Cache Audio First</p>
              <p className="setting-desc">Downloads track to OPFS Blob before native playback.</p>
            </div>
            <button
              type="button"
              role="switch"
              className="switch-btn"
              aria-checked={playerSettings.cacheAudioFirst}
              onClick={() =>
                onPlayerSettingsChange({
                  ...playerSettings,
                  cacheAudioFirst: !playerSettings.cacheAudioFirst,
                })
              }
            >
              <span className="switch-knob" />
            </button>
          </div>

          <button
            type="button"
            className="chip compact-chip"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => {
              void clearOpfsAudioCache();
              onPushToast({ kind: 'info', text: 'Cleared local OPFS audio cache.' });
            }}
          >
            <Trash2 size={13} /> Clear OPFS Cache
          </button>
        </section>

        {/* Engine 2 Relay Key */}
        <section className="setting-group" aria-label="Engine 2 Relay Fallback">
          <p className="setting-title">Engine 2 · Protected Relay Key</p>
          <p className="setting-desc">
            {healthInfo?.relayConfigured
              ? `Relay enabled (${Math.round(healthInfo.relayUsedBytes / 1048576)} / ${healthInfo.relayDailyMbCap} MB used today UTC).`
              : 'RELAY_SECRET is unset on the server — Engine 2 relay is disabled.'}
          </p>
          <input
            id="input-relay-key"
            type="password"
            className="search-input"
            style={{ paddingLeft: 12 }}
            placeholder="Paste X-Sonora-Key (RELAY_SECRET)"
            value={playerSettings.relayKey}
            onChange={(e) => onPlayerSettingsChange({ ...playerSettings, relayKey: e.target.value })}
            autoComplete="off"
          />
        </section>

        {/* Engine 1 Instance Pool Health & Custom URLs */}
        <section className="setting-group" aria-label="Engine 1 Pool Instances">
          <div className="section-header">
            <p className="setting-title">Engine 1 · Audio Pool Health</p>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="chip compact-chip"
                onClick={() => {
                  resetInstanceHealth();
                  void refreshPoolView(true);
                  onPushToast({ kind: 'info', text: 'Health scores reset & pool refreshed.' });
                }}
              >
                <RefreshCw size={12} /> Reset
              </button>
            </div>
          </div>

          <form onSubmit={handleAddInstance} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as InstanceKind)}
              className="chip"
              aria-label="Instance network type"
            >
              <option value="piped">Piped</option>
              <option value="invidious">Invidious</option>
              <option value="cobalt">Cobalt</option>
            </select>
            <input
              type="url"
              className="search-input"
              style={{ flex: 1, minWidth: 160, paddingLeft: 10 }}
              placeholder="https://instance.example"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
            />
            <button type="submit" className="chip active compact-chip">
              <Plus size={13} /> Add
            </button>
          </form>

          <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
            {poolList.length === 0 ? (
              <li className="setting-desc">No pool instances loaded yet. Add custom URLs above.</li>
            ) : (
              poolList.map((inst) => {
                const rec = healthMap[inst.url];
                const quarantined = rec && rec.quarantinedUntilMs > Date.now();
                return (
                  <li
                    key={inst.url}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: '0.78rem',
                      padding: '6px 8px',
                      borderRadius: 8,
                      background: 'var(--bg-subtle)',
                    }}
                  >
                    <span className="status-badge new" style={{ textTransform: 'uppercase' }}>
                      {inst.kind.slice(0, 3)}
                    </span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {inst.url.replace(/^https:\/\//, '')}
                    </span>
                    <span className="tabular" style={{ opacity: 0.78 }}>
                      {quarantined
                        ? 'Quarantined'
                        : rec?.ewmaMs !== null && rec?.ewmaMs !== undefined
                          ? `${rec.ewmaMs}ms`
                          : 'Untested'}
                    </span>
                    {inst.source === 'custom' && (
                      <button
                        type="button"
                        className="icon-btn compact"
                        aria-label={`Remove ${inst.url}`}
                        onClick={() => handleRemoveCustom(inst.kind, inst.url)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </li>
                );
              })
            )}
          </ul>
        </section>

        {/* SponsorBlock */}
        <section className="setting-group" aria-label="SponsorBlock">
          <div className="setting-row">
            <div>
              <p className="setting-title">SponsorBlock (Client-Side)</p>
              <p className="setting-desc">4-char SHA-256 prefix lookup via sponsor.ajay.app.</p>
            </div>
            <button
              type="button"
              role="switch"
              className="switch-btn"
              aria-checked={sponsorBlockSettings.enabled}
              onClick={() =>
                onSponsorBlockChange({
                  ...sponsorBlockSettings,
                  enabled: !sponsorBlockSettings.enabled,
                })
              }
            >
              <span className="switch-knob" />
            </button>
          </div>
          {sponsorBlockSettings.enabled && (
            <div className="chip-row" style={{ flexWrap: 'wrap' }}>
              {SPONSORBLOCK_CATEGORIES.map((cat) => {
                const active = sponsorBlockSettings.categories.includes(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    className={`chip compact-chip ${active ? 'active' : ''}`}
                    onClick={() => {
                      const next = active
                        ? sponsorBlockSettings.categories.filter((c) => c !== cat)
                        : [...sponsorBlockSettings.categories, cat];
                      onSponsorBlockChange({ ...sponsorBlockSettings, categories: next });
                    }}
                  >
                    {SPONSORBLOCK_CATEGORY_META[cat].shortLabel}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Feed Settings & Channels JSON Export/Import */}
        <section className="setting-group" aria-label="Feed settings">
          <p className="setting-title">Channel Feed Window</p>
          <div className="segmented-tabs">
            {FEED_WINDOWS.map((opt) => (
              <button
                key={opt.value}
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
              type="button"
              role="switch"
              className="switch-btn"
              aria-checked={feedSettings.excludeShorts}
              onClick={() =>
                onFeedSettingsChange({ ...feedSettings, excludeShorts: !feedSettings.excludeShorts })
              }
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" className="chip compact-chip" onClick={handleExportChannels}>
              <Download size={13} /> Export Channels JSON
            </button>
          </div>
          <textarea
            className="search-input"
            style={{ minHeight: 56, padding: 8, fontSize: '0.75rem', fontFamily: 'monospace' }}
            placeholder='Paste channels JSON array to import…'
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
          />
          {importText.trim() && (
            <button type="button" className="chip active compact-chip" onClick={handleImportChannels}>
              <Upload size={13} /> Import Channels
            </button>
          )}
        </section>
      </div>
    </div>
  );
}
