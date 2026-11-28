// Corrección de devoluciones de resguardo y de entradas al almacén (solo administrador).
// Cada corrección pide su motivo y queda anotada en el registro (quién, cuándo y qué cambió).
// Las existencias salen de sumar el kardex, así que basta con dejar los movimientos como deben ser.
import { db } from '../db/db'
import type { EdicionRegistro, Movimiento, Resguardo } from '../domain/types'
import { fechaLocal, horaLocal } from '../lib/util'
import { ErrorNegocio, marcarCambio, nuevoMovimiento } from './servicios'
import * as S from './store'

function exigirAdmin() {
  const s = S.sesion.value
  if (s?.rol !== 'admin') throw new ErrorNegocio('Solo un administrador puede corregir registros ya capturados.')
  return s
}

function fechaHora(fecha: string, hora: string, que: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) throw new ErrorNegocio(`La fecha de ${que} no es válida.`)
  const d = new Date(`${fecha}T${hora}:00`)
  if (isNaN(d.getTime())) throw new ErrorNegocio(`La fecha de ${que} no es válida.`)
  if (d.getTime() > Date.now() + 60000) throw new ErrorNegocio(`La fecha de ${que} no puede ser posterior a ahora.`)
  return d
}

const edicion = (usuarioNombre: string, motivo: string, cambios: string[]): EdicionRegistro => ({ ts: new Date().toISOString(), usuarioNombre, cambios: `${cambios.join(' · ')} — Motivo: ${motivo}` })
const baja = (tabla: string, registroId: string) => ({ id: `${tabla}:${registroId}`, tabla, registroId })

// ---------------- Devoluciones ----------------

/** Una devolución hecha en la pantalla Devolución (no los cierres por reposición desde una entrega). */
export const esDevolucion = (r: Resguardo) => r.estatus === 'CERRADO' && r.cierre?.ref === 'DEVOLUCIÓN'

/** Movimiento con el que el equipo devuelto regresó al almacén (si regresó). */
export function movimientoDevolucion(r: Resguardo, movs: Movimiento[] = S.movimientos.value): Movimiento | undefined {
  const porGrupo = movs.find((m) => m.grupo === `dev:${r.id}` && m.tipo === 'DEVOLUCION')
  if (porGrupo || !r.cierre) return porGrupo
  // Devoluciones anteriores a la 2.35: mismo folio, material y talla, a la misma hora del cierre
  const t = new Date(r.cierre.ts).getTime()
  return movs.find(
    (m) => m.tipo === 'DEVOLUCION' && !m.grupo && m.ref === r.folioSI && m.materialId === r.materialId && m.varianteId === r.varianteId && m.nota.startsWith(r.rpe) && Math.abs(new Date(m.ts).getTime() - t) < 5 * 60000,
  )
}

/** Estado (motivo) y nota de una devolución, aunque sea anterior a la 2.35 (texto «Estado · nota»). */
export function partesDevolucion(r: Resguardo): { motivoId: string; nota: string } {
  const c = r.cierre
  if (!c) return { motivoId: '', nota: '' }
  if (c.motivoId) return { motivoId: c.motivoId, nota: c.nota ?? '' }
  const m = S.motivosDe('devolucion').find((x) => c.motivo === x.texto || c.motivo.startsWith(`${x.texto} · `))
  return { motivoId: m?.id ?? '', nota: m ? c.motivo.slice(m.texto.length).replace(/^ · /, '') : c.motivo }
}

export interface CambiosDevolucion {
  fecha: string
  hora: string
  motivoId: string
  nota: string
  motivo: string
}

export async function corregirDevolucion(resguardoId: string, c: CambiosDevolucion): Promise<Resguardo> {
  const sesion = exigirAdmin()
  const r = S.resguardos.value.find((x) => x.id === resguardoId)
  if (!r || !esDevolucion(r)) throw new ErrorNegocio('Esa devolución ya no existe.')
  if (!c.motivo.trim()) throw new ErrorNegocio('Escriba el motivo de la corrección.')
  const estado = S.motivosDe('devolucion').find((m) => m.id === c.motivoId)
  if (!estado) throw new ErrorNegocio('Elija el estado del equipo devuelto.')
  const ts = fechaHora(c.fecha, c.hora, 'la devolución')
  if (r.fechaEntrega && c.fecha < r.fechaEntrega) throw new ErrorNegocio('La devolución no puede ser anterior a la entrega.')
  const antes = partesDevolucion(r)
  const cierre = r.cierre!
  const cambios: string[] = []
  const fechaAntes = `${cierre.fecha} ${horaLocal(new Date(cierre.ts))}`
  if (fechaAntes !== `${c.fecha} ${c.hora}`) cambios.push(`Devuelto: ${fechaAntes} → ${c.fecha} ${c.hora}`)
  if (antes.motivoId !== estado.id) cambios.push(`Estado: ${S.motivos.value.find((m) => m.id === antes.motivoId)?.texto ?? cierre.motivo} → ${estado.texto}`)
  const nota = c.nota.trim()
  if (antes.nota !== nota) cambios.push('Nota corregida')
  if (!cambios.length) throw new ErrorNegocio('No hay cambios que guardar.')
  const tsIso = fechaAntes === `${c.fecha} ${c.hora}` ? cierre.ts : ts.toISOString()

  const nuevo: Resguardo = {
    ...r,
    cierre: { ...cierre, ts: tsIso, fecha: fechaLocal(ts), motivo: estado.texto + (nota ? ` · ${nota}` : ''), reingresa: !!estado.reingresa, motivoId: estado.id, nota: nota || undefined },
    ediciones: [...(r.ediciones ?? []), edicion(sesion.usuarioNombre, c.motivo.trim(), cambios)],
    ver: (r.ver ?? 0) + 1,
  }
  // Regreso al almacén: según el estado nuevo se agrega, se quita o se mueve de fecha
  const mov = movimientoDevolucion(r)
  await db.transaction('rw', [db.resguardos, db.movimientos, db.bajas], async () => {
    await db.resguardos.put(nuevo)
    if (estado.reingresa && mov) await db.movimientos.put({ ...mov, ts: tsIso, motivo: estado.texto, grupo: `dev:${r.id}`, actualizado: new Date().toISOString() })
    else if (estado.reingresa)
      await db.movimientos.add({
        ...nuevoMovimiento('DEVOLUCION', { materialId: r.materialId, varianteId: r.varianteId, ubicacionId: S.ubicacionDespacho.value?.id ?? '', cantidad: r.cantidad, ref: r.folioSI, motivo: estado.texto, nota: `${r.rpe} · ${r.nombre}`, grupo: `dev:${r.id}` }),
        ts: tsIso,
      })
    else if (mov) {
      await db.bajas.put(baja('movimientos', mov.id))
      await db.movimientos.delete(mov.id)
    }
  })
  await S.recargar('resguardos', 'movimientos')
  await marcarCambio()
  return nuevo
}

/** Deshace una devolución registrada por error: el resguardo vuelve a quedar activo. */
export async function deshacerDevolucion(resguardoId: string, motivo: string): Promise<Resguardo> {
  const sesion = exigirAdmin()
  const r = S.resguardos.value.find((x) => x.id === resguardoId)
  if (!r || !esDevolucion(r)) throw new ErrorNegocio('Esa devolución ya no existe.')
  if (!motivo.trim()) throw new ErrorNegocio('Escriba el motivo de la corrección.')
  const otro = S.resguardos.value.find((x) => x.id !== r.id && x.estatus === 'ACTIVO' && x.rpe === r.rpe && x.materialId === r.materialId)
  if (otro) throw new ErrorNegocio(`${r.nombre} ya tiene otro ${S.nombreMaterial(r.materialId)} activo (folio ${otro.folioSI}).`)
  const { cierre: _c, ...sinCierre } = r
  const nuevo: Resguardo = {
    ...sinCierre,
    estatus: 'ACTIVO',
    ediciones: [...(r.ediciones ?? []), edicion(sesion.usuarioNombre, motivo.trim(), [`Devolución deshecha (era: ${r.cierre?.fecha} · ${r.cierre?.motivo})`])],
    ver: (r.ver ?? 0) + 1,
  }
  const mov = movimientoDevolucion(r)
  const fotos = r.cierre?.fotos ?? []
  await db.transaction('rw', [db.resguardos, db.movimientos, db.fotos, db.bajas], async () => {
    await db.resguardos.put(nuevo)
    if (mov) {
      await db.bajas.put(baja('movimientos', mov.id))
      await db.movimientos.delete(mov.id)
    }
    if (fotos.length) {
      await db.bajas.bulkPut(fotos.map((f) => baja('fotos', f)))
      await db.fotos.bulkDelete(fotos)
    }
  })
  await S.recargar('resguardos', 'movimientos', 'fotos')
  await marcarCambio()
  return nuevo
}

// ---------------- Entradas al almacén ----------------

export interface CambiosEntrada {
  fecha: string
  hora: string
  materialId: string
  varianteId: string
  ubicacionId: string
  cantidad: number
  motivoId: string
  ref: string
  nota: string
  motivo: string
}

export async function corregirEntrada(movId: string, c: CambiosEntrada): Promise<Movimiento> {
  const sesion = exigirAdmin()
  const m = S.movimientos.value.find((x) => x.id === movId)
  if (!m || m.tipo !== 'ENTRADA') throw new ErrorNegocio('Esa entrada ya no existe.')
  if (m.anulada) throw new ErrorNegocio('Esa entrada está anulada.')
  if (!c.motivo.trim()) throw new ErrorNegocio('Escriba el motivo de la corrección.')
  const mat = S.materialesPorId.value.get(c.materialId)
  if (!mat) throw new ErrorNegocio('Elija el material.')
  if (mat.variantes.some((v) => v.activo) && !c.varianteId) throw new ErrorNegocio(`Elija la talla de ${mat.nombre}.`)
  if (!S.ubicaciones.value.some((u) => u.id === c.ubicacionId)) throw new ErrorNegocio('Elija el almacén.')
  if (!Number.isInteger(c.cantidad) || c.cantidad <= 0) throw new ErrorNegocio('La cantidad debe ser un número entero mayor a cero.')
  const ts = fechaHora(c.fecha, c.hora, 'la entrada')
  const motivoTexto = S.motivos.value.find((x) => x.id === c.motivoId)?.texto ?? m.motivo
  const cambios: string[] = []
  const ubi = (id: string) => S.ubicaciones.value.find((u) => u.id === id)?.nombre ?? id
  const fechaAntes = `${fechaLocal(new Date(m.ts))} ${horaLocal(new Date(m.ts))}`
  if (fechaAntes !== `${c.fecha} ${c.hora}`) cambios.push(`Fecha: ${fechaAntes} → ${c.fecha} ${c.hora}`)
  if (m.materialId !== c.materialId || m.varianteId !== c.varianteId) cambios.push(`Material: ${S.nombreMaterial(m.materialId, m.varianteId)} → ${S.nombreMaterial(c.materialId, c.varianteId)}`)
  if (m.ubicacionId !== c.ubicacionId) cambios.push(`Almacén: ${ubi(m.ubicacionId)} → ${ubi(c.ubicacionId)}`)
  if (m.cantidad !== c.cantidad) cambios.push(`Cantidad: ${m.cantidad} → ${c.cantidad}`)
  if (m.motivo !== motivoTexto) cambios.push(`Motivo: ${m.motivo || '—'} → ${motivoTexto}`)
  if (m.ref !== c.ref.trim()) cambios.push(`Referencia: ${m.ref || '—'} → ${c.ref.trim() || '—'}`)
  if (m.nota !== c.nota.trim()) cambios.push('Nota corregida')
  if (!cambios.length) throw new ErrorNegocio('No hay cambios que guardar.')
  const nuevo: Movimiento = {
    ...m,
    ts: fechaAntes === `${c.fecha} ${c.hora}` ? m.ts : ts.toISOString(),
    materialId: c.materialId,
    varianteId: c.varianteId,
    ubicacionId: c.ubicacionId,
    cantidad: c.cantidad,
    motivo: motivoTexto,
    ref: c.ref.trim(),
    nota: c.nota.trim(),
    ediciones: [...(m.ediciones ?? []), edicion(sesion.usuarioNombre, c.motivo.trim(), cambios)],
    actualizado: new Date().toISOString(),
  }
  await db.movimientos.put(nuevo)
  await S.recargar('movimientos')
  await marcarCambio()
  return nuevo
}

/** Anula una entrada capturada por error: queda en el kardex como anulada y una ANULACION la compensa. */
export async function anularEntrada(movId: string, motivo: string): Promise<void> {
  const sesion = exigirAdmin()
  const m = S.movimientos.value.find((x) => x.id === movId)
  if (!m || m.tipo !== 'ENTRADA') throw new ErrorNegocio('Esa entrada ya no existe.')
  if (m.anulada) throw new ErrorNegocio('Esa entrada ya estaba anulada.')
  if (!motivo.trim()) throw new ErrorNegocio('Escriba el motivo de la anulación.')
  const ahora = new Date().toISOString()
  const reversa = nuevoMovimiento('ANULACION', {
    materialId: m.materialId,
    varianteId: m.varianteId,
    ubicacionId: m.ubicacionId,
    cantidad: -m.cantidad,
    ref: m.ref,
    motivo: 'Entrada anulada',
    nota: motivo.trim(),
    grupo: m.id,
  })
  await db.transaction('rw', [db.movimientos], async () => {
    await db.movimientos.put({ ...m, anulada: { ts: ahora, usuarioNombre: sesion.usuarioNombre, motivo: motivo.trim() }, ediciones: [...(m.ediciones ?? []), edicion(sesion.usuarioNombre, motivo.trim(), ['Entrada anulada'])], actualizado: ahora })
    await db.movimientos.add(reversa)
  })
  await S.recargar('movimientos')
  await marcarCambio()
}
