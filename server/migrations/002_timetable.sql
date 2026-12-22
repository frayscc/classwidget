-- One active schedule plus named snapshots per class, separate from duty plan history.
CREATE TABLE timetable (
  school_id text NOT NULL, class_id text NOT NULL, id text NOT NULL CHECK (id = 'current'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (school_id,class_id,id),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
);

-- The third element of campus.keyFor is the client operation ID. Avoid loading
-- every teacher's entire version history to retry one request or fetch a display.
CREATE INDEX operation_lookup ON operation_result(school_id, (id::jsonb ->> 2));
CREATE INDEX operation_expiry ON operation_result(school_id, ((data->>'expires')::bigint));
