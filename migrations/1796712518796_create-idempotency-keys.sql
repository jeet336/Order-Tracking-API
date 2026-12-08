-- Up Migration

-- Remembers the result of each POST /orders by its Idempotency-Key, so a retried
-- request gets the original response instead of creating a second order.
CREATE TABLE idempotency_keys (
  key              text        NOT NULL,
  request_hash     text        NOT NULL,
  response_status  smallint    NULL,
  response_body    jsonb       NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT idempotency_keys_pkey PRIMARY KEY (key),
  CONSTRAINT idempotency_keys_key_length CHECK (char_length(key) BETWEEN 1 AND 255),
  -- SHA-256 as lowercase hex.
  CONSTRAINT idempotency_keys_request_hash_format CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  -- The key row is inserted first (to claim the key), and the response is filled in
  -- later in the same transaction; status and body are always set together.
  CONSTRAINT idempotency_keys_response_complete
    CHECK ((response_status IS NULL) = (response_body IS NULL)),
  CONSTRAINT idempotency_keys_response_status_range CHECK (response_status BETWEEN 100 AND 599)
);

-- Down Migration

DROP TABLE idempotency_keys;
