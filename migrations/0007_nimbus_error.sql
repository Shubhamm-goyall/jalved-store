-- Store the reason a Nimbus push failed, so it's visible in admin and retryable.
ALTER TABLE orders ADD COLUMN nimbus_error TEXT;
