import {
  ArrowUpRight,
  ArrowRight,
  Check,
  Fingerprint,
  ScanFace,
  SlidersHorizontal,
  MessagesSquare,
  Crosshair,
  Layers3,
} from 'lucide-react';
import { useState } from 'react';
import type { Capabilities, Persona } from '../shared/contracts';
import { exampleQuestion, selectStudioFace, starterStudio, type StudioStyle, type MediaChoice } from '../shared/studio';

const styleIcons = [MessagesSquare, Layers3, Crosshair];
function Portrait({ face, index }: { face?: MediaChoice; index: number }) {
  const [failed, setFailed] = useState('');
  return face?.thumbnail && face.thumbnail !== failed ? (
    <img
      className="studio-photo"
      alt=""
      src={face.thumbnail}
      referrerPolicy="no-referrer"
      onError={() => setFailed(face.thumbnail!)}
    />
  ) : (
    <div className={'studio-art art-' + index} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}
export function PersonaAvatar({ persona, faces, className = 'av' }: { persona: Persona; faces?: MediaChoice[]; className?: string }) {
  const url = faces?.find(face => face.id === persona.faceId)?.thumbnail;
  const [failed, setFailed] = useState('');
  return <span className={className}>{url && failed !== url
    ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setFailed(url)} />
    : persona.displayName.slice(0, 1)}</span>;
}
export function StudioHero({ faces, onEdit }: { faces: MediaChoice[]; onEdit: () => void }) {
  return (
    <section className="studio-hero" aria-label="페르소나 스튜디오">
      <div className="hero-copy">
        <div className="hero-wordmark">
          <Fingerprint size={19} /> PERSONA STUDIO
        </div>
        <h1>
          어떤 면접관과
          <br />
          연습할까요<span>?</span>
        </h1>
        <p>말투부터 꼬리 질문까지, 연습하고 싶은 대화를 직접 설계하세요.</p>
        <button className="studio-cta" onClick={onEdit}>
          페르소나 편집하기 <ArrowRight size={16} />
        </button>
      </div>
      <div className="portrait-deck" aria-hidden="true">
        {(faces.length ? faces : starterStudio.faces).slice(0, 3).map((face, i) => (
          <div className={'portrait-print print-' + i} key={i}>
            <Portrait face={face} index={i} />
            <span>{face.name}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
export function StylePicker({
  styles,
  persona,
  onChoose,
}: {
  styles: StudioStyle[];
  persona: Persona;
  onChoose: (style: StudioStyle) => void;
}) {
  const active = (style: StudioStyle) =>
    style.attributes.role === persona.attributes.role &&
    style.attributes.strictness === persona.attributes.strictness &&
    style.attributes.depth === persona.attributes.depth &&
    style.attributes.temperament === persona.attributes.temperament &&
    style.attributes.focus.join() === persona.attributes.focus.join();
  return (
    <section id="studio-styles" tabIndex={-1} className="style-picker" aria-label="질문 스타일">
      <h2>어떤 질문 스타일로 연습할까요?</h2>
      <div className="style-options">
        {styles.map((style, i) => {
          const Icon = styleIcons[i];
          return (
            <button key={i} aria-pressed={active(style)} onClick={() => onChoose(style)}>
              <span className={'style-icon tone-' + i}>
                <Icon size={20} />
              </span>
              <b>{style.name}</b>
              <small>{style.description}</small>
              <ArrowUpRight className="style-arrow" size={15} />
            </button>
          );
        })}
      </div>
    </section>
  );
}
export function StudioPreview({ persona }: { persona: Persona }) {
  return (
    <div className="studio-preview" aria-live="polite">
      <span>
        <SlidersHorizontal size={14} />
        질문 예시
      </span>
      <p>{exampleQuestion(persona)}</p>
    </div>
  );
}
export function MediaPicker({
  persona,
  config,
  onChange,
}: {
  persona: Persona;
  config: Capabilities | null;
  onChange: (patch: Partial<Persona>) => void;
}) {
  const faces = config?.faces ?? [];
  function chooseFace(id: string) {
    onChange(selectStudioFace(persona, faces, id));
  }
  return (
    <section id="studio-media" tabIndex={-1} className="studio-media full" aria-label="면접관 외형">
      <h3>
        <ScanFace size={17} />
        면접관 아바타
      </h3>
      <div className="face-grid">
        {faces.map((face, i) => (
          <button
            type="button"
            key={face.id}
            className="face-tile"
            aria-label={face.name + ' 아바타 선택'}
            aria-pressed={persona.faceId === face.id}
            onClick={() => chooseFace(face.id)}
          >
            <Portrait face={face} index={i % 3} />
            <span>{face.name}</span>
          </button>
        ))}
      </div>
      <div className="media-fields">
        <label className="fld">
          면접관 아바타
          <select value={persona.faceId} onChange={(e) => chooseFace(e.target.value)}>
            <option value="">{config?.defaultFaceId ? '기본 아바타' : '아바타 선택'}</option>
            {persona.faceId && !faces.some((f) => f.id === persona.faceId) && (
              <option value={persona.faceId}>이전에 선택한 아바타</option>
            )}
            {faces.map((f) => (
              <option value={f.id} key={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="field-help">면접에서는 선택한 아바타에 연결된 목소리를 사용해요.</p>
      {config?.error && (
        <p className="inline-error">아바타 목록을 불러오지 못했어요. 연결 상태를 확인해 주세요.</p>
      )}
    </section>
  );
}

export function PersonaChoice<T extends string | number>({ label, question, value, options, onChoose }: {
  label: string;
  question: string;
  value: T;
  options: [T, string, string?][];
  onChoose: (value: T) => void;
}) {
  return (
    <section className="persona-choice">
      <h2 className="persona-question">{question}</h2>
      <div className="persona-choice-grid" role="group" aria-label={label}>
        {options.map(([key, name, description]) => (
          <button type="button" key={key} aria-label={name} aria-description={description}
            aria-pressed={value === key} onClick={() => onChoose(key)}>
            <span><b>{name}</b>{description && <small>{description}</small>}</span>
            {value === key ? <Check size={18} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
          </button>
        ))}
      </div>
    </section>
  );
}
