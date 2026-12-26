import test from 'node:test';
import assert from 'node:assert/strict';
import { providerSnapshotId } from './provider-snapshot.ts';
test('normalized provider identity is deterministic across object key order',async()=>{
 const a=await providerSnapshotId({league:'nba',teams:[{id:'2',score:100}],partial:false});
 assert.match(a,/^espn-normalized-v1:[a-f0-9]{64}$/);
 assert.equal(a,await providerSnapshotId({partial:false,teams:[{score:100,id:'2'}],league:'nba'}));
 assert.notEqual(a,await providerSnapshotId({league:'nba',teams:[{id:'2',score:101}],partial:false}));
 assert.notEqual(a,await providerSnapshotId({league:'nba',teams:[{id:'2',score:100}],partial:true}));
});
test('array order and missing versus null remain distinct',async()=>{
 assert.notEqual(await providerSnapshotId([1,2]),await providerSnapshotId([2,1]));
 assert.notEqual(await providerSnapshotId({injuries:null}),await providerSnapshotId({}));
});
