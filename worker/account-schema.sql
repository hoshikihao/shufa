-- 独立账户库：不得在诗库 DB 上执行。认证结构由固定版本 Better Auth 生成。
create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null);

create table "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);

create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);

create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);

create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);

create index "session_userId_idx" on "session" ("userId");

create index "account_userId_idx" on "account" ("userId");

create index "verification_identifier_idx" on "verification" ("identifier");
-- 作品为不可变快照；pending 也占额度，删除身份与内容墓碑永久保留。
CREATE TABLE sync_works (
 owner TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, metadata TEXT NOT NULL,
 image_hash TEXT NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>0 AND bytes<=20971520), created_at INTEGER NOT NULL,
 image_epoch INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL CHECK(status IN ('pending','active','deleted','expired')), uploaded INTEGER NOT NULL DEFAULT 0,
 touched_at INTEGER NOT NULL, PRIMARY KEY(owner,id)
);
CREATE UNIQUE INDEX sync_live_fingerprint ON sync_works(owner,fingerprint) WHERE status IN ('pending','active');
CREATE INDEX sync_pending_time ON sync_works(status,touched_at);
CREATE TABLE sync_aliases (owner TEXT NOT NULL,id TEXT NOT NULL,canonical TEXT,fingerprint TEXT NOT NULL,PRIMARY KEY(owner,id));
CREATE TABLE sync_ops (owner TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,payload_hash TEXT NOT NULL,canonical TEXT,PRIMARY KEY(owner,id));
CREATE TABLE sync_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,kind TEXT NOT NULL,id TEXT,fingerprint TEXT NOT NULL,metadata TEXT,created_at INTEGER);
CREATE INDEX sync_changes_owner ON sync_changes(owner,seq);
CREATE TABLE sync_deleted (owner TEXT NOT NULL,fingerprint TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(owner,fingerprint));
CREATE TRIGGER sync_quota_insert BEFORE INSERT ON sync_works WHEN NEW.status IN ('pending','active') BEGIN
 SELECT CASE WHEN (SELECT count(*) FROM sync_works WHERE owner=NEW.owner AND status IN ('pending','active'))>=500 OR (SELECT coalesce(sum(bytes),0) FROM sync_works WHERE owner=NEW.owner AND status IN ('pending','active'))+NEW.bytes>268435456 THEN RAISE(ABORT,'work_quota') END;
END;
CREATE TRIGGER sync_quota_resume BEFORE UPDATE OF status ON sync_works WHEN OLD.status='expired' AND NEW.status='pending' BEGIN
 SELECT CASE WHEN (SELECT count(*) FROM sync_works WHERE owner=NEW.owner AND status IN ('pending','active'))>=500 OR (SELECT coalesce(sum(bytes),0) FROM sync_works WHERE owner=NEW.owner AND status IN ('pending','active'))+NEW.bytes>268435456 THEN RAISE(ABORT,'work_quota') END;
END;
CREATE TRIGGER sync_publish AFTER UPDATE OF status ON sync_works WHEN NEW.status='active' AND OLD.status!='active' BEGIN
 INSERT INTO sync_changes(owner,kind,id,fingerprint,metadata,created_at) VALUES(NEW.owner,'upsert',NEW.id,NEW.fingerprint,NEW.metadata,NEW.created_at);
END;
CREATE TRIGGER sync_remove AFTER UPDATE OF status ON sync_works WHEN NEW.status='deleted' AND OLD.status!='deleted' BEGIN
 INSERT INTO sync_changes(owner,kind,id,fingerprint) VALUES(NEW.owner,'delete',NEW.id,NEW.fingerprint);
 UPDATE sync_changes SET kind='redacted',metadata=NULL,created_at=NULL WHERE owner=NEW.owner AND id=NEW.id AND kind='upsert';
 UPDATE sync_works SET metadata='{}' WHERE owner=NEW.owner AND id=NEW.id;
END;
CREATE TRIGGER sync_tombstone AFTER INSERT ON sync_changes WHEN NEW.kind='delete' BEGIN
 INSERT INTO sync_deleted(owner,fingerprint,revision) VALUES(NEW.owner,NEW.fingerprint,NEW.seq) ON CONFLICT(owner,fingerprint) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER sync_operation_guard BEFORE INSERT ON sync_ops WHEN EXISTS(SELECT 1 FROM sync_ops WHERE owner=NEW.owner AND id=NEW.id AND (kind!=NEW.kind OR payload_hash!=NEW.payload_hash)) BEGIN
 SELECT RAISE(ABORT,'operation_conflict');
END;

CREATE TABLE sync_image_cleanup (image_key TEXT PRIMARY KEY);
CREATE TRIGGER sync_retain_old_image AFTER UPDATE OF image_epoch ON sync_works WHEN NEW.image_epoch!=OLD.image_epoch BEGIN
 INSERT OR IGNORE INTO sync_image_cleanup(image_key) VALUES(OLD.owner||'/'||OLD.id||'/'||OLD.image_hash||'/'||OLD.image_epoch);
END;
CREATE TRIGGER sync_queue_deleted_image AFTER UPDATE OF status ON sync_works WHEN NEW.status='deleted' AND OLD.status!='deleted' BEGIN
 INSERT OR IGNORE INTO sync_image_cleanup(image_key) VALUES(OLD.owner||'/'||OLD.id||'/'||OLD.image_hash||'/'||OLD.image_epoch);
END;
