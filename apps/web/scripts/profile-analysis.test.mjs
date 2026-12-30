import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeMatchup } from '../worker/analysis-contract.ts';
import { createFixture, runProfile } from './profile-analysis.mjs';

test('offline profile holds normalized inputs constant while increasing provider bytes',async()=>{
  const profile=await runProfile(1);
  assert.equal(profile.results.length,3);
  for(const {variants:[small,large]} of profile.results){
    assert.equal(small.snapshotId,large.snapshotId);
    assert.equal(small.reportFingerprint,large.reportFingerprint);
    assert.equal(small.calls,large.calls);
    assert.ok(large.bytes>small.bytes);
    assert.ok(large.largestResponseBytes<4*1024*1024);
    assert.ok(Number.isFinite(large.cpuMs.median));
  }
});

test('provider summary HTTP 403 is not caller authentication and is not retried',async()=>{
  const fixture=createFixture('compact',{forbiddenSummary:true});
  const result=await analyzeMatchup('ncaam','100',new AbortController().signal,null,fixture.fetcher);
  assert.equal(result.status,502);
  assert.equal(result.value.source,'ESPN');
  assert.equal(result.value.errorCode,'http');
  assert.equal(result.value.httpStatus,403);
  assert.equal(fixture.stats().calls,1);
  assert.equal(fixture.stats().forbidden,1);
  assert.equal(result.value.snapshotId,undefined);
});

test('schedule HTTP 403 stays partial rather than fabricating completed games',async()=>{
  const fixture=createFixture('compact',{forbiddenSchedule:true});
  const result=await analyzeMatchup('ncaam','100',new AbortController().signal,null,fixture.fetcher);
  assert.equal(result.status,200);
  assert.equal(result.value.historyPartial,true);
  assert.ok(result.value.teams.every(t=>t.historyPartial&&t.recent.length===0));
  assert.equal(result.value.headToHead.length,0);
  assert.equal(fixture.stats().forbidden,4);
});
