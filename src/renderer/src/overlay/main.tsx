import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { OverlayApp } from './OverlayApp'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary dark>
      <OverlayApp />
    </ErrorBoundary>
  </StrictMode>
)
