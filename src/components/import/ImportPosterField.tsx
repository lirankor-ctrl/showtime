import { useEffect, useRef, useState } from "react";
import type { PosterCandidate } from "../../../supabase/functions/_shared/smart-import/types";

export type PosterChoice = { kind: "remote"; url: string } | { kind: "file"; file: File };

interface Props {
  candidates: PosterCandidate[];
  value: PosterChoice | null;
  onChange: (v: PosterChoice | null) => void;
  /** A broken preview was replaced automatically (not the user's own pick). */
  onAutoReplace?: (v: PosterChoice | null) => void;
  disabled?: boolean;
}

// Poster picker for an imported (not yet saved) event. Suggested posters are
// previewed straight from their public URL — nothing is downloaded or stored
// until the user approves and saves the event.
export default function ImportPosterField({ candidates, value, onChange, onAutoReplace, disabled }: Props) {
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const [fileUrl, setFileUrl] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const usable = candidates.filter((c) => !broken.has(c.url));

  useEffect(() => {
    if (value?.kind !== "file") {
      setFileUrl("");
      return;
    }
    const u = URL.createObjectURL(value.file);
    setFileUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [value]);

  function markBroken(url: string) {
    setBroken((b) => new Set(b).add(url));
    // A suggested poster that can't load is dropped; fall to the next one.
    if (value?.kind === "remote" && value.url === url) {
      const next = usable.find((c) => c.url !== url);
      (onAutoReplace ?? onChange)(next ? { kind: "remote", url: next.url } : null);
    }
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) onChange({ kind: "file", file: f });
  }

  const previewSrc = value?.kind === "remote" ? value.url : fileUrl;

  return (
    <div>
      {previewSrc ? (
        <div className="poster-preview import-poster">
          <img
            src={previewSrc}
            alt="תצוגה מקדימה של הכרזה"
            referrerPolicy="no-referrer"
            onError={() => value?.kind === "remote" && markBroken(value.url)}
          />
        </div>
      ) : (
        <div className="poster-empty">
          {usable.length ? "ללא כרזה" : "לא נמצאה כרזה מתאימה"}
        </div>
      )}

      {usable.length > 1 && (
        <div className="poster-thumbs" aria-label="כרזות מוצעות">
          {usable.map((c) => (
            <button
              key={c.url}
              type="button"
              disabled={disabled}
              className={`poster-thumb${value?.kind === "remote" && value.url === c.url ? " active" : ""}`}
              onClick={() => onChange({ kind: "remote", url: c.url })}
              aria-label="בחירת כרזה מוצעת"
            >
              <img src={c.url} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => markBroken(c.url)} />
            </button>
          ))}
        </div>
      )}

      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPick} />
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button
          type="button"
          className="btn ghost"
          style={{ flex: 1 }}
          disabled={disabled}
          onClick={() => fileRef.current?.click()}
        >
          🖼️ העלאת תמונה אחרת
        </button>
        {value ? (
          <button type="button" className="btn danger" disabled={disabled} onClick={() => onChange(null)}>
            הסרה
          </button>
        ) : (
          usable.length > 0 && (
            <button
              type="button"
              className="btn ghost"
              disabled={disabled}
              onClick={() => onChange({ kind: "remote", url: usable[0].url })}
            >
              שימוש בכרזה המוצעת
            </button>
          )
        )}
      </div>
    </div>
  );
}
