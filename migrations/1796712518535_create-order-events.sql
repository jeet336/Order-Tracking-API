-- Up Migration

-- Audit trail: one row per status change, written in the same transaction
-- as the change itself.
CREATE TABLE order_events (
  id           bigint       GENERATED ALWAYS AS IDENTITY,
  order_id     uuid         NOT NULL,
  from_status  order_status NULL,
  to_status    order_status NOT NULL,
  note         text         NULL,
  created_at   timestamptz  NOT NULL DEFAULT now(),

  CONSTRAINT order_events_pkey PRIMARY KEY (id),
  -- RESTRICT: an audit trail must never disappear as a side effect. Deleting an
  -- order that has history fails loudly instead.
  CONSTRAINT order_events_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  -- from_status is NULL exactly for the initial "-> created" event; nothing
  -- ever transitions back INTO created.
  CONSTRAINT order_events_initial_event CHECK ((from_status IS NULL) = (to_status = 'created')),
  -- An event must record an actual change.
  CONSTRAINT order_events_status_changes CHECK (from_status IS DISTINCT FROM to_status),
  CONSTRAINT order_events_note_length CHECK (char_length(note) <= 500)
);

-- At most one initial (from_status IS NULL) event per order.
CREATE UNIQUE INDEX order_events_one_initial_event_per_order
  ON order_events (order_id) WHERE from_status IS NULL;

-- "Event history of order X, in order": GET /orders/:id.
CREATE INDEX order_events_order_id_id_idx ON order_events (order_id, id);

-- Down Migration

DROP TABLE order_events;
