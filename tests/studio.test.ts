import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultSetup } from '../shared/contracts';
import { alignStudioPanel, selectStudioFace, studioPreset, starterStudio, StudioSchema } from '../shared/studio';
import { TavusClient } from '../server/tavus';
import { curate } from '../server/studio';

test('Korean media labels refer to completed provider assets in curated order', () => {
  const { voices } = StudioSchema.parse(starterStudio);
  assert.deepEqual(
    curate(voices, [
      { id: voices[2].id, name: 'Alice' },
      { id: 'unpublished', name: 'test' },
    ]),
    [voices[2]],
  );
  assert.equal(
    StudioSchema.safeParse({ ...starterStudio, voices: [voices[0], voices[0]] }).success,
    false,
  );
});
test('personal PALs inherit the face voice and discard an older voice override on reuse', async () => {
  process.env.TAVUS_API_KEY = 'test';
  const calls: string[] = [];
  const client = new TavusClient(async (_input, init) => {
    calls.push(String(init!.body));
    return Response.json({ pal_id: 'test-pal' });
  });
  const setup = defaultSetup();
  setup.panel[1].faceId = 'r-test';
  Object.assign(setup.panel[1], { voiceId: 'legacy-voice' });
  await client.createPal(setup, 'persona-synthetic');
  await client.updatePal('test-pal', setup);
  assert.equal(JSON.parse(calls[0]).layers.tts, undefined);
  assert.deepEqual(JSON.parse(calls[1]).find((op: { path: string }) => op.path === '/layers/tts').value, { tts_engine: 'tavus-auto' });
  assert.ok(calls.every(body => !body.includes('legacy-voice')));
});

test('drafts follow a renamed and replaced studio face and keep individually edited fields', () => {
  const faces = starterStudio.faces.map((face, index) => ({ ...face, rosterKey: String(index) }));
  const panel = studioPreset('job', faces);
  assert.deepEqual(panel.map(p => p.displayName), ['면접관 1', '면접관 2']);
  const changed = faces.map(face => ({ ...face, id: face.id + '_next', name: face.name + '님' }));
  panel[0].displayName = '내 면접관';
  const [custom, standard] = alignStudioPanel('job', panel, changed);
  assert.equal(custom.displayName, '내 면접관');
  assert.equal(custom.faceId, changed[0].id);
  assert.equal(standard.displayName, '면접관 2');
  assert.equal(standard.interviewerId, panel[1].interviewerId);
});

test('registered PALs cannot be edited or evicted by the owner provisioning path', async t => {
  const previous = process.env.TAVUS_STUDIO_PAL_IDS;
  process.env.TAVUS_STUDIO_PAL_IDS = 'studio-id';
  t.after(() => {
    if (previous === undefined) delete process.env.TAVUS_STUDIO_PAL_IDS;
    else process.env.TAVUS_STUDIO_PAL_IDS = previous;
  });
  const client = new TavusClient(async () => { throw new Error('unexpected provider call'); });
  await assert.rejects(client.updatePal('studio-id', defaultSetup()), /등록된 스튜디오/);
  await assert.rejects(client.deletePal('studio-id'), /등록된 스튜디오/);
});

test('switching avatars updates the stock title and role and respects an edited role', () => {
  const faces = starterStudio.faces;
  const director = studioPreset('job', faces)[1];
  assert.equal(director.attributes.role, '임원');
  const professor = { ...director, ...selectStudioFace(director, faces, faces[1].id) };
  assert.equal(professor.displayName, '면접관 2');
  assert.equal(professor.attributes.role, '학과 교수');
  const edited = { ...professor, faceId: '', attributes: { ...professor.attributes, role: '연구소장' } };
  const manager = { ...edited, ...selectStudioFace(edited, faces, faces[0].id) };
  assert.equal(manager.displayName, '면접관 2');
  assert.equal(manager.attributes.role, '연구소장');
});
