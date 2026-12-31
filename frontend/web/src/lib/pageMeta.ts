const DEFAULT_TITLE = "balaruc.fr — Location de logements à Balaruc-les-Bains";
const DEFAULT_DESCRIPTION =
  "Avec balaruc.fr, trouvez ou proposez un logement à Balaruc-les-Bains sans intermédiaire, en toute confiance";

function upsertMeta(selector: string, attributes: Record<string, string>) {
  let node = document.head.querySelector(selector);
  if (!node) {
    node = document.createElement(selector.startsWith("link") ? "link" : "meta");
    document.head.appendChild(node);
  }
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, value);
  }
}

export function setPageMeta(input: { title: string; description: string; canonical: string; image?: string }) {
  document.title = input.title;
  upsertMeta('meta[name="description"]', { name: "description", content: input.description });
  upsertMeta('link[rel="canonical"]', { rel: "canonical", href: input.canonical });
  upsertMeta('meta[property="og:title"]', { property: "og:title", content: input.title });
  upsertMeta('meta[property="og:description"]', { property: "og:description", content: input.description });
  upsertMeta('meta[property="og:url"]', { property: "og:url", content: input.canonical });
  upsertMeta('meta[name="twitter:title"]', { name: "twitter:title", content: input.title });
  upsertMeta('meta[name="twitter:description"]', { name: "twitter:description", content: input.description });
  if (input.image) {
    upsertMeta('meta[property="og:image"]', { property: "og:image", content: input.image });
    upsertMeta('meta[name="twitter:image"]', { name: "twitter:image", content: input.image });
  }
}

export function resetPageMeta() {
  setPageMeta({
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    canonical: "https://www.balaruc.fr/",
    image: "https://www.balaruc.fr/hero-balaruc.jpg"
  });
}

export function lodgingCanonical(slug: string): string {
  return `https://www.balaruc.fr/logement/${encodeURIComponent(slug)}`;
}
