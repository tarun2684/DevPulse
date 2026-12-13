/**
 * anthropic.provider.ts — Anthropic adapter for the LLMProvider interface.
 *
 * Rules §9.1: No vendor name in feature code — this file is the ONLY place
 * the Anthropic SDK is imported. All callers depend on LLMProvider only.
 * Rules §9.2: API key is read from environment, never stored in DB or logs.
 */

import Anthropic from '@anthropic-ai/sdk';
import type {
  CommitClassification,
  MessageQualityAssessment,
  LLMProvider,
  DeveloperInsightContext,
  ProjectInsightContext,
  TeamInsightContext,
  NarrativeContext,
  NarrativeResult,
  SkillProfileContext,
  SkillDimension,
  ProjectForecastContext,
  DeveloperForecastContext,
  Forecast,
  PaceAssessment,
  ScopedQueryData,
  NLAnswer,
  NLIntentClassification,
  NLQueryIntentTag,
  GoalEncouragementContext,
  GoalEncouragement,
  Insight,
  ConfidenceLevel,
} from '../llm-provider.interface.js';

export interface AnthropicProviderConfig {
  /** Read from ANTHROPIC_API_KEY env var — never passed from user input. */
  apiKey: string;
  /** Model ID, e.g. "claude-haiku-4-5-20251001". Injected at bootstrap. */
  modelId: string;
  /** Max tokens for classification responses (small — JSON only). */
  maxTokens?: number;
}

export class AnthropicProvider implements LLMProvider {
  private readonly client: Anthropic;
  private readonly modelId: string;
  private readonly maxTokens: number;

  constructor(config: AnthropicProviderConfig) {
    this.client = new Anthropic({ apiKey: config.apiKey });
    this.modelId = config.modelId;
    this.maxTokens = config.maxTokens ?? 256;
  }

  getModelVersion(): string {
    return this.modelId;
  }

  getProviderKey(): string {
    return 'anthropic';
  }

  async assessMessageQuality(
    renderedPrompt: string,
  ): Promise<MessageQualityAssessment> {
    const response = await this.client.messages.create({
      model:      this.modelId,
      max_tokens: this.maxTokens,
      messages: [{ role: 'user', content: renderedPrompt }],
    });

    const raw = response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { type: 'text'; text: string }).text)
      .join('');

    return parseQualityResponse(raw);
  }

  async classifyCommit(
    renderedPrompt: string,
  ): Promise<CommitClassification> {
    const response = await this.client.messages.create({
      model:      this.modelId,
      max_tokens: this.maxTokens,
      messages: [
        {
          role:    'user',
          content: renderedPrompt,
        },
      ],
    });

    const raw = response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { type: 'text'; text: string }).text)
      .join('');

    return parseClassificationResponse(raw);
  }

  async generateDeveloperInsight(
    _ctx: DeveloperInsightContext,
    renderedPrompt: string,
  ): Promise<Insight[]> {
    const raw = await this.complete(renderedPrompt, 1024);
    return parseInsightArray(raw);
  }

  async generateProjectInsight(
    _ctx: ProjectInsightContext,
    renderedPrompt: string,
  ): Promise<Insight[]> {
    const raw = await this.complete(renderedPrompt, 1024);
    return parseInsightArray(raw);
  }

  async generateTeamInsight(
    _ctx: TeamInsightContext,
    renderedPrompt: string,
  ): Promise<Insight[]> {
    const raw = await this.complete(renderedPrompt, 1024);
    return parseInsightArray(raw);
  }

  async generateNarrative(
    prompt: string,
    maxTokens: number,
    temperature?: number,
  ): Promise<string> {
    return this.complete(prompt, maxTokens, temperature);
  }

  async generateWeeklyNarrative(
    _ctx: NarrativeContext,
    renderedPrompt: string,
  ): Promise<NarrativeResult> {
    const raw = await this.complete(renderedPrompt, 1024);
    return parseNarrativeResponse(raw);
  }

  async assessSkillDimensions(
    _ctx: SkillProfileContext,
    renderedPrompt: string,
  ): Promise<SkillDimension[]> {
    const raw = await this.complete(renderedPrompt, 512);
    return parseSkillDimensions(raw);
  }

  async forecastProjectPace(
    ctx: ProjectForecastContext,
    renderedPrompt: string,
  ): Promise<Forecast> {
    const raw = await this.complete(renderedPrompt, 512);
    const parsed = parsePaceForecastResponse(raw);
    return {
      kind: 'pace',
      subjectType: 'project',
      subjectId: ctx.projectId,
      ...parsed,
    };
  }

  async forecastDeveloperInactivity(
    ctx: DeveloperForecastContext,
    renderedPrompt: string,
  ): Promise<Forecast> {
    const raw = await this.complete(renderedPrompt, 512);
    const parsed = parseInactivityForecastResponse(raw);
    return {
      kind: 'inactivity',
      subjectType: 'developer',
      subjectId: ctx.membershipId,
      inactivity: {
        hasInactivityRisk: parsed.hasInactivityRisk,
        consecutiveDecliningWeeks: parsed.consecutiveDecliningWeeks,
        subjectLabel: ctx.subjectLabel,
      },
      summary: parsed.summary,
      confidence: parsed.confidence,
    };
  }

  async forecastPrBacklog(
    ctx: ProjectForecastContext,
    renderedPrompt: string,
  ): Promise<Forecast> {
    const raw = await this.complete(renderedPrompt, 512);
    const parsed = parsePrBacklogForecastResponse(raw);
    return {
      kind: 'pr_backlog',
      subjectType: 'project',
      subjectId: ctx.projectId,
      prBacklog: {
        hasGrowingBacklog: parsed.hasGrowingBacklog,
        consecutiveWeeks: parsed.consecutiveWeeks,
      },
      summary: parsed.summary,
      confidence: parsed.confidence,
    };
  }

  async answerNLQuery(
    _scopedData: ScopedQueryData,
    renderedPrompt: string,
  ): Promise<NLAnswer> {
    const raw = await this.complete(renderedPrompt, 1024);
    return parseNlAnswerResponse(raw);
  }

  async classifyNLIntent(renderedPrompt: string): Promise<NLIntentClassification> {
    const raw = await this.complete(renderedPrompt, 128);
    return parseNlIntentResponse(raw);
  }

  async generateGoalEncouragement(
    _ctx: GoalEncouragementContext,
    renderedPrompt: string,
  ): Promise<GoalEncouragement> {
    const raw = await this.complete(renderedPrompt, 128);
    return parseGoalEncouragementResponse(raw);
  }

  private async complete(prompt: string, maxTokens: number, temperature?: number): Promise<string> {
    const response = await this.client.messages.create({
      model:      this.modelId,
      max_tokens: maxTokens,
      temperature,
      messages: [{ role: 'user', content: prompt }],
    });

    return response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { type: 'text'; text: string }).text)
      .join('');
  }
}

function parseQualityResponse(raw: string): MessageQualityAssessment {
  const stripped = raw.replace(/```(?:json)?\s*/g, '').replace(/```/g, '').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    throw new Error(`LLM quality response is not valid JSON: ${stripped.slice(0, 200)}`);
  }
  if (
    typeof parsed !== 'object' || parsed === null ||
    typeof (parsed as Record<string, unknown>)['score'] !== 'number' ||
    typeof (parsed as Record<string, unknown>)['confidence'] !== 'number'
  ) {
    throw new Error(`LLM quality response missing required fields: ${stripped.slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  return {
    score:      Math.max(0, Math.min(100, r['score'] as number)),
    confidence: Math.max(0, Math.min(1,   r['confidence'] as number)),
  };
}

const VALID_TAGS = new Set(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore'] as const);
type ValidTag = 'feature' | 'bugfix' | 'refactor' | 'test' | 'docs' | 'chore';

function parseClassificationResponse(raw: string): CommitClassification {
  // Strip markdown fences if the model wraps the JSON
  const stripped = raw.replace(/```(?:json)?\s*/g, '').replace(/```/g, '').trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    throw new Error(`LLM response is not valid JSON: ${stripped.slice(0, 200)}`);
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>)['tag'] !== 'string' ||
    typeof (parsed as Record<string, unknown>)['confidence'] !== 'number'
  ) {
    throw new Error(`LLM response missing required fields: ${stripped.slice(0, 200)}`);
  }

  const tag = (parsed as Record<string, unknown>)['tag'] as string;
  const confidence = (parsed as Record<string, unknown>)['confidence'] as number;

  if (!VALID_TAGS.has(tag as ValidTag)) {
    throw new Error(`LLM returned unknown tag: ${tag}`);
  }

  return {
    tag: tag as ValidTag,
    confidence: Math.max(0, Math.min(1, confidence)),
  };
}

function stripFences(raw: string): string {
  return raw.replace(/```(?:json)?\s*/g, '').replace(/```/g, '').trim();
}

function parseJson(raw: string, label: string): unknown {
  const stripped = stripFences(raw);
  try {
    return JSON.parse(stripped);
  } catch {
    throw new Error(`LLM ${label} response is not valid JSON: ${stripped.slice(0, 200)}`);
  }
}

const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);
function asConfidence(value: unknown, label: string): ConfidenceLevel {
  if (typeof value !== 'string' || !VALID_CONFIDENCE.has(value)) {
    throw new Error(`LLM ${label} response has invalid confidence: ${String(value)}`);
  }
  return value as ConfidenceLevel;
}

const VALID_INSIGHT_TYPES = new Set(['recognition', 'flag', 'suggestion', 'anomaly']);
const VALID_INSIGHT_SEVERITIES = new Set(['info', 'warning', 'critical']);

function parseInsightArray(raw: string): Insight[] {
  const parsed = parseJson(raw, 'insight');
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>)?.['insights'])
      ? (parsed as Record<string, unknown>)['insights']
      : null;

  if (!Array.isArray(list)) {
    throw new Error(`LLM insight response is not an array: ${stripFences(raw).slice(0, 200)}`);
  }

  return list.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error('LLM insight item is not an object');
    }
    const r = item as Record<string, unknown>;
    if (typeof r['type'] !== 'string' || !VALID_INSIGHT_TYPES.has(r['type'])) {
      throw new Error(`LLM insight has invalid type: ${String(r['type'])}`);
    }
    if (typeof r['severity'] !== 'string' || !VALID_INSIGHT_SEVERITIES.has(r['severity'])) {
      throw new Error(`LLM insight has invalid severity: ${String(r['severity'])}`);
    }
    if (typeof r['body'] !== 'string') {
      throw new Error('LLM insight missing body');
    }
    const sourceDataRef = r['sourceDataRef'];
    if (typeof sourceDataRef !== 'object' || sourceDataRef === null) {
      throw new Error('LLM insight missing sourceDataRef');
    }
    return {
      type: r['type'] as Insight['type'],
      severity: r['severity'] as Insight['severity'],
      body: r['body'],
      confidence: asConfidence(r['confidence'], 'insight'),
      sourceDataRef: sourceDataRef as Insight['sourceDataRef'],
    };
  });
}

function parseNarrativeResponse(raw: string): NarrativeResult {
  const parsed = parseJson(raw, 'narrative');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM narrative response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r['narrative'] !== 'string' || typeof r['suggestion'] !== 'string') {
    throw new Error(`LLM narrative response missing required fields: ${stripFences(raw).slice(0, 200)}`);
  }
  return {
    narrative: r['narrative'],
    suggestion: r['suggestion'],
    confidence: asConfidence(r['confidence'], 'narrative'),
  };
}

function parseSkillDimensions(raw: string): SkillDimension[] {
  const parsed = parseJson(raw, 'skill dimensions');
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>)?.['dimensions'])
      ? (parsed as Record<string, unknown>)['dimensions']
      : null;

  if (!Array.isArray(list)) {
    throw new Error(`LLM skill dimensions response is not an array: ${stripFences(raw).slice(0, 200)}`);
  }

  return list.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error('LLM skill dimension item is not an object');
    }
    const r = item as Record<string, unknown>;
    if (typeof r['name'] !== 'string' || typeof r['score'] !== 'number') {
      throw new Error(`LLM skill dimension missing required fields: ${JSON.stringify(r).slice(0, 200)}`);
    }
    return {
      name: r['name'],
      score: Math.max(0, Math.min(100, r['score'])),
    };
  });
}

const VALID_PACE_ASSESSMENTS = new Set(['sustainable', 'declining', 'accelerating']);

/**
 * Parses the pace_forecast prompt's response shape:
 * { paceAssessment, summary, confidence }. `kind`/`subjectType`/`subjectId`
 * are filled in by the caller (ForecastingService) — not part of the LLM
 * response.
 */
function parsePaceForecastResponse(raw: string): Pick<Forecast, 'paceAssessment' | 'summary' | 'confidence'> {
  const parsed = parseJson(raw, 'pace forecast');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM pace forecast response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r['summary'] !== 'string') {
    throw new Error('LLM pace forecast missing summary');
  }
  if (typeof r['paceAssessment'] !== 'string' || !VALID_PACE_ASSESSMENTS.has(r['paceAssessment'])) {
    throw new Error(`LLM pace forecast has invalid paceAssessment: ${String(r['paceAssessment'])}`);
  }
  return {
    paceAssessment: r['paceAssessment'] as PaceAssessment,
    summary: r['summary'],
    confidence: asConfidence(r['confidence'], 'pace forecast'),
  };
}

/**
 * Parses the inactivity_forecast prompt's response shape:
 * { hasInactivityRisk, consecutiveDecliningWeeks, summary, confidence }.
 * `subjectLabel` is filled in by the caller from the consent-resolved label
 * already embedded in the prompt — not re-parsed from the LLM response.
 */
function parseInactivityForecastResponse(raw: string): {
  hasInactivityRisk: boolean;
  consecutiveDecliningWeeks: number;
  summary: string;
  confidence: ConfidenceLevel;
} {
  const parsed = parseJson(raw, 'inactivity forecast');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM inactivity forecast response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r['hasInactivityRisk'] !== 'boolean') {
    throw new Error('LLM inactivity forecast missing hasInactivityRisk');
  }
  if (typeof r['consecutiveDecliningWeeks'] !== 'number') {
    throw new Error('LLM inactivity forecast missing consecutiveDecliningWeeks');
  }
  if (typeof r['summary'] !== 'string') {
    throw new Error('LLM inactivity forecast missing summary');
  }
  return {
    hasInactivityRisk: r['hasInactivityRisk'],
    consecutiveDecliningWeeks: r['consecutiveDecliningWeeks'],
    summary: r['summary'],
    confidence: asConfidence(r['confidence'], 'inactivity forecast'),
  };
}

/**
 * Parses the pr_backlog_forecast prompt's response shape:
 * { hasGrowingBacklog, consecutiveWeeks, summary, confidence }.
 */
function parsePrBacklogForecastResponse(raw: string): {
  hasGrowingBacklog: boolean;
  consecutiveWeeks: number;
  summary: string;
  confidence: ConfidenceLevel;
} {
  const parsed = parseJson(raw, 'pr backlog forecast');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM pr backlog forecast response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r['hasGrowingBacklog'] !== 'boolean') {
    throw new Error('LLM pr backlog forecast missing hasGrowingBacklog');
  }
  if (typeof r['consecutiveWeeks'] !== 'number') {
    throw new Error('LLM pr backlog forecast missing consecutiveWeeks');
  }
  if (typeof r['summary'] !== 'string') {
    throw new Error('LLM pr backlog forecast missing summary');
  }
  return {
    hasGrowingBacklog: r['hasGrowingBacklog'],
    consecutiveWeeks: r['consecutiveWeeks'],
    summary: r['summary'],
    confidence: asConfidence(r['confidence'], 'pr backlog forecast'),
  };
}

function parseNlAnswerResponse(raw: string): NLAnswer {
  const parsed = parseJson(raw, 'NL query');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM NL query response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r['answer'] !== 'string') {
    throw new Error('LLM NL query response missing answer');
  }
  const dataPoints = Array.isArray(r['dataPoints']) ? r['dataPoints'] : [];
  return {
    answer: r['answer'],
    dataPoints: dataPoints as NLAnswer['dataPoints'],
    confidence: asConfidence(r['confidence'], 'NL query'),
  };
}

const VALID_NL_INTENTS = new Set(['contributor', 'velocity', 'cycle_time', 'inactivity', 'other']);

function parseNlIntentResponse(raw: string): NLIntentClassification {
  const parsed = parseJson(raw, 'NL intent');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM NL intent response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const r = parsed as Record<string, unknown>;
  if (typeof r['intent'] !== 'string' || !VALID_NL_INTENTS.has(r['intent'])) {
    throw new Error(`LLM NL intent response has invalid intent: ${String(r['intent'])}`);
  }
  if (typeof r['confidence'] !== 'number') {
    throw new Error('LLM NL intent response missing confidence');
  }
  return {
    intent: r['intent'] as NLQueryIntentTag,
    confidence: Math.max(0, Math.min(1, r['confidence'])),
  };
}

function parseGoalEncouragementResponse(raw: string): GoalEncouragement {
  const parsed = parseJson(raw, 'goal encouragement');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`LLM goal encouragement response is not an object: ${stripFences(raw).slice(0, 200)}`);
  }
  const result = parsed as Record<string, unknown>;
  const note = result['note'];
  if (typeof note !== 'string' || note.length > 200) {
    throw new Error('LLM goal encouragement response has an invalid note');
  }
  return {
    note,
    confidence: asConfidence(result['confidence'], 'goal encouragement'),
  };
}
