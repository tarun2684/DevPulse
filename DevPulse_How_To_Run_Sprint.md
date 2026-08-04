# DevPulse — How to Run a Sprint

| Field | Value |
|---|---|
| **Document** | Sprint Operations Guide |
| **Version** | 1.0 |
| **Companion** | Backend Sprint Plan v1.0 |
| **Audience** | Backend lead, engineers, and product owner |
| **Purpose** | Practical day-by-day operating manual for running DevPulse sprints |

This document tells you *how* to actually execute the sprints in the Sprint Plan. It covers tools, ceremonies, the day-by-day rhythm, what to do when things go wrong, and the roles each person plays.

---

## Table of Contents

1. Before You Start — One-Time Setup
2. Roles and Responsibilities
3. The Two-Week Rhythm at a Glance
4. The Six Ceremonies
5. Day-by-Day Walkthrough
6. Tools and How to Set Them Up
7. Story Lifecycle — From Idea to Done
8. Estimation Practice
9. When Things Go Wrong
10. Metrics to Track (and Ones to Ignore)
11. First Three Sprints — A Concrete Playbook
12. Common Pitfalls and How to Avoid Them
13. Quick Reference Card

---

## 1. Before You Start — One-Time Setup

These are done **once**, before Sprint S01. Skipping them creates pain in every later sprint.

### 1.1 Tooling decisions (decide in week 0)

| Tool | Recommendation | Why |
|---|---|---|
| Issue tracker | **Linear** or **Jira** | Stories, sprints, points, velocity tracking |
| Source control | **GitHub** or **GitLab** | Already required by the product itself |
| CI/CD | **GitHub Actions** or **GitLab CI** | Free for private repos at this scale |
| Documentation | **Notion** / **Confluence** / in-repo `docs/` | ADRs, runbooks, retros |
| Chat | **Slack** or **Discord** | Standup channel, alerts channel, incidents channel |
| Diagramming | **Excalidraw** or **Miro** | Cheap, async-friendly |
| Calendars | Shared team calendar with sprint events | Ceremony scheduling |

**Decide before week 0.** Changing later is expensive in lost context.

### 1.2 Recurring events to create on the team calendar

Block these for the entire 22-sprint runway:

| Event | When | Duration | Attendees |
|---|---|---|---|
| Sprint Planning | Monday week 1, every other week | 90 min | All engineers + product |
| Daily Standup | Mon-Fri | 15 min (or async) | Engineers |
| Mid-Sprint Check | Wednesday week 2 | 30 min | All engineers |
| Sprint Demo | Friday week 2 | 30 min | All engineers + product + stakeholders |
| Sprint Retro | Friday week 2 (after demo) | 45 min | Engineers only |
| Backlog Grooming | Thursday week 2 | 60 min | Lead + product owner; engineers optional |
| Weekly 1:1 (lead with each engineer) | Whatever day works | 30 min | Lead + engineer |

### 1.3 Repository hygiene

- [ ] `OWNERS.md` per module (added as modules land)
- [ ] PR template with the DoD checklist
- [ ] Issue templates: feature, bug, spike
- [ ] CODEOWNERS file with two reviewers for consent/billing/migrations
- [ ] CI badges in README

### 1.4 Communication norms

Agree on these in writing:

- **Standup**: async by default (post by 10:00 local). Sync only if blockers need discussion.
- **Slack response time**: 4 hours during work hours; no expectation off-hours.
- **PR review SLA**: same day if requested before 14:00, otherwise next morning.
- **On-call**: rotates weekly once production launches. Until then, the lead is default on-call.
- **Working hours and timezone**: documented per engineer; respect them.

### 1.5 First-time backlog seeding

The backend lead seeds the first 3 sprints of stories from the Sprint Plan into the issue tracker before S01 starts. Stories get IDs (S01-01, S01-02, etc.), are linked to PRD module references, and have acceptance criteria copied from the Sprint Plan.

**Do not seed all 22 sprints up front.** Detail decays — only S01–S03 are detailed; S04+ are placeholders refined during grooming.

---

## 2. Roles and Responsibilities

A 2-person backend team has informal roles. Make them explicit.

### 2.1 Backend Lead

**Owns:**
- Architecture decisions and ADRs
- Sprint goal definition
- Code review for migrations, consent, auth, billing
- Unblocking engineers
- Cross-team communication (product, frontend, ops)
- On-call until rotation begins

**Spends time roughly:**
- 50% coding
- 30% review + unblocking + design
- 20% planning, meetings, cross-team

**Does NOT own:**
- Telling engineers exactly how to implement something
- Approving their own code

### 2.2 Backend Engineer

**Owns:**
- Stories assigned in planning
- Code review for non-critical paths
- Tests for their work
- Documentation for their work
- Asking for help early when stuck

**Spends time roughly:**
- 75% coding
- 15% review
- 10% planning, meetings

### 2.3 Product Owner

**Owns:**
- Priority order of stories
- Acceptance criteria sign-off
- PRD Appendix A open-item decisions (with lead's input)
- Stakeholder communication
- Demo agenda

**Available for:**
- Clarifying questions during the sprint (within 1 working day)
- Demo attendance

### 2.4 Shared responsibilities

- Sprint goal is set jointly in planning.
- Estimation is a team activity, not the lead's call.
- Retros are facilitated by a rotating member.
- Documentation is everyone's job — the lead doesn't write all the ADRs.

---

## 3. The Two-Week Rhythm at a Glance

```
WEEK 1                                  WEEK 2
─────────────────────────────────────  ─────────────────────────────────────
Mon  Planning (90 min) + Kickoff       Mon  Standup → coding
     Stories assigned, branches open

Tue  Standup → coding                  Tue  Standup → coding

Wed  Standup → coding                  Wed  Mid-sprint check (30 min)
                                            Standup → coding + start wrap-up

Thu  Standup → coding                  Thu  Backlog grooming for next sprint
                                            (60 min, lead + product, others optional)
                                            Standup → coding

Fri  Standup → coding                  Fri  Standup → final merges
                                            Demo (30 min)
                                            Retro (45 min)
```

The rhythm is the same every sprint. Predictability is the point.

---

## 4. The Six Ceremonies

### 4.1 Sprint Planning (Monday week 1, 90 minutes)

**Goal:** Commit to a clear set of stories that fit the team's capacity and advance the sprint goal.

**Agenda:**

| Time | Activity |
|---|---|
| 0–10 min | Lead states the sprint goal (from the Sprint Plan). One sentence. |
| 10–20 min | Review the proposed story list and their estimates (groomed last Thursday) |
| 20–35 min | Discuss any open questions, dependencies, risks |
| 35–60 min | Team commits: each engineer picks up their first stories (~half of their capacity). Lead picks up theirs. |
| 60–75 min | Identify blockers and dependencies. Schedule any spike work. |
| 75–90 min | Confirm the sprint board is set up correctly. Anything not committed goes back to the backlog. |

**Outputs:**

- The sprint board has the committed stories assigned to people
- Sprint goal is posted in Slack
- Any blockers needing product input have a dated request to the product owner

**Anti-patterns:**
- Re-estimating during planning (estimation happens in grooming)
- Adding "stretch goals" (commit what fits; add later if there's room)
- Skipping the goal statement ("we'll just work the backlog")

### 4.2 Daily Standup (Mon-Fri, 15 min)

**Goal:** Surface blockers; align on what's happening today.

**Format (async preferred):**

Each engineer posts in `#standup` by 10:00 local:

```
**Yesterday:** Finished S03-04 PR review; merged S03-06 (TOTP setup).
**Today:** S03-07 TOTP verification at login.
**Blockers:** None.
```

Three lines. Not five. Not paragraphs.

**Format (sync, only when blockers need discussion):**

15 minutes max. Standing meeting if in person. Lead asks: any blockers worth discussing? If not, end early.

**Anti-patterns:**
- Status report ceremony for management (it's not that)
- Solving problems during standup (take them to a follow-up)
- Going long because someone wants to demo something (do it later)

### 4.3 Mid-Sprint Check (Wednesday week 2, 30 min)

**Goal:** Acknowledge reality. Decide what to cut, swap, or accelerate before the sprint ends.

**Agenda:**

| Time | Activity |
|---|---|
| 0–10 min | Walk the board: what's done, in progress, blocked, not started |
| 10–20 min | Honestly assess: will we hit the sprint goal? |
| 20–30 min | If not — decide: drop scope, request help, extend (rarely), or carry stories |

**Decision criteria for cutting scope:**
- Cut stories that block nothing downstream
- Keep stories that unblock S+1 work
- Keep stories that are 80%+ complete
- Carry stories that are <30% complete (or split them)

**Outputs:**
- Updated sprint board
- Any cut/carried stories logged with reason
- Slack update so the product owner isn't surprised on Friday

### 4.4 Sprint Demo (Friday week 2, 30 min)

**Goal:** Show working software. Get feedback. Celebrate.

**Agenda:**

| Time | Activity |
|---|---|
| 0–5 min | Sprint goal recap; what was completed; what was carried |
| 5–25 min | Live demos — every committed story gets a demo or a written walkthrough if not demoable (e.g., infra) |
| 25–30 min | Questions, feedback, what's next |

**Rules:**
- **Live, not slides.** A real curl command, a real screen, a real test run. Slides are a smell that nothing actually works.
- **No rehearsal hacks.** If the demo needs a special branch or hardcoded data, the work isn't done.
- **Stakeholders attend.** Demo invites go to product, design, and if applicable, customers in beta.

**Anti-patterns:**
- Skipping demos for "infrastructure sprints" — find something to show (a CI run, a Grafana dashboard, a successful migration)
- Demoing things from the previous sprint
- Engineer narrates code instead of showing behaviour

### 4.5 Sprint Retro (Friday week 2, 45 min, after demo)

**Goal:** Identify what to improve in how the team works.

**Format options (rotate to prevent fatigue):**

- **Mad / Sad / Glad** — three columns; everyone adds sticky notes
- **Start / Stop / Continue** — three columns
- **4Ls** — Liked / Learned / Lacked / Longed-for
- **Anchors and Engines** — what slowed us / what pushed us forward

**Agenda:**

| Time | Activity |
|---|---|
| 0–5 min | Facilitator names the format; sets ground rules (no blame, focus on systems) |
| 5–20 min | Everyone writes their notes silently |
| 20–35 min | Discuss themes; cluster similar items |
| 35–45 min | Vote on top items; **pick 1–2 concrete action items** with owners and due dates |

**Critical rule:**

**Action items go on the next sprint's board.** If an action item from retro N never appears in sprint N+1, retros stop working. The lead is the backstop — they ensure action items land.

**Anti-patterns:**
- Vague action items ("communicate better")
- Same action item appearing in 3 consecutive retros (means it's not actually a priority — drop or escalate)
- Skipping retros when sprints feel fine (the good ones are the easiest to learn from)
- Blame culture

### 4.6 Backlog Grooming (Thursday week 2, 60 min)

**Goal:** The next sprint's backlog is ready by Monday's planning.

**Agenda:**

| Time | Activity |
|---|---|
| 0–10 min | Lead presents the next sprint's goal from the Sprint Plan |
| 10–35 min | Walk the proposed stories; clarify acceptance criteria with product owner |
| 35–55 min | Estimate stories the team hasn't estimated yet (see §8 — Planning Poker or T-shirts) |
| 55–60 min | Identify dependencies and spikes |

**Outputs:**
- All stories for next sprint have: title, acceptance criteria, estimate, dependencies
- Anything ambiguous becomes a clarification request to the product owner

**Anti-patterns:**
- Estimating without acceptance criteria
- Grooming during planning (makes planning twice as long and rushed)

---

## 5. Day-by-Day Walkthrough

A concrete example of what an engineer's two weeks look like. Times are rough.

### Week 1 — Monday

| Time | Activity |
|---|---|
| 09:00 | Check Slack; read async standup updates |
| 09:30 | Sprint planning (90 min) |
| 11:00 | Coffee break, mental reset |
| 11:15 | Open the issue tracker, pick first story, create branch |
| 11:30 | Start coding — write the SQL file and migration first |
| 13:00 | Lunch |
| 14:00 | Continue coding — repository + service layers |
| 16:00 | Open a draft PR for early visibility |
| 17:00 | Code review for teammate's PR from last sprint's carry-over |

### Week 1 — Tuesday through Friday

Variations on the same theme. Patterns to maintain:

- Open a draft PR by mid-day Monday for whatever story you're on
- Push commits regularly, not in giant blobs
- Read your teammate's PRs daily, even if not assigned as reviewer
- Stop coding 30 minutes before end of day to leave good context for tomorrow

### Week 2 — Wednesday

| Time | Activity |
|---|---|
| 09:00 | Async standup |
| 10:00 | Mid-sprint check (30 min) — honest assessment |
| 10:30 | If sprint goal is at risk, agree on what to cut |
| 10:30+ | Refocus on the highest-impact remaining stories |

### Week 2 — Thursday

| Time | Activity |
|---|---|
| 14:00 | Grooming (60 min) — surface unknowns for next sprint |
| 15:00 | Back to closing this sprint's stories |

### Week 2 — Friday

| Time | Activity |
|---|---|
| 09:00 | Async standup; final pushes |
| 10:00–14:00 | Last merges, demo prep |
| 14:00 | Demo (30 min) |
| 14:30 | Retro (45 min) |
| 15:15 | Decompress; close out branches; review next sprint board |
| 16:00 | Done — start the weekend with a clean board |

---

## 6. Tools and How to Set Them Up

### 6.1 Issue tracker — story template

Every story in Linear/Jira has these fields populated:

```
Title: <verb-first, concrete>
ID: S01-04 (auto-generated, kept consistent with the Sprint Plan)

Description:
  Acceptance criteria:
  - [ ] X works
  - [ ] Y is logged in audit
  - [ ] Test Z passes

  Notes / context:
  ...

Estimate: 3
Assignee: ...
Sprint: S01
Module: workspace
Labels: backend, migration, consent (multiple ok)
Dependencies: blocks S01-05; blocked by S01-02

PRD reference: §1.3 Consent and Privacy Onboarding
Backend Plan reference: Phase 1, §7.4
```

### 6.2 Sprint board columns

A simple Kanban board with five columns:

```
Backlog  →  Sprint Backlog  →  In Progress  →  In Review  →  Done
```

**Movement rules:**

- A story enters **In Progress** when the engineer picks it up. Only one or two per engineer at a time.
- A story enters **In Review** when the PR is open and CI is green.
- A story enters **Done** when the PR is merged AND the acceptance criteria are confirmed AND the DoD checklist is complete.

A story is not done because the PR is merged. It is done because the **acceptance criteria** are demonstrably met.

### 6.3 PR template

`.github/pull_request_template.md`:

```markdown
## What
<one paragraph; what does this PR change?>

## Why
<one paragraph; why is this needed? link to story>

## How to verify
<curl command, screenshot, test command>

## Story
Closes #<story-id>

## DoD checklist
- [ ] Acceptance criteria met
- [ ] Tests added/updated (unit + integration)
- [ ] Consent guard invoked if individual data is touched
- [ ] Audit log written if action is auditable
- [ ] OpenAPI updated if API shape changed
- [ ] No `any`, no template-string SQL, no `console.log`, no secrets
- [ ] Migration includes `up.sql` and `down.sql` (if applicable)
- [ ] `EXPLAIN ANALYZE` output pasted (if new aggregate query)
- [ ] ADR written for non-trivial decisions
- [ ] Runbook updated (if operational behaviour changed)
```

### 6.4 Slack channels

Minimum set:

| Channel | Purpose |
|---|---|
| `#standup` | Async daily standups |
| `#prs` | Auto-posted PR open/merge notifications |
| `#alerts` | CI failures, production alerts |
| `#incidents` | Active incident coordination only |
| `#engineering` | General engineering chat |
| `#product-eng` | Cross-functional product + engineering |

Each channel has a pinned message describing what belongs there.

### 6.5 CI dashboards

By S01 exit:

- Build/test pass rate over time
- Median CI duration
- Failed test owners

By S08 exit (operational dashboards):

- Webhook receiver latency p50/p95/p99
- Queue depth per queue
- Job failure rate per handler
- AI provider call latency + cost
- DB query latency from `pg_stat_statements`

---

## 7. Story Lifecycle — From Idea to Done

A story passes through these states. Each transition has criteria.

```
[Idea]  →  [In Backlog]  →  [Groomed]  →  [Committed]  →  [In Progress]  →  [In Review]  →  [Done]
```

| Transition | Criteria |
|---|---|
| Idea → In Backlog | Story written down with a title and a few lines of context |
| In Backlog → Groomed | Acceptance criteria written; estimate added; dependencies identified |
| Groomed → Committed | Picked up in sprint planning |
| Committed → In Progress | Engineer started; branch open |
| In Progress → In Review | PR open and CI green |
| In Review → Done | PR merged + acceptance criteria demonstrably met + DoD checklist complete |

**A story can move backwards.** If review reveals a problem, it goes back to In Progress. If acceptance criteria can't be met, it goes back to Groomed for re-thought.

### 7.1 Splitting stories

A story is too big if:

- It's estimated at 13 SP (always split — see Sprint Plan §1.4)
- One engineer can't finish it in a sprint
- It has more than 5 acceptance criteria
- It spans more than two modules

**How to split:**

- **By layer** — schema migration → service → controller → tests
- **By feature** — happy path → error paths → edge cases
- **By data** — one entity type at a time
- **By plan tier** — Free/Starter behaviour, then Growth behaviour

### 7.2 Spikes

A spike is a **time-boxed investigation**, not a story. Use when:

- Library/approach choice is unclear
- Performance behaviour is unknown
- Integration shape is unclear

**Spike rules:**

- Time-boxed (e.g., 1 day)
- Produces a written outcome (a doc, an ADR, or a thumbnail PR)
- Does not produce production code
- Results inform a follow-up story

---

## 8. Estimation Practice

### 8.1 What estimates are for

Estimates exist to **forecast roughly** what fits in a sprint. They are not contracts and not performance metrics.

### 8.2 What to estimate

Story points reflect **effort, complexity, and risk combined** — not hours.

| 1 | Trivial; few hours of focused work |
| 2 | Small but real; less than a day |
| 3 | Half a working week of mostly-known work |
| 5 | A working week; some unknowns |
| 8 | More than a week; significant unknowns or complexity |
| 13 | Too big — split it |

Reference back to the Sprint Plan §1.4 calibration stories when uncertain.

### 8.3 Planning Poker

A lightweight estimation ritual for groomings:

1. Lead reads a story aloud with its acceptance criteria.
2. Each engineer privately picks a card (1/2/3/5/8/13/?).
3. Reveal simultaneously.
4. If estimates differ by more than 2 steps, the high and low estimators briefly explain why.
5. Re-vote.
6. Repeat until convergence (usually 2 rounds). Take the higher value if still split.

This catches misunderstandings of scope before they become missed deadlines.

### 8.4 Velocity

Velocity is the **completed** story points per sprint (carried stories don't count).

- Track it from S04 onwards (S01–S03 are too noisy with setup work).
- Use the **3-sprint trailing average** for forecasting, not the last sprint alone.
- Do not compare velocity across teams or use it for performance reviews.

### 8.5 When estimates are wrong

If a story took 3× the estimate:

- Discuss in retro: what made it bigger than expected?
- Don't punish the estimator.
- Consider whether similar future stories should be larger by default.

If estimates are systematically high (team always finishes early): great, commit to more next time.

If estimates are systematically low (team always carries stories): commit to less next time.

---

## 9. When Things Go Wrong

### 9.1 An engineer is blocked

**The engineer's responsibility:**
- Try to unblock yourself for 30–60 minutes.
- If still blocked, post in `#engineering` with what you've tried.
- If still blocked after another hour, **pair with the lead or a teammate**.

**The lead's responsibility:**
- Check in on blockers daily.
- If a blocker spans more than a day, escalate or swap work.

**Anti-pattern:** suffering silently for two days because "I should figure it out myself."

### 9.2 A story is bigger than estimated

- Surface it within a day, not at sprint end.
- Decide jointly: split it? Cut scope? Carry to next sprint?
- Record the cause in the retro.

### 9.3 The sprint goal is at risk

Surfaced at the mid-sprint check (§4.3):

1. Identify which stories must finish to meet the goal.
2. Identify which can be cut without breaking downstream sprints.
3. Cut, swap, or carry — never extend the sprint length.
4. Communicate the cut to the product owner the same day.

### 9.4 A bug or incident takes over a sprint

If an unplanned incident eats more than a day:

- Log it as an unplanned story with its actual SP cost.
- Adjust the committed scope accordingly.
- Discuss in retro: was it preventable? Was the response good?

### 9.5 A team member is out for half the sprint

- Re-plan at the next standup; don't quietly absorb the loss.
- Swap stories rather than letting incomplete work pile up.
- Plan ahead for known absences (vacation, conferences) during grooming.

### 9.6 Production fire during a sprint

When something goes wrong in production (post-launch):

1. The on-call engineer triages and either fixes or pages the lead.
2. **Stop committed sprint work** if SEV-1 or SEV-2. Sprint commitment is paused, not failed.
3. Postmortem within 5 business days (Backend Plan §26.4).
4. Postmortem action items go onto the next sprint's board.

### 9.7 Conflict between team members

- Address directly first, privately.
- If unresolved, raise with the lead.
- Lead facilitates, doesn't dictate.
- Retro is for systemic issues, not personal ones.

### 9.8 Scope creep from product

The product owner adds requirements mid-sprint:

- New requirements **do not enter the current sprint**.
- They go to the backlog for the next grooming.
- Exception: critical security or compliance — those can interrupt; everything else cannot.

---

## 10. Metrics to Track (and Ones to Ignore)

### 10.1 Track

| Metric | What it tells you | Cadence |
|---|---|---|
| Sprint completion rate | Did we hit the sprint goal? | Per sprint |
| Velocity (3-sprint trailing average) | Capacity for planning | Per sprint |
| Carry-over rate | How well are we sizing? | Per sprint |
| PR cycle time (open → merge) | Review bottlenecks | Weekly |
| CI duration and pass rate | Developer experience health | Weekly |
| Open bug count | Quality trend | Weekly |
| Time spent on unplanned work | How much firefighting? | Per sprint |

### 10.2 Don't track (or be very careful)

- **Lines of code** — encourages bloat.
- **Commits per engineer** — gameable; quality > quantity.
- **Hours worked** — not the goal; outcomes are.
- **Individual velocity** — story points are a team metric, not personal.
- **Estimate accuracy as a personal metric** — kills honest estimation.

### 10.3 Dashboards to build

By S03 exit, the lead has a sprint dashboard showing:

- Burndown (story points remaining over the sprint)
- Stories by status
- Aging stories ("in review for 3+ days")

This is visible to everyone, all the time, not just at ceremonies.

---

## 11. First Three Sprints — A Concrete Playbook

Because S01–S03 set tone, here's exactly what to do.

### Week 0 — Before S01

**Lead:**
- [ ] Calendar invites for all ceremonies through S03
- [ ] Issue tracker created, sprint S01 board populated with S01 stories from the Sprint Plan
- [ ] OWNERS.md template prepared
- [ ] CI pipeline skeleton (can be a hello-world workflow)
- [ ] Slack channels created with pinned descriptions
- [ ] PR template committed
- [ ] First ADR drafted: "Adopt modular monolith with raw SQL" (just to set the precedent)

**Engineer:**
- [ ] Development environment working on their machine
- [ ] Read PRD, TRD, Backend Implementation Plan, Backend Rules
- [ ] One-on-one with lead about working style preferences

### S01 — Bootstrap sprint

**Special rules:**
- **Commit light** (30 SP target, not 40+). Bootstrap always takes longer than expected.
- **Daily syncs** instead of async standup for the first week — too much shared context being built.
- **Demo can be unglamorous**: show `pnpm dev` working, show a CI run, show `/healthz`. That's enough.
- **Retro is critical.** First retro sets the tone for all future retros. Lead facilitates; demonstrates psychological safety by sharing their own learnings first.

### S02 — First "real product" sprint

**Watch for:**
- First migration PR — it sets the pattern. Lead does extra-careful review.
- First SQL file — set conventions clearly; reject template-string SQL.
- First `AppError` thrown — set the error envelope pattern.
- First audit log entry — set the in-transaction pattern.

### S03 — Consent Guard sprint (the critical one)

**Don't skip these:**
- Pair on the consent decision matrix design before coding.
- Two reviewers on every PR (even small ones).
- Live demo the matrix output to product owner and stakeholders so they understand the guard is real, not aspirational.
- Block all downstream individual-data work in S04+ until matrix is 100% green.

By the end of S03 the team has:

- Worked through 3 full sprints
- Held 3 demos, 3 retros, 3 plannings
- Settled into the async standup rhythm
- Established PR review norms
- Built mutual trust

That's the foundation. Sprints S04–S22 are mostly repetition.

---

## 12. Common Pitfalls and How to Avoid Them

### 12.1 "Sprint planning takes 3 hours"

**Cause:** Grooming wasn't done, or done poorly.

**Fix:** Grooming is non-optional on Thursday week 2. If it didn't happen, planning is *just* commitment + clarifications, not estimation.

### 12.2 "We carry stories every sprint"

**Cause:** Over-commitment, under-estimation, or unplanned work.

**Fix:** Reduce next sprint's commitment by 20%. Stop adding "stretch goals." Track unplanned work as a metric.

### 12.3 "Retros feel pointless"

**Cause:** Action items aren't being followed up.

**Fix:** Lead owns ensuring retro action items land in the next sprint's board. If three retros in a row produce the same item, escalate or drop it.

### 12.4 "Standups drag on"

**Cause:** People are using them as discussion forums.

**Fix:** Move to async by default. Sync only when there's a real blocker. Standup is for status, not problem-solving.

### 12.5 "Demos are slides"

**Cause:** Nothing actually works end-to-end.

**Fix:** Don't accept slide demos. If a story can't be demoed live, it's not done. Bend the rule only for genuine infra work — and even then, show a CI run or a Grafana dashboard.

### 12.6 "PRs sit in review for days"

**Cause:** Review is treated as low priority.

**Fix:** Same-day review SLA. Block individual work to clear team review queues. Smaller PRs get reviewed faster — enforce the <400 line guideline.

### 12.7 "The lead is in every meeting and never codes"

**Cause:** Lead isn't delegating or saying no.

**Fix:** Lead protects 50% of their week for coding. Decline meetings that don't need them. Rotate retro facilitation.

### 12.8 "Engineers don't write tests when in a hurry"

**Cause:** Test culture isn't enforced in review.

**Fix:** PR template DoD includes tests. Reviewer rejects untested PRs. Lead reinforces in retro until it's habit. **Especially:** the consent matrix tests are non-negotiable.

### 12.9 "Estimates have become a performance metric"

**Cause:** Someone (maybe management) is comparing engineers' velocities.

**Fix:** Lead pushes back hard. Story points are team metrics, period. Forecast with team velocity, never individual.

### 12.10 "We never get to the AI/score/etc. work because of bug fires"

**Cause:** Quality is slipping.

**Fix:** Cap unplanned work at 20% of sprint capacity. If exceeded, dedicate a sprint to stabilization. Don't keep adding new features on top of broken ones.

---

## 13. Quick Reference Card

A one-screen summary to bookmark or print.

```
TWO-WEEK SPRINT RHYTHM

Mon W1   Planning (90 min) — set goal, commit stories
Tue-Fri  Standup → code → review (repeat)
Wed W2   Mid-sprint check (30 min) — cut/swap if needed
Thu W2   Grooming for next sprint (60 min)
Fri W2   Demo (30 min) → Retro (45 min)


DAILY RHYTHM

09:30  Async standup post (3 lines)
       Yesterday / Today / Blockers
10:00  Deep work block (2-3 hours)
14:00  Review teammate PRs
15:00  Deep work block (2-3 hours)
17:00  Wrap; leave clean context for tomorrow


STORY DONE = MERGED + ACCEPTANCE CRITERIA MET + DOD CHECKLIST COMPLETE


WHEN STUCK
  30 min  Try to unblock yourself
  +1 hr   Ask in #engineering
  +2 hr   Pair with someone


PR REVIEW SLA
  Same day if requested before 14:00
  Next morning otherwise


KEY DOCS
  Sprint Plan       — what to build, when
  Implementation Plan — how each phase works
  Backend Rules     — MUST/SHOULD rules to follow
  TRD               — architecture decisions
  PRD               — product intent


CEREMONIES MAX TIME PER SPRINT
  Planning   90 min
  Standups   75 min total (15 × 5 days × 1 person)
  Mid-sprint 30 min
  Grooming   60 min
  Demo       30 min
  Retro      45 min
  TOTAL      ~5 hours = roughly 6% of working time


SPRINT GOAL IS AT RISK?
  Surface at mid-sprint check, not Friday.
  Cut scope, don't extend the sprint.
  Communicate to product the same day.


CONSENT MATRIX IS RELEASE-BLOCKING FROM S03 ONWARDS.
```

---

## Appendix A — Templates

### A.1 Async standup template

```
**Yesterday:** <one line>
**Today:** <one line>
**Blockers:** <one line, or "None">
```

### A.2 Retro action item template

```
Action: <concrete and specific>
Owner: <a single person>
Due: <next sprint or specific date>
Success looks like: <one line>
```

### A.3 Decision log template (mini-ADR)

For decisions too small for a full ADR but too important to forget:

```
Date: 2026-XX-XX
Sprint: SXX
Decision: <what we decided>
Context: <one paragraph>
Alternatives considered: <bullet list>
Owner: <who decided>
```

### A.4 Sprint readiness checklist (for the lead before planning)

- [ ] Stories for the upcoming sprint are estimated
- [ ] Acceptance criteria are written
- [ ] Dependencies are identified
- [ ] Any blockers from previous sprint are resolved or noted
- [ ] Product owner has signed off on priorities
- [ ] Sprint board is set up
- [ ] Calendar invites confirmed for the sprint's ceremonies

### A.5 PR review checklist (for reviewers)

- [ ] Reads the description; understands the why
- [ ] Pulls the branch locally if needed
- [ ] Runs the test for at least one non-happy path
- [ ] Verifies DoD items
- [ ] Comments are specific and actionable
- [ ] Approves only when confident in correctness, safety, and maintainability

---

*End of Sprint Operations Guide — DevPulse v1.0*
