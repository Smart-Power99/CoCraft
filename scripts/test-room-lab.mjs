import assert from 'node:assert/strict';
import test from 'node:test';
import { adopt, head, seed, share } from '../web/hosted/src/room-lab/model.ts';

test('同基线候选独立，固定版本引用保持有效，重复请求不会覆盖共同版本', () => {
  const initial = seed(false);
  const v1 = initial.versions[0];
  const draft = (id, author) => ({ ...v1, id, author, base: v1.id, source: v1.id,
    piece: { ...v1.piece, notes: [author] } });
  const a = draft('a', '林舟');
  const b = draft('b', '乔一');
  const shared = share(share(initial, a), b);
  assert.equal(share(shared, a), shared);
  assert.equal(adopt(shared, b.id, '乔一'), shared);
  assert.equal(adopt(shared, 'unknown', '林舟'), shared);
  const adopted = adopt(shared, b.id, '林舟');
  assert.equal(head(adopted, v1.work), b.id);
  assert.equal(adopt(adopted, a.id, '林舟'), adopted);
  assert.equal(adopt(adopted, b.id, '林舟'), adopted);
  assert.deepEqual(adopted.history[v1.work], [v1.id, b.id]);
  assert.deepEqual(adopted.chat.slice(-2).map(m => m.version), [a.id, b.id]);
  assert.deepEqual(v1.piece.notes, []);
});
