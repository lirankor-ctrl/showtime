import { Link } from "react-router-dom";
import type { ShowEvent } from "../../types";
import { formatShort } from "../../utils/dates";

interface Props {
  matches: ShowEvent[];
  busy?: boolean;
  onContinue: () => void;
  onCancel: () => void;
}

// Shown before saving an imported event that looks like one the user already
// has. Nothing is overwritten: the user reviews, cancels, or explicitly saves.
export default function DuplicateWarning({ matches, busy, onContinue, onCancel }: Props) {
  return (
    <div className="card dup-warning" role="alertdialog" aria-labelledby="dup-title">
      <h2 id="dup-title" className="section-title" style={{ marginTop: 0 }}>
        ייתכן שהאירוע הזה כבר קיים אצלך
      </h2>
      <ul className="dup-list">
        {matches.map((e) => (
          <li key={e.id}>
            <strong>{e.title}</strong>
            <span className="muted">
              {" "}
              · {formatShort(e.date)}
              {e.time ? ` · ${e.time}` : ""}
              {e.venue ? ` · ${e.venue}` : ""}
            </span>
            <div>
              <Link to={`/events/${e.id}`} className="dup-link">
                פתיחת האירוע הקיים (הייבוא הנוכחי לא יישמר)
              </Link>
            </div>
          </li>
        ))}
      </ul>
      <div className="btn-row">
        <button type="button" className="btn ghost" style={{ flex: 1 }} onClick={onCancel} disabled={busy}>
          ביטול
        </button>
        <button type="button" className="btn primary" style={{ flex: 1 }} onClick={onContinue} disabled={busy}>
          שמירה בכל זאת
        </button>
      </div>
    </div>
  );
}
