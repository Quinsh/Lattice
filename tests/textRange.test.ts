import { it } from "node:test";
import assert from "node:assert/strict";
import { textRange } from "../src/textRange.ts";

it("returns source offsets after canonical composition, case expansion and whitespace folding", () => {
  for (const [prefix, source, query] of [
    ["🌱 \t   ", "cafe\u0301", "CAFÉ"],
    ["cafe\u0301 \t\n", "서울", "서울"],
    ["İstanbul\r\n\r\n", "x\r\ny\t   z", "x y z"],
    ["  ", "İ", "i"],
    ["🇹🇼\r\n", "🌿\t \tX", "🌿 x"],
    ["A\n  \n", "東京", "東京"],
    ["M ", "[A]+", "[a]+"],
  ]) {
    assert.deepEqual(textRange(prefix + source + "!", query), { start: prefix.length, end: prefix.length + source.length });
  }
  assert.equal(textRange("irrelevant", "  "), undefined);
  assert.equal(textRange("plain cafe", "café"), undefined);
});
