// Read2Reality mark: an open book with a sparkle. Inline SVG, no external assets.
export function LogoMark() {
  return (
    <svg viewBox="0 0 64 64" role="img" aria-label="Read2Reality logo" xmlns="http://www.w3.org/2000/svg">
      <rect width="64" height="64" rx="18" fill="#3b2a6b" />
      <path d="M10 22c7-3 15-3 22 2v26c-7-5-15-5-22-2z" fill="#e6defa" />
      <path d="M54 22c-7-3-15-3-22 2v26c7-5 15-5 22-2z" fill="#ffffff" />
      <path d="M32 24v26" stroke="#3b2a6b" strokeWidth="2" />
      <path d="M44 6l2.2 5.8L52 14l-5.8 2.2L44 22l-2.2-5.8L36 14l5.8-2.2z" fill="#f2b84b" />
      <circle cx="53" cy="24" r="1.8" fill="#2a9d93" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="brand" aria-label="Read2Reality">
      <LogoMark />
      <span>Read<span style={{ color: '#d99a1f' }}>2</span>Reality</span>
    </span>
  );
}
