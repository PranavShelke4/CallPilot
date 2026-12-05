import { create } from 'zustand'

/** Terms in the answer on screen (set by the answer panel), shown after Them's term chips. */
interface TermsStore {
  answerTerms: string[]
  setAnswerTerms: (terms: string[]) => void
}

export const useTermsStore = create<TermsStore>()((set) => ({
  answerTerms: [],
  setAnswerTerms: (answerTerms) =>
    set((s) => (s.answerTerms.join('\n') === answerTerms.join('\n') ? s : { answerTerms }))
}))
