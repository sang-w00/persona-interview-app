import { useCallback, useEffect, useRef, useState } from 'react';
import { localAssets, type ModelAssets } from '../models/assets';
import type { AnalyzerSnapshot, NonverbalAnalyzer } from '../session/analyzer';
import type { NonverbalSession } from '../session/summary';
import { loadBaseline } from '../storage/baselineStore';

/** Use the configured public asset base or the bundled vision assets. */
export function appAssets(): ModelAssets {
  const base = import.meta.env.VITE_NONVERBAL_ASSET_BASE as string | undefined;
  return base ? localAssets(base.endsWith('/') ? base : `${base}/`) : localAssets(new URL(`${import.meta.env.BASE_URL}studio-vision/`, location.origin).href);
}

/**
 * Connect the analyzer to React and load the runtime on first use.
 * Stop analysis and save the session on unmount.
 */
export function useAnalyzer(meetingId: string, record: boolean, onSave?: (s: NonverbalSession) => void) {
  const [snap, setSnap] = useState<AnalyzerSnapshot | null>(null);
  const [lastSession, setLastSession] = useState<NonverbalSession | null>(null);
  const analyzer = useRef<NonverbalAnalyzer | null>(null);
  const generation = useRef(0);
  const container = useRef<HTMLDivElement | null>(null);

  const attach = useCallback((el: HTMLDivElement | null) => {
    container.current = el;
    if (el && analyzer.current && !analyzer.current.snapshot().pip) el.append(analyzer.current.stage);
  }, []);

  const ensure = useCallback(async () => {
    if (analyzer.current) return analyzer.current;
    const request = generation.current;
    const { NonverbalAnalyzer } = await import('../session/analyzer');
    if (request !== generation.current || !container.current) return null;
    if (analyzer.current) return analyzer.current;
    const created: NonverbalAnalyzer = new NonverbalAnalyzer({
      assets: appAssets(),
      delegate: new URLSearchParams(location.search).get('nonverbalDelegate') === 'CPU' ? 'CPU' : undefined,
      meetingId,
      record,
      baseline: loadBaseline(),
      onChange: () => setSnap(created.snapshot()),
    });
    analyzer.current = created;
    container.current?.append(created.stage);
    setSnap(created.snapshot());
    return created;
  }, [meetingId, record]);

  const saved = useRef(onSave);
  saved.current = onSave;
  const publish = useCallback((session: NonverbalSession | null) => {
    if (!session) return;
    window.dispatchEvent(new CustomEvent('persona:nonverbal-saved', { detail: session.meetingId }));
    if (saved.current) saved.current(session);
    else window.dispatchEvent(new CustomEvent('persona:nonverbal-session', { detail: session }));
  }, []);
  const stop = useCallback(async () => {
    ++generation.current;
    const a = analyzer.current;
    if (!a) return null;
    const session = await a.stop();
    if (session) {
      setLastSession(session);
      publish(session);
    }
    return session;
  }, [publish]);

  useEffect(() => {
    const finish = () => {
      ++generation.current;
      const a = analyzer.current;
      analyzer.current = null;
      void a?.stop().then(publish);
    };
    window.addEventListener('pagehide', finish);
    return () => { window.removeEventListener('pagehide', finish); finish(); };
  }, [publish]);

  return { snap, lastSession, attach, ensure, stop, analyzer };
}
