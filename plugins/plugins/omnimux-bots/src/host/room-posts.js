import { createHash, randomUUID } from 'node:crypto'
import { roomMemberAddress } from '../vendor/threads.js'
import { BotError } from './state.js'

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function roomPostKey(roomId, { requestId, expectedRelaySessionId, fromBotId, fromSessionId }) {
  if (requestId !== undefined && (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 200)) {
    throw new BotError('invalid', 'A group request ID must contain 1 to 200 characters.')
  }
  const source = fromBotId ? ['bot', fromBotId, fromSessionId]
    : expectedRelaySessionId ? ['relay', expectedRelaySessionId] : ['user']
  return digest([roomId, source, requestId ?? randomUUID()])
}

export const invitationId = (key, botId) => 'room-invite:' + key + ':' + botId

export function postReceipt(row, replay = false) {
  return {
    ok: true, roomId: row.roomId, seq: row.seq, row, route: row.route,
    ...(replay ? { replay: true } : {}),
    ...(row.reportId ? { reportBack: { id: row.reportId, workId: row.reportWorkId } } : {}),
  }
}

// An opening row is the durable intent. Register a separate, stable recipient
// work before advancing the room's committed sequence. No legacy row is an intent.
export function registerInvitations(db, room, row, reports) {
  if (!row.openingPost || !row.postKey || row.intent === 'notice') return
  db.transaction(() => {
    if (row.reportId && !db.getWork(row.reportWorkId)) {
      reports.openRoomReportCall(room, {
        id: row.reportId, botId: row.from, name: row.fromName, fromSeq: row.seq + 1,
        ...(row.scopedReport ? { ids: row.route.to.filter(id => id !== row.from) } : {}),
        ...row.reportOrigin,
      })
    }
    for (const botId of row.route.to) {
      db.createWork({
        workId: invitationId(row.postKey, botId),
        botId, kind: 'room_work', originKind: 'group', roomId: room.id,
        logicalAddress: roomMemberAddress(room.id, botId),
        status: 'idle', sessionId: room.sessions?.[botId], workspaceDir: room.workDir || undefined,
        title: room.name,
        meta: {
          routeKind: 'invite', postKey: row.postKey, postSeq: row.seq,
          relay: row.relaySessionId ?? room.sessionId,
        },
      })
    }
  })
}
