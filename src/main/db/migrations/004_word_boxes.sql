-- Cache of recognized word positions. Keyed by content, so it survives a library rebuild.
CREATE TABLE word_boxes (
    file_hash TEXT PRIMARY KEY,
    pages     TEXT NOT NULL
) WITHOUT ROWID;
