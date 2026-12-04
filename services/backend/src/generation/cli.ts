// Command-line entry for generation, bundled to .generation/bin/generation.mjs (see
// scripts/generation/build.mjs). The `mcp` subcommand is the stdio MCP server that Crew agents
// launch; every other subcommand is run by a person. stdout carries JSON (or MCP frames).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createContext } from './context';
import { generationBin, installAgents } from './crew';
import { generateExperience } from './pipeline';
import { startMcpServer, type Role } from './mcpServer';
import { discoveryReportFile, formatDiscoveryReport, pageFiles, planDiscoveriesForPage, recompilePlan, recordStory, requirementSummaries } from './page';
import { assertId, bookPaths, GenerationError } from './paths';
import { formatNarrationReport, planNarrationForPage } from './narrationPage';
import { listVoices } from './elevenLabs';
import { rankVoices } from './voiceRanking';
import { formatPersonaReport, personaReportFile, planPersonasForPage } from './personas';
import { readConversationConfig, readRunConfig, revokeAllApprovals, setConversationApproval, setConversationEnabled, writeRunConfig } from './runConfig';
import { buildCostReport, writeCostReport } from './costReport';
import { assertGenerateApprovals } from './resume';
import { planPageDirect } from './planPhase';
import { Ledger } from './ledger';
import { writeBookTitle } from './bookMeta';
import { buildCoverPrompt, checkCoverModels, coverModels, COVER_PIXELS, estimateCover, hasGeminiKey, promptHash, runCoverStep } from './cover';
import { cleanCreativeDirection, coverEstimateUsd, COVER_ESTIMATE_USD } from '@wonderpages/shared';
import { updatePageFeatures } from './features';
import { coverQuietly } from './pipeline';
import { addPronunciationsToPackage, estimatePronunciations, formatPronunciationReport, runPronunciationStep } from './pronunciation';
import { DEFAULT_CONVERSATION_RUN_CONFIG } from '@wonderpages/shared';
import { reconcile } from './steps';
import { packageOnly, recoverPage } from './recover';
import { totals } from './ledger';
import { existsSync } from 'node:fs';

type Flags = Record<string, string | true>;

export function parseArgs(argv: string[]): { command: string | undefined; flags: Flags } {
  const [command, ...rest] = argv;
  const flags: Flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) throw new GenerationError('USAGE', `Unexpected argument "${a}".`);
    const name = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) flags[name] = true;
    else {
      flags[name] = next;
      i++;
    }
  }
  return { command, flags };
}

const str = (f: Flags, name: string): string => {
  const v = f[name];
  if (typeof v !== 'string') throw new GenerationError('USAGE', `Missing --${name} <value>.`);
  return v;
};
const num = (f: Flags, name: string): number | undefined => {
  const v = f[name];
  if (v === undefined) return undefined;
  const n = typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 0) throw new GenerationError('USAGE', `--${name} must be a non-negative number.`);
  return n;
};
const parseVoiceFor = (v: string): Record<string, string> => {
  const i = v.indexOf('=');
  if (i < 1 || i === v.length - 1) throw new GenerationError('USAGE', '--voice-for must look like <slug>=<voiceId>.');
  return { [assertId('entity', v.slice(0, i))]: v.slice(i + 1) };
};
/** `--direction-file <path>`: saves the parent's creative direction (sanitized) with the page before planning. */
const saveDirectionFile = (root: string, bookId: string, pageId: string, flags: Flags): void => {
  const f = flags['direction-file'];
  if (f === undefined) return;
  if (typeof f !== 'string') throw new GenerationError('USAGE', '--direction-file needs a path.');
  let text: string | undefined;
  try {
    text = cleanCreativeDirection(readFileSync(resolve(f), 'utf8'));
  } catch (e) {
    throw new GenerationError('USAGE', e instanceof Error ? e.message : 'Invalid direction file.');
  }
  updatePageFeatures(bookPaths(root, bookId), pageId, {}, undefined, text ?? '');
};
const out = (data: unknown) => process.stdout.write(JSON.stringify(data, null, 2) + '\n');

const USAGE = `usage: generation <command> [flags]
  mcp --root <dir> --role <conductor|asset|sound>   stdio MCP server (launched by Crew agents)
  install-agents [--dir <agents dir>]               write the user-level agent specs
  story --book <id> --page <id> --file <path>       record the page's story text
  budget --book <id> [--meshy-credits N] [--sounds N] [--attempts N] [--concurrency 1|2] [--kiro-credits N] [--narration-characters N]
         [--conversation-characters N] [--conversation-turns-session N] [--conversation-turns-character N]
  approve --book <id> [--meshy] [--elevenlabs] [--narration] [--conversation] [--cover] [--revoke]
         (--conversation approves only generation-time greeting and fallback speech; runtime talking needs 'conversation --enable', not this approval)
  recompile-plan --book <id> --page <id> (--intent <file> | --plan <file>) [--allow-new]
                                                    replace the page plan; fails if a requirement key is not succeeded
  plan-discoveries --book <id> --page <id> [--analysis <file>] [--dry-run]
                                                    add Word Discovery facts and visuals to a planned page (Kiro inference,
                                                    no paid step); prints the cost report
  plan-personas --book <id> --page <id> [--only <slug>] [--voice-for <slug>=<voiceId>] [--dry-run]
                                                    --voice-for swaps the voice of an already planned persona (no inference;
                                                    must be in the account list and differ from the narrator)
                                                    plan character personas, greetings and fallbacks (Kiro inference and the
                                                    free voice list, no paid step); prints and saves the persona cost report
  conversation --book <id> --page <id> (--enable | --disable)   (runtime on/off switch for a page; survives approval revocation)
                                                    parent switch for Talk to the Story on one page (writes run.json)
  plan-narration --book <id> --page <id> [--voice <id>] [--model <id>] [--speed 0.7-1.2]
                                                    add Read Aloud narration to a planned page (free dry report: cost in
                                                    characters and credits; nothing is generated)
  voices [--for narrator|character]                 list the ElevenLabs voices of this account (free); --for ranks them:
                                                    narrator = warm, expressive, clear, gentle female storybook voice;
                                                    character = generic expressive ranking (plan-personas ranks per character)
                                                    (a narrator voice must differ from every character voice)
  plan --book <id> --page <id> [--direction-file <path>]                   Direct-mode Plan_Phase: analysis, planning, discoveries, personas, narration plan and
                                                    the cost report (Kiro inference only, no paid step; needs every approval off)
  cost-report --book <id> --page <id>               recompute and save the cost report of a planned page (free)
  direct --book <id> --page <id> [--revoke-approvals-after]
                                                    run the pipeline in Direct_Mode
  crew --book <id> --page <id> [--phase plan|generate] [--timeout S] [--idle-grace S] [--kiro-budget N] [--direction-file <path>] [--revoke-approvals-after]
                                                    --phase plan: no-spend Plan_Phase, ends with the cost report;
                                                    --phase generate: requirements and packaging after approval
  recover --book <id> --page <id>                   re-download finished Meshy tasks whose GLB was rejected (free; never submits,
                                                    needs no approval), optimize oversize files locally, then rebuild the package
  package --book <id> --page <id>                   rebuild the experience package from the ledger (no Crew, no Kiro, no provider
                                                    spend; also re-downloads recoverable assets)
  cover --book <id> [--page <id>] [--title <text>] [--dry-run] [--check-model] [--force]
                                                    set the book title and create ONLY the Gemini cover of an existing page (no Crew, no
                                                    planning, no asset regeneration). --dry-run prints the prompt, model, size and estimated cost
                                                    with no network call. --check-model does a free GET of the model metadata (no generation).
                                                    Running it without --dry-run is the approval for that one image.
  pronunciations --book <id> [--page <id>] [--dry-run]
                                                    generate ONLY the missing touch-to-hear name clips of an existing page (narrator voice,
                                                    speed 0.8; cached, one clip per distinct name) and add the "pronunciations" field and the
                                                    clip files to its experience package; nothing else is regenerated or changed.
                                                    --dry-run lists the entities, clips, characters and estimated credits with no network call.
                                                    Running it without --dry-run is the approval for exactly those characters.
  status --book <id> [--page <id>]
  reconcile --book <id> --key <key> (--adopt-preview <id> | --adopt-refine <id> | --mark-failed)
common: --root <dir> (default: current directory)`;

export async function main(argv: string[]): Promise<number> {
  const { command, flags } = parseArgs(argv);
  const root = resolve(typeof flags.root === 'string' ? flags.root : process.cwd());
  const book = () => assertId('book', str(flags, 'book'));
  const page = () => assertId('page', str(flags, 'page'));

  switch (command) {
    case 'mcp': {
      const role = str(flags, 'role');
      if (role !== 'conductor' && role !== 'asset' && role !== 'sound') throw new GenerationError('USAGE', '--role must be conductor, asset or sound.');
      await startMcpServer(root, role as Role);
      return -1; // keep serving until stdin closes
    }
    case 'install-agents': {
      const files = installAgents({ root, node: process.execPath, bin: generationBin(root), ...(typeof flags.dir === 'string' ? { agentsDir: resolve(flags.dir) } : {}) });
      out({ ok: true, installed: files });
      return 0;
    }
    case 'story': {
      const paths = bookPaths(root, book());
      recordStory(paths, page(), readFileSync(resolve(str(flags, 'file')), 'utf8'));
      out({ ok: true, story: pageFiles(paths, page()).story });
      return 0;
    }
    case 'budget':
    case 'approve': {
      const paths = bookPaths(root, book());
      const c = readRunConfig(paths, book());
      if (command === 'budget') {
        const m = num(flags, 'meshy-credits');
        const s = num(flags, 'sounds');
        const a = num(flags, 'attempts');
        const k = num(flags, 'concurrency');
        const kc = num(flags, 'kiro-credits');
        const nc = num(flags, 'narration-characters');
        if (nc !== undefined) c.budget.maxNarrationCharacters = nc;
        const cc = num(flags, 'conversation-characters');
        const cs = num(flags, 'conversation-turns-session');
        const ct = num(flags, 'conversation-turns-character');
        if (cc !== undefined || cs !== undefined || ct !== undefined) {
          c.conversation = { ...DEFAULT_CONVERSATION_RUN_CONFIG, ...(c.conversation ?? {}) };
          if (cc !== undefined) c.conversation.maxConversationTtsCharacters = cc;
          if (cs !== undefined) c.conversation.maxConversationTurnsPerSession = cs;
          if (ct !== undefined) c.conversation.maxConversationTurnsPerCharacter = ct;
        }
        if (kc !== undefined) c.budget.maxKiroCredits = kc;
        if (m !== undefined) c.budget.maxMeshyCredits = m;
        if (s !== undefined) c.budget.maxSounds = s;
        if (a !== undefined) c.budget.maxAttemptsPerRequirement = a;
        if (k !== undefined) c.budget.maxConcurrency = k as 1 | 2;
      } else {
        const on = flags.revoke !== true;
        if (flags.meshy === true) c.approvals.meshy = on;
        if (flags.elevenlabs === true) c.approvals.elevenlabs = on;
        if (flags.narration === true) c.approvals.narration = on;
        if (flags.conversation === true) setConversationApproval(c, on);
        if (flags.cover === true) {
          c.approvals.cover = on;
          if (on) c.budget.maxCoverUsd = COVER_ESTIMATE_USD;
        }
      }
      readRunConfigCheck(c);
      writeRunConfig(paths, c);
      out({ ok: true, runConfig: paths.runConfig, budget: c.budget, approvals: c.approvals, ...(c.conversation ? { conversation: readConversationConfig(paths, book()) } : {}) });
      return 0;
    }
    case 'recompile-plan': {
      const ctx = createContext(root, book());
      try {
        const intent = typeof flags.intent === 'string' ? resolve(flags.intent) : undefined;
        const planFile = typeof flags.plan === 'string' ? resolve(flags.plan) : undefined;
        if ((intent === undefined) === (planFile === undefined)) throw new GenerationError('USAGE', 'Give exactly one of --intent <file> or --plan <file>.');
        const r = recompilePlan(ctx.paths, page(), ctx.ledger, intent !== undefined ? { intentFile: intent } : { planFile: planFile! }, flags['allow-new'] === true);
        out({ ok: true, plan: pageFiles(ctx.paths, page()).plan, keys: r.keys, newKeys: r.newKeys });
      } finally {
        await ctx.close();
      }
      return 0;
    }
    case 'plan-discoveries': {
      const ctx = createContext(root, book());
      try {
        const report = await planDiscoveriesForPage(ctx.paths, page(), ctx.ledger, {
          ...(typeof flags.analysis === 'string' ? { analysisFile: resolve(flags.analysis) } : {}),
          dryRun: flags['dry-run'] === true,
        });
        process.stderr.write(formatDiscoveryReport(report) + '\n');
        out({ ok: true, dryRun: report.dryRun, report: discoveryReportFile(ctx.paths, page()), counts: report.counts, estimate: report.estimate, nextCommands: report.nextCommands });
      } finally {
        await ctx.close();
      }
      return 0;
    }
    case 'plan-personas': {
      const ctx = createContext(root, book());
      try {
        const report = await planPersonasForPage(ctx.paths, page(), ctx.ledger, {
          ...(typeof flags.only === 'string' ? { only: [assertId('entity', flags.only)] } : {}),
          ...(typeof flags['voice-for'] === 'string' ? { voiceFor: parseVoiceFor(flags['voice-for']) } : {}),
          dryRun: flags['dry-run'] === true,
        });
        process.stderr.write(formatPersonaReport(report) + '\n');
        out({ ok: true, dryRun: report.dryRun, report: personaReportFile(ctx.paths, page()), characters: report.characters.length, charactersToGenerate: report.charactersToGenerate, estimatedCredits: report.estimatedCredits, proposedBudget: report.proposedBudget, nextCommands: report.nextCommands });
      } finally {
        await ctx.close();
      }
      return 0;
    }
    case 'conversation': {
      if ((flags.enable === true) === (flags.disable === true)) throw new GenerationError('USAGE', 'Give exactly one of --enable or --disable.');
      const paths = bookPaths(root, book());
      const cv = setConversationEnabled(paths, book(), page(), flags.enable === true);
      out({ ok: true, runConfig: paths.runConfig, page: page(), enabled: cv.enabledPages.includes(page()), conversation: cv });
      return 0;
    }
    case 'plan-narration': {
      const ctx = createContext(root, book());
      try {
        const report = planNarrationForPage(ctx.paths, page(), ctx.ledger, {
          ...(typeof flags.voice === 'string' ? { voiceId: flags.voice } : {}),
          ...(typeof flags.model === 'string' ? { modelId: flags.model } : {}),
          ...(typeof flags.speed === 'string' && flags.speed.trim() !== '' && Number.isFinite(Number(flags.speed)) ? { settings: { speed: Number(flags.speed) } } : {}),
        });
        process.stderr.write(formatNarrationReport(report) + '\n');
        out({ ok: true, report });
      } finally {
        await ctx.close();
      }
      return 0;
    }
    case 'voices': {
      const all = (await listVoices(root)).map(({ voiceId, name, category, description, labels }) => ({ voiceId, name, category, description, labels }));
      const role = flags.for === 'narrator' || flags.for === 'character' ? flags.for : undefined;
      if (flags.for !== undefined && !role) throw new GenerationError('USAGE', '--for must be narrator or character.');
      out({ ok: true, ...(role ? { rankedFor: role } : {}), voices: role ? rankVoices(all, role) : all });
      return 0;
    }
    case 'plan': {
      saveDirectionFile(root, book(), page(), flags);
      const r = await planPageDirect(root, book(), page());
      out({ ok: true, mode: 'direct', phase: 'plan', costReport: r.file, totals: r.report.totals, estimatedMinutes: r.report.estimatedMinutes, kiroCredits: r.kiroCredits });
      return 0;
    }
    case 'cost-report': {
      const paths = bookPaths(root, book());
      const report = buildCostReport(paths, page(), new Ledger(paths.ledger, paths.lock, book()));
      out({ ok: true, costReport: writeCostReport(paths, page(), report), totals: report.totals, suggestedCaps: report.suggestedCaps });
      return 0;
    }
    case 'direct': {
      if (flags['revoke-approvals-after'] === true) guardGenerate(root, book(), page()); // job-driven run: approvals must cover the pending work
      const r = await generateExperience({ mode: 'direct', root, bookId: book(), pageId: page() });
      if (flags['revoke-approvals-after'] === true) revokeAllApprovals(bookPaths(root, book()), book());
      out({ ok: true, complete: r.package?.complete, dir: r.package?.dir, kiroCredits: r.kiroCredits, steps: r.steps?.map(({ key, kind, id, status, code, message }) => ({ key, kind, id, status, code, message })) });
      return r.package?.complete ? 0 : 2;
    }
    case 'crew': {
      const timeout = num(flags, 'timeout');
      const grace = num(flags, 'idle-grace');
      const kiro = num(flags, 'kiro-budget');
      const phase = flags.phase;
      if (phase !== undefined && phase !== 'plan' && phase !== 'generate') throw new GenerationError('USAGE', '--phase must be plan or generate.');
      if (phase === 'generate') guardGenerate(root, book(), page());
      saveDirectionFile(root, book(), page(), flags);
      const r = await generateExperience({
        mode: 'crew',
        root,
        bookId: book(),
        pageId: page(),
        crew: { ...(phase ? { phase } : {}), ...(flags['revoke-approvals-after'] === true ? { revokeApprovalsAfter: true } : {}), ...(timeout !== undefined ? { timeoutSeconds: timeout } : {}), ...(grace !== undefined ? { idleGraceSeconds: grace } : {}), ...(kiro !== undefined ? { kiroBudget: kiro } : {}) },
      });
      out({ ...r.crew, ...(phase ? { phase } : {}), ...(r.package ? { complete: r.package.complete, dir: r.package.dir } : {}), ...(r.costReportFile ? { costReport: r.costReportFile, totals: r.costReport?.totals } : {}) });
      return r.crew?.ok && (phase !== 'plan' || r.costReport) ? 0 : 1;
    }
    case 'recover':
    case 'package': {
      const ctx = createContext(root, book());
      try {
        const r = await recoverPage(ctx, page());
        const summary = (x: { key: string; id: string; status: string; message: string; code?: string; optimization?: unknown }) => ({ key: x.key, id: x.id, status: x.status, message: x.message, ...(x.code ? { code: x.code } : {}), ...(x.optimization ? { optimization: x.optimization } : {}) });
        if (command === 'recover' && r.failed.length > 0) {
          out({ ok: false, recovered: r.recovered.map(summary), failed: r.failed.map(summary), message: 'Not recovered; the package was not rebuilt.' });
          return 1;
        }
        const pkg = packageOnly(ctx, page());
        if (command === 'package') await coverQuietly(ctx.paths, page());
        out({ ok: true, recovered: r.recovered.map(summary), failed: r.failed.map(summary), ...(command === 'recover' && r.recovered.length === 0 ? { message: 'Nothing to recover.' } : {}), complete: pkg.complete, dir: pkg.dir });
        return pkg.complete ? 0 : 2;
      } finally {
        await ctx.close();
      }
    }
    case 'cover': {
      const paths = bookPaths(root, book());
      const pageId = typeof flags.page === 'string' ? page() : 'page-1';
      if (flags['check-model'] === true) {
        out({ ok: true, models: await checkCoverModels(root) });
        return 0;
      }
      if (typeof flags.title === 'string' && flags['dry-run'] !== true) {
        try {
          writeBookTitle(paths, flags.title);
        } catch (e) {
          throw new GenerationError('USAGE', e instanceof Error ? e.message : 'Invalid title.');
        }
      }
      if (flags['dry-run'] === true) {
        const m = coverModels(root)[0]!;
        const prompt = buildCoverPrompt(paths, pageId);
        out({ ok: true, dryRun: true, book: book(), page: pageId, title: typeof flags.title === 'string' ? flags.title : undefined, model: m.id, aspectRatio: '1:1', imageSize: m.imageSize ?? 'default (up to 1024 px)', output: `${COVER_PIXELS}x${COVER_PIXELS} WebP, under 200 KB`, estimatedCostUsd: coverEstimateUsd(m.imageUsd), imageOnlyUsd: m.imageUsd, apiKeyConfigured: hasGeminiKey(root), cache: estimateCover(paths, pageId)?.status ?? 'n/a', promptHash: promptHash(prompt, m.id), prompt });
        return 0;
      }
      const r = await runCoverStep(paths, { pageId, approved: true, ...(flags.force === true ? { force: true } : {}) });
      out({ ok: r.status === 'generated' || r.status === 'reused', cover: r });
      return r.status === 'generated' || r.status === 'reused' ? 0 : 1;
    }
    case 'pronunciations': {
      const pageId = typeof flags.page === 'string' ? page() : 'page-1';
      const paths = bookPaths(root, book());
      if (!existsSync(pageFiles(paths, pageId).plan)) throw new GenerationError('MISSING_PLAN', 'This page has no plan yet.');
      const ledger = new Ledger(paths.ledger, paths.lock, book());
      const report = estimatePronunciations(paths, pageId, ledger);
      if (!report) throw new GenerationError('NO_NARRATOR', 'This page has no narrator; run plan-narration first (pronunciations use the narrator voice).');
      process.stderr.write(formatPronunciationReport(report) + '\n');
      const summary = { book: book(), page: pageId, voiceId: report.voiceId, modelId: report.modelId, speed: report.speed, entities: report.entities.length, clips: report.clips, clipsToGenerate: report.clipsToGenerate, characters: report.charactersToGenerate, estimatedCredits: report.estimatedCredits, words: report.entities.map((e) => ({ slug: e.slug, word: e.word, cached: e.cached })) };
      if (flags['dry-run'] === true) {
        out({ ok: true, dryRun: true, ...summary });
        return 0;
      }
      const ctx = createContext(root, book());
      try {
        const r = await runPronunciationStep(ctx, pageId, { approved: true });
        const added = r.status === 'done' && existsSync(join(paths.experience(pageId), 'experience.json')) ? addPronunciationsToPackage(paths, pageId, ctx.ledger) : 0;
        out({ ok: r.status === 'done' && r.failed.length === 0, ...summary, result: r, listedInPackage: added });
        return r.status === 'done' && r.failed.length === 0 ? 0 : 1;
      } finally {
        await ctx.close();
      }
    }
    case 'status': {
      const ctx = createContext(root, book());
      const l = ctx.ledger.read();
      const entries = Object.values(l.entries).map((e) => ({ key: e.key, kind: e.kind, status: e.status, attempts: e.attempts, phase: e.phase, taskIds: e.providerTaskIds, cost: e.cost, error: e.lastError }));
      const pageId = typeof flags.page === 'string' ? assertId('page', flags.page) : undefined;
      const requirements = pageId && existsSync(pageFiles(ctx.paths, pageId).plan) ? requirementSummaries(ctx.paths, pageId, ctx.ledger) : undefined;
      out({ ok: true, bookId: ctx.config.bookId, budget: ctx.config.budget, approvals: ctx.config.approvals, totals: totals(l), entries, ...(requirements ? { requirements } : {}) });
      await ctx.close();
      return 0;
    }
    case 'reconcile': {
      const ctx = createContext(root, book());
      const key = str(flags, 'key');
      const adopt = typeof flags['adopt-preview'] === 'string' ? ({ phase: 'preview', taskId: flags['adopt-preview'] } as const) : typeof flags['adopt-refine'] === 'string' ? ({ phase: 'refine', taskId: flags['adopt-refine'] } as const) : undefined;
      if (!adopt && flags['mark-failed'] !== true) throw new GenerationError('USAGE', 'Give --adopt-preview <id>, --adopt-refine <id> or --mark-failed.');
      const e = reconcile(ctx, key, adopt ? { adoptTask: adopt } : { markFailed: true });
      out({ ok: true, key: e.key, status: e.status, phase: e.phase });
      return 0;
    }
    default:
      process.stderr.write(USAGE + '\n');
      return command === undefined || command === 'help' || flags.help === true ? 0 : 2;
  }
}

/** Refuses to start a generate run whose workers could only skip (no Kiro credits are spent on it). */
function guardGenerate(root: string, bookId: string, pageId: string): void {
  const paths = bookPaths(root, bookId);
  if (!existsSync(pageFiles(paths, pageId).plan)) return; // the pipeline reports the missing plan itself
  assertGenerateApprovals(paths, bookId, pageId, new Ledger(paths.ledger, paths.lock, bookId));
}

function readRunConfigCheck(c: { budget: { maxConcurrency: number; maxAttemptsPerRequirement: number } }): void {
  if (![1, 2].includes(c.budget.maxConcurrency)) throw new GenerationError('USAGE', '--concurrency must be 1 or 2.');
  if (!(c.budget.maxAttemptsPerRequirement >= 1)) throw new GenerationError('USAGE', '--attempts must be at least 1.');
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (e) => {
    const g = e instanceof GenerationError ? e : new GenerationError('INTERNAL', String((e as Error)?.message ?? e).slice(0, 300));
    process.stderr.write(JSON.stringify({ ok: false, code: g.code, message: g.message, details: g.details }) + '\n');
    process.exitCode = 1;
  },
);
