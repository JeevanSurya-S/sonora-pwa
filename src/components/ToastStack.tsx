import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  kind: 'info' | 'success' | 'error';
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
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.kind}`}>
          {toast.kind === 'error' ? (
            <AlertCircle size={18} style={{ flexShrink: 0, color: 'var(--danger)' }} />
          ) : toast.kind === 'success' ? (
            <CheckCircle2 size={18} style={{ flexShrink: 0, color: 'var(--success)' }} />
          ) : (
            <Info size={18} style={{ flexShrink: 0, color: 'var(--accent)' }} />
          )}
          <span className="toast-msg">{toast.text}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="text-link-btn"
              style={{ flexShrink: 0, fontWeight: 600 }}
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
            style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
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
