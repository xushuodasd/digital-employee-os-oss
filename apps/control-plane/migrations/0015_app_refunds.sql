-- M8.4 订阅退款：按未使用天数退款，账本新增 refund 条目。
ALTER TABLE billing_ledger
    DROP CONSTRAINT IF EXISTS billing_ledger_entry_type_check;
ALTER TABLE billing_ledger
    ADD CONSTRAINT billing_ledger_entry_type_check
    CHECK (entry_type IN ('recharge', 'reserve', 'release', 'charge', 'refund'));
