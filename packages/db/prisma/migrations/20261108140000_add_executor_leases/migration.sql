ALTER TABLE "runs"
  ADD COLUMN "executor_owner" TEXT,
  ADD COLUMN "lease_expires_at" TIMESTAMP(3),
  ADD COLUMN "last_heartbeat_at" TIMESTAMP(3);

CREATE INDEX "runs_status_lease_expires_at_idx"
  ON "runs"("status", "lease_expires_at");
