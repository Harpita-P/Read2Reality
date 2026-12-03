// Crew_Mode: installs the per-machine agent specs, writes the conductor's seed from the page
// state, and runs one unattended Kiro Crew conductor run. Crew orchestrates; every paid or
// validating step runs inside our MCP tools.
import { NodeProcessRunner, type ProcessRunner } from '@wonderpages/generation-engine';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GenerationError, type Paths } from './paths';
import { planFeatures } from './features';
import { pageFiles, readPlan } from './page';
import { pageRequirements } from './narration';
import { requirementId } from './requirements';
import { effectiveConcurrency } from './runConfig';

export const CONDUCTOR = 'wonderpages-conductor';
export const ASSET_AGENT = 'asset-generator';
export const SOUND_AGENT = 'sound-designer';
/** Crew runs at most this many agents at once (Requirement 7.3); run.json budget.maxConcurrency can lower it. */
export const CREW_MAX_CONCURRENCY = 2;
export const generationBin = (root: string) => join(root, '.generation', 'bin', 'generation.mjs');
export const PERSONA_AGENT = 'character-persona-designer';
/** Workspace agents (analysis, planning, personas) are dispatched directly; only the asset and sound workers are installed. */
export const WORKER_AGENTS = { analysis: 'storybook-analyst', planning: 'scene-architect', personas: PERSONA_AGENT, asset: ASSET_AGENT, sound: SOUND_AGENT } as const;

const userAgents = () => join(homedir(), '.kiro', 'agents');

export interface InstallInfo {
  root: string;
  node: string;
  bin: string; // bundled generation CLI
  /** Target directory; defaults to ~/.kiro/agents (tests pass a temp dir). */
  agentsDir?: string;
}

function fill(template: string, info: InstallInfo, kirocrewWork: unknown): unknown {
  const s = template
    .replaceAll('${NODE}', info.node)
    .replaceAll('${ROOT}', info.root)
    .replaceAll('${GENERATION_BIN}', info.bin)
    .replaceAll('${MESHY_LAUNCHER}', join(info.root, 'scripts/mcp/meshy-mcp.mjs'));
  const spec = JSON.parse(s) as Record<string, any>;
  if (spec.mcpServers?.['kirocrew-work'] === '${KIROCREW_WORK}') spec.mcpServers['kirocrew-work'] = kirocrewWork;
  return spec;
}

/**
 * Writes `wonderpages-conductor`, `asset-generator` and `sound-designer` into ~/.kiro/agents.
 * They must be user-level: Crew ignores permissions and MCP servers on workspace agents.
 * The conductor is the installed Crew conductor plus exactly: work_dispatch, the goal-conductor
 * skill and our conductor tools. Nothing gets blanket trust.
 */
export function installAgents(info: InstallInfo): string[] {
  const dir = info.agentsDir ?? userAgents();
  const installedConductor = join(dir, 'kirocrew-conductor.json');
  const installedWorker = join(dir, 'kirocrew-worker.json');
  if (!existsSync(installedConductor) || !existsSync(installedWorker)) {
    throw new GenerationError('CREW_NOT_INSTALLED', 'Kiro Crew agent specs were not found in ~/.kiro/agents; run `kirocrew setup` first.');
  }
  const base = JSON.parse(readFileSync(installedConductor, 'utf8')) as Record<string, any>;
  const worker = JSON.parse(readFileSync(installedWorker, 'utf8')) as Record<string, any>;
  const kirocrewWork = worker.mcpServers?.['kirocrew-work'];
  if (!kirocrewWork) throw new GenerationError('CREW_NOT_INSTALLED', 'The installed Crew worker spec has no kirocrew-work server.');
  const templates = join(info.root, 'services/backend/crew-agents');
  const overlay = fill(readFileSync(join(templates, `${CONDUCTOR}.overlay.json`), 'utf8'), info, kirocrewWork) as Record<string, any>;
  const conductor = structuredClone(base);
  conductor.name = CONDUCTOR;
  conductor.description = overlay.description;
  conductor.tools = [...new Set([...(base.tools ?? []), ...overlay.tools])];
  conductor.allowedTools = [...new Set([...(base.allowedTools ?? []), ...overlay.allowedTools])];
  conductor.mcpServers = { ...(base.mcpServers ?? {}), ...overlay.mcpServers };
  conductor.permissions = { rules: [...(base.permissions?.rules ?? []), ...overlay.permissions.rules] };
  const out: string[] = [];
  mkdirSync(dir, { recursive: true });
  const save = (name: string, spec: unknown) => {
    const file = join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify(spec, null, 2) + '\n', { mode: 0o600 });
    out.push(file);
  };
  save(CONDUCTOR, conductor);
  for (const name of [ASSET_AGENT, SOUND_AGENT]) save(name, fill(readFileSync(join(templates, `${name}.json`), 'utf8'), info, kirocrewWork));
  return out;
}

export type CrewPhase = 'plan' | 'generate';

/** The "requirements already in the plan" tail shared by the default and generate seeds. */
function knownRequirements(paths: Paths, bookId: string, pageId: string): string {
  const f = pageFiles(paths, pageId);
  // When a plan already exists, list its requirements so the run is anchored to them; the tool
  // results (page_overview / submit_plan) remain authoritative for cached state.
  if (!existsSync(f.plan)) return '';
  const reqs = pageRequirements(paths, bookId, pageId, readPlan(paths, pageId));
  return `\n\nRequirements already in this page's plan (${reqs.length}; one work item each, whether or not it is cached):\n${reqs
    .map((r) => `- ${r.key} (${r.inputs.kind} ${requirementId(r.inputs)}${r.role ? `, ${r.role}` : ''}) -> ${r.inputs.kind === 'asset' ? ASSET_AGENT : SOUND_AGENT}`)
    .join('\n')}`;
}

/** The concurrency sentence of every seed; cap 1 means strictly sequential dispatch. */
export const capRule = (cap: number): string =>
  cap === 1 ? 'Dispatch items strictly one at a time: finish and close each item before dispatching the next. Never have more than 1 item open.' : `Never run more than ${cap} items at once.`;
const WAIT_LOOP = 'wait, session_status, repeat';
const roundAnalysis = (f: ReturnType<typeof pageFiles>, skipTo: string): string =>
  `Round 1 (analysis), only if page_overview says analysis is false: call analysis_seed. Dispatch title "analysis", agent "storybook-analyst", acceptance {"kind":"file","path":"${f.analysis}","min_bytes":50}, seed = the returned seed. storybook-analyst, scene-architect and character-persona-designer never call work_report, so no wake will arrive for them and a quiet turn ends the run. After dispatching one, keep your turn going: call kirocrew-core wait for about 15 seconds, then session_status on the worker's session slot (the chat-... id in the work_dispatch result), and repeat (at most 12 times) until the worker is idle with a reply. Then call submit_analysis with the worker's session slot (the chat-... id). If submit_analysis is ok, accept_eval and close the item done. If not, close it failed, skip Rounds 2-3, and go to ${skipTo}.`;
const roundPlanning = (f: ReturnType<typeof pageFiles>, skipTo: string): string =>
  `Round 2 (planning), only if page_overview says plan is false: call planning_seed and dispatch title "planning", agent "scene-architect", acceptance {"kind":"file","path":"${f.plan}","min_bytes":50}, seed = the returned seed. Wait for it the same way (${WAIT_LOOP}), then call submit_plan with its session slot. submit_plan (or page_overview when the plan already exists) leads to the requirements. If submit_plan fails and its details say retryAllowed true, close that item failed, call planning_seed again (it now returns the same seed with the validation issues appended; pass it unchanged), dispatch exactly one more "planning" item, wait and submit_plan again. If retryAllowed is false, or submit_plan fails for another reason, close the item failed and go to ${skipTo}. Never dispatch the planner a third time.`;
const roundPersonas = (label: string, next: string): string =>
  `${label} (personas, Talk to the Story), only if page_overview says personasWanted is true (the page has eligible characters, no personas yet, and a person turned conversations on or approved them): call persona_seed. If it fails with NO_ELIGIBLE_CHARACTERS, skip this round. Otherwise dispatch title "personas", agent "character-persona-designer", acceptance {"kind":"file","path":"<personasPath from persona_seed>","min_bytes":50}, seed = the returned seed. Wait for it the same way (${WAIT_LOOP}), then call submit_personas with its session slot. If submit_personas fails, close the item failed and continue to ${next}; never dispatch the persona designer twice.`;
const roundGeneration = (label: string, bookId: string, cap: number): string =>
  `${label} (generation): call requirement_queue. It is the authoritative list of every requirement with its agent, title and resultPath. Dispatch exactly one item for every entry whose terminal is false, including entries whose asset or sound is already cached (their worker reuses the cached file and reports reused). Use the entry's title, its agent ("asset-generator" for assets, "sound-designer" for sounds and narration; never another agent), acceptance {"kind":"file","path":"<its resultPath>","min_bytes":20,"newer_than":"<the dispatch time, ISO-8601 with zone>"}, and seed = "budget: 20m." on its own line, then "bookId: ${bookId}" and "key: <its key>" lines. ${cap === 1 ? 'Run strictly one item at a time: dispatch the next only after the previous item is closed.' : `The ledger's concurrency cap keeps at most ${cap} running; dispatch the next one when a seat frees.`} When every item you dispatched is closed, call requirement_queue again: if any entry is still not terminal and you have not dispatched it, dispatch it now. This round ends only when requirement_queue reports complete true, or every remaining entry has had its one dispatch. Entries of kind "narration" (Read Aloud, one per sentence) are ordinary requirements too: dispatch them to "sound-designer" exactly like sounds. Entries with role "discovery" (Word Discovery visuals) are ordinary requirements: handle them exactly like the others, with the same agents, acceptance and budget rules. Entries with role "greeting" or "fallback" (a character's spoken lines, kind narration) are also ordinary requirements for "sound-designer"; they run under a separate conversation approval, so a skipped result (APPROVAL_REQUIRED or BUDGET_EXCEEDED) is a terminal outcome like any other.`;

const COMMON_RULES = (specialistSeeds: string) => `Rules for every item:
- Use work_dispatch with the item's title, agent, agent_kind "template", acceptance and seed.
- ${specialistSeeds}
- Use the acceptance object given below exactly. Accept an item only when accept_eval passes, then close it done.
- If a tool returns ok:false or a worker reports failed, skipped or ambiguous, close that item failed (or blocked) with the reason and continue with the other items. Never re-dispatch an item more than once, and only when its worker reported in_progress or busy (the planner retry is the one exception).
- Do not ask a person and do not change any file yourself.`;

/**
 * The conductor's goal, built from the page state: nothing about a specific story is hardcoded.
 * `phase` absent keeps the classic single run (analysis, planning, personas, generation, packaging).
 * `plan` is the no-spend Plan_Phase; `generate` is the Generate_Phase that runs after parent approval.
 */
export function conductorSeed(paths: Paths, bookId: string, pageId: string, phase?: CrewPhase): string {
  const f = pageFiles(paths, pageId);
  const cap = effectiveConcurrency(paths, bookId, CREW_MAX_CONCURRENCY);
  if (phase === 'plan') return planPhaseSeed(paths, bookId, pageId);
  if (phase === 'generate') return generatePhaseSeed(paths, bookId, pageId);
  const known = knownRequirements(paths, bookId, pageId);
  return `WonderPages generation run. Book "${bookId}", page "${pageId}". You orchestrate with the work ledger; you never analyze, plan or generate anything yourself.

Your page tools (server wonderpages-generation): page_overview, analysis_seed, submit_analysis, planning_seed, submit_plan, persona_seed, submit_personas, requirement_queue, package_page. Always pass bookId "${bookId}" and pageId "${pageId}".

Rules for every item:
- Use work_dispatch with the item's title, agent, agent_kind "template", acceptance and seed.
- The seed of "analysis", "planning" and "personas" items is the exact text returned by analysis_seed, planning_seed or persona_seed, passed as the seed argument character for character. Do not edit, shorten, reformat or add to it; submit_analysis, submit_plan and submit_personas read back what the worker received and reject any difference.
- Use the acceptance object given below exactly. Accept an item only when accept_eval passes, then close it done.
- If a tool returns ok:false or a worker reports failed, skipped or ambiguous, close that item failed (or blocked) with the reason and continue with the other items. Never re-dispatch an item more than once, and only when its worker reported in_progress or busy (the planner retry in Round 2 is the one exception).
- A worker result of skipped (for example APPROVAL_REQUIRED or BUDGET_EXCEEDED), failed or ambiguous is a terminal outcome for that requirement, not a reason to stop. Close that item with the reason and go on to the next requirement.
- Do not ask a person and do not change any file yourself.

Round 0: call page_overview. Record the goal "Generate the WonderPages experience for ${bookId}/${pageId}" with work_ledger_record action=goal and concurrency_cap=${cap}. ${capRule(cap)} The work ledger has no dependency field, so you enforce the order yourself: finish a round completely before starting the next.

${roundAnalysis(f, 'Round 4')}

${roundPlanning(f, 'Round 4')}

${roundPersonas('Round 2b', 'Round 3')}

${roundGeneration('Round 3', bookId, cap)}

Round 4: call package_page. If it returns REQUIREMENTS_PENDING, dispatch the entries it lists that you have not yet dispatched, wait for them, and call package_page again. Finish with one line: PACKAGE <complete true|false> followed by the item outcomes (requirement id and reused, succeeded, skipped, failed).${known}`;
}

/**
 * Plan_Phase seed: analysis, planning, discovery rounds and the persona round. No generation, no packaging, no
 * asset/sound/narration worker, and no spend (run.json approvals are false). The deterministic narration plan and
 * the CostReport are written by the CLI after this run ends, not by the conductor.
 */
function planPhaseSeed(paths: Paths, bookId: string, pageId: string): string {
  const f = pageFiles(paths, pageId);
  const cap = effectiveConcurrency(paths, bookId, CREW_MAX_CONCURRENCY);
  const features = planFeatures(paths, pageId);
  const discoveries = features.discoveries
    ? `Round 3 (discoveries, Word Discovery and fun facts), only if page_overview says discoveriesWanted is true (the page has a plan and no discoveries yet): call discovery_analysis_seed and dispatch title "discovery-analysis", agent "storybook-analyst", acceptance {"kind":"file","path":"${f.dir}/discoveries.analysis.json","min_bytes":20,"newer_than":"<the dispatch time, ISO-8601 with zone>"}, seed = the returned seed. Wait for it the same way (${WAIT_LOOP}), then call submit_discovery_analysis with its session slot. If it is ok and reports discoveries greater than 0, call discovery_plan_seed and dispatch title "discovery-plan", agent "scene-architect", acceptance {"kind":"file","path":"${f.plan}","min_bytes":50,"newer_than":"<the dispatch time, ISO-8601 with zone>"}, seed = the returned seed; wait the same way, then call submit_discovery_plan with its session slot. If any step fails or finds no discoveries, close that item failed (or skip) and continue to Round 4. Never dispatch a discovery worker twice.`
    : 'Word discoveries are switched off for this page: do not call any discovery tool.';
  const personas = features.conversations
    ? roundPersonas('Round 4', 'the end')
    : 'Character conversations are switched off for this page: do not call persona_seed.';
  return `WonderPages PLAN phase. Book "${bookId}", page "${pageId}". You orchestrate with the work ledger; you never analyze or plan anything yourself. This phase spends no provider credits: do not dispatch any asset, sound or narration worker, and do not call requirement_queue or package_page (they refuse during this phase).

Your page tools (server wonderpages-generation): page_overview, analysis_seed, submit_analysis, planning_seed, submit_plan, discovery_analysis_seed, submit_discovery_analysis, discovery_plan_seed, submit_discovery_plan, persona_seed, submit_personas. Always pass bookId "${bookId}" and pageId "${pageId}".

${COMMON_RULES('The seed of every item is the exact text returned by the matching seed tool (analysis_seed, planning_seed, discovery_analysis_seed, discovery_plan_seed, persona_seed), passed as the seed argument character for character. Do not edit, shorten, reformat or add to it; the submit tools read back what the worker received and reject any difference.')}

Round 0: call page_overview. Record the goal "Plan the WonderPages experience for ${bookId}/${pageId}" with work_ledger_record action=goal and concurrency_cap=${cap}. ${capRule(cap)} The work ledger has no dependency field, so you enforce the order yourself: finish a round completely before starting the next.

${roundAnalysis(f, 'the end')}

${roundPlanning(f, 'the end')}

${discoveries}

${personas}

When the rounds are done, finish with one line: PLAN done, followed by the item outcomes. Stop there; the narration plan and the cost report are produced outside this run.`;
}

/** Generate_Phase seed: the page is already planned; run every requirement, then package. No analysis or planning round. */
function generatePhaseSeed(paths: Paths, bookId: string, pageId: string): string {
  const cap = effectiveConcurrency(paths, bookId, CREW_MAX_CONCURRENCY);
  const known = knownRequirements(paths, bookId, pageId);
  return `WonderPages GENERATE phase. Book "${bookId}", page "${pageId}". The page is already planned and a person approved the spend in run.json. You orchestrate with the work ledger; you never generate anything yourself.

Your page tools (server wonderpages-generation): page_overview, requirement_queue, package_page. Always pass bookId "${bookId}" and pageId "${pageId}".

${COMMON_RULES('Requirement items get the seed given in Round 1. A worker result of skipped (for example APPROVAL_REQUIRED or BUDGET_EXCEEDED), failed or ambiguous is a terminal outcome for that requirement, not a reason to stop: close that item with the reason and go on to the next requirement.')}

Round 0: call page_overview. Record the goal "Generate the WonderPages experience for ${bookId}/${pageId}" with work_ledger_record action=goal and concurrency_cap=${cap}. ${capRule(cap)} Finish a round completely before starting the next.

${roundGeneration('Round 1', bookId, cap)}

Round 2: call package_page. If it returns REQUIREMENTS_PENDING, dispatch the entries it lists that you have not yet dispatched, wait for them, and call package_page again. Finish with one line: PACKAGE <complete true|false> followed by the item outcomes (requirement id and reused, succeeded, skipped, failed).${known}`;
}

export const MAX_CREW_STDOUT_BYTES = 4 * 1024 * 1024;
export const MAX_CREW_STDERR_BYTES = 16 * 1024;
/** Extra time beyond Crew's own `--timeout` before we kill the process ourselves. */
export const WATCHDOG_SLACK_SECONDS = 30;
const KILL_GRACE_MS = 5000;

/** Failures we detect ourselves, without a usable Crew exit code. */
export type CrewFailure = 'CREW_UNAVAILABLE' | 'CREW_SPAWN_FAILED' | 'OUTPUT_TOO_LARGE' | 'WATCHDOG_TIMEOUT' | 'INVALID_OPTIONS';

export interface CrewRunResult {
  exitCode: number;
  json: Record<string, unknown> | undefined;
  stderrTail: string;
  failure?: CrewFailure;
}

export interface ConductorOptions {
  root: string;
  seedFile: string;
  timeoutSeconds: number;
  idleGraceSeconds: number;
  /** Kiro credit limit for this run (required: every run is budgeted). */
  kiroBudget: number;
  executable?: string;
  /** Maximum stdout bytes kept before the run is stopped. */
  maxStdoutBytes?: number;
}

/** The exact argv of one unattended conductor run. Never contains an approval/trust mode. */
export function conductorArgs(o: Pick<ConductorOptions, 'root' | 'seedFile' | 'timeoutSeconds' | 'idleGraceSeconds' | 'kiroBudget'>): string[] {
  return ['chat', '--headless', '--agent', CONDUCTOR, '--cwd', o.root, '--message-file', o.seedFile, '--until-done', '--idle-grace', String(o.idleGraceSeconds), '--timeout', String(o.timeoutSeconds), '--budget', String(o.kiroBudget), '--json'];
}

/** Last JSON object in the output: the whole text, else the final suffix starting at a line with `{`. */
export function parseLastJsonObject(text: string): Record<string, unknown> | undefined {
  const t = text.trim();
  const tryParse = (s: string): Record<string, unknown> | undefined => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(t);
  if (whole) return whole;
  const lines = t.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.startsWith('{')) continue;
    const v = tryParse(lines.slice(i).join('\n'));
    if (v) return v;
  }
  return undefined;
}

/**
 * Runs one unattended conductor run on a ProcessRunner (no shell, no trust mode). Never throws:
 * spawn problems, oversized output and watchdog timeouts come back as `failure`.
 */
export function runConductor(o: ConductorOptions, runner: ProcessRunner = new NodeProcessRunner()): Promise<CrewRunResult> {
  const bad = (n: number) => !Number.isFinite(n) || n <= 0;
  if (bad(o.kiroBudget) || bad(o.timeoutSeconds) || !Number.isFinite(o.idleGraceSeconds) || o.idleGraceSeconds < 0) {
    return Promise.resolve({ exitCode: -1, json: undefined, stderrTail: 'A positive Kiro credit budget, a positive timeout and a non-negative idle grace are required.', failure: 'INVALID_OPTIONS' });
  }
  const maxStdout = o.maxStdoutBytes ?? MAX_CREW_STDOUT_BYTES;
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    let outBytes = 0;
    let err = '';
    let failure: CrewFailure | undefined;
    let settled = false;
    let proc: ReturnType<ProcessRunner['start']> | undefined;
    let watchdog: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      clearTimeout(killTimer);
      proc?.removeAllListeners();
      const stdout = Buffer.concat(out).toString('utf8');
      resolve({ exitCode, json: failure ? undefined : parseLastJsonObject(stdout), stderrTail: err, ...(failure ? { failure } : {}) });
    };
    const stop = (why: CrewFailure) => {
      failure ??= why;
      proc?.kill('SIGTERM');
      killTimer = setTimeout(() => {
        proc?.kill('SIGKILL');
        finish(-1);
      }, KILL_GRACE_MS);
    };

    try {
      proc = runner.start({ executable: o.executable ?? 'kirocrew', args: conductorArgs(o), cwd: o.root });
    } catch (e) {
      failure = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'CREW_UNAVAILABLE' : 'CREW_SPAWN_FAILED';
      return finish(-1);
    }
    proc.onStdout((c) => {
      if (failure) return;
      outBytes += c.byteLength;
      if (outBytes > maxStdout) return stop('OUTPUT_TOO_LARGE');
      out.push(Buffer.from(c));
    });
    proc.onStderr((c) => {
      err = (err + Buffer.from(c).toString('utf8')).slice(-MAX_CREW_STDERR_BYTES);
    });
    proc.onError((e) => {
      failure ??= e.code === 'ENOENT' ? 'CREW_UNAVAILABLE' : 'CREW_SPAWN_FAILED';
      finish(-1);
    });
    proc.onExit((code) => finish(code ?? -1));
    watchdog = setTimeout(() => stop('WATCHDOG_TIMEOUT'), (o.timeoutSeconds + WATCHDOG_SLACK_SECONDS) * 1000);
  });
}

export interface CrewOutcome {
  ok: boolean;
  code: string;
  message: string;
  /** Short, redacted summaries of what Crew was waiting for (APPROVAL_REQUIRED only). */
  asks?: string[];
  slot?: string;
  credits?: number;
  items?: unknown[];
}

const SECRET = [/\b[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Za-z0-9_]*\s*[=:]\s*\S+/gi, /\bBearer\s+\S+/gi, /\bsk[-_][A-Za-z0-9_-]{8,}/g, /\bmsy_[A-Za-z0-9_-]+/g];
const redact = (s: string) => SECRET.reduce((acc, re) => acc.replace(re, '[redacted]'), s);

/** One short, redacted line per ask; never the full payload. */
export function summarizeAsks(asks: unknown): string[] {
  if (!Array.isArray(asks)) return [];
  const fields = ['title', 'tool', 'name', 'kind', 'question', 'prompt', 'message', 'summary'];
  return asks.slice(0, 10).map((a) => {
    let line: string;
    if (typeof a === 'string') line = a;
    else if (a && typeof a === 'object') {
      const r = a as Record<string, unknown>;
      line = fields.filter((f) => typeof r[f] === 'string').map((f) => `${f}: ${r[f] as string}`).join('; ') || 'pending ask';
    } else line = 'pending ask';
    return redact(line.replace(/\s+/g, ' ')).slice(0, 200);
  });
}

/** Maps a run (documented exit codes, our own failures, the JSON result) to a structured outcome. */
export function crewOutcome(r: CrewRunResult): CrewOutcome {
  const j = r.json;
  const extra: Partial<CrewOutcome> = {
    ...(typeof j?.slot === 'string' ? { slot: j.slot } : {}),
    ...(typeof j?.credits === 'number' && Number.isFinite(j.credits) ? { credits: j.credits } : {}),
    ...(Array.isArray(j?.items) ? { items: j.items as unknown[] } : {}),
  };
  const fail = (code: string, message: string, more: Partial<CrewOutcome> = {}): CrewOutcome => ({ ok: false, code, message, ...extra, ...more });
  switch (r.failure) {
    case 'CREW_UNAVAILABLE':
      return fail('CREW_UNAVAILABLE', 'Kiro Crew could not be found on this computer. Start Kiro Crew, then press Retry.');
    case 'CREW_SPAWN_FAILED':
      return fail('CREW_UNAVAILABLE', 'Kiro Crew could not be started. Check that it is running, then press Retry.');
    case 'OUTPUT_TOO_LARGE':
      return fail('CREW_OUTPUT_TOO_LARGE', 'Crew output exceeded the size cap and the run was stopped.');
    case 'WATCHDOG_TIMEOUT':
      return fail('TIMEOUT', 'Crew did not finish within the timeout and was stopped.');
    case 'INVALID_OPTIONS':
      return fail('INVALID_OPTIONS', r.stderrTail);
  }
  if (r.exitCode === 3) return fail('APPROVAL_REQUIRED', 'Crew stopped because an approval is pending; nothing was approved automatically.', { asks: summarizeAsks(j?.asks) });
  if (r.exitCode === 4) return fail('TIMEOUT', 'Crew stopped at its timeout.');
  if (r.exitCode === 5) return fail('BUDGET_EXCEEDED', 'Crew stopped at its Kiro credit budget.');
  if (r.exitCode === 0) return j ? { ok: true, code: 'DONE', message: 'Crew run finished.', ...extra } : fail('CREW_RESULT_INVALID', 'Crew exited cleanly but its JSON result could not be parsed.');
  return fail(j ? `CREW_${String(j.status ?? 'FAILED').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}` : 'CREW_FAILED', `Crew exited with code ${r.exitCode}.`);
}
