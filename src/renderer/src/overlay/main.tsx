import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import { OverlayApp } from './OverlayApp'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <OverlayApp />
  </StrictMode>
)
