import { MoonStar, X } from 'lucide-react';
import type { SleepTimerState } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';

const PRESET_MINUTES = [5, 10, 15, 30, 45, 60];

interface SleepTimerSheetProps {
  timer: SleepTimerState;
  remainingMs: number | null;
  onStartCountdown: (minutes: number) => void;
  onEndOfTrack: () => void;
  onCancel: () => void;
  onClose: () => void;
}

export function SleepTimerSheet({
  timer,
  remainingMs,
  onStartCountdown,
  onEndOfTrack,
  onCancel,
  onClose,
}: SleepTimerSheetProps) {
  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Sleep Timer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div className="section-header">
          <h2 className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: '1.08rem' }}>
            <MoonStar size={18} color="var(--accent)" />
            Sleep Timer
          </h2>
          <button
            type="button"
            className="icon-btn compact"
            aria-label="Close sleep timer"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        {timer.mode !== 'off' && (
          <div className="setting-group">
            <div className="setting-row">
              <span className="setting-title">
                {timer.mode === 'end-of-track'
                  ? 'Stopping at end of episode'
                  : `Stopping in ${formatDuration(Math.ceil((remainingMs ?? 0) / 1000))}`}
              </span>
              <button
                type="button"
                className="text-link-btn"
                onClick={() => {
                  onCancel();
                  onClose();
                }}
              >
                Turn Off
              </button>
            </div>
          </div>
        )}

        <div className="timer-grid">
          {PRESET_MINUTES.map((mins) => (
            <button
              key={mins}
              type="button"
              className={`control-pill tabular ${timer.durationMinutes === mins ? 'active' : ''}`}
              onClick={() => {
                onStartCountdown(mins);
                onClose();
              }}
            >
              {mins} min
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`btn-secondary full-width ${timer.mode === 'end-of-track' ? 'active' : ''}`}
          onClick={() => {
            onEndOfTrack();
            onClose();
          }}
        >
          End of current episode
        </button>
      </div>
    </div>
  );
}
