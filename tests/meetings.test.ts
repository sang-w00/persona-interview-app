import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { createApp } from '../server/app';
import { Store } from '../server/store';
import { TavusClient, TavusError, meetingContext, meetingPrompt } from '../server/tavus';
import { defaultSetup, meetingPlatform, policyFor, presetPanel, SetupSchema, StartSchema, type Capabilities, type MeetingRun, type SavedPanel, type Setup } from '../shared/contracts';
import type { InterviewDocument } from '../shared/types';

function provider() {
  const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
  const pals: { pal_id: string; layers: unknown }[] = [];
  const conversations: { conversation_id: string; conversation_name: string; status: string; events: { event_type: string; timestamp?: string; properties?: Record<string, unknown> }[] }[] = [];
  let studioVoice = '';
  let loseConversation = false, losePal = false, rejection = 0, failEnd = false, failStatus = false, loseEnd = false;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = init?.method || 'GET', body = init?.body ? JSON.parse(String(init.body)) : {};
    assert.equal(url.origin, 'https://tavusapi.com'); assert.equal(init?.redirect, 'manual'); assert.equal(new Headers(init?.headers).get('x-api-key'), 'test-key');
    calls.push({ path: url.pathname, method, body });
    if (rejection) return Response.json({ error: 'SECRET upstream details' }, { status: rejection });
    if (url.pathname === '/v2/faces') return Response.json({ data: [{ face_id: 'face_ready', face_name: 'Ready face', status: 'completed' }, { face_id: 'face_pending', face_name: 'Pending face', status: 'training' }] });
    if (url.pathname === '/v2/pals/lee' && method === 'GET') return Response.json({ pal_id: 'lee', pal_name: '이 대표', default_face_id: 'r8495a788aa1', system_prompt: 'Use the conversation language.' });
    if (url.pathname === '/v2/pals/studio' && method === 'GET') return Response.json({ pal_id: 'studio', pal_name: '박 과장', default_face_id: 'face_ready', layers: { tts: { voice_id: studioVoice, tts_engine: 'tavus-auto' } }, system_prompt: 'Use the current conversation context.' });
    if (url.pathname === '/v2/pals/studio' && method === 'PATCH') {
      const op = body.at(-1);
      assert.equal(op.path, '/layers/tts/voice_id');
      studioVoice = op.op === 'remove' ? '' : op.value;
      return Response.json({});
    }
    if (url.pathname === '/v2/pals' && method === 'POST') {
      const pal = { pal_id: `pal_${pals.length + 1}`, layers: body.layers }; pals.push(pal);
      if (losePal) { losePal = false; throw new Error('lost after commit'); } return Response.json(pal);
    }
    if (url.pathname === '/v2/pals') return Response.json({ data: pals });
    if (url.pathname.startsWith('/v2/pals/') && method === 'PATCH') return Response.json({});
    if (url.pathname === '/v2/conversations' && method === 'POST') {
      const conversation = { conversation_id: `conversation_${conversations.length + 1}`, conversation_name: String(body.conversation_name), status: 'active', events: [] }; conversations.push(conversation);
      if (loseConversation) { loseConversation = false; throw new Error('lost after commit'); } return Response.json(conversation);
    }
    if (url.pathname === '/v2/conversations') return Response.json({ data: conversations });
    const conversation = conversations.find(c => url.pathname.startsWith(`/v2/conversations/${c.conversation_id}`));
    if (conversation && url.pathname.endsWith('/end') && method === 'POST') {
      if (failEnd) throw new Error('lost end'); conversation.status = 'ended';
      if (loseEnd) throw new Error('lost end after commit');
      return new Response(null, { status: 200 });
    }
    if (conversation && method === 'GET') { assert.equal(url.searchParams.get('verbose'), 'true'); if (failStatus) throw new Error('status unavailable'); return Response.json(conversation); }
    throw new Error(`Unexpected request ${method} ${url.pathname}`);
  };
  return { calls, pals, conversations, fetcher, loseConversation: () => { loseConversation = true; }, losePal: () => { losePal = true; }, reject: (status: number) => { rejection = status; }, failEnd: () => { failEnd = true; }, failStatus: () => { failStatus = true; }, loseEnd: () => { loseEnd = true; } };
}
function client(base: string) {
  let cookie = '';
  return async <T = Record<string, unknown>>(path: string, options: { method?: string; json?: unknown; raw?: string; headers?: Record<string, string> } = {}) => {
    const headers = new Headers(options.headers); if (cookie) headers.set('Cookie', cookie); if (options.json !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetch(`${base}/api${path}`, { method: options.method || 'GET', headers, body: options.json === undefined ? options.raw : JSON.stringify(options.json) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0];
    return { status: response.status, body: await response.json() as T };
  };
}
async function withApp(run: (request: ReturnType<typeof client>, other: ReturnType<typeof client>, mock: ReturnType<typeof provider>) => Promise<void>) {
  const names = ['TAVUS_API_KEY', 'TAVUS_FACE_ID', 'TAVUS_STUDIO_PAL_IDS', 'ADMIN_KEY', 'APP_ACCESS_TOKEN', 'APP_ORIGIN'], env = names.map(name => [name, process.env[name]] as const);
  names.forEach(name => delete process.env[name]); process.env.TAVUS_API_KEY = 'test-key'; process.env.TAVUS_FACE_ID = 'face_default';
  const store = new Store(':memory:'), mock = provider(); let server: Server | undefined;
  try {
    server = await new Promise<Server>((resolve, reject) => { const s = createApp(store, new TavusClient(mock.fetcher)).listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    const address = server.address(); assert.ok(address && typeof address !== 'string'); const base = `http://127.0.0.1:${address.port}`;
    await run(client(base), client(base), mock);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); } store.close();
    for (const [name, value] of env) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
function input() {
  const setup = defaultSetup(); setup.participantName = '지원자'; setup.target.role = '백엔드 개발자'; setup.target.durationMin = 20;
  setup.panel[1].faceId = 'face_ready'; setup.panel[1].attributes.expertise = '분산 시스템';
  return { requestId: randomUUID(), setup, meetingUrl: 'https://us06web.zoom.us/j/12345678901?pwd=keep%2Bpassword', consent: true };
}

test('default fetch keeps the runtime receiver instead of invoking it on the Tavus client', async () => {
  const previousFetch = globalThis.fetch, previousKey = process.env.TAVUS_API_KEY;
  const requests: string[] = [];
  process.env.TAVUS_API_KEY = 'test-key';
  globalThis.fetch = async function (this: unknown, input, init) {
    // Cloudflare's native fetch rejects a class instance as its receiver.
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation: incorrect this reference');
    // Unlike Node, Workers reject redirect:error before sending a request.
    if (init?.redirect === 'error') throw new TypeError('Invalid redirect value: error');
    assert.equal(init?.redirect, 'manual');
    requests.push(String(input));
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'test-key');
    return Response.json({ data: [{ face_id: 'face_ready', face_name: 'Ready face', status: 'completed' }] });
  };
  try {
    assert.deepEqual(await new TavusClient().faces(), [{ id: 'face_ready', name: 'Ready face' }]);
    assert.deepEqual(requests, ['https://tavusapi.com/v2/faces?limit=100&page=1']);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.TAVUS_API_KEY; else process.env.TAVUS_API_KEY = previousKey;
  }
});

test('provider redirects never forward credentials and mutating redirect results stay uncertain', async () => {
  const previousKey = process.env.TAVUS_API_KEY;
  process.env.TAVUS_API_KEY = 'test-key';
  const requests: { url: string; method: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, 'manual');
    requests.push({ url: String(input), method: init?.method || 'GET' });
    return new Response(null, { status: 302, headers: { Location: 'https://foreign.invalid/redirect-target' } });
  };
  try {
    const client = new TavusClient(fetcher);
    await assert.rejects(client.faces(), error => error instanceof TavusError && error.status === 502 && error.uncertain === false);
    assert.deepEqual(requests, [{ url: 'https://tavusapi.com/v2/faces?limit=100&page=1', method: 'GET' }]);
    await assert.rejects(client.createPal(input().setup, 'persona-test'), error => error instanceof TavusError && error.status === 502 && error.uncertain === true);
    assert.deepEqual(requests, [
      { url: 'https://tavusapi.com/v2/faces?limit=100&page=1', method: 'GET' },
      { url: 'https://tavusapi.com/v2/pals', method: 'POST' },
    ]);
  } finally {
    if (previousKey === undefined) delete process.env.TAVUS_API_KEY; else process.env.TAVUS_API_KEY = previousKey;
  }
});

test('original planning contracts support four types, three levels, 1–3 personas, and 5–60 minute custom durations', () => {
  for (const type of ['job', 'grad', 'defense', 'general'] as const) {
    const panel = presetPanel(type), setup = { ...defaultSetup(), interviewType: type, panel, selectedInterviewerId: panel[0].interviewerId };
    assert.equal(SetupSchema.safeParse(setup).success, true); assert.ok(panel.length >= 1 && panel.length <= 3);
  }
  const setup = input().setup; setup.target.durationMin = 60; assert.equal(SetupSchema.safeParse(setup).success, true);
  setup.target.durationMin = 61; assert.equal(SetupSchema.safeParse(setup).success, false);
  setup.target.durationMin = 4; assert.equal(SetupSchema.safeParse(setup).success, false);
  assert.equal(SetupSchema.safeParse({ ...setup, panel: [] }).success, false);
  const p = input().setup.panel[1]; assert.equal(policyFor(p).maxFollowUps, 2); assert.equal(policyFor(p).rebuttal, 'high');
  p.attributes.depth = 1; p.attributes.strictness = 1; assert.equal(policyFor(p).maxFollowUps, 0); assert.equal(policyFor(p).rebuttal, 'low');
});

test('URL and consent contracts reject hostile hosts and preserve Zoom passwords', () => {
  for (const value of ['https://zoom.us/j/123?pwd=xx', 'https://company.zoom.us/my/team', 'https://meet.google.com/abc-defg-hij?authuser=0']) assert.ok(meetingPlatform(value));
  for (const value of ['http://zoom.us/j/123', 'https://zoom.us.evil.test/j/123', 'https://evilzoom.us/j/123', 'https://user:pass@zoom.us/j/123', 'https://zoom.us:444/j/123', 'https://meet.google.com/lookup/test', 'javascript:alert(1)']) assert.equal(meetingPlatform(value), null);
  const value = input(); assert.equal(StartSchema.parse(value).meetingUrl, value.meetingUrl);
  assert.equal(StartSchema.safeParse({ ...value, consent: false }).success, false);
  assert.equal(StartSchema.safeParse({ ...value, setup: { ...value.setup, participantName: '' } }).success, false);
});

test('persona attributes map to one selected interviewer and excluded items never enter the Tavus context', () => {
  const setup = input().setup;
  setup.items = [{ id: randomUUID(), title: 'Kept item', summary: '', quote: '실제로 설계한 비교 실험입니다.', probePoints: [], priority: 'must' }, { id: randomUUID(), title: 'EXCLUDED', summary: '', quote: 'DO NOT TRANSMIT', probePoints: [], priority: 'exclude' }];
  const context = meetingContext(setup); assert.match(context, /비교 실험/); assert.doesNotMatch(context, /EXCLUDED|DO NOT TRANSMIT/);
  const parsed = JSON.parse(context.split('<APPLICANT_PROFILE>\n')[1].split('\n</APPLICANT_PROFILE>')[0]); assert.equal(parsed.items.length, 1);
  const prompt = meetingPrompt(setup); assert.match(prompt, /김 팀장/); assert.doesNotMatch(prompt, /이 과장/); assert.match(prompt, /분산 시스템/); assert.match(prompt, /at most 2 consecutive/); assert.match(prompt, /Do not give numerical scores/);
});

test('draft, document and saved persona configurations persist and isolate same-name participants', async () => withApp(async (request, other) => {
  const caps = await request<Capabilities>('/config'), second = await other<Capabilities>('/config'); assert.notEqual(caps.body.participantId, second.body.participantId); assert.doesNotMatch(JSON.stringify(caps.body), /test-key/); assert.equal(caps.body.faces.length, 1);
  const setup = input().setup; assert.equal((await request('/draft', { method: 'PUT', json: setup })).status, 200); assert.deepEqual((await request<Setup>('/draft')).body, setup); assert.equal((await other('/draft')).body, null);
  const saved = await request<SavedPanel>('/panels', { method: 'POST', json: { name: '연구 면접', panel: setup.panel, selectedInterviewerId: setup.selectedInterviewerId } }); assert.equal(saved.status, 201); assert.equal((await other<SavedPanel[]>('/panels')).body.length, 0);
  const doc = await request<InterviewDocument>('/documents?name=resume.md', { method: 'POST', raw: '# 실험\n분산 시스템에서 직접 설계한 비교 실험의 결과입니다.', headers: { 'Content-Type': 'application/octet-stream' } }); assert.equal(doc.status, 201); assert.match(doc.body.text, /비교 실험/); assert.equal((await other<InterviewDocument[]>('/documents')).body.length, 0);
  await other(`/documents/${doc.body.id}`, { method: 'DELETE' }); assert.equal((await request<InterviewDocument[]>('/documents')).body.length, 1);
  await request(`/panels/${saved.body.id}`, { method: 'DELETE' }); assert.equal((await request<SavedPanel[]>('/panels')).body.length, 0);
}));

test('dispatch is idempotent, validates source quotes, preserves 20-minute duration and reuses the conferencing PAL', async () => withApp(async (request, other, mock) => {
  const doc = (await request<InterviewDocument>('/documents?name=research.md', { method: 'POST', raw: '# 연구 경험\n분산 시스템의 비교 기준을 정하고 실험을 직접 설계했습니다.', headers: { 'Content-Type': 'application/octet-stream' } })).body;
  const value = input(); value.setup.documentIds = [doc.id]; value.setup.items = [{ id: randomUUID(), title: '내 연구', summary: '', quote: doc.segments[0].text, sourceDoc: doc.id, sourceSegment: doc.segments[0].id, probePoints: ['본인의 기여'], priority: 'must' }];
  const forged = structuredClone(value); forged.setup.items[0].quote = '문서에 없는 조작된 인용문'; assert.equal((await request('/meetings', { method: 'POST', json: forged })).status, 400); assert.equal(mock.calls.length, 0);
  assert.equal((await other('/meetings', { method: 'POST', json: value })).status, 400);
  const created = await request<MeetingRun>('/meetings', { method: 'POST', json: value }); assert.equal(created.status, 201); assert.equal(created.body.state, 'requested');
  await request('/meetings', { method: 'POST', json: value }); assert.equal(mock.conversations.length, 1); assert.equal(mock.pals.length, 1);
  const pal = mock.calls.find(c => c.path === '/v2/pals' && c.method === 'POST')!; assert.equal(pal.body.pipeline_mode, 'full'); assert.equal(pal.body.default_face_id, 'face_ready'); assert.match(String(pal.body.system_prompt), /김 팀장/);
  const conversation = mock.calls.find(c => c.path === '/v2/conversations' && c.method === 'POST')!; assert.equal(conversation.body.meeting_url, value.meetingUrl); assert.equal((conversation.body.properties as Record<string, unknown>).max_call_duration, 1200); assert.equal((conversation.body.properties as Record<string, unknown>).enable_recording, false); assert.match(String(conversation.body.conversational_context), /비교 기준/);
  assert.equal((await other(`/meetings/${created.body.id}`)).status, 404);
  assert.equal((await request('/meetings', { method: 'POST', json: input() })).status, 409); assert.equal((await request('/data', { method: 'DELETE' })).status, 409); assert.equal((await request(`/meetings/${created.body.id}`, { method: 'DELETE' })).status, 409);
  await request(`/meetings/${created.body.id}/end`, { method: 'POST' }); await request(`/meetings/${created.body.id}/end`, { method: 'POST' }); assert.equal(mock.calls.filter(c => c.path.endsWith('/end')).length, 1);
  const next = await request<MeetingRun>('/meetings', { method: 'POST', json: input() }); assert.equal(next.body.state, 'requested'); assert.equal(mock.pals.length, 1); assert.ok(mock.calls.some(c => c.method === 'PATCH'));
}));

test('lost creation response recovers by unique name, joins only after an event and retains actual transcript data', async () => withApp(async (request, _other, mock) => {
  mock.loseConversation(); const value = input();
  const created = await request<MeetingRun>('/meetings', { method: 'POST', json: value }); assert.equal(created.body.state, 'uncertain'); assert.equal(created.body.conversationId, undefined);
  await request('/meetings', { method: 'POST', json: value }); assert.equal(mock.conversations.length, 1);
  mock.conversations[0].events.push({ event_type: 'system.pal_joined', timestamp: '2026-11-06T00:00:00Z' });
  const recovered = await request<MeetingRun>(`/meetings/${created.body.id}/sync`, { method: 'POST' }); assert.equal(recovered.body.state, 'joined'); assert.equal(recovered.body.conversationId, 'conversation_1'); assert.equal(mock.conversations.length, 1);
  mock.conversations[0].status = 'ended'; mock.conversations[0].events.push({ event_type: 'application.transcription_ready', properties: { transcript: [{ role: 'user', content: '직접 비교 실험을 설계했습니다.' }, { role: 'system', content: 'PRIVATE DEBUG' }] } });
  const ended = await request<MeetingRun>(`/meetings/${created.body.id}/sync`, { method: 'POST' }); assert.equal(ended.body.state, 'ended'); assert.equal(ended.body.transcript.length, 1); assert.doesNotMatch(JSON.stringify(ended.body), /PRIVATE DEBUG/);
  mock.conversations[0].status = 'active'; assert.equal((await request<MeetingRun>(`/meetings/${created.body.id}/sync`, { method: 'POST' })).body.state, 'ended');
}));

test('ambiguous PAL create is recovered without allocating a second conferencing identity', async () => withApp(async (request, _other, mock) => {
  mock.losePal(); assert.equal((await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body.state, 'failed'); assert.equal(mock.conversations.length, 0);
  assert.equal((await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body.state, 'requested'); assert.equal(mock.pals.length, 1); assert.equal(mock.conversations.length, 1);
}));

test('missing credentials, rejected origins and access tokens fail before external calls', async () => withApp(async (request, _other, mock) => {
  delete process.env.TAVUS_API_KEY; assert.equal((await request('/meetings', { method: 'POST', json: input() })).status, 503); assert.equal(mock.calls.length, 0);
  assert.equal((await request('/draft', { headers: { Origin: 'https://foreign.test' } })).status, 403);
  process.env.APP_ACCESS_TOKEN = 'private-app-token'; assert.equal((await request('/draft')).status, 401); assert.equal((await request('/draft', { headers: { 'X-App-Token': 'private-app-token' } })).status, 200);
  assert.doesNotMatch(JSON.stringify((await request('/config')).body), /private-app-token/);
}));

test('join failures, unconfirmed end and upstream errors remain explicit without disclosing debug bodies', async () => withApp(async (request, _other, mock) => {
  const first = (await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body;
  mock.conversations[0].events.push({ event_type: 'system.shutdown', properties: { reason: 'bot_could_not_join_meeting_it_was_probably_ended' } });
  assert.equal((await request<MeetingRun>(`/meetings/${first.id}/sync`, { method: 'POST' })).body.state, 'failed');
  const second = (await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body; mock.failEnd();
  assert.equal((await request<MeetingRun>(`/meetings/${second.id}/end`, { method: 'POST' })).body.state, 'uncertain');
  mock.reject(401); const caps = await request<Capabilities>('/config'); assert.match(caps.body.error || '', /API 키/); assert.doesNotMatch(JSON.stringify(caps.body), /SECRET|test-key/);
}));

test('closing Zoom reconciles its actual shutdown time without sending another stop request', async () => withApp(async (request, _other, mock) => {
  const first = (await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body;
  mock.conversations[0].status = 'ended';
  mock.conversations[0].events.push({ event_type: 'system.shutdown', timestamp: '2026-11-10T13:11:21.550Z', properties: { shutdown_reason: 'attendee_meeting_ended' } });
  const ended = await request<MeetingRun>(`/meetings/${first.id}/end`, { method: 'POST' });
  assert.equal(ended.body.state, 'ended'); assert.equal(ended.body.endedAt, Date.parse('2026-11-10T13:11:21.550Z'));
  assert.equal(mock.calls.filter(c => c.path.endsWith('/end')).length, 0);
  assert.equal((await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body.state, 'requested');
}));

test('explicit exit still sends stop when the provider status read is unavailable', async () => withApp(async (request, _other, mock) => {
  const run = (await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body;
  mock.failStatus();
  const ended = await request<MeetingRun>(`/meetings/${run.id}/end`, { method: 'POST' });
  assert.equal(ended.body.state, 'ended'); assert.equal(mock.conversations[0].status, 'ended');
  assert.equal(mock.calls.filter(c => c.path.endsWith('/end')).length, 1);
}));

test('a lost stop response is confirmed by a subsequent status read without another stop', async () => withApp(async (request, _other, mock) => {
  const run = (await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body;
  mock.loseEnd();
  const ended = await request<MeetingRun>(`/meetings/${run.id}/end`, { method: 'POST' });
  assert.equal(ended.body.state, 'ended'); assert.equal(ended.body.error, undefined);
  assert.equal(mock.calls.filter(c => c.path.endsWith('/end')).length, 1);
}));

test('failed status and stop requests never claim that usage has ended', async () => withApp(async (request, _other, mock) => {
  const run = (await request<MeetingRun>('/meetings', { method: 'POST', json: input() })).body;
  mock.failStatus(); mock.failEnd();
  const pending = await request<MeetingRun>(`/meetings/${run.id}/end`, { method: 'POST' });
  assert.equal(pending.body.state, 'uncertain'); assert.equal(pending.body.endedAt, undefined);
  assert.equal((await request('/meetings', { method: 'POST', json: input() })).status, 409);
}));

test('a terminal conversation event is retained when optional event details are null', async () => {
  const previousKey = process.env.TAVUS_API_KEY;
  process.env.TAVUS_API_KEY = 'test-key';
  try {
    const value = input();
    const run: MeetingRun = { id: value.requestId, setup: value.setup, meetingUrl: value.meetingUrl, platform: 'zoom', state: 'requested', conversationName: 'test', conversationId: 'conversation_test', createdAt: 1, updatedAt: 1, transcript: [] };
    const client = new TavusClient(async () => Response.json({ conversation_id: run.conversationId, status: 'active', events: [
      { event_type: 'system.replica_joined', timestamp: null, properties: null },
      { event_type: 'system.conversation_ended', timestamp: '2026-11-10T13:11:21Z', properties: { end_reason: 'attendee_meeting_ended' } },
      { event_type: 'application.transcription_ready', properties: { transcript: [
        { role: 'assistant', content: '어떤 경험을 이야기하고 싶으세요?', participant_name: null, timestamp: null, duration: null },
        { role: 'user', content: '직접 설계한 실험을 소개하겠습니다.', participant_name: null, timestamp: 1794316250.25, duration: null },
        { role: 'system', content: 'PRIVATE PROVIDER DEBUG' },
      ] } },
    ] }));
    const ended = await client.sync(run);
    assert.equal(ended.state, 'ended'); assert.equal(ended.endedAt, Date.parse('2026-11-10T13:11:21Z'));
    assert.equal(ended.transcript.length, 2); assert.equal(ended.transcript[0].participantName, undefined);
    assert.equal(ended.transcript[1].timestamp, 1794316250.25); assert.equal(ended.transcript[1].duration, undefined);
    assert.doesNotMatch(JSON.stringify(ended.transcript), /PRIVATE PROVIDER DEBUG/);
  } finally {
    if (previousKey === undefined) delete process.env.TAVUS_API_KEY; else process.env.TAVUS_API_KEY = previousKey;
  }
});

test('recovery checks later pages when conversations exceed one hundred', async () => {
  const before = process.env.TAVUS_API_KEY; process.env.TAVUS_API_KEY = 'test-key'; const pages: string[] = [];
  try {
    const fetcher: typeof fetch = async input => { const page = new URL(String(input)).searchParams.get('page')!; pages.push(page); return Response.json({ data: page === '1' ? Array.from({ length: 100 }, (_, i) => ({ conversation_id: `other_${i}`, conversation_name: 'other' })) : [{ conversation_id: 'recovered', conversation_name: 'exact' }], total_count: 101 }); };
    assert.equal(await new TavusClient(fetcher).recoverConversation('exact'), 'recovered'); assert.deepEqual(pages, ['1', '2']);
  } finally { if (before === undefined) delete process.env.TAVUS_API_KEY; else process.env.TAVUS_API_KEY = before; }
});

test('two guests share the studio interviewer without editing it or mixing their interview settings', async () => withApp(async (first, second, mock) => {
  process.env.TAVUS_STUDIO_PAL_IDS = 'studio';
  for (const [guest, name] of [[first, '지원기관 A'], [second, '지원기관 B']] as const) {
    const value = input();
    value.setup.target.org = name;
    value.setup.panel[1].displayName = '박 과장';
    Object.assign(value.setup.panel[1], { voiceId: 'old-guest-voice' });
    const result = await guest<MeetingRun>('/meetings', { method: 'POST', json: value });
    assert.equal(result.body.state, 'requested');
    assert.equal(result.body.palId, 'studio');
    assert.ok(!('voiceId' in result.body.setup.panel[1]));
  }
  assert.ok(mock.calls.every(call => !call.path.includes('/pals') || call.method === 'GET'));
  const invites = mock.calls.filter(call => call.path === '/v2/conversations' && call.method === 'POST');
  assert.equal(invites.length, 2);
  for (const [index, invite] of invites.entries()) {
    assert.equal(invite.body.face_id, 'face_ready');
    assert.ok(String(invite.body.custom_greeting).includes('박 과장'));
    assert.ok(String(invite.body.conversational_context).includes(index ? '지원기관 B' : '지원기관 A'));
    assert.ok(!String(invite.body.conversational_context).includes(index ? '지원기관 A' : '지원기관 B'));
  }
}));

test('only an administrator can pair or reset a registered interviewer voice and stale edits are rejected', async () => withApp(async (request, _guest, mock) => {
  process.env.TAVUS_STUDIO_PAL_IDS = 'studio';
  process.env.ADMIN_KEY = 'test-admin';
  const path = '/admin/studio/pals/studio/voice';
  const json = { faceId: 'face_ready', previousVoiceId: '', voiceId: 'paired_voice' };
  const headers = { 'x-admin-key': 'test-admin' };
  assert.equal((await request(path, { method: 'PUT', json })).status, 403);
  assert.equal((await request(path.replace('/pals/studio/', '/pals/other/'), { method: 'PUT', json, headers })).status, 404);
  assert.equal(mock.calls.length, 0);
  assert.equal((await request(path, { method: 'PUT', json, headers })).body.voiceId, 'paired_voice');
  assert.equal((await request(path, { method: 'PUT', json, headers })).status, 200);
  assert.equal((await request(path, { method: 'PUT', json: { ...json, voiceId: 'another' }, headers })).status, 409);
  assert.equal((await request(path, { method: 'PUT', json: { ...json, previousVoiceId: 'paired_voice', voiceId: '' }, headers })).body.voiceId, '');
  assert.equal(mock.calls.filter(call => call.method === 'PATCH').length, 2);
  assert.ok(mock.calls.every(call => call.path === '/v2/pals/studio'));
}));

test('admin activity spans guest sessions, supports meeting filters and excludes private payloads', async () => withApp(async (guest, other) => {
  process.env.ADMIN_KEY = 'audit-test';
  const a = input(), b = input();
  await guest('/meetings', { method:'POST', json:a }); await other('/meetings', { method:'POST', json:b });
  assert.equal((await guest('/admin/logs')).status,403);
  const headers = {'x-admin-key':'audit-test'};
  const page = await guest<{rows:{meeting:string;action:string}[]}>('/admin/logs',{headers});
  assert.equal(page.status,200);
  assert.ok(page.body.rows.some(row => row.action === '운영 로그 조회'));
  assert.ok([a.requestId,b.requestId].every(id=>page.body.rows.some(row=>row.meeting===id)));
  const filtered=await other<typeof page.body>('/admin/logs?meeting='+b.requestId,{headers}); assert.ok(filtered.body.rows.every(row=>row.meeting===b.requestId));
  assert.ok(!JSON.stringify(page.body).includes('zoom.us')); assert.ok(!JSON.stringify(page.body).includes(a.setup.participantName));
}));

test('the greeting introduces the AI once and each temperament has distinct speech; only strict interviews permit redirection', async () => {
  const { meetingGreeting, meetingPrompt, selectedPersona, TavusClient } = await import('../server/tavus');
  const setup = defaultSetup(), p = selectedPersona(setup), words = new Set<string>();
  p.displayName = '면접관 2';
  for (const tone of ['calm','friendly','direct','cold'] as const) {
    p.attributes.temperament=tone;
    const greeting=meetingGreeting(setup);
    assert.match(greeting,/AI 면접관 2/); assert.doesNotMatch(greeting,/[?？]/); words.add(greeting);
  }
  assert.equal(words.size,4);
  p.attributes.strictness=3; assert.match(meetingPrompt(setup),/at most once per answer/);
  p.attributes.strictness=1; assert.match(meetingPrompt(setup),/Let the candidate finish/);
  const previous = process.env.TAVUS_STUDIO_PAL_IDS, key = process.env.TAVUS_API_KEY;
  try {
    process.env.TAVUS_STUDIO_PAL_IDS='shared_pal'; process.env.TAVUS_API_KEY='synthetic';
    let calls = 0;
    const client=new TavusClient(async (url, init) => {
      assert.match(String(url),/conversations\/trial\/send-app-message$/); calls++;
      assert.equal(JSON.parse(String(init?.body)).properties.participant_pause_sensitivity,'low');
      return Response.json({queued:true});
    });
    p.attributes.strictness=3;
    const run={setup,palId:'shared_pal',conversationId:'trial',state:'joined'} as MeetingRun;
    const tuned=await client.tuneConversation(run);
    assert.equal(tuned.flowTuning,'queued');
    await client.tuneConversation(tuned); assert.equal(calls,1);
  } finally {
    if(previous===undefined)delete process.env.TAVUS_STUDIO_PAL_IDS; else process.env.TAVUS_STUDIO_PAL_IDS=previous;
    if(key===undefined)delete process.env.TAVUS_API_KEY;else process.env.TAVUS_API_KEY=key;
  }
});

test('invite stores archive consent for this interview and replaying an invite cannot re-share it', async () => withApp(async (request, other) => {
  const payload = { ...input(), archiveConsent: 'interview-archive-v1' };
  const run = await request<MeetingRun>('/meetings', { method: 'POST', json: payload });
  assert.equal(run.status, 201);
  assert.equal(run.body.archiveConsent, payload.archiveConsent);
  const detail = '/admin/interviews/' + run.body.id, headers = { 'x-admin-key': '1234' };
  assert.equal((await other(detail, { headers })).status, 200);
  assert.equal((await request('/meetings/' + run.body.id + '/archive-consent', { method: 'PUT', json: { consent: null } })).status, 200);
  assert.equal((await request<MeetingRun>('/meetings', { method: 'POST', json: payload })).body.archiveConsent, undefined);
  assert.equal((await other(detail, { headers })).status, 404);
}));

test('English VC demo isolates the pitch deck, greeting and script to the shared Lee conversation', async () => withApp(async (request, other, mock) => {
  const { pitchSetup, pitchQuestions, pitchIntro } = await import('../shared/pitch');
  process.env.TAVUS_STUDIO_PAL_IDS = 'lee';
  const doc = (await request<InterviewDocument>('/documents?name=deck.md', { method: 'POST', raw: 'Our first pilot is a university career center.', headers: { 'Content-Type': 'application/octet-stream' } })).body;
  const payload = { ...input(), setup: pitchSetup('Founder', pitchQuestions, doc) };
  assert.equal((await other('/meetings', { method: 'POST', json: payload })).status, 400);
  assert.equal((await request('/meetings', { method: 'POST', json: payload })).status, 201);
  assert.equal(mock.calls.filter(call => call.path.startsWith('/v2/pals') && call.method !== 'GET').length, 0);
  const body = mock.calls.find(call => call.path === '/v2/conversations')!.body;
  assert.equal(body.pal_id, 'lee');
  assert.deepEqual((body.properties as {languages: string[]}).languages, ['en']);
  assert.equal(body.custom_greeting, pitchIntro);
  assert.doesNotMatch(pitchIntro, /[?]|thanks for the pitch/i);
  assert.match(String(body.conversational_context), /wait for the participant to respond.*ask question 1/i);
  assert.ok(String(body.conversational_context).includes(JSON.stringify(pitchQuestions)));
  assert.match(String(body.conversational_context), /university career center/);
  const korean = input();
  korean.setup.panel.find(p => p.interviewerId === korean.setup.selectedInterviewerId)!.faceId = 'r8495a788aa1';
  await other('/meetings', { method: 'POST', json: korean });
  const normal = mock.calls.filter(call => call.path === '/v2/conversations').at(-1)!.body;
  assert.deepEqual((normal.properties as {languages: string[]}).languages, ['ko']);
  assert.doesNotMatch(JSON.stringify(normal), /university career center|Alex Lee/);
}));
