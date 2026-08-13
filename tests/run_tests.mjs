import { spawn } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

const root = resolve(import.meta.dirname, '..');
const skill = join(root, 'codex-deepseek-delegator');
const bridge = join(skill, 'scripts', 'harness_bridge.mjs');
const mockHarness = join(import.meta.dirname, 'mock_harness.mjs');
const mockCodex = join(import.meta.dirname, 'mock_codex_app_server.mjs');
const taskFile = join(import.meta.dirname, 'smoke_task.md');
const tempRoot = join(import.meta.dirname, '.tmp');

function run(executable, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(executable, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', rejectRun);
    child.once('exit', (code) => code === 0 ? resolveRun(stdout) : rejectRun(new Error(`${executable} exited ${code}\n${stderr}\n${stdout}`)));
  });
}

function startHarness(port, mode, sessionId, workspaceId) {
  return new Promise((resolveStart, rejectStart) => {
    const args = [mockHarness, String(port), mode];
    if (sessionId) args.push(sessionId, workspaceId);
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', rejectStart);
    child.once('exit', (code) => rejectStart(new Error(`mock harness exited ${code}: ${stderr}`)));
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('READY')) resolveStart(child);
    });
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function rpcDirect(port, method, payload = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ type: 'client-request', rpcId: `direct-${method}`, method, payload }),
  });
  if (!response.ok) throw new Error(`direct ${method} returned HTTP ${response.status}`);
  const body = await response.json();
  if (!body.result?.ok) throw new Error(`direct ${method} failed: ${JSON.stringify(body.result?.error)}`);
  return body.result.value;
}

async function assertModelSelection(port, mode, expected) {
  const { calls, selected } = await rpcDirect(port, 'test.calls');
  const selectIdx = calls.indexOf('session.selectModel');
  const promptIdx = calls.indexOf('session.prompt');
  assert(selectIdx !== -1, `${mode}: session.selectModel was never called`);
  assert(promptIdx !== -1 && selectIdx < promptIdx, `${mode}: session.selectModel must precede the first session.prompt; calls=[${calls.join(',')}]`);
  assert(selected?.provider === expected.provider && selected?.model === expected.model && selected?.reasoningEffort === expected.reasoningEffort,
    `${mode}: session.selectModel payload is ${JSON.stringify(selected)}, expected ${JSON.stringify(expected)}`);
}

async function scenario(port, mode) {
  const harnessHome = join(tempRoot, mode);
  const log = join(harnessHome, 'codex.jsonl');
  await mkdir(harnessHome, { recursive: true });
  const server = await startHarness(port, mode);
  try {
    const common = ['--harness-url', `http://127.0.0.1:${port}`, '--harness-home', harnessHome, '--poll-seconds', '2', '--timeout-minutes', '2'];
    const submitted = JSON.parse(await run(process.execPath, [bridge, 'submit', '--project-path', resolve(import.meta.dirname), '--task-file', taskFile, '--codex-thread-id', 'thread-mock-1', '--no-background', ...common]));
    assert(submitted.accepted && submitted.jobId && submitted.sessionId === 'session-mock-1', `${mode}: invalid submit result`);
    assert(submitted.modelSelection?.provider === 'deepseek-official' && submitted.modelSelection?.model === 'deepseek-v4-flash' && submitted.modelSelection?.reasoningEffort === 'high', `${mode}: default model selection is invalid`);
    assert(submitted.modelSelectionRequested?.provider === 'deepseek-official' && submitted.modelSelectionRequested?.model === 'deepseek-v4-flash' && submitted.modelSelectionRequested?.reasoningEffort === 'high', `${mode}: requested default model selection is invalid`);
    await assertModelSelection(port, mode, { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' });
    await run(process.execPath, [bridge, 'daemon', '--job-id', submitted.jobId, ...common], {
      env: { ...process.env, CODEX_BRIDGE_TEST_APP_SERVER: mockCodex, CODEX_BRIDGE_TEST_LOG: log },
    });
    const job = JSON.parse(await readFile(join(harnessHome, 'bridge', 'jobs', `${submitted.jobId}.json`), 'utf8'));
    assert(job.status === 'wake_completed', `${mode}: expected wake_completed, received ${job.status}`);
    assert(job.codexTurnStatus === 'completed', `${mode}: Codex completion was not recorded`);
    if (mode === 'complete') assert(job.result?.finalResponse?.includes('mock complete'), 'completion response was not persisted');
    if (mode === 'attention') assert(job.harnessStatus === 'attention_required' && job.attention?.type === 'question', 'question state was not persisted');
    const database = new DatabaseSync(join(harnessHome, 'bridge', 'bridge.sqlite3'));
    const mapping = database.prepare('SELECT * FROM delegated_jobs WHERE job_id = ?').get(submitted.jobId);
    database.close();
    assert(mapping.codex_thread_id === 'thread-mock-1' && mapping.harness_workspace_id === 'workspace-mock-1' && mapping.harness_session_id === 'session-mock-1', `${mode}: SQLite id mapping is invalid`);
    assert(mapping.status === 'wake_completed', `${mode}: SQLite status was not updated`);
    const lookup = JSON.parse(await run(process.execPath, [bridge, 'lookup', '--codex-thread-id', 'thread-mock-1', ...common]));
    assert(lookup.jobId === submitted.jobId, `${mode}: lookup by Codex thread id failed`);
    const messages = (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
    const methods = messages.map((message) => message.method).filter(Boolean);
    assert(methods.includes('initialize') && methods.includes('initialized') && methods.includes('thread/resume') && methods.includes('turn/start'), `${mode}: incomplete App Server lifecycle ${methods.join(',')}`);
    const turn = messages.find((message) => message.method === 'turn/start');
    assert(turn.params.approvalPolicy === 'never', `${mode}: review turn must not auto-approve`);
    assert(turn.params.sandboxPolicy?.networkAccess === false, `${mode}: review turn must disable network`);
    if (mode === 'attention') assert(turn.params.input[0].text.includes('needs user input'), 'attention wake prompt is missing');
  } finally {
    server.kill();
  }
}

async function scenarioOverride(port) {
  const harnessHome = join(tempRoot, 'override');
  await mkdir(harnessHome, { recursive: true });
  const server = await startHarness(port, 'complete', 'session-mock-2', 'workspace-mock-2');
  try {
    const common = ['--harness-url', `http://127.0.0.1:${port}`, '--harness-home', harnessHome, '--poll-seconds', '2', '--timeout-minutes', '2'];
    const submitted = JSON.parse(await run(process.execPath, [bridge, 'submit', '--project-path', resolve(import.meta.dirname), '--task-file', taskFile, '--codex-thread-id', 'thread-mock-2', '--no-background', '--provider', 'deepseek-official', '--model', 'deepseek-v4-pro', '--reasoning-effort', 'max', ...common]));
    assert(submitted.accepted && submitted.sessionId === 'session-mock-2', 'override: invalid submit result');
    assert(submitted.modelSelection?.provider === 'deepseek-official' && submitted.modelSelection?.model === 'deepseek-v4-pro' && submitted.modelSelection?.reasoningEffort === 'max', `override: explicit selection was not applied: ${JSON.stringify(submitted.modelSelection)}`);
    assert(submitted.modelSelectionRequested?.model === 'deepseek-v4-pro' && submitted.modelSelectionRequested?.reasoningEffort === 'max', 'override: requested selection was not recorded');
    await assertModelSelection(port, 'override', { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max' });
    const log = join(harnessHome, 'codex.jsonl');
    await run(process.execPath, [bridge, 'daemon', '--job-id', submitted.jobId, ...common], {
      env: { ...process.env, CODEX_BRIDGE_TEST_APP_SERVER: mockCodex, CODEX_BRIDGE_TEST_LOG: log },
    });
    const job = JSON.parse(await readFile(join(harnessHome, 'bridge', 'jobs', `${submitted.jobId}.json`), 'utf8'));
    assert(job.status === 'wake_completed', `override: expected wake_completed, received ${job.status}`);
    assert(job.modelSelection?.model === 'deepseek-v4-pro' && job.modelSelection?.reasoningEffort === 'max', 'override: persisted job selection is wrong');
  } finally {
    server.kill();
  }
}

await rm(tempRoot, { recursive: true, force: true });
await scenario(32181, 'complete');
await scenario(32182, 'attention');
await scenarioOverride(32183);
process.stdout.write('bridge-tests-ok\n');
