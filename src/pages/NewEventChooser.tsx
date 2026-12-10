import { Link, useNavigate } from "react-router-dom";

const GOLD = "currentColor";

function PenIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke={GOLD} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke={GOLD} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />
      <path d="M19 15.5v3M17.5 17h3" />
    </svg>
  );
}

function TextIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke={GOLD} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 12.5a7.5 7.5 0 0 1-11.2 6.5L4 20l1.1-4.4A7.5 7.5 0 1 1 20 12.5Z" />
      <path d="M9 10.5h6M9 13.5h4" />
    </svg>
  );
}

const OPTIONS = [
  { to: "/events/new/manual", title: "הוספה ידנית", desc: "הזנת פרטי האירוע באופן עצמאי", Icon: PenIcon },
  { to: "/events/new/import/url", title: "ייבוא חכם מקישור", desc: "הדבקת קישור לאירוע או לאתר הכרטיסים", Icon: LinkIcon },
  { to: "/events/new/import/text", title: "ייבוא חכם מטקסט", desc: "הדבקת אישור הזמנה, מייל או הודעת WhatsApp", Icon: TextIcon },
];

// Entry screen for the Add Event button: manual entry or Smart Import.
export default function NewEventChooser() {
  const navigate = useNavigate();
  return (
    <div className="page">
      <button className="back-link" onClick={() => navigate(-1)}>
        → חזרה
      </button>
      <h1 style={{ marginBottom: 6 }}>אירוע חדש</h1>
      <p className="muted" style={{ marginTop: 0, marginBottom: 18 }}>
        איך תרצו להוסיף את האירוע?
      </p>
      <div className="choice-list">
        {OPTIONS.map(({ to, title, desc, Icon }) => (
          <Link key={to} to={to} className="choice-card fade-in">
            <span className="choice-icon">
              <Icon />
            </span>
            <span className="choice-body">
              <span className="choice-title">{title}</span>
              <span className="choice-desc">{desc}</span>
            </span>
            <span className="choice-arrow" aria-hidden>
              ‹
            </span>
          </Link>
        ))}
      </div>
      <p className="muted center" style={{ marginTop: 16, fontSize: "0.8rem" }}>
        בייבוא החכם תמיד תוכלו לבדוק ולערוך את הפרטים לפני השמירה.
      </p>
    </div>
  );
}
