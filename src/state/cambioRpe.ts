// Cambio de RPE de un trabajador (p. ej. un temporal que obtiene su base) y unificación de sus
// registros. Todo lo que tenía el RPE anterior (entregas, resguardos, préstamos de equipo y
// botón de Seguridad Industrial) pasa al RPE nuevo; el anterior queda en `rpesAnteriores` para
// que su gafete viejo o una búsqueda por ese RPE sigan llevando al trabajador.
//
// Se sincroniza como cualquier cambio: los registros movidos se suben con el RPE nuevo y el
// trabajador anterior se da de baja. Si otro equipo que aún no se enteraba registra algo con el
// RPE anterior, `unificarPendientes` lo pasa al nuevo en cuanto llega.
import { db } from '../db/db'
import { rpeDeCodigo, tipoPorRpe } from '../domain/logica'
import type { Entrega, PrestamoEquipo, Resguardo, Trabajador } from '../domain/types'
import { ErrorNegocio, marcarCambio } from './servicios'
import * as S from './store'

export interface ResumenCambioRpe {
  anterior: Trabajador
  /** Trabajador que ya existe con el RPE nuevo (se unifican los dos). */
  destino?: Trabajador
  entregas: number
  resguardosActivos: number
  prestamos: number
  integranteSI: boolean
}

/** Qué se va a mover (para mostrarlo antes de confirmar). */
export async function resumenCambioRpe(anterior: string, nuevo: string): Promise<ResumenCambioRpe> {
  const viejo = S.personal.value.get(anterior)
  if (!viejo) throw new ErrorNegocio(`El RPE ${anterior} no está en el padrón.`)
  const rpe = rpeDeCodigo(nuevo)
  return {
    anterior: viejo,
    destino: rpe && rpe !== anterior ? S.personal.value.get(rpe) : undefined,
    entregas: await db.entregas.where('rpe').equals(anterior).count(),
    resguardosActivos: (await db.resguardos.where('rpe').equals(anterior).toArray()).filter((r) => r.estatus === 'ACTIVO').length,
    prestamos: await db.prestamosEquipo.where('rpe').equals(anterior).count(),
    integranteSI: S.personalSI.value.some((p) => p.rpe === anterior),
  }
}

/** Datos del trabajador unificado. `datosDe`: de qué registro se toman nombre, área y puesto. */
export function unirTrabajadores(viejo: Trabajador, nuevoRpe: string, destino: Trabajador | undefined, datosDe: 'anterior' | 'nuevo', ahora: string): Trabajador {
  const base = destino && datosDe === 'nuevo' ? destino : viejo
  const anteriores = new Set([...(destino?.rpesAnteriores ?? []), ...(viejo.rpesAnteriores ?? []), viejo.rpe])
  anteriores.delete(nuevoRpe)
  const altas = [viejo.alta, destino?.alta].filter(Boolean) as string[]
  return {
    ...base,
    rpe: nuevoRpe,
    // Tallas: las del registro más reciente mandan; se completan con las del otro
    tallas: destino && datosDe === 'nuevo' ? { ...viejo.tallas, ...destino.tallas } : { ...(destino?.tallas ?? {}), ...viejo.tallas },
    supervisor: base.supervisor ?? viejo.supervisor ?? destino?.supervisor,
    // El tipo sale del RPE nuevo (9… = permanente); deja de ser una corrección a mano
    tipo: tipoPorRpe(nuevoRpe),
    tipoManual: undefined,
    activo: true,
    alta: altas.sort()[0] ?? ahora,
    rpesAnteriores: [...anteriores],
    actualizado: ahora,
  }
}

/** Mueve entregas, resguardos, préstamos y el botón de SI de un RPE a otro (dentro de una transacción). */
async function moverRegistros(anterior: string, nuevo: string): Promise<number> {
  let n = 0
  const ents = await db.entregas.where('rpe').equals(anterior).toArray()
  if (ents.length) await db.entregas.bulkPut(ents.map((e): Entrega => ({ ...e, rpe: nuevo, rpeAnterior: e.rpeAnterior ?? anterior })))
  // Resguardos y préstamos ganan por versión al sincronizar: se sube la versión
  const resg = await db.resguardos.where('rpe').equals(anterior).toArray()
  if (resg.length) await db.resguardos.bulkPut(resg.map((r): Resguardo => ({ ...r, rpe: nuevo, rpeAnterior: r.rpeAnterior ?? anterior, ver: (r.ver ?? 0) + 1 })))
  const prest = await db.prestamosEquipo.where('rpe').equals(anterior).toArray()
  if (prest.length) await db.prestamosEquipo.bulkPut(prest.map((p): PrestamoEquipo => ({ ...p, rpe: nuevo, rpeAnterior: p.rpeAnterior ?? anterior, ver: (p.ver ?? 0) + 1 })))
  const si = (await db.personalSI.toArray()).filter((p) => p.rpe === anterior)
  if (si.length) await db.personalSI.bulkPut(si.map((p) => ({ ...p, rpe: nuevo })))
  n += ents.length + resg.length + prest.length + si.length
  return n
}

const TABLAS_RPE = [db.personal, db.entregas, db.resguardos, db.prestamosEquipo, db.personalSI, db.bajas]
const bajaPersonal = (rpe: string) => ({ id: `personal:${rpe}`, tabla: 'personal', registroId: rpe })

/**
 * Cambia el RPE de un trabajador. Si el RPE nuevo ya existe, unifica los dos registros.
 * Solo el administrador.
 */
export async function cambiarRpe(anterior: string, nuevoTexto: string, datosDe: 'anterior' | 'nuevo' = 'nuevo'): Promise<Trabajador> {
  if (S.sesion.value?.rol !== 'admin') throw new ErrorNegocio('Solo un administrador puede cambiar el RPE de un trabajador.')
  const nuevo = rpeDeCodigo(nuevoTexto)
  if (nuevo.length < 4) throw new ErrorNegocio('Escriba el RPE nuevo completo.')
  if (nuevo === anterior) throw new ErrorNegocio('El RPE nuevo es igual al actual.')
  const viejo = S.personal.value.get(anterior)
  if (!viejo) throw new ErrorNegocio(`El RPE ${anterior} no está en el padrón.`)
  const destino = S.personal.value.get(nuevo)
  const unido = unirTrabajadores(viejo, nuevo, destino, destino ? datosDe : 'anterior', new Date().toISOString())
  await db.transaction('rw', TABLAS_RPE, async () => {
    await db.personal.put(unido)
    await moverRegistros(anterior, nuevo)
    await db.personal.delete(anterior)
    await db.bajas.put(bajaPersonal(anterior))
  })
  await S.recargar('personal', 'entregas', 'resguardos', 'prestamosEquipo', 'personalSI')
  await marcarCambio()
  return unido
}

/**
 * Lo que llegó de otro equipo con un RPE que ya cambió (un equipo que no se había enterado):
 * se pasa al RPE nuevo y se quita el trabajador anterior si reapareció. Devuelve cuántos
 * registros movió.
 */
export async function unificarPendientes(): Promise<number> {
  const alias = S.aliasRpe.value
  if (!alias.size) return 0
  const viejos = [...alias.keys()]
  const conViejo =
    (await db.entregas.where('rpe').anyOf(viejos).count()) +
    (await db.resguardos.where('rpe').anyOf(viejos).count()) +
    (await db.prestamosEquipo.where('rpe').anyOf(viejos).count()) +
    S.personalSI.value.filter((p) => p.rpe && alias.has(p.rpe)).length +
    viejos.filter((v) => S.personal.value.has(v)).length
  if (!conViejo) return 0
  let n = 0
  await db.transaction('rw', TABLAS_RPE, async () => {
    for (const [viejo, nuevo] of alias) {
      n += await moverRegistros(viejo, nuevo)
      const reaparecido = await db.personal.get(viejo)
      if (reaparecido) {
        // Si trae tallas más recientes, se conservan en el trabajador actual
        const actual = await db.personal.get(nuevo)
        if (actual) await db.personal.put({ ...actual, tallas: { ...actual.tallas, ...reaparecido.tallas }, actualizado: new Date().toISOString() })
        await db.personal.delete(viejo)
        await db.bajas.put(bajaPersonal(viejo))
        n++
      }
    }
  })
  if (n) {
    await S.recargar('personal', 'entregas', 'resguardos', 'prestamosEquipo', 'personalSI')
    await marcarCambio()
  }
  return n
}
