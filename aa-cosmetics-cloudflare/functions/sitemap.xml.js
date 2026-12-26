const SITE = "https://a-a-cosmetics.pages.dev";

const COLLECTIONS = [
  "skincare",
  "haircare",
  "bodycare",
  "babycare",
  "others"
];

function slugify(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 70) || "product";
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function onRequestGet({ env }) {
  if (!env.DB) {
    return new Response("Sitemap temporarily unavailable.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  try {
    const result = await env.DB.prepare(
      "SELECT id, data_json FROM catalog_products WHERE is_archived = 0 ORDER BY sort_order ASC"
    ).all();

    const urls = [
      SITE + "/",
      SITE + "/policies.html",
      ...COLLECTIONS.map(category => SITE + "/collections/" + encodeURIComponent(category))
    ];

    for (const row of result.results || []) {
      let product;
      try {
        product = JSON.parse(row.data_json);
      } catch {
        continue;
      }
      const id = product && product.id != null ? product.id : row.id;
      if (id == null || !product || !product.name) continue;
      urls.push(SITE + "/products/" + slugify(product.name) + "--" + encodeURIComponent(String(id)));
    }

    const uniqueUrls = [...new Set(urls)];
    const body = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      uniqueUrls.map(url => "  <url><loc>" + xmlEscape(url) + "</loc></url>").join("\n") +
      "\n</urlset>\n";

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=300, s-maxage=900"
      }
    });
  } catch {
    return new Response("Sitemap temporarily unavailable.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
}
