-- Migration 0064 (down): Module 11.7 Report Settings
-- Order matters: drop dependents before parents.

DROP TABLE IF EXISTS scheduled_exports;
DROP TABLE IF EXISTS project_report_subscriptions;
DROP TABLE IF EXISTS report_settings;
