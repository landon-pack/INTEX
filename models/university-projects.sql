BEGIN;

CREATE TABLE university_project (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title text NOT NULL,
  problem text NOT NULL,
  is_open boolean NOT NULL DEFAULT false
);

CREATE TABLE university_application (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES university_project,
  team_name text NOT NULL,
  university text NOT NULL,
  email text NOT NULL,
  proposal text NOT NULL,
  consent_at timestamptz NOT NULL DEFAULT now(),
  access_digest text NOT NULL UNIQUE,
  impact smallint CHECK (impact BETWEEN 1 AND 5),
  feasibility smallint CHECK (feasibility BETWEEN 1 AND 5),
  local_fit smallint CHECK (local_fit BETWEEN 1 AND 5),
  reviewed_by text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  UNIQUE (project_id, email)
);

CREATE TABLE university_milestone (
  application_id integer NOT NULL REFERENCES university_application,
  position smallint NOT NULL CHECK (position > 0),
  title text NOT NULL,
  award_sbd integer NOT NULL CHECK (award_sbd > 0),
  report text,
  report_revision integer NOT NULL DEFAULT 0,
  reported_at timestamptz,
  released_at timestamptz,
  released_by text,
  PRIMARY KEY (application_id, position),
  CHECK (released_at IS NULL OR reported_at IS NOT NULL)
);

COMMIT;
