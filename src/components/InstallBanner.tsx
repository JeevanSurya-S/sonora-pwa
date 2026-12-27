import { Share, X } from 'lucide-react';

interface InstallBannerProps {
  onDismiss: () => void;
}

export function InstallBanner({ onDismiss }: InstallBannerProps) {
  return (
    <aside id="install-banner" className="install-banner" aria-label="Install Sonora on iPhone">
      <div className="install-banner-icon" aria-hidden="true">
        <Share size={18} />
      </div>
      <div className="install-banner-copy">
        <h2 className="install-banner-title">Add to Home Screen for lock-screen audio</h2>
        <p className="install-banner-text">
          In Safari, tap <strong>Share</strong> then <strong>Add to Home Screen</strong> to launch Sonora
          full-screen on iPhone 17.
        </p>
      </div>
      <button
        id="btn-dismiss-install"
        type="button"
        className="icon-btn compact"
        aria-label="Dismiss install instructions"
        onClick={onDismiss}
      >
        <X size={17} />
      </button>
    </aside>
  );
}
