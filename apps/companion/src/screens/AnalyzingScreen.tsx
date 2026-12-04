import '../home.css';

const STARS: Array<{ top: string; left: string; size: number; delay: string; tomato?: boolean }> = [
  { top: '4%', left: '8%', size: 16, delay: '0s' },
  { top: '14%', left: '88%', size: 12, delay: '0.6s', tomato: true },
  { top: '46%', left: '2%', size: 10, delay: '1.1s', tomato: true },
  { top: '58%', left: '94%', size: 18, delay: '0.3s' },
  { top: '2%', left: '60%', size: 10, delay: '1.5s' },
  { top: '80%', left: '12%', size: 12, delay: '0.9s' },
];

/** Shown while a page photo is being read. Purely visual. */
export function AnalyzingScreen({ imageUrl }: { imageUrl: string }) {
  return (
    <div className="analyzing fade-in" role="status" aria-live="polite">
      <div className="an-stage">
        {STARS.map((s, i) => (
          <svg key={i} className={`an-star${s.tomato ? ' tomato' : ''}`} style={{ top: s.top, left: s.left, width: s.size, height: s.size, animationDelay: s.delay }} viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 0l2.6 9.4L24 12l-9.4 2.6L12 24l-2.6-9.4L0 12l9.4-2.6z" />
          </svg>
        ))}
        <div className="an-page">
          <img src={imageUrl} alt="Your page" />
          <span className="an-sweep" aria-hidden="true" />
        </div>
      </div>
      <img className="an-ghost" src="/agents/kiro-storybook-analyst.png" alt="" />
      <h1>Reimagining your story as a multisensory 3D experience...</h1>
      <p className="an-sub">Discovering words, characters and possibilities</p>
    </div>
  );
}
