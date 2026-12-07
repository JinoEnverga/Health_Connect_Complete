import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { manilaToday, formatDay, relativeDay } from '../../lib/queue'
import { bookingWindowEnd, doctorDates, sortSlots, slotClosedForBooking, cleanSlot } from '../../lib/slots'
import { moveBooking, rebookWhen } from '../../lib/rebook'

/**
 * "Move to another day" (Rebook request, shared with mobile): offers only
 * the doctor's own dates (today to the end of next month) and free slots
 * (not in booked_slots, not started more than 15 minutes ago). Moving keeps
 * the same booking and then asks the patient in the chat.
 *
 * Props: appt, doctorId, patientName, onClose, onMoved({ line, posted })
 */
export default function MoveBookingModal({ appt, doctorId, patientName, onClose, onMoved }) {
  const today = manilaToday()
  const windowEnd = bookingWindowEnd(today)
  const [profile, setProfile] = useState(null)
  const [taken, setTaken]     = useState(() => new Set())
  const [date, setDate]       = useState(null)
  const [slot, setSlot]       = useState(null)
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState('')

  useEffect(() => {
    supabase.from('doctor_profiles').select('available_days, available_time_slots').eq('user_id', doctorId).maybeSingle()
      .then(({ data }) => setProfile(data || { available_days: [], available_time_slots: [] }))
  }, [doctorId])

  const loadTaken = useCallback(async () => {
    const { data } = await supabase.from('booked_slots').select('appointment_date, time_slot')
      .eq('doctor_id', doctorId).gte('appointment_date', today).lte('appointment_date', windowEnd)
    setTaken(new Set((data || []).map(r => `${r.appointment_date}|${cleanSlot(r.time_slot)}`)))
  }, [doctorId, today, windowEnd])

  useEffect(() => {
    loadTaken()
    const t = setInterval(loadTaken, 5000)
    return () => clearInterval(t)
  }, [loadTaken])

  const dates = useMemo(() => profile ? doctorDates(profile.available_days, today, windowEnd) : [], [profile, today, windowEnd])
  const slots = useMemo(() => profile ? sortSlots(profile.available_time_slots) : [], [profile])
  const isFree = (d, s) => !taken.has(`${d}|${s}`) && !(d === today && slotClosedForBooking(d, s))
  const freeCount = d => slots.filter(s => isFree(d, s)).length

  useEffect(() => { if (!date && dates.length) setDate(dates.find(d => freeCount(d)) || dates[0]) },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dates, taken])
  useEffect(() => { if (slot && date && !isFree(date, slot)) setSlot(null) },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [taken, date])

  async function confirm() {
    if (!date || !slot) return
    setBusy(true); setError('')
    const res = await moveBooking(appt, doctorId, date, slot)
    setBusy(false)
    if (!res.ok) { setError(res.error); loadTaken(); return }
    onMoved(res)
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="move-title">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center shrink-0">
            <CalendarClock className="w-5 h-5 text-amber-600"/>
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="move-title" className="font-bold text-gray-900">Move to another day</h3>
            <p className="text-sm text-gray-500 mt-0.5">
              {patientName} · now {rebookWhen(appt.appointment_date, appt.time_slot)}
            </p>
          </div>
          <button onClick={onClose} disabled={busy} aria-label="Close" className="p-1 text-gray-400 hover:text-gray-600">
            <X className="w-4 h-4"/>
          </button>
        </div>

        {!profile ? (
          <div className="h-24 mt-4 bg-gray-50 rounded-xl animate-pulse"/>
        ) : dates.length === 0 || slots.length === 0 ? (
          <p className="text-sm text-gray-600 mt-4 bg-gray-50 rounded-xl px-4 py-3">
            No open dates or times until {formatDay(windowEnd)}. Add dates and times in <strong>My Profile</strong> first.
          </p>
        ) : (
          <div className="mt-4 space-y-4">
            <div>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">New date</p>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {dates.map(d => {
                  const free = freeCount(d)
                  return (
                    <button key={d} type="button" onClick={() => { setDate(d); setSlot(null) }}
                      className={`shrink-0 w-24 rounded-xl border-2 px-2 py-2 text-center transition-all ${
                        date === d ? 'border-doctor-500 bg-doctor-50' : 'border-gray-100 bg-white hover:border-doctor-300'} ${free ? '' : 'opacity-60'}`}>
                      <p className="text-[11px] font-semibold text-gray-500 uppercase">{['Today', 'Tomorrow'].includes(relativeDay(d)) ? relativeDay(d) : formatDay(d).split(',')[0]}</p>
                      <p className="text-sm font-bold text-gray-900">{formatDay(d, { weekday: undefined })}</p>
                      <p className={`text-[11px] font-medium ${free ? 'text-green-700' : 'text-gray-400'}`}>{free ? `${free} free` : 'Full'}</p>
                    </button>
                  )
                })}
              </div>
            </div>
            {date && (
              <div>
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">New time</p>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {slots.map(s => {
                    const free = isFree(date, s)
                    return (
                      <button key={s} type="button" disabled={!free} onClick={() => setSlot(s)}
                        className={`rounded-xl border-2 py-2 text-sm font-semibold transition-all ${
                          slot === s ? 'border-doctor-500 bg-doctor-600 text-white'
                          : free ? 'border-gray-100 bg-white text-gray-800 hover:border-doctor-300'
                          : 'border-gray-100 bg-gray-50 text-gray-300 line-through cursor-not-allowed'}`}>
                        {s}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {slot && (
          <p className="text-xs text-gray-500 mt-4 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
            The booking moves right away, so nobody else can take {rebookWhen(date, slot)}. The patient is then asked in the chat whether the new time is okay.
          </p>
        )}
        {error && <p className="text-sm text-red-600 mt-3">{error}</p>}
        <div className="flex justify-end gap-2 mt-5">
          <button type="button" onClick={onClose} disabled={busy} className="btn-outline text-sm">Cancel</button>
          <button type="button" onClick={confirm} disabled={busy || !slot} className="btn-primary-doctor text-sm px-4 py-2 disabled:opacity-50">
            {busy ? 'Moving...' : slot ? `Move to ${rebookWhen(date, slot)}` : 'Pick a new time'}
          </button>
        </div>
      </div>
    </div>
  )
}
