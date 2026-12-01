-- name: GetRoomIntent :one
SELECT * FROM room_intents WHERE conversation_id=?;

-- name: ListRoomIntents :many
SELECT * FROM room_intents ORDER BY conversation_id;

-- name: PutRoomIntent :exec
INSERT INTO room_intents(conversation_id,account_id,id,revision_id,nickname,active,last_error_code,updated_at,creation_name)
VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET observation_fingerprint='',revision_id=excluded.revision_id,nickname=excluded.nickname,active=excluded.active,last_error_code=excluded.last_error_code,updated_at=excluded.updated_at,creation_name=excluded.creation_name;

-- name: SetRoomObservation :exec
UPDATE room_intents SET observation_fingerprint=sqlc.arg(observation_fingerprint),
creation_name=CASE WHEN CAST(sqlc.arg(joined) AS INTEGER)=1 THEN NULL ELSE creation_name END
WHERE conversation_id=sqlc.arg(conversation_id) AND revision_id=sqlc.arg(revision_id);

-- name: AwaitRoomBookmarkJoin :exec
INSERT INTO room_bookmark_join_requests(conversation_id,revision_id) VALUES (?,?)
ON CONFLICT(conversation_id) DO UPDATE SET revision_id=excluded.revision_id;

-- name: QueueRoomBookmarkLeave :exec
INSERT INTO room_bookmark_updates(conversation_id,revision_id,autojoin,nickname) VALUES (?,?,0,'')
ON CONFLICT(conversation_id) DO UPDATE SET revision_id=excluded.revision_id,autojoin=0,nickname='';

-- name: ConfirmRoomBookmark :exec
INSERT INTO room_bookmark_updates(conversation_id,revision_id,autojoin,nickname)
SELECT w.conversation_id,w.revision_id,1,sqlc.arg(nickname)
FROM room_bookmark_join_requests w WHERE w.conversation_id=sqlc.arg(conversation_id) AND w.revision_id=sqlc.arg(revision_id)
ON CONFLICT(conversation_id) DO UPDATE SET revision_id=excluded.revision_id,autojoin=1,nickname=excluded.nickname;

-- name: FinishRoomBookmarkJoin :exec
DELETE FROM room_bookmark_join_requests WHERE conversation_id=? AND revision_id=?;

-- name: PendingRoomBookmarks :many
SELECT i.account_id,u.conversation_id,u.revision_id,u.autojoin,u.nickname
FROM room_bookmark_updates u JOIN room_intents i ON i.conversation_id=u.conversation_id
WHERE u.autojoin=0 OR u.revision_id=i.revision_id ORDER BY i.conversation_id;

-- name: AdmitRoomBookmark :execrows
UPDATE room_bookmark_updates SET positive_in_flight=CASE WHEN autojoin=1 THEN 1 ELSE positive_in_flight END
WHERE room_bookmark_updates.conversation_id=sqlc.arg(conversation_id) AND room_bookmark_updates.revision_id=sqlc.arg(revision_id) AND
 (autojoin=0 OR EXISTS(SELECT 1 FROM room_intents i WHERE i.conversation_id=room_bookmark_updates.conversation_id
 AND i.revision_id=room_bookmark_updates.revision_id AND i.active=1));

-- name: CompleteRoomBookmark :exec
DELETE FROM room_bookmark_updates
WHERE room_bookmark_updates.conversation_id=sqlc.arg(conversation_id) AND room_bookmark_updates.revision_id=sqlc.arg(revision_id)
AND (autojoin=0 OR EXISTS(SELECT 1 FROM room_intents i WHERE i.conversation_id=room_bookmark_updates.conversation_id
 AND i.revision_id=room_bookmark_updates.revision_id AND i.active=1));
