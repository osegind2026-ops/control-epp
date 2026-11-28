import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it } from 'vitest'
import { existencia } from '../domain/logica'
import type { Trabajador } from '../domain/types'
import { fechaLocal, horaLocal } from '../lib/util'
import { anularEntrada, corregirDevolucion, corregirEntrada, deshacerDevolucion, movimientoDevolucion } from './correccionAlmacen'
import { devolverResguardos, inicializarSistema, registrarEntrada, registrarEntrega } from './servicios'
import * as S from './store'

// Datos ficticios
const persona = (rpe: string, nombre: string): Trabajador => ({ rpe, nombre, area: 'TALLER DE PRUEBA', puesto: '', casillero: '', tipo: 'eventual', tallas: {}, activo: true, alta: '', actualizado: '' })
const stock = (m: string, v = '', u = 'ubi_despacho') => existencia(S.existencias.value, m, v, u)
const ahora = () => ({ fecha: fechaLocal(), hora: horaLocal() })

beforeAll(async () => {
  await inicializarSistema({ equipo: { codigo: 'T1', nombre: 'Equipo de prueba' }, admin: { nombre: 'Admin', pin: '1234' }, demo: true, padron: [persona('T0701', 'EMPLEADO FICTICIO A')] })
})

describe('corregir devoluciones', () => {
  it('cambia el estado (regresa o no al almacén) y deshace la devolución', async () => {
    const primera = S.motivos.value.find((m) => m.tipo === 'entrega' && !m.cierraPrevio)!.id
    await registrarEntrega(S.personal.value.get('T0701')!, [{ materialId: 'casco', varianteId: '', cantidad: 1, motivoId: primera }], '')
    const c0 = stock('casco')
    const r = S.resguardos.value.find((x) => x.rpe === 'T0701' && x.estatus === 'ACTIVO')!
    await devolverResguardos([{ resguardoId: r.id, motivoId: 'dev_bueno', nota: 'sin detalle' }])
    expect(stock('casco')).toBe(c0 + 1)
    const cerrado = S.resguardos.value.find((x) => x.id === r.id)!
    expect(movimientoDevolucion(cerrado)).toBeTruthy()

    // Se registró «buen estado» pero venía dañado: ya no debe regresar al almacén
    await corregirDevolucion(r.id, { ...ahora(), motivoId: 'dev_danado', nota: 'casco roto', motivo: 'Se eligió el estado equivocado' })
    expect(stock('casco')).toBe(c0)
    const r2 = S.resguardos.value.find((x) => x.id === r.id)!
    expect(r2.cierre).toMatchObject({ reingresa: false, motivoId: 'dev_danado', nota: 'casco roto' })
    expect(r2.ediciones?.[0].cambios).toMatch(/Estado: .*→ Dañado/)

    // Y de regreso a buen estado: vuelve a entrar
    await corregirDevolucion(r.id, { ...ahora(), motivoId: 'dev_bueno', nota: '', motivo: 'Revisado otra vez' })
    expect(stock('casco')).toBe(c0 + 1)

    // Se devolvió por error: el resguardo vuelve a quedar activo y sale del almacén
    await deshacerDevolucion(r.id, 'No era su casco')
    expect(stock('casco')).toBe(c0)
    const r3 = S.resguardos.value.find((x) => x.id === r.id)!
    expect(r3.estatus).toBe('ACTIVO')
    expect(r3.cierre).toBeUndefined()
  })
})

describe('corregir entradas al almacén', () => {
  it('corrige cantidad, talla y almacén, y anula una entrada', async () => {
    const g0 = stock('g_carnaza', 'G')
    const m0 = stock('g_carnaza', 'M')
    await registrarEntrada({ materialId: 'g_carnaza', varianteId: 'G', ubicacionId: 'ubi_despacho', cantidad: 50, motivoId: 'entr_compra', ref: 'OC-PRUEBA', nota: '' })
    expect(stock('g_carnaza', 'G')).toBe(g0 + 50)
    const e = S.movimientos.value.filter((m) => m.tipo === 'ENTRADA' && m.ref === 'OC-PRUEBA').at(-1)!
    const f = new Date(e.ts)
    await corregirEntrada(e.id, { fecha: fechaLocal(f), hora: horaLocal(f), materialId: 'g_carnaza', varianteId: 'M', ubicacionId: 'ubi_despacho', cantidad: 40, motivoId: 'entr_compra', ref: 'OC-PRUEBA-2', nota: '', motivo: 'Se capturó la talla y la cantidad mal' })
    expect(stock('g_carnaza', 'G')).toBe(g0)
    expect(stock('g_carnaza', 'M')).toBe(m0 + 40)
    const c = S.movimientos.value.find((m) => m.id === e.id)!
    expect(c.ediciones?.[0].cambios).toMatch(/Cantidad: 50 → 40/)
    await anularEntrada(e.id, 'La compra no llegó')
    expect(stock('g_carnaza', 'M')).toBe(m0)
    await expect(corregirEntrada(e.id, { fecha: fechaLocal(f), hora: horaLocal(f), materialId: 'g_carnaza', varianteId: 'M', ubicacionId: 'ubi_despacho', cantidad: 1, motivoId: 'entr_compra', ref: '', nota: '', motivo: 'x' })).rejects.toThrow(/anulada/)
  })
})
