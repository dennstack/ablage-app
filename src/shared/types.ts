/** `review`: processed, but the classification needs a human look. */
export type DocStatus = 'pending' | 'processing' | 'done' | 'review' | 'error'

export interface Deadline {
  id: string
  /** e.g. `zahlung`, `kuendigung`, `frist`, as the classifier names it. */
  type: string
  due_date: string | null
  amount: number | null
  /** Notice period: action is due this many days before `due_date`. */
  notice_days: number | null
  description: string
  done: boolean
  /** Created or edited by the user; reclassifying must not touch it. */
  manual?: boolean
  /** What the classifier found before the user edited it, to recognise it next time. */
  origin?: { type: string; due_date: string | null }
}

export type DeadlineFields = Pick<Deadline, 'type' | 'due_date' | 'amount' | 'notice_days' | 'description'>

export interface UpcomingDeadline extends Deadline {
  document_id: string
  document_title: string
  /** `due_date` minus `notice_days`. */
  action_date: string
}

export interface Document {
  id: string
  title: string
  category_id: string
  status: DocStatus
  status_message: string | null
  ocr_text: string | null
  ocr_source: string | null
  relative_path: string
  file_hash: string
  original_filename: string
  mime_type: string
  doc_date: string | null
  sender: string | null
  amount: number | null
  classifier_source: string | null
  classifier_response: string | null
  deadlines: Deadline[]
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface DocumentListItem extends Omit<Document, 'ocr_text' | 'classifier_response' | 'deadlines'> {
  snippet?: string
}

export type DocumentPatch = Partial<
  Pick<Document, 'title' | 'category_id' | 'doc_date' | 'sender' | 'amount' | 'deadlines'>
>

export interface DocumentQuery {
  q?: string
  category?: string
  status?: DocStatus
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export interface DocumentPage {
  items: DocumentListItem[]
  total: number
}

export interface Category {
  id: string
  label: string
  keywords: string[]
  subcategories?: Category[]
}

export interface CategoryUsage {
  documents: number
  trashed: number
  references: number
}

export interface CategorySaveInput {
  categories: Category[]
  /** Deleted category id → id that takes over its documents and references. */
  reassign: Record<string, string>
  /** `CategoryState.version` the draft is based on. */
  version: string
}

export interface CategoryState {
  categories: Category[]
  usage: Record<string, CategoryUsage>
  version: string
  /** Library writes still owed by earlier saves. */
  pendingSync: number
}

export interface CategorySaveResult {
  moved: number
  failed: { id: string; title: string; message: string }[]
}

export interface PhysicalFolder {
  code: string
  label: string
  location: string | null
  created_at: string
}

export interface PhysicalFolderWithCount extends PhysicalFolder {
  reference_count: number
}

export interface PhysicalReference {
  id: string
  folder_code: string
  doc_id_code: string
  title: string
  category_id: string
  description: string | null
  doc_date: string | null
  sender: string | null
  created_at: string
}

export type ReferenceInput = Omit<PhysicalReference, 'id' | 'created_at'>
export type FolderInput = Omit<PhysicalFolder, 'created_at'>

export type ClassifierMode = 'ollama' | 'rules'
export type ThemeMode = 'system' | 'light' | 'dark'

export interface Settings {
  libraryPath: string | null
  pathTemplate: string
  ollamaUrl: string
  ollamaModel: string
  ollamaVisionModel: string
  classifierMode: ClassifierMode
  /** Ollama results below this confidence get status `review`. */
  reviewThreshold: number
  watchInbox: boolean
  inboxPollSeconds: number
  theme: ThemeMode
  /** First-run wizard (library + Ollama check) finished. */
  setupCompleted: boolean
  /** Opt-in: only this setting lets the app contact GitHub on its own. */
  autoUpdate: boolean
  /** Last used scanner; kept so manually added devices survive restarts. */
  scanDevice: ScanDevice | null
  scanOptions: ScanOptions
}

/** Where added pages go relative to the existing ones. */
export type PagePosition = 'before' | 'after'

export type ScanKind = 'escl' | 'wia'

export interface ScanDevice {
  /** `escl:<base url>` or `wia:<device id>`. */
  id: string
  name: string
  kind: ScanKind
}

export interface ScanOptions {
  source: 'platen' | 'adf'
  duplex: boolean
  color: 'color' | 'gray'
  resolution: number
}

export interface ScanCapabilities {
  platen: boolean
  adf: boolean
  duplex: boolean
  color: boolean
  gray: boolean
  resolutions: number[]
}

export interface ScanPage {
  id: string
  /** Small JPEG data URL. */
  preview: string
}

export interface ScanProgress {
  pages: number
}

export type UpdatePhase = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error'

export interface UpdateState {
  /** False for portable, ZIP and self-built versions: they never contact the update server. */
  supported: boolean
  phase: UpdatePhase
  version?: string
  percent?: number
  error?: string
}

export interface ImportResult {
  file: string
  status: 'queued' | 'duplicate' | 'error'
  id?: string
  existing_id?: string
  existing_title?: string
  error?: string
}

export interface OllamaStatus {
  reachable: boolean
  models: string[]
  /** Configured text/vision models that are not pulled yet. */
  missingModels: string[]
  /** URL points to this machine. */
  local: boolean
  /** Ollama binary found locally; null when the URL is remote. */
  installed: boolean | null
  platform: string
  error?: string
  latency_ms?: number
}

export interface ModelCheck {
  model: string
  installed: boolean
  ok: boolean
  latency_ms?: number
  detail?: string
  error?: string
}

export interface ModelTestResult {
  text: ModelCheck
  vision: ModelCheck
}

export interface RebuildResult {
  restored: number
  missing: number
  errors: string[]
}

export interface DashboardData {
  recent: DocumentListItem[]
  /** Open deadlines whose action date is at most 30 days ahead, overdue ones included. */
  deadlines: UpcomingDeadline[]
  counts: { total: number; pending: number; review: number; errors: number; references: number }
}
