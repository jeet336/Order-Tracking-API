-- Up Migration

CREATE TABLE order_items (
  id        bigint  GENERATED ALWAYS AS IDENTITY,
  order_id  uuid    NOT NULL,
  sku       text    NOT NULL,
  quantity  integer NOT NULL,

  CONSTRAINT order_items_pkey PRIMARY KEY (id),
  -- CASCADE: line items are part of the order and mean nothing on their own.
  -- (Orders can't actually be deleted while they have events, see order_events.)
  CONSTRAINT order_items_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  -- One line per SKU per order. Also serves as the index for "items of order X".
  CONSTRAINT order_items_order_id_sku_key UNIQUE (order_id, sku),
  -- Uppercase, so "tee-blk-m" and "TEE-BLK-M" can't sneak in as two different lines.
  CONSTRAINT order_items_sku_format CHECK (sku ~ '^[A-Z0-9][A-Z0-9._-]{0,63}$'),
  CONSTRAINT order_items_quantity_positive CHECK (quantity > 0)
);

-- Down Migration

DROP TABLE order_items;
