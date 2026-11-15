import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { buscarTrabajadores } from '../domain/logica'
import type { Trabajador } from '../domain/types'
import { cambiarRpe, resumenCambioRpe, unificarPendientes } from './cambioRpe'
import { guardarTrabajador, inicializarSistema, registrarEntrega } from './servicios'
import { importarPadron } from './respaldo'
import * as S from './store'

// Datos ficticios
const persona = (rpe: string, nombre: string, extra: Partial<Trabajador> = {}): Trabajador => ({
  rpe, nombre, area: 'TALLER DE PRUEBA', puesto: 'OPERADOR', casillero: '', tipo: 'eventual', tallas: {}, activo: true, alta: '2026-01-01T00:00:00Z', actualizado: '2026-01-01T00:00:00Z', ...extra,
})

beforeAll(async () => {
  await inicializarSistema({
    equipo: { codigo: 'T1', nombre: 'Equipo de prueba' },
    admin: { nombre: 'Admin', pin: '1234' },
    demo: true,
    padron: [persona('T0501', 'EMPLEADO FICTICIO UNO', { tallas: { g_carnaza: 'G' } }), persona('90777', 'EMPLEADO FICTICIO UNO', { area: 'MANTENIMIENTO', tallas: { tapones: '' } }), persona('T0502', 'EMPLEADO FICTICIO DOS')],
  })
})

describe('cambio de RPE de un trabajador', () => {
  it('solo cambia el RPE si el nuevo no existe y lleva consigo sus entregas', async () => {
    await registrarEntrega(S.personal.value.get('T0502')!, [{ materialId: 'tapones', varianteId: '', cantidad: 1 }], '')
    const r = await resumenCambioRpe('T0502', '90888')
    expect(r.destino).toBeUndefined()
    expect(r.entregas).toBe(1)
    const t = await cambiarRpe('T0502', '90888')
    expect(t).toMatchObject({ rpe: '90888', nombre: 'EMPLEADO FICTICIO DOS', tipo: 'permanente', rpesAnteriores: ['T0502'] })
    expect(S.personal.value.has('T0502')).toBe(false)
    const ents = await db.entregas.where('rpe').equals('90888').toArray()
    expect(ents).toHaveLength(1)
    expect(ents[0].rpeAnterior).toBe('T0502')
    // El trabajador anterior se avisa a la nube como baja
    expect(await db.bajas.get('personal:T0502')).toBeTruthy()
  })

  it('unifica con el registro que ya existe con el RPE de base', async () => {
    await registrarEntrega(S.personal.value.get('T0501')!, [{ materialId: 'tapones', varianteId: '', cantidad: 2 }], '')
    expect((await resumenCambioRpe('T0501', '90777')).destino?.nombre).toBe('EMPLEADO FICTICIO UNO')
    const t = await cambiarRpe('T0501', '90777', 'nuevo')
    expect(t.area).toBe('MANTENIMIENTO')
    expect(t.tallas).toEqual({ g_carnaza: 'G', tapones: '' })
    expect(t.rpesAnteriores).toEqual(['T0501'])
    expect([...S.personal.value.values()].filter((p) => p.nombre === 'EMPLEADO FICTICIO UNO')).toHaveLength(1)
    expect(S.entregas.value.filter((e) => e.rpe === '90777')).toHaveLength(1)
  })

  it('el RPE anterior sigue encontrando al trabajador y no se vuelve a dar de alta', async () => {
    expect(S.trabajadorPorRpe('T0501')?.rpe).toBe('90777')
    expect(S.existeRpe('T0501')).toBe(true)
    expect(buscarTrabajadores([...S.personal.value.values()], 'T050').map((t) => t.rpe).sort()).toEqual(['90777', '90888'])
    await expect(guardarTrabajador({ rpe: 'T0501', nombre: 'OTRO', area: 'X', puesto: '', casillero: '', activo: true })).rejects.toThrow(/cambió a 90777/)
    const r = await importarPadron([persona('T0501', 'EMPLEADO FICTICIO UNO')])
    expect(r).toMatchObject({ nuevos: 0, cambiaron: 1 })
    expect(S.personal.value.has('T0501')).toBe(false)
  })

  it('lo que llega de otro equipo con el RPE anterior pasa al RPE nuevo', async () => {
    const otra = { ...S.entregas.value[0], id: 'de-otro-equipo', folio: 'CFE-T9-0001', rpe: 'T0501', rpeAnterior: undefined, _remoto: true }
    await db.entregas.put(otra as never)
    await db.personal.put({ ...persona('T0501', 'EMPLEADO FICTICIO UNO', { tallas: { lentes_claros: '' } }), _remoto: true } as never)
    await S.recargar('entregas', 'personal')
    expect(await unificarPendientes()).toBeGreaterThan(0)
    expect((await db.entregas.get('de-otro-equipo'))?.rpe).toBe('90777')
    expect(S.personal.value.has('T0501')).toBe(false)
    expect(S.personal.value.get('90777')?.tallas).toMatchObject({ lentes_claros: '' })
    expect(await unificarPendientes()).toBe(0)
  })
})
