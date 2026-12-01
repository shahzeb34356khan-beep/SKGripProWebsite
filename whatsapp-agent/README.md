# SK GRIP PRO — WhatsApp Auto-Reply Agent

A bot that answers your customers on WhatsApp 24/7. It uses the **official WhatsApp Cloud API** (from Meta, so your number is not at risk of a ban) and **Claude AI** to write natural replies.

## What it does

- Answers questions about products, prices, ordering, shipping, returns and contact details. Replies in the customer's language (English, Urdu, Roman Urdu…).
- Reads products and contact details **directly from the website files** (`js/products.js`, `js/config.js`). When you change a price on the website, restart the bot and it knows the new price.
- Never invents prices, delivery times or policies. Anything not on the website: "our team will confirm".
- Takes orders: asks for product, quantity, name and city, then **sends you a WhatsApp alert** with the details.
- **Human handoff:** if a customer types *human*, is upset, sends a photo or voice note, or the bot can't answer, the bot alerts you and goes quiet in that chat so you can take over.
- **Relay:** you chat with customers from your **personal** WhatsApp. The bot forwards their messages and photos to you, and your replies go to them from the shop number. See [Talking to customers yourself](#talking-to-customers-yourself).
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

## 4. Put it online (Render)

The website is on GitHub Pages, which can only host static files. The bot needs a server that is always running. The repository includes a `render.yaml` file, so Render sets most things up for you:

1. Sign up at <https://render.com> with your GitHub account.
2. Click **New > Blueprint**, choose the `SKGripProWebsite` repository and branch `main`.
3. Render shows the `skgrippro-whatsapp-agent` service and asks for the secret values. Paste in:
   - `WHATSAPP_TOKEN`: your permanent token
   - `WHATSAPP_PHONE_NUMBER_ID`: your Phone number ID
   - `WHATSAPP_APP_SECRET`: your App secret
   - `ANTHROPIC_API_KEY`: your Claude key (leave empty for keyword replies only)
   - `OWNER_NOTIFY_NUMBER`: your **personal** WhatsApp number, digits only, e.g. `923001234567`. It must be different from the bot's number.
4. Click **Apply**. Wait until the deploy shows **Live**, then open the service URL (e.g. `https://skgrippro-whatsapp-agent.onrender.com`). It should show `{"ok":true,...}`.
5. In Render, open the service, go to **Environment**, and copy the value of `WHATSAPP_VERIFY_TOKEN` (Render generated it).

> **Free vs paid:** the free plan goes to sleep after 15 minutes without messages. The first message after that can take up to a minute to get a reply. For instant replies all day, change the instance type to **Starter** (about $7/month) in the service settings.

Then in Meta: **WhatsApp > Configuration > Webhook > Edit**:

- **Callback URL:** `https://YOUR-APP-URL/webhook`
- **Verify token:** the `WHATSAPP_VERIFY_TOKEN` value from step 5
- Click **Verify and save**, then subscribe to the **messages** field.

Send a WhatsApp message to your business number. The bot should reply. If it doesn't, check the **Logs** tab in Render: every incoming message shows as `[in]` and every reply as `[out]`.

Any Node.js 22 host works too (Railway, a VPS…): root directory `whatsapp-agent`, build `npm install`, start `npm start`, and the same environment variables. Deploy the whole repository, because the bot reads the product files in `../js/`.

## SK Mobile Shop (separate bot, separate number)

SK Mobile Shop customers are not SK GRIP PRO website customers, so the shop gets its **own bot on its own WhatsApp number**. The same code runs twice:

| | SK GRIP PRO | SK Mobile Shop |
|---|---|---|
| WhatsApp number | SK GRIP PRO number | SK Mobile Shop number |
| Render service | `skgrippro-whatsapp-agent` | `skmobileshop-whatsapp-agent` |
| Knows about | Website products, cart, shipping | Only what's in `profiles/sk-mobile-shop.json` |
| `BUSINESS_PROFILE` | *(empty)* | `profiles/sk-mobile-shop.json` |

The SK Mobile Shop bot never mentions SK GRIP PRO or the website, and SK GRIP PRO's bot never mentions the shop.

**Set it up:**

1. Fill in `profiles/sk-mobile-shop.json`: address, Google Maps link, opening hours, phone, what you sell or repair, and (optional) items with fixed prices. Leave a field empty if you don't want the bot to say it. The bot never makes up prices, stock or timings: price questions for anything not listed go to you.
2. In Meta, add the **SK Mobile Shop number** as a second phone number (same app is fine, or a new app) and copy its **Phone number ID**.
3. In Render, open the Blueprint and click **Sync** (or **New > Blueprint** again). Render shows the new `skmobileshop-whatsapp-agent` service. Paste the **SK Mobile Shop** values for `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, plus `ANTHROPIC_API_KEY` and your personal `OWNER_NOTIFY_NUMBER`.
4. Set that number's webhook in Meta to `https://YOUR-SKMOBILESHOP-URL/webhook` with that service's `WHATSAPP_VERIFY_TOKEN`.
   > If both numbers are in the **same Meta app**, the app has one webhook URL. In that case use a **separate Meta app** for SK Mobile Shop so each number reaches its own bot.

Try it locally: `BUSINESS_PROFILE=profiles/sk-mobile-shop.json npm run chat`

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
| `profiles/sk-mobile-shop.json` | Details for the separate SK Mobile Shop bot |

## Talking to customers yourself

The shop number is connected to the bot, so it no longer works in the WhatsApp app. You talk to customers through the bot from your personal number (`OWNER_NOTIFY_NUMBER`):

| You want to… | Do this on your personal WhatsApp |
|---|---|
| Answer a customer | **Swipe-reply** (or long-press, then **Reply**) on any alert or forwarded message from the bot, and type your answer |
| Message any customer | `reply 923001234567 your message` (`03001234567` also works) |
| Take over a chat yourself | `bot off 923001234567` |
| Give a chat back to the bot | `bot on 923001234567` |
| See these commands | Send the bot any other message, e.g. `help` |

- While you're handling a chat, the bot stays quiet there and forwards everything the customer sends, photos and voice notes included.
- A chat goes back to the bot automatically after `HUMAN_HANDOFF_HOURS` (12 by default) without a reply from you.
- Photos, videos, files and voice notes you send as a swipe-reply are passed on to the customer as well.
- If a message can't be delivered (for example the customer last wrote more than 24 hours ago), the bot tells you.
- Messages from your personal number are treated as commands, never as customer messages. To test the bot as a customer, use another phone.
- After a restart (for example a new deploy, or the free plan waking up), swipe-replies to *older* forwarded messages don't work. Use `reply <number> …` for those.

In the terminal simulator (`npm run chat`), start a line with `owner:` to act as the owner, and with `owner: >` to swipe-reply to the last forwarded message.

## Notes

- Chat history and paused chats are kept in memory, so they reset when the server restarts.
- WhatsApp only lets businesses send free-form replies within 24 hours of the customer's last message. The bot always replies immediately, so this is fine. Alerts and forwarded messages reach you only if your personal number has messaged the shop number in the last 24 hours. Any command counts, so this happens naturally when you use the relay. Otherwise, send it "help" once a day.
- AI replies use the `claude-opus-5-5` model (change it with `CLAUDE_MODEL`). Each reply costs a small amount of API credit.
