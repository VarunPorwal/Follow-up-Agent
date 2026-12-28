export type Status = "NOT_STARTED" | "CHASING" | "PROMISED" | "DISPUTED" | "AWAITING_CONFIRMATION" | "ON_HOLD" | "NO_RESPONSE" | "PAID" | "CLOSED";

export interface AppState {
  sim_now: string; day_seconds: number; paused: boolean; sending_paused: boolean; mail_mode: "fake" | "gmail"; ai_mode: "fake" | "gemini"; model: string;
  last_inbox_check: string | null; mail_error: string | null; ai_error: string | null; ai_last_ok: string | null; worker_alive: boolean;
  emails_this_run: number; max_emails: number; counts: Record<Status, number>; attention: number; outstanding: number; can_simulate: boolean; can_reset: boolean;
  version: string | null; undo_seconds: number; customer_inbox: string; has_evals: boolean;
}
export interface TrackItem { kind: "sent" | "reply" | "person" | "flag" | "promise" | "planned" | "end"; at: string; label: string; state?: string }
export interface InvoiceRow {
  invoice_no: string; customer: string; contact_name: string; email: string; amount: number; received: number; balance: number; due_date: string; days_overdue: number;
  status: Status; status_label: string; next: { text: string; at: string | null }; round: number; replied: boolean; track: TrackItem[]; closing_note: string | null;
  case: { id: number; code: string; label: string; priority: number } | null;
  promises: { due: string; amount: number | null; group_amount: number | null; group_invoices: string[]; precision: string; status: string }[];
}
export interface CaseRow {
  id: number; version: number; priority: number; code: string; label: string; text: string; quote: string | null; extra: number; opened_real: string; opened_sim: string;
  waiting_seconds: number; invoice: InvoiceRow | null; sender: string | null; actions: Action[];
}
export interface Check { name: string; ok: boolean; detail: string }
export interface Reading {
  accepted: boolean; attempts: number; model: string; prompt_version: string; latency_ms: number | null; tokens_in: number | null; tokens_out: number | null; checks: Check[];
  error: string | null; intent: string | null; proposed: string | null; label: string | null; sub_type: string | null; evidence: string | null;
  instalments: { due: string; amount: number | null; precision: string; phrase: string | null }[]; paid_amount: number | null; reference: string | null; deduction: string | null;
  invoice_nos: string[]; flags: string[]; lessons: number[];
}
export interface ReplyItem {
  kind: "reply"; id: number; at: string; sender: string; subject: string; text: string; clean_text: string; mail_kind: string; match_method: string | null; invoice_nos: string[];
  attachments: string[]; truncated: boolean; hidden_text: boolean; status: string; outcome: string | null; reading: Reading | null;
}
export interface EmailItem { kind: "email"; id: number; at: string | null; step: string; round: number; to: string; subject: string; body: string; status: string }
export type Item = ReplyItem | EmailItem;
/** The next email as it will be sent, with the playbook's own wording beside it. */
export interface NextEmail { step: string; to: string; at: string; subject: string; body: string; custom: boolean; usual: { subject: string; body: string } }
export interface Action { id: string; label: string; effect: string; needs?: "note" | "amount" | "promise" | "contact" | "invoice" | "message"; email?: NextEmail }
export interface CaseReason {
  code: string; label: string; priority: number; text: string; evidence: string | null; message_id: number | null; at_sim: string; hints: string[]; flags: string[];
  claim: { paid_amount?: number; deduction?: string; promise_date?: string; promise_amount?: number };
}
export interface CaseDetail {
  id: number; version: number; status: string; priority: number; code: string; label: string; text: string; reasons: CaseReason[]; suggestion: string; actions: Action[];
  opened_real: string; opened_sim: string; message_id: number | null; invoice: InvoiceRow | null; conversation: Item[];
}
export interface LogEvent {
  id: number; real_time: string; sim_time: string; invoice_no: string | null; customer: string | null; actor: "agent" | "person" | "system"; type: string; before: string | null; after: string | null;
  before_code: Status | null; after_code: Status | null; reason: string; rule: string | null; evidence: string | null; model: string | null; prompt_version: string | null; understood: string | null; details: Record<string, unknown>;
}
export interface InvoiceDetail { invoice: InvoiceRow; conversation: Item[]; events: LogEvent[]; siblings: { invoice_no: string; status: Status; status_label: string; balance: number }[]; invoice_date: string; next_email: NextEmail | null; plan: PlannedEmail[] }
export interface PlannedEmail extends NextEmail { number: number }
export interface ReplyRow {
  id: number; at: string; customer: string; invoice_nos: string[]; kind: string; label: string; text: string; paid_amount: number | null; case_id: number | null; status: Status | null;
  instalments: { due: string; amount: number | null }[];
}
export interface Sample { n: number; customer: string; invoice_nos: string[]; text: string }
