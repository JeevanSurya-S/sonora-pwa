import { Moon, Settings, Sun } from 'lucide-react';
import type { ThemePreference } from '../shared/types.ts';

export type AppTab = 'feed' | 'shows' | 'channels';

interface HeaderProps {
  effectiveTheme: 'light' | 'dark';
  themePreference: ThemePreference;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  unheardCount: number;
  showCount: number;
  channelCount: number;
}

export function Header(props: HeaderProps) {
  const {
    effectiveTheme,
    onToggleTheme,
    onOpenSettings,
    activeTab,
    onTabChange,
    unheardCount,
    showCount,
    channelCount,
  } = props;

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
            <span className="brand-sub">Lock-screen podcast player</span>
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
            className="icon-btn"
            aria-label="Open settings"
            onClick={onOpenSettings}
          >
            <Settings size={20} />
          </button>
        </div>
      </div>

      <nav className="segmented-tabs" aria-label="App sections">
        <button
          id="tab-feed"
          type="button"
          className={`segmented-tab ${activeTab === 'feed' ? 'active' : ''}`}
          aria-pressed={activeTab === 'feed'}
          onClick={() => onTabChange('feed')}
        >
          Feed
          {unheardCount > 0 && <span className="tab-count tabular">{unheardCount}</span>}
        </button>
        <button
          id="tab-shows"
          type="button"
          className={`segmented-tab ${activeTab === 'shows' ? 'active' : ''}`}
          aria-pressed={activeTab === 'shows'}
          onClick={() => onTabChange('shows')}
        >
          Shows
          {showCount > 0 && <span className="tab-count tabular">{showCount}</span>}
        </button>
        <button
          id="tab-channels"
          type="button"
          className={`segmented-tab ${activeTab === 'channels' ? 'active' : ''}`}
          aria-pressed={activeTab === 'channels'}
          onClick={() => onTabChange('channels')}
        >
          Channels
          {channelCount > 0 && <span className="tab-count tabular">{channelCount}</span>}
        </button>
      </nav>
    </header>
  );
}
