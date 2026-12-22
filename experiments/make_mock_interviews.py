"""
Synthetic Korean mock-interview recordings with KNOWN delivery events, for the harness experiment (experiments/run_conditions.py).

Each interview = interviewer questions (text + time, like the Tavus transcript) and a candidate microphone track (TTS via edge-tts,
free, no key) in which we deliberately plant events: fillers in the text, silences, a sped-up stretch, fading sentence ends and a
late start. The planted events are written to labels.json so note hit rates can be computed without human labelling.
Run with the analysis-worker python env (edge-tts, numpy); ffmpeg must be on PATH.
"""
import asyncio, json, os, subprocess, sys, wave
from pathlib import Path
import numpy as np

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / 'mock-interviews')
VOICE = 'ko-KR-InJoonNeural'
SR = 24000

def tts(text: str, path: Path, rate: str = '+0%'):
    import edge_tts
    async def go():
        await edge_tts.Communicate(text, VOICE, rate=rate).save(str(path.with_suffix('.mp3')))
    asyncio.run(go())
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(path.with_suffix('.mp3')), '-ar', str(SR), '-ac', '1', '-c:a', 'pcm_s16le', str(path)], check=True)
    path.with_suffix('.mp3').unlink()
    return read(path)

def read(path: Path) -> np.ndarray:
    with wave.open(str(path)) as w:
        assert w.getframerate() == SR and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768

def write(path: Path, x: np.ndarray):
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())

def tempo(x: np.ndarray, factor: float) -> np.ndarray:
    """Speed up speech without changing pitch (ffmpeg atempo)."""
    tmp_in, tmp_out = OUT / '_tmp_in.wav', OUT / '_tmp_out.wav'
    write(tmp_in, x)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(tmp_in), '-filter:a', f'atempo={factor}', str(tmp_out)], check=True)
    y = read(tmp_out); tmp_in.unlink(); tmp_out.unlink(); return y

def fade_tail(x: np.ndarray, seconds: float = 0.6, to: float = 0.25) -> np.ndarray:
    """Sentence end fading to `to` of its level over the last `seconds` (planted 말끝 흐림)."""
    n = min(len(x), int(seconds * SR)); y = x.copy()
    y[-n:] *= np.linspace(1.0, to, n, dtype=np.float32); return y

def trim(x: np.ndarray, thresh: float = 0.01) -> np.ndarray:
    idx = np.where(np.abs(x) > thresh)[0]
    return x[idx[0]:idx[-1] + 1] if len(idx) else x

silence = lambda s: np.zeros(int(s * SR), dtype=np.float32)

# Each sentence: text, and optional planted treatment. Fillers are IN the text (counted as planted fillers).
INTERVIEWS = {
  'A-clean-vs-messy': {
    'setup': { 'role': '백엔드 개발자', 'org': '합성 테크', 'posting': '백엔드 개발자: 대규모 트래픽 처리 경험, 캐시·큐 설계, 장애 대응 경험 우대' },
    'questions': [
      { 'text': '간단히 자기소개를 부탁드립니다.',
        'latency': 1.0,
        'sentences': [
          ('안녕하세요. 저는 3년 차 백엔드 개발자 김민수입니다.', {}),
          ('주로 주문 서비스의 API와 캐시 계층을 담당했고, 지연을 20퍼센트 줄인 경험이 있습니다.', {}),
          ('팀에서는 장애 대응 당번을 맡아 재발 방지 문서를 정리했습니다.', {}),
        ] },
      { 'text': '팀에서 의견이 갈렸던 경험을 말씀해 주세요.',
        'latency': 3.8,  # planted slow start (≥ 3 s)
        'sentences': [
          ('음, 그러니까, 어, 작년에 캐시 무효화 방식을 두고, 어, 의견이 갈렸습니다.', {'fillers': 3}),
          ('저는 이벤트 기반을, 음, 주장했고 동료는 TTL 방식을 주장했는데요.', {'fillers': 1, 'pause_after': 1.6}),
          ('그래서, 어, 일주일 동안 두 방식을 실험해서, 음, 지표로 결정했습니다.', {'fillers': 2, 'pause_after': 1.3}),
          ('결국 이벤트 기반으로 갔고, 캐시 적중률이 올라갔습니다.', {'fade': True}),
        ] },
      { 'text': '실패했던 경험과 거기서 배운 점은 무엇인가요?',
        'latency': 1.2,
        'sentences': [
          ('배포 중에 마이그레이션 순서를 잘못 잡아서 주문 조회가 10분 동안 실패한 적이 있습니다.', {'tempo': 1.35}),
          ('원인은 스키마 변경과 코드 배포를 같은 단계에 묶은 것이었고 롤백 계획도 없었습니다.', {'tempo': 1.35}),
          ('그 뒤로는 확장 후 수축 방식으로 나누고 배포 체크리스트에 롤백 항목을 넣었습니다.', {'fade': True, 'pause_after': 3.2}),
          ('그 사고 이후로는 같은 유형의 장애가 없었습니다.', {'fade': True}),
        ] },
      { 'text': '마지막으로 하고 싶은 말씀이 있으신가요?',
        'latency': 0.9,
        'sentences': [
          ('네, 저는 측정하고 고치는 일을 좋아합니다.', {}),
          ('입사하면 트래픽 피크 대응을 먼저 정리해 보고 싶습니다. 감사합니다.', {}),
        ] },
    ] },
}

def build(name: str, spec: dict):
    folder = OUT / name; folder.mkdir(parents=True, exist_ok=True)
    track = [silence(2.0)]; t = 2.0  # mic track starts 2 s after meeting creation
    questions, labels = [], []
    for qi, q in enumerate(spec['questions']):
        q_dur = 1.0 + 0.09 * len(q['text'])  # the avatar speaks for about this long; the mic stays silent
        questions.append({ 'index': qi, 'text': q['text'], 't': round(t, 2), 'duration': round(q_dur, 2) })
        track.append(silence(q_dur)); t += q_dur
        track.append(silence(q['latency'])); answer_start = t + q['latency']; t = answer_start
        lab = { 'question': qi, 'answerStartS': round(answer_start, 2), 'latencyS': q['latency'], 'fillers': 0, 'pausesOver1s': [], 'fast': [], 'fades': [] }
        for si, (text, how) in enumerate(q['sentences']):
            raw = trim(tts(text, folder / f'q{qi}_s{si}.wav'))
            if how.get('tempo'): raw = tempo(raw, how['tempo']); lab['fast'].append([round(t, 2), round(t + len(raw) / SR, 2)])
            if how.get('fade'): raw = fade_tail(raw); lab['fades'].append(round(t + len(raw) / SR, 2))
            lab['fillers'] += how.get('fillers', 0)
            track.append(raw); t += len(raw) / SR
            gap = how.get('pause_after', 0.45)
            if gap >= 1.0: lab['pausesOver1s'].append([round(t, 2), round(gap, 2)])
            track.append(silence(gap)); t += gap
            (folder / f'q{qi}_s{si}.wav').unlink()
        lab['answerEndS'] = round(t, 2); labels.append(lab)
        track.append(silence(1.5)); t += 1.5
    mic = np.concatenate(track); write(folder / 'mic.wav', mic)
    json.dump({ 'name': name, 'voice': VOICE, 'sampleRate': SR, 'micOffsetS': 2.0, 'durationS': round(len(mic) / SR, 2), 'setup': spec['setup'], 'questions': questions, 'labels': labels }, open(folder / 'labels.json', 'w'), ensure_ascii=False, indent=1)
    print(name, 'mic', round(len(mic) / SR, 1), 's; questions', len(questions), '; planted fillers', sum(l['fillers'] for l in labels), '; pauses>=1s', sum(len(l['pausesOver1s']) for l in labels))

if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    for name, spec in INTERVIEWS.items(): build(name, spec)
