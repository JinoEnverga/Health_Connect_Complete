import React, { useState, useEffect } from 'react'
import { Edit3, Save, X, CheckCircle, MapPin, Plus } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { manilaToday } from '../../lib/queue'
import { isDate, sortSlots, EDITOR_SLOTS, SLOT_MINUTES } from '../../lib/slots'

// Schedule = the mobile app's model (src/lib/slots.js): exact dates in
// available_days + 30-minute start times in available_time_slots. The website
// writes dates only, never weekday names. Old weekday-name rows are shown and
// kept until the doctor adds a date.
// license_number is UNIQUE and NOT NULL: an empty box keeps (or makes) a
// placeholder instead of saving a blank.
const isPendingLicense = v => !v || String(v).startsWith('PENDING-')
function licenseToSave(typed, current) {
  const t = String(typed || '').trim()
  if (t) return t
  return isPendingLicense(current) && current ? current : `PENDING-${crypto.randomUUID()}`
}

const fmtDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })

const SPECIALIZATIONS = [
  'General Practice','Internal Medicine','Cardiology','Dermatology','Neurology',
  'Orthopedics','Pediatrics','Psychiatry','Obstetrics & Gynecology','Ophthalmology',
  'ENT','Pulmonology','Gastroenterology','Endocrinology','Family Medicine','Emergency Medicine',
]

export default function DoctorProfile() {
  const { user, profile, refreshProfile } = useAuth()
  const [editing,   setEditing]   = useState(false)
  const [saving,    setSaving]    = useState(false)
  const [error,     setError]     = useState('')
  const [success,   setSuccess]   = useState(false)
  const [docProf,   setDocProf]   = useState(null)
  const [newDate,   setNewDate]   = useState('')

  const [form, setForm] = useState({
    first_name: '', last_name: '',
    specialization: 'General Practice', license_number: '', years_of_experience: '',
    clinic_name: '', clinic_address: '', clinic_phone: '',
    consultation_fee: '', bio: '',
    available_days: [], available_time_slots: [],
    is_accepting_patients: true,
  })

  useEffect(() => { if (user) fetchProfile() }, [user])

  async function fetchProfile() {
    const { data } = await supabase
      .from('doctor_profiles').select('*').eq('user_id', user.id).single()
    setDocProf(data)
    if (data) {
      setForm({
        first_name:           profile?.first_name || '',
        last_name:            profile?.last_name  || '',
        specialization:       data.specialization || 'General Practice',
        // New doctor accounts start with a placeholder 'PENDING-…' (unique column).
        license_number:       isPendingLicense(data.license_number) ? '' : (data.license_number || ''),
        years_of_experience:  data.years_of_experience?.toString() || '',
        clinic_name:          data.clinic_name    || '',
        clinic_address:       data.clinic_address || '',
        clinic_phone:         data.clinic_phone   || '',
        consultation_fee:     data.consultation_fee?.toString() || '',
        bio:                  data.bio            || '',
        available_days:       data.available_days || [],
        available_time_slots: data.available_time_slots || [],
        is_accepting_patients: data.is_accepting_patients ?? true,
      })
    }
  }

  const today = manilaToday()
  const upcomingDates = [...new Set(form.available_days.filter(isDate))].filter(d => d >= today).sort()
  const weekdayNames  = form.available_days.some(isDate) ? [] : form.available_days.filter(d => d && !isDate(d))
  const slotList      = sortSlots(form.available_time_slots)

  function addDate() {
    if (!isDate(newDate) || newDate < today) return
    // Dates win over weekday names: the first date replaces the weekday schedule.
    setForm(f => ({ ...f, available_days: [...new Set([...f.available_days.filter(isDate), newDate])].sort() }))
    setNewDate('')
  }
  function removeDate(d) {
    setForm(f => ({ ...f, available_days: f.available_days.filter(x => x !== d) }))
  }
  function toggleSlot(s) {
    setForm(f => {
      const cur = sortSlots(f.available_time_slots)
      return { ...f, available_time_slots: cur.includes(s) ? cur.filter(x => x !== s) : sortSlots([...cur, s]) }
    })
  }

  async function handleSave() {
    setSaving(true); setError(''); setSuccess(false)
    try {
      const { error: e1 } = await supabase.from('profiles')
        .update({ first_name: form.first_name, last_name: form.last_name })
        .eq('id', user.id)
      if (e1) throw e1

      // Dates only: sorted, no repeats, no past dates. A weekday-name row is
      // left untouched unless the doctor added a date.
      const hadDates  = (docProf?.available_days || []).some(isDate)
      const usesDates = hadDates || form.available_days.some(isDate)
      const { error: e2 } = await supabase.from('doctor_profiles')
        .upsert({
          user_id:              user.id,
          specialization:       form.specialization,
          license_number:       licenseToSave(form.license_number, docProf?.license_number),
          years_of_experience:  form.years_of_experience ? parseInt(form.years_of_experience) : 0,
          clinic_name:          form.clinic_name,
          clinic_address:       form.clinic_address,
          clinic_phone:         form.clinic_phone,
          consultation_fee:     form.consultation_fee ? parseFloat(form.consultation_fee) : 0,
          bio:                  form.bio,
          ...(usesDates ? { available_days: upcomingDates } : {}),
          available_time_slots: slotList,
          is_accepting_patients: form.is_accepting_patients,
        }, { onConflict: 'user_id' })
      if (e2) {
        if (e2.code === '23505' && /license/i.test(e2.message)) throw new Error('This license number is already used by another doctor account. Please check it.')
        throw e2
      }

      await refreshProfile()
      await fetchProfile()
      setSuccess(true); setEditing(false)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const initials = [form.first_name?.[0], form.last_name?.[0]].filter(Boolean).join('').toUpperCase() || 'D'
  const fullName = [form.first_name, form.last_name].filter(Boolean).join(' ') || 'Doctor'

  return (
    <div className="space-y-5 max-w-3xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Doctor Profile</h1>
          <p className="text-gray-500 text-sm mt-1">Manage your availability, fee, and profile info</p>
        </div>
        {!editing
          ? <button onClick={() => setEditing(true)} className="btn-outline"><Edit3 className="w-4 h-4"/> Edit Profile</button>
          : <div className="flex gap-2">
              <button onClick={() => { setEditing(false); fetchProfile() }} className="btn-outline text-red-600 border-red-200">
                <X className="w-4 h-4"/> Cancel
              </button>
              <button onClick={handleSave} disabled={saving} className="btn-primary-doctor px-6">
                {saving ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"/> : <><Save className="w-4 h-4"/> Save Changes</>}
              </button>
            </div>
        }
      </div>

      {success && <div className="bg-green-50 border border-green-200 text-green-700 rounded-xl px-4 py-3 text-sm">✓ Profile updated successfully!</div>}
      {error   && <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">{error}</div>}

      {/* Profile card */}
      <div className="card">
        <div className="flex items-start gap-4 mb-5">
          <div className="w-16 h-16 bg-doctor-600 rounded-2xl flex items-center justify-center text-white text-2xl font-bold shrink-0">
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-xl font-bold text-gray-900">Dr. {fullName}</p>
              {docProf?.is_verified && <CheckCircle className="w-5 h-5 text-doctor-600"/>}
            </div>
            <p className="text-doctor-600 font-semibold text-sm">{form.specialization}</p>
            {form.clinic_name && <p className="text-gray-500 text-sm flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5"/>{form.clinic_name}</p>}
            <div className="flex items-center gap-3 mt-1">
              {form.consultation_fee && <span className="text-sm font-bold text-gray-700">₱{form.consultation_fee} per consultation</span>}
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${form.is_accepting_patients ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                {form.is_accepting_patients ? '● Online' : '● Offline'}
              </span>
            </div>
          </div>
        </div>

        {/* Basic Info */}
        <div className="mb-5">
          <h3 className="font-bold text-gray-800 mb-3 flex items-center gap-2 text-sm">
            👤 Basic Information
          </h3>
          {editing ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Full Name</label>
                <div className="grid grid-cols-2 gap-2">
                  <input placeholder="First name" value={form.first_name}
                    onChange={e => setForm(f => ({...f, first_name: e.target.value}))} className="input-doctor text-sm py-2"/>
                  <input placeholder="Last name" value={form.last_name}
                    onChange={e => setForm(f => ({...f, last_name: e.target.value}))} className="input-doctor text-sm py-2"/>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Specialization</label>
                <select value={form.specialization}
                  onChange={e => setForm(f => ({...f, specialization: e.target.value}))} className="input-doctor text-sm py-2">
                  {SPECIALIZATIONS.map(s => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Hospital / Clinic</label>
                <input placeholder="e.g. Makati Medical Center" value={form.clinic_name}
                  onChange={e => setForm(f => ({...f, clinic_name: e.target.value}))} className="input-doctor text-sm py-2"/>
              </div>
              <div>
                <label htmlFor="dp-license" className="block text-xs font-medium text-gray-600 mb-1">PRC License Number</label>
                <input id="dp-license" placeholder="e.g. 0123456" value={form.license_number} maxLength={40}
                  onChange={e => setForm(f => ({...f, license_number: e.target.value}))} className="input-doctor text-sm py-2"/>
                <p className="text-[11px] text-gray-400 mt-0.5">Printed on your prescriptions.</p>
              </div>
              <div>
                <label htmlFor="dp-clinic-phone" className="block text-xs font-medium text-gray-600 mb-1">Clinic Phone</label>
                <input id="dp-clinic-phone" placeholder="e.g. 0917-000-0000" value={form.clinic_phone}
                  onChange={e => setForm(f => ({...f, clinic_phone: e.target.value}))} className="input-doctor text-sm py-2"/>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="dp-clinic-address" className="block text-xs font-medium text-gray-600 mb-1">Clinic Address</label>
                <input id="dp-clinic-address" placeholder="e.g. Naga City, Camarines Sur" value={form.clinic_address}
                  onChange={e => setForm(f => ({...f, clinic_address: e.target.value}))} className="input-doctor text-sm py-2"/>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Years of Experience</label>
                <input type="number" min="0" placeholder="e.g. 9" value={form.years_of_experience}
                  onChange={e => setForm(f => ({...f, years_of_experience: e.target.value}))} className="input-doctor text-sm py-2"/>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Consultation Fee (₱)</label>
                <input type="number" min="0" placeholder="e.g. 500" value={form.consultation_fee}
                  onChange={e => setForm(f => ({...f, consultation_fee: e.target.value}))} className="input-doctor text-sm py-2"/>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Status</label>
                <div className="flex gap-2 mt-1">
                  {[true, false].map(v => (
                    <button key={String(v)} type="button"
                      onClick={() => setForm(f => ({...f, is_accepting_patients: v}))}
                      className={`flex-1 py-2 rounded-xl text-xs font-semibold transition-all border ${
                        form.is_accepting_patients === v
                          ? v ? 'bg-green-500 text-white border-green-500' : 'bg-gray-400 text-white border-gray-400'
                          : 'bg-white text-gray-500 border-gray-200'
                      }`}>
                      {v ? '● Online' : '● Offline'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-gray-600 mb-1">Bio / About</label>
                <textarea rows={3} placeholder="Describe your experience and expertise..."
                  value={form.bio} onChange={e => setForm(f => ({...f, bio: e.target.value}))}
                  className="input-doctor text-sm resize-none w-full"/>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-y-3 gap-x-6 text-sm">
              <div><p className="text-xs text-gray-400">Experience</p><p className="font-semibold text-gray-800">{form.years_of_experience ? `${form.years_of_experience} years` : '—'}</p></div>
              <div><p className="text-xs text-gray-400">Fee</p><p className="font-semibold text-gray-800">{form.consultation_fee ? `₱${form.consultation_fee}` : '—'}</p></div>
              <div><p className="text-xs text-gray-400">PRC License No.</p><p className={`font-semibold ${form.license_number ? 'text-gray-800' : 'text-amber-600'}`}>{form.license_number || 'Not set yet'}</p></div>
              <div><p className="text-xs text-gray-400">Clinic Phone</p><p className="font-semibold text-gray-800">{form.clinic_phone || '—'}</p></div>
              {form.clinic_address && <div className="col-span-2"><p className="text-xs text-gray-400">Clinic Address</p><p className="text-gray-700">{form.clinic_address}</p></div>}
              {form.bio && <div className="col-span-2"><p className="text-xs text-gray-400">Bio</p><p className="text-gray-700 leading-relaxed">{form.bio}</p></div>}
            </div>
          )}
        </div>

        {/* Schedule: dates + 30-minute times (same as the mobile app) */}
        <div className="mb-5 space-y-4">
          <div>
            <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-2 text-sm">🗓️ Available Dates</h3>
            <p className="text-xs text-gray-400 mb-2">Patients on the website and the mobile app can book these dates.</p>
            {upcomingDates.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {upcomingDates.map(d => (
                  <span key={d} className="flex items-center gap-1 pl-3 pr-2 py-1.5 rounded-xl text-sm font-semibold bg-doctor-600 text-white">
                    {fmtDate(d)}
                    {editing && (
                      <button type="button" onClick={() => removeDate(d)} aria-label={`Remove ${fmtDate(d)}`}
                        className="p-0.5 rounded-md hover:bg-white/20"><X className="w-3.5 h-3.5"/></button>
                    )}
                  </span>
                ))}
              </div>
            ) : weekdayNames.length > 0 ? (
              <p className="text-sm text-gray-600">Every {weekdayNames.join(', ')} <span className="text-xs text-gray-400">(older weekday schedule)</span></p>
            ) : (
              <p className="text-sm text-gray-400">No upcoming dates. {editing ? 'Add one below.' : 'Edit your profile to add dates.'}</p>
            )}
            {editing && (
              <div className="flex items-center gap-2 mt-3">
                <input type="date" min={today} value={newDate} onChange={e => setNewDate(e.target.value)}
                  aria-label="Date to add" className="input-doctor text-sm py-2 w-auto"/>
                <button type="button" onClick={addDate} disabled={!newDate || newDate < today}
                  className="btn-outline text-sm px-3 py-2 disabled:opacity-50">
                  <Plus className="w-4 h-4"/> Add Date
                </button>
                {weekdayNames.length > 0 && <p className="text-xs text-gray-400">Adding a date replaces the weekday schedule.</p>}
              </div>
            )}
          </div>

          <div>
            <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-2 text-sm">🕐 Consultation Times</h3>
            <p className="text-xs text-gray-400 mb-2">{SLOT_MINUTES} minutes each, the same times on every date above.</p>
            {editing ? (
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {sortSlots([...EDITOR_SLOTS, ...slotList]).map(s => {
                  const on = slotList.includes(s)
                  return (
                    <button key={s} type="button" onClick={() => toggleSlot(s)} aria-pressed={on}
                      className={`py-2 rounded-xl text-sm font-semibold border transition-all ${
                        on ? 'bg-doctor-600 text-white border-doctor-600' : 'bg-white text-gray-500 border-gray-200 hover:border-doctor-300'}`}>
                      {s}
                    </button>
                  )
                })}
              </div>
            ) : slotList.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {slotList.map(s => <span key={s} className="px-3 py-1.5 rounded-xl text-sm font-semibold bg-doctor-50 text-doctor-700">{s}</span>)}
              </div>
            ) : (
              <p className="text-sm text-gray-400">No times set.</p>
            )}
          </div>
        </div>

        {/* Profile Stats */}
        <div className="border-t border-gray-100 pt-4">
          <h3 className="font-bold text-gray-800 mb-3 flex items-center gap-2 text-sm">
            ⭐ Profile Stats
          </h3>
          <div className="grid grid-cols-3 gap-4 text-center">
            <div>
              <p className="text-2xl font-bold text-gray-900">{docProf?.average_rating?.toFixed(1) || '—'}</p>
              <p className="text-xs text-gray-500 mt-0.5">Rating</p>
            </div>
            <div>
              <p className="text-2xl font-bold text-gray-900">{docProf?.total_reviews || 0}</p>
              <p className="text-xs text-gray-500 mt-0.5">Reviews</p>
            </div>
            <div>
              <p className="text-2xl font-bold text-gray-900">{form.years_of_experience || '—'}</p>
              <p className="text-xs text-gray-500 mt-0.5">Experience</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
