-- Only explicit commands issued by this engine enqueue bookmark writes.
CREATE TABLE room_bookmark_updates (
 conversation_id TEXT PRIMARY KEY REFERENCES room_intents(conversation_id) ON DELETE CASCADE,
 revision_id TEXT NOT NULL,
 ready INTEGER NOT NULL CHECK (ready IN (0,1))
);
CREATE TRIGGER discard_superseded_room_bookmark AFTER UPDATE OF revision_id ON room_intents
WHEN OLD.revision_id <> NEW.revision_id BEGIN
 DELETE FROM room_bookmark_updates WHERE conversation_id=OLD.conversation_id;
END;
PRAGMA user_version=58;
