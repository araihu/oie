-- name: ImageContextAnchor :one
-- A visible preview can precede the local reference index. Withdrawal
-- and removal, in contrast, must not yield a pending anchor.
SELECT s.position_ms,s.parser_version,sc.id AS reference_id
FROM message_previews p JOIN shared_catalog_sources s ON s.message_id=p.message_id
LEFT JOIN shared_content sc ON sc.message_id=p.message_id AND sc.url=p.url
WHERE p.id=sqlc.arg(preview_id) AND p.account_id=sqlc.arg(account_id)
AND p.conversation_id=sqlc.arg(conversation_id) AND s.conversation_id=p.conversation_id
AND json_extract(p.payload,'$.Kind')='image'
AND NOT EXISTS (SELECT 1 FROM retained_message_retractions r WHERE r.source_id IN
 (SELECT p.message_id UNION ALL SELECT alias_id FROM message_canonical_aliases WHERE canonical_id=p.message_id));

-- name: ImageContextProgress :one
SELECT CAST(COALESCE(SUM(messages),0) AS INTEGER) AS total_messages,
 CAST(COALESCE(SUM(CASE WHEN parser_version>=sqlc.arg(parser_version) THEN messages ELSE 0 END),0) AS INTEGER) AS indexed_messages
FROM shared_catalog_counts WHERE conversation_id=sqlc.arg(conversation_id);

-- name: ImageContextWindow :many
-- Two independent range seeks. Only hydrate the bounded union.
WITH older AS (
 SELECT o.reference_id,o.position_ms FROM shared_catalog_order o
 WHERE o.scope=sqlc.arg(scope) AND o.tab='images'
 AND o.position_ms<=CAST(sqlc.arg(anchor_ms) AS INTEGER)
 AND (o.position_ms,o.reference_id)<(CAST(sqlc.arg(anchor_ms) AS INTEGER),CAST(sqlc.arg(anchor_id) AS TEXT))
 AND EXISTS (SELECT 1 FROM shared_content sc JOIN shared_catalog_sources s ON s.message_id=sc.message_id
  WHERE sc.id=o.reference_id AND s.parser_version>=sqlc.arg(parser_version)
  AND (NOT EXISTS(SELECT 1 FROM message_retractions) OR NOT EXISTS (
   SELECT 1 FROM retained_message_retractions r WHERE r.source_id IN
    (SELECT sc.message_id UNION ALL SELECT alias_id FROM message_canonical_aliases WHERE canonical_id=sc.message_id))))
 ORDER BY o.position_ms DESC,o.reference_id DESC LIMIT sqlc.arg(older_limit)
),
newer AS (
 SELECT o.reference_id,o.position_ms FROM shared_catalog_order o
 WHERE o.scope=sqlc.arg(scope) AND o.tab='images'
 AND o.position_ms>=CAST(sqlc.arg(anchor_ms) AS INTEGER)
 AND (o.position_ms,o.reference_id)>(CAST(sqlc.arg(anchor_ms) AS INTEGER),CAST(sqlc.arg(anchor_id) AS TEXT))
 AND EXISTS (SELECT 1 FROM shared_content sc JOIN shared_catalog_sources s ON s.message_id=sc.message_id
  WHERE sc.id=o.reference_id AND s.parser_version>=sqlc.arg(parser_version)
  AND (NOT EXISTS(SELECT 1 FROM message_retractions) OR NOT EXISTS (
   SELECT 1 FROM retained_message_retractions r WHERE r.source_id IN
    (SELECT sc.message_id UNION ALL SELECT alias_id FROM message_canonical_aliases WHERE canonical_id=sc.message_id))))
 ORDER BY o.position_ms ASC,o.reference_id ASC LIMIT sqlc.arg(newer_limit)
),
page AS (
 SELECT * FROM older
 UNION ALL SELECT CAST(sqlc.arg(anchor_id) AS TEXT),CAST(sqlc.arg(anchor_ms) AS INTEGER) WHERE CAST(sqlc.arg(include_anchor) AS INTEGER)=1
 UNION ALL SELECT * FROM newer
)
SELECT sc.id,sc.revision_id,CAST('image' AS TEXT) AS kind,sc.url,sc.file_name,
 CAST(COALESCE(h.payload,m.payload) AS TEXT) AS message_payload,
 m.timeline_at_ms,c.payload AS conversation_payload,a.label AS account_label,p.payload AS preview_payload
FROM page CROSS JOIN shared_content sc ON sc.id=page.reference_id
JOIN messages m ON m.id=sc.message_id
JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=m.account_id
LEFT JOIN message_content_heads h ON h.canonical_id=m.id
LEFT JOIN message_previews p ON p.message_id=m.id AND p.url=sc.url
ORDER BY page.position_ms,page.reference_id;
