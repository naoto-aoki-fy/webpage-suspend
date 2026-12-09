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
- `scripts/build.mts` – Builds the static Pages artifact in `dist/`.
- `LICENSE` – License information.

## Usage

1. Open the guide in your browser at the deployment you want the bookmarklet to use.
2. Drag the **Bookmarklet** link to your bookmarks bar.
3. Visit any page you want to suspend.
4. Click the bookmarklet.
5. You will be redirected to the suspended view for that page.

The bookmarklet opens the exact suspend screen version from the same origin
and directory as the guide where you registered it. To switch deployments or
pick up a screen update, replace your saved bookmarklet using the desired
guide. Existing suspended tabs still point to the old
version. Once its files are gone from both the host and your browser cache,
those tabs can no longer reload the suspended view.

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

Run `npm test` to check content hashes, bookmarklet destinations, and cache
rules for root and subpath deployments.

### Cloudflare Pages caching

The build generates `dist/_headers` with a one-year immutable cache policy for
the hashed suspend HTML and JavaScript, but not the guide. Cloudflare Pages
redirects the `.html` URL to the extensionless URL, so both paths are covered.
The cache rules target root deployments by default. For a subpath deployment,
set `BASE_URL` to a full URL such as `https://example.com/projects/suspend`.
Only its path is used, and only for `_headers`. Serve the HTML and JavaScript
under that subpath and keep `_headers` at the Cloudflare Pages output root.

After deploying, request the hashed `.html` URL with `curl -sSL -D - -o /dev/null`
and check that the final `200` response includes
`Cache-Control: public, max-age=31536000, immutable`.

## Remove the old service worker

If you used an earlier version of Suspend, remove its service worker and cache once in Chrome:

1. Open Chrome DevTools on the Suspend site and go to **Application → Service Workers**.
2. Find the registration for this site's `sw.js` and check that its scope matches the Suspend site. Select **Unregister** for that registration.
3. In **Application → Cache Storage**, delete only `suspend-page-cache-v1`. Leave all other caches intact.
4. Close all tabs for the Suspend site, then reopen them.

## Notes

- This is a static client-side project; no backend is required.
- Some previews depend on metadata available on the target page.
