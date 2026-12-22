CREATE TABLE school (
  id text PRIMARY KEY,
  name text NOT NULL,
  timezone text NOT NULL
);

DO $migration$
DECLARE domain text;
BEGIN
  FOREACH domain IN ARRAY ARRAY['teacher','class','binding','auth_session','pairing','challenge','import_stage','operation_result'] LOOP
    EXECUTE format('CREATE TABLE %I (
      school_id text NOT NULL REFERENCES school(id), id text NOT NULL, data jsonb NOT NULL CHECK (jsonb_typeof(data) = ''object''),
      PRIMARY KEY (school_id,id)
    )', domain);
  END LOOP;
  FOREACH domain IN ARRAY ARRAY['enrollment','term','plan_version','duty_day','duty_event','counter_period'] LOOP
    EXECUTE format('CREATE TABLE %I (
      school_id text NOT NULL, class_id text NOT NULL, id text NOT NULL,
      data jsonb NOT NULL CHECK (jsonb_typeof(data) = ''object''),
      PRIMARY KEY (school_id,class_id,id),
      FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
    )', domain);
  END LOOP;
END $migration$;

CREATE TABLE assignment (
  school_id text NOT NULL, class_id text NOT NULL, teacher_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('homeroom','coHomeroom','subject')),
  PRIMARY KEY (school_id,class_id,teacher_id),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id),
  FOREIGN KEY (school_id,teacher_id) REFERENCES teacher(school_id,id)
);

CREATE UNIQUE INDEX binding_token_hash ON binding(school_id,(data->>'tokenHash'));
CREATE UNIQUE INDEX teacher_username ON teacher(school_id,lower(data->>'username'));
ALTER TABLE enrollment ADD COLUMN active_number text GENERATED ALWAYS AS (
  CASE WHEN (data->>'active')::boolean THEN data->>'number' END
) STORED;
ALTER TABLE enrollment ADD CONSTRAINT enrollment_active_number
  UNIQUE(school_id,class_id,active_number) DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX duty_effective_confirmation ON duty_event(school_id,class_id,(data->>'date'))
  WHERE data->>'type'='confirm' AND data->>'reversedBy' IS NULL;
CREATE UNIQUE INDEX duty_effective_skip ON duty_event(school_id,class_id,(data->>'date'),(data#>>'{fact,student,studentId}'))
  WHERE data->>'type'='skip' AND data->>'reversedBy' IS NULL;
CREATE UNIQUE INDEX duty_single_reversal ON duty_event(school_id,class_id,(data->>'reverses'))
  WHERE data ? 'reverses';
CREATE INDEX duty_query_date ON duty_event(school_id,class_id,(data->>'date'));

CREATE TABLE audit (
  school_id text NOT NULL REFERENCES school(id),
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX audit_school_at ON audit(school_id,at);

CREATE TABLE outbox (
  school_id text NOT NULL REFERENCES school(id),
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz DEFAULT now() NOT NULL,
  sent_at timestamptz,
  data jsonb NOT NULL
);
CREATE INDEX outbox_pending ON outbox(school_id,seq) WHERE sent_at IS NULL;
