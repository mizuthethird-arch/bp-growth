CREATE TABLE feedback_orders (
  order_id            CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id            CHAR(36)     NOT NULL,
  order_number        INT UNSIGNED NULL,
  tracking_token_hash CHAR(64)     NULL,
  collected_at        DATETIME(3)  NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE feedback (
  id           CHAR(36)         NOT NULL PRIMARY KEY,
  venue_id     CHAR(36)         NOT NULL,
  order_id     CHAR(36)         NOT NULL,
  order_number INT UNSIGNED     NOT NULL,
  rating       TINYINT UNSIGNED NOT NULL,
  comment      VARCHAR(500)     NULL,
  created_at   DATETIME(3)      NOT NULL,
  UNIQUE KEY uq_feedback_order (order_id),
  KEY idx_feedback_venue (venue_id, created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
