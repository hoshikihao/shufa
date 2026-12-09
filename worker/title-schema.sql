CREATE TABLE title_annotations (
  poem INTEGER PRIMARY KEY,
  t_simp TEXT NOT NULL, t_trad TEXT NOT NULL,
  title_key TEXT NOT NULL, parts TEXT NOT NULL
);
CREATE INDEX title_annotations_title ON title_annotations(title_key,poem);
CREATE VIRTUAL TABLE title_search USING fts5(title,content='',columnsize=0,tokenize='unicode61');
