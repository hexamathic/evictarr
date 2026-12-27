-- Before the auto-delete job existed the API stored `autoDelete` without acting on it (decision
-- 20). Turn it off on existing lists, so upgrading never starts deleting on its own: enabling it
-- is an explicit choice in the list editor, which also applies the minimum grace period.
UPDATE `list` SET `action_config` = json_set(`action_config`, '$.autoDelete', json('false'));
