import { Printer } from "lucide-react";
import type { WalkInTicket } from "@/lib/validation/walk-in";

/**
 * The paper slip, on screen: the ticket number very large, with the
 * organisation, service and time — formatted to print on a small receipt
 * printer and to be copied by hand onto paper exactly as staff do today.
 */
export function WalkInSlip({ ticket, onAddAnother, onDone }: {
  ticket: WalkInTicket;
  onAddAnother: () => void;
  onDone: () => void;
}) {
  const joined = new Date(ticket.joined_at);
  const time = joined.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const date = joined.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  return <section aria-labelledby="slip-title" className="walk-in-slip-card">
    <div className="walk-in-slip">
      <p className="slip-business">{ticket.business_name}</p>
      <p className="slip-service">{ticket.service_name} · {ticket.queue_name}</p>
      <p className="slip-label" id="slip-title">Your number</p>
      <p className="slip-number">{ticket.display_number}</p>
      {ticket.customer_name && <p className="slip-name">{ticket.customer_name}</p>}
      <p className="slip-meta">{date} · {time}{ticket.people_ahead > 0 ? ` · ${ticket.people_ahead} ahead` : ""}</p>
      <p className="slip-note">Please take a seat and listen for your number.</p>
    </div>
    <div className="button-row slip-actions">
      <button type="button" className="button-secondary" onClick={() => window.print()}><Printer size={16} /> Print slip</button>
      <button type="button" className="button-secondary" onClick={onAddAnother}>Add another walk-in</button>
      <button type="button" className="button-primary" onClick={onDone}>Done</button>
    </div>
  </section>;
}
