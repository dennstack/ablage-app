-- Documents whose pages changed: only the text is renewed, then this status is restored.
CREATE TABLE text_refresh (
    id              TEXT NOT NULL PRIMARY KEY,
    status          TEXT NOT NULL,
    status_message  TEXT
);
