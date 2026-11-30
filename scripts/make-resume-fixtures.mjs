// Regenerates the resume parser fixtures (src/main/resumes/fixtures): a PDF, a DOCX and a TXT
// with the same made-up resume. Run: node scripts/make-resume-fixtures.mjs
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import JSZip from 'jszip'

const out = join(dirname(fileURLToPath(import.meta.url)), '../src/main/resumes/fixtures')
const LINES = [
  'Priya Sharma',
  'Senior Backend Engineer',
  'priya.sharma@example.com',
  '',
  'Experience',
  'Stripe - Senior Software Engineer (2021 - present)',
  '- Led the migration of billing to Postgres with zero downtime',
  '- Cut p95 API latency by 40% with a caching layer',
  'Acme Corp - Software Engineer (2018 - 2021)',
  '- Built the payments reconciliation service in Go',
  '',
  'Skills: Go, Python, PostgreSQL, Kafka, AWS',
  '',
  'Education',
  'B.Tech Computer Science, IIT Bombay, 2018'
]

// TXT
writeFileSync(join(out, 'resume.txt'), LINES.join('\n') + '\n')

// PDF
const pdf = await PDFDocument.create()
const page = pdf.addPage([595, 842])
const font = await pdf.embedFont(StandardFonts.Helvetica)
LINES.forEach((line, i) => page.drawText(line, { x: 50, y: 780 - i * 18, size: 11, font }))
writeFileSync(join(out, 'resume.pdf'), await pdf.save())

// DOCX (a minimal valid package)
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const zip = new JSZip()
zip.file(
  '[Content_Types].xml',
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
)
zip.file(
  '_rels/.rels',
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
)
zip.file(
  'word/document.xml',
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    LINES.map((l) => `<w:p><w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`).join('') +
    '</w:body></w:document>'
)
writeFileSync(join(out, 'resume.docx'), await zip.generateAsync({ type: 'nodebuffer' }))
console.log('Wrote resume.txt, resume.pdf and resume.docx to', out)
