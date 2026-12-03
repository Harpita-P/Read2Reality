// CostReport for the Plan_Phase: what the Generate_Phase would spend, computed from the plan and the
// ledger with the same logic the plan-* commands use (reused = succeeded with an intact cache file).
// Pure: it reads, calls no provider and writes nothing except `writeCostReport`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APPROVAL_SAFETY_MARGIN,
  CONVERSATION_CONFIG,
  MESHY_CREDITS_PER_ASSET,
  MINUTES_PER_ASSET_PAIR,
  creditsPerCharacter,
  type CostReport,
  type CostRequirement,
  type JobFeatures,
  type RequirementInputs,
} from '@wonderpages/shared';
import { conversationPlanned, readPersonas } from './conversationRequirements';
import { planFeatures } from './features';
import { decide, totals, type Ledger } from './ledger';
import { pageNarration } from './narration';
import { pagePronunciations } from './pronunciation';
import { readPlan } from './page';
import type { Paths } from './paths';
import { requirementId, requirementsFromPlan, type PlannedRequirement } from './requirements';
import { defaultRunConfig, effectiveConcurrency, readRunConfig } from './runConfig';
import { cachedFileOk } from './steps';
import { estimateCover } from './cover';

export const costReportFile = (paths: Paths, pageId: string): string => join(paths.book, `cost-report-${pageId}.json`);

export const CUMULATIVE_NOTE =
  'Budgets in run.json are cumulative for the book: the ledger counts everything already spent. Approval writes (already spent + your cap), so a cap limits only the new spend of this run.';

/** Every requirement the Generate_Phase may run for this page, with conversation lines included before approval. */
function plannedRequirements(paths: Paths, bookId: string, pageId: string, features: JobFeatures): PlannedRequirement[] {
  const plan = readPlan(paths, pageId);
  const base = requirementsFromPlan(bookId, plan).generated;
  const n = features.narration ? pageNarration(paths, bookId, pageId, plan) : undefined;
  const stored = features.conversations ? readPersonas(paths, pageId) : undefined;
  const conv = stored ? conversationPlanned(bookId, stored.personas) : [];
  // Touch-to-hear name clips are narrator speech: planned (and priced) whenever the page has Read Aloud.
  const pron = features.narration ? pagePronunciations(paths, bookId, pageId, plan) : undefined;
  return [...base, ...(n ? n.generated : []), ...(pron ? pron.generated : []), ...conv];
}

export function buildCostReport(paths: Paths, pageId: string, ledger: Ledger, warnings: string[] = [], now: Date = new Date()): CostReport {
  const bookId = ledger.bookId;
  const features: JobFeatures = (({ voices: _v, ...f }) => f)(planFeatures(paths, pageId));
  const plan = readPlan(paths, pageId);
  const l = ledger.read();
  const requirements: CostRequirement[] = [];
  const cfg = (() => {
    try {
      return readRunConfig(paths, bookId);
    } catch {
      return defaultRunConfig(bookId);
    }
  })();
  const notes = [...warnings];
  let resumingAssets = 0;
  let newAssets = 0;
  let reusedAssets = 0;
  let newSounds = 0;
  let narrationChars = 0;
  let pronunciationChars = 0;
  let greetingChars = 0;
  let credits = 0;

  for (const r of plannedRequirements(paths, bookId, pageId, features)) {
    const e = l.entries[r.key];
    const reused = !!e && e.status === 'succeeded' && cachedFileOk(e);
    const role: CostRequirement['role'] = r.role ?? 'story';
    const inputs: RequirementInputs = r.inputs;
    const label = requirementId(inputs);
    // Entries already in flight resume (their cost is already reserved in `alreadySpent`); uncertain or exhausted
    // ones are not priced because the steps will not run them without a person.
    const d = e && !reused ? decide(e, cfg.budget, cachedFileOk) : undefined;
    const blocked = d?.action === 'blocked' && (d.code === 'AMBIGUOUS' || d.code === 'ATTEMPTS_EXHAUSTED') ? d : undefined;
    const resume = d?.action === 'resume' || d?.action === 'recover';
    if (blocked) {
      notes.push(blocked.code === 'AMBIGUOUS' ? `${label}: the submission outcome is unknown; reconcile it before it can run again.` : `${label}: ${blocked.message} It will not run again.`);
      requirements.push({ key: r.key, kind: inputs.kind, role, label, status: 'skipped', estCredits: 0, estChars: 0 });
      continue;
    }
    if (resume && e) {
      // Only the phase still to be submitted adds cost: a finished preview leaves the refine, a submitted refine leaves nothing.
      const left = inputs.kind !== 'asset' ? 0 : e.providerTaskIds.refine ? 0 : e.providerTaskIds.preview ? cfg.meshy.estimatedRefineCredits : cfg.meshy.estimatedPreviewCredits + cfg.meshy.estimatedRefineCredits;
      if (inputs.kind === 'asset') resumingAssets++;
      requirements.push({ key: r.key, kind: inputs.kind, role, label, status: 'resume', estCredits: left, estChars: 0 });
      continue;
    }
    if (inputs.kind === 'asset') {
      if (reused) reusedAssets++;
      else newAssets++;
      requirements.push({ key: r.key, kind: 'asset', role, label, status: reused ? 'reused' : 'new', estCredits: reused ? 0 : MESHY_CREDITS_PER_ASSET, estChars: 0 });
    } else if (inputs.kind === 'sound') {
      if (!reused) newSounds++;
      requirements.push({ key: r.key, kind: 'sound', role, label, status: reused ? 'reused' : 'new', estCredits: 0, estChars: 0 });
    } else {
      const chars = reused ? 0 : inputs.text.length;
      const c = chars * creditsPerCharacter(inputs.modelId);
      if (r.role === 'greeting' || r.role === 'fallback') greetingChars += chars;
      else if (inputs.pronunciation) pronunciationChars += chars;
      else narrationChars += chars;
      credits += c;
      requirements.push({ key: r.key, kind: 'narration', role, label, status: reused ? 'reused' : 'new', estCredits: c, estChars: chars });
    }
  }
  // Procedural entries have no key and cost nothing: the runtime builds them from the plan.
  const procedural = [
    ...plan.assetRequirements.filter((a) => a.source.kind === 'procedural').map((a) => ({ id: a.assetId, role: 'story' as const })),
    ...(plan.discoveryEntities ?? []).filter((d) => d.source.kind === 'procedural').map((d) => ({ id: d.assetId, role: 'discovery' as const })),
  ];
  for (const p of procedural) requirements.push({ key: '', kind: 'asset', role: p.role, label: p.id, status: 'procedural', estCredits: 0, estChars: 0 });

  const t = totals(l);
  const alreadySpent = {
    meshyCredits: t.meshySpent + t.meshyReserved,
    sounds: t.soundsSpent + t.soundsReserved,
    narrationCharacters: t.narrationSpent + t.narrationReserved,
    conversationCharacters: t.conversationSpent + t.conversationReserved,
  };
  const meshyCredits = newAssets * MESHY_CREDITS_PER_ASSET;
  const hasPersonas = features.conversations && requirements.some((r) => r.role === 'greeting');
  const allowance = hasPersonas ? CONVERSATION_CONFIG.defaultBudgets.maxConversationTtsCharacters : 0;
  const cover = estimateCover(paths, pageId);
  const cap = effectiveConcurrency(paths, bookId);
  const rounds = Math.ceil((newAssets + resumingAssets) / cap); // one Meshy asset per worker at a time

  return {
    schemaVersion: 'cost-report.v1',
    bookId,
    pageId,
    generatedAt: now.toISOString(),
    features,
    requirements,
    totals: {
      newMeshyAssets: newAssets,
      reusedAssets,
      proceduralAssets: procedural.length,
      ...(resumingAssets > 0 ? { resumingAssets } : {}),
      meshyCreditsPerAsset: MESHY_CREDITS_PER_ASSET,
      meshyCredits,
      newSounds,
      narrationCharacters: narrationChars,
      ...(pronunciationChars > 0 ? { pronunciationCharacters: pronunciationChars } : {}),
      greetingCharacters: greetingChars,
      elevenLabsCredits: credits,
      conversationRuntimeAllowance: allowance,
    },
    estimatedMinutes: rounds * MINUTES_PER_ASSET_PAIR + (newSounds + narrationChars + pronunciationChars + greetingChars > 0 ? 1 : 0),
    alreadySpent,
    ...(cover ? { cover } : {}),
    suggestedCaps: { maxMeshyCredits: meshyCredits, maxElevenLabsCharacters: narrationChars + pronunciationChars, maxSounds: newSounds, conversationCharacters: hasPersonas ? greetingChars + allowance : 0 },
    note: CUMULATIVE_NOTE,
    ...(notes.length > 0 ? { warnings: notes } : {}),
  };
}

export function writeCostReport(paths: Paths, pageId: string, report: CostReport): string {
  const f = costReportFile(paths, pageId);
  mkdirSync(paths.book, { recursive: true });
  writeFileSync(f, JSON.stringify(report, null, 2) + '\n');
  return f;
}

export interface ClampedCaps {
  /** New spend allowed for this run, per provider. */
  newSpend: { meshyCredits: number; narrationCharacters: number; sounds: number; conversationCharacters: number };
  /** Cumulative values to write to run.json (alreadySpent + newSpend). */
  budget: { maxMeshyCredits: number; maxNarrationCharacters: number; maxSounds: number; maxConversationTtsCharacters: number };
}

const clamp = (requested: number, estimate: number, hard: number): number => {
  const ceiling = Math.min(hard, Math.ceil(estimate * APPROVAL_SAFETY_MARGIN));
  return Math.max(0, Math.min(Math.floor(requested), ceiling));
};

/**
 * The parent may lower a cap but not exceed estimate x margin (or the hard maximum): the request is clamped.
 * Conversation spend is not requested numerically: when approved it is the suggested allowance of the report.
 */
export function clampApprovalCaps(report: CostReport, req: { maxMeshyCredits: number; maxElevenLabsCharacters: number; maxSounds: number; conversations: boolean }, hard: { meshyCredits: number; elevenLabsCharacters: number; sounds: number }): ClampedCaps {
  const meshy = clamp(req.maxMeshyCredits, report.suggestedCaps.maxMeshyCredits, hard.meshyCredits);
  const chars = clamp(req.maxElevenLabsCharacters, report.suggestedCaps.maxElevenLabsCharacters, hard.elevenLabsCharacters);
  const sounds = clamp(req.maxSounds, report.suggestedCaps.maxSounds, hard.sounds);
  const conv = req.conversations ? report.suggestedCaps.conversationCharacters : 0;
  const a = report.alreadySpent;
  return {
    newSpend: { meshyCredits: meshy, narrationCharacters: chars, sounds, conversationCharacters: conv },
    budget: {
      maxMeshyCredits: a.meshyCredits + meshy,
      maxNarrationCharacters: a.narrationCharacters + chars,
      maxSounds: a.sounds + sounds,
      maxConversationTtsCharacters: a.conversationCharacters + conv,
    },
  };
}
