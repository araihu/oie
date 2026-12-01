-- A requested join becomes a bookmark choice only after confirmed entry.
-- An outstanding leave can still publish while a later join is unconfirmed.
CREATE TABLE room_bookmark_join_requests (
 conversation_id TEXT PRIMARY KEY REFERENCES room_intents(conversation_id) ON DELETE CASCADE,
 revision_id TEXT NOT NULL
);
CREATE TABLE room_bookmark_updates (
 conversation_id TEXT PRIMARY KEY REFERENCES room_intents(conversation_id) ON DELETE CASCADE,
 revision_id TEXT NOT NULL,
 autojoin INTEGER NOT NULL CHECK (autojoin IN (0,1)),
 nickname TEXT NOT NULL,
 positive_in_flight INTEGER NOT NULL DEFAULT 0 CHECK (positive_in_flight IN (0,1))
);

CREATE TRIGGER supersede_room_bookmark AFTER UPDATE OF revision_id ON room_intents
WHEN OLD.revision_id <> NEW.revision_id BEGIN
 DELETE FROM room_bookmark_join_requests WHERE conversation_id=NEW.conversation_id;
 -- If a positive write raced loss of access, the publisher may already
 -- have sent it. Persist the correction before releasing this transaction.
 UPDATE room_bookmark_updates SET revision_id=NEW.revision_id,autojoin=0
 WHERE conversation_id=NEW.conversation_id AND NEW.active=0 AND autojoin=1 AND positive_in_flight=1;
 DELETE FROM room_bookmark_updates
 WHERE conversation_id=NEW.conversation_id AND autojoin=1 AND positive_in_flight=0;
END;
PRAGMA user_version=58;
