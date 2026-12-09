CREATE TABLE search_display (
  poem INTEGER PRIMARY KEY, group_id INTEGER NOT NULL,
  title_key TEXT NOT NULL, author_key TEXT NOT NULL,
  subtitle TEXT NOT NULL, preview TEXT NOT NULL
);
CREATE INDEX search_display_group ON search_display(group_id,poem);
CREATE INDEX search_display_author ON search_display(author_key,poem);
