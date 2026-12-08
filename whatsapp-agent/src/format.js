/** Small text helpers shared by the Render server and the Cloudflare Worker (no Node-only imports). */

/** Human-readable price text that never hides an unconfirmed price. */
export function priceText(product, symbol = "$") {
  if (product.price === null) return "price to be confirmed";
  const amount = symbol + product.price.toFixed(2);
  return product.priceConfirmed ? amount : `${amount} (not final, we confirm before you order)`;
}

export function productUrl(catalog, product) {
  const base = catalog.store.siteUrl.replace(/\/?$/, "/");
  return base ? `${base}product.html?id=${encodeURIComponent(product.id)}` : "";
}
