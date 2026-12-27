import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  Loader2,
  Plus,
  Podcast,
  Radio,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { ChannelSubscription, PodcastShow } from '../shared/types.ts';
import { suggestPodcastForChannel } from '../lib/podcastSearch.ts';

interface ChannelsViewProps {
  channels: ChannelSubscription[];
  isAdding: boolean;
  onAddChannel: (input: string) => Promise<boolean>;
  onRemoveChannel: (channelId: string) => void;
  onConfirmPodcast: (channelId: string, show: PodcastShow) => void;
  onMarkNoPodcast: (channelId: string) => void;
  onClearPodcastLink: (channelId: string) => void;
  onOpenShow: (collectionId: string) => void;
}

type SuggestionState =
  | { state: 'loading' }
  | { state: 'found'; show: PodcastShow }
  | { state: 'none' };

function channelYouTubeUrl(ch: ChannelSubscription): string {
  if (ch.url && /^https:\/\/(www\.)?youtube\.com\//i.test(ch.url)) {
    return ch.url;
  }
  return `https://www.youtube.com/channel/${encodeURIComponent(ch.channelId)}`;
}

export function ChannelsView({
  channels,
  isAdding,
  onAddChannel,
  onRemoveChannel,
  onConfirmPodcast,
  onMarkNoPodcast,
  onClearPodcastLink,
  onOpenShow,
}: ChannelsViewProps) {
  const [input, setInput] = useState('');
  const [suggestions, setSuggestions] = useState<Record<string, SuggestionState>>({});

  const requestedRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Look up matching podcast suggestions for saved channels that don't have a decision yet
  useEffect(() => {
    const pending = channels.filter((ch) => !ch.podcast && !requestedRef.current.has(ch.channelId));
    if (pending.length === 0) return;

    for (const ch of pending) {
      requestedRef.current.add(ch.channelId);
    }

    setSuggestions((prev) => {
      const next = { ...prev };
      for (const ch of pending) next[ch.channelId] = { state: 'loading' };
      return next;
    });

    void (async () => {
      for (const ch of pending) {
        if (!mountedRef.current) break;
        try {
          const match = await suggestPodcastForChannel(ch.title);
          if (!mountedRef.current) break;
          setSuggestions((prev) => ({
            ...prev,
            [ch.channelId]: match ? { state: 'found', show: match } : { state: 'none' },
          }));
        } catch {
          if (!mountedRef.current) break;
          setSuggestions((prev) => ({
            ...prev,
            [ch.channelId]: { state: 'none' },
          }));
        }
      }
    })();
  }, [channels]);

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
          Keeps your upload feed in this phone&apos;s storage. For each channel, Sonora looks for a
          matching podcast version so you can listen with your screen locked.
        </p>
      </form>

      {channels.length === 0 ? (
        <div className="empty-state" style={{ paddingTop: 28 }}>
          <div className="empty-icon" aria-hidden="true">
            <Users size={24} />
          </div>
          <h2 className="empty-title">No channels followed yet</h2>
          <p className="empty-desc">
            Add YouTube channels above to track uploads and match them with playable podcast RSS feeds.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="section-header">
            <h2 className="section-label">Saved Channels · {channels.length}</h2>
          </div>
          <ul className="track-list" role="list">
            {channels.map((ch) => {
              const ytUrl = channelYouTubeUrl(ch);
              const link = ch.podcast;
              const suggestion = suggestions[ch.channelId];
              const isNoPodcast =
                link?.status === 'none' || (!link && suggestion?.state === 'none');

              return (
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
                    <button
                      type="button"
                      className="icon-btn compact"
                      aria-label={`Unfollow ${ch.title}`}
                      onClick={() => onRemoveChannel(ch.channelId)}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>

                  {/* Confirmed podcast version */}
                  {link?.status === 'confirmed' && link.collectionId && (
                    <div className="podcast-match-box confirmed">
                      {link.artwork && (
                        <img src={link.artwork} alt="" className="match-art" width={36} height={36} />
                      )}
                      <div className="track-info">
                        <span className="status-badge new" style={{ alignSelf: 'flex-start' }}>
                          Podcast linked
                        </span>
                        <p className="match-title">{link.title ?? 'Linked podcast'}</p>
                      </div>
                      <button
                        type="button"
                        className="chip compact-chip active"
                        onClick={() => onOpenShow(link.collectionId!)}
                      >
                        <Podcast size={13} />
                        <span>Open</span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn compact"
                        title="Unlink podcast"
                        aria-label={`Unlink podcast from ${ch.title}`}
                        onClick={() => {
                          requestedRef.current.delete(ch.channelId);
                          onClearPodcastLink(ch.channelId);
                          setSuggestions((prev) => {
                            const next = { ...prev };
                            delete next[ch.channelId];
                            return next;
                          });
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  )}

                  {/* Looking up suggestion */}
                  {!link && (!suggestion || suggestion.state === 'loading') && (
                    <div className="podcast-match-box">
                      <Loader2 size={14} className="spinner" />
                      <span className="track-meta">Checking for podcast version…</span>
                    </div>
                  )}

                  {/* Suggested podcast awaiting confirmation */}
                  {!link && suggestion?.state === 'found' && (
                    <div className="podcast-match-box suggested">
                      {suggestion.show.artwork && (
                        <img
                          src={suggestion.show.artwork}
                          alt=""
                          className="match-art"
                          width={40}
                          height={40}
                        />
                      )}
                      <div className="track-info">
                        <span className="status-badge new" style={{ alignSelf: 'flex-start' }}>
                          Suggested podcast
                        </span>
                        <p className="match-title">{suggestion.show.title}</p>
                        <span className="track-meta">{suggestion.show.publisher}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="chip compact-chip active"
                          onClick={() => onConfirmPodcast(ch.channelId, suggestion.show)}
                        >
                          <Check size={13} />
                          <span>Confirm</span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn compact"
                          title="Not a match"
                          aria-label={`Reject podcast match for ${ch.title}`}
                          onClick={() => onMarkNoPodcast(ch.channelId)}
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* No podcast version -> offer only Open in YouTube */}
                  {isNoPodcast && (
                    <div className="podcast-match-box none">
                      <span className="status-badge heard">No podcast version</span>
                      <a
                        className="chip compact-chip"
                        href={ytUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ marginLeft: 'auto', textDecoration: 'none' }}
                      >
                        <ExternalLink size={13} />
                        <span>Open in YouTube</span>
                      </a>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
