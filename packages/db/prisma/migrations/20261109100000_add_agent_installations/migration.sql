CREATE TABLE "agent_installations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "agent_version_id" TEXT NOT NULL,
    "install_mode" TEXT NOT NULL DEFAULT 'hosted',
    "config_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_installations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "agent_installations_user_id_agent_version_id_key"
  ON "agent_installations"("user_id", "agent_version_id");

CREATE INDEX "agent_installations_user_id_updated_at_idx"
  ON "agent_installations"("user_id", "updated_at");

ALTER TABLE "agent_installations"
  ADD CONSTRAINT "agent_installations_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "agent_installations"
  ADD CONSTRAINT "agent_installations_agent_version_id_fkey"
  FOREIGN KEY ("agent_version_id") REFERENCES "agent_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
