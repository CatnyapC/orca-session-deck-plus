// v0.1.3 native rows contain the Orca session primary key, not the public provider handle.
const { join } = require('node:path');
const { safePath } = require('./metadata.cjs');

function readSessionTimestamps(profile, sessions) {
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const file = join(profile, 'agent-session-domain.db');
    if (!safePath(profile) || !safePath(file)) return sessions;
    db = new DatabaseSync(file, { readOnly: true });
    // Read only creation and message timestamps, never return transcript contents.
    const query = db.prepare(`
      SELECT json_extract(record.record_json, '$.createdAt') AS createdAt,
        (SELECT MAX(json_extract(item.payload_json, '$.observedAt'))
         FROM journal_items item
         WHERE item.session_id = record.session_id AND item.epoch = chat.epoch
           AND item.hidden = 0 AND item.root = 1 AND item.subagent_row = 0
           AND item.kind = 'message' AND item.message_role IN ('user', 'assistant')
           AND item.sequence >= COALESCE((SELECT MAX(boundary.sequence) FROM journal_items boundary
             WHERE boundary.session_id = record.session_id AND boundary.epoch = chat.epoch
               AND boundary.hidden = 0 AND boundary.context_clear = 1), 0)
        ) AS lastMessageAt
      FROM agent_session_records record
      LEFT JOIN journal_chat_state chat ON chat.session_id = record.session_id
      WHERE record.session_id = ?
        AND json_extract(record.record_json, '$.location.workspaceId') = ?
        AND json_extract(record.record_json, '$.location.executionHostId') = 'local'
        AND json_extract(record.record_json, '$.location.wslDistro') IS NULL
        AND (chat.session_id IS NULL OR chat.workspace_id = json_extract(record.record_json, '$.location.workspaceId'))
    `);
    return sessions.map(row => {
      if (row.hostId !== 'local' || row.terminalId || row.terminalPane || !row.sessionId ||
          !(row.tabId || row.canReopenChat || row.botTargetKey)) return row;
      const dates = query.get(row.sessionId, row.workspaceId);
      const valid = value => Number.isSafeInteger(value) && value > 0;
      return dates ? { ...row, ...(valid(dates.createdAt) ? { createdAt: dates.createdAt } : {}),
        ...(valid(dates.lastMessageAt) ? { lastMessageAt: dates.lastMessageAt } : {}) } : row;
    });
  } catch {
    // Older journal schemas and runtimes without SQLite still support title sorting.
    return sessions;
  } finally {
    db?.close();
  }
}

module.exports = { readSessionTimestamps };
