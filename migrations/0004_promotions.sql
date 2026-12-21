CREATE TABLE promotions (
  id                 CHAR(36)               NOT NULL PRIMARY KEY,
  venue_id           CHAR(36)               NOT NULL,
  code               VARCHAR(40)            NOT NULL,
  kind               ENUM('percent', 'fixed') NOT NULL,
  value              INT UNSIGNED           NOT NULL,
  min_basket_cents   INT UNSIGNED           NOT NULL DEFAULT 0,
  starts_at          DATETIME(3)            NULL,
  ends_at            DATETIME(3)            NULL,
  max_redemptions    INT UNSIGNED           NULL,
  per_customer_limit INT UNSIGNED           NULL,
  active             TINYINT(1)             NOT NULL DEFAULT 1,
  created_at         DATETIME(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_promotions_code (venue_id, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE promotion_redemptions (
  id             CHAR(36)     NOT NULL PRIMARY KEY,
  promotion_id   CHAR(36)     NOT NULL,
  order_id       CHAR(36)     NOT NULL,
  customer_id    CHAR(36)     NULL,
  discount_cents INT UNSIGNED NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_promotion_redemptions_order (order_id),
  KEY idx_promotion_redemptions_promo (promotion_id, customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
