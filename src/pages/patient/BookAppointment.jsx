import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { ArrowLeft, Calendar, Clock, User, CheckCircle, Star, CalendarCheck } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { manilaToday, formatDay, relativeDay } from '../../lib/queue'
import {
  VISIT_TYPES, SLOT_MINUTES, SLOT_TAKEN, bookingWindowEnd, doctorDates, sortSlots,
  slotClosedForBooking, composeComplaint, cleanSlot,
} from '../../lib/slots'

// Slot booking, the same way as the mobile app (src/lib/slots.js):
// doctor -> one of their dates -> a free 30-minute slot -> confirm.
const POLL_MS = 5000

export default function BookAppointment() {
  const navigate  = useNavigate()
  const location  = useLocation()
  const { user }  = useAuth()
  const preDoc    = location.state?.doctor
  // From My Appointments: "Book Again" / "Reschedule" pass the doctor's id;
  // "Reschedule" also passes the appointment to cancel once the new one is booked.
  const preDocId     = location.state?.doctorId || preDoc?.user_id || null
  const rescheduleId = location.state?.rescheduleId || null
  const [rescheduled, setRescheduled] = useState(null) // null | 'done' | error message

  const today     = manilaToday()
  const windowEnd = bookingWindowEnd(today)

  const [doctors, setDoctors]   = useState([])
  const [docsLoading, setDocsLoading] = useState(true)
  const [selected, setSelected] = useState(null)
  const [date, setDate]         = useState(null)
  const [slot, setSlot]         = useState(null)
  const [taken, setTaken]       = useState(() => new Set()) // 'YYYY-MM-DD|9:00 AM'
  const [visitType, setVisitType] = useState(VISIT_TYPES[0])
  const [note, setNote]         = useState('')
  const [loading, setLoading]   = useState(false)
  const [booked, setBooked]     = useState(null)
  const [error, setError]       = useState('')
  const [, setTick]             = useState(0)

  // Bookable doctors: accepting patients, with at least one date ahead and
  // at least one slot (same rule as the mobile booking list).
  useEffect(() => {
    supabase.from('doctor_directory').select('*').eq('is_accepting_patients', true)
      .then(({ data }) => {
        const list = (data || []).filter(d =>
          doctorDates(d.available_days, today, windowEnd).length && sortSlots(d.available_time_slots).length)
        setDoctors(list)
        setDocsLoading(false)
        if (preDocId) setSelected(prev => prev || list.find(d => d.user_id === preDocId) || null)
      })
  }, [today, windowEnd, preDocId])

  const dates = useMemo(() => selected ? doctorDates(selected.available_days, today, windowEnd) : [], [selected, today, windowEnd])
  const slots = useMemo(() => selected ? sortSlots(selected.available_time_slots) : [], [selected])

  // Taken slots for this doctor (no patient names in booked_slots). Re-read
  // every few seconds while the patient is choosing, like the mobile app.
  const loadTaken = useCallback(async () => {
    if (!selected?.user_id) { setTaken(new Set()); return }
    const { data, error: err } = await supabase.from('booked_slots')
      .select('appointment_date, time_slot')
      .eq('doctor_id', selected.user_id).gte('appointment_date', today).lte('appointment_date', windowEnd)
    if (err) { setError(`Could not load taken times: ${err.message}`); return }
    setTaken(new Set((data || []).map(r => `${r.appointment_date}|${cleanSlot(r.time_slot)}`)))
  }, [selected?.user_id, today, windowEnd])

  useEffect(() => {
    loadTaken()
    const t = setInterval(() => { loadTaken(); setTick(x => x + 1) }, POLL_MS)
    return () => clearInterval(t)
  }, [loadTaken])

  // Keep the date valid for the chosen doctor.
  useEffect(() => {
    if (!selected) { setDate(null); return }
    setDate(d => (d && dates.includes(d)) ? d : dates[0] || null)
  }, [selected, dates])

  const slotState = s => {
    if (!date) return 'closed'
    if (taken.has(`${date}|${s}`)) return 'taken'
    if (date === today && slotClosedForBooking(date, s)) return 'past'
    return 'open'
  }

  // Drop a chosen slot that just got taken or passed.
  useEffect(() => {
    if (slot && slotState(slot) !== 'open') setSlot(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taken, date, slot])

  const openCount = d => slots.filter(s => !taken.has(`${d}|${s}`) && !(d === today && slotClosedForBooking(d, s))).length

  function selectDoctor(doc) {
    setSelected(doc); setSlot(null); setError('')
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!selected || !date || !slot) { setError('Please choose a date and a time.'); return }
    setLoading(true); setError('')

    // Re-check right before saving (the unique index is the real guarantee).
    const { data: clash } = await supabase.from('booked_slots').select('time_slot')
      .eq('doctor_id', selected.user_id).eq('appointment_date', date)
    if ((clash || []).some(r => cleanSlot(r.time_slot) === slot)) {
      setLoading(false); setError('That slot was just taken. Please pick another time.'); setSlot(null); loadTaken(); return
    }

    const { data: inserted, error: err } = await supabase.from('appointments').insert({
      patient_id:       user.id,
      doctor_id:        selected.user_id,
      appointment_date: date,
      time_slot:        slot,
      chief_complaint:  composeComplaint(visitType, note),
      status:           'upcoming',
      duration_minutes: SLOT_MINUTES,
    }).select('id, appointment_date, time_slot').single()

    if (err) {
      setLoading(false)
      if (err.code === SLOT_TAKEN) { setError('That slot was just taken. Please pick another time.'); setSlot(null) }
      else setError(`Could not book: ${err.message}`)
      loadTaken()
      return
    }

    // Rescheduling: the new slot is secured, now give up the old one.
    if (rescheduleId) {
      const { data: gone, error: cancelErr } = await supabase.from('appointments')
        .update({ status: 'cancelled' }).eq('id', rescheduleId).in('status', ['upcoming', 'waiting']).select('id')
      setRescheduled(cancelErr || !gone?.length
        ? 'Your new appointment is booked, but the old one could not be cancelled automatically — please cancel it in My Appointments.'
        : 'done')
    }

    setBooked({ ...inserted, doctor: selected, visitType })
    setLoading(false)
  }

  if (booked) return (
    <div className="max-w-lg mx-auto">
      <div className="card flex flex-col items-center text-center py-10">
        <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mb-4">
          <CheckCircle className="w-8 h-8 text-green-600"/>
        </div>
        <h2 className="text-xl font-bold text-gray-900 mb-1">Appointment booked!</h2>
        <p className="text-gray-500 text-sm mb-6">Be online a few minutes before your time. The doctor will start the video call.</p>
        {rescheduled === 'done' && (
          <p className="text-sm text-patient-700 bg-patient-50 rounded-xl px-4 py-2 mb-4 w-full">Rescheduled — your previous appointment was cancelled.</p>
        )}
        {rescheduled && rescheduled !== 'done' && (
          <p className="text-sm text-amber-800 bg-amber-50 rounded-xl px-4 py-2 mb-4 w-full">{rescheduled}</p>
        )}
        <div className="bg-gray-50 rounded-xl p-4 w-full text-left mb-6 text-sm text-gray-600 space-y-1">
          <p><span className="font-semibold">Doctor:</span> Dr. {booked.doctor.full_name}</p>
          <p><span className="font-semibold">Date:</span> {formatDay(booked.appointment_date, { year: 'numeric' })}</p>
          <p><span className="font-semibold">Time:</span> {booked.time_slot} ({SLOT_MINUTES} minutes)</p>
          <p><span className="font-semibold">Visit:</span> {booked.visitType}</p>
        </div>
        <div className="flex gap-3 w-full">
          <button onClick={() => navigate('/appointments')} className="btn-primary-patient flex-1">My Appointments</button>
          <button onClick={() => navigate('/dashboard')} className="btn-outline flex-1">Dashboard</button>
        </div>
      </div>
    </div>
  )

  const initials = selected?.full_name?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
  const pillCls = active => `px-3 py-1.5 rounded-xl text-sm font-semibold border transition-all ${
    active ? 'bg-patient-600 text-white border-patient-600' : 'bg-white text-gray-600 border-gray-200 hover:border-patient-300'}`

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="p-2 hover:bg-gray-100 rounded-xl transition-colors" aria-label="Back">
          <ArrowLeft className="w-5 h-5 text-gray-600"/>
        </button>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{rescheduleId ? 'Reschedule Appointment' : 'Book Appointment'}</h1>
          <p className="text-gray-500 text-sm">Pick a doctor, a date and a {SLOT_MINUTES}-minute time slot</p>
        </div>
      </div>

      {rescheduleId && (
        <div className="bg-patient-50 border border-patient-100 text-patient-800 rounded-xl px-4 py-3 text-sm">
          Pick a new time. Your current appointment stays booked until the new one is confirmed, then it&apos;s cancelled automatically.
        </div>
      )}

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">{error}</div>}

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* 1. Doctor */}
        <div className="card">
          <h2 className="font-bold text-gray-900 mb-4 flex items-center gap-2">
            <User className="w-4 h-4 text-patient-600"/> Select Doctor
          </h2>
          <select value={selected?.user_id || ''} disabled={docsLoading}
            onChange={e => { const doc = doctors.find(d => d.user_id === e.target.value); if (doc) selectDoctor(doc) }}
            className="input">
            <option value="">{docsLoading ? 'Loading doctors...' : doctors.length ? '— Select a doctor —' : 'No doctors have open dates right now'}</option>
            {doctors.map(d => (
              <option key={d.user_id} value={d.user_id}>Dr. {d.full_name} — {d.specialization}</option>
            ))}
          </select>

          {selected && (
            <div className="mt-3 bg-patient-50 rounded-xl p-4 flex items-center gap-3">
              <div className="w-10 h-10 bg-patient-600 rounded-xl flex items-center justify-center text-white font-bold text-sm shrink-0">
                {initials}
              </div>
              <div>
                <p className="font-semibold text-gray-900 text-sm">Dr. {selected.full_name}</p>
                <p className="text-patient-600 text-xs font-medium">{selected.specialization}</p>
                <p className="text-gray-500 text-xs flex items-center gap-1 mt-0.5">
                  <Star className="w-3 h-3 text-yellow-400 fill-yellow-400"/>
                  {selected.total_reviews ? Number(selected.average_rating).toFixed(1) : 'New'}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* 2. Date + 3. Time */}
        {selected && (
          <div className="card space-y-5">
            <div>
              <h2 className="font-bold text-gray-900 mb-3 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-patient-600"/> Choose a Date
              </h2>
              {dates.length === 0 ? (
                <p className="text-sm text-gray-500">Dr. {selected.full_name} has no open dates until {formatDay(windowEnd)}.</p>
              ) : (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {dates.map(d => {
                    const open = openCount(d)
                    const active = date === d
                    return (
                      <button key={d} type="button" onClick={() => { setDate(d); setSlot(null) }}
                        className={`shrink-0 w-24 rounded-xl border-2 px-2 py-2 text-center transition-all ${
                          active ? 'border-patient-500 bg-patient-50' : 'border-gray-100 bg-white hover:border-patient-300'} ${open ? '' : 'opacity-60'}`}>
                        <p className="text-[11px] font-semibold text-gray-500 uppercase">{relativeDay(d) === 'Today' || relativeDay(d) === 'Tomorrow' ? relativeDay(d) : formatDay(d).split(',')[0]}</p>
                        <p className="text-sm font-bold text-gray-900">{formatDay(d, { weekday: undefined })}</p>
                        <p className={`text-[11px] font-medium ${open ? 'text-green-700' : 'text-gray-400'}`}>{open ? `${open} open` : 'Full'}</p>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {date && (
              <div>
                <h2 className="font-bold text-gray-900 mb-3 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-patient-600"/> Choose a Time
                  <span className="text-xs font-normal text-gray-400">{formatDay(date, { year: 'numeric' })}</span>
                </h2>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {slots.map(s => {
                    const st = slotState(s)
                    const active = slot === s
                    return (
                      <button key={s} type="button" disabled={st !== 'open'} onClick={() => setSlot(s)}
                        title={st === 'taken' ? 'Already booked' : st === 'past' ? 'This time has passed' : undefined}
                        className={`rounded-xl border-2 py-2.5 text-sm font-semibold transition-all ${
                          active ? 'border-patient-500 bg-patient-600 text-white'
                          : st === 'open' ? 'border-gray-100 bg-white text-gray-800 hover:border-patient-300'
                          : 'border-gray-100 bg-gray-50 text-gray-300 line-through cursor-not-allowed'}`}>
                        {s}
                      </button>
                    )
                  })}
                </div>
                <p className="text-xs text-gray-400 mt-2">Greyed-out times are taken or have passed. The list refreshes every few seconds.</p>
              </div>
            )}
          </div>
        )}

        {/* 4. Visit type + note */}
        <div className="card">
          <h2 className="font-bold text-gray-900 mb-3">Type of Visit</h2>
          <div className="flex flex-wrap gap-2 mb-4">
            {VISIT_TYPES.map(t => (
              <button key={t} type="button" onClick={() => setVisitType(t)} className={pillCls(visitType === t)}>{t}</button>
            ))}
          </div>
          <label htmlFor="book-note" className="block text-sm font-medium text-gray-700 mb-1.5">
            Describe your concern <span className="text-gray-400 font-normal">(optional)</span>
          </label>
          <textarea id="book-note" rows={3} maxLength={500}
            placeholder="e.g., Cough for 3 days, mild fever..."
            value={note} onChange={e => setNote(e.target.value)}
            className="input resize-none text-sm"/>
          <p className="text-xs text-gray-400 mt-1 text-right">{note.length}/500 characters</p>
        </div>

        <button type="submit" disabled={loading || !slot} className="btn-primary-patient w-full py-4 text-base disabled:opacity-50">
          {loading
            ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"/>
            : <><CalendarCheck className="w-5 h-5"/> {slot ? `Confirm · ${relativeDay(date)} ${slot}` : 'Choose a date and time'}</>}
        </button>
      </form>
    </div>
  )
}
