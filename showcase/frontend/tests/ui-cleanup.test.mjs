import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("ZONE1 removed the three static helper notes", () => {
  assert.doesNotMatch(html, /id="body-mode-note"/);
  assert.doesNotMatch(html, /id="gaze-source-note"/);
  assert.doesNotMatch(html, /id="input-hint"/);
  assert.ok(!html.includes("B 模式为实验性功能"));
  assert.ok(!html.includes("视线：虹膜几何近似"));
  assert.ok(!html.includes("全程本地运行 · 不上传任何图像"));
});

test("ZONE1 keeps mode switch and dynamic debug elements", () => {
  assert.match(html, /id="mode-switch"/);
  assert.match(html, /id="gaze-debug"/);
  assert.match(html, /id="expression-debug"/);
  assert.match(html, /id="btn-secondary"/);
});
