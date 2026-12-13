import { it } from "node:test";
import assert from "node:assert/strict";
import { textRange, textRanges } from "../src/textRange.ts";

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

it("advances through consecutive folded, decomposed and non-Latin matches without losing source offsets", () => {
  const source = "🌱  Cafe\u0301\r\n서울  café\t   " + "서울".normalize("NFD") + "    CAFE\u0301 서울!";
  const matches = [...textRanges(source, "CAFÉ 서울")];
  assert.deepEqual(matches.map(hit => source.slice(hit.start, hit.end)),
    ["Cafe\u0301\r\n서울", "café\t   " + "서울".normalize("NFD"), "CAFE\u0301 서울"]);
  assert.deepEqual([...textRanges("aaaa", "aa")], [{ start: 0, end: 2 }, { start: 2, end: 4 }]);
  assert.deepEqual([...textRanges("Repeat.   Repeat.   Repeat.", "repeat.")],
    [{ start: 0, end: 7 }, { start: 10, end: 17 }, { start: 20, end: 27 }]);
  assert.deepEqual([...textRanges("İİİ", "i")], [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }]);
});

it("selects whole emoji and never counts one grapheme twice", () => {
  for (const prefix of ["", "İ", "cafe\u0301 "]) {
    const family = "👩‍👩‍👦", waving = "👋🏾", flag = "🇹🇼";
    for (const [query, symbol] of [["👩", family], ["👋", waving], ["🇹", flag]]) {
      const source = prefix + symbol + " " + symbol;
      const hits = [...textRanges(source, query)];
      assert.deepEqual(hits.map(hit => source.slice(hit.start, hit.end)), [symbol, symbol]);
    }
  }
});
