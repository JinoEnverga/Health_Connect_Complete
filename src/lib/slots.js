// Slot booking, the mobile app's way (agreed "Option A", 30 Nov 2026 —
// docs/reply_from_cs_2026-11-30_scheduling.txt and the mobile team's reply).
//
//   doctor_profiles.available_days        exact dates 'YYYY-MM-DD' (they win);
//                                         weekday names only when there are no
//                                         dates. The website writes dates only.
//   doctor_profiles.available_time_slots  start times, 30 min apart, '9:00 AM'
//   appointments                          one row per booking: time_slot
//                                         '9:00 AM', status 'upcoming',
//                                         duration_minutes 30, no block_id
//   booked_slots (view)                   taken slots of every patient
//   appointments_no_double_booking        the database refuses a taken slot
//                                         with SQLSTATE 23505
//
// All times are Philippine time (UTC+8, no daylight saving).

import { manilaToday } from './queue'

export const SLOT_MINUTES = 30
export const VISIT_TYPES = ['Check-up', 'Follow-up', 'Prescription Renewal']
export const SLOT_TAKEN = '23505'

const MANILA_OFFSET_MIN = 8 * 60
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)

// Minutes after midnight of the FIRST time in the text ('9:00 AM',
// '09:00 AM', '9:00 AM – 12:00 PM', '14:30'), or null.
export function slotMinutes(text) {
  const s = String(text ?? '').replace(/[  ]/g, ' ')
  const m = s.match(/(\d{1,2}):(\d{2})\s*([AaPp][Mm])?/)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2])
  if (m[3]) {
    if (h < 1 || h > 12) return null
    h = (h % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0)
  } else if (h > 23) return null
  if (min > 59) return null
  return h * 60 + min
}

// 570 -> '9:30 AM' (plain space, no leading zero, AM/PM in capitals).
export function minutesToSlot(total) {
  const h = Math.floor(total / 60), m = total % 60
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}

// Any stored or typed time -> the canonical text, or '' if it isn't a time.
// Never use toLocaleTimeString output directly: it puts U+202F before AM/PM.
export function cleanSlot(text) {
  const m = slotMinutes(text)
  return m == null ? '' : minutesToSlot(m)
}

// Canonical, de-duplicated, sorted by time of day.
export function sortSlots(list) {
  const mins = [...new Set((list || []).map(slotMinutes).filter(m => m != null))]
  return mins.sort((a, b) => a - b).map(minutesToSlot)
}

// The doctor's slot editor offers 8:00 AM to 4:30 PM (mobile's range).
export const EDITOR_SLOTS = Array.from({ length: 18 }, (_, i) => minutesToSlot(8 * 60 + i * SLOT_MINUTES))

// 'YYYY-MM-DD' + n days (calendar arithmetic, no timezone involved).
export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// Patients can book from today to the LAST DAY OF NEXT MONTH (Manila).
// On 30 Nov -> 31 Dec; on 1 Dec -> 31 Jan.
export function bookingWindowEnd(today = manilaToday()) {
  const [y, m] = today.split('-').map(Number)
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10)
}

// The doctor's bookable dates between `from` and `to` (inclusive).
// Exact dates win; weekday names ('Monday', 'monday', 'mon') are used only
// when the array has no dates.
export function doctorDates(availableDays, from = manilaToday(), to = bookingWindowEnd(from)) {
  const days = Array.isArray(availableDays) ? availableDays.filter(Boolean) : []
  const dates = days.filter(isDate)
  if (dates.length) return [...new Set(dates)].filter(d => d >= from && d <= to).sort()
  const wanted = new Set(days.map(d => WEEKDAY_KEYS.indexOf(String(d).trim().slice(0, 3).toLowerCase())).filter(i => i >= 0))
  if (!wanted.size) return []
  const out = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (wanted.has(new Date(`${d}T12:00:00Z`).getUTCDay())) out.push(d)
  }
  return out
}

// The moment a slot starts, as a Date.
export function slotStart(date, slot) {
  const mins = slotMinutes(slot)
  if (!isDate(date) || mins == null) return null
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 0, mins - MANILA_OFFSET_MIN))
}

// Today's slots that started more than 15 minutes ago can't be booked.
export function slotClosedForBooking(date, slot, now = Date.now()) {
  const start = slotStart(date, slot)
  return !start || now > start.getTime() + 15 * 60_000
}

// A booking turns "Missed" one hour after its start, or once its date is in
// the past (mobile's every-minute job and nightly clean-up). Until then the
// patient may cancel; after it, the doctor may mark a no-show.
export function missedPointPassed(appt, now = Date.now()) {
  if (!appt?.appointment_date) return false
  if (appt.appointment_date < manilaToday()) return true
  const start = slotStart(appt.appointment_date, appt.time_slot)
  return !!start && now >= start.getTime() + 60 * 60_000
}

// chief_complaint as mobile writes it: '<type>' or '<type>: <note>'.
export function composeComplaint(type, note) {
  const n = String(note || '').trim()
  return n ? `${type}: ${n}` : type
}
