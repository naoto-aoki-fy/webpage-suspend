import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { minify } from "terser";

function getSuspendUrl(pagesUrl: string | undefined): URL {
  if (!pagesUrl) {
    throw new Error("GITHUB_PAGES_URL is required");
  }

  const base = new URL(pagesUrl);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username || base.password || base.search || base.hash
  ) {
    throw new Error("GITHUB_PAGES_URL must be an HTTP(S) base URL without credentials, a query, or a fragment");
  }
  if (!base.pathname.endsWith("/")) {
    base.pathname += "/";
  }
  return new URL("suspend.html", base);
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

const suspendUrl = getSuspendUrl(process.env.GITHUB_PAGES_URL);
const [compiledBookmarklet, guideTemplate] = await Promise.all([
  readFile(".build/browser/bookmarklet.js", "utf8"),
  readFile("public/index.html", "utf8"),
]);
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

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await Promise.all([
  writeFile("dist/index.html", guide),
  copyFile("public/suspend.html", "dist/suspend.html"),
  copyFile(".build/browser/suspend.js", "dist/suspend.js"),
]);
