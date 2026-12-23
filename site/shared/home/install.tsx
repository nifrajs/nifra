export function InstallWidget(props: { command: string; label: string }) {
  return (
    <button
      className="install-widget"
      type="button"
      data-copy-command={props.command}
      aria-label={props.label}
    >
      <span className="prompt">$</span>
      <span className="command">{props.command}</span>
      <span className="copy-btn">
        <span className="copied-toast">Copied</span>
        <svg
          className="copy-icon"
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
        </svg>
      </span>
    </button>
  )
}
