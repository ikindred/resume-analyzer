"use client";

import { useState } from "react";
import { Button, Card, Chip, Notice } from "@/components/ui";
import type { StoredInterviewQuestion } from "@/lib/records/interviewQuestions";
import { errorMessage, jsonRequest, requestJson } from "@/lib/ui/http";

interface InterviewQuestionsCardProps {
  applicationId: string;
  /** Questions saved by an earlier Generate (empty when none). */
  initial: StoredInterviewQuestion[];
}

/**
 * Grounded questions for the criteria this screening found weak or uncertain. Saved per application,
 * so reopening the page shows them for free; Generate / Regenerate costs one model call and replaces
 * the set. Nothing runs when the page opens.
 */
export function InterviewQuestionsCard({ applicationId, initial }: InterviewQuestionsCardProps) {
  const [questions, setQuestions] = useState<StoredInterviewQuestion[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const data = await requestJson<{ questions: StoredInterviewQuestion[] }>(
        `/api/applications/${applicationId}/interview-questions`,
        jsonRequest("POST", {}),
        "Could not generate questions.",
      );
      setQuestions(data.questions);
    } catch (err) {
      setError(errorMessage(err, "Could not generate questions."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="px-5 py-[18px]">
      <div className="flex items-center justify-between gap-2.5">
        <h2 className="m-0 text-[15px] font-bold text-fg">Interview questions</h2>
        <Button onClick={generate} disabled={busy} className="px-3 text-[13px]">
          {busy ? "Generating…" : questions.length > 0 ? "Regenerate" : "Generate"}
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">
        Aimed at the criteria with weak or uncertain evidence, using the resume text they cite. Saved with this application.
      </p>

      {error ? (
        <Notice tone="danger" role="alert" className="mt-3">
          {error}
        </Notice>
      ) : null}

      <div aria-live="polite">
        {questions.map((q) => (
          <div key={q.id} className="mt-3.5 border-t border-divider pt-3.5">
            <Chip tone="gate" className="px-[7px] py-0.5 text-[11px] font-bold">
              {q.topic}
            </Chip>
            <div className="mt-1.5 text-sm font-semibold leading-snug text-fg">{q.question}</div>
            <div className="mt-1 text-[13px] text-muted">{q.why}</div>
            {q.requirementLabel ? (
              <div className="mt-1 text-xs text-muted">Criterion: {q.requirementLabel}</div>
            ) : null}
          </div>
        ))}
      </div>
    </Card>
  );
}
