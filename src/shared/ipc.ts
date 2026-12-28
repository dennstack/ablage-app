import type { WordBox } from './find'
import type {
  Category,
  CategorySaveInput,
  CategorySaveResult,
  CategoryState,
  DashboardData,
  Document,
  DocumentPage,
  DocumentPatch,
  DocumentQuery,
  FolderInput,
  ImportResult,
  ModelTestResult,
  OllamaStatus,
  PagePosition,
  PhysicalFolder,
  PhysicalFolderWithCount,
  PhysicalReference,
  RebuildResult,
  ReferenceInput,
  ScanCapabilities,
  ScanDevice,
  ScanOptions,
  ScanPage,
  ScanProgress,
  Settings,
  UpdateState
} from './types'

/** Every method maps 1:1 to an `ipcMain.handle(<name>)` channel. */
export interface AblageApi {
  'settings:get'(): Settings
  'settings:update'(patch: Partial<Settings>): Settings
  'settings:pickLibrary'(): string | null
  'settings:testOllama'(): OllamaStatus
  'settings:testModels'(samplePng: Uint8Array): ModelTestResult
  'settings:openOllamaDownload'(): void
  'updates:state'(): UpdateState
  'updates:check'(): UpdateState
  'updates:download'(): UpdateState
  'updates:install'(): void
  'updates:openDownloads'(): void
  'settings:openLibrary'(): void

  'categories:list'(): Category[]
  'categories:openFile'(): void
  'categories:load'(): CategoryState
  'categories:retrySync'(): CategorySaveResult
  'categories:save'(input: CategorySaveInput): CategorySaveResult

  'dashboard:get'(): DashboardData

  'documents:list'(query: DocumentQuery): DocumentPage
  'documents:get'(id: string): Document | null
  'documents:update'(id: string, patch: DocumentPatch): Document
  /** Accepts the classification of a document in `review`. */
  'documents:confirm'(id: string): Document
  'documents:delete'(id: string): void
  'documents:reprocess'(id: string): void
  'documents:reclassify'(id: string): void
  'documents:showInFolder'(id: string): void
  'documents:openExternal'(id: string): void
  /** Word positions per page of a scan; recognized on first use. */
  'documents:words'(id: string): WordBox[][]
  /** Adds the pages of `otherId` to `id` and moves `otherId` to the trash. */
  'documents:merge'(id: string, otherId: string, position: PagePosition): void
  /** Adding pages would invalidate a digital signature. */
  'documents:isSigned'(id: string): boolean
  'documents:pickAndImport'(): ImportResult[]
  'documents:importPaths'(paths: string[]): ImportResult[]
  'documents:suggestions'(prefix: string): string[]

  'trash:list'(): DocumentPage
  'trash:restore'(id: string): void
  'trash:purge'(id: string): void

  'library:rebuild'(): RebuildResult

  'folders:list'(): PhysicalFolderWithCount[]
  'folders:create'(input: FolderInput): PhysicalFolder
  'folders:delete'(code: string): void
  'references:list'(folderCode?: string): PhysicalReference[]
  'references:create'(input: ReferenceInput): PhysicalReference
  'references:update'(id: string, patch: Partial<ReferenceInput>): PhysicalReference
  'references:delete'(id: string): void
  'references:generateCode'(): string

  'scan:devices'(): ScanDevice[]
  'scan:probe'(address: string): ScanDevice
  'scan:capabilities'(device: ScanDevice): ScanCapabilities
  /** Scans and appends to the pending document; returns all its pages. */
  'scan:acquire'(device: ScanDevice, options: ScanOptions): ScanPage[]
  'scan:pages'(): ScanPage[]
  'scan:removePage'(id: string): ScanPage[]
  'scan:movePage'(id: string, delta: number): ScanPage[]
  /** Imports the pending pages as one PDF, or appends them to an existing document. */
  'scan:finish'(appendTo?: string): ImportResult
  'scan:discard'(): void
}

export type Channel = keyof AblageApi

export const channels: Channel[] = [
  'settings:get',
  'settings:update',
  'settings:pickLibrary',
  'settings:testOllama',
  'settings:testModels',
  'settings:openOllamaDownload',
  'settings:openLibrary',
  'categories:list',
  'categories:openFile',
  'categories:load',
  'categories:retrySync',
  'categories:save',
  'dashboard:get',
  'documents:list',
  'documents:get',
  'documents:update',
  'documents:confirm',
  'documents:delete',
  'documents:reprocess',
  'documents:reclassify',
  'documents:showInFolder',
  'documents:openExternal',
  'documents:words',
  'documents:merge',
  'documents:isSigned',
  'documents:pickAndImport',
  'documents:importPaths',
  'documents:suggestions',
  'trash:list',
  'trash:restore',
  'trash:purge',
  'library:rebuild',
  'folders:list',
  'folders:create',
  'folders:delete',
  'references:list',
  'references:create',
  'references:update',
  'references:delete',
  'references:generateCode',
  'scan:devices',
  'scan:probe',
  'scan:capabilities',
  'scan:acquire',
  'scan:pages',
  'scan:removePage',
  'scan:movePage',
  'scan:finish',
  'scan:discard',
  'updates:state',
  'updates:check',
  'updates:download',
  'updates:install',
  'updates:openDownloads'
]

/** Main → renderer events. */
export interface AblageEvents {
  'documents:changed': { id: string }
  'updates:changed': UpdateState
  'scan:progress': ScanProgress
}

export type Promisified<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never
}

export interface AblageBridge {
  invoke: Promisified<AblageApi>
  on<E extends keyof AblageEvents>(event: E, cb: (payload: AblageEvents[E]) => void): () => void
  /** Resolves the absolute path of a dropped File (Electron webUtils). */
  pathForFile(file: File): string
}

/** Worker window protocol (main ↔ hidden pdf renderer). */
export interface WorkerRequest {
  jobId: string
  kind: 'pdf' | 'image'
  data: Uint8Array
  /** Return only these pages (from 1), rendered to PNG for vision OCR. */
  renderPages?: number[]
  /** Only re-encode the image as JPEG. */
  toJpeg?: boolean
  /** Only recognize word positions. */
  words?: boolean
}

export interface WorkerPage {
  text: string
  png?: Uint8Array
  jpeg?: Uint8Array
  /** Hardly any text, but an image covers most of the page. */
  scanned?: boolean
  words?: WordBox[]
}

export interface WorkerResponse {
  jobId: string
  pages?: WorkerPage[]
  thumbnail?: Uint8Array
  error?: string
}
