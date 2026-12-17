const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluatePolicy, CONTEXTS } = require('./pr-merge-policy.cjs');

function approval(reviews, author = 'contributor') {
  return evaluatePolicy({
    pr: { user: { login: author }, base: { ref: 'main' }, head: { sha: 'head' } },
    mainSha: 'base',
    comparison: { merge_base_commit: { sha: 'base' }, status: 'ahead' },
    commits: [{ parents: [{}] }],
    verification: { verified: true, reason: 'valid', signature: '-----BEGIN PGP SIGNATURE-----' },
    reviews,
  }).approval;
}
const review = (login, id, state = 'APPROVED', commit_id = 'head') =>
  ({ user: { login }, id, state, commit_id });

test('each named reviewer can independently approve the current head', () => {
  for (const reviewer of ['akhil-glb', 'ShikshaRoy-ai', 'muralidharans-glb']) {
    assert.deepEqual(approval([review(reviewer, 1)]), []);
  }
  assert.equal(CONTEXTS.approval, 'PR approval (akhil-glb)');
});
test('unlisted reviewers, stale approvals, and backup author self-approvals do not count', () => {
  assert.equal(approval([review('other', 1)]).length, 1);
  assert.equal(approval([review('shiksharoy-ai', 1, 'APPROVED', 'old')]).length, 1);
  assert.equal(approval([review('muralidharans-glb', 1)], 'muralidharans-glb').length, 1);
  assert.deepEqual(approval([review('shiksharoy-ai', 1)], 'muralidharans-glb'), []);
});
test('latest decisive review applies per approver', () => {
  const approved = review('shiksharoy-ai', 1);
  const dismissed = review('shiksharoy-ai', 2, 'DISMISSED');
  assert.equal(approval([dismissed, approved]).length, 1);
  assert.deepEqual(approval([dismissed, approved, review('muralidharans-glb', 3)]), []);
  assert.deepEqual(approval([approved, review('shiksharoy-ai', 2, 'COMMENTED')]), []);
  assert.equal(approval([approved, review('shiksharoy-ai', 2, 'CHANGES_REQUESTED')]).length, 1);
});
test('preserves only the existing akhil author exception', () => {
  assert.deepEqual(approval([], 'akhil-glb'), []);
  assert.equal(approval([], 'shiksharoy-ai').length, 1);
});
