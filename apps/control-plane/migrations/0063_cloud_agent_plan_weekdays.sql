-- Optional ISO weekday mask for a cloud agent plan (1=Monday ... 7=Sunday).
-- NULL and an empty array both mean every day, so rows created before this
-- migration keep their existing daily meaning with no backfill.
ALTER TABLE cloud_agent_plans
    ADD COLUMN weekdays integer[];

-- The mask is immutable to the engine only through validated writes, so the
-- table guards the same range and cardinality contract as NormalizePlan.
ALTER TABLE cloud_agent_plans
    ADD CONSTRAINT cloud_agent_plans_weekdays_valid CHECK (
        weekdays IS NULL
        OR (
            cardinality(weekdays) <= 7
            AND weekdays <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::integer[]
            AND array_position(weekdays, NULL::integer) IS NULL
        )
    );
