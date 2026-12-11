# Plan: rule-based transport requests with a helper conversation

Status: **parked idea, to be revisited** (not scheduled; not part of 0.5.7)
Raised by: Willy (Wilfredo Rosales), 11 Dec 2026
Written: 11 Dec 2026, Toronto time
Related: the 0.5.7 plan (several landscapes, per-landscape people, tickets, approve-from-ticket, import schedule)

## 1. The idea in one paragraph

Let a **certified rule creator** describe a transport scenario in plain words to a
**helper** (an agent, guided assistant or worker inside TD). The helper asks
follow-up questions until the scenario is complete, then shows a precise **rule** that
TD will apply to matching transport requests. The helper only drafts. A person
confirms. TD Server then enforces the saved rule the same way every time; the helper
plays no part when transports actually run.

## 2. What a rule is

A rule is **when → then**.

**When** (conditions; any combination):

- landscape (ERP, BW, HANA (CTS+), BTP, …) and target system (QAS, PRD, BWQ, …)
- transport type (workbench / customizing / transport of copies)
- object types in the transport (ABAP code, tables/table contents, roles, BW objects,
  HANA content, BTP app, …)
- package or software component
- owner, team or person group
- ticket present / ticket system / ticket type or priority
- day of week and time of day
- size (number of objects), production tag

**Then** (what TD does):

- who must approve, how many, and in what order (people or groups; approval channel
  Email / In TD / Ticket as in 0.5.7)
- ticket required or not
- import timing (as soon as approved / at a scheduled run / not before a time /
  blackout windows)
- extra approver for production, or fresh MFA required
- extra checks before import (for example "no other open transport touches the same
  objects", "must already be in QAS for N days")
- who is notified (emails, ticket notes)
- block with a plain message (for example "No code changes to PRD on Fridays after 3 pm")

Example written by the helper:

> Customizing transports from the Finance team going to PRD need Bob, then Carol;
> need a ServiceNow ticket; import only at the 7 pm run.

## 3. Who may create rules

- New role: **Rule author** ("certified rule creator"), granted by an administrator.
  Optionally per landscape (for example a BW rule author only for BW).
- Requesters, approvers and movers cannot create or change rules unless they also have
  the Rule author role.
- Open question: who certifies rule authors: any administrator, or only the first
  administrator?

## 4. The helper conversation

1. The rule author opens **Rules → New rule** and describes the scenario in plain words.
2. The helper asks follow-up questions for anything missing or ambiguous, for example:
   - "Does this also apply to QAS, or only PRD?"
   - "What should happen if Bob is away?"
   - "Should emergency imports skip this rule?"
3. The helper shows the finished rule in plain words, alongside its exact stored form.
4. **Test it before saving:** the helper shows which recent transports the rule *would
   have matched* and what would have happened to each (a dry run over history).
5. **Conflicts:** TD warns if the rule overlaps or contradicts an existing rule, and says
   which rule wins (explicit priority or most-specific-wins; decide later).
6. The rule author presses **Save**. Optionally, a second administrator must approve the
   rule before it takes effect (open question).

Safety principles:

- The helper **never** approves, imports, releases or changes anything by itself.
- A rule does nothing until a person saves it, and approves it if that is required.
- Saved rules are deterministic data, evaluated by TD Server, not by the helper.
- Every rule change is audited: who, when, old version, new version, and the
  conversation that produced it.
- Rules can be switched off, versioned and rolled back.
- Changing rules is an operations setting (does not pause operations), unless we decide
  otherwise.

## 5. Where the helper's "brain" comes from (decision for later)

| Option | What it is | For | Against |
|---|---|---|---|
| A, AI service | A language model such as Claude (Anthropic API) | Best plain-language understanding; handles unusual scenarios | Needs an API key; small cost per conversation; conversation text (transport, people and object names) leaves the company, which some companies will not allow |
| B, guided helper (no AI) | Built into TD; asks set questions step by step | Fully offline, free, all data stays inside, predictable | Less flexible; plain-language input is limited |
| C, both | B always available; A is a switch the company can turn on | Each company chooses | More to build and test |

Notes:

- With A, send the helper only what it needs (rule vocabulary, landscape and system
  names, people's roles), never passwords, keys or tokens. Log what was sent.
- The lab would need Willy's own API key for A; B works with no setup.
- In every option the output is the same stored rule format, so the engine does not
  care which helper produced it.

### 5a. Bring your own AI (Willy, 11 Dec 2026)

The company enters **its own AI service and key** during Setup, so option A runs under
the company's own contract and data rules and TD ships with no AI vendor built in.

Setup → **AI helper** (off by default; an operations setting that never pauses
operations):

- **Provider type:** Anthropic (Claude) · Azure OpenAI · OpenAI · Google (Vertex AI /
  Gemini) · AWS Bedrock · "OpenAI-compatible endpoint" (covers many company gateways
  and local models) · Local model on the company network (for example Ollama or vLLM;
  nothing leaves the company).
- **Address (endpoint URL)**, **model or deployment name**, region where relevant.
- **API key or credentials**, stored in TD's vault like the mailbox password: never
  shown again in full, never logged, replaceable.
- Optional **certificate (CA file)** for company gateways, using the same per-address
  mechanism as sign-in, tickets and cTMS (0.5.7).
- Optional **proxy** setting.
- **Test connection** button with a plain result (wrong key, model not found, quota
  exceeded, unreachable).
- **What may be sent:** switches for what the helper may include (landscape and system
  names, people's names, object names), plus a preview of exactly what one request
  sends. Passwords, keys and tokens are never sent.
- **Limits:** maximum conversations per day, and maximum length, to control cost.
- **If the AI is down or switched off:** the guided helper (option B) takes over
  automatically for new conversations; saved rules keep working because they never
  depend on the AI.
- Every AI call is recorded (who, when, provider, size); the conversation is kept with
  the rule's history.

Lab: a **pretend AI service** in TD Simulator (an OpenAI-compatible endpoint with
scripted, realistic answers) so the AI helper can be tested end-to-end without a real
key; Willy can also enter his own real key to try a real model.

## 6. Pieces to build (when we come back to it)

1. **Rules engine** in TD Server: rule storage, versioning, evaluation on every request
   (which approvers, ticket, timing, checks, blocks), conflict detection, dry run over
   history.
2. **Rules screens** (Fiori, iPad without scrolling): list, rule detail in plain words,
   on/off, history, test against recent transports.
3. **Helper**: option B first (guided), then option A behind a switch, if chosen.
4. **Rule author role** and the optional second-administrator approval.
5. **Audit and Reports:** which rule decided each request ("matched rule: Finance PRD
   customizing").
6. **Simulator:** sample rules and sample transports that hit and miss them.
7. **Tests:** rule matching, conflicts, dry run, approval of rules, helper never acting
   on its own, upgrade without rules (behaviour unchanged).
8. **Manual:** "Rules and the helper", with captioned screenshots and examples.

## 7. Open questions to settle when we revisit

1. Who certifies rule authors: any administrator, or only the first administrator?
2. Must a second administrator approve a new or changed rule before it takes effect?
3. Helper option: A (AI), B (guided, no AI) or C (both)? (Leaning: C, with the company
   bringing its own AI service and key, see 5a.) Which providers to support first?
4. Release: 0.5.8, a later release, or a separate scheduled task?
5. Rule priority when rules overlap: explicit order, or most-specific wins?
6. Can rules ever loosen the normal approval rules, or only make them stricter?

## 8. Size estimate

Large: about the size of the 0.5.7 landscapes work. Recommended after 0.5.7 is
published and tested.
