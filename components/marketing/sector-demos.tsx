"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BellRing,
  Building2,
  CalendarCheck,
  ClipboardCheck,
  GraduationCap,
  HeartPulse,
  Landmark,
  Volume2,
  Phone,
  Pause,
  Play,
  RotateCcw,
  Smartphone,
  Sparkles,
  Ticket,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import styles from "./sector-demos.module.css";

type BeatKind =
  | "problem"
  | "join-qr"
  | "join-assisted"
  | "wait"
  | "call"
  | "served"
  | "attendance"
  | "assignment";

type Beat = { kind: BeatKind; title: string; detail: string };

type Sector = {
  id: string;
  label: string;
  icon: LucideIcon;
  place: string;
  service: string;
  counter: string;
  ticket: string;
  assistedTicket: string;
  heroName: string;
  assistedName: string;
  ahead: string;
  endLine: string;
  cta: { href: string; label: string };
  note?: string;
  beats: Beat[];
};

const BEAT_MS = 3000;

function subscribeReducedMotion(callback: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

function getReducedMotionSnapshot() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const SECTORS: Sector[] = [
  {
    id: "bank",
    label: "Bank",
    icon: Landmark,
    place: "Branch hall",
    service: "Customer service",
    counter: "Counter 2",
    ticket: "A12",
    assistedTicket: "A13",
    heroName: "Phone customer",
    assistedName: "Pensioner",
    ahead: "2 ahead of you",
    endLine: "Every customer in order — including the ones without smartphones.",
    cta: { href: "/sign-up", label: "Bring TuRnMaRk to your branch" },
    beats: [
      { kind: "problem", title: "The old way", detail: "A crowded branch hall. Staff write numbers on paper while everyone standing guesses whose turn is next." },
      { kind: "join-qr", title: "Join from anywhere", detail: "A customer scans the queue QR outside the branch and gets ticket A12 on their phone. No standing in line." },
      { kind: "join-assisted", title: "No smartphone? No problem", detail: "Staff tap Add walk-in and hand a pensioner a paper slip: ticket A13. Same queue, same fair order." },
      { kind: "wait", title: "Wait where you like", detail: "A12 tracks the line live on their phone. A13 simply sits down with the paper slip. Nobody stands." },
      { kind: "call", title: "The call reaches everyone", detail: "Staff tap Call Next. The screen shows A12, the number is announced out loud, an SMS lands on the small phone, and the phone flashes so nobody misses it." },
      { kind: "served", title: "Served, and counted", detail: "A12 steps up to Counter 2. The visit lands in the day's real numbers: served count, waits and busy hours, all from live tickets." },
    ],
  },
  {
    id: "clinic",
    label: "Clinic",
    icon: HeartPulse,
    place: "Reception",
    service: "Consultation",
    counter: "Consulting room 1",
    ticket: "C07",
    assistedTicket: "C08",
    heroName: "Patient with a phone",
    assistedName: "Elderly patient",
    ahead: "3 ahead of you",
    endLine: "Patients rest. The queue moves itself.",
    cta: { href: "/sign-up", label: "Bring TuRnMaRk to your clinic" },
    note: "Reception and consultation queues only — TuRnMaRk never collects medical records.",
    beats: [
      { kind: "problem", title: "The old way", detail: "Patients crowd the reception desk, unsure when the nurse will call them or who is really next." },
      { kind: "join-qr", title: "Scan, then sit", detail: "A patient scans the QR at the entrance and takes a seat, ticket C07 live on their phone." },
      { kind: "join-assisted", title: "Added by hand, in the same queue", detail: "Reception adds an elderly patient with two taps and hands her a paper slip: ticket C08. She never touches a phone." },
      { kind: "wait", title: "Rest while you wait", detail: "Patients stay seated. The phone shows 3 ahead; the paper slip is enough for everyone else." },
      { kind: "call", title: "The call reaches everyone", detail: "The nurse taps Call Next. The screen shows C07, the number is announced, an SMS lands on the small phone, and the phone flashes." },
      { kind: "served", title: "Seen, and counted", detail: "C07 goes in. Reception closes the day knowing who waited, who was served, and where the queue slowed down." },
    ],
  },
  {
    id: "school",
    label: "School",
    icon: GraduationCap,
    place: "Student affairs",
    service: "Student services",
    counter: "Desk 1",
    ticket: "S04",
    assistedTicket: "S05",
    heroName: "Student with a phone",
    assistedName: "Student without a phone",
    ahead: "1 ahead of you",
    endLine: "Attendance, assignments and queues — one system.",
    cta: { href: "/solutions/education", label: "Explore TuRnMaRk for education" },
    note: "In daily use by lecturers at OOU — 1,172 attendance check-ins recorded so far.",
    beats: [
      { kind: "problem", title: "The old way", detail: "A paper register for class, a handwritten list at student affairs, and no way to tell who was really there." },
      { kind: "join-qr", title: "Scan at student affairs", detail: "A student scans the QR and holds ticket S04 live on their phone instead of standing at the desk." },
      { kind: "join-assisted", title: "Added at the desk", detail: "Front-desk staff add a student whose phone is dead: paper slip S05, same queue, same order." },
      { kind: "call", title: "The call reaches everyone", detail: "Staff tap Call Next. The screen shows S04, the number is announced, an SMS lands, and the phone flashes." },
      { kind: "served", title: "Served, and counted", detail: "S04 steps to Desk 1. The visit joins the same record as everything else the school runs on TuRnMaRk." },
      { kind: "attendance", title: "Same class, same system", detail: "In the lecture hall, the lecturer opens a session and students check in against the class roster. No paper register, no signing for a friend." },
      { kind: "assignment", title: "And after class", detail: "The lecturer posts the week's assignment to the very same class list. One login for the queue, the register and the homework." },
    ],
  },
  {
    id: "government",
    label: "Government",
    icon: Building2,
    place: "Registry hall",
    service: "Certificates",
    counter: "Counter 4",
    ticket: "G21",
    assistedTicket: "G22",
    heroName: "Applicant with a phone",
    assistedName: "Applicant at the desk",
    ahead: "4 ahead of you",
    endLine: "No tout, no connection — just your number.",
    cta: { href: "/sign-up", label: "Bring TuRnMaRk to your office" },
    beats: [
      { kind: "problem", title: "The old way", detail: "A paper list, a crowded hall, and touts promising to help people jump a line nobody can see." },
      { kind: "join-assisted", title: "The desk door, first", detail: "Staff add an applicant by hand and hand over a paper slip: ticket G22. No phone, no account, no wahala — just a number that cannot be sold." },
      { kind: "join-qr", title: "Or join by phone", detail: "An applicant with a smartphone scans the QR and holds ticket G21, watching the line move in real time." },
      { kind: "wait", title: "A line everyone can see", detail: "Both tickets sit in one public order. When the order is visible, nobody needs a connection to get served." },
      { kind: "call", title: "The call reaches everyone", detail: "Staff tap Call Next. The screen shows G21, the number is announced out loud, an SMS lands on the small phone, and the phone flashes." },
      { kind: "served", title: "Served, and counted", detail: "G21 steps to Counter 4. Every visit is on record: who was served, in what order, after how long a wait." },
    ],
  },
  {
    id: "events",
    label: "Events",
    icon: Sparkles,
    place: "Venue entrance",
    service: "Guest check-in",
    counter: "Gate A",
    ticket: "E05",
    assistedTicket: "E06",
    heroName: "Guest with a phone",
    assistedName: "Walk-in guest",
    ahead: "2 ahead of you",
    endLine: "Doors open on time.",
    cta: { href: "/sign-up", label: "Bring TuRnMaRk to your event" },
    beats: [
      { kind: "problem", title: "The old way", detail: "Doors open in ten minutes and the check-in line is already stretching around the block." },
      { kind: "join-qr", title: "Scan and go", detail: "A guest scans at the door and holds ticket E05 on their phone. No forms at the gate." },
      { kind: "join-assisted", title: "Phone dead? Still in", detail: "Door staff add a walk-in guest in two taps: paper slip E06, same fast-moving order." },
      { kind: "wait", title: "The line keeps moving", detail: "Guests watch their place live instead of shuffling forward one step at a time." },
      { kind: "call", title: "The call reaches everyone", detail: "Staff tap Call Next. The screen shows E05, the number is announced, an SMS lands, and the phone flashes — heard and felt over the music." },
      { kind: "served", title: "In, and counted", detail: "E05 walks through Gate A. Organisers see entries per gate as they happen, not after the event." },
    ],
  },
  {
    id: "business",
    label: "Business",
    icon: CalendarCheck,
    place: "Front desk",
    service: "Appointments & walk-ins",
    counter: "Chair 2",
    ticket: "B03",
    assistedTicket: "B04",
    heroName: "Booked customer",
    assistedName: "Walk-in customer",
    ahead: "Next up",
    endLine: "Booked or walking in — one flow.",
    cta: { href: "/sign-up", label: "Bring TuRnMaRk to your business" },
    beats: [
      { kind: "problem", title: "The old way", detail: "Bookings live in a notebook, walk-ins crowd the door, and there is no fair way to mix the two." },
      { kind: "join-qr", title: "One queue for both", detail: "A booked customer checks in from her phone; a walk-in scans the QR. Both land in one fair queue, ticket B03 first." },
      { kind: "join-assisted", title: "Added at the desk", detail: "The front desk adds a walk-in without a smartphone: paper slip B04, a real place in the same line." },
      { kind: "wait", title: "Everyone sees the order", detail: "Booked B03 is next; B04 waits with a real place in line instead of a guess at the door." },
      { kind: "call", title: "The call reaches everyone", detail: "Staff tap Call Next. The screen shows B03, the number is announced, an SMS lands on the small phone, and the phone flashes." },
      { kind: "served", title: "Served, and counted", detail: "B03 sits down at Chair 2. The day view shows bookings and walk-ins served side by side." },
    ],
  },
];

function Person({ tone, hero = false, seated = false, label }: { tone: number; hero?: boolean; seated?: boolean; label: string }) {
  return (
    <span className={`${styles.person} ${styles[`tone${tone}`]} ${hero ? styles.personHero : ""} ${seated ? styles.personSeated : ""}`} role="img" aria-label={label}>
      <span className={styles.personHead} />
      <span className={styles.personBody} />
    </span>
  );
}

function QrGlyph() {
  return (
    <span className={styles.qrGlyph} aria-hidden="true">
      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((cell) => (
        <i key={cell} className={cell % 3 === 0 || cell % 4 === 1 ? styles.qrOn : undefined} />
      ))}
    </span>
  );
}

export function SectorDemos() {
  const [sectorId, setSectorId] = useState(SECTORS[0].id);
  const [beatIndex, setBeatIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, getReducedMotionSnapshot, () => false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const sector = SECTORS.find((item) => item.id === sectorId) ?? SECTORS[0];
  const beat = sector.beats[Math.min(beatIndex, sector.beats.length - 1)];
  const autoplay = playing && !reducedMotion;

  useEffect(() => {
    if (!autoplay) return;
    const timer = window.setInterval(() => {
      setBeatIndex((current) => (current + 1) % sector.beats.length);
    }, BEAT_MS);
    return () => window.clearInterval(timer);
  }, [autoplay, sector]);

  const selectSector = (id: string) => {
    setSectorId(id);
    setBeatIndex(0);
  };

  const onTabKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const next = (index + direction + SECTORS.length) % SECTORS.length;
    selectSector(SECTORS[next].id);
    tabRefs.current[next]?.focus();
  };

  const inQueue = beat.kind !== "problem";
  const seated = beat.kind === "wait" || beat.kind === "call" || beat.kind === "served";
  const serving = beat.kind === "call" || beat.kind === "served";

  return (
    <section className={styles.demoSection} id="sector-demos" aria-labelledby="sector-demos-title">
      <div className={styles.demoHeading}>
        <p>SEE IT IN YOUR WORLD</p>
        <h2 id="sector-demos-title">Pick your world. Watch the wait disappear.</h2>
        <span>Every demo below is the real TuRnMaRk flow, step for step: join, wait freely, get called four ways, and get counted. Choose a sector and press play.</span>
      </div>

      <div className={styles.tabList} role="tablist" aria-label="Choose a sector to see how TuRnMaRk works there">
        {SECTORS.map((item, index) => {
          const Icon = item.icon;
          const active = item.id === sector.id;
          return (
            <button
              key={item.id}
              ref={(node) => { tabRefs.current[index] = node; }}
              type="button"
              role="tab"
              id={`sector-tab-${item.id}`}
              aria-selected={active}
              aria-controls="sector-demo-panel"
              tabIndex={active ? 0 : -1}
              className={`${styles.tab} ${active ? styles.tabActive : ""}`}
              onClick={() => selectSector(item.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <Icon size={17} aria-hidden="true" /> {item.label}
            </button>
          );
        })}
      </div>

      <div
        className={styles.stage}
        role="tabpanel"
        id="sector-demo-panel"
        aria-labelledby={`sector-tab-${sector.id}`}
        key={sector.id}
      >
        <div className={styles.room}>
          <div className={styles.displayScreen}>
            <span>{serving ? "NOW SERVING" : sector.place.toUpperCase()}</span>
            {serving ? (
              <strong className="tm-flip" key={`${sector.id}-${beat.kind}`}>{sector.ticket}</strong>
            ) : (
              <strong className={styles.displayWelcome}>{sector.service}</strong>
            )}
            <small>{serving ? sector.counter : "One queue, in the open"}</small>
          </div>

          {beat.kind === "attendance" ? (
            <div className={styles.attendanceScene}>
              <p className={styles.sceneLabel}><ClipboardCheck size={15} aria-hidden="true" /> Class session is open</p>
              <div className={styles.checkinFeed}>
                {["Adaeze O.", "Tunde B.", "Funke A.", "Ibrahim S.", "Ngozi E."].map((name, index) => (
                  <span key={name} className="tm-feed-in" style={{ "--tm-delay": `${index * 0.35}s` } as React.CSSProperties}>
                    <Users size={13} aria-hidden="true" /> {name} <em>checked in</em>
                  </span>
                ))}
              </div>
              <p className={styles.sceneFoot}>Roster-validated — only students on the class list can check in.</p>
            </div>
          ) : beat.kind === "assignment" ? (
            <div className={styles.assignmentScene}>
              <p className={styles.sceneLabel}><ClipboardCheck size={15} aria-hidden="true" /> Posted to the same class</p>
              <div className={styles.assignmentCard}>
                <strong>Week 4 assignment</strong>
                <span>Set by the lecturer, delivered to the class list from today&apos;s session.</span>
                <em>Students notified in TuRnMaRk</em>
              </div>
            </div>
          ) : (
            <>
              <div className={`${styles.peopleRow} ${seated ? styles.peopleSeated : ""}`}>
                <Person tone={1} label="Waiting person" seated={seated} />
                <Person tone={2} hero label={sector.heroName} seated={seated} />
                <Person tone={3} label={sector.assistedName} seated={seated} />
                <Person tone={4} label="Waiting person" seated={seated} />
                <Person tone={5} label="Waiting person" seated={seated} />
              </div>
              {beat.kind === "problem" ? (
                <p className={styles.confusion}><span aria-hidden="true">?</span> “Who is next?”</p>
              ) : null}
              {serving ? (
                <p className={styles.atCounter}><Ticket size={15} aria-hidden="true" /> {sector.ticket} at {sector.counter}</p>
              ) : null}
            </>
          )}
        </div>

        <div className={styles.focusCard} aria-live="off">
          {beat.kind === "problem" ? (
            <div className={styles.paperList} key="problem">
              <p><ClipboardCheck size={15} aria-hidden="true" /> The paper list</p>
              <ul>
                <li>1 — written by hand</li>
                <li>2 — name half-spelled</li>
                <li>3 — skipped?</li>
                <li>4 — still standing…</li>
              </ul>
              <span>Nobody can see the order but the person holding the pen.</span>
            </div>
          ) : null}

          {beat.kind === "join-qr" ? (
            <div className={styles.joinScene} key="join-qr">
              <div className={styles.qrCard}>
                <QrGlyph />
                <span>Scan to join<br />{sector.service}</span>
              </div>
              <div className={styles.phone}>
                <span className={styles.phoneLabel}>YOUR TICKET</span>
                <strong>{sector.ticket}</strong>
                <small>{sector.place} · {sector.service}</small>
                <em className={styles.liveDot}>Live position</em>
              </div>
            </div>
          ) : null}

          {beat.kind === "join-assisted" ? (
            <div className={styles.joinScene} key="join-assisted">
              <div className={styles.consoleCard}>
                <p><UserPlus size={15} aria-hidden="true" /> Staff console</p>
                <span className={styles.consoleButton}>Add walk-in</span>
                <small>Name optional. No phone needed.</small>
              </div>
              <div className={styles.paperSlip}>
                <span>PAPER SLIP</span>
                <strong>{sector.assistedTicket}</strong>
                <small>Keep this slip. Listen for your number.</small>
              </div>
            </div>
          ) : null}

          {beat.kind === "wait" ? (
            <div className={styles.waitScene} key="wait">
              <div className={styles.phone}>
                <span className={styles.phoneLabel}>YOUR TICKET</span>
                <strong>{sector.ticket}</strong>
                <small>{sector.ahead}</small>
                <span className={styles.waitBar}><i /></span>
                <em className={styles.liveDot}>We will call you</em>
              </div>
              <p className={styles.waitNote}>The phone ticket counts down live. The paper slip, {sector.assistedTicket}, holds the same place in the same queue.</p>
            </div>
          ) : null}

          {beat.kind === "call" ? (
            <div className={styles.callScene} key="call">
              <div className={styles.consoleCard}>
                <p><Volume2 size={15} aria-hidden="true" /> Staff console</p>
                <span className={`${styles.consoleButton} ${styles.consoleButtonPressed}`}>Call Next</span>
                <small>One tap calls {sector.ticket} four ways:</small>
              </div>
              <ul className={styles.callChannels}>
                <li className="tm-feed-in" style={{ "--tm-delay": "0s" } as React.CSSProperties}><BellRing size={14} aria-hidden="true" /> Screen shows {sector.ticket}</li>
                <li className="tm-feed-in" style={{ "--tm-delay": "0.3s" } as React.CSSProperties}><Volume2 size={14} aria-hidden="true" /> “Now serving {sector.ticket}”</li>
                <li className="tm-feed-in" style={{ "--tm-delay": "0.6s" } as React.CSSProperties}><Phone size={14} aria-hidden="true" /> SMS: “Your turn — {sector.ticket}, {sector.counter}”</li>
                <li className="tm-feed-in" style={{ "--tm-delay": "0.9s" } as React.CSSProperties}><BellRing size={14} aria-hidden="true" /> The small phone flashes <span className={styles.flashPhone} aria-hidden="true"><Smartphone size={14} /></span></li>
              </ul>
            </div>
          ) : null}

          {beat.kind === "served" ? (
            <div className={styles.servedScene} key="served">
              <p className={styles.sceneLabel}><Ticket size={15} aria-hidden="true" /> Today at {sector.place.toLowerCase()}</p>
              <div className={styles.dashboardGrid}>
                <span><strong>Now serving</strong>{sector.ticket}</span>
                <span><strong>Waiting</strong>{inQueue ? "In order" : "—"}</span>
                <span><strong>Served</strong>Counted live</span>
                <span><strong>Waits</strong>From real tickets</span>
              </div>
              <div className={styles.bars} aria-hidden="true"><i /><i /><i /><i /><i /></div>
              <span className={styles.sceneFoot}>No invented numbers — the board above is this demo scene. In a live workspace these are your real tickets.</span>
            </div>
          ) : null}

          {beat.kind === "attendance" ? (
            <div className={styles.focusText} key="attendance">
              <p><GraduationCap size={15} aria-hidden="true" /> One system</p>
              <span>The same workspace that ran the student-affairs queue runs this class register — same students, same login.</span>
            </div>
          ) : null}

          {beat.kind === "assignment" ? (
            <div className={styles.focusText} key="assignment">
              <p><ClipboardCheck size={15} aria-hidden="true" /> No new list to build</p>
              <span>The assignment goes to the class list the attendance just used. Nothing is re-typed, nobody is left out.</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className={styles.beatCaption}>
        <p className={styles.beatTitle}>{beat.title}</p>
        <p className={styles.beatDetail}>{beat.detail}</p>
      </div>

      <div className={styles.controls}>
        <div className={styles.stepDots} role="group" aria-label="Demo steps">
          {sector.beats.map((item, index) => (
            <button
              key={item.kind + item.title}
              type="button"
              className={`${styles.stepDot} ${index === beatIndex ? styles.stepDotActive : ""}`}
              aria-pressed={index === beatIndex}
              aria-label={`Step ${index + 1}: ${item.title}`}
              onClick={() => setBeatIndex(index)}
            >
              {index + 1}
            </button>
          ))}
        </div>
        <div className={styles.playControls}>
          <button type="button" className={styles.controlButton} onClick={() => setBeatIndex(0)} aria-label="Restart demo">
            <RotateCcw size={15} aria-hidden="true" /> Restart
          </button>
          <button
            type="button"
            className={styles.controlButton}
            onClick={() => setPlaying((value) => !value)}
            aria-label={playing ? "Pause demo" : "Play demo"}
          >
            {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />} {playing ? "Pause" : "Play"}
          </button>
        </div>
      </div>

      <div className={styles.endLine}>
        <p>{sector.endLine}</p>
        <Link href={sector.cta.href} className={styles.demoCta}>{sector.cta.label} <ArrowRight size={16} aria-hidden="true" /></Link>
        {sector.note ? <span className={styles.sectorNote}>{sector.note}</span> : null}
      </div>
    </section>
  );
}
