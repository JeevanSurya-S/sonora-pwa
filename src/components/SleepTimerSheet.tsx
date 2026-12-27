import { MoonStar, X } from 'lucide-react';
import type { SleepTimerState } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';

const PRESET_MINUTES = [15, 30, 45, 60, 90];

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <MoonStar size={20} color="var(--accent)" />
            <h2 className="setting-title" style={{ fontSize: '1.08rem' }}>
              Sleep Timer
            </h2>
          </div>
          <button type="button" className="icon-btn compact" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {timer.mode !== 'off' && (
          <div className="setting-group">
            <div className="setting-row">
              <div>
                <p className="setting-title tabular">
                  {timer.mode === 'end-of-track'
                    ? 'Stops at end of current track'
                    : `Pausing in ${formatDuration(Math.ceil((remainingMs ?? 0) / 1000))}`}
                </p>
                <p className="setting-desc">Uses wall-clock timing so iOS lock-screen throttling won’t drift.</p>
              </div>
              <button type="button" className="text-link-btn" onClick={onCancel}>
                Turn Off
              </button>
            </div>
          </div>
        )}

        <div className="timer-grid">
          {PRESET_MINUTES.map((mins) => {
            const active = timer.mode === 'countdown' && timer.durationMinutes === mins;
            return (
              <button
                key={mins}
                type="button"
                className={`control-pill tabular ${active ? 'active' : ''}`}
                onClick={() => {
                  onStartCountdown(mins);
                  onClose();
                }}
              >
                {mins} min
              </button>
            );
          })}
          <button
            type="button"
            className={`control-pill ${timer.mode === 'end-of-track' ? 'active' : ''}`}
            onClick={() => {
              onEndOfTrack();
              onClose();
            }}
          >
            End of track
          </button>
        </div>
      </div>
    </div>
  );
}
