import test from 'node:test';
import assert from 'node:assert/strict';
import { practiceScore, practiceEvidence } from '../shared/practice-score';
test('the report presents the LLM scores verbatim, retaining zero and excluding unmeasured channels', () => {
  const assessment = {answer:{points:57,reason:'구체적인 답변'},audio:{points:0,reason:'전달 어려움'},video:{points:null,reason:'기록 없음'}};
  const result = practiceScore(assessment);
  assert.equal(result.points,57);
  assert.equal(result.possible,85);
  assert.equal(result.items[1].reason,'전달 어려움');
  assert.deepEqual(practiceEvidence([],[],[]),{answer:false,audio:null,video:null});
});
