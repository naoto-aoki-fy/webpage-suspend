import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { minify } from "terser";

function getHeaderBasePath(baseUrl: string | undefined): string {
  if (!baseUrl) {
    return "/";
  }

  const base = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username || base.password || base.search || base.hash
  ) {
    throw new Error("BASE_URL must be an HTTP(S) base URL without credentials, a query, or a fragment");
  }
  return base.pathname.endsWith("/") ? base.pathname : base.pathname + "/";
}

function suspendFilename(contents: Buffer | string, extension: "js" | "html"): string {
  const hash = createHash("sha256").update(contents).digest("hex").slice(0, 16);
  return `suspend-${hash}.${extension}`;
}

function replaceToken(source: string, token: string, value: string): string {
  if (!source.includes(token)) {
    throw new Error(`Missing build placeholder ${token}`);
  }
  return source.replace(token, () => value);
}

function inlineScriptString(value: string): string {
  // Prevent HTML from interpreting any part of the string as a script tag.
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

const headerBasePath = getHeaderBasePath(process.env.BASE_URL);
const [compiledBookmarklet, guideTemplate, suspendScript, suspendTemplate] = await Promise.all([
  readFile(".build/browser/bookmarklet.js", "utf8"),
  readFile("public/index.html", "utf8"),
  readFile(".build/browser/suspend.js"),
  readFile("public/suspend.html", "utf8"),
]);
const scriptName = suspendFilename(suspendScript, "js");
const suspendHtml = replaceToken(suspendTemplate, "__SUSPEND_SCRIPT__", scriptName);
const htmlName = suspendFilename(suspendHtml, "html");
const { code } = await minify(compiledBookmarklet, {
  compress: { inline: false, sequences: false, join_vars: false },
  mangle: false,
});
if (!code) {
  throw new Error("Terser minification produced no output");
}

// Leave one slot in the minified code for the guide to fill at page load.
const bookmarkletParts = code.split("__SUSPEND_URL__");
if (bookmarkletParts.length !== 2) {
  throw new Error("Expected one bookmarklet destination placeholder after minification");
}
let guide = guideTemplate;
for (const [token, value] of [
  ["__SUSPEND_FILENAME__", htmlName],
  ["__BOOKMARKLET_PREFIX__", bookmarkletParts[0]],
  ["__BOOKMARKLET_SUFFIX__", bookmarkletParts[1]],
]) {
  guide = replaceToken(guide, token, inlineScriptString(value));
}

const headers = [
  headerBasePath + htmlName,
  // Cloudflare Pages serves the HTML on this path after redirecting.
  headerBasePath + htmlName.slice(0, -".html".length),
  headerBasePath + scriptName,
].map((path) => `${path}\n  Cache-Control: public, max-age=31536000, immutable\n`).join("\n");

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await Promise.all([
  writeFile("dist/index.html", guide),
  writeFile(`dist/${htmlName}`, suspendHtml),
  writeFile(`dist/${scriptName}`, suspendScript),
  writeFile("dist/_headers", headers),
]);
