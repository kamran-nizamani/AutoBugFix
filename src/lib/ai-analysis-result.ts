import type { AIAnalysisResult } from "../types";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function score(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

// Match the editor's logical source lines, including a trailing empty line.
export function countSourceLines(source: string): number {
  return source.split(/\r\n|[\r\n\u2028\u2029]/u).length;
}

// Validate the model's untrusted JSON before it enters the API/UI contract.
// This establishes shape and basic consistency, not correctness of its advice.
export function isAIAnalysisResult(value: unknown, sourceLines: number): value is AIAnalysisResult {
  if (!record(value) || typeof value.hasBugs !== "boolean" ||
      !["low", "medium", "high", "critical"].includes(value.severity as string) ||
      typeof value.bugType !== "string" || !nonempty(value.summary) ||
      !nonempty(value.explanation) || typeof value.suggestedFix !== "string" ||
      !Array.isArray(value.vulnerabilities) || !record(value.metrics)) return false;
  if (!value.hasBugs && value.vulnerabilities.length > 0) return false;
  if (!value.vulnerabilities.every(item => record(item) &&
      typeof item.line === "number" && Number.isSafeInteger(item.line) && item.line > 0 && item.line <= sourceLines &&
      nonempty(item.issue) && nonempty(item.suggestion))) return false;
  const metrics = value.metrics;
  return score(metrics.securityScore) && score(metrics.performanceRating) &&
    score(metrics.readabilityScore) && score(metrics.complexityScore);
}
