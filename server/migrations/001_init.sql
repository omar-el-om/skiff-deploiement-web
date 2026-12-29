CREATE TABLE project (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug            TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9-]{1,28}[a-z0-9]$'),
    repo_url        TEXT NOT NULL,
    branch          TEXT NOT NULL,
    root_dir        TEXT NOT NULL DEFAULT '.',
    -- Chiffré : la base seule ne suffit pas à fabriquer un faux webhook.
    webhook_secret  BYTEA NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE env_var (
    project_id  UUID NOT NULL REFERENCES project (id) ON DELETE CASCADE,
    key         TEXT NOT NULL CHECK (key ~ '^[A-Z_][A-Z0-9_]{0,63}$'),
    value       BYTEA NOT NULL,
    PRIMARY KEY (project_id, key)
);

CREATE TABLE deployment (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Ordre d'arrivée : permet d'écarter un déploiement ancien qui finit en retard.
    seq             BIGINT GENERATED ALWAYS AS IDENTITY,
    project_id      UUID NOT NULL REFERENCES project (id) ON DELETE CASCADE,
    -- NULL = production, sinon numéro de la pull request.
    pr_number       INTEGER,
    commit_sha      CHAR(40) NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
    commit_message  TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
                        ('queued', 'building', 'starting', 'ready', 'failed', 'superseded', 'stopped')),
    error           TEXT,
    -- Adresse interne de l'application, connue une fois démarrée.
    host            TEXT,
    port            INTEGER,
    log             TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at     TIMESTAMPTZ
);
CREATE INDEX deployment_project_idx ON deployment (project_id, seq DESC);

-- Nom de domaine -> déploiement. Changer une ligne suffit pour publier une
-- version ou revenir en arrière : rien n'est reconstruit.
CREATE TABLE route (
    hostname       TEXT PRIMARY KEY,
    project_id     UUID NOT NULL REFERENCES project (id) ON DELETE CASCADE,
    deployment_id  UUID NOT NULL REFERENCES deployment (id) ON DELETE CASCADE
);
CREATE INDEX route_deployment_idx ON route (deployment_id);
