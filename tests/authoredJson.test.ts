import { it } from "node:test";
import assert from "node:assert/strict";
import { parseAuthoredJson } from "../src/authoredJson.ts";

it("rejects duplicate object keys, including escaped, nested and spaced forms", () => {
  for (const raw of [
    '{"id":0,"id":1}',
    '{"id":0, "i\\u0064" \t: null}',
    '{"n": {"x":4, "x":0}}',
    '[{},{"a":1,"a":false}]',
    '{"":1,"":2}',
    '{"假":1,"\\u5047":2}',
    '{"a\\\"":true, "a\\u0022":[]}',
  ]) assert.throws(() => parseAuthoredJson(raw),/duplicate/i);
});

it("preserves similar keys in different objects, arbitrary Markdown and escaped strings", () => {
  const data = [{
    "id": '{"id":1,"id":2}', "x:y": '}" : { }', abc: { id: 22, '"': "\\", "🌿": "abc" },
    content: '保留\n---\t'.repeat(3000),
  }, {id:true, nested:[{title:"one"},{title:"two"}]}];
  const raw = JSON.stringify(data,null,2);
  assert.deepEqual(parseAuthoredJson(raw),data);
  assert.throws(() => parseAuthoredJson(raw.slice(0,-1)));
});
