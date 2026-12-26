import test from 'node:test';
import assert from 'node:assert/strict';
import { espnComparison } from './nba-history.ts';

test('shared NBA history deduplicates schedules and normalizes team aliases', async () => {
  const events = Array.from({length: 5}, (_, i) => ({
    id: String(i + 1), date: new Date(Date.UTC(2025, 10, i + 1)).toISOString(),
    status: {type: {completed: true}},
    competitions: [{competitors: [
      {homeAway: 'home', team: {abbreviation: 'GSW'}, score: {value: 110}},
      {homeAway: 'away', team: {abbreviation: 'NYK'}, score: {displayValue: '100'}}
    ]}]
  }));
  const calls: string[] = [];
  const fetcher: typeof fetch = async input => {
    calls.push(String(input));
    return Response.json({events});
  };
  const result = await espnComparison(10, 20, 5, fetcher);
  assert.equal(calls.length, 2);
  assert.equal(result.partial, false);
  assert.equal(result.left.games, 5);
  assert.equal(result.left.wins, 5);
  assert.equal(result.left.pointsFor, 110);
  assert.equal(result.right.losses, 5);
  assert.equal(result.right.pointsAgainst, 110);
  assert.equal(result.left.recent[0].date, '2025-11-05');
});

test('shared NBA history rejects unsupported team IDs before fetching', async () => {
  const fetcher: typeof fetch = async () => { throw new Error('unexpected fetch'); };
  await assert.rejects(espnComparison(31, 2, 5, fetcher), /Unsupported NBA team ID/);
});
