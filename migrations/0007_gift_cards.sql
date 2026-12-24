-- A card without paid_at waits for its payment. Only the hash of the code is kept.
CREATE TABLE gift_cards (
  id              CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id        CHAR(36)     NOT NULL,
  request_hash    CHAR(64)     NOT NULL,
  code_hash       CHAR(64)     NOT NULL,
  last4           CHAR(4)      NOT NULL,
  amount_cents    INT UNSIGNED NOT NULL,
  balance_cents   INT UNSIGNED NOT NULL DEFAULT 0,
  recipient_email VARCHAR(254) NULL,
  message         VARCHAR(200) NOT NULL DEFAULT '',
  locale          CHAR(2)      NOT NULL DEFAULT 'es',
  created_at      DATETIME(3)  NOT NULL,
  paid_at         DATETIME(3)  NULL,
  expires_at      DATETIME(3)  NULL,
  mail_failures   TINYINT      NOT NULL DEFAULT 0,
  mail_next_at    DATETIME(3)  NULL,
  UNIQUE KEY uq_gift_cards_request (request_hash),
  UNIQUE KEY uq_gift_cards_code (code_hash),
  KEY idx_gift_cards_venue (venue_id, paid_at),
  KEY idx_gift_cards_mail (mail_next_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The id is the payment in bp-payments. amount_cents is what the card holds back until left_to_pay_cents is known.
CREATE TABLE gift_card_redemptions (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  gift_card_id      CHAR(36)     NOT NULL,
  order_id          CHAR(36)     NOT NULL,
  amount_cents      INT UNSIGNED NOT NULL,
  left_to_pay_cents INT UNSIGNED NULL,
  created_at        DATETIME(3)  NOT NULL,
  busy_until        DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_gift_card_redemptions_order (gift_card_id, order_id),
  KEY idx_gift_card_redemptions_open (left_to_pay_cents, busy_until),
  KEY idx_gift_card_redemptions_day (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE gift_card_movements (
  id           CHAR(36)    NOT NULL PRIMARY KEY,
  gift_card_id CHAR(36)    NOT NULL,
  kind         VARCHAR(10) NOT NULL,
  amount_cents INT         NOT NULL,
  order_id     CHAR(36)    NULL,
  created_at   DATETIME(3) NOT NULL,
  KEY idx_gift_card_movements_card (gift_card_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
