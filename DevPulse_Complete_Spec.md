# DevPulse
## Complete Product Specification
### AI-Powered Developer Team Intelligence Platform

| Field | Value |
|---|---|
| Document | DevPulse Master Product Specification |
| Version | 1.0 |
| Classification | Confidential |
| Contents | Product Scope, Idea, Feature Breakdown, Flowcharts |
| Modules | 15 Modules \| 340+ Features \| 63 Flowcharts |
| Source | Synthesised from Claude + DeepSeek analysis |
| Privacy Model | Hybrid — Manager aggregates by default, individual by consent |
| AI Layer | Provider-agnostic (abstracted interface) |

---

## Table of Contents

- Product Overview
  - What is DevPulse?
  - Core Design Principles
  - Primary Personas
  - Architecture Overview
  - Phase 2 Scope
- Module 1: Onboarding and Workspace Setup
  - 1.1 Workspace Creation
  - 1.2 Admin Profile Setup
  - 1.3 Consent and Privacy Onboarding
  - 1.4 Git Platform Connection
  - 1.5 Repository Selection
  - 1.6 Team Member Setup
  - 1.7 Project Setup
  - 1.8 Data Privacy Filters
  - 1.9 Report Schedule Configuration
- Module 2: Data Ingestion and Sync Engine
  - 2.1 Webhook Registration
  - 2.2 Event Types Captured
  - 2.3 Historical Backfill
  - 2.4 Sync Status
  - 2.5 Data Normalization
  - 2.6 Commit Classification Engine
  - 2.7 Data Storage Rules
- Module 3: Metrics Computation Engine
  - 3.1 Commit-Level Metrics
  - 3.2 Developer Daily Aggregates
  - 3.3 Developer Weekly Aggregates
  - 3.4 Project Aggregates
  - 3.5 Team Aggregates
  - 3.6 Commit Context Score
- Module 4: AI Insights Engine
  - 4.1 AI Provider Architecture
  - 4.2 Daily Insight Generation
  - 4.3 Developer Insights
  - 4.4 Project Insights
  - 4.5 Team Insights
  - 4.6 Forecasting
  - 4.7 Manager NL Query
  - 4.8 Quality Controls
  - 4.9 Insight History
- Module 5: Daily Report Engine
  - 5.1 Report Generation
  - 5.2 Manager Daily Digest
  - 5.3 Developer Daily Card
  - 5.4 Report Delivery
  - 5.5 Weekend and Holiday Handling
- Module 6: Weekly Narrative and Digest
  - 6.1 Generation
  - 6.2 Manager Weekly Summary
  - 6.3 Developer Weekly Narrative
  - 6.4 Team Heartbeat Summary
- Module 7: KPI Dashboard
  - 7.1 Layout
  - 7.2 Team KPIs
  - 7.3 Individual KPIs
  - 7.4 Project KPIs
  - 7.5 Comparative Views
  - 7.6 Leaderboard
- Module 8: Anomaly Detection
  - 8.1 Inactivity Detection
  - 8.2 Unusual Activity
  - 8.3 PR Anomalies
  - 8.4 Project Anomalies
  - 8.5 Notification
- Module 9: Developer Personal View
  - 9.1 Personal Dashboard
  - 9.2 My Week in Code
  - 9.3 Transparency Mode
  - 9.4 Goal Setting
  - 9.5 Kudos
  - 9.6 Skill Profile
- Module 10: Notifications and Alerts
  - 10.1 Notification Types
  - 10.2 Channels
  - 10.3 Preferences
  - 10.4 History
- Module 11: Settings and Administration
  - 11.1 Workspace Settings
  - 11.2 Member Management
  - 11.3 Consent Management
  - 11.4 Repo and Project Management
  - 11.5 Integration Management
  - 11.6 AI Settings
  - 11.7 Report Settings
  - 11.8 Audit Log
- Module 12: Billing and Subscription
  - 12.1 Plans
  - 12.2 Trial
  - 12.3 Plan Enforcement
  - 12.4 Payment
- Module 13: Reporting and Export
  - 13.1 Report History
  - 13.2 Export Options
  - 13.3 Scheduled Export
  - 13.4 Shareable Snapshots
- Module 14: Authentication and Security
  - 14.1 Auth Methods
  - 14.2 Password Management
  - 14.3 Two-Factor Authentication
  - 14.4 Session Management
  - 14.5 Data Security
  - 14.6 Privacy and Compliance
  - 14.7 Access Control Matrix
- Module 15: Team Health and Collaboration
  - 15.1 Team Pulse Dashboard
  - 15.2 Collaboration Graph
  - 15.3 Bottleneck Detection
  - 15.4 Workload Balance
  - 15.5 Kudos Aggregation
- Flowcharts — All 63 Flows
  - Master module flows (15)
  - Sub-section flows (47)
  - Cross-module consent enforcement flow (1)
- Appendix
  - A: Open Items
  - B: Phase 2 Items
  - C: Score Comparison

---

## Product Overview

### What is DevPulse?

DevPulse is an AI-powered developer team intelligence platform that connects to GitHub and GitLab, ingests commit, pull request, and review activity, computes quality-aware metrics, and surfaces actionable insights for both engineering managers and developers.

DevPulse is not a surveillance tool. It is a coaching and clarity platform built on a hybrid privacy model: managers see team-level aggregates by default, and individual drill-down data is accessible only when a developer has granted explicit consent.

### Core Design Principles

- Quality over quantity: the Commit Context Score replaces raw commit counting with a weighted, explainable composite signal
- Hybrid privacy: aggregate visibility by default, individual visibility by consent
- Developer trust: developers are participants in the platform, not subjects of it
- AI as coach: insights are constructive, non-punitive, and always linked to underlying data
- Provider-agnostic AI: the AI layer is abstracted — no single vendor is hardcoded
- Buildable spec: every feature is defined to a level where engineering can act on it

### Primary Personas

| Persona | Role | Default Visibility | Primary Value |
|---|---|---|---|
| Engineering Manager | Buys and configures DevPulse | Team aggregates, project KPIs, anomaly flags | Team health, risk detection, AI coaching drafts |
| Developer | Uses personal view, grants consent for individual data sharing | Own data only by default | Personal growth, transparency, weekly narrative |
| Admin | Workspace configuration and billing | All settings, no developer data by default | Setup, integrations, access control |

### Architecture Overview

DevPulse operates in five distinct layers:

- Ingestion Layer: webhooks and historical backfill from GitHub and GitLab
- Normalization Layer: unified event schema, identity resolution, deduplication
- Computation Layer: raw metrics, derived KPIs, Commit Context Score
- AI Layer: provider-agnostic interface, insight generation, narrative synthesis, NL query
- Delivery Layer: dashboards, reports, notifications, developer personal view

### Problem Statement

Engineering managers lack visibility into how their teams are actually working — not how much code is written, but whether the work is consistent, high-quality, collaborative, and sustainable. Existing tools either count raw commits (misleading) or require expensive enterprise procurement. DevPulse fills the gap: a lightweight, privacy-respecting, AI-powered intelligence layer on top of the Git platforms teams already use.

### Target Market

| Segment | Description | Entry Plan |
|---|---|---|
| Small engineering teams | 3-10 developers, single product | Free or Starter |
| Mid-size product companies | 10-20 developers, multiple repos | Growth |
| Consultancies and agencies | Multiple client teams, white-label reporting | Phase 2 |

### Phase 2 Scope — Excluded from v1

- Agency and white-label multi-team management
- Slack and Microsoft Teams bot integration
- CI/CD pipeline status ingestion (GitHub Actions, GitLab CI, Jenkins)
- Issue tracker deep linking (Jira, Linear, GitHub Issues)
- Public REST API with scoped tokens and Zapier/Make integration
- Sprint retrospective automation
- External anonymised benchmarking

---

## Module 1: Onboarding and Workspace Setup

Module 1 governs all onboarding flows from first workspace creation through to the product being ready for daily use. It includes the privacy consent model that governs all downstream modules.

### 1.1 Workspace Creation

- Admin enters workspace name, selects timezone, and optionally adds an industry tag
- System generates a unique workspace slug on creation
- Logo upload supported for workspace branding — used in reports and email headers
- Workspace name and logo editable post-creation

### 1.2 Admin Profile Setup

- Full name, work email, role label, and notification preferences captured at setup
- Password setup or Google SSO option at registration
- Profile editable from account settings at any time

### 1.3 Consent and Privacy Onboarding

- When a developer is invited, they receive an invitation email explaining: what data is collected, how it is used, who can see it by default, and how to grant or revoke consent
- Developer must explicitly accept the invitation before any of their activity is tracked or displayed
- Developer can pause tracking at any time — pause suppresses all data collection including webhooks
- Manager sees only team-level aggregates for developers who have not granted individual consent
- Individual drill-down is unlocked only when the developer grants consent
- Consent is scoped: developer can grant consent for metrics independently of AI narrative sharing
- Consent state displayed on the team member list for admin visibility
- All consent state changes recorded in audit log with timestamp
- Admin can resend consent invitation but cannot override a developer's consent decision

### 1.4 Git Platform Connection

- Connect GitHub via OAuth at organisation level or personal account level
- Connect GitLab via OAuth or Personal Access Token at group level or personal level
- Support multiple GitHub organisations and multiple GitLab groups simultaneously
- Each connected platform displays: Connected, Token Expired, or Webhook Error health badge
- Re-authentication flow triggered automatically when token expires — admin notified
- Disconnect and reconnect supported without data loss

### 1.5 Repository Selection

- All accessible repositories listed and filterable by platform and name after connection
- Admin selects which repositories to monitor — unselected repos are not tracked
- Repositories tagged by platform source: GitHub or GitLab
- Option to include or exclude archived repositories
- Repositories can be added or removed at any time without resetting historical data
- Bot accounts and automated commit authors can be flagged and excluded

### 1.6 Team Member Setup

- Invite members by email individually or via CSV bulk upload
- Pending invite list with resend and revoke options
- Each member mapped to GitHub username and/or GitLab username
- Handles cases where a person has different usernames on each platform
- Role assigned per member at invite time: Admin, Manager, Developer
- Role editable post-onboarding by Admin
- Members with multiple Git identities can have additional identities linked manually

### 1.7 Project Setup

- Admin creates named projects within the workspace
- One or more repositories assigned to each project
- Team members assigned to each project
- A repository can belong to multiple projects
- A member can belong to multiple projects

### 1.8 Data Privacy Filters

- Exclude specific file paths or patterns (e.g. package-lock.json, generated files)
- Exclude specific file extensions
- Set a minimum change threshold — commits below this excluded from metrics (default: 1 line)
- Exclusion rules applied globally or per repository

### 1.9 Report Schedule Configuration

- Set daily report delivery time per workspace timezone
- Choose delivery channel: email, in-app, or both
- Set which days reports are generated: weekdays only or all days
- Set weekly digest day (default Friday)
- Holiday calendar: admin inputs non-working dates with reason labels

---

## Module 2: Data Ingestion and Sync Engine

Module 2 governs how DevPulse collects, validates, deduplicates, classifies, and stores all raw activity data from connected Git platforms.

### 2.1 Webhook Registration

- Webhooks auto-registered on all selected GitHub repositories upon connection
- Webhooks auto-registered on all selected GitLab repositories upon connection
- Webhook secret validation enforced on all incoming payloads
- Webhook failure detection: retry queue with exponential backoff — 3 retries over 30 minutes
- Webhook health status displayed per repository in Integration Management

### 2.2 Event Types Captured

- Push events — commits
- Pull request / Merge request: opened, updated, merged, closed
- Branch created, branch deleted
- Tag created
- PR / MR review submitted
- PR / MR comment added
- Force push — captured and flagged separately as a critical event
- Commit-to-issue references captured via regex pattern matching on commit messages

### 2.3 Historical Backfill

- On first connection, system pulls last 90 days of commit and PR history via API polling
- Backfill depth configurable by admin: 30, 60, or 90 days
- Backfill progress displayed as a progress indicator during onboarding
- Backfill runs in background — dashboard accessible during backfill
- Backfill uses incremental API fetching to stay within platform rate limits

### 2.4 Sync Status

- Per-repository last sync timestamp displayed in Integration Management
- Per-platform connection health badge: Healthy, Degraded, Failed
- Manual resync trigger available per repository
- Error log: timestamp, event type, failure reason, retry count
- Background polling job runs every 15 to 60 minutes (configurable) as webhook fallback

### 2.5 Data Normalization

- All events from GitHub and GitLab mapped to a unified internal event schema
- Author identity resolved using mapped usernames from Module 1.6
- Unresolved commit authors flagged in error log and attributed to Unresolved bucket
- Timestamps normalized to workspace timezone
- Duplicate event detection on: platform event ID + author + timestamp

### 2.6 Commit Classification Engine (AI-Assisted)

- Each commit classified into: Feature, Bugfix, Refactor, Test, Documentation, Chore
- Classification performed by lightweight AI model call per commit
- Classification confidence score stored alongside each tag
- Low-confidence classifications displayed with qualifier in reports
- Admin can override a classification manually — correction stored for future tuning

### 2.7 Data Storage Rules

- Raw events stored as-is for audit and potential reprocessing
- Processed aggregates stored separately for fast dashboard queries
- No source code content ever stored — metadata only: author, timestamp, file paths, line counts
- Data retention period configurable: default 12 months
- On retention expiry, raw events deleted; aggregates retained for trend continuity

---

## Module 3: Metrics Computation Engine

Module 3 defines every metric DevPulse computes, from individual commit-level signals to the proprietary Commit Context Score composite metric.

### 3.1 Commit-Level Metrics

- Lines added, lines removed, net lines changed
- Files added (new files), files modified, files deleted, files renamed
- Commit message character length
- Commit hour of day, commit day of week
- Branch target classification: main, release, feature, hotfix, other
- Commit intent tag (from classification engine)
- Issue reference detected: yes or no

### 3.2 Developer Daily Aggregates

- Total commits, total lines added, total lines removed, total files touched
- Unique repositories touched, unique projects touched
- Active working window: first to last commit timestamp that day
- PRs opened, PRs merged, PR reviews submitted, PR comments made
- Average commit message length, commit intent distribution

### 3.3 Developer Weekly Aggregates

- All daily metrics summed and averaged across the week
- Consistency score: how evenly distributed activity was across active days
- Busiest day, most active repository, most active project
- Streak count: consecutive active days including across week boundaries
- Commit intent distribution for the week

### 3.4 Project Daily and Weekly Aggregates

- Total commits, total lines changed, active contributor count
- PRs opened, merged, closed; branches created
- Average PR cycle time, oldest open PR age in days
- Commit intent distribution, concentration index (% commits from top contributor)

### 3.5 Team Daily and Weekly Aggregates

- Total commits, total lines changed, active and inactive member count
- Bus factor: number of members responsible for 80% of commits
- Collaboration density: count of cross-member PR reviews
- PR merge rate: merged / total opened; average PR cycle time

### 3.6 Commit Context Score (Proprietary)

- Proprietary quality-aware composite metric expressed as 0 to 100
- Computed on a trailing 14-day window per developer per day
- Consistency sub-score (25%): regularity of commits — rewards steady daily contribution
- Depth sub-score (20%): avg lines per commit — penalises trivial and oversized commits
- Message Quality sub-score (20%): AI-assessed clarity and intent of commit messages
- Review Participation sub-score (20%): PRs reviewed versus PRs authored ratio
- Spread sub-score (15%): variety of files and modules touched versus concentrated churn
- Score trend available for 7-day and 30-day windows
- Full breakdown always visible to developer in Transparency Mode
- Manager sees score trend always; sub-score breakdown only with individual consent
- Metric weights configurable by admin per workspace
- Score presented as card with badges — not a ranked list

#### Commit Context Score — Sub-Score Reference Table

| Sub-Score | Weight | What It Measures | Penalises |
|---|---|---|---|
| Consistency | 25% | Regularity over trailing 14 days | Burst-then-silence patterns |
| Depth | 20% | Avg lines changed per commit | Trivially small and abnormally large commits |
| Message Quality | 20% | AI-assessed commit message clarity | Short, vague, context-free messages |
| Review Participation | 20% | PRs reviewed vs PRs authored | Authors who never review others |
| Spread | 15% | Variety of files and modules touched | Concentrated churn on single file |

---

## Module 4: AI Insights Engine

Module 4 governs all AI-powered features: insight generation, narrative synthesis, commit classification, forecasting, and the manager natural language query interface. The AI layer is fully provider-agnostic.

### 4.1 AI Provider Architecture

- Provider-agnostic internal interface with standardised method signatures
- Any LLM provider configurable behind the interface — no vendor hardcoded
- All AI calls made server-side — no API keys exposed to client
- Prompt templates versioned and stored in configuration
- Provider swap requires only configuration change, no code changes
- AI feature toggle available at workspace level

### 4.2 Daily Insight Generation

- Runs automatically after daily metrics are computed
- Insights generated per developer, per project, and at team level
- Each insight tagged: type (recognition/flag/suggestion/anomaly), severity (info/warning/critical), subject
- Insights not generated for developers with fewer than 3 active days of data in window

### 4.3 Developer Insights

- Recognition: identifies genuine positive patterns
- Pattern insight: recurring behaviours worth a manager check-in (e.g. late-night commits)
- Commit quality insight: week-over-week decline in message quality score
- Collaboration insight: imbalance between PRs authored and PRs reviewed
- Anomaly: inactive for 2+ working days after period of high activity
- Named insights surfaced to manager only if developer has granted individual consent

### 4.4 Project Insights

- Velocity insight: commit rate change week over week with % delta
- Concentration risk: single developer over 80% of commits in 7-day window
- PR bottleneck: PRs open beyond threshold with no review activity
- Momentum insight: 3+ consecutive weeks of increasing commits
- Inactivity flag: zero commits for 3+ consecutive working days

### 4.5 Team Insights

- Collaboration pattern: parallel versus cross-collaborative work assessment
- Load imbalance: disproportionate commit concentration among few developers
- Velocity trend: sustained team-wide acceleration or deceleration
- PR health summary: review rate, cycle time, backlog growth

### 4.6 Forecasting

- Project pace forecast: sustainable, declining, or accelerating — with confidence level
- Inactivity risk: developers with declining trend over 2+ consecutive weeks
- PR backlog forecast: flags when open rate consistently exceeds merge rate
- All forecasts include confidence level: high, medium, or low
- Forecasts recomputed weekly

### 4.7 Manager Natural Language Query

- Chat-style interface for plain English queries about team data
- Example: 'Who contributed most to the payment module this month?'
- Example: 'Show me team velocity over the last 4 weeks'
- AI translates query to data retrieval and returns conversational answer with numbers
- Query results include underlying data points
- Consent model enforced: non-consented developers return aggregate answers only
- Query history saved per manager session

### 4.8 Insight Quality Controls

- Every insight linked to the underlying data that triggered it
- Manager can mark insight as inaccurate — feedback stored for prompt tuning
- Low-confidence insights labeled explicitly
- Tone guardrail: constructive, non-punitive language enforced via system prompt
- Manager can edit AI-drafted coaching messages before sharing with developer
- Insight sensitivity configurable: conservative or standard

### 4.9 Insight History

- All generated insights stored with timestamp
- Filterable by type, severity, developer, project, and date range
- Weekly insight summary: count of flags, recognitions, and suggestions

---

## Module 5: Daily Report Engine

### 5.1 Report Generation

- Daily report triggered automatically at configured workspace delivery time
- One report per workspace per day
- Covers previous calendar day, or most recent active day if weekend-skip enabled
- Report generation states: Pending, Generating, Delivered, Failed
- On failure: admin notified, report enters retry queue

### 5.2 Manager Daily Digest

- Header: active member count, total commits, total lines changed, date
- Per-member section (individual consent required): name, score, commits, lines, files, projects, PRs, working window, one-line AI summary, flags
- Aggregate row for non-consented developers: combined metrics, no names
- Project summary: per-project contributor count, commit count, PR status
- Highlight of the day: top project, top contributor if consented
- Risk flags section: critical anomalies from anomaly detection engine

### 5.3 Developer Daily Card

- Personal view of developer's own day — always visible, never shared without consent
- Metrics: commits, lines added/removed, files, projects, PRs, busiest hour
- One-line AI summary in second person
- Weekly streak status
- Commit Context Score with sub-score breakdown

### 5.4 Report Delivery

- Email delivery with HTML formatted report and inline charts
- In-app notification with link to full report
- Slack delivery (Phase 2)
- Report accessible in history for configured retention period
- Report exportable as PDF

### 5.5 Weekend and Holiday Handling

- Configurable: skip report on days with zero team activity
- Holiday calendar applied — no inactivity flags on declared holidays
- Weekend activity captured and included in Monday report if configured
- Leave input: developer marks leave — inactivity flags suppressed, visible to admin

---

## Module 6: Weekly Narrative and Digest

### 6.1 Weekly Digest Generation

- Generated automatically on configured digest day (default Friday evening)
- Covers Monday to the configured digest day, or a custom range

### 6.2 Manager Weekly Summary

- Team velocity trend: this week vs last week vs 4-week rolling average
- Top contributor of the week by Commit Context Score — not raw commits
- Most improved developer: biggest positive score change (consent required to name)
- Project momentum summary: accelerated and slowed projects
- PR health: average cycle time, oldest unmerged PR, review participation rate
- Week-over-week comparison chart data

### 6.3 Developer Weekly Narrative

- AI-generated paragraph in plain English about the developer's week
- Covers: what was worked on, consistency, collaboration, notable patterns
- Written in second person, always constructive in tone
- Includes one actionable suggestion based on developer's own data
- Developer always receives own narrative
- Manager can view only if individual consent granted
- Developer can share weekly card as image — explicit and developer-controlled

### 6.4 Team Heartbeat Summary

- Composite team energy score for the week
- Assessment: did team work in sync or independently
- Flag if any member had 3+ consecutive zero-activity days (consent governs naming)
- Collaboration graph: who reviewed whose PRs — consent governs name vs pseudonym display

---

## Module 7: KPI Dashboard

### 7.1 Dashboard Layout

- Date range selector: today, last 7 days, last 30 days, custom range
- Filter by project, developer, or repository
- View toggle: team view, individual view, project view
- AI Today's Pulse summary card at top of team view
- Drag-and-drop widget layout — managers save multiple custom configurations

### 7.2 Team KPIs

- Total commits, total lines changed, active days percentage
- Bus factor trend chart, collaboration density score
- Average PR cycle time, PR merge rate
- Team Commit Context Score average
- Commit intent distribution: feature / bugfix / refactor / test / docs / chore

### 7.3 Individual KPIs

- Requires individual consent — without consent, manager sees score trend only
- Commit frequency chart (daily bar), lines changed chart (stacked add/remove)
- Commit Context Score trend line
- Active hours heatmap: day of week vs hour of day
- PR authored vs reviewed ratio, streak record and current streak
- Most active project, consistency rating: Steady / Burst / Irregular
- Commit intent breakdown for the period

### 7.4 Project KPIs

- Commit velocity chart, contributor activity chart stacked by developer
- PR cycle time trend, open PR aging list sorted by days open
- Lines changed by contributor, project Commit Context Score aggregate
- Inactive days count, file change heatmap, commit intent distribution

### 7.5 Comparative Views

- Developer comparison: 2-5 developers side by side — consent required for each
- Project comparison: 2-3 projects, velocity and PR health
- Period comparison: any two date ranges for same developer or project
- All views normalised to working days

### 7.6 Leaderboard

- Weekly leaderboard by Commit Context Score — not raw commit count
- Displayed as card view with badges — not a ranked list
- Top 3 contributors highlighted with achievement badges
- Configurable: admin can disable leaderboard entirely
- Only shows developers who have granted individual consent

---

## Module 8: Anomaly Detection

### 8.1 Inactivity Detection

- Flag developer with zero commits for 2+ consecutive working days (threshold configurable)
- Suppress flag if developer has PR, review, or comment activity that day
- Suppress flag if developer is on leave or it is a declared holiday
- Named alerts only if developer has granted individual consent

### 8.2 Unusual Activity Detection

- Abnormally large commit: diff exceeds 10x developer's 30-day personal average
- Force push to main or protected branch — critical flag, immediate notification
- Commits outside developer's established working hours — info flag
- Sudden spike in file deletions — warning flag
- Revert commit detected — logged, classified as chore

### 8.3 PR Anomalies

- PR open beyond configurable threshold with no review activity (default 72 hours)
- PR with more than 10 review cycles — complexity or conflict flag
- PR merged without any review — process risk warning
- PR closed without merge after 5+ days — info flag
- PR merge conflict detected on push — project-level info flag

### 8.4 Project Anomalies

- Zero commits for 3+ consecutive working days on active project
- Single developer contributing more than 80% of commits in 7-day window
- Sudden drop in active contributor count

### 8.5 Anomaly Notification

- Critical: immediate email to admin and manager (force push, PR merged without review)
- Warning: queued for daily report risk flags section
- Info: added to anomaly log only, no notification
- Full anomaly log in dashboard, filterable by type, severity, project, date
- Admin configures which anomaly types trigger immediate notifications

---

## Module 9: Developer Personal View

Module 9 is the developer's private space. All features in this module are visible only to the developer unless they explicitly choose to share.

### 9.1 Personal Dashboard

- Summary cards: commits this week, lines changed, Commit Context Score, current streak
- Activity heatmap (GitHub style, last 90 days)
- Daily activity chart, PR activity summary (opened/reviewed/merged)
- Commit intent breakdown — personal view of how time was spent
- All data private — manager cannot see this view

### 9.2 My Week in Code

- AI-written narrative in second person every week
- Covers: what was built, consistency, collaboration, one actionable suggestion
- No raw line counts — focus on impact and pattern
- Includes: busiest day, most active project, total commits, streak badge
- Gentle nudge if late-night or every-weekend pattern detected
- Developer can optionally share as image — explicit and developer-controlled

### 9.3 Transparency Mode

- Full Commit Context Score breakdown always available to developer
- Each sub-score displayed with the specific underlying data
- Developer can see what triggered any flag about them
- Developer can add a contextual note to any flag — private by default
- Developer can choose to share a note with the manager

### 9.4 Personal Goal Setting

- Developer sets private weekly goals (commit frequency, PR review count, etc.)
- Progress tracked automatically with simple progress indicator
- No manager visibility — strictly private
- AI provides optional encouragement at mid-week

### 9.5 Kudos and Peer Recognition

- One-click kudos on a colleague's PR or commit — visible inside the tool
- Kudos received aggregated in personal dashboard and weekly summary
- Kudos given and received shown in team collaboration section
- Kudos are workspace-visible — not private

### 9.6 Skill and Focus Profile

- AI derives focus profile from commit history: e.g. refactoring specialist, frontend-focused
- Shown as radar chart with up to 5 focus dimensions
- Profile evolution shown over time — encourages breadth
- Private by default — developer can choose to share with manager

---

## Module 10: Notifications and Alerts

### 10.1 Notification Types

| Notification | Trigger | Default Channel | Urgency |
|---|---|---|---|
| Daily report ready | Report generated | Email + In-app | Normal |
| Weekly digest ready | Digest generated | Email + In-app | Normal |
| Critical anomaly | Force push / PR merged no review | Email (immediate) | Critical |
| Warning anomaly | Inactivity, large diff, PR stale | Daily report | Warning |
| PR stale alert | PR exceeds open duration with no review | Email + In-app | Warning |
| New AI insight | High-value insight outside report cycle | In-app | Normal |
| Repo sync failure | Webhook or polling failure | Email to admin | Warning |
| Leave acknowledged | Developer marks leave | In-app to admin | Normal |

### 10.2 Notification Channels

- In-app notification centre with read/unread state and full history
- Email notifications with HTML formatting
- Slack and Microsoft Teams integration (Phase 2)

### 10.3 Notification Preferences

- Per-user control: each user selects which notification types to receive
- Per-channel control: email vs in-app set independently per notification type
- Quiet hours: no notifications delivered outside configured working hours
- Frequency control: immediate vs batched daily digest for non-critical notifications

### 10.4 Notification History

- All notifications stored and accessible in-app
- Filterable by type, date, and read status
- Mark all as read option
- Notifications retained for 90 days

---

## Module 11: Settings and Administration

### 11.1 Workspace Settings

- Workspace name, logo, timezone
- Working days configuration, holiday calendar with reason labels
- Data retention period: configurable 3 to 24 months
- Delete workspace: requires typed confirmation, triggers data export

### 11.2 Member Management

- View all members: role, platform usernames, consent state, last active
- Edit role, remove member (data retained), re-invite, transfer admin role
- View and manage leave entries per member
- All changes logged in audit log

### 11.3 Consent Management

- View consent state: not invited / pending / accepted no consent / individual consent
- Admin can resend consent invitation
- Admin cannot override developer consent decision
- All consent changes auto-logged with timestamp

### 11.4 Repository and Project Management

- Add or remove repositories — historical data retained
- Edit project name, repos, members; archive project; delete with 30-day grace period

### 11.5 Integration Management

- View platform health, reconnect expired tokens, view webhook status
- Disconnect platform: data retained, webhooks deregistered
- View and manage data exclusion rules

### 11.6 AI Settings

- Toggle all AI features on or off for workspace
- Select insight frequency: daily, weekly, or both
- Insight sensitivity: conservative or standard
- Manage feedback on inaccurate insights

### 11.7 Report Settings

- Configure daily report delivery time and weekly digest day
- Choose report recipients per project
- Configure which sections appear in daily report
- Toggle developer daily card on or off
- Configure scheduled CSV export: weekly or monthly by email

### 11.8 Audit Log

- Records: report views, consent changes, role changes, integration events, setting changes
- Filterable by actor, action type, and date range
- Retained for 12 months, exportable as CSV

---

## Module 12: Billing and Subscription

### 12.1 Plans

| Feature | Free | Starter ($29/mo) | Growth ($59/mo) |
|---|---|---|---|
| Developers | Up to 3 | Up to 10 | Up to 20 |
| Repositories | 1 | Unlimited | Unlimited |
| Daily reports | No | Yes | Yes |
| Weekly digest | Basic only | Yes | Yes |
| AI insights | No | Team-level only | Full incl. individual |
| Forecasting | No | No | Yes |
| Anomaly detection | No | Basic | Full |
| Developer personal view | No | No | Yes |
| NL query interface | No | No | Yes |
| PDF export | No | No | Yes |
| Scheduled CSV export | No | No | Yes |
| Skill and focus profile | No | No | Yes |
| Custom metric weights | No | No | Yes |

### 12.2 Trial

- 14-day free trial of Growth plan, no credit card required
- Trial countdown shown persistently in dashboard header
- Reminder at 7 days and 2-day warning before trial ends
- Graceful downgrade to Free if no plan selected — features hidden, not broken
- Data retained on downgrade — accessible immediately on upgrade

### 12.3 Plan Enforcement

- Developer seat limit enforced at invite step
- Repository limit enforced at repository selection step
- AI features hidden on ineligible plans with contextual upgrade prompt
- No hard errors — always a graceful message with upgrade path

### 12.4 Payment

- Stripe integration for payment processing
- Monthly and annual billing — annual: 10 months price (2 months free)
- Card management: add, remove, set default
- Invoice auto-generated and emailed on each billing date
- Failed payment: 3 retries over 7 days, email on each failure
- All retries fail: downgrade to Free with grace period warning

---

## Module 13: Reporting and Export

### 13.1 Report History

- All daily reports in chronological list, all weekly digests listed separately
- Filter by date range, developer, and project
- Reports retained for configured data retention period

### 13.2 Export Options

- Export any daily report or weekly digest as PDF
- Export raw metrics as CSV with configurable date range
- Export developer summary, project summary, and anomaly log as CSV

### 13.3 Scheduled Export

- Configure weekly or monthly CSV export delivered by email automatically
- Recipient, frequency, and content scope configurable
- Available on Growth plan only

### 13.4 Shareable Snapshots

- Generate a read-only shareable link to a dashboard view
- Snapshot is time-stamped and does not update after generation
- Link expires after 30 days unless extended
- Snapshot respects consent model — no individual data for non-consented developers

---

## Module 14: Authentication and Security

### 14.1 Authentication Methods

- Email and password login
- Google SSO
- Magic link login (passwordless): link sent to email, expires in 15 minutes
- Remember me option: session extended to 30 days

### 14.2 Password Management

- Minimum: 8 characters, 1 uppercase, 1 number, 1 special character
- Password reset via email link — expires in 60 minutes
- Password change requires current password confirmation
- Last 5 passwords cannot be reused

### 14.3 Two-Factor Authentication

- TOTP-based 2FA: Google Authenticator and Authy compatible
- Optional for Developer, strongly recommended for Manager and Admin
- Admin can enforce mandatory 2FA for Manager and Admin roles
- Recovery codes generated at setup — downloadable once
- Recovery code use triggers mandatory rotation

### 14.4 Session Management

- Active sessions list: device, browser, location, last active
- Revoke individual session or all other sessions
- Session timeout: auto-logout after configurable inactivity period (default 7 days)

### 14.5 Data Security

- All data encrypted at rest using AES-256
- All data encrypted in transit using TLS 1.2 or higher
- API keys, OAuth tokens, PATs stored in secure secrets vault — never plain text
- No source code content ever stored — metadata only, enforced at ingestion layer

### 14.6 Privacy and Compliance

- GDPR compliance: data export (Article 20) and deletion (Article 17) handling
- Data processing agreement available for EU customers
- Developer data deletion: all attributable data purged within 30 days
- Anonymisation controls: workspace admin can enable pseudonymised display names

### 14.7 Access Control Matrix

| Capability | Developer | Manager | Admin |
|---|---|---|---|
| View own personal dashboard | Yes | N/A | N/A |
| View team aggregate KPIs | Yes (read-only) | Yes | Yes |
| View individual KPIs — consented | No | Yes | Yes |
| View individual KPIs — non-consented | No | No | No |
| Receive reports | Personal card only | Yes | Yes |
| Configure workspace settings | No | No | Yes |
| Manage members and roles | No | No | Yes |
| View audit log | No | No | Yes |
| Access billing | No | No | Yes |
| Use NL query interface | No | Yes | Yes |
| Edit AI insight sensitivity | No | No | Yes |

---

## Module 15: Team Health and Collaboration

### 15.1 Team Pulse Dashboard

- Aggregate view — no individual names, visible to all workspace members
- Cycle time distribution chart across all open and recently closed PRs
- Throughput variation: week-over-week commit and merge rate
- Work in progress indicator: total open PR count across all projects
- Team energy score: composite of activity level, consistency, collaboration density

### 15.2 Collaboration Graph

- Shows PR review relationships: who reviews whose work
- Pseudonyms by default — names shown only with consent
- Identifies review silos: developers who only review within a sub-team
- Identifies review bottlenecks: developers whose PRs are rarely reviewed

### 15.3 Bottleneck Detection

- PRs stuck in review beyond configured threshold
- Single developer become merge blocker: all PRs waiting on one reviewer
- Single developer is only active contributor on a critical project

### 15.4 Workload Balance Insights

- AI analysis of commit and PR distribution across team members
- Suggestion when distribution is significantly uneven — framed as team observation
- Quiet period alert: entire team near-zero activity on working day

### 15.5 Kudos Aggregation

- Team-level kudos summary in weekly digest: most given, most received
- Kudos visible in Team Pulse view as positive signal
- Kudos history accessible per developer in personal view

---

## Flowcharts — Module 1: Onboarding and Workspace Setup

### MASTER FLOW — Module 1

```
START: New User Arrives
|
v
[Enter Workspace Name / Timezone / Industry Tag]
|
v
[System Generates Workspace Slug]
|
v
[Upload Logo?]
YES --> [Store Logo] NO --> Continue
|
v
[Admin Profile Setup: Name, Email, Role, Notifications]
|
v
[Auth: Google SSO OR Password]
|
v
[Connect Git Platform: GitHub / GitLab / Both]
|
v
[Select Repositories to Monitor]
|
v
[Configure Data Privacy Filters]
|
v
[Invite Team Members]
|
v
[Create Projects]
|
v
[Configure Report Schedule]
|
v
WORKSPACE READY
```

### 1.1 Workspace Creation

```
START
|
v
[Admin enters Workspace Name]
|
v
[Admin selects Timezone]
|
v
[Add Industry Tag?]
YES --> [Store Tag] NO --> Continue
|
v
[System generates unique Workspace Slug]
|
v
[Upload Logo?]
YES --> [Validate format/size]
VALID --> [Store logo]
INVALID --> [Show error, re-upload]
NO --> Continue
|
v
[Workspace Created]
[Name and Logo editable post-creation]
|
v
END
```

### 1.2 Admin Profile Setup

```
START
|
v
[Enter: Full Name, Work Email, Role Label, Notification Prefs]
|
v
[Choose Auth Method]
GOOGLE SSO --> [Initiate Google OAuth]
SUCCESS --> [Profile Created]
FAILURE --> [Show error, retry]
PASSWORD --> [Enter Password]
Meets requirements? YES --> [Profile Created]
NO --> [Show requirements, retry]
|
v
[Profile editable from Account Settings anytime]
|
v
END
```

### 1.3 Consent and Privacy Onboarding

```
START: Admin invites Developer
|
v
[System sends Invitation Email]
[Email explains: data collected, usage, visibility, consent rights]
|
v
[Developer receives email and clicks link]
|
v
[Developer accepts?]
NO --> [Invitation remains pending]
[Admin can resend - cannot override]
[No data collected until accepted]
YES --> [Developer chooses consent level]
AGGREGATE ONLY --> [Manager sees team-level data only]
INDIVIDUAL CONSENT -> [Manager sees individual metrics]
|
v
[Consent state recorded + visible to Admin on member list]
[Change recorded in Audit Log with timestamp]
|
v
[Developer can pause tracking at any time]
PAUSE --> [All data collection stops including webhooks]
RESUME --> [Data collection resumes]
|
v
[Developer can modify consent scope at any time]
|
v
END
```

### 1.4 Git Platform Connection

```
START
|
v
[Select platform: GitHub / GitLab / Both]
|
GITHUB --> [OAuth: Org-level or Personal]
[Connection health check]
HEALTHY --> [Badge: Connected]
EXPIRED --> [Badge: Token Expired - notify admin]
FAILED --> [Badge: Webhook Error]
|
GITLAB --> [OAuth or PAT: Group-level or Personal]
[Same health check states]
|
v
[Token expiry detected?]
YES --> [Auto-trigger re-auth flow, notify admin]
|
v
[Admin disconnects?]
YES --> [Webhooks deregistered, historical data retained]
|
v
END
```

### 1.5 Repository Selection

```
START: Post platform connection
|
v
[System lists all accessible repos, filterable by platform/name]
|
v
[Admin selects repos to monitor]
[Each repo tagged: GitHub or GitLab]
|
v
[Include archived repos? YES/NO]
|
v
[Flag bot accounts for exclusion? YES/NO]
|
v
[Repos saved to monitoring list]
|
v
[Admin modifies later?]
ADD --> [New repo added, backfill initiated]
REMOVE --> [Repo removed, historical data retained]
|
v
END
```

### 1.6 Team Member Setup

```
START
|
v
[Invite method?]
INDIVIDUAL --> [Enter email]
CSV BULK --> [Upload CSV] --> [Validate] --> VALID/INVALID
|
v
[For each member:]
[Map GitHub username + GitLab username]
[Handle different usernames per platform]
[Multiple Git identities? --> Link manually]
|
v
[Assign Role: Admin / Manager / Developer]
|
v
[Send invitation email with consent explanation]
|
v
[Invite pending? --> Pending list: Resend / Revoke available]
|
v
[Member accepts? YES --> Active NO --> Remains pending]
|
v
[Role editable by Admin post-onboarding]
|
v
END
```

### 1.7 Project Setup

```
START
|
v
[Admin creates Project with a name]
|
v
[Assign repos (a repo can belong to multiple projects)]
|
v
[Assign team members (a member can belong to multiple projects)]
|
v
[Project saved and active]
|
v
[Admin edits later?]
RENAME --> [Update name]
ADD/REMOVE REPO --> [Assign/unassign repo - history retained]
ADD/REMOVE MEMBER -> [Assign/unassign member - history retained]
ARCHIVE --> [Stop collection, retain history]
DELETE --> [Confirm] --> [30-day grace period]
|
v
END
```

### 1.8 Data Privacy Filters

```
START
|
v
[Exclude file paths/patterns? YES --> Enter patterns]
[Scope: Global or Per Repo]
|
v
[Exclude file extensions? YES --> Enter extensions]
|
v
[Set minimum change threshold (default: 1 line)]
[Commits below threshold excluded from metrics]
|
v
[Rules saved]
|
v
[Admin modifies later? Changes apply to new data only]
|
v
END
```

### 1.9 Report Schedule Configuration

```
START
|
v
[Set daily report delivery time (workspace timezone)]
|
v
[Choose delivery channel: EMAIL / IN-APP / BOTH]
|
v
[Set report generation days: WEEKDAYS ONLY / ALL DAYS]
|
v
[Set weekly digest day (default: Friday)]
|
v
[Add holiday calendar entries?]
YES --> [Enter dates with reason labels]
[Excluded from inactivity flags and report delivery]
|
v
[Schedule saved - editable anytime from Report Settings]
|
v
END
```

---

## Flowcharts — Module 2: Data Ingestion and Sync Engine

### MASTER FLOW — Module 2

```
START: Repository connected
|
v
[Auto-register webhooks on all selected repos]
|
v
[Initiate historical backfill]
|
v
[Configure background sync polling]
|
v
[Event arrives via WEBHOOK or POLLING]
|
v
[Validate webhook secret]
VALID --> Continue INVALID --> [Reject, log failure]
|
v
[Identify event type]
|
v
[Map to unified internal event schema]
|
v
[Resolve author identity]
RESOLVED --> [Attribute to developer]
UNRESOLVED --> [Flag in error log, Unresolved bucket]
|
v
[Deduplicate: platform ID + author + timestamp]
DUPLICATE --> [Discard] NEW --> Continue
|
v
[Run Commit Classification Engine]
|
v
[Normalize timestamp to workspace timezone]
|
v
[Store raw event --> Trigger metric computation]
|
v
END
```

### 2.1 Webhook Registration

```
START: Repo selected for monitoring
|
v
[Auto-register webhook via GitHub/GitLab API]
[Set webhook secret for validation]
|
v
[Registration successful?]
YES --> [Health: Healthy]
NO --> [Log error, retry]
[Retry success? YES --> Healthy]
[All retries fail? --> Health: Webhook Error, admin notified]
|
v
[Webhook delivery fails later?]
YES --> [Retry queue: exponential backoff, 3 retries/30 min]
SUCCESS --> [Resume normal]
ALL FAIL --> [Error log, admin notified, polling fallback]
|
v
[Health status displayed per repo in Integration Management]
|
v
END
```

### 2.2 Event Types Captured

```
START: Event arrives
|
v
[Identify event type]
PUSH EVENT --> [Capture: author, timestamp, files, lines]
PR/MR OPENED --> [Capture: metadata, creation time, participants]
PR/MR UPDATED --> [Capture: update timestamp, changed fields]
PR/MR MERGED --> [Capture: merge time, calculate cycle time]
PR/MR CLOSED --> [Capture: close time, note not merged]
BRANCH CREATED --> [Capture: name, creator, timestamp]
BRANCH DELETED --> [Capture: name, actor, timestamp]
TAG CREATED --> [Capture: tag name, creator, timestamp]
PR/MR REVIEW --> [Capture: reviewer, verdict, timestamp]
PR/MR COMMENT --> [Capture: commenter, timestamp, PR ref]
FORCE PUSH --> [Capture actor/branch/timestamp]
[FLAG AS CRITICAL - immediate alert]
|
v
[Scan commit message for issue references]
[Regex: fixes #N, closes #N, resolves #N]
FOUND --> [Store issue ref alongside commit]
NOT FOUND --> Continue
|
v
[Pass to normalization layer]
|
v
END
```

### 2.3 Historical Backfill

```
START: First repo connection
|
v
[Admin sets backfill depth: 30 / 60 / 90 days (default)]
|
v
[Backfill starts in background]
[Dashboard accessible during backfill]
[Progress indicator shown in onboarding]
|
v
[Fetch commits via API - incremental pagination]
[Fetch PRs via API - incremental pagination]
[Stay within platform rate limits]
|
v
[For each historical event:]
Map to schema -> Resolve identity -> Deduplicate
-> Classify -> Store
|
v
[Backfill complete?]
YES --> [Hide progress indicator, all data available]
NO --> [Continue fetching next page]
|
v
END
```

### 2.4 Sync Status

```
START: Ongoing operation
|
v
[Per-repo last sync timestamp updated after each sync]
|
v
[Platform health badge]
HEALTHY --> [All webhooks operational]
DEGRADED --> [Some failures, polling compensating]
FAILED --> [No data for threshold period]
|
v
[Admin triggers manual resync?]
YES --> [Force resync, re-fetch recent events, update timestamp]
|
v
[Webhook failure logged?]
YES --> [Add to error log: timestamp, type, reason, retry count]
|
v
[Background polling job: 15-60 min, configurable]
[Fallback when webhooks fail]
|
v
END
```

### 2.5 Data Normalization

```
START: Raw event received
|
v
[Map all fields to unified internal schema]
[GitHub and GitLab fields mapped to same keys]
|
v
[Resolve author identity against mapped members list]
MATCH --> [Attribute to developer]
NO MATCH --> [Unresolved bucket, flag in error log]
[Admin can manually link from settings]
|
v
[Normalize timestamp to workspace timezone]
|
v
[Deduplicate: platform event ID + author + timestamp]
DUPLICATE --> [Discard]
UNIQUE --> [Store normalized event]
|
v
END
```

### 2.6 Commit Classification Engine

```
START: Commit event received
|
v
[Extract commit message]
|
v
[Send to AI classification model]
[Classify: Feature / Bugfix / Refactor / Test / Docs / Chore]
|
v
[Receive classification + confidence score]
|
v
[Confidence high?]
YES --> [Store as confirmed, display without qualifier]
NO --> [Store with low-confidence flag, display with qualifier]
|
v
[Admin overrides classification?]
YES --> [Store corrected, log for prompt tuning]
|
v
[Classification stored with commit record]
[Used in: metrics, intent charts, reports]
|
v
END
```

### 2.7 Data Storage Rules

```
START: Processed event ready
|
v
[Store raw event as-is - for audit and reprocessing]
|
v
[Store processed aggregates separately - for fast queries]
|
v
[Source code content present? --> Strip - metadata only]
|
v
[Apply data retention policy (default: 12 months)]
|
v
[Retention period expired for a record?]
YES --> [Delete raw event]
[Retain aggregates for trend continuity]
NO --> Continue
|
v
END
```

---

## Flowcharts — Module 3: Metrics Computation Engine

### MASTER FLOW — Module 3

```
START: Normalized event stored
|
v
[Identify event type]
COMMIT --> [Compute commit-level metrics]
PR/MR --> [Compute PR metrics]
REVIEW --> [Update review participation metrics]
COMMENT --> [Update comment count metrics]
|
v
[Update Developer Daily Aggregates]
|
v
[Update Project Daily Aggregates]
|
v
[Update Team Daily Aggregates]
|
v
[End of day trigger]
|
v
[Compute Developer/Project/Team Weekly Aggregates]
|
v
[Compute Commit Context Score - trailing 14-day window]
|
v
[Store all metrics --> Trigger AI Insights Engine]
|
v
END
```

### 3.1 Commit-Level Metrics

```
START: Commit event
|
v
[Extract raw data from event and compute:]
Lines added / removed / net changed
Files added / modified / deleted / renamed
Commit message character length
Commit hour of day / day of week
Branch target: main/release/feature/hotfix/other
Commit intent tag (from classification engine)
Issue reference detected: yes or no
|
v
[Store all metrics against commit record]
|
v
[Pass to Developer Daily Aggregate computation]
|
v
END
```

### 3.2 Developer Daily Aggregates

```
START: End of day computation trigger
|
v
[For each developer, aggregate all activity that day:]
Total commits / lines added / lines removed / files touched
Unique repos and projects touched
Active working window: first to last commit timestamp
PRs opened / merged / reviews submitted / comments made
Average commit message length
Commit intent distribution: count per category
|
v
[Store Developer Daily Aggregate record]
|
v
[Feed into Weekly Aggregate + Commit Context Score]
|
v
END
```

### 3.6 Commit Context Score

```
START: Daily trigger per developer [Trailing 14-day window]
|
v
[Compute Consistency sub-score (25%)]
[Regularity of commits: reward steady, penalise burst/silence]
|
v
[Compute Depth sub-score (20%)]
[Avg lines/commit: penalise trivial AND oversized commits]
|
v
[Compute Message Quality sub-score (20%)]
[AI evaluates clarity, intent, context of commit messages]
|
v
[Compute Review Participation sub-score (20%)]
[PRs reviewed / PRs authored ratio]
|
v
[Compute Spread sub-score (15%)]
[Variety of files/modules: reward breadth, penalise concentration]
|
v
[Apply admin-configurable weights - default: 25/20/20/20/15]
|
v
[Compute final weighted composite score: 0-100]
|
v
[Store score + all sub-scores + 7-day and 30-day trends]
|
v
[Visibility rules:]
Developer --> Full breakdown always visible
Manager --> Score trend always visible
Manager --> Sub-scores visible ONLY with individual consent
|
v
END
```

---

## Flowcharts — Module 4: AI Insights Engine

### MASTER FLOW — Module 4

```
START: Daily metrics computation complete
|
v
[AI features enabled for workspace?]
NO --> [Skip all AI calls] YES --> Continue
|
v
[Load versioned prompt templates]
[Call AI provider via provider-agnostic internal interface]
[Server-side only - no keys exposed to client]
|
v
[Generate Developer Insights]
|
v
[Generate Project Insights]
|
v
[Generate Team Insights]
|
v
[Run Forecasting models]
|
v
[Store all insights: type, severity, subject, confidence, timestamp]
|
v
[Deliver to reports and dashboard]
|
v
[Manager action:]
MARK INACCURATE --> [Log feedback for prompt tuning]
EDIT BEFORE SHARE --> [Manager edits draft before sharing]
ACCEPT --> Continue
|
v
END
```

### 4.3 Developer Insights

```
START: Developer insight generation
|
v
[Check for recognition pattern?]
YES --> [Generate recognition insight]
|
v
[Late-night or weekend pattern?]
YES --> [Generate pattern insight - info severity]
|
v
[Commit message quality declining?]
YES --> [Generate quality insight - info severity]
|
v
[Collaboration imbalance (authored vs reviewed)?]
YES --> [Generate collaboration insight]
|
v
[Inactivity anomaly: 2+ days after high activity?]
YES --> [Generate anomaly insight - warning severity]
|
v
[Apply consent check before surfacing to manager:]
CONSENT GRANTED --> [Surface named insight to manager]
NO CONSENT --> [Aggregate into team-level - no name]
|
v
[Developer always receives own insights]
|
v
END
```

### 4.7 Manager Natural Language Query

```
START: Manager enters plain English query
|
v
[Parse query intent]
CONTRIBUTOR --> "Who contributed most to X?"
VELOCITY --> "Show team velocity over N weeks"
CYCLE TIME --> "Which projects have longest PR time?"
INACTIVITY --> "Who has been inactive this week?"
OTHER --> General data retrieval
|
v
[Apply consent check]
[Query involves individual developers?]
YES --> [Check each developer's consent state]
NON-CONSENTED --> [Return aggregate only - no name]
CONSENTED --> [Return individual data]
NO --> [Return team/project data freely]
|
v
[Translate to data query, execute against metrics DB]
|
v
[Compose conversational answer + underlying data points]
|
v
[Return answer to manager in chat]
[Save to session query history]
|
v
END
```

### 4.6 Forecasting

```
START: Weekly forecasting trigger
|
v
[Project pace forecast per project]
[Analyse rolling velocity trend]
SUSTAINABLE --> [Flag as stable - confidence level]
DECLINING --> [Flag as at risk - confidence level]
ACCELERATING --> [Flag as momentum - confidence level]
|
v
[Inactivity risk forecast]
[Developer declining trend 2+ consecutive weeks?]
YES --> [Flag inactivity risk - apply consent check before naming]
|
v
[PR backlog forecast]
[Open PR rate consistently exceeding merge rate?]
YES --> [Flag growing PR backlog]
|
v
[Store all forecasts with confidence levels]
[Recompute next week]
|
v
END
```

---

## Flowcharts — Module 5: Daily Report Engine

### MASTER FLOW — Module 5

```
START: Configured delivery time reached
|
v
[Report triggered - Status: Pending]
|
v
[Collect yesterday's metrics for all members and projects]
|
v
[Apply consent checks]
|
v
[Generate Manager Daily Digest]
|
v
[Generate Developer Daily Cards]
|
v
[Run AI summary generation for each section]
|
v
[Status: Generating]
|
v
[Compiled successfully?]
YES --> [Status: Delivering --> Send via channels --> Status: Delivered]
NO --> [Status: Failed --> Retry queue --> Admin notified]
|
v
END
```

### 5.2 Manager Daily Digest

```
START: Manager digest generation
|
v
[Compile header: active members, total commits, lines changed, date]
|
v
[For each developer:]
CONSENT GRANTED --> [Per-member section:]
Name, Score, commits, lines, files, projects
PRs, working window, AI summary, flags
NO CONSENT --> [Add to aggregate row - no name]
|
v
[Aggregate row: combined metrics for non-consented developers]
|
v
[Project summary: per-project contributors, commits, PR status]
|
v
[Highlight: top project + top contributor if consented]
|
v
[Risk flags: critical anomalies]
|
v
[Manager Daily Digest compiled] END
```

### 5.5 Weekend and Holiday Handling

```
START: Report trigger fires
|
v
[Declared holiday today?]
YES --> [Any team activity?]
YES --> [Generate report with activity]
NO --> [Skip report]
|
v
[Weekend day?]
YES --> [Weekend config: SKIP / INCLUDE?]
SKIP --> [Activity? YES=hold for Monday / NO=skip]
INCLUDE --> [Generate normally]
|
v
[Check developer leave entries]
[Developer on leave today?]
YES --> [Suppress inactivity flags for that developer]
[Leave visible to admin, not in AI insights]
|
v
[Proceed with report generation] END
```

---

## Flowcharts — Module 6: Weekly Narrative and Digest

### MASTER FLOW — Module 6

```
START: Configured digest day and time reached
|
v
[Collect full week metrics for all members and projects]
|
v
[Generate Manager Weekly Summary]
|
v
[Generate Developer Weekly Narratives]
|
v
[Generate Team Heartbeat Summary]
|
v
[Compile and deliver via configured channels]
|
v
END
```

### 6.3 Developer Weekly Narrative

```
START: Weekly narrative generation
|
v
[Retrieve developer's week metrics]
|
v
[Generate AI narrative:]
What was worked on / consistency / collaboration
Notable patterns / one actionable suggestion
Second person / constructive tone / no raw line counts
|
v
[Passes tone guardrail check?]
NO --> [Regenerate with stricter prompt]
YES --> Continue
|
v
[Developer receives narrative - ALWAYS]
|
v
[Manager can view?]
CONSENT GRANTED --> [Visible to manager]
NO CONSENT --> [Manager cannot view]
|
v
[Developer shares as image?]
YES --> [Generate shareable image card - explicit choice]
|
v
END
```

### 6.4 Team Heartbeat Summary

```
START
|
v
[Compute team energy score: activity, consistency, collaboration]
|
v
[Assess: did team work in sync or independently?]
SYNC --> [Flag as collaborative week]
INDEPENDENTLY --> [Flag as parallel work week]
|
v
[Any member with 3+ consecutive zero-activity days?]
YES --> [Consent granted? YES=flag with name / NO=flag anonymously]
|
v
[Compile collaboration graph: who reviewed whose PRs]
[Consent governs: named / pseudonymised / anonymised]
|
v
[Team Heartbeat Summary compiled] END
```

---

## Flowcharts — Module 7: KPI Dashboard

### MASTER FLOW — Module 7

```
START: User opens Dashboard
|
v
[Identify role]
MANAGER --> [Team view by default]
DEVELOPER --> [Personal view by default]
ADMIN --> [Team view by default]
|
v
[Select date range + Apply filters: project/developer/repo]
|
v
[Select view type]
TEAM VIEW --> [Load Team KPIs]
INDIVIDUAL VIEW --> [Check consent]
GRANTED --> [Load full individual KPIs]
NO CONSENT --> [Score trend only, drill-down locked]
PROJECT VIEW --> [Load Project KPIs]
COMPARATIVE --> [Load Comparative View]
|
v
[Render KPIs and charts]
[AI Today's Pulse at top of team view]
|
v
[Manager customises layout? --> Drag/drop, save config]
|
v
END
```

### 7.6 Leaderboard

```
START: Leaderboard requested
|
v
[Leaderboard enabled by admin?]
NO --> [Hidden - show info message]
YES --> Continue
|
v
[Compute weekly Commit Context Scores]
[Only for developers who have granted individual consent]
|
v
[Display as CARD VIEW with badges]
[NOT a ranked list - avoids toxic competition]
|
v
[Highlight top 3 contributors with achievement badges]
|
v
END
```

---

## Flowcharts — Module 8: Anomaly Detection

### MASTER FLOW — Module 8

```
START: Daily computation complete
|
v
[Run Inactivity Detection checks]
|
v
[Run Unusual Activity checks]
|
v
[Run PR Anomaly checks]
|
v
[Run Project Anomaly checks]
|
v
[Classify all detected anomalies by severity]
CRITICAL --> [Immediate email notification]
WARNING --> [Include in daily report risk flags]
INFO --> [Add to anomaly log only]
|
v
[Store all anomalies in anomaly log]
|
v
END
```

### 8.1 Inactivity Detection

```
START: Daily check per developer
|
v
[Zero commits today?]
NO --> [No flag]
YES --> Continue
|
v
[Developer on leave?] YES --> [Suppress flag]
|
v
[Declared holiday?] YES --> [Suppress flag]
|
v
[Has PR/review/comment activity today?]
YES --> [Suppress - not genuinely inactive]
|
v
[Consecutive zero-commit days >= threshold (default: 2)?]
NO --> [No flag yet]
YES --> [Generate inactivity flag]
CONSENT GRANTED --> [Flag with developer name]
NO CONSENT --> [Flag anonymously: "a team member"]
|
v
END
```

### 8.2 Unusual Activity Detection

```
START: Per commit check
|
v
[Diff > 10x developer's 30-day average?]
YES --> [Flag for review - warning]
|
v
[Force push to main or protected branch?]
YES --> [FLAG CRITICAL - immediate notification]
|
v
[Commit outside developer's established hours?]
YES --> [Flag - info]
|
v
[File deletion spike exceeds normal pattern?]
YES --> [Flag - warning]
|
v
[Revert commit detected?]
YES --> [Log - classify as chore]
|
v
END
```

### 8.3 PR Anomalies

```
START: PR status check (continuous)
|
v
[PR open beyond threshold with no review? (default: 72h)]
YES --> [Flag: PR stale alert]
|
v
[PR has 10+ review cycles?]
YES --> [Flag: complexity/conflict warning]
|
v
[PR merged without any review?]
YES --> [Flag: process risk - warning]
|
v
[PR closed without merge after 5+ days?]
YES --> [Flag: info]
|
v
[PR merge conflict on push?]
YES --> [Flag at project level: info]
|
v
END
```

### 8.4 Project Anomalies

```
START: Daily project check
|
v
[Zero commits 3+ consecutive working days on active project?]
YES --> [Flag: project inactivity - warning]
|
v
[Single dev > 80% of commits in 7-day window?]
YES --> [Flag: concentration risk - warning]
|
v
[Active contributor count dropped suddenly?]
YES --> [Flag: contributor drop - warning]
|
v
END
```

---

## Flowcharts — Module 9: Developer Personal View

### MASTER FLOW — Module 9

```
START: Developer logs in
|
v
[Show Personal Dashboard - always private]
|
v
[Developer navigates to:]
MY WEEK IN CODE --> [View weekly AI narrative]
TRANSPARENCY MODE --> [View Commit Context Score breakdown]
GOAL SETTING --> [Set and track personal goals]
KUDOS --> [Give or view kudos]
SKILL PROFILE --> [View AI-derived skill radar]
|
v
END
```

### 9.2 My Week in Code

```
START: Weekly narrative generation
|
v
[Retrieve developer's week metrics]
|
v
[Generate AI narrative:]
What was built / consistency / collaboration
One actionable suggestion / second person
NO raw line counts - focus on impact and pattern
|
v
[Include: busiest day, most active project, total commits]
[Streak badge if 5+ consecutive active days]
|
v
[Potential health signal? (late-night/weekend pattern)]
YES --> [Include gentle nudge]
|
v
[Developer shares as image?]
YES --> [Generate shareable image card - explicit choice]
|
v
END
```

### 9.3 Transparency Mode

```
START: Developer opens Transparency Mode
|
v
[Display full Commit Context Score breakdown]
Consistency: commit distribution over 14 days
Depth: avg lines per commit with target range
Message Quality: AI assessment examples
Review Participation: reviewed vs authored count
Spread: files and modules touched count
|
v
[Display any flags about this developer]
|
v
[Developer adds contextual note to a flag?]
YES --> [Note stored - private by default]
[Developer can share note with manager]
|
v
END
```

### 9.6 Skill and Focus Profile

```
START: Skill profile computation
|
v
[Retrieve developer's commit history]
|
v
[AI analyses: intent distribution, file paths, PR patterns]
|
v
[Derive focus profile across 5 dimensions]
[e.g. refactoring specialist, frontend-focused, test champion]
|
v
[Display as radar chart - 5 dimensions]
|
v
[Show profile evolution over time]
|
v
[Profile private by default]
[Developer shares with manager? YES --> Visible to manager]
|
v
END
```

---

## Flowcharts — Module 10: Notifications and Alerts

### MASTER FLOW — Module 10

```
START: Event or trigger occurs
|
v
[Identify notification type]
|
v
[Enabled for this user?]
NO --> [Suppress] YES --> Continue
|
v
[Within quiet hours?]
YES --> [Queue for after quiet hours]
|
v
[Frequency setting?]
IMMEDIATE --> [Send now]
BATCHED --> [Add to daily batch digest]
|
v
[Deliver via channel: IN-APP / EMAIL / BOTH]
|
v
[Store in notification history (retained 90 days)]
|
v
END
```

### 10.3 Notification Preferences

```
START: User opens Notification Preferences
|
v
[For each notification type: enable or disable independently]
|
v
[For each enabled type: set delivery channel independently]
EMAIL / IN-APP / BOTH
|
v
[Set quiet hours: no delivery outside working hours]
|
v
[Set frequency for non-critical notifications]
IMMEDIATE --> [Send as they occur]
BATCHED --> [Daily digest]
|
v
[Preferences saved per user] END
```

---

## Flowcharts — Module 11: Settings and Administration

### MASTER FLOW — Module 11

```
START: Admin opens Settings
|
v
[Navigate to section:]
WORKSPACE SETTINGS --> [Name, logo, TZ, working days, holidays, retention, delete]
MEMBER MANAGEMENT --> [View, edit, remove, reinvite, transfer admin]
CONSENT MANAGEMENT --> [View and manage consent states]
REPO/PROJECT MGMT --> [Add/remove repos, edit/archive/delete projects]
INTEGRATION MGMT --> [Health, reconnect, webhooks, exclusions]
AI SETTINGS --> [Toggle, frequency, sensitivity, feedback]
REPORT SETTINGS --> [Delivery time, recipients, sections, scheduled export]
AUDIT LOG --> [View, filter, export all admin actions]
|
v
END
```

### 11.8 Audit Log

```
START: Admin opens Audit Log
|
v
[Load all recorded admin actions:]
Report views / consent changes / role changes
Integration events / data deletions / setting changes
|
v
[Apply filters: Actor / Action type / Date range]
|
v
[Display filtered entries]
|
v
[Export as CSV?]
YES --> [Generate CSV, deliver download]
|
v
[Log retained for 12 months] END
```

---

## Flowcharts — Module 12: Billing and Subscription

### MASTER FLOW — Module 12

```
START: Workspace owner accesses Billing
|
v
[View current plan and usage]
|
v
[Action:]
START TRIAL --> [14-day Growth trial, no card required]
UPGRADE --> [Select plan, enter payment]
DOWNGRADE --> [Select lower plan]
CANCEL --> [Exit survey, confirm cancellation]
MANAGE PAYMENT --> [Add/remove/change card]
VIEW INVOICES --> [Invoice history]
|
v
END
```

### 12.2 Trial Flow

```
START: New workspace, no plan selected
|
v
[Offer 14-day Growth trial - no card required]
|
v
[Trial starts - countdown shown in dashboard header]
|
v
[Day 7? --> Send reminder notification]
|
v
[Day 12? --> Send 2-day warning notification]
|
v
[Trial expires - plan selected?]
YES --> [Activate plan, process payment]
NO --> [Graceful downgrade to Free]
[Features hidden - not broken]
[Data retained]
[Upgrade prompt shown contextually]
|
v
END
```

### 12.4 Payment Flow

```
START: User selects paid plan
|
v
[Enter card details via Stripe]
|
v
[Payment processed?]
SUCCESS --> [Activate plan, generate invoice, email invoice]
FAILURE --> [Notify user, retry logic]
[Retry <= 3 times over 7 days?]
YES --> [Retry payment]
NO --> [Downgrade to Free, grace period warning, notify admin]
|
v
[Billing cycle active - auto-invoice each period]
[Annual: 10 months price, 2 months free]
|
v
END
```

---

## Flowcharts — Module 13: Reporting and Export

### MASTER FLOW — Module 13

```
START: Manager accesses Reports
|
v
[View report history: daily reports and weekly digests]
[Filter by date, developer, project]
|
v
[Select report to view or export]
|
v
[Export action?]
PDF EXPORT --> [Generate PDF, deliver download]
CSV EXPORT --> [Select data type + date range, generate CSV]
SCHEDULED EXPORT --> [Configure automated recurring export]
SNAPSHOT LINK --> [Generate read-only shareable link]
|
v
END
```

### 13.4 Shareable Snapshots

```
START: Snapshot requested
|
v
[Capture current dashboard state]
[Apply consent checks - no individual data for non-consented]
|
v
[Generate time-stamped read-only snapshot]
[Snapshot does not update after generation]
|
v
[Generate shareable link - expires after 30 days]
|
v
[Manager shares link externally]
[Recipient views in browser - no login required]
|
v
[Link expired?]
YES --> [Snapshot inaccessible - manager can generate new one]
|
v
END
```

---

## Flowcharts — Module 14: Authentication and Security

### MASTER FLOW — Module 14

```
START: User accesses DevPulse
|
v
[Auth method?]
EMAIL+PASSWORD --> [Enter credentials, validate]
GOOGLE SSO --> [OAuth with Google]
MAGIC LINK --> [Send link to email - expires 15 min]
|
v
[Credentials valid?]
NO --> [Reject, allow retry]
|
v
[2FA enabled?]
YES --> [Prompt for TOTP code]
VALID --> [Authenticated]
INVALID --> [Reject, allow retry]
RECOVERY CODE --> [Accept, rotate all codes, notify by email]
NO --> [Authenticated]
|
v
[Session created: Remember me (30 days) or 7-day inactivity timeout]
|
v
[RBAC applied - user sees only what their role permits]
|
v
END
```

### 14.2 Password Management

```
START: Password action triggered
|
v
[Action type?]
SET NEW --> [Enter password]
Meets requirements? (8 chars, uppercase, number, special)
YES --> [In last 5 passwords?]
YES --> [Reject - cannot reuse]
NO --> [Save new password]
NO --> [Show requirements error, retry]
RESET --> [Send reset link to email - expires 60 min]
[User clicks link --> SET NEW flow]
CHANGE --> [Confirm current password first]
[Correct? YES --> SET NEW flow NO --> Reject]
|
v
END
```

### 14.3 Two-Factor Authentication

```
START: User enables 2FA
|
v
[Select TOTP app: Google Authenticator / Authy]
[System generates secret, display QR code]
|
v
[User scans and enters verification code]
VALID --> [2FA enabled]
NO --> [Retry]
|
v
[Generate recovery codes - display once, downloadable]
|
v
[On subsequent logins:]
[Prompt TOTP after password]
VALID --> [Authenticate]
INVALID --> [Retry / 3 fails = lock 15 min]
RECOVERY CODE --> [Accept, rotate all codes, email user]
|
v
[Admin enforces 2FA for Manager/Admin?]
YES --> [Non-compliant users prompted with grace period]
|
v
END
```

### 14.6 Privacy and Compliance

```
START: Compliance action triggered
|
v
[Action type?]
DATA EXPORT --> [GDPR Art.20: compile all attributable data]
[Generate export package, deliver in timeframe]
DATA DELETION --> [GDPR Art.17: identify all attributable records]
[Delete within 30 days]
[Retain non-attributable aggregates]
[Confirm deletion to requester]
ANONYMISATION --> [Admin enables pseudonymised display names]
[All dashboards show pseudonyms]
DPA REQUEST --> [DPA available for EU customers]
[Linked from onboarding consent flow]
|
v
END
```

---

## Flowcharts — Module 15: Team Health and Collaboration

### MASTER FLOW — Module 15

```
START: Team Health opened
|
v
[Load Team Pulse Dashboard - aggregate view, no individual names]
|
v
[Navigate to:]
COLLABORATION GRAPH --> [PR review relationships]
BOTTLENECK DETECTION --> [Stuck PRs, merge blockers]
WORKLOAD BALANCE --> [AI distribution analysis]
KUDOS AGGREGATION --> [Team kudos summary]
|
v
END
```

### 15.1 Team Pulse Dashboard

```
START
|
v
[Display cycle time distribution chart]
[Across all open and recently closed PRs]
|
v
[Display throughput variation: week-over-week commit/merge rate]
|
v
[Display WIP indicator: total open PR count across all projects]
|
v
[Compute and display team energy score]
[Composite: activity level, consistency, collaboration density]
|
v
[No individual names shown - visible to all workspace members]
|
v
END
```

### 15.2 Collaboration Graph

```
START: Collaboration graph loaded
|
v
[Retrieve PR review relationships for the period]
|
v
[Apply consent-governed display]
ALL CONSENTED --> [Named graph]
SOME UNCONSENTED --> [Pseudonyms for non-consented]
NONE CONSENTED --> [Fully anonymised graph]
|
v
[Analyse for review silos?]
YES --> [Highlight silo - team-level observation]
|
v
[Analyse for review bottlenecks?]
YES --> [Highlight bottleneck]
|
v
END
```

### 15.3 Bottleneck Detection

```
START: Continuous PR and contributor monitoring
|
v
[PR stuck in review beyond threshold?]
YES --> [Flag: project, days open, no reviewer]
|
v
[Single developer sole reviewer on all pending PRs?]
YES --> [Flag: merge blocker]
|
v
[Single developer only active contributor on critical project?]
YES --> [Flag: single point of failure]
|
v
[Surface flags in Team Health dashboard]
[Include in daily report if severity warrants]
|
v
END
```

### 15.4 Workload Balance Insights

```
START: AI workload analysis triggered
|
v
[Retrieve commit and PR distribution across team]
|
v
[Distribution significantly uneven?]
YES --> [Generate suggestion - team-level framing, not individual judgment]
|
v
[Entire team near-zero activity on working day?]
YES --> [Generate quiet period alert for manager]
[Possible meeting-heavy day or team-wide blocker]
|
v
[Store and surface in Team Health dashboard] END
```

### 15.5 Kudos Aggregation

```
START: Weekly digest or Team Pulse loaded
|
v
[Retrieve all kudos given and received in period]
|
v
[Compute: most kudos given, most received, total exchanged]
|
v
[Display in weekly digest: kudos leader summary]
[Display in Team Pulse: positive signal card]
[Display in personal view: individual kudos history]
|
v
END
```

---

## Cross-Module: Consent Enforcement Master Flow

This flow governs every module where individual developer data is accessed or displayed. It is the single source of truth for consent enforcement across all 15 modules.

### CONSENT ENFORCEMENT — All Modules

```
START: Any feature attempts to access/display individual developer data
|
v
[Look up consent state for developer]
NOT INVITED --> [No data shown at all]
INVITATION PENDING --> [No data shown - invite pending message]
ACCEPTED NO CONSENT --> [Aggregate only - no name, no breakdown]
[Score trend only visible to manager]
INDIVIDUAL CONSENT --> [Full individual data accessible]
[Subject to role permissions below]
TRACKING PAUSED --> [No new data collected or shown]
[Historical data frozen]
|
v
[Requesting user role?]
DEVELOPER --> [Can ONLY see their own data]
MANAGER --> [Consent granted?]
YES --> [Show individual data]
NO --> [Show aggregate row only - no name]
ADMIN --> [Can see consent states and settings]
[Cannot see individual data without consent]
|
v
END
```

---

## Appendix A: Open Items and Decisions Required

The following items require product or engineering decisions before the corresponding modules can be fully implemented:

| Item | Module | Decision Needed |
|---|---|---|
| Consent scope granularity | 1.3, 4.3, 7.3 | Is consent binary or scoped per feature category? |
| Commit Context Score weight defaults | 3.6 | What are the exact default weights at launch? Tunable from day one? |
| AI provider at launch | 4.1 | Which LLM provider is configured as default for v1? |
| Skill profile dimensions | 9.6 | What are the 5 default focus dimensions for the radar chart? |
| Leave entry ownership | 5.5, 8.1 | Can admin log leave on behalf of developer, or developer only? |
| NL query plan tier | 4.7 | Is NL query on Starter or Growth plan only? |
| Pseudonymisation default | 14.6 | Is it opt-in by admin or opt-out? |
| Data deletion SLA | 14.6 | Is the 30-day deletion window a hard SLA or best-effort? |

---

## Appendix B: Phase 2 Items

- Agency and white-label multi-team management (full module)
- Slack bot: daily digest, query commands, anomaly notifications
- Microsoft Teams integration
- CI/CD pipeline status enrichment: GitHub Actions, GitLab CI, Jenkins
- Issue tracker deep linking: Jira, Linear, GitHub Issues
- Public REST API with scoped tokens
- Zapier and Make integration
- Sprint retrospective automation
- External anonymised benchmarking
- Per-client billing and usage tracking for agencies

---

## Appendix C: Score Comparison — Source Documents

This specification was synthesised from two independent feature analyses. Scores below are recorded for reference.

| Dimension | Claude Version | DeepSeek Version | This Spec Target |
|---|---|---|---|
| Core Feature Completeness | 8.5 | 7.5 | 9.0 |
| Differentiator Strength | 8.5 | 7.0 | 9.0 |
| Developer Experience | 6.5 | 9.0 | 9.0 |
| Manager/Buyer Value | 8.5 | 7.0 | 9.0 |
| AI Integration Depth | 7.5 | 8.0 | 8.5 |
| Privacy and Trust Architecture | 5.0 | 9.0 | 9.5 |
| Technical Spec Completeness | 8.5 | 5.5 | 9.0 |
| Billing and Business Model | 8.0 | 5.0 | 9.0 |
| Scalability and Edge Cases | 7.5 | 5.5 | 8.5 |
| Go-to-Market Readiness | 7.0 | 8.0 | 8.5 |
| **TOTAL** | **75.5 / 100** | **71.5 / 100** | **89.0 / 100** |
