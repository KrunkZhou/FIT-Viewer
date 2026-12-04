import assert from "node:assert/strict";
import test from "node:test";
import { activeMessage, messageQuery } from "../src/ui/message-navigation";
import type { MessageInfo, TableQuery } from "../src/model";

const messages: MessageInfo[] = [
  { id: 0, name: "File Id", count: 1, known: true },
  { id: 20, name: "Record", count: 180, known: true },
  { id: 60000, name: "Message 60000", count: 1, known: false },
];
const query: TableQuery = {
  message: 20,
  page: 4,
  size: 20,
  developer: false,
  target: 80,
  timestamp: 100,
  filters: { "3": ["120"] },
};

test("empty message search has no active table or pending target and does not throw", () => {
  for (const selected of [-1, 0, 20, 60000]) {
    const active = activeMessage([], selected);
    assert.equal(active, undefined);
    const next = messageQuery(query, active, false);
    assert.equal(next.message, -1);
    assert.equal(next.target, undefined);
    assert.equal(next.timestamp, undefined);
    assert.deepEqual(next.filters, {});
    assert.equal(next.page, 0);
    assert.equal(next.size, 20);
  }
});

test("search can leave the combined view and clearing search restores the selection", () => {
  assert.equal(activeMessage(messages, -1), -1);
  assert.equal(activeMessage([messages[1]], -1), 20);
  assert.equal(activeMessage(messages, 20), 20);
  assert.equal(activeMessage([messages[0]], 20), -1);
  assert.equal(activeMessage([messages[2]], -1), 60000);
  assert.equal(activeMessage([messages[0]], 0), 0);
});

test("pending navigation targets are applied only to the matching message, including record zero", () => {
  const pending = { message: 20, record: 0 };
  assert.equal(messageQuery(query, 20, true, pending).target, 0);
  assert.equal(messageQuery(query, 0, false, pending).target, undefined);
  assert.equal(
    messageQuery(query, undefined, false, pending).target,
    undefined,
  );
  assert.equal(messageQuery(query, -1, false).target, undefined);
});
