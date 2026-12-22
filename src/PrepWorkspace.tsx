import { ChevronUp, ChevronDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export const prepSections = [
  ['지원 정보', '면접 조건', '모집요강'],
  ['자료 추가', '경험 편집'],
  ['면접관 구성', '아바타', '질문 스타일', '세부 설정', '연습 메모'],
  ['초대 링크', '면접 요약', '마이크', '카메라'],
] as const;
const detailSteps = ['엄격도', '질문 깊이', '성격', '역할', '세부 설정'] as const;
export const personaSteps = ['면접관 구성', '아바타', '질문 스타일', ...detailSteps, '연습 메모'] as const;
type PersonaStep = typeof personaSteps[number];
export type PrepSection = typeof prepSections[number][number] | PersonaStep;
export const detailLabel = (step: PrepSection) => step === '세부 설정' ? '프로필' : step;
const isDetailStep = (section: PrepSection) => detailSteps.some(item => item === section);

function navigationHint(step: number, section: PrepSection) {
  if (step === 0) return section === '모집요강' ? '모집요강은 비워 두고 계속할 수 있어요.' : '입력을 마친 뒤 다음으로 넘어가세요.';
  if (step !== 2) return '단계를 이동하면 준비한 내용을 저장합니다.';
  if (section === '연습 메모') return '메모는 비워 두고 계속할 수 있어요.';
  if (section === '세부 설정') return '프로필을 편집한 뒤 다음으로 넘어가세요.';
  if (section === '면접관 구성' || section === '아바타') return '하나를 고르면 다음 선택으로 넘어가요.';
  return '설정을 확인한 뒤 다음으로 넘어가세요.';
}

export function PrepWorkspace({ step, section, onSection, children, back, next, busy, messages }: {
  step: number; section: PrepSection; onSection: (value: PrepSection) => void;
  children: ReactNode; back: ReactNode; next: ReactNode; busy: boolean; messages: ReactNode;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState({ current: 1, total: 1, atStart: true });
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const layout = pane.current?.closest<HTMLElement>('.prep-layout');
    if (!viewport || !layout) return;
    const fitKeyboard = () => {
      if (Math.abs(viewport.scale - 1) < 0.01 && viewport.height < window.innerHeight) {
        layout.style.setProperty('--prep-visual-height', viewport.height + 'px');
      } else layout.style.removeProperty('--prep-visual-height');
    };
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      layout.style.removeProperty('--prep-visual-height');
    };
  }, []);
  useLayoutEffect(() => {
    const el = pane.current!, body = content.current!;
    el.scrollTop = 0;
    if (step === 2 || (step === 0 && section !== '지원 정보')) el.focus({ preventScroll: true });
    function measure() {
      const height = Math.max(1, el.clientHeight);
      const range = el.scrollHeight - height;
      const total = 1 + Math.ceil(Math.max(0, range - 1) / height);
      const current = el.scrollTop >= range - 1 ? total : Math.min(total, 1 + Math.floor((el.scrollTop + 1) / height));
      const atStart = el.scrollTop < 1;
      setPages(prev => prev.total === total && prev.current === current && prev.atStart === atStart ? prev : { current, total, atStart });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(body);
    el.addEventListener('scroll', measure, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', measure); };
  }, [step, section]);
  function pageBy(direction: number) {
    const el = pane.current;
    if (!el || !el.clientHeight) return;
    const height = el.clientHeight;
    const index = direction > 0 ? Math.floor((el.scrollTop + 1) / height) + 1 : Math.ceil((el.scrollTop - 1) / height) - 1;
    el.scrollTo({ top: index * height, behavior: 'instant' });
  }
  return <>
    <nav className="prep-sections" aria-label={step === 2 ? '페르소나 편집 바로가기' : '단계별 설정'}>
      {prepSections[step].map(label => <button type="button" key={label} aria-controls="prep-pane"
        aria-pressed={section === label || (label === '세부 설정' && isDetailStep(section))} disabled={busy} onClick={() => onSection(label)}>{label}</button>)}
    </nav>
    {step === 2 && isDetailStep(section) && <nav className="persona-detail-nav" aria-label="세부 항목">
      {detailSteps.map(item => <button type="button" aria-controls="prep-pane" aria-pressed={section === item} disabled={busy}
        key={item} onClick={() => onSection(item)}>{detailLabel(item)}</button>)}
    </nav>}
    <div id="prep-pane" className="prep-pane" ref={pane} role="region" inert={step === 2 && busy} aria-label={section + ' 내용'} tabIndex={0}>
      <div className="prep-sheet" ref={content}>{messages}{children}</div>
    </div>
    <footer className="a-foot prepare-actions">
      {back}
      {pages.total > 1 ? <nav className="prep-paging" aria-label="내용 페이지">
        <button type="button" aria-label="이전 내용" disabled={pages.atStart} onClick={() => pageBy(-1)}><ChevronUp size={16}/></button>
        <span>{pages.current} / {pages.total}</span>
        <button type="button" aria-label="다음 내용" disabled={pages.current === pages.total} onClick={() => pageBy(1)}><ChevronDown size={16}/></button>
      </nav> : <span className="foot-note">{busy ? '저장하는 중…' : navigationHint(step, section)}</span>}
      {next}
    </footer>
  </>;
}
