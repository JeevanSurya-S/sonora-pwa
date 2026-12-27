import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import type { QueueItem } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';

interface QueuePanelProps {
  queue: QueueItem[];
  currentIndex: number;
  onSelect: (index: number) => void;
  onMove: (fromIndex: number, toIndex: number) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
}

export function QueuePanel({
  queue,
  currentIndex,
  onSelect,
  onMove,
  onRemove,
  onClear,
}: QueuePanelProps) {
  if (queue.length === 0) {
    return (
      <div className="empty-state">
        <p className="empty-title">Your queue is empty</p>
        <p className="empty-desc">
          Tap any track to play immediately, or use Play Next / Add to Queue on search results.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div className="section-header">
        <h2 className="section-label">Up Next · {queue.length}</h2>
        <button id="btn-clear-queue" type="button" className="text-link-btn" onClick={onClear}>
          <Trash2 size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
          Clear
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        {queue.map((item, idx) => {
          const isCurrent = idx === currentIndex;
          return (
            <div key={item.queueId} className={`queue-row ${isCurrent ? 'current' : ''}`}>
              <button
                type="button"
                className="queue-row-tap"
                onClick={() => onSelect(idx)}
                aria-label={`Jump to ${item.title}`}
              >
                <img src={item.thumbnail} alt="" className="queue-thumb" width={44} height={36} />
                <div className="queue-text">
                  <p className="queue-title">{item.title}</p>
                  <p className="queue-sub">
                    {item.channel}
                    {item.duration > 0 ? ` · ${formatDuration(item.duration)}` : ''}
                  </p>
                </div>
              </button>

              <div className="queue-actions">
                <button
                  type="button"
                  className="icon-btn compact"
                  disabled={idx === 0}
                  aria-label={`Move ${item.title} up`}
                  onClick={() => onMove(idx, idx - 1)}
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  disabled={idx === queue.length - 1}
                  aria-label={`Move ${item.title} down`}
                  onClick={() => onMove(idx, idx + 1)}
                >
                  <ArrowDown size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  aria-label={`Remove ${item.title} from queue`}
                  onClick={() => onRemove(idx)}
                >
                  <X size={16} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
