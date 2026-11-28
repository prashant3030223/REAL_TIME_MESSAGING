import type { Pool } from "pg";

export async function persistMessageReaction(
  database: Pool,
  input: {
    conversationId: string;
    messageId: string;
    userId: string;
    emoji: string;
    isReacting: boolean;
  },
): Promise<{ reactions: Record<string, string[]> } | null> {
  const result = await database.query<{ reactions: Record<string, string[]> }>(
    `UPDATE app_messages AS m
     SET metadata = jsonb_set(
       COALESCE(m.metadata, '{}'::jsonb),
       '{reactions}',
       (
         SELECT CASE WHEN $5::boolean THEN
           jsonb_set(
             cleaned.reactions,
             ARRAY[$4]::text[],
             COALESCE(cleaned.reactions -> $4, '[]'::jsonb) || jsonb_build_array($3::text),
             true
           )
         ELSE cleaned.reactions
         END
         FROM (
           SELECT COALESCE(
             jsonb_object_agg(reaction.emoji, to_jsonb(reaction.users)),
             '{}'::jsonb
           ) AS reactions
           FROM (
             SELECT entry.key AS emoji,
                    array_agg(DISTINCT reaction_user.user_id)
                      FILTER (WHERE reaction_user.user_id <> $3::text) AS users
             FROM jsonb_each(
               CASE
                 WHEN jsonb_typeof(m.metadata->'reactions') = 'object'
                 THEN m.metadata->'reactions'
                 ELSE '{}'::jsonb
               END
             ) AS entry(key, value)
             CROSS JOIN LATERAL jsonb_array_elements_text(
               CASE
                 WHEN jsonb_typeof(entry.value) = 'array'
                 THEN entry.value
                 ELSE '[]'::jsonb
               END
             ) AS reaction_user(user_id)
             GROUP BY entry.key
           ) AS reaction
           WHERE COALESCE(cardinality(reaction.users), 0) > 0
         ) AS cleaned
       ),
       true
     )
     WHERE m.id = $1 AND m.conversation_id = $2
       AND EXISTS (
         SELECT 1
         FROM app_conversation_members member
         JOIN app_conversations conversation ON conversation.id = member.conversation_id
         WHERE member.conversation_id = m.conversation_id AND member.user_id = $3
           AND (
             conversation.type <> 'direct'
             OR NOT EXISTS (
               SELECT 1
               FROM app_conversation_members peer
               JOIN app_user_blocks block
                 ON (block.blocker_id = member.user_id AND block.blocked_id = peer.user_id)
                 OR (block.blocker_id = peer.user_id AND block.blocked_id = member.user_id)
               WHERE peer.conversation_id = member.conversation_id
                 AND peer.user_id <> member.user_id
             )
           )
       )
     RETURNING m.metadata->'reactions' AS reactions`,
    [input.messageId, input.conversationId, input.userId, input.emoji, input.isReacting],
  );
  return result.rows[0] ?? null;
}
