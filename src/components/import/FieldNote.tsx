import { SOURCE_LABELS, type FieldStatus } from "../../smartImport/draft";

interface Props {
  status?: FieldStatus;
  /** One-tap fix for conflicts: apply an alternative value. */
  onPick?: (value: string) => void;
}

const LABEL: Record<FieldStatus["state"], string> = {
  detected: "זוהה",
  verify: "יש לוודא",
  missing: "לא נמצא",
  conflict: "נמצאו ערכים שונים",
};
const ICON: Record<FieldStatus["state"], string> = {
  detected: "✓",
  verify: "!",
  missing: "—",
  conflict: "⇄",
};

// Small per-field line on the review screen: detected / verify / missing /
// conflict, plus where the value came from. All text is rendered as text.
export default function FieldNote({ status, onPick }: Props) {
  if (!status) return null;
  const source = status.source ? ` · ${SOURCE_LABELS[status.source]}` : "";
  return (
    <div className={`field-note ${status.state}`}>
      <span className="field-note-icon" aria-hidden>
        {ICON[status.state]}
      </span>
      <span>
        {status.hint && status.state === "missing" ? status.hint : `${LABEL[status.state]}${source}`}
        {status.hint && status.state !== "missing" ? ` — ${status.hint}` : ""}
      </span>
      {status.alternatives && onPick && (
        <span className="field-note-alts">
          {status.alternatives.map((a) => (
            <button key={a} type="button" className="chip" onClick={() => onPick(a)}>
              {a}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
