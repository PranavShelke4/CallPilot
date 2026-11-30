import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { HomeApp } from './HomeApp'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <HomeApp />
    </ErrorBoundary>
  </StrictMode>
)
