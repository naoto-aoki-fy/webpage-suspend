import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { minify } from "terser";

function getBaseUrl(baseUrl: string | undefined): URL {
  if (!baseUrl) {
    throw new Error("BASE_URL is required");
  }

  const base = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username || base.password || base.search || base.hash
  ) {
    throw new Error("BASE_URL must be an HTTP(S) base URL without credentials, a query, or a fragment");
  }
  if (!base.pathname.endsWith("/")) {
    base.pathname += "/";
  }
  return base;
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

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

const baseUrl = getBaseUrl(process.env.BASE_URL);
const [compiledBookmarklet, guideTemplate, suspendScript, suspendTemplate] = await Promise.all([
  readFile(".build/browser/bookmarklet.js", "utf8"),
  readFile("public/index.html", "utf8"),
  readFile(".build/browser/suspend.js"),
  readFile("public/suspend.html", "utf8"),
]);
const scriptName = suspendFilename(suspendScript, "js");
const suspendHtml = replaceToken(suspendTemplate, "__SUSPEND_SCRIPT__", scriptName);
const htmlName = suspendFilename(suspendHtml, "html");
const suspendUrl = new URL(htmlName, baseUrl);
const source = replaceToken(compiledBookmarklet, '"__SUSPEND_URL__"', JSON.stringify(suspendUrl.href));
const { code } = await minify(source, {
  compress: { inline: false, sequences: false, join_vars: false },
  mangle: false,
});
if (!code) {
  throw new Error("Terser minification produced no output");
}

const bookmarkletHref = "javascript:" + code
  .replaceAll("%", "%25")
  .replaceAll('"', "%22")
  .replaceAll("\\", "%5C");
const guide = replaceToken(guideTemplate, "__BOOKMARKLET_HREF__", escapeHtmlAttribute(bookmarkletHref));

const headers = [
  suspendUrl.pathname,
  // Cloudflare Pages serves the HTML on this path after redirecting.
  suspendUrl.pathname.slice(0, -".html".length),
  new URL(scriptName, baseUrl).pathname,
].map((path) => `${path}\n  Cache-Control: public, max-age=31536000, immutable\n`).join("\n");

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await Promise.all([
  writeFile("dist/index.html", guide),
  writeFile(`dist/${htmlName}`, suspendHtml),
  writeFile(`dist/${scriptName}`, suspendScript),
  writeFile("dist/_headers", headers),
]);
