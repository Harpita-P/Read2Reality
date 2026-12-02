// Quest Browser lobby: DOM only. It lists generated experiences and links to the existing
// `?book=&page=` flow. It never starts an XR session; the child or parent taps Enter XR afterwards.
import { createExperienceClient, type ExperienceListEntry } from '../experience/ExperienceClient';
import { sortNewestFirst } from './pick';

const POLL_MS = 3000;
const keyOf = (e: ExperienceListEntry): string => `${e.bookId}/${e.pageId}`;
const storyUrl = (e: ExperienceListEntry): string =>
  `/?book=${encodeURIComponent(e.bookId)}&page=${encodeURIComponent(e.pageId)}`;

const CSS = `
#wp-lobby{position:fixed;inset:0;overflow:auto;background:#fbf7f0;color:#2a2140;font-family:ui-rounded,'SF Pro Rounded',Nunito,system-ui,sans-serif;
  background-image:radial-gradient(900px 400px at 100% -10%,#e6defa 0%,transparent 60%),radial-gradient(700px 300px at -10% 0%,#fdf0d2 0%,transparent 55%);
  display:flex;justify-content:center;padding:32px 20px}
#wp-lobby *{box-sizing:border-box}
#wp-lobby .wrap{width:100%;max-width:760px;display:flex;flex-direction:column;gap:24px}
#wp-lobby h1{margin:0;font-size:2rem;color:#3b2a6b}
#wp-lobby .sub{margin:4px 0 0;color:#5d5476;font-size:1.1rem}
#wp-lobby .hero{background:#fff;border:1px solid #e3dcf0;border-radius:26px;padding:28px;box-shadow:0 4px 10px rgba(59,42,107,.1),0 14px 32px rgba(59,42,107,.12);display:flex;flex-direction:column;gap:14px}
#wp-lobby .badge{align-self:flex-start;background:#f2b84b;color:#4a2f00;font-weight:800;border-radius:999px;padding:4px 14px;font-size:.95rem}
#wp-lobby .badge.quiet{background:#dcf3f0;color:#176b63}
#wp-lobby .title{font-size:1.5rem;font-weight:800;line-height:1.3;margin:0}
#wp-lobby .ids{color:#5d5476;font-size:.95rem;margin:0}
#wp-lobby button.big{min-height:72px;border:0;border-radius:999px;background:#3b2a6b;color:#fff;font:inherit;font-size:1.5rem;font-weight:800;padding:0 32px;cursor:pointer}
#wp-lobby button.big:hover,#wp-lobby button.big:focus-visible{background:#4d3a8a;outline:3px solid #f2b84b;outline-offset:3px}
#wp-lobby h2{margin:0;font-size:1.2rem}
#wp-lobby ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
#wp-lobby li button{width:100%;min-height:64px;text-align:left;background:#fff;border:2px solid #e3dcf0;border-radius:18px;padding:10px 18px;font:inherit;color:inherit;cursor:pointer;display:flex;flex-direction:column;gap:2px}
#wp-lobby li button:hover,#wp-lobby li button:focus-visible{border-color:#3b2a6b;outline:none}
#wp-lobby li .t{font-weight:700;font-size:1.05rem}
#wp-lobby li .s{color:#5d5476;font-size:.9rem}
#wp-lobby .wait{background:#fff;border:2px dashed #b9a8ee;border-radius:26px;padding:40px 24px;text-align:center;display:flex;flex-direction:column;gap:8px}
#wp-lobby .wait .big-t{font-size:1.6rem;font-weight:800;color:#3b2a6b}
#wp-lobby .note{color:#5d5476;font-size:.9rem}
#wp-lobby .pulse{animation:wp-pulse 2.4s ease-in-out infinite}
@keyframes wp-pulse{50%{opacity:.55}}
@media (prefers-reduced-motion:reduce){#wp-lobby .pulse{animation:none}}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** First sentence of the package, so a parent can recognise the story. Cached per generation time. */
const summaries = new Map<string, Promise<string | undefined>>();
function loadSummary(e: ExperienceListEntry): Promise<string | undefined> {
  const k = `${keyOf(e)}@${e.generatedAt ?? ''}`;
  let p = summaries.get(k);
  if (!p) {
    p = fetch(`/api/experiences/${encodeURIComponent(e.bookId)}/${encodeURIComponent(e.pageId)}`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((pkg: unknown) => {
        const sentences = (pkg as { plan?: { sentences?: { text?: unknown }[] } } | undefined)?.plan?.sentences;
        const t = sentences?.[0]?.text;
        return typeof t === 'string' && t.trim() ? t.trim() : undefined;
      })
      .catch(() => undefined);
    summaries.set(k, p);
  }
  return p;
}

export function startLobby(): void {
  document.title = 'WonderPages XR';
  const style = el('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = el('div');
  root.id = 'wp-lobby';
  root.setAttribute('role', 'main');
  document.body.appendChild(root);

  const client = createExperienceClient();
  let known: Set<string> | undefined;
  const fresh = new Set<string>(); // appeared while the lobby was open
  let lastSignature = '';

  const render = async (entries: ExperienceListEntry[]): Promise<void> => {
    const sorted = sortNewestFirst(entries);
    const summariesFor = await Promise.all(sorted.map(loadSummary));
    const wrap = el('div', 'wrap');
    const head = el('div');
    head.append(el('h1', undefined, 'WonderPages XR'), el('p', 'sub', 'Your stories, ready to explore.'));
    wrap.appendChild(head);

    if (sorted.length === 0) {
      const wait = el('div', 'wait');
      wait.append(el('div', 'big-t pulse', 'Waiting for your story…'), el('div', 'note', 'Make a story in the companion app on your phone. It will appear here by itself.'));
      wrap.appendChild(wait);
    } else {
      const [newest, ...others] = sorted;
      const hero = el('section', 'hero');
      hero.append(el('span', fresh.has(keyOf(newest!)) ? 'badge' : 'badge quiet', fresh.has(keyOf(newest!)) ? 'NEW' : 'Latest story'));
      hero.append(el('p', 'title', summariesFor[0] ?? `${newest!.bookId} / ${newest!.pageId}`));
      hero.append(el('p', 'ids', `${newest!.bookId} / ${newest!.pageId}`));
      const open = el('button', 'big', 'Open your story');
      open.type = 'button';
      open.addEventListener('click', () => location.assign(storyUrl(newest!)));
      hero.append(open, el('p', 'note', 'Then tap Enter XR to step inside.'));
      wrap.appendChild(hero);

      if (others.length > 0) {
        const sec = el('section');
        sec.appendChild(el('h2', undefined, 'Other stories'));
        const list = el('ul');
        others.forEach((o, i) => {
          const li = el('li');
          const b = el('button');
          b.type = 'button';
          b.append(el('span', 't', `${fresh.has(keyOf(o)) ? 'NEW · ' : ''}${summariesFor[i + 1] ?? `${o.bookId} / ${o.pageId}`}`), el('span', 's', `${o.bookId} / ${o.pageId}`));
          b.addEventListener('click', () => location.assign(storyUrl(o)));
          li.appendChild(b);
          list.appendChild(li);
        });
        sec.appendChild(list);
        wrap.appendChild(sec);
      }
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
    const keys = new Set(entries.map(keyOf));
    if (known) for (const e of entries) if (!known.has(keyOf(e))) fresh.add(keyOf(e));
    known = keys;
    const signature = entries.map((e) => `${keyOf(e)}@${e.generatedAt ?? ''}|${fresh.has(keyOf(e))}`).sort().join(',');
    if (signature === lastSignature) return;
    lastSignature = signature;
    await render(entries);
  };

  const loop = (): void => {
    void tick().finally(() => setTimeout(loop, POLL_MS));
  };
  loop();
}
