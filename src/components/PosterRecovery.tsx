import { useEffect, useRef, useState } from "react";
import { useApp } from "../store/AppStore";
import type { PosterChoice } from "./import/ImportPosterField";
import { clearPending, readPending, type PendingPoster } from "../smartImport/pendingPoster";
import { savePosterForEvent } from "../smartImport/posterSave";

interface Props {
  eventId: string;
  /** Set right after saving when the poster failed (shown even without a pending record). */
  justFailed?: boolean;
}

type Pending = PendingPoster & { file?: File };

// Shown on the event page when the event was saved but its poster wasn't:
// explains why and offers retry, another suggested poster, or an upload —
// all on the existing event (nothing is re-imported or recreated).
export default function PosterRecovery({ eventId, justFailed }: Props) {
  const { setEventPoster } = useApp();
  const [pending, setPending] = useState<Pending | null>(() => readPending(eventId));
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fileUrl, setFileUrl] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pending?.file) return;
    const u = URL.createObjectURL(pending.file);
    setFileUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [pending?.file]);

  if (hidden || (!pending && !justFailed)) return null;

  async function attempt(choice: PosterChoice, file?: File) {
    setBusy(true);
    setError("");
    const candidates = (pending?.candidates ?? []).map((url) => ({ url, source: "html" as const }));
    const res = await savePosterForEvent(eventId, choice, { candidates, file, setEventPoster });
    setBusy(false);
    if (res.ok) {
      setPending(null);
      setHidden(true);
      return;
    }
    setPending(readPending(eventId));
    setError(res.message);
  }

  function retry() {
    if (!pending) return;
    if (pending.choice.kind === "remote") void attempt(pending.choice, pending.file);
    else if (pending.file) void attempt({ kind: "file", file: pending.file }, pending.file);
    else fileRef.current?.click(); // the picked image is gone after a reload: pick it again
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) void attempt({ kind: "file", file: f });
  }

  function dismiss() {
    clearPending(eventId);
    setPending(null);
    setHidden(true);
  }

  const chosenUrl = pending?.choice.kind === "remote" ? pending.choice.url : "";
  const preview = fileUrl || chosenUrl;
  const message = error || pending?.message || "האירוע נשמר, אך הכרזה לא נשמרה.";
  const canRetry = Boolean(pending && (pending.choice.kind === "remote" || pending.file));

  return (
    <div className="card poster-recovery" role="region" aria-label="שמירת הכרזה">
      <div className="warn" role="alert" style={{ marginTop: 0 }}>
        <strong>האירוע נשמר, אך הכרזה לא נשמרה.</strong> {message !== "האירוע נשמר, אך הכרזה לא נשמרה." && message}
      </div>

      {preview && (
        <div className="poster-preview import-poster">
          <img src={preview} alt="הכרזה שנבחרה" referrerPolicy="no-referrer" />
        </div>
      )}

      {pending && pending.candidates.length > 0 && (
        <>
          <p className="muted" style={{ margin: "10px 0 6px" }}>
            או בחרו כרזה אחרת:
          </p>
          <div className="poster-thumbs" aria-label="כרזות חלופיות">
            {pending.candidates.map((url) => (
              <button
                key={url}
                type="button"
                className="poster-thumb"
                disabled={busy}
                onClick={() => void attempt({ kind: "remote", url })}
                aria-label="שמירת הכרזה החלופית"
              >
                <img src={url} alt="" referrerPolicy="no-referrer" loading="lazy" />
              </button>
            ))}
          </div>
        </>
      )}

      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPick} />
      <div className="btn-row" style={{ marginTop: 10 }}>
        {canRetry && (
          <button type="button" className="btn primary" disabled={busy} onClick={retry}>
            {busy ? "שומר…" : "ניסיון חוזר"}
          </button>
        )}
        <button type="button" className="btn ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
          🖼️ העלאת תמונה
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>
          ללא כרזה
        </button>
      </div>
    </div>
  );
}
