import { useEffect, useState } from 'react';
import { ArrowRight, FileUp, RotateCcw } from 'lucide-react';
import { meetingPlatform, SetupSchema, type Capabilities, type Setup } from '../shared/contracts';
import { pitchClose, pitchFace, pitchIntro, pitchQuestions, pitchSetup, pitchText, savedPitch } from '../shared/pitch';
import type { InterviewDocument } from '../shared/types';
import type { AnalysisApi } from './interview-capture';
import './pitch.css';

interface Props {
  api: AnalysisApi; caps: Capabilities | null; docs: InterviewDocument[]; busy: boolean;
  add: (doc: InterviewDocument) => void; invite: (setup: Setup, url: string) => void;
}
export function PitchDemo({ api, caps, docs, busy, add, invite }: Props) {
  const storage = 'pitch-v1-' + caps?.participantId;
  const [saved] = useState(() => savedPitch(caps?.participantId));
  const [questions, edit] = useState<string[]>(saved.questions ?? pitchQuestions);
  const [name, setName] = useState<string>(saved.name ?? '');
  const [id, select] = useState<string>(saved.id ?? '');
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  const [ready, consent] = useState(false), [uploading, setUploading] = useState(false);
  const [slide, show] = useState<number | null>(null);
  const deck = docs.find(d => d.id === id);
  const face = caps?.faces.find(f => f.id === pitchFace);
  useEffect(() => {
    try { localStorage.setItem(storage, JSON.stringify({ questions, name, id })); } catch { /* Private browsing */ }
  }, [storage, questions, name, id]);
  async function upload(file: File) {
    setError(''); setUploading(true); select(''); consent(false);
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error('Choose a file under 20 MB.');
      const doc = /\.pdf$/i.test(file.name)
        ? await api<InterviewDocument>('/documents/extracted', { method: 'POST', body: JSON.stringify(await (await import('./pdf')).extractPdfText(file)) })
        : await api<InterviewDocument>('/documents?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
      add(doc); select(doc.id);
    } catch (e) { setError((e as Error).message); }
    finally { setUploading(false); }
  }
  const setup = pitchSetup(name, questions, deck);
  const valid = SetupSchema.safeParse(setup).success;
  const lines = [pitchIntro, ...questions, pitchClose];
  if (slide !== null) return <section lang="en" className="pitch rehearsal">
    <p>{slide === 0 ? 'Opening' : slide === lines.length - 1 ? 'Closing' : 'Question ' + slide + ' of ' + questions.length}</p>
    <h1>{lines[slide]}</h1>
    {slide === 0 && <p>Try saying “Nice to meet you too, Alex. I’m ready to start.”</p>}
    <div><button className="btn ghost" onClick={() => show(null)}>Back to setup</button>
      {slide > 0 && <button className="btn ghost" onClick={() => show(slide - 1)}>Previous</button>}
      {slide < lines.length - 1 && <button className="btn" onClick={() => show(slide + 1)}>Next <ArrowRight size={16}/></button>}</div>
  </section>;
  return <section lang="en" className="pitch">
    <header>{face?.thumbnail && <img src={face.thumbnail} alt=""/>}<div><h1>Investor Q&amp;A</h1><p>Alex Lee · Early-stage VC Partner · English · 5 min max</p></div></header>
    <div className="pitch-grid">
      <fieldset disabled={busy || uploading}><h2>Pitch details</h2>
        <label>Founder<input value={name} placeholder="Your name" maxLength={80} onChange={e => setName(e.target.value)}/></label>
        <label>Pitch deck<select value={deck?.id ?? ''} onChange={e => { select(e.target.value); setError(''); consent(false); }}>
          <option value="">No deck selected</option>{docs.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select></label>
        <label className="pitch-upload"><FileUp size={17}/>{uploading ? 'Reading slides…' : 'Upload PPTX or PDF'}<input className="sr" type="file" accept=".pptx,.pdf" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file);
        }}/></label>
        {deck && <details><summary>Preview the text shared with Alex</summary><p>{pitchText(deck)}</p></details>}
        {id && !deck && <p role="alert">Select your deck again.</p>}
        {error && <p role="alert">{error}</p>}
        <label>Zoom or Google Meet link<input type="url" value={url} placeholder="https://" onChange={e => setUrl(e.target.value)}/></label>
        {url && !meetingPlatform(url.trim()) && <p role="alert">Check the meeting link.</p>}
        <label className="pitch-check"><input type="checkbox" checked={ready} onChange={e => consent(e.target.checked)}/>All participants agree to the AI joining and Tavus processing the selected materials and conversation. I consent to mic and camera analysis, server storage of audio and transcripts, and admin access to my name, transcript and results.</label>
        {!face && <p role="alert">Alex is unavailable. You can still rehearse the questions.</p>}
        <button className="btn" disabled={!valid || !name.trim() || !face || !ready || !meetingPlatform(url.trim()) || !!error || (!!id && !deck)} onClick={() => invite(setup, url.trim())}>{busy ? 'Connecting…' : 'Invite Alex'} <ArrowRight size={16}/></button>
      </fieldset>
      <fieldset disabled={busy}><h2>Investor questions</h2><p>Alex may briefly refer to your answer before the next question. Edits are saved in this browser.</p>
        {questions.map((q,i) => <label key={i}>{['Business model','Differentiation','Customer demand'][i]}<textarea maxLength={220} rows={3} value={q} onChange={e => edit(questions.map((old,j) => j === i ? e.target.value : old))}/></label>)}
        {!valid && <p role="alert">Use one question per field, ending with a question mark.</p>}
        <div><button className="btn ghost sm" disabled={!valid} onClick={() => show(0)}>Rehearse without a call</button>
          <button className="mini" onClick={() => edit(pitchQuestions)}><RotateCcw size={14}/> Reset questions</button></div>
      </fieldset>
    </div>
  </section>;
}
