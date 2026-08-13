import http from 'node:http';
import { WebSocketServer } from 'ws';

const port = Number(process.argv[2]);
const mode = process.argv[3] ?? 'complete';
const sessionId = process.argv[4] ?? 'session-mock-1';
const workspaceId = process.argv[5] ?? 'workspace-mock-1';
const workspace = { workspaceId, path: process.cwd(), title: 'Mock', sessionIds: [sessionId], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
let selectedModel = null;
const calls = [];

const events = mode === 'complete' ? [
  { type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } },
  { type: 'assistant/message', seq: 2, time: Date.now(), data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'SUMMARY\nmock complete\nCHANGED FILES\nNone\nTESTS\nmock passed\nRISKS\nNone\nCODEX REVIEW NEEDED\nsimple' }] } } },
  { type: 'turn/end', seq: 3, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } },
] : [{ type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } }];

function value(method) {
  if (method === 'test.calls') return { calls, selected: selectedModel };
  if (method === 'workspace.list') return { items: [workspace], archivedSessionIds: [] };
  if (method === 'workspace.create') return { workspace, created: false };
  if (method === 'session.create') return { sessionId };
  if (method === 'session.rename') return {};
  if (method === 'session.prompt') {
    if (!selectedModel) throw new Error('session.prompt called before session.selectModel');
    return {};
  }
  if (method === 'session.selectModel') {
    selectedModel = globalThis.lastPayload;
    return { selected: { provider: selectedModel.provider, model: selectedModel.model, reasoningEffort: selectedModel.reasoningEffort } };
  }
  if (method === 'session.list') return { items: [{ sessionId, updatedAt: Date.now(), running: mode === 'attention', blank: false, cwd: process.cwd(), projections: { asOfSeq: 3, values: {} } }] };
  if (method === 'session.history') return { events: events.map((event) => ({ event })) };
  throw new Error(`unexpected method ${method}`);
}

const server = http.createServer(async (request, response) => {
  if (request.method !== 'POST' || !request.url?.startsWith('/api/')) { response.writeHead(404).end(); return; }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  globalThis.lastPayload = body.payload;
  calls.push(body.method);
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: value(body.method) } }));
});

const sockets = new WebSocketServer({ noServer: true });
server.on('upgrade', (request, socket, head) => {
  if (request.url !== '/api/events.mux') { socket.destroy(); return; }
  sockets.handleUpgrade(request, socket, head, (ws) => {
    if (mode === 'attention') {
      ws.send(JSON.stringify({ type: 'server-request', rpcId: 'question-rpc-1', method: 'question/requested', payload: { type: 'question/requested', sessionId, questions: [{ id: 'q1', question: 'Choose a test mode' }] } }));
    }
  });
});

server.listen(port, '127.0.0.1', () => process.stdout.write(`READY ${port}\n`));
