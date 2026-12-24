/** Stroke icons, sized by the surrounding font (1.375em ≈ 22px at 16px). */
type P = { size?: number };

const svg = (size: number | undefined, children: React.ReactNode, fill = false) => (
  <svg
    width={size ?? 22}
    height={size ?? 22}
    viewBox="0 0 24 24"
    fill={fill ? "currentColor" : "none"}
    stroke={fill ? "none" : "currentColor"}
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const SearchIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </>,
  );
export const PersonIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </>,
  );
export const BackIcon = ({ size }: P) => svg(size, <path d="M15 5l-7 7 7 7" />);
export const CloseIcon = ({ size }: P) => svg(size, <path d="M6 6l12 12M18 6 6 18" />);
export const PlayIcon = ({ size }: P) => svg(size, <path d="M7 4.5v15l13-7.5z" />, true);
export const PauseIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </>,
    true,
  );
export const NextIcon = ({ size }: P) => svg(size, <path d="M16 5h2v14h-2zM4 5v14l11-7z" />, true);
export const PrevIcon = ({ size }: P) => svg(size, <path d="M6 5h2v14H6zM20 5v14L9 12z" />, true);
export const QueueIcon = ({ size }: P) => svg(size, <path d="M4 6h16M4 12h10M4 18h10M17 15v6l4-3z" />);
export const HistoryIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>,
  );
/** A mast and its waves: live radio. */
export const RadioIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <path d="M4.9 19.1a10 10 0 0 1 0-14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M19.1 4.9a10 10 0 0 1 0 14.2" />
      <circle cx="12" cy="12" r="2" />
    </>,
  );
/** A speech bubble: "Tell me about this song" (ic_tell.xml on the notification). */
export const TellIcon = ({ size }: P) => svg(size, <path d="M4 5h16v11h-9l-4.5 4v-4H4zM8 9h8M8 12.5h5" />);
export const DownloadIcon = ({ size }: P) => svg(size, <path d="M12 4v11m-5-5 5 5 5-5M5 20h14" />);
export const CheckIcon = ({ size }: P) => svg(size, <path d="M5 12.5l4.5 4.5L19 7" />);
export const MoreIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <circle cx="12" cy="5" r="1.6" fill="currentColor" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
      <circle cx="12" cy="19" r="1.6" fill="currentColor" />
    </>,
  );
/** A heart struck through: a disliked song. */
export const HeartOffIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <path d="M12 20.5s-7.5-4.6-9.6-9.3C.9 7.7 3.2 4 6.8 4c2.1 0 3.6 1.1 5.2 3 1.6-1.9 3.1-3 5.2-3 3.6 0 5.9 3.7 4.4 7.2C19.5 15.9 12 20.5 12 20.5z" />
      <path d="M4 3l16 18" />
    </>,
  );
export const HeartIcon = ({ size, filled }: P & { filled?: boolean }) =>
  svg(
    size,
    <path d="M12 20.5s-7.5-4.6-9.6-9.3C.9 7.7 3.2 4 6.8 4c2.1 0 3.6 1.1 5.2 3 1.6-1.9 3.1-3 5.2-3 3.6 0 5.9 3.7 4.4 7.2C19.5 15.9 12 20.5 12 20.5z" />,
    filled,
  );
/** A favorite station. */
export const StarIcon = ({ size, filled }: P & { filled?: boolean }) =>
  svg(size, <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />, filled);
/** Settings index rows. */
export const ServerIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <rect x="4" y="4" width="16" height="7" rx="2" />
      <rect x="4" y="13" width="16" height="7" rx="2" />
      <path d="M8 7.5h.01M8 16.5h.01" />
    </>,
  );
export const PlaybackIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M10 8.5v7l6-3.5z" />
    </>,
  );
export const PluginIcon = ({ size }: P) =>
  svg(
    size,
    <path d="M9 4h6v3a2 2 0 1 0 4 0h1v5h-3a2 2 0 1 0 0 4h3v4H4v-5h3a2 2 0 1 0 0-4H4V7h5z" />,
  );
export const InfoIcon = ({ size }: P) =>
  svg(
    size,
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5h.01" />
    </>,
  );
export const ChevronIcon = ({ size }: P) => svg(size, <path d="M9 5l7 7-7 7" />);
