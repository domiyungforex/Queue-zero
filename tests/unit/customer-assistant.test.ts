import { describe, expect, it } from "vitest";
import {
  buildCustomerAnswer,
  estimateWaitSeconds,
  extractDisplayNumber,
  formatEstimatedWait,
  parseCustomerMessageHeuristically,
  type CustomerTicketContext,
} from "@/lib/customer/assistant";

const patientVocab = { singular: "patient", plural: "patients" };

const baseContext: CustomerTicketContext = {
  displayNumber: "A012",
  status: "waiting",
  queueStatus: "open",
  queueName: "Outpatient Queue",
  businessName: "City Clinic",
  peopleAhead: 4,
  peopleBehind: 2,
  nowServing: "A008",
  avgServiceSecondsToday: 170,
  servedTodayCount: 12,
};

describe("parseCustomerMessageHeuristically — phrasings per intent", () => {
  it("classifies position questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("Where am I on the line?")).toBe("my_position");
    expect(parseCustomerMessageHeuristically("What is my position in the queue?")).toBe("my_position");
    expect(parseCustomerMessageHeuristically("Where I dey for line?")).toBe("my_position");
  });

  it("classifies people-ahead questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("How many people are before me?")).toBe("people_ahead");
    expect(parseCustomerMessageHeuristically("How many people dey before me?")).toBe("people_ahead");
    expect(parseCustomerMessageHeuristically("how many dey ahead of me")).toBe("people_ahead");
  });

  it("classifies people-behind questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("How many people are after me?")).toBe("people_behind");
    expect(parseCustomerMessageHeuristically("How many people dey behind me?")).toBe("people_behind");
    expect(parseCustomerMessageHeuristically("how many dey my back")).toBe("people_behind");
  });

  it("classifies estimated-wait questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("How many minutes before my turn?")).toBe("estimated_wait");
    expect(parseCustomerMessageHeuristically("How long will I wait?")).toBe("estimated_wait");
    expect(parseCustomerMessageHeuristically("How many minutes e go take before e reach me?")).toBe("estimated_wait");
    expect(parseCustomerMessageHeuristically("When will my turn come?")).toBe("estimated_wait");
  });

  it("classifies ticket-number questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("What is my ticket number?")).toBe("my_ticket_number");
    expect(parseCustomerMessageHeuristically("Wetin be my number?")).toBe("my_ticket_number");
  });

  it("classifies now-serving questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("Who is being served now?")).toBe("now_serving");
    expect(parseCustomerMessageHeuristically("Who dem dey serve now?")).toBe("now_serving");
  });

  it("classifies which-counter questions", () => {
    expect(parseCustomerMessageHeuristically("Which counter will call me?")).toBe("which_counter");
    expect(parseCustomerMessageHeuristically("What counter should I go to?")).toBe("which_counter");
  });

  it("classifies queue-status questions, including pidgin", () => {
    expect(parseCustomerMessageHeuristically("Is the queue still open?")).toBe("queue_status");
    expect(parseCustomerMessageHeuristically("Queue don close?")).toBe("queue_status");
  });

  it("classifies questions about someone else for refusal", () => {
    expect(parseCustomerMessageHeuristically("Where is my friend in the line?")).toBe("other_person");
    expect(parseCustomerMessageHeuristically("How many people are before my wife?")).toBe("other_person");
    expect(parseCustomerMessageHeuristically("What is her ticket number?")).toBe("other_person");
  });

  it("leaves unrelated messages unknown", () => {
    expect(parseCustomerMessageHeuristically("Thank you very much")).toBe("unknown");
    expect(parseCustomerMessageHeuristically("Where is the toilet?")).toBe("unknown");
  });
});

describe("estimateWaitSeconds — honest maths", () => {
  it("multiplies people ahead by today's average service time", () => {
    expect(
      estimateWaitSeconds({ peopleAhead: 5, avgServiceSecondsToday: 170, servedTodayCount: 12 }),
    ).toBe(850);
    expect(
      estimateWaitSeconds({ peopleAhead: 0, avgServiceSecondsToday: 170, servedTodayCount: 12 }),
    ).toBe(0);
  });

  it("returns null when there is not enough service data yet", () => {
    expect(
      estimateWaitSeconds({ peopleAhead: 5, avgServiceSecondsToday: 170, servedTodayCount: 2 }),
    ).toBeNull();
    expect(
      estimateWaitSeconds({ peopleAhead: 5, avgServiceSecondsToday: null, servedTodayCount: 12 }),
    ).toBeNull();
    expect(
      estimateWaitSeconds({ peopleAhead: null, avgServiceSecondsToday: 170, servedTodayCount: 12 }),
    ).toBeNull();
  });
});

describe("formatEstimatedWait — sensible rounding", () => {
  it("formats ranges without false precision", () => {
    expect(formatEstimatedWait(850)).toBe("about 10–15 minutes");
    expect(formatEstimatedWait(600)).toBe("about 10 minutes");
    expect(formatEstimatedWait(45)).toBe("less than a minute");
    expect(formatEstimatedWait(100)).toBe("about a minute or two");
    expect(formatEstimatedWait(240)).toBe("about 4 minutes");
  });
});

describe("buildCustomerAnswer — scoping and counts only", () => {
  it("answers position from the asker's own context", () => {
    const answer = buildCustomerAnswer("my_position", baseContext, patientVocab);
    expect(answer).toContain("number 5 in line");
    expect(answer).toContain("4 patients");
    expect(answer).toContain("A012");
  });

  it("people ahead/behind return counts only — no other ticket numbers or names", () => {
    const ahead = buildCustomerAnswer("people_ahead", baseContext, patientVocab);
    expect(ahead).toContain("4 patients ahead of you");
    expect(ahead).not.toContain("A008");
    const behind = buildCustomerAnswer("people_behind", baseContext, patientVocab);
    expect(behind).toContain("2 patients behind you");
    expect(behind).not.toContain("A008");
  });

  it("declines questions about someone else and offers the asker's own info", () => {
    const answer = buildCustomerAnswer("other_person", baseContext, patientVocab);
    expect(answer).toContain("only share details about your own ticket");
    expect(answer).toContain("A012");
    expect(answer).not.toContain("A008");
  });

  it("answers now-serving with the publicly displayed number", () => {
    const answer = buildCustomerAnswer("now_serving", baseContext, patientVocab);
    expect(answer).toContain("A008 is being served");
  });

  it("says it is the asker's turn when they are the one serving", () => {
    const answer = buildCustomerAnswer(
      "now_serving",
      { ...baseContext, status: "serving", peopleAhead: null, peopleBehind: null },
      patientVocab,
    );
    expect(answer).toContain("That is you");
  });

  it("gives a grounded estimate when enough service data exists", () => {
    const answer = buildCustomerAnswer("estimated_wait", baseContext, patientVocab);
    // 4 ahead × 170s ≈ 11.3 min → "about 10–15 minutes"
    expect(answer).toContain("about 10–15 minutes");
  });

  it("answers honestly instead of inventing a number when data is thin", () => {
    const answer = buildCustomerAnswer(
      "estimated_wait",
      { ...baseContext, servedTodayCount: 1 },
      patientVocab,
    );
    expect(answer).toContain("can't estimate your wait yet");
    expect(answer).toContain("number 5 in line");
    expect(answer).not.toMatch(/\d+ minutes/);
  });

  it("answers the counter question without inventing a counter", () => {
    const answer = buildCustomerAnswer("which_counter", baseContext, patientVocab);
    expect(answer).toContain("no fixed counter");
    expect(answer).toContain("A012");
  });

  it("falls back helpfully for unrecognised questions", () => {
    const answer = buildCustomerAnswer("unknown", baseContext, patientVocab);
    expect(answer).toContain("Where am I in line?");
    expect(answer).toContain("How long will I wait?");
  });
});

describe("extractDisplayNumber", () => {
  it("finds ticket numbers in free text", () => {
    expect(extractDisplayNumber("what about ticket a009?")).toBe("A009");
    expect(extractDisplayNumber("no number here")).toBeNull();
  });
});
