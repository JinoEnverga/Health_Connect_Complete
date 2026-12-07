// "Rebook request" — shared with the mobile app (mobile team's message of
// 4 Dec 2026, message_to_cs_2026-12-04_rebook.txt). No database change:
//
//   1. The doctor's account moves an upcoming slot booking to a free slot
//      (same row, so chat, fee line and call history carry over).
//   2. It posts:   Rebook request · The doctor is not available on <old>. New time: <new>. Is this okay?
//   3. The patient answers with one of:
//                  Rebook accepted · <new>
//                  Rebook declined · The patient will choose another time
//      ("No" cancels the booking FIRST, then posts the declined line.)
//
// Reading the state: the LATEST of these lines in the booking's session
// wins. A request counts only if the session's doctor sent it; an answer
// only if the session's patient sent it. The new time always comes from the
// booking row, never from the text. Only slot bookings (block_id null).

import { supabase } from './supabase'
import { postSystemMessage } from './chatSystem'
import { cleanSlot, missedPointPassed } from './slots'

export const REBOOK_REQUEST  = 'Rebook request · '
export const REBOOK_ACCEPTED = 'Rebook accepted · '
export const REBOOK_DECLINED = 'Rebook declined · '
export const DECLINED_TEXT   = `${REBOOK_DECLINED}The patient will choose another time`

const PREFIXES = [REBOOK_REQUEST, REBOOK_ACCEPTED, REBOOK_DECLINED]
export const isRebookLine = m => m?.message_type === 'system' && typeof m.content === 'string' && PREFIXES.some(p => m.content.startsWith(p))

// 'YYYY-MM-DD' + '9:00 AM' -> 'Fri, Dec 4 at 9:00 AM'
export function rebookWhen(date, slot) {
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
  return `${day} at ${cleanSlot(slot)}`
}

export const requestText  = (oldWhen, newWhen) => `${REBOOK_REQUEST}The doctor is not available on ${oldWhen}. New time: ${newWhen}. Is this okay?`
export const acceptedText = newWhen => `${REBOOK_ACCEPTED}${newWhen}`

// The old time, for display only ("Was: ..."), from a request line.
export function oldWhenOf(content) {
  const m = String(content || '').match(/not available on (.+?)\. New time:/)
  return m ? m[1] : null
}

/**
 * State of one booking from its session's system lines (any order).
 * Returns null, or { kind: 'pending' | 'accepted' | 'declined', line }.
 * 'pending' only while the booking is still 'upcoming'.
 */
export function rebookState(lines, appt) {
  const valid = (lines || [])
    .filter(isRebookLine)
    .filter(m => m.content.startsWith(REBOOK_REQUEST) ? m.sender_id === appt.doctor_id : m.sender_id === appt.patient_id)
    .sort((a, b) => new Date(a.sent_at) - new Date(b.sent_at))
  const latest = valid[valid.length - 1]
  if (!latest) return null
  if (latest.content.startsWith(REBOOK_REQUEST)) return appt.status === 'upcoming' ? { kind: 'pending', line: latest } : null
  if (latest.content.startsWith(REBOOK_ACCEPTED)) return { kind: 'accepted', line: latest }
  return { kind: 'declined', line: latest }
}

/** Rebook states for many bookings at once: Map(appointment id -> state). */
export async function loadRebookStates(appts) {
  const out = new Map()
  const slotAppts = (appts || []).filter(a => !a.block_id)
  if (!slotAppts.length) return out
  const { data: sessions } = await supabase.from('consultation_sessions')
    .select('id, appointment_id').in('appointment_id', slotAppts.map(a => a.id))
  if (!sessions?.length) return out
  const { data: lines } = await supabase.from('chat_logs')
    .select('session_id, sender_id, content, message_type, sent_at')
    .in('session_id', sessions.map(s => s.id)).eq('message_type', 'system').like('content', 'Rebook %')
  const bySession = new Map()
  ;(lines || []).forEach(l => { if (!bySession.has(l.session_id)) bySession.set(l.session_id, []); bySession.get(l.session_id).push(l) })
  sessions.forEach(s => {
    const appt = slotAppts.find(a => a.id === s.appointment_id)
    const st = appt && rebookState(bySession.get(s.id), appt)
    if (st) out.set(appt.id, st)
  })
  return out
}

// Doctor: only upcoming slot bookings that have not turned Missed.
export const canMove = a => a.status === 'upcoming' && !a.block_id && !missedPointPassed(a)

/**
 * Doctor: move the booking, then post the request line.
 * Returns { ok, error?, line?, posted }. When the move worked but the line
 * didn't post, `line` is what "Send again" posts (without moving again).
 */
export async function moveBooking(appt, doctorId, date, slot) {
  const newSlot = cleanSlot(slot)
  const { data, error } = await supabase.from('appointments')
    .update({ appointment_date: date, time_slot: newSlot })
    .eq('id', appt.id).eq('doctor_id', doctorId).eq('status', 'upcoming').is('block_id', null)
    .select('id')
  if (error) return { ok: false, error: error.code === '23505' ? 'That slot was just taken. Please pick another time.' : error.message }
  if (!data?.length) return { ok: false, error: 'This booking changed meanwhile. Refresh and try again.' }
  const line = requestText(rebookWhen(appt.appointment_date, appt.time_slot), rebookWhen(date, newSlot))
  const posted = await postSystemMessage(appt.id, doctorId, line)
  return { ok: true, line, posted }
}

/** Patient: Yes, keep the new time (read from the booking row). */
export function acceptRebook(appt, patientId) {
  return postSystemMessage(appt.id, patientId, acceptedText(rebookWhen(appt.appointment_date, appt.time_slot)))
}

/** Patient: No. Cancel FIRST; only if that worked, post the declined line. */
export async function declineRebook(appt, patientId) {
  const { data, error } = await supabase.from('appointments')
    .update({ status: 'cancelled' }).eq('id', appt.id).eq('status', 'upcoming').select('id')
  if (error) return { ok: false, error: error.message }
  if (!data?.length) return { ok: false, error: 'This booking changed meanwhile. Refresh and try again.' }
  await postSystemMessage(appt.id, patientId, DECLINED_TEXT)
  return { ok: true }
}

// "Decide later": ask again next visit (per browser session).
const LATER_KEY = 'hc-rebook-later'
export function laterIds() {
  try { return new Set(JSON.parse(sessionStorage.getItem(LATER_KEY) || '[]')) } catch { return new Set() }
}
export function rememberLater(key) {
  try { const s = laterIds(); s.add(key); sessionStorage.setItem(LATER_KEY, JSON.stringify([...s])) } catch { /* storage unavailable */ }
}
