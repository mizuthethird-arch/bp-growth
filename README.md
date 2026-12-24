# bp-growth

The growth service of Bar Praza. It owns the loyalty stamp card: every collected order of an account holder adds one stamp, and a full card gives one reward that the bar redeems. It also owns promo codes, the rating a customer gives after pickup and the gift cards.

## Routes

| Route                                    | Who                                    | What                                                      |
| ---------------------------------------- | -------------------------------------- | --------------------------------------------------------- |
| `GET /api/v1/me/loyalty`                 | customer                               | Stamps, stamps required, rewards available, reward label  |
| `PUT /api/v1/loyalty/program`            | staff with `growth.manage`             | Card size (2 to 50), reward label, on or off              |
| `POST /api/v1/loyalty/cards/{id}/redeem` | staff with `payments.comp`, recent PIN | Uses one reward; 409 `already_redeemed` when none is left |
| `POST /api/v1/orders/{id}/feedback`      | anyone with the order's tracking token | One rating (1 to 5, optional comment) once collected      |
| `GET /api/v1/feedback`                   | staff with `reports.view`              | Ratings and comments, newest first, in pages              |
| `POST /api/v1/review-requests/send`      | staff with `growth.manage`             | Asks for a Google review after a rating of 4 or 5         |

## Google reviews

A rating of 5 from an account holder queues one request, which bp-notify mails only with the marketing consent. Staff can ask by hand for a 4 or 5. A customer is asked at most once in 90 days. A failed mail is tried again after 1, 5 and 30 minutes. The flag `growth.review_requests` of bp-ops turns it on, and `GOOGLE_REVIEW_URL` is the link of the bar. It also needs `IDENTITY_URL`, `OPS_URL`, `NOTIFY_URL` and `SERVICE_CLIENT_SECRET_FILE`.

## Gift cards

A card has 5 to 300 euros, works for 2 years and can pay several orders. bp-payments moves the money and this service keeps the balance.

- `POST /gift-cards` opens the payment page. The card works, and its code is mailed, after `gift_card.paid`. `POST /gift-cards/issue` sells one at the bar.
- The code is made from the id of the card and `GIFT_CARD_CODE_SECRET_FILE`. Only its hash and last 4 characters are stored, so it is never in the database, the logs or the panel.
- Paying an order holds the balance, asks bp-payments for the payment and gives back what was not needed. Without an answer the money stays held and the same payment is asked again in the background, so it is never taken twice.
- `payment.refunded` puts the money back on the card.
- A mail that fails is tried again after 1, 5, 30 and 120 minutes. A card nobody paid is deleted after 30 days, and the address of an expired card is deleted too.

## Events

- Consumes `order.collected` (one stamp per order, guests get none) and `order.cancelled` (takes the stamp back) on `growth.events`.
- Keeps the number and tracking token hash of `order.created`, so a rating opens on `order.collected`.
- Consumes `gift_card.paid` and `payment.refunded` for the gift cards.
- Publishes `loyalty.stamp_added` and `feedback.received` (no comment in it) through the outbox.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/growth.yaml` in `@barpraza/contracts`.
