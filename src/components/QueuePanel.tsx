import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import type { QueueItem } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';

interface QueuePanelProps {
  queue: QueueItem[];
  currentIndex: number;
  onSelect: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
}

export function QueuePanel({ queue, currentIndex, onSelect, onMove, onRemove, onClear }: QueuePanelProps) {
  if (queue.length === 0) {
    return (
      <div className="empty-state" style={{ padding: '20px 12px' }}>
        <p className="empty-desc">Your queue is empty. Play or queue a track to fill it.</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="section-header">
        <span className="section-label">Up Next · {queue.length}</span>
        <button id="btn-clear-queue" type="button" className="text-link-btn" onClick={onClear}>
          <Trash2 size={13} style={{ marginRight: 4, verticalAlign: '-2px' }} />
          Clear
        </button>
      </div>
      <ul className="queue-list" role="list">
        {queue.map((item, idx) => {
          const isCurrent = idx === currentIndex;
          return (
            <li key={item.queueId} className={`queue-row ${isCurrent ? 'active' : ''}`}>
              <button type="button" className="queue-select-btn" onClick={() => onSelect(idx)}>
                <img
                  src={item.thumbnail || '/icons/icon-192.png'}
                  alt=""
                  className="queue-thumb"
                  width={44}
                  height={44}
                />
                <span className="queue-text">
                  <span className="queue-title">{item.title}</span>
                  <span className="queue-meta tabular">
                    {item.channel}
                    {item.duration > 0 ? ` · ${formatDuration(item.duration)}` : ''}
                  </span>
                </span>
              </button>
              <div className="queue-actions">
                <button
                  type="button"
                  className="icon-btn compact"
                  disabled={idx === 0}
                  aria-label={`Move ${item.title} up`}
                  onClick={() => onMove(idx, idx - 1)}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  disabled={idx === queue.length - 1}
                  aria-label={`Move ${item.title} down`}
                  onClick={() => onMove(idx, idx + 1)}
                >
                  <ArrowDown size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  aria-label={`Remove ${item.title}`}
                  onClick={() => onRemove(idx)}
                >
                  <X size={15} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
