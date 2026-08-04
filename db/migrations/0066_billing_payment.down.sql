-- Migration 0066 DOWN — removes Module 12.4 payment tables.
-- DROP order is reverse of creation (FK dependency: invoices/payment_attempts → workspaces).
-- stripe_webhook_events has no FKs so order among the three is flexible.

DROP TABLE IF EXISTS stripe_webhook_events;
DROP TABLE IF EXISTS payment_attempts;
DROP TABLE IF EXISTS invoices;
