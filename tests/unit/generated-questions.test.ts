import { describe, expect, it } from "vitest";
import type { AiGeneratedAssignmentDraft } from "@/lib/ai/anthropic";
import {
  draftMarkingInstructions,
  mapGeneratedDraftToQuestionDrafts,
  mergeGeneratedQuestionDrafts,
} from "@/lib/academic/generated-questions";

const draft: AiGeneratedAssignmentDraft = {
  title: "Newtonian Mechanics Homework",
  markingInstructions: "Award full marks for correct SI units.",
  questions: [
    {
      questionType: "MCQ",
      prompt: "What is the SI unit of force?",
      options: ["Newton", "Joule", "Watt"],
      marks: 5,
      formulaLatex: "",
      acceptedAnswers: ["Newton"],
      modelAnswer: "Newton",
      markingGuide: "Award 5 marks for Newton only.",
    },
    {
      questionType: "MATH",
      prompt: "Find the force when m = 2 kg and a = 3 m/s^2.",
      options: [],
      marks: 10,
      formulaLatex: "F = ma",
      acceptedAnswers: ["6", "6 N"],
      modelAnswer: "F = 2 x 3 = 6 N",
      markingGuide: "",
    },
    {
      questionType: "SHORT_ANSWER",
      prompt: "   ",
      options: [],
      marks: 10,
      formulaLatex: "",
      acceptedAnswers: [],
      modelAnswer: "",
      markingGuide: "",
    },
  ],
};

describe("mapGeneratedDraftToQuestionDrafts", () => {
  it("maps AI questions into editable wizard drafts and drops blank prompts", () => {
    const drafts = mapGeneratedDraftToQuestionDrafts(draft);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({
      questionType: "MCQ",
      prompt: "What is the SI unit of force?",
      optionsText: "Newton\nJoule\nWatt",
      acceptedAnswersText: "Newton",
      marks: 5,
    });
    // The per-question marking guide is preserved with the lecturer-only model answer.
    expect(drafts[0]?.modelAnswer).toContain("Newton");
    expect(drafts[0]?.modelAnswer).toContain("Marking guide: Award 5 marks for Newton only.");
    expect(drafts[1]).toMatchObject({
      questionType: "MATH",
      formulaLatex: "F = ma",
      acceptedAnswersText: "6, 6 N",
      modelAnswer: "F = 2 x 3 = 6 N",
    });
  });
});

describe("draftMarkingInstructions", () => {
  it("prefers the AI-drafted assignment-level instructions", () => {
    expect(draftMarkingInstructions(draft)).toBe("Award full marks for correct SI units.");
  });

  it("synthesises a reviewable draft from per-question guides when the AI returns none", () => {
    const text = draftMarkingInstructions({ ...draft, markingInstructions: "" });
    expect(text).toContain("review and edit before publishing");
    expect(text).toContain("Q1 (5 marks): Award 5 marks for Newton only.");
    expect(text).toContain("Q2 (10 marks): F = 2 x 3 = 6 N");
  });

  it("returns empty when there is nothing to draft from", () => {
    expect(
      draftMarkingInstructions({
        title: "",
        markingInstructions: "",
        questions: [
          {
            questionType: "ESSAY",
            prompt: "Discuss.",
            options: [],
            marks: 10,
            formulaLatex: "",
            acceptedAnswers: [],
            modelAnswer: "",
            markingGuide: "",
          },
        ],
      }),
    ).toBe("");
  });
});

describe("mergeGeneratedQuestionDrafts", () => {
  it("replaces blank starter questions with the generated set", () => {
    const existing = [{ prompt: "" }, { prompt: "   " }];
    const generated = [{ prompt: "Q1" }];
    expect(mergeGeneratedQuestionDrafts(existing, generated)).toEqual([{ prompt: "Q1" }]);
  });

  it("appends when the lecturer already has questions so work is never overwritten", () => {
    const existing = [{ prompt: "My own question" }];
    const generated = [{ prompt: "AI question" }];
    expect(mergeGeneratedQuestionDrafts(existing, generated)).toEqual([
      { prompt: "My own question" },
      { prompt: "AI question" },
    ]);
  });
});
