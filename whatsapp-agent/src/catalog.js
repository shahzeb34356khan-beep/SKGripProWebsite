/**
 * Loads the store settings and product list straight from the website files
 * (../js/config.js and ../js/products.js), so the bot always knows the same
 * products, prices and contact details as the website. Edit those files, restart
 * the bot, and it is up to date.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE_JS = path.resolve(here, "..", "..", "js");

/** Run a browser script that assigns to window.* and return that window object. */
function runSiteScript(file, sandboxWindow) {
  const code = fs.readFileSync(file, "utf8");
  vm.runInNewContext(code, { window: sandboxWindow }, { filename: file, timeout: 1000 });
  return sandboxWindow;
}

/**
 * Which business this bot answers for:
 *   BUSINESS_PROFILE not set -> SK GRIP PRO, products read from the website files.
 *   BUSINESS_PROFILE=profiles/sk-mobile-shop.json -> that shop only, no website.
 */
export function loadBusiness(profile = process.env.BUSINESS_PROFILE) {
  return profile ? loadProfile(path.resolve(here, "..", profile)) : loadCatalog();
}

/** A business that is not the website (e.g. SK Mobile Shop), described in a JSON file. */
export function loadProfile(file) {
  const p = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!p.name) throw new Error(`${file}: "name" is required`);
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  return {
    kind: "shop",
    store: {
      name: String(p.name),
      tagline: p.tagline || "",
      about: p.about || "",
      siteUrl: "",
      currencySymbol: p.currencySymbol || "Rs ",
      phone: p.phone || "",
      email: p.email || "",
      address: p.address || "",
      mapUrl: p.mapUrl || "",
      hours: p.hours || "",
    },
    services: list(p.services),
    notes: list(p.notes),
    products: (Array.isArray(p.items) ? p.items : []).filter((i) => i && i.name).map((i) => ({
      name: String(i.name),
      price: i.price === undefined || i.price === null || i.price === "" ? "" : String(i.price),
      notes: i.notes ? String(i.notes) : "",
    })),
  };
}

export function loadCatalog(siteJsDir = SITE_JS) {
  const win = {};
  runSiteScript(path.join(siteJsDir, "config.js"), win);
  runSiteScript(path.join(siteJsDir, "products.js"), win);

  const store = win.STORE_CONFIG || {};
  const products = Array.isArray(win.products) ? win.products : [];
  return {
    kind: "website",
    store: {
      name: store.storeName || "SK GRIP PRO",
      tagline: store.tagline || "",
      siteUrl: store.siteUrl || "",
      currencySymbol: store.currencySymbol || "$",
      currency: store.currency || "USD",
      phone: store.phone || "",
      whatsapp: store.whatsapp || "",
      email: store.email || "",
      address: store.address || "",
    },
    products: products.map((p) => ({
      id: String(p.id),
      name: String(p.name),
      price: typeof p.price === "number" && Number.isFinite(p.price) ? p.price : null,
      priceConfirmed: p.priceConfirmed === true,
      category: p.category || "",
      description: p.description || "",
      available: p.available !== false,
    })),
  };
}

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
