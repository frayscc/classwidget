-- No row until the class publishes. An existing empty list is an explicit
-- withdrawal, distinct from a classroom that still uses local countdowns.
CREATE TABLE countdowns (
  school_id text NOT NULL, class_id text NOT NULL, id text NOT NULL CHECK (id = 'current'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (school_id,class_id,id),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
);
