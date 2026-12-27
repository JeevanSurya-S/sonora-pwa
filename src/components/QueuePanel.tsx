import { ChevronDown, ChevronUp, ListMusic, Trash2 } from 'lucide-react';
import type { EpisodeQueueItem } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';

interface QueuePanelProps {
  queue: EpisodeQueueItem[];
  currentIndex: number;
  onSelect: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
}

export function QueuePanel({ queue, currentIndex, onSelect, onMove, onRemove, onClear }: QueuePanelProps) {
  if (queue.length === 0) {
    return (
      <div className="empty-state" style={{ paddingTop: 20, paddingBottom: 20 }}>
        <ListMusic size={24} />
        <p className="empty-title">Queue is empty</p>
        <p className="empty-desc">Tap an episode or add one to queue for continuous playback.</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="section-header">
        <span className="section-label">Up Next · {queue.length}</span>
        <button type="button" className="text-link-btn" onClick={onClear}>
          Clear
        </button>
      </div>

      <ul className="track-list" role="list" style={{ gap: 4 }}>
        {queue.map((ep, idx) => {
          const isCurrent = idx === currentIndex;
          return (
            <li key={ep.queueId} className={`queue-row ${isCurrent ? 'current' : ''}`}>
              <button
                type="button"
                className="queue-row-tap"
                onClick={() => onSelect(idx)}
                aria-label={`Play ${ep.title}`}
              >
                <img
                  src={ep.artwork || '/icons/icon-192.png'}
                  alt=""
                  className="queue-thumb"
                  width={44}
                  height={44}
                  style={{ objectFit: 'cover', height: 44 }}
                />
                <div className="queue-text">
                  <p className="queue-title">{ep.title}</p>
                  <p className="queue-sub">
                    {ep.showTitle}
                    {ep.duration > 0 ? ` · ${formatDuration(ep.duration)}` : ''}
                  </p>
                </div>
              </button>

              <div className="queue-actions">
                <button
                  type="button"
                  className="icon-btn compact"
                  style={{ width: 32, height: 32 }}
                  disabled={idx === 0}
                  aria-label="Move up"
                  onClick={() => onMove(idx, idx - 1)}
                >
                  <ChevronUp size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  style={{ width: 32, height: 32 }}
                  disabled={idx === queue.length - 1}
                  aria-label="Move down"
                  onClick={() => onMove(idx, idx + 1)}
                >
                  <ChevronDown size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  style={{ width: 32, height: 32 }}
                  aria-label={`Remove ${ep.title}`}
                  onClick={() => onRemove(idx)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
