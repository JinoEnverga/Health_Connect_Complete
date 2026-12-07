import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CalendarClock, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import {
  rebookWhen, oldWhenOf, acceptRebook, declineRebook, loadRebookStates, laterIds, rememberLater,
} from '../../lib/rebook'

export const laterKey = (appt, state) => `${appt.id}|${state?.line?.sent_at || ''}`

/**
 * The patient's answer to a doctor's "Rebook request" (same choices as the
 * mobile pop-up). The new time is read from the booking row.
 *   Yes          -> "Rebook accepted · <new>"
 *   No           -> booking cancelled, then "Rebook declined · …", then
 *                   booking opens with the same doctor
 *   Decide later -> asked again on the next visit
 */
export default function RebookPrompt({ appt, state, doctorName, userId, onAnswered, onClose }) {
  const navigate = useNavigate()
  const [busy, setBusy]   = useState(null)
  const [error, setError] = useState('')

  const newWhen = rebookWhen(appt.appointment_date, appt.time_slot)
  const oldWhen = oldWhenOf(state?.line?.content)

  async function yes() {
    setBusy('yes'); setError('')
    const ok = await acceptRebook(appt, userId)
    setBusy(null)
    if (!ok) { setError('Could not send your answer. Please try again.'); return }
    onAnswered?.('accepted')
  }

  async function no() {
    setBusy('no'); setError('')
    const res = await declineRebook(appt, userId)
    setBusy(null)
    if (!res.ok) { setError(`Could not cancel this booking: ${res.error}`); return }
    onAnswered?.('declined')
    navigate('/book-appointment', { state: { doctorId: appt.doctor_id } })
  }

  function later() {
    rememberLater(laterKey(appt, state))
    onClose?.()
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="rebook-title">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center shrink-0">
            <CalendarClock className="w-5 h-5 text-amber-600"/>
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="rebook-title" className="font-bold text-gray-900">{doctorName || 'Your doctor'} needs to move your consultation</h3>
            <div className="mt-3 space-y-1.5 text-sm">
              {oldWhen && (
                <p className="text-gray-500"><span className="inline-block w-12 font-medium">Was:</span> <span className="line-through">{oldWhen}</span></p>
              )}
              <p className="text-gray-900"><span className="inline-block w-12 font-medium">New:</span> <strong>{newWhen}</strong></p>
            </div>
            <p className="text-xs text-gray-500 mt-3">Is the new time okay? If not, this booking is cancelled and you can choose another time.</p>
          </div>
          <button onClick={later} disabled={!!busy} aria-label="Decide later" className="p-1 text-gray-400 hover:text-gray-600">
            <X className="w-4 h-4"/>
          </button>
        </div>
        {error && <p className="text-sm text-red-600 mt-3">{error}</p>}
        <div className="flex flex-col gap-2 mt-5">
          <button type="button" onClick={yes} disabled={!!busy} className="btn-primary-patient w-full py-2.5 text-sm disabled:opacity-50">
            {busy === 'yes' ? 'Sending...' : 'Yes, keep the new time'}
          </button>
          <button type="button" onClick={no} disabled={!!busy} className="btn-outline w-full py-2.5 text-sm disabled:opacity-50">
            {busy === 'no' ? 'Cancelling...' : "No, I'll choose another time"}
          </button>
          <button type="button" onClick={later} disabled={!!busy} className="text-sm font-semibold text-gray-500 hover:text-gray-700 py-1.5">
            Decide later
          </button>
        </div>
      </div>
    </div>
  )
}

const DOCTOR_SELECT = '*, doctor:profiles!appointments_doctor_id_fkey(first_name, last_name)'
export const doctorNameOf = a => a?.doctor ? `Dr. ${[a.doctor.first_name, a.doctor.last_name].filter(Boolean).join(' ')}` : 'Your doctor'

/**
 * The patient's upcoming slot bookings with an open rebook request. Follows
 * changes live (the move updates the booking row; the line follows a moment
 * later) and re-checks every 30 s.
 */
export function usePendingRebooks(userId) {
  const [pending, setPending] = useState([]) // [{ appt, state }]

  const load = useCallback(async () => {
    if (!userId) return
    const { data } = await supabase.from('appointments').select(DOCTOR_SELECT)
      .eq('patient_id', userId).eq('status', 'upcoming').is('block_id', null)
    const states = await loadRebookStates(data || [])
    setPending((data || []).filter(a => states.get(a.id)?.kind === 'pending').map(a => ({ appt: a, state: states.get(a.id) })))
  }, [userId])

  useEffect(() => {
    if (!userId) return
    load()
    let t1 = null
    const ch = supabase.channel(`rebook-${userId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'appointments', filter: `patient_id=eq.${userId}` },
        () => { clearTimeout(t1); t1 = setTimeout(load, 2000) })
      .subscribe()
    const t2 = setInterval(load, 30_000)
    return () => { clearTimeout(t1); clearInterval(t2); supabase.removeChannel(ch) }
  }, [userId, load])

  return { pending, reload: load, isLater: (appt, state) => laterIds().has(laterKey(appt, state)) }
}
