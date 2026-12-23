ALTER TABLE feedback_orders ADD COLUMN customer_id CHAR(36) NULL;

-- One Google review request for a rating. next_try_at is null once it needs no more tries.
CREATE TABLE review_requests (
  feedback_id CHAR(36)    NOT NULL PRIMARY KEY,
  order_id    CHAR(36)    NOT NULL,
  customer_id CHAR(36)    NOT NULL,
  status      VARCHAR(10) NOT NULL,
  failures    TINYINT     NOT NULL DEFAULT 0,
  next_try_at DATETIME(3) NULL,
  sent_at     DATETIME(3) NULL,
  created_at  DATETIME(3) NOT NULL,
  KEY idx_review_requests_customer (customer_id, created_at),
  KEY idx_review_requests_due (status, next_try_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
