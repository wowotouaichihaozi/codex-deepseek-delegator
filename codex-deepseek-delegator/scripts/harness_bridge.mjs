import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { access, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const TERMINAL = new Set(['completed', 'attention_required', 'wake_completed', 'wake_failed', 'timeout']);

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 1) {
    const part = rest[i];
    if (!part.startsWith('--')) throw new Error(`Unexpected argument: ${part}`);
    const key = part.slice(2);
    if (key === 'no-background' || key === 'no-wake' || key === 'once') options[key] = true;
    else {
      if (i + 1 >= rest.length) throw new Error(`Missing value for ${part}`);
      options[key] = rest[++i];
    }
  }
  return { command, options };
}

const { command, options } = parseArgs(process.argv.slice(2));
const harnessUrl = options['harness-url'] ?? 'http://127.0.0.1:3080';
const harnessHome = resolve(options['harness-home'] ?? join(process.env.USERPROFILE ?? '.', 'Documents', 'DeepSeek-Harness'));
const stateRoot = join(harnessHome, 'bridge', 'jobs');
const databasePath = join(harnessHome, 'bridge', 'bridge.sqlite3');
const pollSeconds = Number(options['poll-seconds'] ?? 30);
const timeoutMinutes = Number(options['timeout-minutes'] ?? 120);

function output(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function exists(path) {
  try { await access(path, fsConstants.F_OK); return true; } catch { return false; }
}

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, path);
}

function jobPath(id) { return join(stateRoot, `${id}.json`); }

function openDatabase() {
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS delegated_jobs (
      job_id TEXT PRIMARY KEY,
      codex_thread_id TEXT,
      harness_workspace_id TEXT NOT NULL,
      harness_session_id TEXT NOT NULL UNIQUE,
      project_path TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      review_mode TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS delegated_jobs_codex_thread_updated
      ON delegated_jobs(codex_thread_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS delegated_jobs_status_updated
      ON delegated_jobs(status, updated_at DESC);
  `);
  return database;
}

function upsertJobMapping(job) {
  const database = openDatabase();
  try {
    database.prepare(`
      INSERT INTO delegated_jobs (
        job_id, codex_thread_id, harness_workspace_id, harness_session_id,
        project_path, title, status, review_mode, created_at, updated_at, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        codex_thread_id = excluded.codex_thread_id,
        harness_workspace_id = excluded.harness_workspace_id,
        harness_session_id = excluded.harness_session_id,
        project_path = excluded.project_path,
        title = excluded.title,
        status = excluded.status,
        review_mode = excluded.review_mode,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `).run(
      job.jobId,
      job.codexThreadId,
      job.workspaceId,
      job.sessionId,
      job.projectPath,
      job.title,
      job.status,
      job.reviewMode,
      job.createdAt,
      job.updatedAt,
      JSON.stringify(job),
    );
  } finally {
    database.close();
  }
}

function findJobMapping({ jobId, sessionId, codexThreadId }) {
  const database = openDatabase();
  try {
    let row;
    if (jobId) row = database.prepare('SELECT payload_json FROM delegated_jobs WHERE job_id = ?').get(jobId);
    else if (sessionId) row = database.prepare('SELECT payload_json FROM delegated_jobs WHERE harness_session_id = ?').get(sessionId);
    else if (codexThreadId) row = database.prepare('SELECT payload_json FROM delegated_jobs WHERE codex_thread_id = ? ORDER BY updated_at DESC LIMIT 1').get(codexThreadId);
    else throw new Error('lookup requires --job-id, --session-id, or --codex-thread-id');
    return row ? JSON.parse(row.payload_json) : null;
  } finally {
    database.close();
  }
}

async function loadJob(id) {
  if (!id) throw new Error('A job id is required');
  const mapped = findJobMapping({ jobId: id });
  if (mapped) return mapped;
  const recovered = JSON.parse(await readFile(jobPath(id), 'utf8'));
  upsertJobMapping(recovered);
  return recovered;
}

async function saveJob(job, patch = {}) {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  upsertJobMapping(job);
  await atomicJson(jobPath(job.jobId), job);
  return job;
}

async function harnessRpc(method, payload = {}) {
  const rpcId = randomUUID();
  const response = await fetch(`${harnessUrl}/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload }),
    signal: AbortSignal.timeout(35_000),
  });
  if (!response.ok) throw new Error(`Harness RPC ${method} returned HTTP ${response.status}`);
  const body = await response.json();
  if (body.rpcId !== rpcId) throw new Error(`Harness RPC correlation mismatch for ${method}`);
  if (!body.result?.ok) throw new Error(`Harness RPC ${method} failed: ${body.result?.error?.code ?? 'unknown'}: ${body.result?.error?.message ?? 'unknown error'}`);
  return body.result.value;
}

async function harnessReady() {
  try { await harnessRpc('workspace.list'); return true; } catch { return false; }
}

async function ensureHarness() {
  if (await harnessReady()) return false;
  const launcher = join(harnessHome, '\u542f\u52a8-Web\u754c\u9762.cmd');
  if (!(await exists(launcher))) throw new Error(`Harness is unavailable and launcher was not found: ${launcher}`);
  const child = spawn('cmd.exe', ['/d', '/c', launcher], { cwd: harnessHome, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await delay(2_000);
    if (await harnessReady()) return true;
  }
  throw new Error(`Harness did not become ready at ${harnessUrl}`);
}

function unwrapEvents(history) {
  return (history.events ?? []).map((entry) => entry.event ?? entry).filter(Boolean);
}

function maxBySeq(events, type) {
  return events.filter((event) => event.type === type).sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0)).at(-1);
}

async function sessionSnapshot(sessionId) {
  const list = await harnessRpc('session.list');
  const session = (list.items ?? []).find((item) => item.sessionId === sessionId);
  if (!session) throw new Error(`Harness session not found: ${sessionId}`);
  const history = await harnessRpc('session.history', { sessionId, maxMessages: 16 });
  const events = unwrapEvents(history);
  const lastStart = maxBySeq(events, 'turn/start');
  const lastEnd = maxBySeq(events, 'turn/end');
  const lastEndSeq = Number(lastEnd?.seq ?? -1);
  const pendingApproval = events
    .filter((event) => event.type === 'approval/asked' && Number(event.seq ?? 0) > lastEndSeq)
    .find((asked) => !events.some((event) => event.type === 'approval/decided' && event.data?.id === asked.data?.id));
  const pendingInteraction = session.running ? await readPendingInteraction(sessionId) : null;
  let status = 'settling';
  if (pendingInteraction || pendingApproval) status = 'attention_required';
  else if (session.running) status = 'running';
  else if (lastEnd && (!lastStart || Number(lastEnd.seq) > Number(lastStart.seq))) status = 'completed';
  else if (session.blank) status = 'queued';
  return {
    status,
    sessionId,
    running: Boolean(session.running),
    blank: Boolean(session.blank),
    cwd: session.cwd,
    turn: lastEnd?.data?.turn ?? lastStart?.data?.turn ?? null,
    finishReason: lastEnd?.data?.reason ?? null,
    attention: pendingInteraction ?? (pendingApproval ? { type: 'approval', id: pendingApproval.data?.id ?? null, reason: pendingApproval.data?.reason ?? null } : null),
  };
}

async function readPendingInteraction(sessionId) {
  const url = new URL('/api/events.mux', harnessUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolvePending) => {
    const pending = new Map();
    let settled = false;
    const socket = new WebSocket(url);
    let closeFallback;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(closeFallback);
      resolvePending(pending.values().next().value ?? null);
    };
    const finish = () => {
      if (settled) return;
      try {
        if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'snapshot complete');
        else if (socket.readyState === WebSocket.CONNECTING) {
          closeFallback = setTimeout(settle, 1_000);
          return;
        }
      } catch {}
      closeFallback = setTimeout(settle, 1_000);
    };
    const timer = setTimeout(finish, 500);
    socket.addEventListener('message', (message) => {
      try {
        const envelope = JSON.parse(String(message.data));
        const frame = envelope.payload;
        if (frame?.sessionId !== sessionId) return;
        if (frame.type === 'approval/requested') pending.set(`a:${frame.approvalId}`, { type: 'approval', id: frame.approvalId, reason: frame.reason ?? null, toolName: frame.toolName ?? null });
        if (frame.type === 'approval/resolved') pending.delete(`a:${frame.approvalId}`);
        if (frame.type === 'question/requested') pending.set(`q:${envelope.rpcId}`, { type: 'question', id: envelope.rpcId, questions: frame.questions ?? [] });
        if (frame.type === 'question/resolved') pending.delete(`q:${frame.questionRpcId}`);
      } catch {}
    });
    socket.addEventListener('open', () => {});
    socket.addEventListener('close', settle);
    socket.addEventListener('error', settle);
  });
}

function textFromContent(content) {
  return (content ?? []).filter((block) => block.type === 'text' && block.text != null).map((block) => String(block.text)).join('\n');
}

async function completionResult(sessionId) {
  const snapshot = await sessionSnapshot(sessionId);
  const history = await harnessRpc('session.history', { sessionId, maxMessages: 24 });
  const assistant = unwrapEvents(history).filter((event) => event.type === 'assistant/message').at(-1);
  return { ...snapshot, finalResponse: textFromContent(assistant?.data?.message?.content), harnessUrl };
}

async function resolveCodexPath(explicit) {
  if (explicit) return explicit;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const root = join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
    try {
      const candidates = [];
      for (const directory of await readdir(root)) {
        const path = join(root, directory, 'codex.exe');
        try { candidates.push({ path, modified: (await stat(path)).mtimeMs }); } catch {}
      }
      candidates.sort((a, b) => b.modified - a.modified);
      if (candidates[0]) return candidates[0].path;
    } catch {}
  }
  return process.platform === 'win32' ? 'codex.exe' : 'codex';
}

async function codexInvocation(explicit) {
  if (process.env.CODEX_BRIDGE_TEST_APP_SERVER) {
    return { executable: process.execPath, args: [resolve(process.env.CODEX_BRIDGE_TEST_APP_SERVER)] };
  }
  return { executable: await resolveCodexPath(explicit), args: [] };
}

async function wakeCodex(job, result) {
  const invocation = await codexInvocation(job.codexPath);
  const child = spawn(invocation.executable, [...invocation.args, 'app-server', '--listen', 'stdio://'], {
    cwd: job.projectPath,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stderr = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  let completed;
  let earlyCompletion;

  const request = (method, params) => new Promise((resolveRequest, rejectRequest) => {
    const id = nextId++;
    pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
    child.stdin.write(`${JSON.stringify({ method, id, params })}\n`);
  });

  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id != null && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method === 'turn/completed' && message.params?.turn?.id === job.codexTurnId) {
      if (completed) completed(message.params.turn);
      else earlyCompletion = message.params.turn;
    }
    if (message.id != null && message.method) {
      child.stdin.write(`${JSON.stringify({ id: message.id, error: { code: -32000, message: 'Background bridge cannot answer interactive requests' } })}\n`);
    }
  });

  const exitPromise = new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('exit', (code) => resolveExit({ exited: true, code }));
  });
  const closePromise = new Promise((resolveClose) => {
    child.once('close', (code) => resolveClose({ closed: true, code }));
  });
  try {
    await request('initialize', { clientInfo: { name: 'deepseek_harness_bridge', title: 'DeepSeek Harness Bridge', version: '1.0.0' } });
    child.stdin.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
    await request('thread/resume', { threadId: job.codexThreadId });
    const isAttention = result.status === 'attention_required';
    const reviewPrompt = [
      isAttention ? '[Automated DeepSeek Harness attention signal]' : '[Automated DeepSeek Harness completion signal]',
      `Delegated job: ${job.jobId}`,
      `Harness session: ${job.sessionId}`,
      `Project: ${job.projectPath}`,
      `Requested Codex review mode: ${job.reviewMode}`,
      '',
      isAttention ? 'Harness needs user input:' : 'DeepSeek completion report:',
      isAttention ? JSON.stringify(result.attention ?? {}, null, 2) : (result.finalResponse || '(No assistant completion text was returned.)'),
      '',
      isAttention
        ? 'Continue this Codex task now. Tell the user exactly what Harness needs and direct them to the existing Harness session. Do not answer or approve the interaction automatically.'
        : 'Continue this Codex task now. Inspect the actual project changes, run the requested acceptance checks, and perform the requested simple/full review. If correction is required, send it to the same Harness session. Then report the verified result to the user. Do not merely acknowledge this signal.',
    ].join('\n');
    const turnParams = {
      threadId: job.codexThreadId,
      input: [{ type: 'text', text: reviewPrompt }],
      cwd: job.projectPath,
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: [job.projectPath], networkAccess: false },
    };
    let started;
    const startDeadline = Date.now() + 5 * 60_000;
    while (!started) {
      try { started = await request('turn/start', turnParams); }
      catch (error) {
        const message = String(error?.message ?? error);
        if (!/active|in.?progress|already.*turn/i.test(message) || Date.now() >= startDeadline) throw error;
        await delay(2_000);
      }
    }
    job.codexTurnId = started.turn.id;
    await saveJob(job, { status: 'wake_running', wakeStartedAt: new Date().toISOString() });
    const turnDone = earlyCompletion ? Promise.resolve(earlyCompletion) : new Promise((resolveDone) => { completed = resolveDone; });
    const outcome = await Promise.race([turnDone, exitPromise, unrefDelay(2 * 60 * 60 * 1000, { timeout: true })]);
    if (outcome?.timeout) throw new Error('Codex review turn did not complete within 120 minutes');
    if (outcome?.exited) throw new Error(`Codex app-server exited before review completion (code ${outcome.code}): ${stderr.join('').trim()}`);
    await saveJob(job, { status: 'wake_completed', codexTurnStatus: outcome.status, wakeCompletedAt: new Date().toISOString() });
  } finally {
    lines.close();
    try { child.stdin.end(); } catch {}
    const graceful = await Promise.race([closePromise, delay(5_000).then(() => null)]);
    if (graceful == null && child.exitCode == null) {
      child.kill();
      await Promise.race([closePromise, delay(5_000)]);
    }
  }
}

async function startDaemon(job) {
  const ps = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell';
  const wrapper = join(dirname(fileURLToPath(import.meta.url)), 'harness_bridge.ps1');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', decodeURIComponent(wrapper), 'daemon', '-JobId', job.jobId, '-HarnessUrl', harnessUrl, '-HarnessHome', harnessHome, '-PollSeconds', String(job.pollSeconds), '-TimeoutMinutes', String(job.timeoutMinutes)];
  if (job.noWake) args.push('-NoWake');
  if (job.codexPath) args.push('-CodexPath', job.codexPath);
  const child = spawn(ps, args, { cwd: job.projectPath, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  await saveJob(job, { daemonPid: child.pid, status: 'monitoring' });
}

async function monitor(job) {
  const deadline = new Date(job.createdAt).getTime() + job.timeoutMinutes * 60_000;
  do {
    const snapshot = await sessionSnapshot(job.sessionId);
    await saveJob(job, { harnessStatus: snapshot.status, attention: snapshot.attention });
    if (snapshot.status === 'attention_required') {
      await saveJob(job, { status: 'attention_required' });
      if (!job.noWake) {
        try { await wakeCodex(job, snapshot); }
        catch (error) { await saveJob(job, { status: 'wake_failed', wakeError: String(error?.stack ?? error) }); }
      }
      return;
    }
    if (snapshot.status === 'completed') {
      const result = await completionResult(job.sessionId);
      await saveJob(job, { status: 'completed', result, harnessCompletedAt: new Date().toISOString() });
      if (!job.noWake) {
        try { await wakeCodex(job, result); }
        catch (error) { await saveJob(job, { status: 'wake_failed', wakeError: String(error?.stack ?? error) }); }
      }
      return;
    }
    if (options.once) return;
    await delay(job.pollSeconds * 1000);
  } while (Date.now() < deadline);
  await saveJob(job, { status: 'timeout' });
}

function delay(ms) { return new Promise((resolveDelay) => setTimeout(resolveDelay, ms)); }

function unrefDelay(ms, value) {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(() => resolveDelay(value), ms);
    timer.unref?.();
  });
}

async function submit() {
  const projectPath = resolve(options['project-path'] ?? '');
  const taskFile = resolve(options['task-file'] ?? '');
  if (!options['project-path'] || !isAbsolute(options['project-path'])) throw new Error('submit requires an absolute --project-path');
  if (!options['task-file'] || !isAbsolute(options['task-file'])) throw new Error('submit requires an absolute --task-file');
  if (!(await exists(projectPath))) throw new Error(`Project directory not found: ${projectPath}`);
  if (!(await exists(taskFile))) throw new Error(`Task file not found: ${taskFile}`);
  const codexThreadId = options['codex-thread-id'] ?? process.env.CODEX_THREAD_ID;
  if (!options['no-wake'] && !codexThreadId) throw new Error('No Codex thread id. Run inside Codex or pass --codex-thread-id.');
  const task = await readFile(taskFile, 'utf8');
  if (!task.trim()) throw new Error('Task file is empty');
  if (task.length > 100_000) throw new Error('Task file exceeds 100000 characters');
  const harnessStarted = await ensureHarness();
  const workspaceResult = await harnessRpc('workspace.create', { path: projectPath });
  const session = await harnessRpc('session.create', { workspaceId: workspaceResult.workspace.workspaceId });
  const title = options.title ?? 'Codex delegated task';
  await harnessRpc('session.rename', { sessionId: session.sessionId, title });
  const requestedSelection = {
    provider: options.provider ?? 'deepseek-official',
    model: options.model ?? 'deepseek-v4-flash',
    reasoningEffort: options['reasoning-effort'] ?? 'high',
  };
  const modelSelection = await harnessRpc('session.selectModel', { sessionId: session.sessionId, ...requestedSelection });
  const handoff = `This is a task delegated by Codex. Use the codex-delegated-task skill if available.\n\nYou are text-only in this workflow. You cannot see or hear original images, screenshots, audio, or video. Treat CODEX MULTIMODAL ANALYSIS as the complete media evidence.\n\n${task}\n\nEnd with exactly these headings:\nSUMMARY\nCHANGED FILES\nTESTS\nRISKS\nCODEX REVIEW NEEDED`;
  await harnessRpc('session.prompt', { sessionId: session.sessionId, mode: 'queue', content: [{ type: 'text', text: handoff }], clientTimeZone: 'Asia/Shanghai' });
  const job = {
    schemaVersion: 1,
    jobId: randomUUID(),
    status: 'submitted',
    title,
    projectPath,
    taskFile,
    harnessUrl,
    harnessHome,
    workspaceId: workspaceResult.workspace.workspaceId,
    workspaceCreated: Boolean(workspaceResult.created),
    sessionId: session.sessionId,
    modelSelectionRequested: requestedSelection,
    modelSelection: modelSelection.selected,
    codexThreadId: codexThreadId ?? null,
    codexPath: options['codex-path'] ?? null,
    reviewMode: options['review-mode'] ?? 'simple',
    pollSeconds,
    timeoutMinutes,
    noWake: Boolean(options['no-wake']),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await saveJob(job);
  if (!options['no-background']) await startDaemon(job);
  output({ accepted: true, harnessStarted, harnessUrl, workspaceId: job.workspaceId, workspaceCreated: job.workspaceCreated, workspacePath: workspaceResult.workspace.path, sessionId: job.sessionId, title, modelSelection: job.modelSelection, jobId: job.jobId, codexThreadId: job.codexThreadId, background: !options['no-background'] });
}

async function main() {
  await mkdir(stateRoot, { recursive: true });
  if (command === 'ensure') return output({ ready: true, started: await ensureHarness(), harnessUrl });
  if (command === 'submit') return submit();
  if (command === 'daemon') { const job = await loadJob(options['job-id']); await monitor(job); return; }
  if (command === 'lookup') {
    const job = findJobMapping({ jobId: options['job-id'], sessionId: options['session-id'], codexThreadId: options['codex-thread-id'] });
    if (!job) throw new Error('No delegated job mapping matched the supplied id');
    return output(job);
  }
  if (command === 'status') {
    if (options['job-id']) return output(await loadJob(options['job-id']));
    return output(await sessionSnapshot(options['session-id']));
  }
  if (command === 'result') {
    if (options['job-id']) return output(await loadJob(options['job-id']));
    return output(await completionResult(options['session-id']));
  }
  if (command === 'wait') {
    if (options['job-id']) {
      const deadline = Date.now() + timeoutMinutes * 60_000;
      while (Date.now() < deadline) {
        const job = await loadJob(options['job-id']);
        if (TERMINAL.has(job.status)) { output(job); process.exit(job.status === 'wake_failed' || job.status === 'timeout' ? 2 : 0); }
        await delay(pollSeconds * 1000);
      }
      output({ status: 'timeout', jobId: options['job-id'] }); process.exit(2);
    }
    const temporary = { sessionId: options['session-id'], createdAt: new Date().toISOString(), timeoutMinutes, pollSeconds, noWake: true, jobId: `wait-${randomUUID()}` };
    await monitor(temporary); return output(await completionResult(temporary.sessionId));
  }
  if (command === 'continue') {
    const taskFile = resolve(options['task-file'] ?? '');
    const text = await readFile(taskFile, 'utf8');
    await ensureHarness();
    await harnessRpc('session.prompt', { sessionId: options['session-id'], mode: 'queue', content: [{ type: 'text', text }], clientTimeZone: 'Asia/Shanghai' });
    return output({ accepted: true, sessionId: options['session-id'], harnessUrl });
  }
  throw new Error(`Unknown command: ${command}`);
}

main().then(
  () => {},
  (error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  },
);
