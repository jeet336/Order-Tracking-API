-- Up Migration

-- Constraint names are spelled out so that errors (and tests) say exactly which
-- rule was broken, e.g. "violates check constraint warehouses_code_format".
CREATE TABLE warehouses (
  id     integer GENERATED ALWAYS AS IDENTITY,
  code   text NOT NULL,
  name   text NOT NULL,
  state  text NOT NULL,

  CONSTRAINT warehouses_pkey PRIMARY KEY (id),
  CONSTRAINT warehouses_code_key UNIQUE (code),
  CONSTRAINT warehouses_code_format CHECK (code ~ '^[A-Z]{3}$'),
  CONSTRAINT warehouses_name_length CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  CONSTRAINT warehouses_state_format CHECK (state ~ '^[A-Z]{2}$')
);

-- Down Migration

DROP TABLE warehouses;
