import test from 'node:test';
import assert from 'node:assert/strict';
import { storyIdentity, sameComicIdentity, distinctComicCards, distinctStoryCards } from './publicationIdentity.ts';
// Standalone cases recovered from the original catalogue integrity suite.
test('full text identities normalize formatting and retain different endings and parts', () => {
  assert.equal(storyIdentity({body:'Hello\nworld',title:'One'}),storyIdentity({body:'Hello world',title:'Two'}));
  assert.notEqual(storyIdentity({body:'x'.repeat(500)+'first ending'}),storyIdentity({body:'x'.repeat(500)+'second ending'}));
  assert.notEqual(storyIdentity({body:'世界'}),storyIdentity({body:'你好'}));
  assert.notEqual(storyIdentity({body:'Same',parts:[{number:1,body:'First'}]}),storyIdentity({body:'Same',parts:[{number:1,body:'Second'}]}));
});
test('matching covers do not merge different chapters', () => {
  assert.equal(sameComicIdentity({contentHash:'cover',pages:['a']},{contentHash:'cover',pages:['b']}),false);
  assert.equal(sameComicIdentity({canonicalSourceId:'work',partNumber:1},{canonical:{sourceId:'work',partNumber:2}}),false);
  assert.equal(sameComicIdentity({pages:['a','b']},{pages:['a','b']}),true);
});
test('display grouping preserves original records and distinguishes full page sets', () => {
  const pages=['page-1','page-2','page-3'];
  const list=[{id:'a',pages},{id:'b',pages},{id:'c',pages:[...pages,'last']}];
  assert.equal(distinctComicCards(list).length,2);assert.equal(list.length,3);
  assert.equal(distinctStoryCards([{body:'Same'},{body:'Same'},{body:'Different'}]).length,2);
});
