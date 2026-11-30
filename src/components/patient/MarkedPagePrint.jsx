import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer, Lock, AlertTriangle, X } from 'lucide-react'

const fmtStamp = ts => new Date(ts).toLocaleString('en-US', {
  timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
})

/**
 * "Print Official Copy" for a pharmacist-marked page (Pharmacy Mode on the
 * mobile app). Same print lock as the digital prescription: the print is
 * counted by record_prescription_print (onOfficialPrint) BEFORE the print
 * dialog opens, and the database allows dispensed prescriptions with a marked
 * page. Only the marked page goes on paper (.rx-print-root, see index.css).
 *
 * Props:
 *   rx               { status, expires_at, print_count, max_prints, last_printed_at }
 *   imageUrl         signed URL of the marked page
 *   onOfficialPrint  async () => { copy_number, max_prints, copy_label, printed_at }  (throws on refusal)
 */
export default function MarkedPagePrint({ rx, imageUrl, onOfficialPrint }) {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy]               = useState(false)
  const [error, setError]             = useState('')
  const [printInfo, setPrintInfo]     = useState(null)
  const [imgReady, setImgReady]       = useState(false)

  const used      = rx.print_count ?? 0
  const allowed   = rx.max_prints ?? 1
  const remaining = Math.max(allowed - used, 0)
  const expired   = rx.status === 'active' && rx.expires_at && new Date(rx.expires_at) < new Date()
  const blockedReason =
      !imageUrl                                  ? 'The marked page could not be loaded, so it cannot be printed right now.'
    : !['active', 'dispensed'].includes(rx.status) ? `This prescription is ${rx.status} and can no longer be printed.`
    : expired                                    ? 'This prescription has expired and can no longer be printed.'
    : remaining === 0                            ? `All ${allowed} official print${allowed === 1 ? '' : 's'} used. If your copy was damaged or lost, ask your doctor to authorize a reprint.`
    : null

  // Open the print dialog once the print copy's image has loaded.
  useEffect(() => {
    if (!printInfo || !imgReady) return
    const cleanup = () => {
      window.removeEventListener('afterprint', cleanup)
      setPrintInfo(null); setImgReady(false)
    }
    window.addEventListener('afterprint', cleanup)
    window.print()
  }, [printInfo, imgReady])

  async function confirmPrint() {
    setBusy(true); setError('')
    try {
      const info = await onOfficialPrint()
      setConfirmOpen(false)
      setImgReady(false)
      setPrintInfo(info)
    } catch (e) {
      setError(e.message || 'Could not print. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="no-print space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => { setError(''); setConfirmOpen(true) }} disabled={!!blockedReason}
          className="btn-primary-patient text-sm px-4 py-2 disabled:opacity-50 disabled:cursor-not-allowed">
          {blockedReason ? <Lock className="w-4 h-4"/> : <Printer className="w-4 h-4"/>}
          Print Official Copy
        </button>
        <span className="text-xs text-gray-500">
          {used} of {allowed} official print{allowed === 1 ? '' : 's'} used
          {rx.last_printed_at ? ` · last printed ${fmtStamp(rx.last_printed_at)}` : ''}
        </span>
      </div>
      {blockedReason && <p className="text-xs text-gray-500">{blockedReason}</p>}
      {error && !confirmOpen && <p className="text-xs text-red-600">{error}</p>}

      {printInfo && createPortal(
        <div className="rx-print-root">
          <div style={{ textAlign: 'center', fontFamily: 'Inter, sans-serif' }}>
            <img src={imageUrl} alt="Prescription marked by the pharmacist"
              onLoad={() => setImgReady(true)} onError={() => setImgReady(true)}
              style={{ maxWidth: '100%', maxHeight: '92vh', objectFit: 'contain' }}/>
            <p style={{ fontSize: 10, color: '#4b5563', marginTop: 6 }}>
              OFFICIAL COPY — Print {printInfo.copy_number} of {printInfo.max_prints} ({printInfo.copy_label}) · Pharmacist-marked page · Printed {fmtStamp(printInfo.printed_at)}
            </p>
          </div>
        </div>,
        document.body,
      )}

      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-600"/>
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-gray-900">Print official copy?</h3>
                <p className="text-sm text-gray-600 mt-1">
                  {remaining === 1
                    ? 'This pharmacist-marked page can be printed only once.'
                    : `You have ${remaining} of ${allowed} prints left.`}
                  {' '}Make sure your printer is connected and ready before you continue.
                </p>
                <p className="text-xs text-gray-500 mt-2">
                  The print is counted as soon as you continue, even if you cancel the print dialog.
                </p>
              </div>
              <button onClick={() => setConfirmOpen(false)} disabled={busy} aria-label="Close" className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-4 h-4"/>
              </button>
            </div>
            {error && <p className="text-sm text-red-600 mt-3">{error}</p>}
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setConfirmOpen(false)} disabled={busy} className="btn-outline text-sm">Cancel</button>
              <button type="button" onClick={confirmPrint} disabled={busy} className="btn-primary-patient text-sm px-4 py-2 disabled:opacity-50">
                <Printer className="w-4 h-4"/> {busy ? 'Recording...' : 'Print now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
