import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

const project = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);
const cacheControl = "public, max-age=31536000, immutable";

async function createFixture(t) {
  const dir = await mkdtemp(join(project, ".build", "test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, ".build/browser"), { recursive: true });
  await mkdir(join(dir, "public"));
  await Promise.all(
    [".build/browser/bookmarklet.js", ".build/browser/suspend.js", "public/index.html", "public/suspend.html"]
      .map((file) => copyFile(join(project, file), join(dir, file))),
  );
  return dir;
}

async function build(dir, baseUrl) {
  await run(process.execPath, [join(project, ".build/node/build.mjs")], {
    cwd: dir,
    env: { ...process.env, BASE_URL: baseUrl },
  });

  const dist = join(dir, "dist");
  const files = await readdir(dist);
  const scriptName = files.find((file) => /^suspend-[a-f0-9]{16}\.js$/.test(file));
  const htmlName = files.find((file) => /^suspend-[a-f0-9]{16}\.html$/.test(file));
  assert.deepEqual(files.sort(), ["_headers", "index.html", htmlName, scriptName].sort());

  const [script, html, guide, headers] = await Promise.all(
    [scriptName, htmlName, "index.html", "_headers"].map((file) => readFile(join(dist, file))),
  );
  for (const [name, content, extension] of [[scriptName, script, "js"], [htmlName, html, "html"]]) {
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
    assert.equal(name, `suspend-${hash}.${extension}`);
  }
  return { scriptName, htmlName, html: html.toString(), guide: guide.toString(), headers: headers.toString() };
}

test("suspend filenames change only when their emitted content changes", async (t) => {
  const dir = await createFixture(t);
  const baseUrl = "https://example.com";
  const initial = await build(dir, baseUrl);
  assert.deepEqual(await build(dir, baseUrl), initial);

  const htmlTemplate = join(dir, "public/suspend.html");
  await appendFile(htmlTemplate, "\n<!-- HTML-only change -->\n");
  const htmlChanged = await build(dir, baseUrl);
  assert.notEqual(htmlChanged.htmlName, initial.htmlName);
  assert.equal(htmlChanged.scriptName, initial.scriptName);

  await copyFile(join(project, "public/suspend.html"), htmlTemplate);
  await appendFile(join(dir, ".build/browser/suspend.js"), '\ndocument.title = "Changed suspend behavior";\n');
  const scriptChanged = await build(dir, baseUrl);
  assert.notEqual(scriptChanged.scriptName, initial.scriptName);
  assert.notEqual(scriptChanged.htmlName, initial.htmlName);
});

for (const [baseUrl, prefix] of [
  ["https://example.com/", "/"],
  ["https://example.com/projects/suspend", "/projects/suspend/"],
]) {
  test(`bookmarklet, script, and cache rules match under ${prefix}`, async (t) => {
    const dir = await createFixture(t);
    const { scriptName, htmlName, html, guide, headers } = await build(dir, baseUrl);
    const originalUrl = "https://original.example/article?q=one%20two#section";
    const title = 'Original page & "title"';
    const location = { href: originalUrl };
    const href = guide.match(/href="(javascript:[^"]*)" id="link"/)[1];
    const entities = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };
    const code = decodeURIComponent(href.replace(/&(?:amp|quot|#39|lt|gt);/g, (entity) => entities[entity]))
      .slice("javascript:".length);
    runInNewContext(code, { URL, URLSearchParams, location, document: { title, querySelectorAll: () => [] } });

    const destination = new URL(location.href);
    assert.equal(destination.href.split("#")[0], `https://example.com${prefix}${htmlName}`);
    assert.ok(destination.hash.startsWith("#?"));
    const params = new URLSearchParams(destination.hash.slice(2));
    assert.equal(params.get("url"), originalUrl);
    assert.equal(params.get("title"), title);

    const htmlPath = destination.pathname;
    const finalHtmlPath = htmlPath.replace(/\.html$/, "");
    const scriptSrc = html.match(/<script src="([^"]+)"/)[1];
    const scriptPath = prefix + scriptName;
    assert.equal(new URL(scriptSrc, destination).pathname, scriptPath);
    assert.equal(new URL(scriptSrc, new URL(finalHtmlPath, destination)).pathname, scriptPath);
    assert.deepEqual(
      headers.trimEnd().split("\n\n").sort(),
      [htmlPath, finalHtmlPath, scriptPath].map((path) => `${path}\n  Cache-Control: ${cacheControl}`).sort(),
    );
  });
}
