# Suspend

Suspend is a small static web utility that lets you "pseudo-suspend" the current page using a bookmarklet.

## What it does

- Builds a standalone bookmarklet whose destination is set when the guide opens.
- Captures basic page metadata from the current tab (URL, title, icons, and preview image when available).
- Opens a versioned `suspend-<hash>.html` page to show a lightweight suspended view with:
  - A large link back to the original page
  - A preview image (Open Graph image or YouTube thumbnail when available)
  - Favicon fallback when no preview image exists

## Project structure

- `src/` – TypeScript for the bookmarklet and suspend screen.
- `public/` – HTML templates for the guide and suspend screen.
- `scripts/build.mts` – Builds the static Pages artifact in `dist/` and the Cloudflare Pages middleware in `functions/`.
- `LICENSE` – License information.

## Usage

1. Open the guide in your browser at the deployment you want the bookmarklet to use.
2. Drag the **Bookmarklet** link to your bookmarks bar.
3. Visit any page you want to suspend.
4. Click the bookmarklet.
5. You will be redirected to the suspended view for that page.

The bookmarklet opens the exact suspend screen version from the same origin
and directory as the guide where you registered it. On Cloudflare Pages,
requests from old bookmarklets or suspended tabs are redirected to the current
version on the same host. The bookmarklet's `#?url=...` fragment carries over
to the new page. To switch deployments, register the bookmarklet from the
desired guide.

On normal static hosting, there are no automatic redirects to the current
version. Replace your saved bookmarklet to pick up a screen update. Old tabs
can no longer reload once their version is gone from both the host and the
browser cache.

### Build locally

Use Node.js 22 and run:

```sh
npm ci
npm run build
python3 -m http.server 8000 --directory dist
```

Open `http://localhost:8000/` and use the bookmarklet from that guide. The same
`dist/` can be served locally or deployed to production and preview hosts.
No deployment URL is needed to build, including with Workers Builds. The build
type-checks both the browser and Node.js code and leaves `public/` unchanged.

Run `npm test` to check content hashes, bookmarklet destinations, and the
middleware and cache rules for root and subpath deployments on Pages. The tests
also check that rebuilds remove obsolete generated Functions without changing
hand-written ones.

### Cloudflare Pages redirects and caching

Build from the project root and use `dist/` as the Cloudflare Pages output
directory. At the root, the build generates one Function,
`functions/_middleware.js`. For GET and HEAD requests to the current
`suspend-<hash>.html`, it fetches the extensionless asset internally and
returns its response unchanged, including any `304 Not Modified` response.
It forwards the query string, method, and conditional headers to the asset.
Legacy and extensionless suspend URLs redirect once to the current `.html`
URL on the same origin with `302` and `Cache-Control: no-store`. The redirect
preserves the query string and leaves the fragment out of `Location`.
JavaScript and other non-target requests pass through, as do methods other
than GET and HEAD. Pages discovers the middleware from `functions/` when
deploying via Git integration or Wrangler.

The build generates `dist/_headers` with a one-year immutable cache policy for
both suspend HTML asset paths and the hashed JavaScript. The middleware and cache
rules target root deployments by default. For a subpath deployment, set
`BASE_URL` to a full URL such as `https://example.com/projects/suspend`. Its
path determines the middleware location (`functions/projects/suspend/_middleware.js`
in this example) and cache rules. Serve the HTML and JavaScript under that subpath
and keep `_headers` at the Cloudflare Pages output root.

After deploying, request the hashed `.html` URL with `curl -sS -D - -o /dev/null`
and check that it returns `200` directly with no `Location` header and includes
`Cache-Control: public, max-age=31536000, immutable`.
Request `suspend.html` to check that it returns `302`, points to the hashed
`.html` URL on the same host, and includes `Cache-Control: no-store`.

## Remove the old service worker

If you used an earlier version of Suspend, remove its service worker and cache once in Chrome:

1. Open Chrome DevTools on the Suspend site and go to **Application → Service Workers**.
2. Find the registration for this site's `sw.js` and check that its scope matches the Suspend site. Select **Unregister** for that registration.
3. In **Application → Cache Storage**, delete only `suspend-page-cache-v1`. Leave all other caches intact.
4. Close all tabs for the Suspend site, then reopen them.

## Notes

- This is a static client-side project; no backend is required.
- Some previews depend on metadata available on the target page.
