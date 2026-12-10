import { useEffect, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import { Card, Field, Notice, PageHeader } from '../components/ui'
import { normalizeSearch } from '../lib/members'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

type Key = 'full_name' | 'phone' | 'document_type' | 'document_number' | 'birth_date' | 'guardian_name' | 'guardian_phone' | 'notes' | 'plan_name' | 'due_date'
type ImportRow = Partial<Record<Key, string>> & { _line: number }
interface Result { row: number; ok: boolean; member_id?: string; message?: string }

// Encabezados que se reconocen (sin tildes ni mayúsculas)
const COLUMNS: { key: Key; header: string; aliases: string[] }[] = [
  { key: 'full_name', header: 'Nombre completo', aliases: ['nombre completo', 'nombre', 'nombres', 'cliente', 'usuario', 'socio', 'nombres y apellidos'] },
  { key: 'phone', header: 'Teléfono', aliases: ['telefono', 'celular', 'tel', 'whatsapp', 'movil', 'numero', 'contacto'] },
  { key: 'document_type', header: 'Tipo de documento', aliases: ['tipo de documento', 'tipo documento', 'tipo doc', 'tipo'] },
  { key: 'document_number', header: 'Documento', aliases: ['documento', 'numero de documento', 'numero documento', 'cedula', 'identificacion', 'cc', 'n documento', 'no documento'] },
  { key: 'birth_date', header: 'Fecha de nacimiento', aliases: ['fecha de nacimiento', 'fecha nacimiento', 'nacimiento', 'cumpleanos'] },
  { key: 'guardian_name', header: 'Acudiente', aliases: ['acudiente', 'nombre acudiente', 'nombre del acudiente'] },
  { key: 'guardian_phone', header: 'Teléfono acudiente', aliases: ['telefono acudiente', 'telefono del acudiente', 'celular acudiente'] },
  { key: 'notes', header: 'Notas', aliases: ['notas', 'nota', 'observaciones', 'observacion'] },
  { key: 'plan_name', header: 'Plan', aliases: ['plan', 'nombre del plan', 'membresia'] },
  { key: 'due_date', header: 'Vence', aliases: ['vence', 'vencimiento', 'fecha de vencimiento', 'fecha vencimiento', 'fecha vence'] },
]

const CHUNK = 200
const pad = (n: number) => String(n).padStart(2, '0')

function cellText(v: unknown): string {
  if (v == null) return ''
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`
  if (typeof v === 'object') {
    const o = v as { text?: string; result?: unknown; richText?: { text: string }[] }
    if (o.richText) return o.richText.map((t) => t.text).join('')
    if (o.result !== undefined) return cellText(o.result)
    if (o.text) return String(o.text)
    return ''
  }
  return String(v).trim()
}

/** Acepta 2026-01-31, 31/01/2026 o 31-01-2026 */
function toIsoDate(s: string): string {
  const t = s.trim()
  if (!t) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t
  const m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3]
    return `${y}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`
  }
  return t // el servidor responde "Fecha no válida"
}

function cleanPhone(s: string): string {
  const d = s.replace(/\D/g, '')
  return d.length === 12 && d.startsWith('57') ? d.slice(2) : d
}

async function parseFile(file: File): Promise<{ rows: ImportRow[]; found: Key[] }> {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await file.arrayBuffer())
  const ws = wb.worksheets[0]
  if (!ws) throw new Error('El archivo no tiene hojas.')

  // Busca la fila de encabezados en las primeras 10 filas
  let headerRow = 0
  let map: Partial<Record<number, Key>> = {}
  for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRow; r++) {
    const candidate: Partial<Record<number, Key>> = {}
    ws.getRow(r).eachCell((cell, col) => {
      const h = normalizeSearch(cellText(cell.value)).replace(/[.:#°º]/g, '').replace(/\s+/g, ' ').trim()
      const match = COLUMNS.find((c) => c.aliases.includes(h))
      if (match && !Object.values(candidate).includes(match.key)) candidate[col] = match.key
    })
    const keys = Object.values(candidate)
    if (keys.includes('full_name') && keys.includes('phone')) {
      headerRow = r
      map = candidate
    }
  }
  if (!headerRow) throw new Error('No encontré los encabezados. Debe haber al menos una columna "Nombre completo" y otra "Teléfono".')

  const rows: ImportRow[] = []
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row: ImportRow = { _line: r }
    let any = false
    ws.getRow(r).eachCell((cell, col) => {
      const key = map[col]
      if (!key) return
      let v = cellText(cell.value)
      if (key === 'birth_date' || key === 'due_date') v = toIsoDate(v)
      if (key === 'phone' || key === 'guardian_phone') v = cleanPhone(v)
      if (v) {
        row[key] = v
        any = true
      }
    })
    if (any) rows.push(row)
  }
  return { rows, found: Object.values(map) as Key[] }
}

async function downloadTemplate() {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Usuarios')
  ws.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: Math.max(16, c.header.length + 4) }))
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  ws.getRow(1).eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5B3FD9' } }
  })
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  const help = wb.addWorksheet('Instrucciones')
  help.getColumn(1).width = 100
  ;[
    'Llena una fila por usuario en la hoja "Usuarios". No cambies los encabezados.',
    'Obligatorios: Nombre completo y Teléfono (solo números, 7 a 15 dígitos).',
    'Tipo de documento: CC, TI, CE, PA, RC o PPT. Si lo dejas vacío y hay documento, queda CC.',
    'Fechas en formato DD/MM/AAAA o como fecha de Excel.',
    'Plan y Vence son opcionales, pero van juntos: el nombre del plan tal como está en Planes y la fecha en que vence.',
    'Los usuarios que ya existan (mismo documento, o mismo nombre y teléfono) no se duplican.',
  ].forEach((t) => help.addRow([t]))
  const buf = await wb.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'plantilla-usuarios.xlsx'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function Import() {
  const [plans, setPlans] = useState<string[]>([])
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<ImportRow[] | null>(null)
  const [found, setFound] = useState<Key[]>([])
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [results, setResults] = useState<(Result & { line: number; name: string })[] | null>(null)

  useEffect(() => {
    supabase.from('plans').select('name').eq('active', true).order('sort_order').then(({ data }) => setPlans((data ?? []).map((p) => p.name)))
  }, [])

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    setRows(null)
    setResults(null)
    setFileName(file.name)
    if (!/\.xlsx$/i.test(file.name)) return setError('El archivo debe ser de Excel (.xlsx). Si es .xls o .csv, ábrelo en Excel y guárdalo como .xlsx.')
    try {
      const parsed = await parseFile(file)
      if (parsed.rows.length === 0) return setError('El archivo no tiene filas con datos.')
      if (parsed.rows.length > 2000) return setError('Máximo 2.000 usuarios por archivo. Divide el archivo en partes.')
      setRows(parsed.rows)
      setFound(parsed.found)
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith('No ') ? err.message : 'No se pudo leer el archivo. Revisa que sea un Excel válido.')
    }
  }

  async function runImport() {
    if (!rows) return
    setError('')
    setProgress(0)
    const out: (Result & { line: number; name: string })[] = []
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK)
      const { data, error } = await supabase.rpc('import_members', { p_rows: chunk.map(({ _line: _, ...r }) => r) })
      if (error) {
        setError(`Se detuvo en la fila ${chunk[0]._line}: ${rpcMessage(error)}`)
        break
      }
      for (const r of data as Result[]) {
        const src = chunk[r.row - 1]
        out.push({ ...r, line: src._line, name: src.full_name ?? '' })
      }
      setProgress(Math.min(i + CHUNK, rows.length))
    }
    setResults(out)
    setRows(null)
    setProgress(null)
  }

  const okCount = results?.filter((r) => r.ok).length ?? 0
  const failed = results?.filter((r) => !r.ok) ?? []

  return (
    <>
      <PageHeader title="Importar usuarios" subtitle="Carga la lista de clientes desde un archivo de Excel." />
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <Card>
            <h2 className="mb-2 text-lg font-semibold">1. Prepara el archivo</h2>
            <p className="text-sm text-muted">
              Usa la plantilla o tu propio Excel. Se reconocen columnas como Nombre, Teléfono o Celular, Documento o Cédula, Fecha de nacimiento, Acudiente, Notas, Plan y Vence.
            </p>
            <button type="button" className="btn-ghost mt-3" onClick={downloadTemplate}>Descargar plantilla</button>
          </Card>

          <Card>
            <h2 className="mb-3 text-lg font-semibold">2. Escoge el archivo</h2>
            <Field label="Archivo de Excel (.xlsx)">
              <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="input" onChange={onFile} disabled={progress !== null} />
            </Field>
            {error && <div className="mt-3"><Notice kind="error">{error}</Notice></div>}
          </Card>

          {rows && (
            <Card>
              <h2 className="mb-1 text-lg font-semibold">3. Revisa e importa</h2>
              <p className="mb-3 text-sm text-muted">
                {fileName}: <strong>{rows.length}</strong> filas. Columnas encontradas: {found.map((k) => COLUMNS.find((c) => c.key === k)?.header).join(', ')}.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-muted">
                    <tr>
                      <th className="py-1 pr-3">Fila</th>
                      <th className="py-1 pr-3">Nombre</th>
                      <th className="py-1 pr-3">Teléfono</th>
                      <th className="py-1 pr-3">Documento</th>
                      <th className="py-1 pr-3">Plan</th>
                      <th className="py-1">Vence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rows.slice(0, 8).map((r) => (
                      <tr key={r._line}>
                        <td className="py-1 pr-3 text-muted">{r._line}</td>
                        <td className="py-1 pr-3">{r.full_name}</td>
                        <td className="py-1 pr-3">{r.phone}</td>
                        <td className="py-1 pr-3">{r.document_number ? `${r.document_type ?? 'CC'} ${r.document_number}` : ''}</td>
                        <td className="py-1 pr-3">{r.plan_name}</td>
                        <td className="py-1">{r.due_date}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > 8 && <p className="mt-2 text-xs text-muted">… y {rows.length - 8} más.</p>}
              <button type="button" className="btn-primary mt-4 w-full" onClick={runImport} disabled={progress !== null}>
                {progress !== null ? `Importando… ${progress} de ${rows.length}` : `Importar ${rows.length} usuarios`}
              </button>
            </Card>
          )}

          {results && (
            <Card>
              <h2 className="mb-2 text-lg font-semibold">Resultado</h2>
              <Notice kind={failed.length ? 'error' : 'ok'}>
                {okCount} {okCount === 1 ? 'usuario importado' : 'usuarios importados'}
                {failed.length > 0 && `, ${failed.length} ${failed.length === 1 ? 'fila no se cargó' : 'filas no se cargaron'}`}.
              </Notice>
              {failed.length > 0 && (
                <ul className="mt-3 divide-y divide-line text-sm">
                  {failed.map((r) => (
                    <li key={r.line} className="py-2">
                      <span className="text-muted">Fila {r.line}</span> · {r.name || 'sin nombre'}: <span className="text-danger">{r.message}</span>
                    </li>
                  ))}
                </ul>
              )}
              {okCount > 0 && <Link to="/usuarios" className="btn-ghost mt-4">Ver usuarios</Link>}
            </Card>
          )}
        </div>

        <Card className="h-fit">
          <h2 className="mb-2 text-lg font-semibold">Planes para la columna Plan</h2>
          <p className="mb-2 text-sm text-muted">Escribe el nombre exacto. Con plan y fecha de vence, el usuario queda activo hasta esa fecha.</p>
          <ul className="space-y-1 text-sm">
            {plans.map((p) => <li key={p}>• {p}</li>)}
          </ul>
        </Card>
      </div>
    </>
  )
}
