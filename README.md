# bp-growth

The growth service of Bar Praza. It owns the loyalty stamp card: every collected order of an account holder adds one stamp, and a full card gives one reward that the bar redeems. It also owns promo codes and the rating a customer gives after pickup.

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

## Events

- Consumes `order.collected` (one stamp per order, guests get none) and `order.cancelled` (takes the stamp back) on `growth.events`.
- Keeps the number and tracking token hash of `order.created`, so a rating opens on `order.collected`.
- Publishes `loyalty.stamp_added` and `feedback.received` (no comment in it) through the outbox.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/growth.yaml` in `@barpraza/contracts`.
