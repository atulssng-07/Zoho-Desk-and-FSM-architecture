/** Shapes and small pieces shared by the service report wizard and review pages. */
import { useEffect, useRef, useState } from 'react';

export const EQUIPMENT_STATUSES = ['Fully Operational', 'Partially Operational', 'Temporarily Restored', 'Not Resolved', 'Further Visit Required', 'Awaiting Material', 'Awaiting Customer Approval'] as const;
export const PHOTO_CATEGORIES = [
  { key: 'Before', label: 'Before Service', hint: 'Equipment or problem before you start' },
  { key: 'After', label: 'After Service', hint: 'Final condition after the work' },
  { key: 'Equipment', label: 'Equipment / Installation', hint: 'Equipment, installation or serial number label' },
  // Older reports only (no longer offered for new photos)
  { key: 'During', label: 'During service', hint: '' },
  { key: 'Additional', label: 'Additional evidence', hint: '' },
] as const;
/** The three categories engineers add photos to. */
export const UPLOAD_PHOTO_CATEGORIES = PHOTO_CATEGORIES.slice(0, 3);

export type Material = { itemCode: string; itemName: string; description: string; qty: number; uom: string; serialNo: string; remarks: string };
export type CheckItem = { key: string; label: string; ok: boolean; note: string; exception?: boolean };
export type Photo = { id: number; category: string; caption: string; width: number | null; height: number | null; sizeBytes: number; uploadedAt: string };
export type Report = {
  id: number;
  reportNo: string;
  callId: number;
  ticketId: number | null;
  status: 'Draft' | 'Submitted' | 'Verified' | 'Rejected';
  revision: number;
  altContactName: string;
  altContactMobile: string;
  altContactDesignation: string;
  technicalNotes: string;
  problemObserved: string;
  initialInspection: string;
  diagnosis: string;
  workPerformed: string;
  rectification: string;
  testing: string;
  equipmentStatus: string;
  statusReason: string;
  pendingIssues: string;
  recommendations: string;
  followUpRequired: boolean;
  followUpNote: string;
  remarks: string;
  photoException: string;
  arrivalAt: string | null;
  workStartAt: string | null;
  workEndAt: string | null;
  checkoutAt: string | null;
  labourHours: number | null;
  travelMinutes: number | null;
  technicians: number;
  additionalWorkNote: string;
  rating: number | null;
  feedback: string;
  customerRemarks: string;
  issueResolved: boolean | null;
  equipmentWorking: boolean | null;
  anotherVisit: boolean | null;
  wouldRecommend: boolean | null;
  feedbackName: string;
  feedbackDesignation: string;
  customerNotAvailable: boolean;
  notAvailableReason: string;
  ackConfirmed: boolean;
  signatureRefused: boolean;
  refusalReason: string;
  submittedAt: string | null;
  verifiedAt: string | null;
  reviewRemarks: string;
  pdfError: string;
  engineerName: string | null;
  submittedByName: string | null;
  verifiedByName: string | null;
  photos: Photo[];
  materials: (Material & { id?: number })[];
  signatures: { signerType: 'Customer' | 'Engineer'; signerName: string; designation: string; signedAt: string }[];
  checklist: CheckItem[];
  ready: boolean;
  history: { id: number; action: string; remarks: string; at: string; by: string | null }[];
  revisions: { revisionNo: number; reason: string; at: string; by: string | null; previousData: Record<string, unknown> | null; updatedData: Record<string, unknown> | null }[];
  pdf: { id: number; fileName: string; sizeBytes: number; createdAt: string } | null;
  editable: boolean;
  canSubmit: boolean;
  canApprove: boolean;
};
export type Context = {
  call: { id: number; no: string; type: string; subject: string; description: string; priority: string; coverage: string; status: string; scheduledDate: string | null; slotStart: string | null; slotEnd: string | null };
  workOrder: { id: number; no: string; subject: string; description: string; createdAt: string; status: string; projectId?: string | null; projectName?: string | null; projectKey?: number | null } | null;
  customer: { name: string; code: string | null; gstin: string | null } | null;
  site: { name: string; code: string | null; address: string | null; city: string | null; state: string | null; pincode: string | null; zone: string } | null;
  contact: { name: string; mobile: string | null; email: string | null; designation: string } | null;
  category: string;
  subcategory: string;
  amc: { no: string; endDate: string } | null;
  assets: { code: string; category: string; brand: string | null; model: string | null; serial: string | null; location: string | null; warrantyEnd: string | null }[];
  team: { id: number; name: string; isLead: boolean }[];
  /** null when the user may not see charge figures (permission level). */
  charges: null | { coverage: string; chargeType: string; estimated: number | null; approved: number | null; approvalStatus: string; actual: number | null; taxRate: number; invoiceStatus: string; paymentStatus: string; kind: string };
};

export const STATUS_CLASS: Record<string, string> = { Draft: 'st-draft', Submitted: 'st-submitted', Verified: 'st-verified', Rejected: 'st-rejected' };

export const when = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** "2026-12-17T10:30" for <input type=datetime-local>, in this browser's time. */
export function toLocalInput(v: string | null) {
  if (!v) return '';
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function Charges({ c }: { c: NonNullable<Context['charges']> }) {
  const free = c.coverage !== 'Chargeable';
  return (
    <div className="sr-charges">
      <span className={`chip ${free ? 'chip-good' : 'chip-warn'}`}>{c.kind}</span>
      {!free && (
        <dl className="sr-dl">
          <dt>Charge type</dt>
          <dd>{c.chargeType}</dd>
          <dt>Estimated</dt>
          <dd>{inr(c.estimated)}</dd>
          <dt>Approved</dt>
          <dd>
            {inr(c.approved)} <span className="muted small">({c.approvalStatus})</span>
          </dd>
          <dt>Final charge</dt>
          <dd>
            {inr(c.actual ?? c.approved ?? c.estimated)} <span className="muted small">+ GST {c.taxRate}%</span>
          </dd>
        </dl>
      )}
      <p className="muted small">Charges come from the work order and can&apos;t be changed here. Extra work needing payment goes in &ldquo;Additional work&rdquo; for approval.</p>
    </div>
  );
}

export function Checklist({ items }: { items: CheckItem[] }) {
  return (
    <ul className="sr-check">
      {items.map((i) => (
        <li key={i.key} className={i.ok ? (i.exception ? 'exc' : 'ok') : 'no'}>
          <span aria-hidden="true">{i.ok ? (i.exception ? '!' : '✓') : '✗'}</span>
          <div>
            <strong>{i.label}</strong>
            {i.note && <div className="small muted">{i.note}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Finger / mouse signature pad. Gives back a PNG data URL (white background). */
export function SignaturePad({ onDone, disabled }: { onDone: (dataUrl: string) => void; disabled?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  useEffect(() => {
    const c = ref.current!;
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const g = c.getContext('2d')!;
    g.scale(ratio, ratio);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.lineWidth = 2.2;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#14213d';
  }, []);
  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const clear = () => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.restore();
    setEmpty(true);
  };
  return (
    <div className="sig-pad">
      <canvas
        ref={ref}
        aria-label="Sign here"
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          const g = ref.current!.getContext('2d')!;
          const [x, y] = pos(e);
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + 0.1, y + 0.1);
          g.stroke();
          setEmpty(false);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const g = ref.current!.getContext('2d')!;
          const [x, y] = pos(e);
          g.lineTo(x, y);
          g.stroke();
        }}
        onPointerUp={() => (drawing.current = false)}
        onPointerCancel={() => (drawing.current = false)}
      />
      <div className="sig-actions">
        <span className="muted small">Sign inside the box</span>
        <button type="button" className="btn btn-small btn-secondary" onClick={clear} disabled={disabled}>
          Clear
        </button>
        <button type="button" className="btn btn-small" disabled={disabled || empty} onClick={() => onDone(ref.current!.toDataURL('image/png'))}>
          Save signature
        </button>
      </div>
    </div>
  );
}

/** Shrinks a camera photo to at most 1600 px as JPEG (about 200–500 KB). PNG screenshots stay PNG if small. */
export async function compressPhoto(file: File): Promise<Blob> {
  if (file.type === 'image/png' && file.size < 1_500_000) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const max = 1600;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', 0.8));
}
