// Dibuja el comprobante como imagen PNG para pegarla o compartirla en WhatsApp

export type ReceiptLine =
  | { kind: 'title'; text: string }
  | { kind: 'center'; text: string; muted?: boolean; bold?: boolean; color?: string }
  | { kind: 'row'; left: string; right?: string; muted?: boolean; bold?: boolean; strike?: boolean; color?: string; big?: boolean }
  | { kind: 'text'; text: string; muted?: boolean; small?: boolean }
  | { kind: 'rule' }
  | { kind: 'image'; img: HTMLImageElement; height: number }
  | { kind: 'gap' }

const W = 600
const PAD = 36
const SCALE = 2
const INK = '#14121f'
const MUTED = '#6b6880'
const VIOLET = '#D9780A'

const font = (size: number, weight = 500, display = false) =>
  `${weight} ${size}px ${display ? "'Chakra Petch'" : "'Manrope'"}, system-ui, sans-serif`

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const words = text.split(' ')
  const out: string[] = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (ctx.measureText(next).width > max && line) {
      out.push(line)
      line = w
    } else line = next
  }
  if (line) out.push(line)
  return out.length ? out : ['']
}

function layout(ctx: CanvasRenderingContext2D, lines: ReceiptLine[], draw: boolean): number {
  let y = PAD
  const inner = W - PAD * 2
  for (const l of lines) {
    if (l.kind === 'image') {
      const w = (l.img.naturalWidth / l.img.naturalHeight) * l.height
      if (draw) ctx.drawImage(l.img, (W - w) / 2, y, w, l.height)
      y += l.height + 10
      continue
    }
    if (l.kind === 'gap') {
      y += 10
      continue
    }
    if (l.kind === 'rule') {
      if (draw) {
        ctx.strokeStyle = '#c9c6d8'
        ctx.setLineDash([6, 5])
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(PAD, y + 8)
        ctx.lineTo(W - PAD, y + 8)
        ctx.stroke()
        ctx.setLineDash([])
      }
      y += 18
      continue
    }
    if (l.kind === 'title') {
      ctx.font = font(30, 700, true)
      for (const t of wrap(ctx, l.text, inner)) {
        if (draw) {
          ctx.fillStyle = VIOLET
          ctx.textAlign = 'center'
          ctx.fillText(t, W / 2, y + 30)
        }
        y += 38
      }
      continue
    }
    if (l.kind === 'center') {
      ctx.font = font(l.bold ? 18 : 15, l.bold ? 700 : 500)
      for (const t of wrap(ctx, l.text, inner)) {
        if (draw) {
          ctx.fillStyle = l.color ?? (l.muted ? MUTED : INK)
          ctx.textAlign = 'center'
          ctx.fillText(t, W / 2, y + 18)
        }
        y += 24
      }
      continue
    }
    if (l.kind === 'text') {
      ctx.font = font(l.small ? 13 : 15, 500)
      for (const t of wrap(ctx, l.text, inner)) {
        if (draw) {
          ctx.fillStyle = l.muted ? MUTED : INK
          ctx.textAlign = 'left'
          ctx.fillText(t, PAD, y + (l.small ? 15 : 18))
        }
        y += l.small ? 19 : 23
      }
      continue
    }
    // row
    const size = l.big ? 22 : 16
    const rightFont = font(size, l.bold ? 700 : 600, true)
    ctx.font = rightFont
    const rw = l.right ? ctx.measureText(l.right).width + 16 : 0
    ctx.font = font(size, l.bold ? 700 : 500)
    const parts = wrap(ctx, l.left, inner - rw)
    const lh = size + 9
    parts.forEach((t, i) => {
      if (!draw) return
      ctx.font = font(size, l.bold ? 700 : 500)
      ctx.fillStyle = l.color ?? (l.muted ? MUTED : INK)
      ctx.textAlign = 'left'
      ctx.fillText(t, PAD, y + size + i * lh)
      if (l.strike) {
        const w = ctx.measureText(t).width
        ctx.fillRect(PAD, y + size * 0.65 + i * lh, w, 1.5)
      }
    })
    if (draw && l.right) {
      ctx.font = rightFont
      ctx.fillStyle = l.color ?? (l.muted ? MUTED : INK)
      ctx.textAlign = 'right'
      ctx.fillText(l.right, W - PAD, y + size)
      if (l.strike) {
        const w = ctx.measureText(l.right).width
        ctx.fillRect(W - PAD - w, y + size * 0.65, w, 1.5)
      }
    }
    y += parts.length * lh
  }
  return y + PAD
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

export async function receiptPng(lines: ReceiptLine[], watermark?: string, logoSrc?: string): Promise<Blob> {
  await document.fonts?.ready
  const logo = logoSrc ? await loadImage(logoSrc) : null
  if (logo) lines = [{ kind: 'image', img: logo, height: 120 }, ...lines]
  const measure = document.createElement('canvas').getContext('2d')!
  const h = layout(measure, lines, false)
  const canvas = document.createElement('canvas')
  canvas.width = W * SCALE
  canvas.height = h * SCALE
  const ctx = canvas.getContext('2d')!
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, h)
  ctx.fillStyle = VIOLET
  ctx.fillRect(0, 0, W, 6)
  layout(ctx, lines, true)
  if (watermark) {
    ctx.save()
    ctx.translate(W / 2, h / 2)
    ctx.rotate(-Math.PI / 7)
    ctx.font = font(84, 700, true)
    ctx.fillStyle = 'rgba(220, 38, 38, 0.16)'
    ctx.textAlign = 'center'
    ctx.fillText(watermark, 0, 28)
    ctx.restore()
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo crear la imagen'))), 'image/png'))
}

/** Copia la imagen al portapapeles. Devuelve false si el navegador no lo permite. */
export async function copyImage(blob: Promise<Blob>): Promise<boolean> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

/** Abre el menú Compartir del sistema con la imagen (tablets y celulares). */
export async function shareImage(blob: Blob, name: string): Promise<'shared' | 'cancelled' | 'unsupported'> {
  const file = new File([blob], name, { type: 'image/png' })
  if (!navigator.canShare?.({ files: [file] })) return 'unsupported'
  try {
    await navigator.share({ files: [file] })
    return 'shared'
  } catch (e) {
    return (e as Error).name === 'AbortError' ? 'cancelled' : 'unsupported'
  }
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
