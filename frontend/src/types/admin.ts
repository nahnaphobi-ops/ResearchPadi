/** Shapes returned by the /admin API (see backend/src/controllers/admin.controller.ts). */

export interface Paged {
  page: number;
  totalPages: number;
}

export interface AdminOverview {
  totalUsers: number;
  totalRevenue: number;
  todayRevenue: number;
  activeSubscriptions: number;
  activeStandard: number;
  activePremium: number;
  totalPapers: number;
  completedPapers: number;
  processingPapers: number;
  failedTransactions: number;
}

export interface AdminUser {
  id: string;
  phone: string;
  full_name?: string;
  institution_type?: string;
  institution_name?: string;
  programme?: string;
  level?: string;
  created_at: string;
}

export interface AdminTransaction {
  id: string;
  user_id: string;
  type: 'credit' | 'debit';
  amount_ghs: number;
  product?: string;
  status: 'pending' | 'success' | 'failed';
  reference?: string;
  created_at: string;
}

export interface AdminSubscription {
  id: string;
  user_id: string;
  plan: 'standard' | 'premium';
  status: string;
  started_at: string;
  expires_at?: string;
  users?: { full_name?: string };
}

export interface AdminPaper {
  id: string;
  user_id: string;
  title?: string;
  topic?: string;
  status: string;
  actual_word_count?: number;
  target_word_count?: number;
  citation_status?: 'verified' | 'needs_review' | null;
  created_at: string;
}

/** The supervisor's final check (backend services/pipeline-v2/final-check.ts and final-check.service.ts). */
export type HoldCode =
  | 'pipeline_failed' | 'citation_keys' | 'author_year' | 'chapter_cut_off' | 'citation_needed'
  | 'review_open_issues' | 'review_failed' | 'review_timeout' | 'library_stopped' | 'claims_left_out'
  | 'privacy_flags';

/** A care study privacy flag: where and what kind, never the flagged text (backend services/care-study/privacy-agent.ts). */
export type PrivacyFlagCategory =
  | 'date' | 'facility' | 'ward_bed' | 'contact' | 'id_number' | 'address' | 'full_name' | 'other' | 'check_failed';

export interface PrivacyFlagRow {
  id: string;
  category: PrivacyFlagCategory;
  source: 'rules' | 'model';
  /** 1-based paragraph of the final version; rules add the characters. Null: read the whole paper. */
  location: { paragraph: number; start?: number; length?: number } | null;
  status: 'open' | 'cleared' | 'fixed';
  resolved_at: string | null;
}

export interface HoldReason {
  code: HoldCode;
  count: number;
}

export interface FinalCheckPaper {
  id: string;
  user_id: string;
  topic?: string;
  status: string;
  held_at: string | null;
  final_check_reasons: HoldReason[];
  citation_status?: 'verified' | 'needs_review' | null;
  target_word_count?: number;
  created_at: string;
}

export type VersionStage = 'draft' | 'review-r1' | 'review-r2' | 'final' | 'supervisor-edit';

export interface PaperVersion {
  stage: VersionStage;
  content: string;
  student_copy: string | null;
  created_by: string | null;
  created_at: string;
}

export interface FinalCheckSuggestion {
  id: string;
  section: string;
  type: string;
  severity: 'high' | 'medium' | 'low';
  original: string;
  suggested: string;
  reason: string;
  fix: 'applied' | 'stale' | 'ambiguous' | 'rejected_keys' | 'declined' | 'no_fix' | 'not_applied';
  replacement?: string;
}

export interface FinalCheckRound {
  round: number;
  notesError: string | null;
  error: string | null;
  suggestions: FinalCheckSuggestion[];
}

export interface FinalCheckLibraryItem {
  key: string;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  origin: string;
  status: string;
  support: { claimId: string }[];
}

export interface FinalCheckClaim {
  id: string;
  section: string;
  status: string;
  action: 'cite' | 'soften' | 'remove_or_flag';
  keys: string[];
  text: string;
}

export interface FinalCheckDetail {
  paper: FinalCheckPaper & {
    course?: string;
    institution_name?: string;
    programme?: string;
    citation_report?: {
      total_citations: number;
      verified: number;
      orphan_in_text: string[];
      unused_references: string[];
      policy?: { action: string; unverified_ratio: number };
    } | null;
  };
  versions: PaperVersion[];
  reviewRounds: FinalCheckRound[];
  library: FinalCheckLibraryItem[];
  claims: FinalCheckClaim[];
  /** Care studies held by the privacy check; absent from an older backend. */
  privacyFlags?: PrivacyFlagRow[];
}
