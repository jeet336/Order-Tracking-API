-- Separate database for automated tests, so tests can freely wipe tables
-- without ever touching development data.
CREATE DATABASE order_tracking_test OWNER order_tracking;
