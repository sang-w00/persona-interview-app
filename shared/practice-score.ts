import type { AnalysisSegment, AudioNotes, NonverbalRecord, PracticeAssessment } from './analysis';

export function practiceEvidence(segments: AnalysisSegment[], audioNotes: AudioNotes[], video: NonverbalRecord[]) {
  const mic = audioNotes.find(n => n.source === 'microphone' && n.voicedMs > 0);
  const sessions = video.filter(s => s.status === 'succeeded' && s.quality.frames > 0);
  const frames = sessions.reduce((n, s) => n + s.quality.frames, 0);
  return {
    answer: segments.some(s => s.role === 'candidate' && s.text.trim()) && segments.some(s => s.role === 'interviewer' && s.text.trim()),
    audio: mic ? { voicedMs: mic.voicedMs, durationMs: mic.durationMs, meanRmsDbfs: mic.meanRmsDbfs, clippingFraction: mic.clippingFraction } : null,
    video: frames ? { frames, faceDetectedRatio: sessions.reduce((n, s) => n + s.quality.faceDetectedRatio * s.quality.frames, 0) / frames } : null,
  };
}

/** The model assigns each criterion. Only sum the points it assessed. */
export function practiceScore(assessment: PracticeAssessment) {
  const items = [
    { label:'답변 완수', max:70, ...assessment.answer },
    { label:'오디오 전달', max:15, ...assessment.audio },
    { label:'비디오 전달', max:15, ...assessment.video },
  ];
  return { items, points:items.reduce((n,i) => n + (i.points ?? 0), 0), possible:items.reduce((n,i) => n + (i.points === null ? 0 : i.max), 0) };
}
