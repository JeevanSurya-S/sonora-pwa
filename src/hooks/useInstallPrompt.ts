import { useEffect, useState } from 'react';
import { loadInstallBannerDismissed, saveInstallBannerDismissed } from '../state/storage.ts';

declare global {
  interface Navigator {
    standalone?: boolean;
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return true;
  if (window.navigator.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(display-mode: standalone)').matches;
  }
  return false;
}

export function useInstallPrompt() {
  const [standalone, setStandalone] = useState<boolean>(() => isRunningStandalone());
  const [dismissed, setDismissed] = useState<boolean>(() => loadInstallBannerDismissed());

  useEffect(() => {
    setStandalone(isRunningStandalone());
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(display-mode: standalone)');
    const onChange = () => setStandalone(isRunningStandalone());
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const dismiss = () => {
    setDismissed(true);
    saveInstallBannerDismissed(true);
  };

  return {
    showBanner: !standalone && !dismissed,
    standalone,
    dismiss,
  };
}
