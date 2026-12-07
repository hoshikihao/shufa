CREATE TABLE poems (
  n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL,
  title TEXT NOT NULL, author TEXT NOT NULL, ts TEXT, ats TEXT, tt TEXT, att TEXT,
  dynasty TEXT NOT NULL, count INTEGER NOT NULL, body_blob BLOB NOT NULL, missing INTEGER NOT NULL
);
CREATE INDEX poems_title ON poems(coalesce(ts,title),n);
CREATE INDEX poems_author ON poems(coalesce(ats,author),n);
CREATE INDEX poems_dynasty ON poems(dynasty,n);
CREATE TABLE files (n INTEGER PRIMARY KEY,path TEXT NOT NULL UNIQUE,commit_sha TEXT,blob_sha TEXT);
CREATE TABLE collections (id TEXT PRIMARY KEY,name TEXT NOT NULL,count INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TABLE occurrences (
  n INTEGER PRIMARY KEY,poem INTEGER NOT NULL,file INTEGER NOT NULL,pointer TEXT NOT NULL,
  collection TEXT NOT NULL,dynasty TEXT NOT NULL,hierarchy TEXT NOT NULL,
  paragraph_lengths TEXT NOT NULL,metadata TEXT NOT NULL,source_id TEXT
);
CREATE INDEX occurrences_poem ON occurrences(poem,n);
CREATE TABLE members (collection TEXT NOT NULL,poem INTEGER NOT NULL,PRIMARY KEY(collection,poem)) WITHOUT ROWID;
CREATE TABLE aliases (id TEXT PRIMARY KEY,poem INTEGER NOT NULL) WITHOUT ROWID;
CREATE VIRTUAL TABLE poem_search USING fts5(title,author,body,content='',tokenize='unicode61');
CREATE TABLE corpus_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID;
