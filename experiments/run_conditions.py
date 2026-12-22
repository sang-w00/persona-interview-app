"""
Harness experiment runner: pushes a mock-interview recording (experiments/make_mock_interviews.py) through the REAL local API
exactly like the browser does (capture → ≤4 s chunks → stop), then runs the judge under several admin-settings conditions and
scores the notes against the planted labels. Results land in experiments/results/<stamp>/.

Usage: python experiments/run_conditions.py experiments/mock-interviews/A-clean-vs-messy [--api http://127.0.0.1:18893] [--conditions A,B,C,D,E]
Needs: the dev API running on the same DATA_DIR sqlite (meeting rows are inserted directly), ADMIN_KEY (default 1234).
"""
import argparse, json, os, re, sqlite3, sys, time, uuid, wave
from datetime import datetime
from pathlib import Path
import urllib.request, urllib.error
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('folder'); ap.add_argument('--api', default='http://127.0.0.1:18893'); ap.add_argument('--db', default=os.path.expanduser('~/.local/state/persona-interview-app/data/persona-interview.sqlite'))
ap.add_argument('--admin-key', default='1234'); ap.add_argument('--conditions', default='A,B,C,D,E'); ap.add_argument('--owner', default='e' * 64)
ap.add_argument('--judge-model', default='', help='override the judge model for every condition (empty = server default)')
ap.add_argument('--reuse-meeting', default='', help='skip the capture and run the conditions on this already uploaded meeting id')
args = ap.parse_args()
folder = Path(args.folder); labels = json.load(open(folder / 'labels.json', encoding='utf-8'))
stamp = datetime.now().strftime('%Y%m%d-%H%M%S'); out = Path(__file__).parent / 'results' / f'{stamp}-{labels["name"]}'; out.mkdir(parents=True, exist_ok=True)
SR = labels['sampleRate']

def api(method, path, body=None, raw=None, headers=None, timeout=900):
    h = { 'Cookie': f'persona_interview_owner={args.owner}', **(headers or {}) }
    data = None
    if raw is not None: data = raw; h['Content-Type'] = 'audio/wav'
    elif body is not None: data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
    req = urllib.request.Request(args.api + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try: return e.code, json.load(e)
        except Exception: return e.code, { 'error': e.read()[:300].decode('utf-8', 'replace') }

admin = { 'x-admin-key': args.admin_key }
def settings_get(): return api('GET', '/api/admin/prompts', headers=admin)[1]
def settings_put(patch):
    base = settings_get()['defaults']; base.update({ 'judgeModel': args.judge_model, **patch })
    status, body = api('PUT', '/api/admin/prompts', body=base, headers=admin); assert status == 200, body; return body['settings']

# ---- 1. meeting + document rows straight into the dev sqlite (the API reads the same file)
db = sqlite3.connect(args.db); now_ms = int(time.time() * 1000)
created_at = now_ms  # the meeting starts now; chunks are uploaded in real time (the server refuses audio more than 10 s ahead of now)
meeting_id, doc_id, capture_id = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
doc_text = ('자기소개서. 저는 3년 차 백엔드 개발자로 주문 서비스의 API와 캐시 계층을 담당했습니다. 이벤트 기반 캐시 무효화를 도입해 적중률을 높였고, '
            '배포 사고 이후 확장-수축 마이그레이션과 롤백 체크리스트를 정착시켰습니다. 장애 대응 당번으로 재발 방지 문서를 작성했습니다. ') * 6
doc = { 'id': doc_id, 'name': '자기소개서.txt', 'type': 'txt', 'text': doc_text, 'segments': [], 'included': True, 'createdAt': now_ms }
setup = { 'participantName': '김민수(합성)', 'interviewType': 'job', 'target': { 'org': labels['setup']['org'], 'role': labels['setup']['role'], 'durationMin': 10 }, 'posting': labels['setup']['posting'], 'language': 'ko',
          'documentIds': [doc_id], 'items': [
            { 'id': str(uuid.uuid4()), 'title': '캐시 무효화 방식 결정', 'summary': '이벤트 기반 vs TTL 실험으로 결정', 'quote': '일주일 동안 두 방식을 실험해서 지표로 결정했습니다.', 'probePoints': ['본인의 기여', '지표'], 'priority': 'must', 'sourceDoc': doc_id },
            { 'id': str(uuid.uuid4()), 'title': '배포 사고와 재발 방지', 'summary': '마이그레이션 순서 사고, 확장-수축으로 개선', 'quote': '배포 체크리스트에 롤백 항목을 넣었습니다.', 'probePoints': ['원인', '재발 방지'], 'priority': 'normal', 'sourceDoc': doc_id }],
          'panel': [{ 'interviewerId': str(uuid.uuid4()), 'displayName': '면접관', 'faceId': '', 'attributes': { 'role': '엔지니어링 매니저', 'expertise': '백엔드', 'focus': ['기여'], 'strictness': 2, 'depth': 2, 'temperament': 'neutral', 'memo': '' } }] }
setup['selectedInterviewerId'] = setup['panel'][0]['interviewerId']
# labels.json times are positions in mic.wav; mic.wav starts micOffsetS after meeting creation, so the meeting clock is + micOffsetS.
OFF = labels['micOffsetS']
transcript = [{ 'role': 'assistant', 'text': q['text'], 'timestamp': created_at / 1000 + OFF + q['t'], 'duration': q['duration'] } for q in labels['questions']]
run = { 'id': meeting_id, 'setup': setup, 'meetingUrl': 'https://zoom.us/j/000', 'platform': 'zoom', 'state': 'joined', 'conversationName': f'experiment {labels["name"]}', 'conversationId': 'synthetic', 'createdAt': created_at, 'updatedAt': now_ms, 'transcript': transcript }
db.execute('INSERT OR REPLACE INTO records VALUES(?,?,?,?,?)', ('document', doc_id, args.owner, json.dumps(doc, ensure_ascii=False), now_ms))
db.execute('INSERT OR REPLACE INTO records VALUES(?,?,?,?,?)', ('meeting', meeting_id, args.owner, json.dumps(run, ensure_ascii=False), now_ms))
db.commit(); db.close()
print('meeting', meeting_id, 'createdAt', created_at)

# ---- 2. chunk the mic track like the AudioWorklet (≤4 s; cut after ≥160 ms voice then ≥650 ms quiet, chunk ≥800 ms)
with wave.open(str(folder / 'mic.wav')) as w: mic = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
frame = int(0.02 * SR); rms = np.sqrt(np.mean((mic[: len(mic) // frame * frame].reshape(-1, frame).astype(np.float32) / 32768) ** 2, axis=1))
voiced = rms > 0.015
chunks, start, voice_ms, quiet_ms = [], 0, 0, 0
for i, v in enumerate(voiced):
    length_ms = (i + 1 - start) * 20
    if v: voice_ms += 20; quiet_ms = 0
    else: quiet_ms += 20
    if length_ms >= 4000 or (voice_ms >= 160 and quiet_ms >= 650 and length_ms >= 800):
        chunks.append((start * frame, (i + 1) * frame)); start = i + 1; voice_ms = quiet_ms = 0
if start * frame < len(mic): chunks.append((start * frame, len(mic)))
def wav_bytes(samples):
    import io; b = io.BytesIO(); w = wave.open(b, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(samples.tobytes()); w.close(); return b.getvalue()

def capture_and_upload(tag):
    """One capture session with every chunk uploaded in order; returns the chunk records."""
    cid = str(uuid.uuid4())
    status, body = api('POST', f'/api/meetings/{meeting_id}/analysis/captures', body={ 'captureId': cid, 'consent': True }); assert status == 201, body
    # capture.startedAt is "now"; our mic track starts micOffsetS after meeting creation → offsetMs is relative to capture start.
    started_at = body['startedAt']; base_offset = created_at + int(labels['micOffsetS'] * 1000) - started_at  # mic track position 0 on the capture clock
    records, t0 = [], time.time()
    for seq, (a, b) in enumerate(chunks):
        offset = max(0, base_offset + int(a / SR * 1000))
        # Real-time pacing: a chunk ending at b must not be sent before that moment has passed on the meeting clock.
        wait = (created_at + int(labels['micOffsetS'] * 1000) + b / SR * 1000) / 1000 - time.time()
        if wait > 0: time.sleep(wait)
        status, rec = api('POST', f'/api/meetings/{meeting_id}/analysis/captures/{cid}/audio?source=microphone&sequence={seq}&offsetMs={offset}', raw=wav_bytes(mic[a:b]))
        records.append({ **(rec if isinstance(rec, dict) else {}), 'http': status })
        if status not in (200, 202): print('chunk', seq, status, rec)
    api('POST', f'/api/meetings/{meeting_id}/analysis/captures/{cid}/stop', body={})
    print(f'[{tag}] uploaded {len(chunks)} chunks in {time.time() - t0:.1f}s; transcribed {sum(1 for r in records if r.get("http") == 200 and r.get("text"))}')
    return records

def snapshot(mid=None): return api('GET', f'/api/meetings/{mid or meeting_id}/analysis')[1]
def recapture_into_new_meeting(tag):
    global meeting_id, created_at
    db = sqlite3.connect(args.db); created_at = int(time.time() * 1000); meeting_id = str(uuid.uuid4())
    run2 = { **run, 'id': meeting_id, 'createdAt': created_at, 'updatedAt': created_at, 'transcript': [{ **t, 'timestamp': created_at / 1000 + OFF + q['t'] } for t, q in zip(transcript, labels['questions'])] }
    db.execute('INSERT OR REPLACE INTO records VALUES(?,?,?,?,?)', ('meeting', meeting_id, args.owner, json.dumps(run2, ensure_ascii=False), created_at)); db.commit(); db.close()
    return capture_and_upload(tag)

# ---- 3. scoring against planted labels
KIND = { 'long_pauses': 'pause', 'filler_cluster': 'filler', 'slow_start': 'slow_start', 'fast_rate': 'fast', 'loud_drop': 'fade', 'falling_ends': 'fade' }
def planted_kinds(lab):
    return { k for k, on in (('pause', lab['pausesOver1s']), ('filler', lab['fillers'] >= 3), ('slow_start', lab['latencyS'] >= 3), ('fast', lab['fast']), ('fade', lab['fades'])) if on }
def label_for(t_ms, labs):
    return next((l for l in labs if (l['answerStartS'] + OFF) * 1000 - 2500 <= t_ms <= (l['answerEndS'] + OFF) * 1000 + 2500), None)
def note_accuracy(notes, labs):
    """Rule notes judged against what was planted in that answer: true = its kind was planted there, false = it was not."""
    true, false = [], []
    for n in notes:
        if n.get('channel') in ('video', 'omni'): continue
        lab = label_for(n['t'], labs); kind = KIND.get(n.get('pattern'), n.get('pattern'))
        (true if lab and kind in planted_kinds(lab) else false).append(n['text'])
    return { 'true': len(true), 'false': len(false), 'falseNotes': false }
def priority_grounding(output, notes, labs):
    """How many judge priorities rest on a planted event vs only on false-alarm notes."""
    if not output: return None
    by_text = { n['text']: n for n in notes }
    planted = false_only = 0
    for p in output.get('priorities', []):
        ok = False
        for e in p.get('evidence', []):
            n = by_text.get(e['note']) or next((x for x in notes if e['note'][:24] in x['text'] or x['text'][:24] in e['note']), None)
            lab = label_for(n['t'], labs) if n else None
            if n and lab and KIND.get(n.get('pattern'), n.get('pattern')) in planted_kinds(lab): ok = True
        planted += ok; false_only += not ok
    return { 'priorities': planted + false_only, 'onPlantedEvents': planted, 'onFalseAlarmsOnly': false_only }
def score_notes(notes, labs):
    def within(t_ms, a, b): return (a + OFF) * 1000 - 2500 <= t_ms <= (b + OFF) * 1000 + 2500
    hits = { 'pause': 0, 'filler': 0, 'slow_start': 0, 'fast': 0, 'fade': 0 }; planted = { 'pause': 0, 'filler': 0, 'slow_start': 0, 'fast': 0, 'fade': 0 }
    for lab in labs:
        a, b = lab['answerStartS'], lab['answerEndS']; mine = [n for n in notes if within(n['t'], a, b) or (n.get('exchangeId') and n.get('index') == lab['question'])]
        text = ' '.join(n['text'] for n in mine)
        if lab['pausesOver1s']: planted['pause'] += 1; hits['pause'] += int(bool(re.search(r'쉼|침묵|멈춤|정적|pause', text)))
        if lab['fillers'] >= 3: planted['filler'] += 1; hits['filler'] += int(bool(re.search(r'간투어|음\b|어\b|머뭇|필러|군말', text)))
        if lab['latencyS'] >= 3: planted['slow_start'] += 1; hits['slow_start'] += int(bool(re.search(r'지연|늦게|만에 답변|시작이 늦|뜸', text)))
        if lab['fast']: planted['fast'] += 1; hits['fast'] += int(bool(re.search(r'빠름|빠르|속도|급해', text)))
        if lab['fades']: planted['fade'] += 1; hits['fade'] += int(bool(re.search(r'흐림|흐려|작아|음량|잦아|끝이', text)))
    return { k: f'{hits[k]}/{planted[k]}' for k in planted if planted[k] }

results = { 'meetingId': meeting_id, 'recording': labels['name'], 'judgeModel': args.judge_model or '(server default)', 'conditions': {} }
NO_CONTEXT = { 'judgeContextBasics': False, 'judgeContextPosting': False, 'judgeContextItems': False, 'judgeContextDocuments': False }
COND = {
  'A0': { 'label': '이전 임계값 (jitter 0.02, shimmer 0.1), 첨부 없음', 'settings': NO_CONTEXT, 'thresholds': { 'jitter': 0.02, 'shimmer': 0.1 } },
  'A': { 'label': '기준: 규칙 메모, 첨부 없음', 'settings': NO_CONTEXT },
  'B': { 'label': '첨부: 기본정보·공고·경험·문서', 'settings': {} },
  'C': { 'label': 'Omni 메모 추가 (둘 다)', 'settings': { 'audioNotesSource': 'both' } },
  'D': { 'label': 'C + 다듬기 2차', 'settings': { 'audioNotesSource': 'both', 'refineEnabled': True } },
  'R': { 'label': 'B + 다듬기 2차 (Omni 없이)', 'settings': { 'refineEnabled': True } },
  'E': { 'label': '클라우드 전사 (Qwen ASR) + C', 'settings': { 'audioNotesSource': 'both', 'sttProvider': 'qwen_asr' }, 'recapture': True },
}
wanted = args.conditions.split(',')
# Baseline capture with the local worker (audio kept so omni conditions can listen to it), unless an uploaded meeting is reused.
settings_put({ 'keepAnswerAudio': True })
if args.reuse_meeting:
    meeting_id = args.reuse_meeting; records = []
else:
    records = capture_and_upload('local worker')
snap = snapshot(); json.dump(snap, open(out / 'snapshot-local.json', 'w'), ensure_ascii=False, indent=1)
local_text = ' '.join(s['text'] for s in snap['segments'] if s['role'] == 'candidate')
results['local'] = { 'chunks': len(records), 'transcribed': sum(1 for r in records if r.get('text')), 'acoustic': sum(1 for r in records if r.get('acoustic')), 'audioStored': snap['audioStored'],
                     'exchanges': len(snap['exchanges']), 'ruleNotes': [n['text'] for n in snap['notes']], 'ruleNoteScore': score_notes(snap['notes'], labels['labels']), 'ruleNoteAccuracy': note_accuracy(snap['notes'], labels['labels']),
                     'fillersTranscribed': sum(m['fillers'] for m in snap['metrics']), 'fillersPlanted': sum(l['fillers'] for l in labels['labels']), 'transcript': local_text }
print('local rule notes:', len(snap['notes']), results['local']['ruleNoteScore'], results['local']['ruleNoteAccuracy']['true'], 'true /', results['local']['ruleNoteAccuracy']['false'], 'false | exchanges', len(snap['exchanges']), '| fillers transcribed/planted', results['local']['fillersTranscribed'], '/', results['local']['fillersPlanted'])

for key in wanted:
    cond = COND[key]; t0 = time.time(); entry = { 'label': cond['label'], 'settings': cond['settings'] }
    if cond.get('recapture'):
        settings_put({ 'keepAnswerAudio': True, 'sttProvider': 'qwen_asr' })
        # A second capture of the same track on the same meeting would collide in time with the first; use a fresh meeting row.
        recs = recapture_into_new_meeting('qwen_asr')
        entry['cloudTranscribed'] = sum(1 for r in recs if r.get('text')); entry['cloudErrors'] = sorted({ r.get('error', '')[:160] for r in recs if r.get('http') not in (200, 202) })
        entry['cloudTranscript'] = ' '.join(r.get('text', '') for r in recs if r.get('text'))
    patch = { 'keepAnswerAudio': True, **cond['settings'] }
    if cond.get('thresholds'): patch['noteThresholds'] = { **settings_get()['defaults']['noteThresholds'], **cond['thresholds'] }
    s = settings_put(patch); entry['promptVersion'] = s['version']
    entry['ruleNoteAccuracy'] = note_accuracy(snapshot()['notes'], labels['labels'])
    snap = snapshot()
    if s['audioNotesSource'] != 'rules':
        status, omni = api('POST', f'/api/meetings/{meeting_id}/analysis/omni-notes', body={ 'consent': True, 'force': True })
        entry['omni'] = { 'status': status, **({ 'notes': [n['text'] for n in omni['notes']], 'errors': omni['errors'], 'usage': omni.get('usage'), 'elapsedMs': omni.get('elapsedMs'), 'score': score_notes(omni['notes'], labels['labels']) } if status == 200 else { 'error': omni.get('error') }) }
        snap = snapshot()
    status, report = api('POST', f'/api/meetings/{meeting_id}/analysis/judge', body={ 'consent': True, 'snapshotHash': snap['snapshotHash'] })
    entry['judge'] = { 'status': status, 'reportStatus': report.get('status'), 'error': report.get('error'), 'validationError': report.get('validationError'), 'invalidOutput': report.get('invalidOutput'), 'repairs': report.get('repairs'), 'model': report.get('model'), 'usage': report.get('usage'), 'refined': report.get('refined'), 'refineError': report.get('refineError'),
                       'elapsedMs': (report.get('completedAt') or 0) - (report.get('startedAt') or 0) if report.get('startedAt') else None,
                       'notesSent': len((report.get('input') or {}).get('notes') or []), 'contextKeys': sorted(((report.get('input') or {}).get('context') or {}).keys()),
                       'output': report.get('output'), 'grounding': priority_grounding(report.get('output'), (report.get('input') or {}).get('notes') or [], labels['labels']) }
    entry['elapsedS'] = round(time.time() - t0, 1); results['conditions'][key] = entry
    print(f'[{key}] {cond["label"]}: judge {status} {report.get("status")} {str(report.get("error") or "")[:120]} | omni {entry.get("omni", {}).get("status", "-")} | {entry["elapsedS"]}s')
    json.dump(results, open(out / 'results.json', 'w'), ensure_ascii=False, indent=1)
settings_put({})  # back to defaults
print('saved', out)
