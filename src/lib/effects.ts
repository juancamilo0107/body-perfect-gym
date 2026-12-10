import { useEffect, useState } from 'react'

// Preferencia "Efectos visuales" de este dispositivo (no se guarda en la base).
const KEY = 'bp-efectos'
const EVENT = 'bp-efectos-change'

export function effectsEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

/** Aplica la preferencia como atributo del documento: el CSS solo anima con data-fx="on". */
export function applyEffects(on = effectsEnabled()) {
  document.documentElement.dataset.fx = on ? 'on' : 'off'
}

export function setEffectsEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Sin almacenamiento local: se aplica solo en esta sesión
  }
  applyEffects(on)
  window.dispatchEvent(new Event(EVENT))
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** true si hay que animar: efectos activos y el sistema no pide reducir movimiento. */
export function useMotion(): boolean {
  const [on, setOn] = useState(() => effectsEnabled() && !reducedMotion())
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setOn(effectsEnabled() && !mq.matches)
    window.addEventListener(EVENT, update)
    window.addEventListener('storage', update)
    mq.addEventListener('change', update)
    return () => {
      window.removeEventListener(EVENT, update)
      window.removeEventListener('storage', update)
      mq.removeEventListener('change', update)
    }
  }, [])
  return on
}

export function useEffectsSetting(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(effectsEnabled)
  useEffect(() => {
    const update = () => setOn(effectsEnabled())
    window.addEventListener(EVENT, update)
    window.addEventListener('storage', update)
    return () => {
      window.removeEventListener(EVENT, update)
      window.removeEventListener('storage', update)
    }
  }, [])
  return [on, setEffectsEnabled]
}
