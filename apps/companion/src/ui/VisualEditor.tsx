import { VISUAL_CONTEXT_LIMITS, type VisualKind } from '@wonderpages/shared';
import { newId, type VisualDraft } from '../state/JobContext';
import { Button, Field, Toggle } from './components';
import { PlusIcon, TrashIcon } from './icons';

const MAX_LIST = 6;
const csv = (v: string[] | undefined) => (v ?? []).join(', ');
const parseCsv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean).slice(0, MAX_LIST).map((x) => x.slice(0, 60));

export const emptyVisual = (): VisualDraft => ({
  id: newId(), subject: '', kind: 'character', attributes: {}, source: 'parent', confirmed: true,
});

/** Editable picture notes. `compact` hides the confirmed toggle (Start screen), where all entries are the parent's own. */
export function VisualEditor({ items, onChange, compact }: { items: VisualDraft[]; onChange: (v: VisualDraft[]) => void; compact?: boolean }) {
  const set = (id: string, patch: Partial<VisualDraft>) => onChange(items.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  const setAttr = (id: string, patch: Partial<VisualDraft['attributes']>) =>
    onChange(items.map((v) => (v.id === id ? { ...v, attributes: { ...v.attributes, ...patch } } : v)));
  const full = items.length >= VISUAL_CONTEXT_LIMITS.maxEntries;
  return (
    <div className="stack">
      {items.map((v, i) => (
        <div key={v.id} className="card soft stack" role="group" aria-label={`Picture note ${i + 1}`}>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div className="grow" style={{ minWidth: 160 }}>
              <Field label="Who or what">
                {(id) => <input id={id} className="input" value={v.subject} maxLength={80} placeholder="e.g. the little fox" onChange={(e) => set(v.id, { subject: e.target.value })} />}
              </Field>
            </div>
            <div style={{ minWidth: 150 }}>
              <Field label="Kind">
                {(id) => (
                  <select id={id} className="select" value={v.kind} onChange={(e) => set(v.id, { kind: e.target.value as VisualKind })}>
                    <option value="character">Character</option>
                    <option value="object">Object</option>
                    <option value="environment">Place</option>
                  </select>
                )}
              </Field>
            </div>
            <Button variant="danger" small icon aria-label={`Delete picture note ${v.subject || i + 1}`} onClick={() => onChange(items.filter((x) => x.id !== v.id))}><TrashIcon /></Button>
          </div>
          <div className="row">
            <div className="grow" style={{ minWidth: 150 }}>
              <Field label="Colours">
                {(id) => <input id={id} className="input" defaultValue={csv(v.attributes.colors)} placeholder="red, white" onBlur={(e) => setAttr(v.id, { colors: parseCsv(e.target.value) })} />}
              </Field>
            </div>
            <div className="grow" style={{ minWidth: 120 }}>
              <Field label="Size">
                {(id) => <input id={id} className="input" value={v.attributes.size ?? ''} maxLength={60} placeholder="tiny" onChange={(e) => setAttr(v.id, { size: e.target.value })} />}
              </Field>
            </div>
          </div>
          <Field label="Other features">
            {(id) => <input id={id} className="input" defaultValue={csv(v.attributes.features)} placeholder="fluffy tail, striped" onBlur={(e) => setAttr(v.id, { features: parseCsv(e.target.value) })} />}
          </Field>
          {!compact && (
            <Toggle
              checked={v.confirmed}
              onChange={(c) => set(v.id, { confirmed: c })}
              title="Confirmed"
              description="Confirmed colours can be used in Color & Paint. Leave this off if you're not sure the colours are right."
            />
          )}
          {v.source === 'illustration' && <div className="hint">Suggested from the picture on your page.</div>}
        </div>
      ))}
      <div>
        <Button variant="secondary" small disabled={full} onClick={() => onChange([...items, emptyVisual()])}><PlusIcon /> Add a picture note</Button>
        {full && <span className="hint" style={{ marginLeft: 12 }}>That's the most we can use ({VISUAL_CONTEXT_LIMITS.maxEntries}).</span>}
      </div>
    </div>
  );
}

/** Drops blank rows and strips the local id. */
export function toEntries(items: VisualDraft[]) {
  return items
    .filter((v) => v.subject.trim())
    .map(({ id: _id, ...e }) => ({
      ...e,
      subject: e.subject.trim().slice(0, 80),
      attributes: {
        ...(e.attributes.colors?.length ? { colors: e.attributes.colors } : {}),
        ...(e.attributes.size?.trim() ? { size: e.attributes.size.trim() } : {}),
        ...(e.attributes.features?.length ? { features: e.attributes.features } : {}),
      },
    }));
}
