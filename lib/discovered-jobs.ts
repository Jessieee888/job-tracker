import "server-only";
import { supabase } from "@/lib/supabase";
import {
  decideJobAction,
  makeContentHash,
  makeFingerprint,
  type DedupeDecision,
  type ExistingJob,
} from "@/lib/dedupe";

const SOURCE = "adzuna";

export type DiscoveredJob = {
  externalId: string;
  company: string;
  title: string;
  location: string;
  description: string;
  url: string;
};

export type JobOutcome =
  | { kind: "rejected_embeddings" }
  | { kind: "rejected_llm" }
  | { kind: "shown"; scoring: { score: number; details: string } | null };

type StoredOutcome = "rejected_embeddings" | "rejected_llm" | "shown";

export type JobCheck =
  | { status: "invalid"; reason: string }
  | { status: "skip"; reason: string }
  | {
      status: "evaluate";
      reason: string;
      job: DiscoveredJob;
      decision: Extract<DedupeDecision, { action: "insert" | "update" | "replace" }>;
      fingerprint: string;
      contentHash: string;
      applicationId: number | null;
    };

export type EvaluateCheck = Extract<JobCheck, { status: "evaluate" }>;

const LEDGER_COLUMNS = "id, company, fingerprint, content_hash, evaluated_at, outcome, application_id";

type LedgerRow = {
  id: number;
  company: string;
  fingerprint: string;
  content_hash: string;
  evaluated_at: string;
  outcome: StoredOutcome;
  application_id: number | null;
};

function toExistingJob(row: LedgerRow): ExistingJob {
  return {
    id: row.id,
    company: row.company,
    fingerprint: row.fingerprint,
    contentHash: row.content_hash,
    evaluatedAt: new Date(row.evaluated_at),
  };
}

function cleanJob(job: DiscoveredJob): DiscoveredJob {
  return {
    externalId: job.externalId.trim(),
    company: job.company.trim(),
    title: job.title.trim(),
    location: job.location.trim(),
    description: job.description.trim(),
    url: job.url.trim(),
  };
}

function findProblem(job: DiscoveredJob): string | null {
  if (!job.externalId) return "missing id";
  if (!job.company) return "missing company";
  if (!job.title) return "missing title";
  if (!job.description) return "missing description";
  if (!/^https?:\/\//i.test(job.url)) return "link must start with http:// or https://";
  return null;
}

async function findLedgerByExternalId(externalId: string): Promise<LedgerRow | null> {
  const { data, error } = await supabase
    .from("seen_jobs")
    .select(LEDGER_COLUMNS)
    .eq("source", SOURCE)
    .eq("external_id", externalId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data as unknown as LedgerRow | null;
}

async function findLedgerByFingerprint(fingerprint: string): Promise<LedgerRow | null> {
  const { data, error } = await supabase
    .from("seen_jobs")
    .select(LEDGER_COLUMNS)
    .eq("fingerprint", fingerprint)
    .order("evaluated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data as unknown as LedgerRow | null;
}

export async function checkJob(input: DiscoveredJob): Promise<JobCheck> {
  const job = cleanJob(input);

  const problem = findProblem(job);
  if (problem) return { status: "invalid", reason: `Invalid job data: ${problem}` };

  const fingerprint = makeFingerprint(job.company, job.title, job.location);
  const contentHash = makeContentHash(job.title, job.description);

  const byIdRow = await findLedgerByExternalId(job.externalId);
  const byFingerprintRow = byIdRow ? null : await findLedgerByFingerprint(fingerprint);

  const decision = decideJobAction(
    job,
    byIdRow ? toExistingJob(byIdRow) : null,
    byFingerprintRow ? toExistingJob(byFingerprintRow) : null
  );

  if (decision.action === "skip") {
    return { status: "skip", reason: decision.reason };
  }

  if (
    decision.action === "update" &&
    byIdRow &&
    byIdRow.outcome === "shown" &&
    byIdRow.application_id === null
  ) {
    return { status: "skip", reason: "You deleted this job earlier, so it stays hidden" };
  }

  return {
    status: "evaluate",
    reason: decision.reason,
    job,
    decision,
    fingerprint,
    contentHash,
    applicationId: decision.action === "update" ? (byIdRow?.application_id ?? null) : null,
  };
}

async function insertApplication(
  job: DiscoveredJob,
  scoring: { score: number; details: string } | null
): Promise<number> {
  const { data, error } = await supabase
    .from("applications")
    .insert({
      company: job.company,
      role: job.title,
      description: job.description,
      url: job.url,
      source: SOURCE,
      match_score: scoring ? scoring.score : null,
      match_details: scoring ? scoring.details : null,
    })
    .select("id")
    .single();

  if (error) throw new Error(error.message);
  return (data as unknown as { id: number }).id;
}

async function refreshApplication(
  id: number,
  job: DiscoveredJob,
  scoring: { score: number; details: string } | null
): Promise<void> {
  const { error } = await supabase
    .from("applications")
    .update({
      company: job.company,
      role: job.title,
      description: job.description,
      url: job.url,
      match_score: scoring ? scoring.score : null,
      match_details: scoring ? scoring.details : null,
    })
    .eq("id", id);

  if (error) throw new Error(error.message);
}

async function releaseLedgerId(id: number): Promise<void> {
  const { error } = await supabase.from("seen_jobs").update({ external_id: null }).eq("id", id);

  if (error) throw new Error(error.message);
}

export async function saveOutcome(check: EvaluateCheck, outcome: JobOutcome): Promise<void> {
  const { job, decision, fingerprint, contentHash } = check;

  let applicationId = check.applicationId;

  if (outcome.kind === "shown") {
    if (applicationId === null) {
      applicationId = await insertApplication(job, outcome.scoring);
    } else {
      await refreshApplication(applicationId, job, outcome.scoring);
    }
  }

  const storedOutcome: StoredOutcome =
    outcome.kind === "shown" || applicationId !== null ? "shown" : outcome.kind;

  const values = {
    company: job.company,
    title: job.title,
    location: job.location,
    fingerprint,
    content_hash: contentHash,
    outcome: storedOutcome,
    application_id: applicationId,
    evaluated_at: new Date().toISOString(),
  };

  if (decision.action === "update") {
    const { error } = await supabase.from("seen_jobs").update(values).eq("id", decision.id);
    if (error) throw new Error(error.message);
    return;
  }

  if (decision.action === "replace") {
    await releaseLedgerId(decision.detachId);
  }

  const { error } = await supabase
    .from("seen_jobs")
    .insert({ ...values, source: SOURCE, external_id: job.externalId });
  if (error) throw new Error(error.message);
}

export async function forgetRejectedJobs(): Promise<void> {
  const { error } = await supabase
    .from("seen_jobs")
    .delete()
    .in("outcome", ["rejected_embeddings", "rejected_llm"]);

  if (error) throw new Error(error.message);
}