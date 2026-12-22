-- A school template is never copied into a class without a teacher decision.
CREATE TABLE school_calendar (
  school_id text NOT NULL REFERENCES school(id),
  id text NOT NULL CHECK (id = 'current'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (school_id,id)
);

-- The class owns its decisions. Keep notes independent of term date ranges.
CREATE TABLE calendar_settings (
  school_id text NOT NULL, class_id text NOT NULL, id text NOT NULL CHECK (id = 'current'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (school_id,class_id,id),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
);
