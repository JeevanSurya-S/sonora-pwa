import { AlertCircle, CheckCircle2, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  kind: 'error' | 'info';
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === 'error' ? 'alert' : 'status'}
          className={`toast ${toast.kind}`}
        >
          {toast.kind === 'error' ? (
            <AlertCircle size={18} color="var(--danger)" style={{ flexShrink: 0 }} />
          ) : (
            <CheckCircle2 size={18} color="var(--success)" style={{ flexShrink: 0 }} />
          )}
          <span className="toast-msg">{toast.text}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="text-link-btn"
              onClick={() => {
                toast.onAction?.();
                onDismiss(toast.id);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="icon-btn compact"
            style={{ width: 28, height: 28 }}
            aria-label="Dismiss notification"
            onClick={() => onDismiss(toast.id)}
          >
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
