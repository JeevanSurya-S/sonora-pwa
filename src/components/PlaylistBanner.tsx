import { ListPlus, Play, X } from 'lucide-react';
import type { PlaylistResponse } from '../shared/types.ts';

interface PlaylistBannerProps {
  playlist: PlaylistResponse;
  onPlayAll: () => void;
  onQueueAll: () => void;
  onDismiss: () => void;
}

export function PlaylistBanner({ playlist, onPlayAll, onQueueAll, onDismiss }: PlaylistBannerProps) {
  return (
    <section id="playlist-banner" className="playlist-banner" aria-label="Loaded YouTube playlist">
      <div className="section-header">
        <div className="playlist-banner-meta">
          <h2 className="playlist-banner-title">{playlist.title}</h2>
          <p className="playlist-banner-sub">
            {playlist.channel} · {playlist.items.length} tracks loaded
            {playlist.truncated ? ` (capped at ${playlist.items.length} of ${playlist.totalCount})` : ''}
          </p>
        </div>
        <button
          id="btn-close-playlist"
          type="button"
          className="icon-btn compact"
          aria-label="Close playlist preview"
          onClick={onDismiss}
        >
          <X size={17} />
        </button>
      </div>
      <div className="playlist-banner-actions">
        <button id="btn-playlist-play-all" type="button" className="btn-primary" onClick={onPlayAll}>
          <Play size={16} fill="currentColor" />
          <span>Play All</span>
        </button>
        <button id="btn-playlist-queue-all" type="button" className="btn-secondary" onClick={onQueueAll}>
          <ListPlus size={16} />
          <span>Queue All</span>
        </button>
      </div>
    </section>
  );
}
