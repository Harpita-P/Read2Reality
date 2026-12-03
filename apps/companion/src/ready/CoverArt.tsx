import { useState } from 'react';
/** Square story cover: the generated image when there is one, otherwise a local book illustration in the brand colours. */
export function CoverArt({ url, label, size = 160 }: { url?: string | undefined; label: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size, borderRadius: 20, display: 'block', flex: 'none' } as const;
  if (url && !broken) return <img src={url} alt={`Cover of ${label}`} style={{ ...style, objectFit: 'cover' }} onError={() => setBroken(true)} />;
  return (
    <svg viewBox="0 0 120 120" role="img" aria-label="Story cover placeholder" style={style}>
      <rect width="120" height="120" fill="#fdf3d0" />
      <circle cx="96" cy="26" r="12" fill="#eab510" />
      <path d="M0 96 Q30 80 60 94 T120 90 V120 H0Z" fill="#f4c9bf" />
      <rect x="26" y="34" width="68" height="54" rx="6" fill="#d4381c" />
      <rect x="32" y="40" width="56" height="42" rx="3" fill="#fff" />
      <path d="M60 40 V82" stroke="#d4381c" strokeWidth="2" />
      <path d="M38 52h16M38 60h16M38 68h12M66 52h16M66 60h16M66 68h12" stroke="#eab510" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
