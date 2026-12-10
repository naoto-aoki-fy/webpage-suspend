import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
  const env = { ...process.env };
  delete env.BASE_URL;
  delete env.CF_PAGES_URL;
  if (baseUrl !== undefined) {
    env.BASE_URL = baseUrl;
  }

  await run(process.execPath, [join(project, ".build/node/build.mjs")], {
    cwd: dir,
    env,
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
  return {
    scriptName,
    htmlName,
    script: script.toString(),
    html: html.toString(),
    guide: guide.toString(),
    headers: headers.toString(),
  };
}

test("suspend filenames change only when their emitted content changes", async (t) => {
  const dir = await createFixture(t);
  const initial = await build(dir);
  assert.deepEqual(await build(dir), initial);
  assert.deepEqual(await readdir(join(dir, "functions")), [`${initial.htmlName}.js`]);

  const htmlTemplate = join(dir, "public/suspend.html");
  await appendFile(htmlTemplate, "\n<!-- HTML-only change -->\n");
  const htmlChanged = await build(dir);
  assert.notEqual(htmlChanged.htmlName, initial.htmlName);
  assert.equal(htmlChanged.scriptName, initial.scriptName);
  assert.deepEqual(await readdir(join(dir, "functions")), [`${htmlChanged.htmlName}.js`]);

  await copyFile(join(project, "public/suspend.html"), htmlTemplate);
  await appendFile(join(dir, ".build/browser/suspend.js"), '\ndocument.title = "Changed suspend behavior";\n');
  const scriptChanged = await build(dir);
  assert.notEqual(scriptChanged.scriptName, initial.scriptName);
  assert.notEqual(scriptChanged.htmlName, initial.htmlName);
  assert.deepEqual(await readdir(join(dir, "functions")), [`${scriptChanged.htmlName}.js`]);
});

function createElement(tagName) {
  return {
    tagName,
    style: {},
    children: [],
    appendChild(child) { this.children.push(child); },
    setAttribute(name, value) { this[name] = value; },
    addEventListener() {},
  };
}

test("one build registers working bookmarklets from each guide location", async (t) => {
  const { guide, htmlName, script } = await build(await createFixture(t));
  const guideLinkAndScript = guide.match(/<a\b([^>]*)>Bookmarklet<\/a>\s*<script>([\s\S]*?)<\/script>/);
  assert.ok(guideLinkAndScript, "the setup script immediately follows the bookmarklet link");
  const [, attributes, guideScript] = guideLinkAndScript;
  assert.doesNotMatch(attributes, /\bhref\s*=/i);
  const [, linkId] = attributes.match(/\bid="([^"]+)"/);

  for (const [name, guideUrl, expectedDirectory] of [
    ["production root", "https://suspend.example/", "https://suspend.example/"],
    ["preview host", "https://preview.suspend.example/", "https://preview.suspend.example/"],
    ["subdirectory index", "http://localhost:8000/projects/suspend%20guide-$&/index.html?from=docs#install",
      "http://localhost:8000/projects/suspend%20guide-$&/"],
  ]) {
    await t.test(name, () => {
      const link = {};
      runInNewContext(guideScript, {
        URL,
        document: { baseURI: guideUrl, getElementById: (id) => id === linkId ? link : null },
      });

      const bookmark = new URL(link.href);
      assert.equal(bookmark.protocol, "javascript:");
      const code = decodeURIComponent(bookmark.href.slice("javascript:".length));
      const originalUrl = "https://original.example/article?q=one%20two#section";
      const title = 'Original page & "title"';
      const location = { href: originalUrl };
      runInNewContext(code, { URL, URLSearchParams, location, document: { title, querySelectorAll: () => [] } });

      const destination = new URL(location.href);
      assert.equal(destination.href.split("#")[0], expectedDirectory + htmlName);
      assert.ok(destination.hash.startsWith("#?"));
      const params = new URLSearchParams(destination.hash.slice(2));
      assert.equal(params.get("url"), originalUrl);
      assert.equal(params.get("title"), title);

      const document = {
        title: "",
        head: createElement("head"),
        body: createElement("body"),
        querySelector: () => null,
        createElement,
      };
      runInNewContext(script, { URL, URLSearchParams, location, document });
      assert.equal(document.title, title);
      const [backLink] = document.body.children;
      assert.equal(backLink.tagName, "a");
      assert.equal(backLink.href, originalUrl);
      assert.equal(backLink.children.find((child) => child.tagName === "span")?.textContent, title);
    });
  }
});

test("script references and cache rules match root and subpath deployments", async (t) => {
  const dir = await createFixture(t);
  const { headers: rootHeaders, ...root } = await build(dir);
  const { headers: subpathHeaders, ...subpath } = await build(dir, "https://example.com/projects/suspend");
  assert.deepEqual(subpath, root, "BASE_URL does not change the guide or suspend assets");

  const { html, htmlName, scriptName } = root;
  const [, scriptSrc] = html.match(/<script src="([^"]+)"/);
  for (const [headers, prefix] of [[rootHeaders, "/"], [subpathHeaders, "/projects/suspend/"]]) {
    const htmlPath = prefix + htmlName;
    const finalHtmlPath = htmlPath.replace(/\.html$/, "");
    const scriptPath = prefix + scriptName;
    for (const path of [htmlPath, finalHtmlPath]) {
      assert.equal(new URL(scriptSrc, "https://example.com" + path).href, "https://example.com" + scriptPath);
    }
    assert.deepEqual(
      headers.trimEnd().split("\n\n").sort(),
      [htmlPath, finalHtmlPath, scriptPath].map((path) => `${path}\n  Cache-Control: ${cacheControl}`).sort(),
    );
  }
});

test("the Pages Function serves the extensionless asset at the .html route", async (t) => {
  const dir = await createFixture(t);
  const { html, htmlName } = await build(dir);
  const functionsDir = join(dir, "functions");
  const otherRoute = join(functionsDir, "suspend-0000000000000000.html.js");
  const otherHandler = "export const onRequestGet = () => new Response('Other page');";
  await writeFile(otherRoute, otherHandler);
  const baseUrl = "https://example.com/projects/suspend";
  await build(dir, baseUrl);

  assert.ok(!(await readdir(functionsDir)).includes(`${htmlName}.js`));
  assert.equal(await readFile(otherRoute, "utf8"), otherHandler);
  const functionSource = await readFile(join(functionsDir, "projects/suspend", `${htmlName}.js`), "utf8");
  const { onRequestGet, onRequestHead } = await import(`data:text/javascript,${encodeURIComponent(functionSource)}`);
  const url = `${baseUrl}/${htmlName}?source=bookmarklet`;
  const assetUrl = url.replace(".html?", "?");
  const assetHeaders = { "Cache-Control": cacheControl, "Content-Type": "text/html", ETag: '"asset"' };

  for (const [handler, method, status] of [
    [onRequestGet, "GET", 200],
    [onRequestHead, "HEAD", 200],
    [onRequestGet, "GET", 304],
  ]) {
    const headers = status === 304 ? { "If-None-Match": assetHeaders.ETag } : {};
    const request = new Request(url, { method, headers });
    const body = method === "GET" && status === 200 ? html : null;
    const asset = new Response(body, { status, headers: assetHeaders });
    const env = { ASSETS: { fetch(assetRequest) {
      assert.equal(assetRequest.url, assetUrl);
      assert.equal(assetRequest.method, method);
      assert.deepEqual([...assetRequest.headers], [...request.headers]);
      return asset;
    } } };

    const response = await handler({ request, env });
    assert.equal(response, asset);
    assert.equal(response.headers.get("Location"), null);
    assert.equal(await response.text(), body ?? "");
  }
});
