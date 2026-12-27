/*
 * The Bento extension's engine: this machine's runner key and the project of each agent
 * (runner.json), the Bento sessions it runs (runs.json), Start (claim, then launch here), and the reports.
 *
 * Both files live in the extension's data dir, mode 0600: they hold the runner's key, so they stay
 * out of hooked's settings (GET /api/settings, which a hub reads from every machine).
 *
 * A run belongs to the machine whose hooked runs the session: only there do `turn:end` and
 * `session:end` fire. So each machine claims for itself, with its own key. An admin registers it in
 * Bento, with its name, labels and agents: Bento only shows it the sessions it may run.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  bentoClient, issuePrompt, branchFor, stateOf, sameState, reportOf, answerCall,
  totalsOf, usageSince, turnSteps, endOf,
} from '../lib/protocol.js';

const TICK_MS = 20000;      // three calls a lease of 60 s: one may fail without losing the session
const TAKE_MS = 10000;      // a session launched in Bento for this machine starts this soon; it also shows it online
const WAITING_MS = 3000;    // a waiting session hears a person's answer from Bento this soon

let ctx = null;
let deps = { fetch: (...a) => globalThis.fetch(...a) };
let timers = [];
const taking = new Set(); // runs handing an answer over: a second copy of it waits for the PATCH that takes it up

export function useBentoContext(c, d = {}) { ctx = c; deps = { ...deps, ...d }; }

// ── Files ──────────────────────────────────────────────────────────────────────────────────────

const file = (name) => path.join(ctx.dataDir, name);
function readJsonFile(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch (_) { return fallback; }
}
function writeJsonFile(name, value) {
  const target = file(name);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
}

/** { key, projects: { <agent>: <folder> } }, or null: no key yet. */
export const readRunner = () => readJsonFile('runner.json', null);
export const readRuns = () => readJsonFile('runs.json', {});
const writeRuns = (runs) => writeJsonFile('runs.json', runs);
function updateRun(sid, patch) {
  const runs = readRuns();
  if (!runs[sid]) return null;
  runs[sid] = { ...runs[sid], ...patch };
  writeRuns(runs);
  return runs[sid];
}
function dropRun(sid) {
  const runs = readRuns();
  delete runs[sid];
  writeRuns(runs);
}

export function bentoUrl() {
  return String(ctx.settings()['bento.url'] || '').trim().replace(/\/+$/, '');
}

const client = (url, key) => bentoClient({ url, key, fetch: deps.fetch });

// ── Runner ─────────────────────────────────────────────────────────────────────────────────────

/** Keeps this machine's key, once Bento knows it. The projects stay: they are this machine's folders. */
export async function connect(key) {
  const k = String(key || '').trim();
  if (!k) throw new Error('Paste this machine\'s key, from Bento\'s Settings → Runners.');
  const url = bentoUrl();
  if (!url) throw new Error('Set the Bento URL first.');
  const who = await client(url, k).runner();
  writeJsonFile('runner.json', { key: k, projects: readRunner()?.projects || {} });
  return who;
}

export const disconnect = () => fs.rmSync(file('runner.json'), { force: true });

/** The folder this machine runs an agent's sessions in. */
export function setProject(agent, project) {
  const runner = readRunner();
  if (!runner) throw new Error('Connect this machine first.');
  writeJsonFile('runner.json', { ...runner, projects: { ...runner.projects, [agent]: String(project || '').trim() } });
}

// ── Start ──────────────────────────────────────────────────────────────────────────────────────

/** What Bento registered this machine as, and the sessions it shows it: { who, sessions } or { error }. Null: no key. */
export async function lookUp() {
  const url = bentoUrl();
  const runner = readRunner();
  if (!url || !runner) return null;
  try {
    const bento = client(url, runner.key);
    const who = await bento.runner();
    return { who, sessions: await bento.sessions(who.workspace) };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * Start: claims `session` of `workspace`, then runs it here. `origin`: this hooked's address as the
 * person reached it, for Bento's link to the session (none when no person started it).
 */
export async function startSession({ workspace, session, project }, origin) {
  const runner = readRunner();
  if (!runner) throw new Error('Connect this machine first.');
  const url = bentoUrl();
  const bento = client(url, runner.key);
  const claimed = await bento.claim(workspace, { session, wait: 0 });
  if (!claimed) throw new Error('This session is not pending any more, or no longer meant for this machine.');
  const run = {
    url, key: runner.key, workspace, claimed,
    project: String(project || '').trim() || stringSetting(claimed.settings, 'project') || runner.projects[claimed.session.agent] || '',
    externalBase: origin,
  };
  try {
    return { sessionId: await runSession(run) };
  } catch (e) {
    const summary = `hooked could not start it on ${claimed.session.runner}: ${e.message || e}`;
    await bento.finish(workspace, claimed.session.id, claimed.claim, { status: 'failed', summary: summary.slice(0, 1300) }).catch(() => {});
    throw e;
  }
}

const stringSetting = (settings, key) => (typeof settings?.[key] === 'string' ? settings[key].trim() : '');

/**
 * Every TAKE_MS: asks Bento for the sessions of this machine, which also shows it online there. When
 * `bento.autoStart` is on, starts the pending ones launched on its name or one of its labels; one
 * launched on any runner waits for a Start.
 */
export async function takeLaunched() {
  const found = await lookUp();
  if (found?.error) ctx.log(`Bento sessions: ${found.error}`);
  if (!found?.sessions || ctx.settings()['bento.autoStart'] !== true) return;
  for (const { session, issue } of found.sessions) {
    if (session.status !== 'pending' || !session.runs_on?.length) continue;
    await startSession({ workspace: found.who.workspace, session: session.id })
      .catch((e) => ctx.log(`Bento start of ${issue.identifier}: ${e.message}`));
  }
}

const launch = (opts) => new Promise((resolve, reject) => {
  ctx.launchSession(opts, (err, info) => (err ? reject(err) : resolve(info.sessionId)));
});

// Runs a claimed session here: a hooked session on the issue, in a worktree named after it.
async function runSession({ url, key, workspace, claimed, project, externalBase }) {
  if (!url || !key || !workspace || !claimed?.session?.id || !claimed?.claim || !claimed?.issue?.identifier) throw ctx.err400('a claimed Bento session (with its claim), its URL and its key are required');
  const { session, issue, settings } = claimed;
  const model = stringSetting(settings, 'model');
  const base = {
    prompt: issuePrompt(issue),
    ...(model && ctx.isValidModelArg(model) ? { model } : {}),
  };
  let sid;
  let branch = null;
  if (project) {
    branch = branchFor(issue.identifier);
    try {
      sid = await launch({ ...base, cwd: project, worktree: { branch } });
    } catch (e) {
      if (!/already exists/.test(e.message || '')) throw e;
      branch = branchFor(issue.identifier, session.id.slice(0, 8));
      sid = await launch({ ...base, cwd: project, worktree: { branch } });
    }
  } else {
    sid = await launch(base);
  }
  const externalUrl = externalBase ? `${String(externalBase).replace(/\/+$/, '')}/session/${encodeURIComponent(sid)}` : null;
  const runs = readRuns();
  runs[sid] = {
    url, key, workspace, session: session.id, claim: claimed.claim, issue: issue.identifier, title: issue.title, branch, externalUrl,
    state: null, reported: totalsOf(null), startedAt: new Date().toISOString(),
  };
  writeRuns(runs);
  await report(sid, { status: 'running', ...(externalUrl ? { external_url: externalUrl } : {}) });
  return sid;
}

// ── Reports ────────────────────────────────────────────────────────────────────────────────────

// Bento's answer to any call of the run: canceled stops the session, anything but running or
// waiting (lease lost, ended elsewhere) ends the run here. A lost lease leaves the session to its
// person: only a cancel in Bento kills it.
function settle(sid, state) {
  if (state?.status === 'canceled') {
    dropRun(sid);
    ctx.log(`Bento canceled ${sid}: stopping it`);
    ctx.killSession(sid, () => {});
    return false;
  }
  if (state && state.status !== 'running' && state.status !== 'waiting') { dropRun(sid); return false; }
  return true;
}

async function call(sid, fn) {
  const run = readRuns()[sid];
  if (!run) return false;
  const bento = client(run.url, run.key);
  try {
    const state = await fn(bento, run);
    if (!settle(sid, state)) return false;
    if (state?.answer) await takeAnswer(sid, state.answer);
    return true;
  } catch (e) {
    if (e.status === 409 || e.status === 404 || e.status === 401 || e.status === 403) {
      ctx.log(`Bento refused ${sid} (${e.status}): ${e.message}; no longer reporting it`);
      dropRun(sid);
      return false;
    }
    ctx.log(`Bento report of ${sid}: ${e.message}`);
    return true;
  }
}

// A state as stateOf gives it: what it waits for, with its choices, and the card they answer.
async function report(sid, state) {
  const ok = await call(sid, (b, run) => b.report(run.workspace, run.session, run.claim, reportOf(state)));
  if (ok && state.status) updateRun(sid, { state: { waiting_for: null, ...state } });
  return ok;
}

/**
 * A person's answer from the issue page reaches the card it was given for, as their click in hooked
 * would, then `running` takes it up in Bento. A card answered in hooked first, or an answer that fits
 * none of its choices, is dropped: saying where the session is takes it up all the same.
 */
async function takeAnswer(sid, answer) {
  if (taking.has(sid)) return;
  taking.add(sid);
  try {
    const asked = readRuns()[sid]?.state;
    const now = currentState(sid);
    const open = asked?.card && now.card && asked.card.kind === now.card.kind && asked.card.id === now.card.id;
    const to = open ? answerCall(sid, now.card, asked.choices, answer) : null;
    if (to && await answerInHooked(sid, to)) await report(sid, { status: 'running' });
    else await report(sid, now);
  } finally {
    taking.delete(sid);
  }
}

async function answerInHooked(sid, { path: route, body }) {
  try {
    const res = await deps.fetch(`http://127.0.0.1:${ctx.port}${route}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ctx.internalToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return true;
    const data = await res.json().catch(() => ({}));
    ctx.log(`Bento answer for ${sid}: hooked answered ${res.status} ${data?.error || ''}`);
  } catch (e) {
    ctx.log(`Bento answer for ${sid}: ${e.message}`);
  }
  return false;
}

const currentState = (sid) => stateOf({ busy: ctx.agentBusy(sid), ask: ctx.agentPendingAsk(sid) });

/** `turn:end`: the turn as a step, with what it used, then where the session is now. */
export async function onTurnEnd({ sessionId: sid, toolIters, compact, noop } = {}) {
  const run = readRuns()[sid];
  if (!run || compact || noop) return;
  const totals = totalsOf(ctx.findSessionAny(sid));
  const text = ctx.agentLastProse(sid);
  const body = { steps: turnSteps({ text, toolIters }), usage: usageSince(totals, run.reported) };
  const ok = await call(sid, (b) => b.steps(run.workspace, run.session, run.claim, body));
  if (!ok) return;
  updateRun(sid, { reported: totals, lastWords: text ? text.slice(0, 1300) : run.lastWords });
  await report(sid, currentState(sid));
}

/**
 * `session:end` only notes how it ended: a hooked restart ends every session too, and resumes them.
 * The next tick finishes the run in Bento if the session is still gone by then.
 */
export function onSessionEnd({ sessionId: sid, reason } = {}) {
  updateRun(sid, { endReason: reason || 'ended' });
}

/** Finishes a run whose session is gone: its last words, branch and pull request. */
export async function finishRun(sid) {
  const run = readRuns()[sid];
  if (!run) return;
  const summary = ctx.findSessionAny(sid);
  const end = {
    ...endOf({ reason: run.endReason, summary: summary?.lastReply || run.lastWords, branch: run.branch, prLinks: summary?.prLinks, parse: ctx.parseItemUrl }),
    usage: usageSince(totalsOf(summary), run.reported),
  };
  await call(sid, (b) => b.finish(run.workspace, run.session, run.claim, end));
  dropRun(sid);
}

/**
 * Every TICK_MS: holds each run whose session this process drives, and tells Bento when it moved.
 * The service also finishes the runs whose session is gone: a `npm run live` next to it shares
 * runs.json, and must not end the service's runs.
 */
export async function tick() {
  for (const sid of Object.keys(readRuns())) {
    if (!ctx.agentAlive(sid)) { if (ctx.service) await finishRun(sid); continue; }
    const run = readRuns()[sid];
    if (run?.endReason) updateRun(sid, { endReason: null });
    const now = currentState(sid);
    if (sameState(run?.state, now)) await call(sid, (b, r) => b.heartbeat(r.workspace, r.session, r.claim));
    else await report(sid, now);
  }
}

/** Every WAITING_MS: the runs waiting on a person ask Bento whether one answered from the issue. */
export async function listen() {
  for (const [sid, run] of Object.entries(readRuns())) {
    if (run.state?.status !== 'waiting' || !ctx.agentAlive(sid)) continue;
    await call(sid, (b, r) => b.heartbeat(r.workspace, r.session, r.claim));
  }
}

// ── Agent tools ────────────────────────────────────────────────────────────────────────────────

function runOf(launchKey) {
  const sid = ctx.sessionIdForLaunchKey(launchKey);
  const run = sid ? readRuns()[sid] : null;
  if (!run) throw ctx.err400('this session does not run a Bento issue');
  return run;
}

export async function readIssue(launchKey) {
  const run = runOf(launchKey);
  return client(run.url, run.key).issue(run.workspace, run.session, run.claim);
}

export async function writeComment(launchKey, body) {
  const text = String(body || '').trim();
  if (!text) throw ctx.err400('a comment needs a body');
  const run = runOf(launchKey);
  return client(run.url, run.key).comment(run.workspace, run.session, run.claim, text);
}

// ── Loops ──────────────────────────────────────────────────────────────────────────────────────

export function startLoops() {
  stopLoops();
  const every = (ms, fn) => { const t = setInterval(() => { fn().catch((e) => ctx.log(e.message)); }, ms); t.unref?.(); timers.push(t); };
  every(TICK_MS, tick);
  every(WAITING_MS, listen);
  if (!ctx.service) return;
  every(TAKE_MS, takeLaunched);
  takeLaunched().catch((e) => ctx.log(e.message));
}

export function stopLoops() {
  for (const t of timers) clearInterval(t);
  timers = [];
}
