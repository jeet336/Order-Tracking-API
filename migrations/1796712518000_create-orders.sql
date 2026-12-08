-- Up Migration

-- The allowed statuses, defined once and reused by orders.status and
-- order_events.from_status / to_status. A DOMAIN over text (rather than an ENUM)
-- so the list can be changed later with a simple ALTER DOMAIN.
CREATE DOMAIN order_status AS text
  CONSTRAINT order_status_valid
  CHECK (VALUE IN ('created', 'allocated', 'picked', 'packed', 'shipped', 'delivered', 'cancelled'));

CREATE TABLE orders (
  id                 uuid         NOT NULL DEFAULT gen_random_uuid(),
  external_order_id  text         NOT NULL,
  customer_name      text         NOT NULL,
  ship_to_state      text         NOT NULL,
  status             order_status NOT NULL DEFAULT 'created',
  warehouse_id       integer      NOT NULL,
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),

  CONSTRAINT orders_pkey PRIMARY KEY (id),
  CONSTRAINT orders_external_order_id_key UNIQUE (external_order_id),
  CONSTRAINT orders_external_order_id_length
    CHECK (btrim(external_order_id) <> '' AND char_length(external_order_id) <= 100),
  CONSTRAINT orders_customer_name_length
    CHECK (btrim(customer_name) <> '' AND char_length(customer_name) <= 200),
  CONSTRAINT orders_ship_to_state_format CHECK (ship_to_state ~ '^[A-Z]{2}$'),
  CONSTRAINT orders_updated_after_created CHECK (updated_at >= created_at),
  -- RESTRICT: a warehouse that has orders can't be deleted; reassign or archive first.
  CONSTRAINT orders_warehouse_id_fkey
    FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) ON DELETE RESTRICT
);

-- GET /orders lists newest first: ORDER BY created_at DESC, id DESC, and the
-- next page is WHERE (created_at, id) < (cursor). Postgres can read a B-tree
-- index backwards, so ascending indexes serve the DESC query.
CREATE INDEX orders_created_at_id_idx ON orders (created_at, id);
-- Same ordering, filtered by status or by warehouse (also covers the warehouse FK).
CREATE INDEX orders_status_created_at_id_idx ON orders (status, created_at, id);
CREATE INDEX orders_warehouse_id_created_at_id_idx ON orders (warehouse_id, created_at, id);

-- Keep updated_at correct on EVERY update, including manual SQL fixes,
-- not just the ones the application remembers to do.
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- WHEN (...): an UPDATE that changes nothing doesn't bump updated_at.
CREATE TRIGGER orders_set_updated_at
  BEFORE UPDATE ON orders
  FOR EACH ROW
  WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION set_updated_at();

-- Down Migration

DROP TABLE orders;
DROP FUNCTION set_updated_at();
DROP DOMAIN order_status;
