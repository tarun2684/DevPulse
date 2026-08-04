-- 0050_anomalies_pull_request_subject.down.sql
ALTER TABLE anomalies DROP CONSTRAINT anomalies_subject_type_check;

ALTER TABLE anomalies ADD CONSTRAINT anomalies_subject_type_check
  CHECK (subject_type IN ('developer', 'project', 'workspace'));
