/** An editable list shown as chips: × removes one, typing + Enter (or comma) adds one. */
import { useState } from 'react'
import { Chip } from '@ui'

export function ChipList({
  label,
  values,
  onChange,
  variant = 'word',
  placeholder = 'Add…'
}: {
  label: string
  values: string[]
  onChange: (values: string[]) => void
  variant?: 'word' | 'jargon'
  placeholder?: string
}) {
  const [draft, setDraft] = useState('')
  const add = () => {
    const v = draft.trim()
    if (v && !values.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...values, v])
    setDraft('')
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label font-medium text-muted">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {values.map((v) => (
          <Chip key={v} variant={variant} onRemove={() => onChange(values.filter((x) => x !== v))}>
            {v}
          </Chip>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault()
              add()
            } else if (e.key === 'Backspace' && !draft && values.length) {
              onChange(values.slice(0, -1))
            }
          }}
          onBlur={add}
          placeholder={placeholder}
          aria-label={`Add to ${label}`}
          className="cp-focus h-6 min-w-28 flex-1 rounded-pill border border-glass-border bg-transparent px-2.5 text-label text-fg placeholder:text-subtle"
        />
      </div>
    </div>
  )
}
