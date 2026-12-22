import { useEffect, useState } from 'react';
import { Plus, Trash2, RefreshCw, Save } from 'lucide-react';
import { StudioSchema, type Studio, type MediaChoice, type StudioVoicePair } from '../shared/studio';
import { roles, temperaments, focusOptions, type Persona } from '../shared/contracts';
import type { AnalysisApi } from './interview-capture';

function VoicePairEditor({ pair, voices, defaultVoice, busy, onApply }: {
  pair: StudioVoicePair; voices: MediaChoice[]; defaultVoice?: string; busy: boolean; onApply: (voiceId: string) => void;
}) {
  const [voice, setVoice] = useState(pair.voiceId);
  if (pair.external) return <p>{pair.name} · 외부 음성 서비스 연결은 Tavus에서 변경할 수 있어요.</p>;
  return <div className="voice-pair-row">
    <label className="fld">{pair.name}
      <select aria-label={pair.name + '에 연결할 목소리'} value={voice} onChange={e => setVoice(e.target.value)} disabled={busy}>
        <option value="">아바타 기본 목소리{defaultVoice && ` · ${defaultVoice}`}</option>
        {pair.voiceId && !voices.some(item => item.id === pair.voiceId) && <option value={pair.voiceId}>현재 연결된 목소리 · {pair.voiceId}</option>}
        {voices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    <button className="btn ghost sm" disabled={busy || voice === pair.voiceId} onClick={() => onApply(voice)}>목소리 적용</button>
  </div>;
}
export function StudioAdmin({
  api,
  adminKey,
  onSaved,
}: {
  api: AnalysisApi;
  adminKey: string;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<Studio>(),
    [media, setMedia] = useState<{ faces: MediaChoice[]; voices: MediaChoice[]; pairs: StudioVoicePair[] }>(),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api<Studio>('/admin/studio', { headers: { 'x-admin-key': adminKey } })
      .then((result) => {
        if (active) setForm(result);
      })
      .catch(() => {
        if (active) setMessage('스튜디오 설정을 불러오지 못했어요.');
      });
    return () => {
      active = false;
    };
  }, [api, adminKey]);
  const refresh = async () => {
    setBusy(true);
    try {
      setMedia(await api('/admin/media', { headers: { 'x-admin-key': adminKey } }));
      setMessage('최신 아바타와 목소리를 불러왔어요.');
    } catch {
      setMessage('Tavus 목록을 불러올 수 없어요. 연결 상태를 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  };
  const applyVoice = async (pair: StudioVoicePair, voiceId: string) => {
    setBusy(true);
    try {
      const updated = await api<StudioVoicePair>(`/admin/studio/pals/${pair.palId}/voice`, {
        method: 'PUT', headers: { 'x-admin-key': adminKey },
        body: JSON.stringify({ faceId: pair.faceId, previousVoiceId: pair.voiceId, voiceId }),
      });
      setMedia(old => old && { ...old, pairs: old.pairs.map(p => p.palId === updated.palId ? updated : p) });
      setMessage(`${updated.name}의 목소리를 적용했어요.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '목소리를 적용하지 못했어요. Tavus 목록을 다시 불러와 주세요.');
    } finally { setBusy(false); }
  };
  const save = async () => {
    const input = StudioSchema.safeParse(form);
    if (!input.success) {
      setMessage(
        '각 항목의 ID와 한국어 이름, 질문 스타일과 평가 초점을 확인해 주세요. 같은 ID는 한 번만 등록할 수 있어요.',
      );
      return;
    }
    setBusy(true);
    try {
      setForm(
        await api('/admin/studio', {
          method: 'PUT',
          headers: { 'x-admin-key': adminKey },
          body: JSON.stringify(input.data),
        }),
      );
      setMessage('스튜디오 설정을 저장했어요.');
      onSaved();
    } catch {
      setMessage('설정을 저장하지 못했어요. 관리자 연결을 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  };
  if (!form) return <p role="status">{message || '스튜디오 설정을 불러오는 중…'}</p>;
  const updateStyle = (i: number, patch: Partial<Studio['styles'][number]>) =>
    setForm({ ...form, styles: form.styles.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
  const changeFace = (index: number, field: 'name' | 'id', value: string) =>
    setForm({ ...form, faces: form.faces.map((face, n) => n === index ? { ...face, [field]: value } : face) });
  const labels = new Map(form.voices.map(voice => [voice.id, voice.name]));
  const voiceChoices = media?.voices.map(voice => ({ ...voice, name: labels.get(voice.id) ?? voice.name })) ?? [];
  const voiceNames = new Map(voiceChoices.map(voice => [voice.id, voice.name]));
  return (
    <section className="box studio-admin">
      <div className="catalog-head">
        <div>
          <h2>페르소나 스튜디오 설정</h2>
          <p>면접관의 외형과 목소리를 연결하고 질문 스타일을 편집합니다.</p>
        </div>
        <button className="btn ghost sm" disabled={busy} onClick={refresh}>
          <RefreshCw size={14} />
          Tavus 목록 불러오기
        </button>
      </div>
      <fieldset>
        <legend>아바타</legend>
        {form.faces.map((item, i) => (
          <div className="catalog-row" key={i}>
            <label className="fld">
              한국어 표시 이름
              <input
                value={item.name}
                maxLength={48}
                onChange={(e) => changeFace(i, 'name', e.target.value)}
              />
            </label>
            <label className="fld">
              Tavus 아바타
              {media ? (
                <select value={item.id} onChange={(e) => changeFace(i, 'id', e.target.value)}>
                  <option value="">선택</option>
                  {item.id && !media.faces.some((m) => m.id === item.id) && (
                    <option value={item.id}>{item.id} · 현재 목록에 없음</option>
                  )}
                  {media.faces.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} · {m.id}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={'아바타 ID ' + (i + 1)}
                  value={item.id}
                  maxLength={128}
                  onChange={(e) => changeFace(i, 'id', e.target.value)}
                />
              )}
            </label>
            <button
              className="icon-btn"
              aria-label={'아바타 ' + (i + 1) + ' 삭제'}
              disabled={form.faces.length <= 1}
              onClick={() => setForm({ ...form, faces: form.faces.filter((_, n) => n !== i) })}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
        <button
          className="btn ghost sm"
          disabled={form.faces.length >= 12}
          onClick={() => setForm({ ...form, faces: [...form.faces, { id: '', name: '' }] })}
        >
          <Plus size={14} />
          아바타 추가
        </button>
      </fieldset>
      <fieldset>
        <legend>아바타별 목소리</legend>
        {!media ? <p>위의 ‘Tavus 목록 불러오기’를 눌러 면접관별 목소리를 확인하세요.</p> :
          media.pairs.length === 0 ? <p>등록된 회의용 면접관이 없습니다. 각 아바타의 기본 목소리를 사용합니다.</p> :
          media.pairs.map(pair => <VoicePairEditor key={pair.palId + ':' + pair.faceId + ':' + pair.voiceId} pair={pair} voices={voiceChoices} busy={busy}
            defaultVoice={voiceNames.get(media.faces.find(f => f.id === pair.faceId)?.defaultVoiceId || '')}
            onApply={voiceId => void applyVoice(pair, voiceId)} />)}
      </fieldset>
      <fieldset>
        <legend>기본 질문 스타일</legend>
        {form.styles.map((s, i) => {
          const attr = (patch: Partial<Persona['attributes']>) =>
            updateStyle(i, { attributes: { ...s.attributes, ...patch } });
          return (
            <details key={i}>
              <summary>{s.name || '새 스타일'}</summary>
              <div className="style-form">
                <label className="fld">
                  스타일 이름
                  <input
                    value={s.name}
                    maxLength={48}
                    onChange={(e) => updateStyle(i, { name: e.target.value })}
                  />
                </label>
                <label className="fld">
                  한 줄 설명
                  <input
                    value={s.description}
                    maxLength={100}
                    onChange={(e) => updateStyle(i, { description: e.target.value })}
                  />
                </label>
                <label className="fld">
                  역할
                  <select value={s.attributes.role} onChange={(e) => attr({ role: e.target.value })}>
                    {roles.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <label className="fld">
                  성격
                  <select
                    value={s.attributes.temperament}
                    onChange={(e) =>
                      attr({ temperament: e.target.value as Persona['attributes']['temperament'] })
                    }
                  >
                    {Object.entries(temperaments).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                {(['strictness', 'depth'] as const).map((k) => (
                  <label className="fld" key={k}>
                    {k === 'depth' ? '질문 깊이' : '엄격도'}
                    <select
                      value={s.attributes[k]}
                      onChange={(e) => attr({ [k]: Number(e.target.value) })}
                    >
                      {[1, 2, 3].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                ))}
                <div className="full chips">
                  {focusOptions.map((f) => (
                    <button
                      className={'chip ' + (s.attributes.focus.includes(f) ? 'on' : '')}
                      key={f}
                      aria-pressed={s.attributes.focus.includes(f)}
                      onClick={() =>
                        attr({
                          focus: s.attributes.focus.includes(f)
                            ? s.attributes.focus.filter((v) => v !== f)
                            : [...s.attributes.focus, f],
                        })
                      }
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
            </details>
          );
        })}
      </fieldset>
      {message && <p role="status">{message}</p>}
      <button className="btn" disabled={busy} onClick={save}>
        <Save size={15} />
        스튜디오 설정 저장
      </button>
    </section>
  );
}
