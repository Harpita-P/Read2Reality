// Read2Reality wordmark: wordmark only (the one Fredoka use), no icon. "Read" and "Reality" tomato, "2" golden (colours set in styles.css).
export function Wordmark({ large }: { large?: boolean }) {
  return (
    <span className={`brand${large ? ' brand-xl' : ''}`} aria-label="Read2Reality">
      Read<span className="two">2</span>Reality
    </span>
  );
}
