(() => {
  function setOpenGraph(property: string, content: string) {
    let meta = document.querySelector<HTMLMetaElement>(`meta[property="${property}"]`);
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("property", property);
      document.head.appendChild(meta);
    }
    meta.content = content;
  }

  function parseFavicon(value: string): Record<string, string> | undefined {
    try {
      const data: unknown = JSON.parse(value);
      if (!data || typeof data !== "object" || !("href" in data) || typeof data.href !== "string") {
        return;
      }
      const attributes = Object.entries(data).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      );
      return Object.fromEntries(attributes);
    } catch {
      return;
    }
  }

  function addFavicons(values: string[], baseUrl: URL): string | undefined {
    let firstFavicon: string | undefined;
    let svgFavicon: string | undefined;
    for (const value of values) {
      const attributes = parseFavicon(value);
      if (!attributes) {
        continue;
      }

      let href: string;
      try {
        href = new URL(attributes.href, baseUrl).href;
      } catch {
        continue;
      }
      const link = document.createElement("link");
      for (const [key, value] of Object.entries(attributes)) {
        link.setAttribute(key, key === "href" ? href : value);
      }
      document.head.appendChild(link);
      firstFavicon ??= href;
      if (attributes.href.toLowerCase().endsWith(".svg")) {
        svgFavicon ??= href;
      }
    }
    return svgFavicon ?? firstFavicon;
  }

  function addImage(link: HTMLAnchorElement, href: string, isPreview: boolean) {
    const image = document.createElement("img");
    image.style.display = "none";
    image.addEventListener("load", () => {
      image.style.display = isPreview ? "block" : "inline-block";
    });
    image.referrerPolicy = "no-referrer";
    image.style.width = isPreview ? "100%" : "15vw";
    image.style.height = "auto";
    if (!isPreview) {
      image.style.verticalAlign = "sub";
    }
    image.src = href;
    link.appendChild(image);
  }

  const pageUrl = new URL(location.href);
  if (pageUrl.search) {
    location.href = `${pageUrl.pathname}#?${pageUrl.search.slice(1)}`;
    return;
  }

  const params = new URLSearchParams(pageUrl.hash.startsWith("#?") ? pageUrl.hash.slice(2) : "");
  const originalUrl = params.get("url");
  const title = params.get("title");
  const previewUrl = params.get("ogimg");

  if (originalUrl) {
    let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.rel = "canonical";
      document.head.appendChild(canonical);
    }
    canonical.href = originalUrl;
    setOpenGraph("og:url", originalUrl);
  }
  if (previewUrl) {
    setOpenGraph("og:image", previewUrl);
  }
  if (title) {
    setOpenGraph("og:title", title);
  }
  if (!originalUrl) {
    return;
  }

  const baseUrl = new URL(originalUrl);
  const favicon = addFavicons(params.getAll("favicon"), baseUrl);
  const link = document.createElement("a");
  link.style.fontSize = "15vw";
  link.href = originalUrl;

  if (previewUrl) {
    addImage(link, new URL(previewUrl, baseUrl).href, true);
  } else if (favicon) {
    addImage(link, favicon, false);
  }

  const linkText = document.createElement("span");
  linkText.style.wordBreak = "break-all";
  linkText.textContent = title || originalUrl;
  link.appendChild(linkText);
  if (title) {
    document.title = title;
  }
  document.body.appendChild(link);
})();
