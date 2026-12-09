# Suspend

Suspend is a small static web utility that lets you "pseudo-suspend" the current page using a bookmarklet.

## What it does

- Embeds a standalone bookmarklet in the guide page at build time.
- Captures basic page metadata from the current tab (URL, title, icons, and preview image when available).
- Opens `suspend.html` to show a lightweight suspended view with:
  - A large link back to the original page
  - A preview image (Open Graph image or YouTube thumbnail when available)
  - Favicon fallback when no preview image exists

## Project structure

- `src/` – TypeScript for the bookmarklet and suspend screen.
- `public/` – HTML templates for the guide and suspend screen.
- `scripts/build.mts` – Builds the static Pages artifact in `dist/`.
- `LICENSE` – License information.

## Usage

1. Open the deployed site or a locally served build in your browser.
2. Drag the **Bookmarklet** link to your bookmarks bar.
3. Visit any page you want to suspend.
4. Click the bookmarklet.
5. You will be redirected to the suspended view for that page.

### Build locally

Use Node.js 22 and run:

```sh
npm ci
GITHUB_PAGES_URL=http://localhost:8000 npm run build
python3 -m http.server 8000 --directory dist
```

Open `http://localhost:8000/` and use the bookmarklet from that guide. Set
`GITHUB_PAGES_URL` to the full base URL where you will serve `dist/`, including
any project subpath (for example, `https://owner.github.io/suspend`). The build
type-checks both the browser and Node.js code and leaves `public/` unchanged.

## Remove the old service worker

If you used an earlier version of Suspend, remove its service worker and cache once in Chrome:

1. Open Chrome DevTools on the Suspend site and go to **Application → Service Workers**.
2. Find the registration for this site's `sw.js` and check that its scope matches the Suspend site. Select **Unregister** for that registration.
3. In **Application → Cache Storage**, delete only `suspend-page-cache-v1`. Leave all other caches intact.
4. Close all tabs for the Suspend site, then reopen them.

## Notes

- This is a static client-side project; no backend is required.
- Some previews depend on metadata available on the target page.
