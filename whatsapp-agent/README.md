# SK GRIP PRO — WhatsApp Auto-Reply Agent

A bot that answers your customers on WhatsApp 24/7. It uses the **official WhatsApp Cloud API** (from Meta, so your number is not at risk of a ban) and **Claude AI** to write natural replies.

## What it does

- Answers questions about products, prices, ordering, shipping, returns and contact details. Replies in the customer's language (English, Urdu, Roman Urdu…).
- Reads products and contact details **directly from the website files** (`js/products.js`, `js/config.js`). When you change a price on the website, restart the bot and it knows the new price.
- Never invents prices, delivery times or policies. Anything not on the website: "our team will confirm".
- Takes orders: asks for product, quantity, name and city, then **sends you a WhatsApp alert** with the details.
- **Human handoff:** if a customer types *human*, is upset, or the bot can't answer, the bot alerts you and goes quiet in that chat for 12 hours so you can take over. To turn it back on early, send this from your own number: `bot on 923001234567`. To silence it in a chat: `bot off 923001234567`.
- Shows blue ticks and a "typing…" indicator, remembers the last 20 messages of each chat, and ignores duplicate webhook deliveries.
- **Works without AI too:** if no Claude key is set, or the AI is down, it falls back to built-in keyword replies.

## 1. Try it on your computer (no WhatsApp needed)

You need Node.js 22 or newer.

```bash
cd whatsapp-agent
npm install
cp .env.example .env      # optional: add ANTHROPIC_API_KEY for AI replies
npm run chat              # chat with the bot in your terminal
npm test                  # run the checks
```

## 2. Set up WhatsApp Cloud API (one time, free)

1. Go to <https://developers.facebook.com>, then **My Apps > Create App > Business**, and add the **WhatsApp** product.
2. Under **WhatsApp > API Setup**, add your business phone number and verify it.
   > ⚠️ A number used with the Cloud API can't stay logged in to the normal WhatsApp / WhatsApp Business app. Use a separate number for the bot, or move your business number over.
3. Copy the **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID`.
4. Create a **permanent token**: Business Settings > Users > System Users > Add, give it the `whatsapp_business_messaging` and `whatsapp_business_management` permissions, then click Generate token. Put it in `WHATSAPP_TOKEN`. The temporary token on the API Setup page expires after 24 hours.
5. **App settings > Basic > App secret** → `WHATSAPP_APP_SECRET`.
6. Choose any random text for `WHATSAPP_VERIFY_TOKEN`.
7. Put your personal WhatsApp number in `OWNER_NOTIFY_NUMBER` to receive order and handoff alerts.

## 3. Get a Claude API key (for AI replies)

Create a key at <https://console.anthropic.com> and put it in `ANTHROPIC_API_KEY`. Without a key the bot still works, using keyword replies.

## 4. Put it online

The website is on GitHub Pages, which can only host static files. The bot needs a server that is always running. Any Node host works, for example **Render**, **Railway** or a VPS:

- **Root directory:** `whatsapp-agent`
- **Build command:** `npm install`
- **Start command:** `npm start`
- **Environment variables:** everything from `.env.example`. Add them in the host's dashboard, never in git.

> On Render you must deploy the **whole repository** with root directory `whatsapp-agent`, because the bot reads the product files in `../js/`.

Then in Meta: **WhatsApp > Configuration > Webhook > Edit**:

- **Callback URL:** `https://YOUR-APP-URL/webhook`
- **Verify token:** the same value as `WHATSAPP_VERIFY_TOKEN`
- Click **Verify and save**, then subscribe to the **messages** field.

Send a WhatsApp message to your business number. The bot should reply. Opening `https://YOUR-APP-URL/` shows `{"ok":true,...}` when the server is up.

## Files

| File | Purpose |
|---|---|
| `src/server.js` | Web server that receives WhatsApp messages (webhook) |
| `src/agent.js` | Decides the reply, handles handoff and owner alerts |
| `src/prompt.js` | Instructions for the AI. Edit to change tone or rules |
| `src/rules.js` | Keyword replies (used without AI or as a backup) |
| `src/catalog.js` | Loads products and contact info from the website's `js/` files |
| `src/whatsapp.js` | Sends messages and verifies that webhooks come from Meta |
| `src/memory.js` | Chat history, duplicate checks, paused chats (in memory) |

## Notes

- Chat history and paused chats are kept in memory, so they reset when the server restarts.
- WhatsApp only lets businesses send free-form replies within 24 hours of the customer's last message. The bot always replies immediately, so this is fine. Owner alerts work as long as you have messaged the business number in the last 24 hours. Send it "hi" once a day if you rely on alerts.
- AI replies use the `claude-opus-5-5` model (change it with `CLAUDE_MODEL`). Each reply costs a small amount of API credit.
