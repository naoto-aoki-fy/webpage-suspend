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

async function runBuild(dir, baseUrl) {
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
}

async function build(dir, baseUrl) {
  await runBuild(dir, baseUrl);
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

async function loadFunction(...path) {
  const source = await readFile(join(...path), "utf8");
  return import(`data:text/javascript,${encodeURIComponent(source)}`);
}

async function assertGeneratedRoutes(dir, htmlName) {
  assert.deepEqual((await readdir(dir)).sort(), ["_middleware.js", `${htmlName}.js`]);
}

test("suspend filenames change only when their emitted content changes", async (t) => {
  const dir = await createFixture(t);
  const functionsDir = join(dir, "functions");
  const initial = await build(dir);
  assert.deepEqual(await build(dir), initial);
  await assertGeneratedRoutes(functionsDir, initial.htmlName);

  const htmlTemplate = join(dir, "public/suspend.html");
  await appendFile(htmlTemplate, "\n<!-- HTML-only change -->\n");
  const htmlChanged = await build(dir);
  assert.notEqual(htmlChanged.htmlName, initial.htmlName);
  assert.equal(htmlChanged.scriptName, initial.scriptName);
  await assertGeneratedRoutes(functionsDir, htmlChanged.htmlName);
  const { onRequest } = await loadFunction(functionsDir, "_middleware.js");
  const response = await onRequest({ request: new Request(`https://preview.example/${initial.htmlName}`) });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), `https://preview.example/${htmlChanged.htmlName}`);

  await copyFile(join(project, "public/suspend.html"), htmlTemplate);
  await appendFile(join(dir, ".build/browser/suspend.js"), '\ndocument.title = "Changed suspend behavior";\n');
  const scriptChanged = await build(dir);
  assert.notEqual(scriptChanged.scriptName, initial.scriptName);
  assert.notEqual(scriptChanged.htmlName, initial.htmlName);
  await assertGeneratedRoutes(functionsDir, scriptChanged.htmlName);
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

test("Pages redirects suspend aliases once and passes through other requests", async (t) => {
  const origin = "https://preview.example:8443";
  const query = "?source=old%20bookmarklet&url=a%2fb&url=%2B&empty=";

  for (const prefix of ["/", "/projects/suspend/"]) {
    await t.test(prefix, async (t) => {
      const dir = await createFixture(t);
      const { html, htmlName, script, scriptName } = await build(dir, `https://production.example${prefix.slice(0, -1)}`);
      const functionsDir = join(dir, "functions", prefix.slice(1));
      const [{ onRequest }, { onRequestGet, onRequestHead }] = await Promise.all([
        loadFunction(functionsDir, "_middleware.js"),
        loadFunction(functionsDir, `${htmlName}.js`),
      ]);
      const current = htmlName.slice(0, -".html".length);
      const old = current === "suspend-0123456789abcdef" ? "suspend-fedcba9876543210" : "suspend-0123456789abcdef";
      const canonicalPath = prefix + htmlName;
      const assetHeaders = { "Cache-Control": cacheControl, "Content-Type": "text/html", ETag: '"asset"' };
      const nonTargetPaths = [
        prefix + scriptName, prefix + "index.html", prefix + old + ".js", prefix + "suspend-123.html",
        prefix + "suspend-0123456789abcdef0.html", prefix + "suspend-0123456789ABCDEF.html",
        prefix + current + "/", prefix + "nested/suspend", prefix + "not-suspend.html",
        ...(prefix === "/" ? [] : ["/suspend.html", "/projects/suspended/suspend.html"]),
      ];

      // Model Pages' middleware -> matched Function or static asset dispatch.
      async function dispatch(request) {
        const { pathname } = new URL(request.url);
        const env = { ASSETS: { fetch(assetRequest) {
          assert.equal(assetRequest.url, request.url.replace(canonicalPath, prefix + current));
          assert.equal(assetRequest.method, request.method);
          assert.deepEqual([...assetRequest.headers], [...request.headers]);
          const notModified = request.headers.get("If-None-Match") === assetHeaders.ETag;
          return new Response(request.method === "HEAD" || notModified ? null : html, {
            status: notModified ? 304 : 200, headers: assetHeaders,
          });
        } } };
        return onRequest({ request, next: () => {
          if (pathname === canonicalPath) {
            return (request.method === "HEAD" ? onRequestHead : onRequestGet)({ request, env });
          }
          if (pathname === prefix + scriptName) {
            return new Response(request.method === "HEAD" ? null : script, {
              headers: { "Cache-Control": cacheControl, "Content-Type": "text/javascript" },
            });
          }
          return new Response(null, { status: 204 });
        } });
      }

      async function assertCanonical(response, method) {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("Location"), null);
        assert.equal(response.headers.get("Cache-Control"), cacheControl);
        assert.equal(response.headers.get("Content-Type"), "text/html");
        assert.equal(await response.text(), method === "GET" ? html : "");
      }

      for (const method of ["GET", "HEAD"]) {
        for (const search of ["", "?", query]) {
          const canonical = origin + canonicalPath + search;
          for (const path of ["suspend", "suspend.html", old, `${old}.html`, current]) {
            const url = origin + prefix + path + search;
            const response = await dispatch(new Request(url, { method }));
            assert.equal(response.status, 302, `${method} ${url}`);
            assert.equal(response.headers.get("Location"), canonical);
            assert.equal(response.headers.get("Cache-Control"), "no-store");
            assert.equal(await response.text(), "");
            await assertCanonical(await dispatch(new Request(response.headers.get("Location"), { method })), method);
          }
          await assertCanonical(await dispatch(new Request(canonical, { method })), method);
        }

        for (const path of nonTargetPaths) {
          const response = await dispatch(new Request(origin + path + query, { method }));
          assert.equal(response.headers.get("Location"), null);
          if (path === prefix + scriptName) {
            assert.equal(response.status, 200);
            assert.equal(response.headers.get("Cache-Control"), cacheControl);
            assert.equal(await response.text(), method === "GET" ? script : "");
          } else {
            assert.equal(response.status, 204, `${method} ${path} reaches next()`);
          }
        }
      }

      const legacy = origin + prefix + "suspend.html";
      const withFragment = await dispatch(new Request(legacy + query + "#?url=https%3A%2F%2Foriginal.example"));
      assert.equal(withFragment.headers.get("Location"), origin + canonicalPath + query);
      const post = await dispatch(new Request(legacy, { method: "POST" }));
      assert.equal(post.status, 204, "POST reaches next()");
      const notModified = await dispatch(new Request(origin + canonicalPath + query, {
        headers: { "If-None-Match": assetHeaders.ETag },
      }));
      assert.equal(notModified.status, 304);
      assert.equal(notModified.headers.get("Location"), null);
      assert.equal(notModified.headers.get("Cache-Control"), cacheControl);
    });
  }
});

test("changing BASE_URL moves generated Functions and preserves hand-written ones", async (t) => {
  const dir = await createFixture(t);
  const { htmlName } = await build(dir);
  const functionsDir = join(dir, "functions");
  const subpath = "projects/suspend";
  const subpathDir = join(functionsDir, subpath);
  const otherDir = join(functionsDir, "other");
  const otherRoute = "suspend-0000000000000000.html.js";
  const handWritten = "export const onRequest = () => new Response('Other page');";
  await mkdir(otherDir);
  await writeFile(join(otherDir, "_middleware.js"), handWritten);
  await writeFile(join(otherDir, otherRoute), handWritten);

  await build(dir, `https://production.example/${subpath}`);
  assert.deepEqual((await readdir(functionsDir)).sort(), ["other", "projects"]);
  await assertGeneratedRoutes(subpathDir, htmlName);
  const { onRequest } = await loadFunction(subpathDir, "_middleware.js");
  const response = await onRequest({ request: new Request(`https://preview.example/${subpath}/suspend`) });
  assert.equal(response.headers.get("Location"), `https://preview.example/${subpath}/${htmlName}`);

  await build(dir);
  assert.deepEqual(await readdir(subpathDir), []);
  for (const file of ["_middleware.js", otherRoute]) {
    assert.equal(await readFile(join(otherDir, file), "utf8"), handWritten);
  }
});

test("the build stops before changing output when a destination Function conflicts", async (t) => {
  const dir = await createFixture(t);
  const { htmlName, headers } = await build(dir);
  const functionsDir = join(dir, "functions");
  const subpath = "projects/suspend";
  const subpathDir = join(functionsDir, subpath);
  const handWritten = "export const onRequest = () => new Response('Hand-written Function');";
  await mkdir(subpathDir, { recursive: true });

  for (const name of ["_middleware.js", `${htmlName}.js`]) {
    const conflict = join(subpathDir, name);
    await writeFile(conflict, handWritten);
    await assert.rejects(runBuild(dir, `https://production.example/${subpath}`), (error) => {
      assert.ok(error.stderr.includes(`Cannot generate functions/${subpath}/${name}`));
      return true;
    });
    assert.equal(await readFile(conflict, "utf8"), handWritten);
    assert.deepEqual(await readdir(subpathDir), [name]);
    for (const file of ["_middleware.js", `${htmlName}.js`]) {
      assert.match(await readFile(join(functionsDir, file), "utf8"), /^\/\/ Generated by scripts\/build\.mts\./);
    }
    assert.equal(await readFile(join(dir, "dist/_headers"), "utf8"), headers);
    await rm(conflict);
  }
});
