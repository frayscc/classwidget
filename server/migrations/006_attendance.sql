-- The day's roster, current periods and correction snapshots commit together.
-- Existing classes stay on the legacy leave source until explicitly enabled.
CREATE TABLE attendance_day (
  school_id text NOT NULL, class_id text NOT NULL,
  id text NOT NULL CHECK (id ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (school_id,class_id,id),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
);
