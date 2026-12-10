-- Customer email runs have no rule: rule_id is NULL and kind is 'customer_email'. Existing rows are rule runs.
ALTER TABLE action_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'rule';
