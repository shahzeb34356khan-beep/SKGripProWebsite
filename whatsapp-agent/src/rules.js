/**
 * Keyword replies. Used when no ANTHROPIC_API_KEY is set, or as a backup when
 * the AI is unavailable. Understands simple English and Roman Urdu.
 */
import { priceText, productUrl } from "./catalog.js";

const has = (text, words) => words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(text));

export function ruleReply(text, catalog) {
  if (catalog.kind === "shop") return shopRuleReply(text, catalog);
  const t = String(text || "").toLowerCase();
  const { store, products } = catalog;
  const shop = `${store.siteUrl}shop.html`;

  if (has(t, ["human", "agent", "person", "owner", "manager", "call me", "insaan", "banda"])) {
    return { text: "Sure! A team member will reply to you here soon. 🙏", handoff: true };
  }

  if (has(t, ["order", "buy", "purchase", "lena", "chahiye", "book"])) {
    return {
      text: "Great! 🛒 Please send:\n1. Product name(s)\n2. Quantity\n3. Your full name\n4. City / delivery address\n\n" +
        `Or add items to your cart at ${shop} and tap *Order on WhatsApp*. We will confirm price, availability and shipping with you.`,
    };
  }
  // A specific product mentioned?
  const keywords = { stand: "Phone Stands", grip: "Phone Grips", holder: "Phone Holders",
    charger: "Chargers", charging: "Chargers", wireless: "Chargers", cable: "Accessories", accessor: "Accessories" };
  const cat = Object.entries(keywords).find(([k]) => t.includes(k));
  if (cat) {
    const list = products.filter((p) => p.category === cat[1]);
    if (list.length) {
      return {
        text: list
          .map((p) => `*${p.name}*\n${p.description}\nPrice: ${priceText(p, store.currencySymbol)}\n${productUrl(catalog, p)}`)
          .join("\n\n") + "\n\nWould you like to order? Just tell me the quantity and your city. 😊",
      };
    }
  }

  if (has(t, ["price", "prices", "cost", "rate", "kitne", "kitna", "qeemat", "keemat", "how much"])) {
    return {
      text: "Here are our products:\n\n" +
        products.map((p) => `- *${p.name}*: ${priceText(p, store.currencySymbol)}`).join("\n") +
        `\n\nWe confirm the final price before your order is final. Browse: ${shop}`,
    };
  }
  if (has(t, ["ship", "shipping", "delivery", "deliver", "track", "tracking", "courier", "kab"])) {
    return {
      text: "🚚 Shipping options, cost and delivery time depend on your location — we confirm them with you before your order is final. " +
        `Tracking is shared after dispatch where available.\nDetails: ${store.siteUrl}shipping.html`,
    };
  }
  if (has(t, ["return", "refund", "exchange", "damaged", "broken", "wrong", "kharab", "toota"])) {
    return {
      text: "Sorry about that! 🙏 Please send your order details and clear photos of the item, packaging and shipping label. " +
        "Please don't send anything back until we confirm the next steps. A team member will review it soon.",
      handoff: true,
    };
  }
  if (has(t, ["pay", "payment", "cod", "cash", "bank", "easypaisa", "jazzcash"])) {
    return { text: "Payment is arranged directly with our team when we confirm your order. A team member will share the options. 😊" };
  }
  if (has(t, ["contact", "phone", "email", "number", "address"])) {
    return { text: `📞 ${store.phone}\n✉️ ${store.email}\n🌐 ${store.siteUrl}` };
  }
  if (has(t, ["product", "products", "catalog", "catalogue", "items", "shop", "kya hai", "available"])) {
    return {
      text: "Our collection:\n" + products.map((p) => `- *${p.name}* (${p.category})`).join("\n") + `\n\nSee all: ${shop}`,
    };
  }
  if (has(t, ["thanks", "thank you", "shukriya", "thx", "ok", "okay"])) {
    return { text: `You're welcome! 😊 Anything else I can help with?` };
  }
  if (has(t, ["hi", "hello", "hey", "salam", "assalam", "aoa", "assalamualaikum", "hlo"])) {
    return {
      text: `Hello! 👋 Welcome to *${store.name}* — ${store.tagline}\n\nHow can I help you?\n` +
        "- Products & prices\n- Place an order\n- Shipping\n- Returns / damaged items\n\nType *human* anytime to talk to our team.",
    };
  }
  return {
    text: `Thanks for your message! I can help with products, prices, orders, shipping and returns. ` +
      `You can also browse ${shop}. Type *human* to talk to our team.`,
  };
}

/** Keyword replies for a business that is not the website (e.g. SK Mobile Shop). */
function shopRuleReply(text, catalog) {
  const t = String(text || "").toLowerCase();
  const { store, services, products } = catalog;
  const ask = "Please tell me the model / item you want and a team member will confirm the price and availability. 😊";

  if (has(t, ["human", "agent", "person", "owner", "manager", "call me", "insaan", "banda", "repair", "sell", "exchange"])) {
    return { text: "Sure! A team member will reply to you here soon. 🙏", handoff: true };
  }
  if (has(t, ["order", "buy", "purchase", "lena", "chahiye", "book", "reserve"])) {
    return { text: "Great! 🛒 Please send:\n1. The model / item you want\n2. Quantity\n3. Your name\n\nWe will confirm the price and availability with you." };
  }
  if (has(t, ["price", "prices", "cost", "rate", "kitne", "kitna", "qeemat", "keemat", "how much"])) {
    // Prices change often: a listed item gets its price, anything else goes to the team.
    const item = products.find((p) => p.price && t.includes(p.name.toLowerCase()));
    if (item) return { text: `*${item.name}*: ${store.currencySymbol}${item.price}${item.notes ? `\n${item.notes}` : ""}\n\nWould you like to buy it? 😊` };
    return { text: "Thanks! 🙏 A team member will confirm the latest price and availability for you here soon.", handoff: true };
  }
  if (has(t, ["address", "location", "where", "kahan", "kidhar", "map", "timing", "timings", "hours", "open", "close", "band"])) {
    const lines = [
      store.address && `📍 ${store.address}`,
      store.mapUrl && `🗺️ ${store.mapUrl}`,
      store.hours && `🕒 ${store.hours}`,
    ].filter(Boolean);
    return lines.length
      ? { text: lines.join("\n") }
      : { text: "A team member will share our location and timings with you soon. 🙏", handoff: true };
  }
  if (has(t, ["contact", "phone", "email", "number", "call"])) {
    const lines = [store.phone && `📞 ${store.phone}`, store.email && `✉️ ${store.email}`].filter(Boolean);
    return { text: lines.length ? lines.join("\n") : "You can message us right here on WhatsApp. 😊" };
  }
  if (has(t, ["thanks", "thank you", "shukriya", "thx", "ok", "okay"])) {
    return { text: "You're welcome! 😊 Anything else I can help with?" };
  }
  const offer = services.length ? "\n\nWe offer:\n" + services.map((x) => `- ${x}`).join("\n") : "";
  if (has(t, ["hi", "hello", "hey", "salam", "assalam", "aoa", "assalamualaikum", "hlo"])) {
    return {
      text: `Hello! 👋 Welcome to *${store.name}*${store.tagline ? ` — ${store.tagline}` : ""}${offer}\n\nHow can I help you? Type *human* anytime to talk to our team.`,
    };
  }
  return { text: `Thanks for your message! ${ask}${offer}\n\nType *human* to talk to our team.` };
}
