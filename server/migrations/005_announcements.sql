-- Classroom notices and their stable device revision survive a restart.
CREATE TABLE announcements (
  school_id text NOT NULL, class_id text NOT NULL, id text NOT NULL CHECK (id = 'current'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (school_id,class_id,id),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
);

-- This log is append-only. The bounded classroom snapshot may age old
-- notices out without deleting earlier versions or manual confirmations.
CREATE TABLE announcement_history (
  school_id text NOT NULL, class_id text NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  FOREIGN KEY (school_id,class_id) REFERENCES class(school_id,id)
);
CREATE INDEX notice_history_lookup ON announcement_history(school_id,class_id,(data#>>'{noticeEvent,id}'),seq);
