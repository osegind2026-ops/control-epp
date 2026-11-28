// Corrección de una entrega ya capturada (solo administrador): fecha y hora, trabajador,
// materiales, tallas y cantidades, observaciones y folio de EPP contaminado.
//
// El kardex se reescribe para que coincida con la entrega corregida (una SALIDA por renglón),
// así las existencias, Tendencias y la anulación siguen cuadrando. La entrega guarda cada
// corrección: quién, cuándo, por qué y cómo estaba antes.
//
// Los renglones de resguardo y de préstamo solo admiten cambio de talla: agregarlos o quitarlos
// abre o cierra resguardos, y para eso está «Anular» y volver a registrar. Un préstamo (arnés,
// línea de vida) sí se puede pasar a otro trabajador y corregir su supervisor y su fecha de
// devolución; un resguardo (casco, faja) no cambia de trabajador porque pudo cerrar el anterior.
import { db } from '../db/db'
import { entregaConFolio, partesFolio } from '../domain/contaminado'
import type { CorreccionEntrega, DatosPrestamo, Entrega, LineaEntrega, Movimiento, Resguardo } from '../domain/types'
import { fechaLocal, nuevoId } from '../lib/util'
import { ErrorNegocio, marcarCambio } from './servicios'
import * as S from './store'

export interface CambiosEntrega {
  fecha: string
  hora: string
  rpe: string
  lineas: LineaEntrega[]
  observaciones: string
  /** Folio del formato de EPP contaminado (solo si la entrega lo tenía). */
  folioContaminado?: string
  materialesContaminados?: string[]
  /** Datos del préstamo (supervisor y fecha de devolución), solo si la entrega lo tenía. */
  prestamo?: DatosPrestamo
  /** Por qué se corrige (obligatorio). */
  motivo: string
}

const especial = (l: LineaEntrega) => l.esResguardo || !!l.esPrestamo

/** Resumen legible de lo que cambió (para el registro de la corrección). */
export function describirCambios(e: Entrega, c: CambiosEntrega): string[] {
  const r: string[] = []
  if (c.fecha !== e.fecha || c.hora !== e.hora) r.push(`Fecha: ${e.fecha} ${e.hora} → ${c.fecha} ${c.hora}`)
  if (c.rpe !== e.rpe) r.push(`Trabajador: ${e.rpe} ${e.nombre} → ${c.rpe} ${S.trabajadorPorRpe(c.rpe)?.nombre ?? ''}`)
  // Por material: «Guante de Carnaza: G ×1 → M ×2», «Tapones Auditivos: ×2 → quitado»
  const porMaterial = (ls: LineaEntrega[]) => {
    const m = new Map<string, Map<string, number>>()
    for (const l of ls) {
      const t = m.get(l.materialId) ?? new Map<string, number>()
      t.set(l.varianteId, (t.get(l.varianteId) ?? 0) + l.cantidad)
      m.set(l.materialId, t)
    }
    return m
  }
  const texto = (materialId: string, t?: Map<string, number>) =>
    t
      ? [...t.entries()]
          .sort()
          .map(([v, n]) => `${v ? `${S.materialesPorId.value.get(materialId)?.variantes.find((x) => x.id === v)?.etiqueta ?? v} ` : ''}×${n}`)
          .join(', ')
      : ''
  const antes = porMaterial(e.lineas)
  const despues = porMaterial(c.lineas)
  for (const id of new Set([...antes.keys(), ...despues.keys()])) {
    const a = texto(id, antes.get(id))
    const d = texto(id, despues.get(id))
    if (a === d) continue
    const nom = S.materialesPorId.value.get(id)?.nombre ?? id
    r.push(!a ? `Agregado: ${nom} ${d}` : !d ? `Quitado: ${nom} ${a}` : `${nom}: ${a} → ${d}`)
  }
  if (e.prestamo && c.prestamo) {
    const a = e.prestamo.supervisor
    const b = c.prestamo.supervisor
    if (a.nombre !== b.nombre.trim().toUpperCase() || a.rpe !== b.rpe.trim().toUpperCase() || a.extension !== b.extension.trim())
      r.push(`Supervisor del préstamo: ${a.nombre} (${a.rpe}, ext. ${a.extension}) → ${b.nombre.trim().toUpperCase()} (${b.rpe.trim().toUpperCase()}, ext. ${b.extension.trim()})`)
    if (c.prestamo.vence !== e.prestamo.vence) r.push(`Devolver a más tardar: ${e.prestamo.vence} → ${c.prestamo.vence}`)
  }
  if (c.observaciones.trim() !== e.observaciones) r.push('Observaciones corregidas')
  if (e.contaminado && c.folioContaminado !== undefined && c.folioContaminado.trim().toUpperCase() !== e.contaminado.folio) r.push(`Folio EPP contaminado: ${e.contaminado.folio} → ${c.folioContaminado.trim().toUpperCase()}`)
  return r
}

export async function corregirEntrega(entregaId: string, c: CambiosEntrega): Promise<Entrega> {
  const sesion = S.sesion.value
  if (sesion?.rol !== 'admin') throw new ErrorNegocio('Solo un administrador puede corregir una entrega ya capturada.')
  const e = S.entregas.value.find((x) => x.id === entregaId)
  if (!e) throw new ErrorNegocio('No se encontró la entrega.')
  if (e.estado !== 'registrada') throw new ErrorNegocio('Una entrega anulada no se puede corregir.')
  const motivo = c.motivo.trim()
  if (!motivo) throw new ErrorNegocio('Escriba el motivo de la corrección.')

  // Fecha y hora
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.fecha) || isNaN(new Date(`${c.fecha}T12:00:00`).getTime())) throw new ErrorNegocio('La fecha no es válida.')
  if (c.fecha > fechaLocal()) throw new ErrorNegocio('La fecha de la entrega no puede ser posterior a hoy.')
  if (!/^\d{2}:\d{2}$/.test(c.hora)) throw new ErrorNegocio('La hora no es válida.')

  // Renglones
  const mats = S.materialesPorId.value
  const lineas: LineaEntrega[] = []
  for (const l of c.lineas) {
    const m = mats.get(l.materialId)
    if (!m) throw new ErrorNegocio(`Material desconocido: ${l.materialId}`)
    if (m.variantes.some((v) => v.activo) && !l.varianteId) throw new ErrorNegocio(`Elija la talla de ${m.nombre}.`)
    if (!Number.isInteger(l.cantidad) || l.cantidad <= 0) throw new ErrorNegocio(`Cantidad inválida en ${m.nombre}.`)
    lineas.push({ ...l })
  }
  if (!lineas.length) throw new ErrorNegocio('La entrega debe tener al menos un material. Para dejarla sin efecto use «Anular».')
  const espAntes = e.lineas.filter(especial)
  const espDespues = lineas.filter(especial)
  const mismaForma = espAntes.length === espDespues.length && espAntes.every((l, i) => l.materialId === espDespues[i].materialId && l.cantidad === espDespues[i].cantidad && l.motivoId === espDespues[i].motivoId)
  if (!mismaForma) throw new ErrorNegocio('En resguardos y préstamos solo se puede corregir la talla. Para agregarlos, quitarlos o cambiarlos, anule la entrega y regístrela de nuevo.')
  for (const l of lineas.filter((x) => !especial(x))) {
    const m = mats.get(l.materialId)!
    if (m.tipo === 'resguardo' || m.tipo === 'prestamo') throw new ErrorNegocio(`${m.nombre} es de ${m.tipo}: regístrelo en una entrega nueva.`)
  }

  // Trabajador
  const rpe = c.rpe.trim().toUpperCase()
  const trab = S.trabajadorPorRpe(rpe)
  if (!trab) throw new ErrorNegocio(`El RPE ${rpe} no está en el padrón.`)
  const cambiaTrabajador = trab.rpe !== e.rpe
  if (cambiaTrabajador && e.lineas.some((l) => l.esResguardo)) throw new ErrorNegocio('Esta entrega tiene resguardo (casco, faja…): para cambiar el trabajador anúlela y regístrela de nuevo a nombre de quien corresponde.')
  if (cambiaTrabajador)
    for (const l of e.lineas.filter((x) => x.esPrestamo)) {
      const otro = S.resguardos.value.find((r) => r.estatus === 'ACTIVO' && r.rpe === trab.rpe && r.materialId === l.materialId && r.entregaId !== e.id)
      if (otro) throw new ErrorNegocio(`${trab.nombre} ya tiene ${S.nombreMaterial(l.materialId)} en préstamo sin devolver.`)
    }

  // Datos del préstamo
  let prestamo = e.prestamo
  if (e.prestamo && c.prestamo) {
    const sup = { nombre: c.prestamo.supervisor.nombre.trim().toUpperCase(), rpe: c.prestamo.supervisor.rpe.trim().toUpperCase(), extension: c.prestamo.supervisor.extension.trim() }
    if (!sup.nombre || !sup.rpe || !sup.extension) throw new ErrorNegocio('Del préstamo capture nombre, RPE y extensión del supervisor.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.prestamo.vence) || c.prestamo.vence < c.fecha) throw new ErrorNegocio('La fecha de devolución del préstamo no puede ser anterior al día de la entrega.')
    prestamo = { supervisor: sup, vence: c.prestamo.vence }
  }

  // EPP contaminado
  let contaminado = e.contaminado
  if (e.contaminado) {
    const folio = (c.folioContaminado ?? e.contaminado.folio).trim().toUpperCase()
    if (!partesFolio(folio)) throw new ErrorNegocio('Anote el folio del formato de EPP contaminado (por ejemplo U1-SI-2026-003).')
    const otra = entregaConFolio(S.entregas.value.filter((x) => x.id !== e.id), folio)
    if (otra) throw new ErrorNegocio(`El folio ${folio} ya se capturó en la entrega ${otra.folio} (${otra.nombre}, ${otra.fecha}).`)
    const enTicket = new Set(lineas.map((l) => l.materialId))
    const materiales = [...new Set(c.materialesContaminados ?? e.contaminado.materiales)].filter((m) => enTicket.has(m))
    if (!materiales.length) throw new ErrorNegocio('Marque qué material se cambió por estar contaminado.')
    contaminado = { ...e.contaminado, folio, materiales }
  }

  const corregida: Entrega = { ...e, lineas, observaciones: c.observaciones.trim(), contaminado, prestamo }
  const cambios = describirCambios(e, { ...c, rpe: trab.rpe, lineas })
  if (!cambios.length) throw new ErrorNegocio('No hay cambios que guardar.')

  const ahora = new Date()
  // La hora exacta se conserva si no se corrigió la fecha ni la hora
  const cambiaFecha = c.fecha !== e.fecha || c.hora !== e.hora
  corregida.fecha = c.fecha
  corregida.hora = c.hora
  corregida.ts = cambiaFecha ? new Date(`${c.fecha}T${c.hora}:00`).toISOString() : e.ts
  if (cambiaTrabajador) Object.assign(corregida, { rpe: trab.rpe, nombre: trab.nombre, area: trab.area, rpeAnterior: undefined })
  const registro: CorreccionEntrega = {
    ts: ahora.toISOString(),
    usuarioId: sesion.usuarioId,
    usuarioNombre: sesion.usuarioNombre,
    motivo,
    cambios,
    antes: { fecha: e.fecha, hora: e.hora, rpe: e.rpe, nombre: e.nombre, lineas: e.lineas, observaciones: e.observaciones, folioContaminado: e.contaminado?.folio },
  }
  corregida.correcciones = [...(e.correcciones ?? []), registro]

  // Kardex: una SALIDA por renglón (se reutilizan las existentes, se agregan o se dan de baja)
  const delGrupo = S.movimientos.value.filter((m) => m.grupo === e.id)
  const salidas = delGrupo.filter((m) => m.tipo === 'SALIDA')
  const otros = delGrupo.filter((m) => m.tipo !== 'SALIDA')
  const base = salidas[0] ?? delGrupo[0]
  const nota = `${corregida.rpe} · ${corregida.nombre}`
  const notaDe = (materialId: string) => (corregida.contaminado?.materiales.includes(materialId) ? `${nota} · EPP contaminado ${corregida.contaminado.folio}` : nota)
  const motivosTexto = new Map(S.motivos.value.map((m) => [m.id, m.texto]))
  const nuevasSalidas: Movimiento[] = lineas.map((l, i) => {
    const previa = salidas[i]
    const datos = {
      materialId: l.materialId,
      varianteId: l.varianteId,
      cantidad: -l.cantidad,
      ts: cambiaFecha || !previa ? corregida.ts : previa.ts,
      nota: notaDe(l.materialId),
      motivo: l.motivoId ? (motivosTexto.get(l.motivoId) ?? '') : '',
    }
    if (previa) return { ...previa, ...datos }
    return {
      id: nuevoId('M'),
      tipo: 'SALIDA',
      ubicacionId: base?.ubicacionId ?? e.ubicacionId,
      ref: e.folio,
      usuarioId: sesion.usuarioId,
      usuarioNombre: sesion.usuarioNombre,
      equipo: S.dispositivo.value?.codigo ?? e.equipo,
      grupo: e.id,
      ...datos,
    } as Movimiento
  })
  const sobran = salidas.slice(lineas.length)
  const otrosAjustados = cambiaFecha ? otros.map((m) => ({ ...m, ts: corregida.ts })) : []

  // Resguardos y préstamos de esta entrega: talla, fecha y (si aplica) datos del trabajador
  const resgs = S.resguardos.value.filter((r) => r.entregaId === e.id)
  const resgCambiados: Resguardo[] = []
  const porMaterial = new Map<string, LineaEntrega[]>()
  for (const l of espDespues) porMaterial.set(l.materialId, [...(porMaterial.get(l.materialId) ?? []), l])
  for (const r of resgs) {
    const l = porMaterial.get(r.materialId)?.shift()
    const nuevo: Resguardo = { ...r, varianteId: l?.varianteId ?? r.varianteId, fechaEntrega: c.fecha }
    if (cambiaTrabajador) Object.assign(nuevo, { rpe: trab.rpe, nombre: trab.nombre, area: trab.area })
    if (r.tipo === 'prestamo' && prestamo) Object.assign(nuevo, { vence: prestamo.vence, supervisor: prestamo.supervisor })
    if (JSON.stringify(nuevo) !== JSON.stringify(r)) resgCambiados.push({ ...nuevo, ver: (r.ver ?? 0) + 1 })
  }

  await db.transaction('rw', [db.entregas, db.movimientos, db.resguardos, db.bajas], async () => {
    await db.entregas.put(corregida)
    await db.movimientos.bulkPut([...nuevasSalidas, ...otrosAjustados])
    if (sobran.length) {
      await db.bajas.bulkPut(sobran.map((m) => ({ id: `movimientos:${m.id}`, tabla: 'movimientos', registroId: m.id })))
      await db.movimientos.bulkDelete(sobran.map((m) => m.id))
    }
    if (resgCambiados.length) await db.resguardos.bulkPut(resgCambiados)
  })
  await S.recargar('entregas', 'movimientos', 'resguardos')
  await marcarCambio()
  return corregida
}
