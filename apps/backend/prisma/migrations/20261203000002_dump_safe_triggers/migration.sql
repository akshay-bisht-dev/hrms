-- Single-statement triggers were stored with a trailing ';' in their body, which makes mysqldump write a
-- dump that cannot be restored (found by the Sprint 12 restore drill). Recreate them as BEGIN ... END blocks,
-- like the other triggers. Same behaviour; the tables stay protected except for the instant of the swap,
-- which runs in the deploy's migration step before the new API version starts.

DROP TRIGGER IF EXISTS audit_logs_no_update;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: audit_logs is append-only';
END;

DROP TRIGGER IF EXISTS audit_logs_no_delete;
CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: audit_logs is append-only';
END;

DROP TRIGGER IF EXISTS work_session_events_no_update;
CREATE TRIGGER work_session_events_no_update BEFORE UPDATE ON work_session_events FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: work_session_events is append-only';
END;

DROP TRIGGER IF EXISTS work_session_events_no_delete;
CREATE TRIGGER work_session_events_no_delete BEFORE DELETE ON work_session_events FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: work_session_events is append-only';
END;

DROP TRIGGER IF EXISTS screenshot_access_logs_no_update;
CREATE TRIGGER screenshot_access_logs_no_update BEFORE UPDATE ON screenshot_access_logs FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: screenshot_access_logs is append-only';
END;

DROP TRIGGER IF EXISTS screenshot_access_logs_no_delete;
CREATE TRIGGER screenshot_access_logs_no_delete BEFORE DELETE ON screenshot_access_logs FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: screenshot_access_logs is append-only';
END;

DROP TRIGGER IF EXISTS leave_ledger_no_update;
CREATE TRIGGER leave_ledger_no_update BEFORE UPDATE ON leave_ledger_entries FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: leave_ledger_entries is append-only';
END;

DROP TRIGGER IF EXISTS leave_ledger_no_delete;
CREATE TRIGGER leave_ledger_no_delete BEFORE DELETE ON leave_ledger_entries FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: leave_ledger_entries is append-only';
END;

DROP TRIGGER IF EXISTS attendance_punches_no_update;
CREATE TRIGGER attendance_punches_no_update BEFORE UPDATE ON attendance_punches FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE: attendance_punches cannot be edited; add a correction';
END;
