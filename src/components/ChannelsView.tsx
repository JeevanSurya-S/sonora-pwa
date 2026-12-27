import { useState } from 'react';
import { ExternalLink, Loader2, Plus, Radio, Trash2, Users } from 'lucide-react';
import type { ChannelSubscription } from '../shared/types.ts';

interface ChannelsViewProps {
  channels: ChannelSubscription[];
  isAdding: boolean;
  onAddChannel: (input: string) => Promise<boolean>;
  onRemoveChannel: (channelId: string) => void;
}

function channelYouTubeUrl(ch: ChannelSubscription): string {
  if (ch.url && /^https:\/\/(www\.)?youtube\.com\//i.test(ch.url)) return ch.url;
  return `https://www.youtube.com/channel/${encodeURIComponent(ch.channelId)}`;
}

export function ChannelsView({ channels, isAdding, onAddChannel, onRemoveChannel }: ChannelsViewProps) {
  const [input, setInput] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = input.trim();
    if (!cleaned || isAdding) return;
    const ok = await onAddChannel(cleaned);
    if (ok) setInput('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <form className="channel-add-card" onSubmit={(e) => void handleSubmit(e)}>
        <label htmlFor="channel-input" className="section-label">
          Follow a YouTube Channel
        </label>
        <div className="search-form">
          <div className="search-input-wrap">
            <span className="search-leading-icon" aria-hidden="true">
              <Radio size={17} />
            </span>
            <input
              id="channel-input"
              type="text"
              className="search-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="@handle, channel or video URL…"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label="YouTube channel URL, @handle, video URL, or channel name"
            />
          </div>
          <button
            id="btn-add-channel"
            type="submit"
            className="search-submit-btn"
            disabled={isAdding || !input.trim()}
          >
            {isAdding ? <Loader2 size={16} className="spinner" /> : <Plus size={16} />}
            <span>{isAdding ? 'Adding' : 'Follow'}</span>
          </button>
        </div>
        <p className="setting-desc" style={{ margin: 0 }}>
          Stored only in this device&apos;s localStorage. Export or import backups anytime in Settings.
        </p>
      </form>

      {channels.length === 0 ? (
        <div className="empty-state" style={{ paddingTop: 28 }}>
          <div className="empty-icon" aria-hidden="true">
            <Users size={24} />
          </div>
          <h2 className="empty-title">No channels followed yet</h2>
          <p className="empty-desc">
            Add YouTube channels above to populate your 3-day rolling upload feed.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="section-header">
            <h2 className="section-label">Saved Channels · {channels.length}</h2>
          </div>
          <ul className="track-list" role="list">
            {channels.map((ch) => (
              <li key={ch.channelId} className="channel-card">
                <div className="channel-card-top">
                  {ch.avatar ? (
                    <img src={ch.avatar} alt="" className="channel-avatar" width={46} height={46} />
                  ) : (
                    <div className="channel-avatar placeholder" aria-hidden="true">
                      {ch.title.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="track-info">
                    <p className="track-title">{ch.title}</p>
                    <span className="track-meta">{ch.handle ?? ch.channelId}</span>
                  </div>
                  <a
                    className="icon-btn compact"
                    href={channelYouTubeUrl(ch)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open in YouTube"
                    aria-label={`Open ${ch.title} in YouTube`}
                  >
                    <ExternalLink size={16} />
                  </a>
                  <button
                    type="button"
                    className="icon-btn compact"
                    aria-label={`Unfollow ${ch.title}`}
                    onClick={() => onRemoveChannel(ch.channelId)}
                  >
                    <Trash2 size={17} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
