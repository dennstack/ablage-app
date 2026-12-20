-- JSON array of `Deadline`; mirrored in the sidecar like every other document field.
ALTER TABLE documents ADD COLUMN deadlines TEXT NOT NULL DEFAULT '[]';
