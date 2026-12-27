import { useState } from 'react';
import { Loader2, Plus, Radio, Trash2, Users } from 'lucide-react';
import type { ChannelSubscription } from '../shared/types.ts';

interface ChannelsViewProps {
  channels: ChannelSubscription[];
  isAdding: boolean;
  onAddChannel: (input: string) => Promise<boolean>;
  onRemoveChannel: (channelId: string) => void;
  onOpenChannelInFeed: (channelId: string) => void;
}

export function ChannelsView({
  channels,
  isAdding,
  onAddChannel,
  onRemoveChannel,
  onOpenChannelInFeed,
}: ChannelsViewProps) {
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
          Accepts <code>@handle</code>, <code>/channel/UC...</code>, <code>/c/...</code>, video/Shorts URLs,
          or channel names. Stored locally &amp; mirrored automatically after container sleeps.
        </p>
      </form>

      {channels.length === 0 ? (
        <div className="empty-state" style={{ paddingTop: 28 }}>
          <div className="empty-icon" aria-hidden="true">
            <Users size={24} />
          </div>
          <h2 className="empty-title">No channels followed yet</h2>
          <p className="empty-desc">
            Add your favorite podcasts, music mixes, or lecture channels above to populate your automatic
            Feed.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="section-header">
            <h2 className="section-label">Following · {channels.length}</h2>
          </div>
          <ul className="track-list" role="list">
            {channels.map((ch) => (
              <li key={ch.channelId} className="track-row">
                <button
                  type="button"
                  className="track-main-tap"
                  onClick={() => onOpenChannelInFeed(ch.channelId)}
                  aria-label={`View ${ch.title} in Feed`}
                >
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
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  aria-label={`Unfollow ${ch.title}`}
                  onClick={() => onRemoveChannel(ch.channelId)}
                >
                  <Trash2 size={17} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
