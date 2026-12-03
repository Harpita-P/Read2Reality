// Quest Browser lobby: DOM only. It shows the latest generated story and links to the existing
// `?book=&page=` flow. It never starts an XR session; the child or parent taps Enter VR afterwards.
import '@fontsource/fredoka/600.css';
import { createExperienceClient, type ExperienceListEntry } from '../experience/ExperienceClient';
import { sortNewestFirst } from './pick';
const POLL_MS = 3000;
export const SENTENCE_MS = 4500;
const FALLBACK_TITLE = 'My story';
const keyOf = (e: ExperienceListEntry): string => `${e.bookId}/${e.pageId}`;
const storyUrl = (e: ExperienceListEntry): string =>
  `/?book=${encodeURIComponent(e.bookId)}&page=${encodeURIComponent(e.pageId)}`;
const CSS = `
#wp-lobby{--paper:#fcf7f4;--tomato:#d4381c;--gold:#eab510;--ink:#242424;--soft:#757575;--line:#eadfd8;
  position:fixed;inset:0;overflow:auto;background:var(--paper);color:var(--ink);font-family:system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;
  display:flex;justify-content:center;padding:clamp(28px,8vh,72px) 20px clamp(24px,16vh,160px)}
#wp-lobby *{box-sizing:border-box}
#wp-lobby .wrap{width:100%;max-width:880px;display:flex;flex-direction:column;gap:20px;margin:0}
#wp-lobby .head{text-align:center}
#wp-lobby .brand{font-family:Fredoka,ui-rounded,system-ui,sans-serif;font-weight:600;font-size:3.96rem;line-height:1.1;margin:0;color:var(--tomato)}
#wp-lobby .brand .two{color:var(--gold)}
#wp-lobby .sub{margin:8px 0 0;color:var(--soft);font-size:1.25rem}
#wp-lobby .card{background:#fff;border:1px solid var(--line);position:relative;border-radius:28px;padding:24px;display:flex;gap:28px;align-items:center}
#wp-lobby .star{position:absolute;top:-30px;left:-24px;width:64px;height:64px;transform:rotate(-14deg);pointer-events:none}
#wp-lobby .cover{flex:none;width:240px;height:240px;border-radius:24px;overflow:hidden;background:#fdf3d0}
#wp-lobby .cover img,#wp-lobby .cover svg{display:block;width:100%;height:100%;object-fit:cover}
#wp-lobby .info{flex:1;min-width:0;display:flex;flex-direction:column;gap:14px;align-items:flex-start}
#wp-lobby .title{margin:0;font-weight:700;font-size:2rem;line-height:1.2;overflow-wrap:anywhere}
#wp-lobby .pill{display:grid;width:100%;background:#ece4fa;color:#242424;transition:background-color .7s ease;border-radius:22px;padding:14px 20px;font-size:1.25rem;line-height:1.4}
#wp-lobby .pill span{grid-area:1/1;opacity:0;transition:opacity .7s ease}
#wp-lobby .pill span.on{opacity:1}
#wp-lobby button.big{min-height:84px;width:100%;border:0;border-radius:999px;background:var(--tomato);color:#fff;font:inherit;font-size:1.7rem;font-weight:700;padding:0 36px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:12px}
#wp-lobby button.big svg{width:30px;height:30px;flex:none}
#wp-lobby button.big:hover,#wp-lobby button.big:focus-visible{background:#b92f16;outline:4px solid var(--gold);outline-offset:3px}
#wp-lobby .note{margin:0;text-align:center;color:var(--ink);font-size:1.45rem;font-weight:600;line-height:1.35}
#wp-lobby .wait{background:#fff;border:2px dashed #eeb3a5;border-radius:24px;padding:44px 24px;text-align:center;display:flex;flex-direction:column;gap:8px}
#wp-lobby .wait .big-t{font-size:1.8rem;font-weight:700;color:var(--tomato)}
#wp-lobby .wait .small{color:var(--soft);font-size:1.1rem}
#wp-lobby .pulse{animation:wp-pulse 2.4s ease-in-out infinite}
@keyframes wp-pulse{50%{opacity:.55}}
@media (max-width:720px){#wp-lobby .card{flex-direction:column;align-items:stretch}#wp-lobby .cover{align-self:center}}
@media (max-height:760px) and (min-width:721px){#wp-lobby .cover{width:200px;height:200px}#wp-lobby .brand{font-size:3.4rem}}
@media (prefers-reduced-motion:reduce){#wp-lobby .pulse{animation:none}#wp-lobby .pill span,#wp-lobby .pill{transition:none}}
`;
// Pale violet, blue, green, peach, yellow; all stay readable with #242424 text.
const PILL_COLORS = ['#ece4fa', '#dcebfa', '#dcf3e2', '#fde5d4', '#fcf4cc'];
const STAR_SVG =
  '<svg class="star" aria-hidden="true" focusable="false" viewBox="0 0 64 64"><path d="M32 7l7.2 15.1 16.3 2-12 11.4 3.1 16.4L32 43.6 17.4 51.9l3.1-16.4-12-11.4 16.3-2z" fill="#60321E" stroke="#60321E" stroke-width="9" stroke-linejoin="round"/><path d="M32 7l7.2 15.1 16.3 2-12 11.4 3.1 16.4L32 43.6 17.4 51.9l3.1-16.4-12-11.4 16.3-2z" fill="#EAB510" stroke="#EAB510" stroke-width="6" stroke-linejoin="round"/><path d="M25 25l5.5-8" stroke="#fff3b8" stroke-width="3.5" stroke-linecap="round" fill="none" opacity=".85"/></svg>';
const HEADSET_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-3.5a2 2 0 0 1-1.7-1l-.9-1.5a1.6 1.6 0 0 0-2.8 0l-.9 1.5a2 2 0 0 1-1.7 1H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z"/><path d="M2 11.5h-.5M22 11.5h.5"/></svg>';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Local placeholder cover (an open book in the brand colours). Built with DOM calls, no innerHTML. */
export function placeholderCover(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Story cover');
  const add = (tag: string, attrs: Record<string, string>) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    svg.appendChild(n);
  };
  add('rect', { width: '120', height: '120', fill: '#fdf3d0' });
  add('circle', { cx: '96', cy: '26', r: '12', fill: '#eab510' });
  add('path', { d: 'M0 96 Q30 80 60 94 T120 90 V120 H0Z', fill: '#f4c9bf' });
  add('rect', { x: '26', y: '34', width: '68', height: '54', rx: '6', fill: '#d4381c' });
  add('rect', { x: '32', y: '40', width: '56', height: '42', rx: '3', fill: '#fff' });
  add('path', { d: 'M60 40 V82', stroke: '#d4381c', 'stroke-width': '2' });
  add('path', { d: 'M38 52h16M38 60h16M38 68h12M66 52h16M66 60h16M66 68h12', stroke: '#eab510', 'stroke-width': '3', 'stroke-linecap': 'round', fill: 'none' });
  return svg;
}
/** All sentences of the package, so the card can show the whole story one sentence at a time. Cached per generation time. */
const stories = new Map<string, Promise<string[]>>();
function loadSentences(e: ExperienceListEntry): Promise<string[]> {
  const k = `${keyOf(e)}@${e.generatedAt ?? ''}`;
  let p = stories.get(k);
  if (!p) {
    p = fetch(`/api/experiences/${encodeURIComponent(e.bookId)}/${encodeURIComponent(e.pageId)}`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((pkg: unknown) => {
        const list = (pkg as { plan?: { sentences?: { text?: unknown }[] } } | undefined)?.plan?.sentences ?? [];
        return list.map((s) => (typeof s.text === 'string' ? s.text.trim() : '')).filter(Boolean);
      })
      .catch(() => []);
    stories.set(k, p);
  }
  return p;
}
/** Only a same-origin experience URL is used as an image source. */
const safeCover = (u: string | undefined): string | undefined => (u && u.startsWith('/api/experiences/') ? u : undefined);
export function startLobby(): void {
  document.title = 'Read2Reality';
  const style = el('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = el('div');
  root.id = 'wp-lobby';
  root.setAttribute('role', 'main');
  document.body.appendChild(root);
  const client = createExperienceClient();
  let lastSignature: string | undefined; // undefined until the first draw, so an empty list still shows the waiting card
  let cycle: ReturnType<typeof setInterval> | undefined;
  const render = async (entries: ExperienceListEntry[]): Promise<void> => {
    if (cycle) clearInterval(cycle);
    cycle = undefined;
    const latest = sortNewestFirst(entries)[0];
    const sentences = latest ? await loadSentences(latest) : [];
    const wrap = el('div', 'wrap');
    const head = el('div', 'head');
    const brand = el('h1', 'brand', 'Read');
    brand.setAttribute('aria-label', 'Read2Reality');
    brand.append(el('span', 'two', '2'), 'Reality');
    head.append(brand, el('p', 'sub', 'Your stories, brought to life and ready to explore!'));
    wrap.appendChild(head);
    if (!latest) {
      const wait = el('div', 'wait');
      wait.append(el('div', 'big-t pulse', 'Waiting for your story…'), el('div', 'small', 'Make a story in the companion app on your phone. It will appear here by itself.'));
      wrap.appendChild(wait);
    } else {
      const title = latest.title?.trim() || FALLBACK_TITLE;
      const card = el('section', 'card');
      const cover = el('div', 'cover');
      const url = safeCover(latest.coverUrl);
      const showPlaceholder = () => cover.replaceChildren(placeholderCover());
      if (url) {
        const img = el('img');
        img.alt = `Cover of ${title}`;
        img.decoding = 'async';
        img.addEventListener('error', showPlaceholder);
        img.src = url;
        cover.appendChild(img);
      } else showPlaceholder();
      const info = el('div', 'info');
      info.appendChild(el('h2', 'title', title));
      if (sentences.length > 0) {
        // All sentences share one grid cell, so the pill is as tall as the longest one and never resizes.
        const pill = el('div', 'pill');
        pill.setAttribute('aria-live', 'off');
        const spans = sentences.map((t) => el('span', undefined, t));
        pill.append(...spans);
        let current = 0;
        const show = (i: number) => {
          current = i;
          spans.forEach((s, j) => s.classList.toggle('on', j === i));
          pill.style.backgroundColor = PILL_COLORS[i % PILL_COLORS.length] ?? PILL_COLORS[0]!;
        };
        const start = () => {
          if (cycle) clearInterval(cycle);
          cycle = sentences.length > 1 ? setInterval(() => show((current + 1) % sentences.length), SENTENCE_MS) : undefined;
        };
        show(0);
        start();
        info.append(pill);
      }
      const open = el('button', 'big');
      open.type = 'button';
      open.insertAdjacentHTML('afterbegin', HEADSET_SVG);
      open.append(el('span', undefined, 'Step inside your story'));
      open.addEventListener('click', () => location.assign(storyUrl(latest)));
      info.append(open);
      card.append(cover, info);
      card.insertAdjacentHTML('beforeend', STAR_SVG);
      wrap.append(card, el('p', 'note', 'Step inside your story, then tap Enter VR to begin.'));
    }
    root.replaceChildren(wrap);
  };
  const tick = async (): Promise<void> => {
    let entries: ExperienceListEntry[];
    try {
      entries = await client.list();
    } catch {
      entries = []; // server not reachable yet: stay calm and keep waiting
    }
    const latest = sortNewestFirst(entries)[0];
    // Only what the card shows decides a redraw, so polling never restarts the sentence cycle.
    const signature = latest ? `${keyOf(latest)}@${latest.generatedAt ?? ''}|${latest.title ?? ''}|${latest.coverUrl ?? ''}` : '';
    if (signature === lastSignature) return;
    lastSignature = signature;
    await render(entries);
  };
  const loop = (): void => {
    void tick().finally(() => setTimeout(loop, POLL_MS));
  };
  loop();
}
