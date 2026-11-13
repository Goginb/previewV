import React, { useEffect, useRef, useState } from 'react'
import { balancedRowSizes } from '../utils/tileLayout'

interface Props {
  tileCount: number
  initialRows: number
  onApply: (rows: number) => void
  onClose: () => void
}

export function LayoutRowsDialog({ tileCount, initialRows, onApply, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(String(Math.min(initialRows, tileCount)))
  const rows = Number(value)
  const sizes = balancedRowSizes(tileCount, rows)
  const canApply = sizes.length > 0
  const largest = sizes[0]
  const smallest = sizes.at(-1)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    input.current?.focus()
    input.current?.select()
    return () => element?.close()
  }, [])

  return (
    <dialog ref={dialog} data-layout-rows-dialog data-previewv-modal="true" aria-modal="true"
      aria-labelledby="layout-rows-title"
      onCancel={event => { event.preventDefault(); onClose() }}
      className="m-auto w-[min(92vw,400px)] rounded-xl border p-0 text-themeText-200 shadow-2xl backdrop:bg-black/60"
      style={{ background: 'var(--menu-bg)', borderColor: 'var(--menu-border)' }}>
      <form className="space-y-4 p-5" onSubmit={event => { event.preventDefault(); if (canApply) onApply(rows) }}>
        <header>
          <h2 id="layout-rows-title" className="text-base font-semibold text-themeText-100">Разложить по рядам</h2>
          <p className="mt-1 text-sm text-themeText-400">Выбрано плиток: {tileCount}. Порядок — по имени файла.</p>
        </header>
        <label className="flex items-center justify-between gap-3 text-sm">
          Количество рядов
          <input ref={input} type="number" inputMode="numeric" min={1} max={tileCount} step={1} required
            value={value} onChange={event => setValue(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (canApply) event.currentTarget.form?.requestSubmit()
            }}
            aria-describedby="layout-rows-preview"
            className="w-24 rounded border border-[var(--menu-border)] bg-[var(--app-bg)] px-2 py-1.5 text-themeText-100" />
        </label>
        <p id="layout-rows-preview" className="text-xs text-themeText-400" role="status">
          {canApply
            ? `Плиток в ряду: ${largest === smallest ? largest : `${smallest}–${largest}`}`
            : `Введите целое число от 1 до ${tileCount}.`}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose}
            className="rounded px-3 py-1.5 text-sm hover:bg-themeBg-hover">Отмена</button>
          <button type="submit" disabled={!canApply}
            className="rounded bg-indigo-600 px-3 py-1.5 text-sm text-white hover:bg-indigo-500 disabled:opacity-40">Разложить</button>
        </div>
      </form>
    </dialog>
  )
}
