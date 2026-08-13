import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';

const log = process.env.CODEX_BRIDGE_TEST_LOG;
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const message = JSON.parse(line);
  if (log) appendFileSync(log, `${JSON.stringify(message)}\n`, 'utf8');
  if (message.method === 'initialize') process.stdout.write(`${JSON.stringify({ id: message.id, result: { userAgent: 'mock' } })}\n`);
  else if (message.method === 'thread/resume') process.stdout.write(`${JSON.stringify({ id: message.id, result: { thread: { id: message.params.threadId } } })}\n`);
  else if (message.method === 'turn/start') {
    process.stdout.write(`${JSON.stringify({ id: message.id, result: { turn: { id: 'turn-mock-1', status: 'inProgress', items: [], error: null } } })}\n`);
    setTimeout(() => process.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-mock-1', status: 'completed', items: [], error: null } } })}\n`), 25);
  }
}
