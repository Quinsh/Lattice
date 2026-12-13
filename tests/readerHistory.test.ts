import { it } from "node:test";
import assert from "node:assert/strict";
import { openReader, readerHistory } from "../src/readerHistory.ts";

it("preserves the search and individual scroll positions when traversing links in either direction", () => {
  const start = openReader("a", '"answer"');
  const second = readerHistory(start, { kind: "follow", id: "b", scroll: 327 });
  const again = readerHistory(second, { kind: "back", scroll: 444 });
  assert.deepEqual(again.current, {id:"a", query:'"answer"', scroll:327});
  assert.deepEqual(readerHistory(again, {kind:"forward",scroll:0}).current, {id:"b",scroll:444});
  const branch = readerHistory(again, {kind:"follow",id:"c",scroll:22});
  assert.equal(branch.future.length,0);
  assert.deepEqual(readerHistory(branch, {kind:"open",id:"d"}), openReader("d"));
  assert.equal(readerHistory(start,{kind:"back", scroll:0}), start);
});

it("bounds the size of a repeated link traversal", () => {
  let history = openReader("a");
  for (let i=0; i<150; i++) {
    history = readerHistory(history, {kind:"follow",id:String(i),scroll:i});
  }
  assert.equal(history.past.length,50);
  assert.equal(history.past[0].id,"99");
});
