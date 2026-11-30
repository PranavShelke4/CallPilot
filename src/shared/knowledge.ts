/** What the settings page shows about the profile and documents (no file contents). */
export interface KnowledgeInfo {
  profile: {
    name: string
    /** Approximate tokens of what goes into the prompt. */
    tokens: number
    summarized: boolean
    /** Start of the (summarised) profile, to check it. */
    preview: string
    updatedAt: string
  } | null
  documents: {
    id: string
    name: string
    type: string
    scope: 'global' | 'session'
    chunks: number
    tokens: number
  }[]
  /** Why document search isn't working (e.g. no embedding key), if so. */
  problem: string | null
}

/** A document from a file, or pasted text. */
export interface DocumentInput {
  name: string
  data?: Uint8Array | undefined
  text?: string | undefined
}
