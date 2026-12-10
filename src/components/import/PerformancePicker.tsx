import type { Performance } from "../../../supabase/functions/_shared/smart-import/types";
import { formatLong } from "../../utils/dates";

interface Props {
  performances: Performance[];
  selected: Performance | null;
  onSelect: (p: Performance) => void;
}

const key = (p: Performance) => `${p.title ?? ""}|${p.date}|${p.time ?? ""}|${p.venue ?? ""}`;

// The page lists several performances: the user must pick the one they bought.
// Nothing is pre-selected on purpose.
export default function PerformancePicker({ performances, selected, onSelect }: Props) {
  return (
    <div className="perf-picker" role="radiogroup" aria-label="בחירת מועד">
      <div className="perf-picker-head">
        <strong>נמצאו מספר מועדים לאירוע</strong>
        <span className="muted"> · בחרו את המועד שלכם</span>
      </div>
      <div className="perf-list">
        {performances.map((p) => {
          const active = selected !== null && key(selected) === key(p);
          return (
            <button
              key={key(p)}
              type="button"
              role="radio"
              aria-checked={active}
              className={`perf-item${active ? " active" : ""}`}
              onClick={() => onSelect(p)}
            >
              {p.title && <span className="perf-title">{p.title}</span>}
              <span className="perf-date">
                {formatLong(p.date)}
                {p.time ? ` · ${p.time}` : ""}
              </span>
              {(p.venue || p.city) && (
                <span className="perf-venue">{[p.venue, p.city].filter(Boolean).join(", ")}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
