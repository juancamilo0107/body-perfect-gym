import { useState } from 'react'

/**
 * Logo del gimnasio (public/logo.png). Mientras no exista, muestra un espacio
 * reservado del mismo tamaño. Siempre va sobre fondo oscuro.
 */
export function Logo({ className = 'h-14 w-[84px]' }: { className?: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <div
        className={`${className} grid shrink-0 place-items-center rounded-lg border border-dashed border-line text-[10px] font-semibold tracking-widest text-muted`}
        aria-label="Espacio para el logo"
      >
        LOGO
      </div>
    )
  }
  return (
    <img
      src={`${import.meta.env.BASE_URL}logo.png`}
      alt="Body Perfect Gym"
      className={`${className} shrink-0 object-contain`}
      onError={() => setFailed(true)}
    />
  )
}
