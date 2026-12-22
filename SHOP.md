# ElytrumMC shop / store management

## Buyer flow

- The storefront reads the active privilege catalogue from `GET /api/shop/catalog`.
- Every current privilege uses its own image from the local ElytrumMC gallery. Owners can select a different gallery image when editing an item.
- Buyers can search/sort the catalogue, enter a game nickname, validate a promo code, and create a pending order for either a privilege or Eлитрики.
- Orders are stored in `data/shop_orders.json`; the site then opens a prefilled Telegram conversation. The seller confirms payment and fulfils the order manually. The site does **not** collect card details, process payments, or issue RCON commands for purchases.
- Standard Elytrik rate is 1.00 RUB/token. The New Year rate is 0.50 RUB/token by default and can be toggled/edited by the owner in the control panel.

## Owner control panel

Open **Магазин и промокоды** after owner login. The owner can create, edit, hide, or delete privilege products; change prices and descriptions; select a local gallery image; create and edit discount codes; set code scope, dates, minimum order amount, usage cap, and one-use-per-game-name; and update order statuses (`pending`, `paid`, `fulfilled`, `cancelled`). All changes are validated server-side and owner actions are added to the existing audit log.

Twenty example promo-code templates ship disabled. Enable only the codes the server owner actually intends to offer. A cancelled order releases its promo-code use for limit accounting.

## HTTP API

Public:

- `GET /api/shop/catalog`
- `POST /api/shop/quote` — `{ "kind":"rank", "id":"chorus", "player":"Steve", "code":"WELCOME10" }` or `{ "kind":"elytrik", "amount":100, ... }`
- `POST /api/shop/order` — same quote fields plus required `player`; creates a pending order and returns a Telegram URL.

Owner-only (`Authorization: Bearer <panel session>`):

- `GET /api/shop/admin`
- `POST /api/shop/admin/product/save`, `/product/delete`
- `POST /api/shop/admin/promo/save`, `/promo/delete`
- `POST /api/shop/admin/currency/save`
- `POST /api/shop/admin/order/status`

Set `SHOP_TELEGRAM` in the process environment to override the default Telegram seller username `MrShuryamba`. This is a username, not a bot token.
