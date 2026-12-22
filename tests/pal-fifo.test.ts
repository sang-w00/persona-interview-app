import test from 'node:test';
import assert from 'node:assert/strict';
import { PAL_SLOT_RETRY_MS, TavusClient, TavusError } from '../server/tavus';
import { defaultSetup } from '../shared/contracts';

function mock(limit: number, lagAttempts = 0) {
  const pals: { pal_id: string; created_at: string; layers: { conferencing: { username: string } | null } }[] = [
    { pal_id: 'sample', created_at: '2025-03-21T20:59:40Z', layers: { conferencing: { username: 'healthcare-intake-assistant' } } },
    { pal_id: 'p-old', created_at: '2026-11-10T13:10:31Z', layers: { conferencing: { username: 'persona-old' } } },
    { pal_id: 'p-new', created_at: '2026-11-12T04:52:50Z', layers: { conferencing: { username: 'persona-new' } } },
  ];
  const deleted: string[] = [], slept: number[] = []; let ghosts = 0;  // deleted PALs Tavus still counts for `lagAttempts` creation attempts
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)), method = init?.method || 'GET';
    if (url.pathname === '/v2/pals' && method === 'GET') return Response.json({ data: pals, total_count: pals.length });
    if (url.pathname === '/v2/pals' && method === 'POST') {
      const counted = pals.filter(p => p.layers.conferencing && p.pal_id !== 'sample').length + (ghosts > 0 ? 1 : 0); if (ghosts > 0) ghosts--;
      if (counted >= limit) return Response.json({ error: `Bad Request. Cannot add a conferencing username. You have reached your limit of ${limit} persona(s) with a conferencing username on your current plan.` }, { status: 400 });
      const body = JSON.parse(String(init?.body)); const pal = { pal_id: `p-${pals.length}`, created_at: new Date().toISOString(), layers: { conferencing: { username: body.layers.conferencing.username } } }; pals.push(pal);
      return Response.json({ pal_id: pal.pal_id });
    }
    if (url.pathname.startsWith('/v2/pals/') && method === 'DELETE') { const id = url.pathname.split('/').pop()!; deleted.push(id); pals.splice(pals.findIndex(p => p.pal_id === id), 1); ghosts = lagAttempts; return new Response(null, { status: 204 }); }
    if (url.pathname.startsWith('/v2/pals/') && method === 'PATCH') return Response.json({ error: 'Pal not found' }, { status: 404 });
    throw new Error(`unexpected ${method} ${url.pathname}`);
  }) as typeof fetch;
  return { pals, deleted, slept, client: new TavusClient(fetcher, async ms => { slept.push(ms); }) };
}
const setup = () => { const s = defaultSetup(); s.panel[0].faceId = 'rf4703150052'; s.selectedInterviewerId = s.panel[0].interviewerId; return s; };

test('PAL creation evicts the oldest app-created conferencing PAL (never the Tavus sample) when the plan limit is hit', async () => {
  process.env.TAVUS_API_KEY = 'synthetic'; const { client, deleted, pals } = mock(2);  // the sample does not count: 2 app PALs fill a limit of 2
  const palId = await client.createPal(setup(), 'persona-mine', async id => { await client.deletePal(id); return true; });
  assert.deepEqual(deleted, ['p-old']); assert.ok(pals.some(p => p.pal_id === 'sample')); assert.ok(pals.some(p => p.pal_id === palId));
});
test('PAL creation without an evictable app PAL explains the limit instead of deleting samples', async () => {
  process.env.TAVUS_API_KEY = 'synthetic'; const { client, deleted, pals } = mock(0);
  pals.splice(1, 2);  // only the sample remains; nothing the app created can be evicted
  await assert.rejects(client.createPal(setup(), 'persona-mine', async id => { await client.deletePal(id); return true; }), (error: TavusError) => error.code === 'conferencing_limit' && /비울 수 없습니다/.test(error.message));
  assert.deepEqual(deleted, []);
});
test('after an eviction, creation is retried with backoff until Tavus frees the slot (measured 16–37 s)', async () => {
  process.env.TAVUS_API_KEY = 'synthetic'; const { client, deleted, slept, pals } = mock(2, 4);  // the slot frees on the 5th attempt after the delete
  const palId = await client.createPal(setup(), 'persona-mine', async id => { await client.deletePal(id); return true; });
  assert.deepEqual(deleted, ['p-old'], 'only one PAL evicted'); assert.deepEqual(slept, PAL_SLOT_RETRY_MS.slice(0, 5)); assert.ok(pals.some(p => p.pal_id === palId));
});
test('if the slot never frees, the next oldest app PAL is evicted once more and then a clear retry message is shown', async () => {
  process.env.TAVUS_API_KEY = 'synthetic'; const { client, deleted, slept } = mock(1, 100);  // over the limit and the deleted PAL keeps counting
  await assert.rejects(client.createPal(setup(), 'persona-mine', async id => { await client.deletePal(id); return true; }), (error: TavusError) => error.code === 'conferencing_limit' && /1분 뒤 다시/.test(error.message));
  assert.deepEqual(deleted, ['p-old', 'p-new']); assert.equal(slept.length, 2 * PAL_SLOT_RETRY_MS.length);
});
test('updating an evicted PAL is reported as not_found so the server recreates it', async () => {
  process.env.TAVUS_API_KEY = 'synthetic'; const { client } = mock(3);
  await assert.rejects(client.updatePal('p-old', setup()), (error: TavusError) => error.code === 'not_found');
});

test('updating a PAL with unchanged settings (Tavus 304 Not Modified) succeeds instead of being read as a redirect', async () => {
  process.env.TAVUS_API_KEY = 'synthetic';
  const client = new TavusClient((async () => new Response(null, { status: 304 })) as typeof fetch);
  await client.updatePal('pa728b4ce701', setup());
  await assert.rejects(new TavusClient((async () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example' } })) as typeof fetch).updatePal('p1', setup()), /다른 주소로 안내/);
});

test('unconfirmed or in-use accounts cannot be evicted at quota', async () => {
  process.env.TAVUS_API_KEY = 'synthetic';
  const {client,deleted} = mock(2);
  await assert.rejects(client.createPal(setup(),'persona-mine',async () => false), /사용 가능한 회의 면접관/);
  assert.deepEqual(deleted, []);
});
