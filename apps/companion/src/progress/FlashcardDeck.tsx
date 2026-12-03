import { useEffect, useState } from 'react';
import { AudioPreview, ModelPreview } from '../ready/Previews';
import { Banner, Button, Card } from '../ui/components';
import { SKILL_LABELS } from './grouping';
import type { Flashcard } from './flashcards';
function Answer({ card }: { card: Flashcard }) {
  const a = card.answer;
  if (a.kind === 'letters') {
    return <div className="pg-tiles" aria-label={a.letters.join(' ')}>{a.letters.map((l, i) => <span key={i} className="pg-tile">{l}</span>)}</div>;
  }
  if (a.kind === 'color') return <div className="row"><span className="pg-swatch" style={{ background: a.name }} aria-hidden="true" /><b className="pg-big">{a.name}</b></div>;
  if (a.kind === 'relation') return <b className="pg-big">{card.label} {a.text}</b>;
  return <b className="pg-big">{a.text}</b>;
}
function Models({ card }: { card: Flashcard }) {
  if (card.media.models.length === 0 && card.cue) return null; // text-only front: the sentence cue is shown instead
  if (card.media.models.length === 0) return <div className="rd-thumb"><b className="pg-big">{card.label}</b><span className="small muted">No picture for this word</span></div>;
  return (
    <div className="pg-models">
      {card.media.models.map((m, i) => (
        <div key={i}><ModelPreview model={m.model} label={m.label} /><p className="small muted pg-cap">{m.label}</p></div>
      ))}
    </div>
  );
}
/** Parent-led study aid for Needs Practice rows. Practising here never changes the recorded status. */
export function Flashcards({ cards, onDone }: { cards: Flashcard[]; onDone: () => void }) {
  const [i, setI] = useState(0);
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(false), [i]);
  const card = cards[i];
  if (!card) return <Card className="stack"><p>Nothing to practise right now.</p><Button onClick={onDone}>Done</Button></Card>;
  const front = card.media.modelsOnFront;
  return (
    <div className="stack fade-in">
      <Banner tone="info">
        A study aid to use together. Practising here does not change the recorded status; only activities on the Quest do.
      </Banner>
      <Card key={i} className="stack pg-card">
        <p className="small muted">{SKILL_LABELS[card.skill]} · card {i + 1} of {cards.length}</p>
        <h2>{card.prompt}</h2>
        {card.cue && <p className="pg-cue" aria-label="Sentence with the missing word">{card.cue}</p>}
        {front && <Models card={card} />}
        {card.skill === 'auditory-semantic' && (
          card.media.sound?.audio
            ? <div><AudioPreview audio={card.media.sound.audio} label="Play the sound" /></div>
            : <p className="muted">No sound effect for this word</p>
        )}
        {shown ? (
          <div className="pg-answer" aria-live="polite">
            <p className="small muted">Answer</p>
            <Answer card={card} />
            {!front && <Models card={card} />}
          </div>
        ) : (
          <div><Button variant="secondary" onClick={() => setShown(true)}>Show answer</Button></div>
        )}
      </Card>
      <div className="row between">
        <Button variant="ghost" onClick={() => setI(i - 1)} disabled={i === 0}>Previous</Button>
        {i < cards.length - 1 ? <Button onClick={() => setI(i + 1)}>Next</Button> : <Button onClick={onDone}>Done</Button>}
      </div>
    </div>
  );
}
