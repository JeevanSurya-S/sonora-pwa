import { Moon, Search, Settings, Sun, X, Link2, ListMusic } from 'lucide-react';
import { parseYouTubeInput } from '../shared/youtubeUrl.ts';
import type { ThemePreference } from '../shared/types.ts';

interface HeaderProps {
  query: string;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  isLoading: boolean;
  effectiveTheme: 'light' | 'dark';
  themePreference: ThemePreference;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  activeTab: 'search' | 'history' | 'queue';
  onTabChange: (tab: 'search' | 'history' | 'queue') => void;
  queueCount: number;
  historyCount: number;
  sponsorBlockEnabled: boolean;
}

export function Header(props: HeaderProps) {
  const {
    query,
    onQueryChange,
    onSubmit,
    onClear,
    isLoading,
    effectiveTheme,
    onToggleTheme,
    onOpenSettings,
    activeTab,
    onTabChange,
    queueCount,
    historyCount,
    sponsorBlockEnabled,
  } = props;

  const parsed = query.trim() ? parseYouTubeInput(query) : null;

  return (
    <header className="app-header">
      <div className="header-top">
        <div className="brand-group">
          <img
            src="/icons/icon-192.png"
            alt="Sonora logo"
            className="brand-mark"
            width={30}
            height={30}
          />
          <div>
            <h1 className="brand-title">Sonora</h1>
            <span className="brand-sub">Audio-only player</span>
          </div>
        </div>

        <div className="header-actions">
          <button
            id="btn-theme-toggle"
            type="button"
            className="icon-btn"
            aria-label={`Switch to ${effectiveTheme === 'dark' ? 'light' : 'dark'} theme`}
            onClick={onToggleTheme}
          >
            {effectiveTheme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
          </button>
          <button
            id="btn-open-settings"
            type="button"
            className={`icon-btn ${sponsorBlockEnabled ? 'active' : ''}`}
            aria-label="Open Settings and SponsorBlock preferences"
            onClick={onOpenSettings}
          >
            <Settings size={20} />
          </button>
        </div>
      </div>

      <form
        className="search-form"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <div className="search-input-wrap">
          <span className="search-leading-icon" aria-hidden="true">
            <Search size={18} />
          </span>
          <input
            id="search-input"
            type="search"
            className={`search-input ${query ? 'has-value' : ''}`}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search or paste URL…"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            aria-label="Search YouTube videos or paste video or playlist URL"
          />
          {query && (
            <button
              id="btn-search-clear"
              type="button"
              className="search-clear-btn"
              aria-label="Clear search"
              onClick={onClear}
            >
              <X size={17} />
            </button>
          )}
        </div>
        <button
          id="btn-search-submit"
          type="submit"
          className="search-submit-btn"
          disabled={isLoading || !query.trim()}
        >
          {parsed?.kind === 'video' ? 'Load' : parsed?.kind === 'playlist' ? 'Open' : 'Search'}
        </button>
      </form>

      {parsed && parsed.kind !== 'search' && (
        <div className="url-detect-row" aria-live="polite">
          {parsed.kind === 'playlist' ? (
            <>
              <ListMusic size={14} />
              <span>YouTube playlist URL detected</span>
            </>
          ) : (
            <>
              <Link2 size={14} />
              <span>
                YouTube video URL detected
                {parsed.playlistId ? ' (playlist attached)' : ''}
              </span>
            </>
          )}
        </div>
      )}

      <nav className="segmented-tabs" aria-label="Library sections">
        <button
          id="tab-search"
          type="button"
          className={`segmented-tab ${activeTab === 'search' ? 'active' : ''}`}
          aria-pressed={activeTab === 'search'}
          onClick={() => onTabChange('search')}
        >
          Search
        </button>
        <button
          id="tab-history"
          type="button"
          className={`segmented-tab ${activeTab === 'history' ? 'active' : ''}`}
          aria-pressed={activeTab === 'history'}
          onClick={() => onTabChange('history')}
        >
          History
          {historyCount > 0 && <span className="tab-count tabular">{historyCount}</span>}
        </button>
        <button
          id="tab-queue"
          type="button"
          className={`segmented-tab ${activeTab === 'queue' ? 'active' : ''}`}
          aria-pressed={activeTab === 'queue'}
          onClick={() => onTabChange('queue')}
        >
          Queue
          {queueCount > 0 && <span className="tab-count tabular">{queueCount}</span>}
        </button>
      </nav>
    </header>
  );
}
