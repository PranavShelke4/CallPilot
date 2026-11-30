import { Component, type ErrorInfo, type ReactNode } from 'react'

interface State {
  error: Error | null
}

/**
 * Catches render errors so a bug shows a message with a Reload button instead of leaving
 * the window blank (which looks like the app stopped answering).
 */
export class ErrorBoundary extends Component<{ children: ReactNode; dark?: boolean }, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI error', error, info.componentStack)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    const dark = this.props.dark ?? false
    return (
      <div
        role="alert"
        className={`flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm ${
          dark ? 'rounded-2xl bg-neutral-900/90 text-neutral-200' : 'text-neutral-700'
        }`}
      >
        <p className="font-medium">Something went wrong in this window.</p>
        <p className={`max-w-sm text-xs ${dark ? 'text-neutral-400' : 'text-neutral-500'}`}>
          {error.message}
        </p>
        <button
          type="button"
          onClick={() => location.reload()}
          className={`no-drag rounded-md px-3 py-1 text-xs font-medium ${
            dark
              ? 'bg-white/10 hover:bg-white/20'
              : 'border border-neutral-300 hover:bg-neutral-100'
          }`}
        >
          Reload
        </button>
      </div>
    )
  }
}
