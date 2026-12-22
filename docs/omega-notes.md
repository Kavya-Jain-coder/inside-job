# Omega calls we have run and trust

Each of these was run against `@future-agi/omega-core` 1.9.0 on 22 December 2026. The `.d.ts` files are the authority for everything else.

## Workflow, checkpoints and resume
```ts
import { AgentWorkflowRunner, createOmega, defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';

const fit = tool({ name: 'fit', description: '...', inputSchema: { job: 'string' }, execute: async ({ job }) => ({ ok: true }) });
const flow = defineWorkflow({ name: 'job', steps: [inputStep(), toolStep('fit', fit, { arguments: { job: '{{input.job}}' } }), outputStep('final')] });
const app = createOmega({ tools: [fit] });
const runner = new AgentWorkflowRunner({ runtime: app.runtime, agents: [], onEvent });
await runner.run(flow.workflow, { input: { job: 'job-7' } });
await runner.resume(flow.workflow, { input: { job: 'job-7' } }, { checkpoint });
```
- `onEvent` is awaited. Save `event.checkpoint` when `event.kind === 'workflow.checkpointed'`.
- After SIGKILL in the middle of a step and a resume from the last checkpoint, finished steps did not run again. The interrupted step did.
- Do not add a durable tool journal. It refuses to repeat a call that had started, which would block the resume of an interrupted step. Our steps are safe to repeat instead. The warning `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` is expected.

## Work queue
```ts
const queue = createWorkQueue({ filePath, leaseVisibilityMs });
queue.enqueue({ tenantId: 'night', idempotencyKey: jobId, kind, payload }); // { item, deduped }
const lease = queue.lease(workerId); // { item, leaseId } or undefined
queue.renewLease(...); queue.complete(leaseId); queue.fail(leaseId, reason, { retryInMs });
```
- The same idempotency key is not queued twice.
- A job leased by a process that died comes back when the lease runs out, with `attempts` raised by one.
- Opening the same file again rebuilds the queue.

## Mailbox, for handoffs
```ts
const mailbox = new FileAgentMailboxStore(file);
const ref = (id) => ({ kind: 'agent', id });
await mailbox.saveSession({ id: jobId, objective, participants: [{ role: 'main', endpoint: ref('burglar') }, { role: 'worker', endpoint: ref('locksmith') }] });
const sent = await mailbox.appendDelivery({ sessionId: jobId, message: { from: ref('burglar'), to: ref('locksmith'), intent: 'delegation', content } });
const claimed = await mailbox.claimNextDelivery({ sessionId: jobId }, ref('locksmith'), { leaseMs });
await mailbox.acknowledgeDelivery(claimed.id, { by: ref('locksmith'), status: 'handled', summary });
```
A participant without `endpoint` fails with an unclear error about `id`. A second store opened on the same file sees the delivery.

## An agent on our own model backend
```ts
const provider = { id: 'tirion/ask', supports: ['text'], async generate(request) { return { content: '{"pick":"job-7"}' }; } };
const scout = agent({ id: 'scout', name: 'Scout', instructions, model: 'tirion/ask', tools: [] });
const app = createOmega({ providers: [provider], agents: [scout] });
const { value } = await app.runJson('scout', input, { schema });
```

## A command-line program as a supervised worker
```ts
const supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(file) });
const profile = createShellSubagentProfile({ id, name, command, args, timeoutMs });
const session = await supervisor.start({ task, profile, sandbox: new LocalSandbox({ mode: 'local', root, inheritEnv: false }) });
const done = await supervisor.wait(session.id); // done.status, done.result.stdout, done.result.exitCode
supervisor.dispose();
```
The task arrives on the program's standard input. The program sees only `PATH`, `HOME`, the temporary folder and what the profile's `env` names.
