CREATE TABLE loyalty_programs (
  venue_id        CHAR(36)     NOT NULL PRIMARY KEY,
  stamps_required INT UNSIGNED NOT NULL DEFAULT 10,
  reward_label    VARCHAR(80)  NOT NULL DEFAULT 'Una ración gratis',
  active          TINYINT(1)   NOT NULL DEFAULT 1,
  updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE loyalty_cards (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id          CHAR(36)     NOT NULL,
  customer_id       CHAR(36)     NOT NULL,
  stamps            INT UNSIGNED NOT NULL DEFAULT 0,
  rewards_available INT UNSIGNED NOT NULL DEFAULT 0,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_loyalty_cards_customer (venue_id, customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE loyalty_ledger (
  id         CHAR(36)                                   NOT NULL PRIMARY KEY,
  card_id    CHAR(36)                                   NOT NULL,
  order_id   CHAR(36)                                   NULL,
  kind       ENUM('stamp', 'reversal', 'redeem')        NOT NULL,
  staff_id   CHAR(36)                                   NULL,
  created_at DATETIME(3)                                NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_loyalty_ledger_order (order_id, kind),
  KEY idx_loyalty_ledger_card (card_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO loyalty_programs (venue_id) VALUES ('11111111-1111-1111-1111-111111111111');
