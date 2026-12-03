import { useEffect, useState } from 'react';
import { MESHY_CREDITS_PER_ASSET } from '@wonderpages/shared';
import type { ApprovalRequest, CostReport, JobSnapshot } from '../api/types';
import { Banner, Button, Card } from '../ui/components';
import './generate.css';

const n = (v: number) => v.toLocaleString();
type Caps = Pick<ApprovalRequest, 'maxMeshyCredits' | 'maxElevenLabsCharacters' | 'maxSounds'>;

function CapSlider({ label, hint, value, max, step, estimate, unit, onChange, disabled }: {
  label: string; hint: string; value: number; max: number; step: number; estimate: number; unit: string; onChange: (v: number) => void; disabled: boolean;
}) {
  const below = value < estimate;
  return (
    <div className="field">
      <label>{label}: <strong>{n(value)} {unit}</strong> <span className="muted small">(estimate {n(estimate)}, limit {n(max)})</span></label>
      {max > 0 ? (
        <input type="range" min={0} max={max} step={step} value={value} disabled={disabled} aria-label={label}
          onChange={(e) => onChange(Math.min(max, Math.max(0, Number(e.target.value))))} />
      ) : <p className="muted small">Nothing to spend here.</p>}
      <div className="hint">{hint}</div>
      {below && <Banner tone="warn">This cap is below the estimate, so part of the experience will be skipped.</Banner>}
    </div>
  );
}

/** Cost report card, adjustable caps (down only) and the approve/cancel actions. */
export function CostApproval({ job, busy, error, onApprove, onCancel, onDirect }: {
  job: JobSnapshot; busy: boolean; error?: string | undefined;
  onApprove: (body: ApprovalRequest) => void; onCancel: () => void; onDirect: () => void;
}) {
  const r: CostReport | undefined = job.costReport;
  const [caps, setCaps] = useState<Caps>({ maxMeshyCredits: 0, maxElevenLabsCharacters: 0, maxSounds: 0 });
  const [coverOn, setCoverOn] = useState(true);
  // A new report (or a re-minted nonce after a refusal) resets the caps to the server's suggestion.
  useEffect(() => {
    if (r) setCaps({ maxMeshyCredits: r.suggestedCaps.maxMeshyCredits, maxElevenLabsCharacters: r.suggestedCaps.maxElevenLabsCharacters, maxSounds: r.suggestedCaps.maxSounds });
  }, [r?.generatedAt, job.approvalNonce]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!r || !job.approvalNonce) return <Banner tone="info">Preparing the cost estimate…</Banner>;
  const t = r.totals, conv = !!job.features.conversations;
  const f = job.features;
  const feature = (on: boolean | undefined, name: string) => <li key={name}>{name}: <strong>{on ? 'on' : 'off'}</strong></li>;
  return (
    <Card className="stack fade-in">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Review the cost</h2>
        <span className="gen-mode">{job.mode === 'crew' ? 'Crew mode' : 'Direct mode'}</span>
      </div>
      {job.mode === 'crew' ? (
        <p className="muted small">
          Crew mode uses a team of AI agents to plan and make your experience. If the team stalls you can switch to Direct mode, which runs the same steps without agents.{' '}
          <button type="button" className="gen-link" disabled={busy} onClick={onDirect}>Use Direct mode instead</button>
        </p>
      ) : <p className="muted small">Direct mode runs the steps without Crew agents.</p>}

      {job.retryReason === 'approvals-revoked' && (
        <Banner tone="info">{job.retryNote ?? 'Approvals were switched off after the last run. Review what is left and approve to resume. Finished work is kept.'}</Banner>
      )}

      <table className="gen-table" aria-label="Estimated cost">
        <tbody>
          <tr><td>New 3D models (Meshy)<br /><span className="muted small">{t.newMeshyAssets} × {t.meshyCreditsPerAsset || MESHY_CREDITS_PER_ASSET} credits</span></td><td>{n(t.meshyCredits)} credits</td></tr>
          {!!t.resumingAssets && <tr><td>Models already in progress<br /><span className="muted small">Picked up where they stopped, never started twice</span></td><td>{t.resumingAssets} · already paid for</td></tr>}
          <tr><td>Reused 3D models<br /><span className="muted small">Already made for this book</span></td><td>{t.reusedAssets} · free</td></tr>
          <tr><td>Simple shapes and letters<br /><span className="muted small">Built in the headset</span></td><td>{t.proceduralAssets} · free</td></tr>
          <tr><td>New sound effects</td><td>{t.newSounds}</td></tr>
          <tr><td>Read Aloud narration</td><td>{n(t.narrationCharacters)} characters</td></tr>
          {conv && <tr><td>Character greetings<br /><span className="muted small">Talk to the Story</span></td><td>{n(t.greetingCharacters)} characters</td></tr>}
          {conv && <tr><td>Conversation allowance<br /><span className="muted small">Reserved for spoken answers</span></td><td>{n(t.conversationRuntimeAllowance)} characters</td></tr>}
          {r.cover && (
            <tr><td>Cover image (Gemini)<br /><span className="muted small">{r.cover.status === 'new' ? 'One picture for your story, made after approval. If it fails, a placeholder is used.' : 'Already made for this story'}</span></td><td>{r.cover.status === 'new' && coverOn ? `about $${r.cover.estUsd.toFixed(2)}` : r.cover.status === 'new' ? 'skipped' : 'free'}</td></tr>
          )}
          <tr className="total"><td>Estimated total</td><td>{n(t.meshyCredits)} Meshy credits<br />{n(t.elevenLabsCredits)} voice credits{r.cover?.status === 'new' && coverOn && <><br />about ${r.cover.estUsd.toFixed(2)} cover image</>}</td></tr>
          <tr><td>Estimated time</td><td>about {r.estimatedMinutes} min</td></tr>
        </tbody>
      </table>
      <p className="muted small">Meshy makes the 3D models; ElevenLabs makes the voices and sounds. Anything reused costs nothing. {r.note}</p>
      {r.warnings?.map((w) => <Banner key={w} tone="warn">{w}</Banner>)}

      <div className="stack gen-caps">
        <h3 style={{ margin: 0 }}>Spending limits</h3>
        <p className="muted small">You can lower these limits, not raise them. Generation stops at the limit.</p>
        <CapSlider label="3D model credits" unit="credits" hint="Each new model uses 30 credits." value={caps.maxMeshyCredits} max={r.suggestedCaps.maxMeshyCredits} step={MESHY_CREDITS_PER_ASSET}
          estimate={t.meshyCredits} disabled={busy} onChange={(v) => setCaps((c) => ({ ...c, maxMeshyCredits: v }))} />
        <CapSlider label="Narration characters" unit="characters" hint="Text sent to the narrator's voice." value={caps.maxElevenLabsCharacters} max={r.suggestedCaps.maxElevenLabsCharacters} step={50}
          estimate={t.narrationCharacters} disabled={busy} onChange={(v) => setCaps((c) => ({ ...c, maxElevenLabsCharacters: v }))} />
        <CapSlider label="Sound effects" unit="sounds" hint="How many new sound effects may be made." value={caps.maxSounds} max={r.suggestedCaps.maxSounds} step={1}
          estimate={t.newSounds} disabled={busy} onChange={(v) => setCaps((c) => ({ ...c, maxSounds: v }))} />
      </div>

      {r.cover?.status === 'new' && (
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" checked={coverOn} disabled={busy} onChange={(e) => setCoverOn(e.target.checked)} />
          <span>Create a cover image (about ${r.cover.estUsd.toFixed(2)})</span>
        </label>
      )}
      <div className="stack">
        <h3 style={{ margin: 0 }}>Included</h3>
        <ul className="small" style={{ margin: 0, paddingLeft: 20 }}>
          {feature(f.narration, 'Read Aloud narration')}
          {feature(f.discoveries, 'Word discoveries')}
          {feature(f.activities, 'Vocabulary activities')}
          {feature(conv, 'Talk to the Story')}
        </ul>
        {conv
          ? <p className="muted small">Talk to the Story is on, and you chose it. Approving also pays for greeting voices and up to {n(t.conversationRuntimeAllowance)} characters of spoken answers.</p>
          : <p className="muted small">Talk to the Story is off, so no conversation spending is included.</p>}
      </div>

      {error && <Banner tone="error">{error}</Banner>}
      <div className="gen-actions">
        <Button disabled={busy} onClick={() => onApprove({ nonce: job.approvalNonce!, ...caps, conversations: conv, ...(r.cover?.status === 'new' && coverOn ? { cover: true } : {}) })}>{busy ? 'Working…' : 'Approve & generate'}</Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </Card>
  );
}
