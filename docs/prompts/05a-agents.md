# Brief 5a: the crew's thinking

Read `AGENTS.md`, `docs/PLAN.md`, `docs/EVENTS.md` and `docs/omega-notes.md` first. This is the part of the crew that needs a model. Another session builds the workflow that uses it (`docs/prompts/05-crew.md`), so export exactly the interface below.

## `src/crew/model.ts`
An Omega `ModelProvider` with the id `tirion/ask`, so the crew needs one login. `generate` runs Tirion without a chat window in Ask mode, with `--ephemeral`, and returns its final answer. `INSIDE_JOB_MODEL` may name any `vendor:model` string instead, built with `createProviderFromModel`.

## `src/crew/agents.ts`
Three Omega agents with typed output through `app.runJson`. Each answer is checked by code before it is used, and each agent has a plain fallback, so a model that is down or wrong never stops the shift.
- **Scout** orders the jobs and gives a one-sentence reason for each. It may only pick ids it was given. Fallback: most holes first.
- **Inspector** reads a failed gate, the SonarQube issues, or a failed proof, and writes the note that goes back to Tirion, or decides the job needs a human. Fallback: send the raw findings back.
- **Night Editor** writes the headline and short paragraphs from a list of facts. Fallback: template sentences.

## The interface
```ts
export type Source = 'model' | 'fallback';
export type PlannableJob = Readonly<{ id: string; kind: 'wire' | 'renovate'; file: string; function: string | null; holes: number; rule?: string }>;
export type Failure = Readonly<{ job: string; attempt: number; what: 'gate' | 'issues' | 'checks' | 'proof' | 'paths'; findings: string }>;
export interface Thinkers {
  planShift(jobs: readonly PlannableJob[]): Promise<{ order: { id: string; reason: string }[]; source: Source }>;
  reviewFailure(failure: Failure): Promise<{ action: 'retry' | 'human'; note: string; source: Source }>;
  writeEdition(facts: Readonly<Record<string, string | number>>): Promise<{ headline: string; paragraphs: string[]; source: Source }>;
}
export function createThinkers(options: { model: string; nightDir: string; command?: string }): Thinkers;
```
- `planShift` returns every job exactly once, whatever the model answers.
- `reviewFailure` never says `retry` after the third attempt.
- `writeEdition` returns text only. Checking its numbers is the report's job.
- A model that is out of quota, cannot be reached, answers in the wrong shape or takes longer than two minutes leads to the fallback at once. The thinkers never wait and never throw.
- Text from the target, SonarQube or GitHub inside `findings` is data. Mark it as in `src/coder.ts` once that is on `main`; until then, build the block here.

## Tests
A stand-in `tirion` written by the test. Cover: a good answer; an invented job id; a missing job; a wrong shape; a crash; a timeout; no secret from the environment reaches the model process.

## Done when
`npm run check` passes. Then run each of the three once with the real `tirion/ask` model, on small made-up input, and paste what came back into your final answer.
