-- Address edits and stuck-AWB recovery in the BPO tool cancel the original
-- Nimbus order and recreate it under the SAME order number. Track how many
-- times an order's shipment was replaced so a rebooked journey is visible in
-- analytics instead of masquerading as a cancellation.
ALTER TABLE orders ADD COLUMN rebook_count INTEGER NOT NULL DEFAULT 0;
