-- action_log is an append-only audit trail.
CREATE TRIGGER `action_log_no_update` BEFORE UPDATE ON `action_log`
BEGIN
  SELECT RAISE(ABORT, 'action_log is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `action_log_no_delete` BEFORE DELETE ON `action_log`
BEGIN
  SELECT RAISE(ABORT, 'action_log is immutable');
END;
