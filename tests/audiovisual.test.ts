import test from 'node:test';
import assert from 'node:assert/strict';
import { audiovisualNotes } from '../shared/audiovisual';
import { buildVideoNotes, nonverbalRecord, type AnalysisSegment, type AudioChunk, type CaptureSession, type NonverbalUpload } from '../shared/analysis';
import { SessionAccumulator } from '../nonverbal/src/session/summary';
import type { RuleSignals } from '../nonverbal/src/engine/conditions';
import type { Baseline } from '../nonverbal/src/engine/baseline';

const meeting=1700000000000, client=meeting+90000;
const cap:CaptureSession={id:'c',meetingId:'m',startedAt:meeting+1000,consentVersion:'live-analysis-v1',clock:{id:'page',clientEpochMs:client+1000}};
const upload:NonverbalUpload={schemaVersion:1,sessionId:'s',meetingId:'m',rubricVersion:'1',status:'succeeded',clock:{id:'page',unit:'epoch-ms',startedAt:client,endedAt:client+10000},
  events:[],quality:{frames:40,meanFps:15,faceDetectedRatio:1,poseDetectedRatio:1,missingSpans:[],droppedEvents:0},metrics:{screenGazeRatio:null,smileRatio:null,blinkPerMin:null},
  gazeSpans:[{startMs:client+2750,endMs:client+3500},{startMs:client+6000,endMs:client+7200}]};
const video=nonverbalRecord(upload,'m',meeting,0,cap);
const row:AudioChunk={id:'a',captureId:'c',meetingId:'m',source:'microphone',status:'completed',sequence:0,startMs:2000,endMs:6000,
  text:'음, 제가 개선했습니다.',words:[{word:'음,',start:.85,end:1.10,probability:.94},{word:'제가',start:1.2,end:1.75},{word:'개선했습니다.',start:2,end:3.8}],audioHash:'x',model:'test',createdAt:0,
  measurements:{durationMs:4000,voicedMs:2000,rmsDbfs:-20,clippingFraction:0,leadingSilenceMs:100,trailingSilenceMs:100,longestSilenceMs:800}};
const exchange={id:'q',answerIds:['a'],questionIds:[]};
function notes(chunk:AudioChunk, record=video, others:AnalysisSegment[]=[]) {return audiovisualNotes([exchange],others,[chunk],[cap],[record],0);}
test('same-page word times survive large browser clock skew and positive feedback cites the subsequent answer',()=>{
  assert.deepEqual(video.gazeSpans?.[0],{startMs:2750,endMs:3500});
  const [n]=notes(row);assert.equal(n.t,2850);assert.equal(n.endMs,3100);assert.equal(n.answerId,'a');assert.match(n.text,/제가 개선했습니다/);
  const gaze={id:'gaze',ruleId:'gaze_away',label:'시선 이동',detail:'',startMs:2400,endMs:5950,severity:'improve' as const,measures:{},knownRatio:1};
  const [contextual]=buildVideoNotes([{...video,events:[gaze]}],[],undefined,[n]);
  assert.doesNotMatch(contextual.text,/개선 필요/);
  assert.equal(notes({...row,words:[{word:'음',start:2.1,end:2.5}]}).length,0,'a word between continuous visual spans is not matched');
  assert.equal(notes(row,{...video,clockId:'other'}).length,0);
  assert.equal(notes(row,{...video,status:'failed'}).length,0);
  assert.equal(notes(row,nonverbalRecord({...upload,clock:{...upload.clock,id:undefined}},'m',meeting)).length,0,'legacy event envelopes are not evidence of continuous gaze');
  assert.equal(notes(row,video,[{id:'ask',role:'interviewer',source:'live',text:'다음 질문',startMs:2700,endMs:3200}]).length,0);
});
test('untimed words need full phrase containment, pauses need observed audio, no similarity matches',()=>{
  const old={...row,words:undefined};
  assert.equal(notes(old).length,0);
  assert.match(notes({...old,startMs:2700,endMs:3500})[0].text,/발화 구간/);
  assert.equal(notes({...old,startMs:2700,endMs:3500,text:'음악'}).length,0);
  const pause={...row,words:undefined,text:'제가 설계했습니다.',acoustic:{pauses:[{t:.5,dur:1.25}]} as AudioChunk['acoustic']};
  assert.equal(notes(pause)[0].pattern,'gaze_pause');
  assert.equal(notes({...pause,status:'failed'}).length,0);
});
test('brief gaze spans need fresh facial observations, stop at gaps, and stay separate across return to screen',()=>{
  const acc=new SessionAccumulator();
  for(const [at,away] of [[0,1],[200,1],[400,1],[600,1],[700,0],[1600,1],[1800,1],[2000,1],[2200,1],[3300,1],[3400,1]]) {
    acc.push({tMs:at,faceTMs:at},{gaze_away:{level:away}} as RuleSignals);
  }
  const sess=acc.build({sessionId:'s',meetingId:'m',modelVersions:{},startedAt:0,endedAt:4000,baseline:{source:'default',values:{}} as Baseline,events:[],droppedEvents:0,running:false});
  assert.deepEqual(sess.gazeSpans,[{startMs:0,endMs:600},{startMs:1600,endMs:2200}]);
});
