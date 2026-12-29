import { test } from "node:test";
import assert from "node:assert/strict";
import {
  scan,
  render,
  invalid,
  example,
  parse,
  serialize,
  defaults,
} from "../src/alma/prompt-app.ts";

test("matches full-width and repeated variables, keeping inserted content literal", () => {
  const text = "｛｛ 姓名 ｝｝ {{姓名}} {{a.b}} {{__proto__}}";
  const fields = scan(text);
  assert.deepEqual(
    fields.map((f) => f.name),
    ["姓名", "a.b", "__proto__"],
  );
  fields[0]!.value = "$&{{a.b}}";
  fields[1]!.value = "line1\nline2";
  fields[2]!.value = "literal";
  assert.equal(render(text, fields), "$&{{a.b}} $&{{a.b}} line1\nline2 literal");
  assert.equal(scan("{{a.b}}", fields)[0], fields[1]);
});
test("distinguishes missing required inputs from optional ones and accepts zero", () => {
  const fields = scan("{{count}} {{other}}");
  const settings = { ...defaults, fields };
  fields[0]!.type = "number";
  fields[1]!.required = false;
  assert.equal(invalid(settings), undefined);
  assert(invalid(settings, true));
  fields[0]!.value = "0";
  assert.equal(invalid(settings, true), undefined);
  fields[0]!.value = "NaN";
  assert(invalid(settings, true));
});
test("round-trips the template without local identity and rejects mismatched fields", () => {
  const json = serialize(example);
  const imported = parse(json);
  assert.deepEqual(imported.app, example.app);
  assert.equal(imported.id, "");
  assert.throws(() => parse(json.replace("{{原文}}", "{{别名}}")));
  assert.throws(() => parse(json.replace('"textarea"', '"__proto__"')));
  assert.throws(() => parse(json.replace('"inherit"', '"selected"')));
  assert.throws(() => parse(json.replace('"简洁，正式，轻松"', '"正式"')));
});
