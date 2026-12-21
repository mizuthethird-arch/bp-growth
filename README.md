# bp-growth

The growth service of Bar Praza. It owns the loyalty stamp card: every collected order of an account holder adds one stamp, and a full card gives one reward that the bar redeems.

## Routes

| Route                                    | Who                                    | What                                                      |
| ---------------------------------------- | -------------------------------------- | --------------------------------------------------------- |
| `GET /api/v1/me/loyalty`                 | customer                               | Stamps, stamps required, rewards available, reward label  |
| `PUT /api/v1/loyalty/program`            | staff with `growth.manage`             | Card size (2 to 50), reward label, on or off              |
| `POST /api/v1/loyalty/cards/{id}/redeem` | staff with `payments.comp`, recent PIN | Uses one reward; 409 `already_redeemed` when none is left |

## Events

- Consumes `order.collected` (one stamp per order, guests get none) and `order.cancelled` (takes the stamp back) on `growth.events`.
- Publishes `loyalty.stamp_added` through the outbox.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/growth.yaml` in `@barpraza/contracts`.
