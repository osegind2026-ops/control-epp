import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it } from 'vitest'
import { existencia } from '../domain/logica'
import type { Trabajador } from '../domain/types'
import { corregirEntrega } from './correccion'
import { anularEntrega, inicializarSistema, registrarEntrega } from './servicios'
import * as S from './store'

// Datos ficticios
const persona = (rpe: string, nombre: string): Trabajador => ({ rpe, nombre, area: 'TALLER DE PRUEBA', puesto: '', casillero: '', tipo: 'eventual', tallas: {}, activo: true, alta: '', actualizado: '' })
const stock = (m: string, v = '') => existencia(S.existencias.value, m, v, 'ubi_despacho')
const ayer = () => {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

beforeAll(async () => {
  await inicializarSistema({ equipo: { codigo: 'T1', nombre: 'Equipo de prueba' }, admin: { nombre: 'Admin', pin: '1234' }, demo: true, padron: [persona('T0601', 'EMPLEADO FICTICIO A'), persona('T0602', 'EMPLEADO FICTICIO B')] })
})

describe('corregir una entrega ya capturada', () => {
  it('corrige tallas, cantidades, renglones, fecha y trabajador y el inventario cuadra', async () => {
    const g0 = stock('g_carnaza', 'G')
    const m0 = stock('g_carnaza', 'M')
    const t0 = stock('tapones')
    const l0 = stock('lentes_claros')
    const { entrega } = await registrarEntrega(S.personal.value.get('T0601')!, [{ materialId: 'g_carnaza', varianteId: 'G', cantidad: 1 }, { materialId: 'tapones', varianteId: '', cantidad: 2 }], '')
    expect(stock('g_carnaza', 'G')).toBe(g0 - 1)
    const c = await corregirEntrega(entrega.id, {
      fecha: ayer(),
      hora: '08:30',
      rpe: 'T0602',
      lineas: [
        { materialId: 'g_carnaza', varianteId: 'M', cantidad: 2, esResguardo: false },
        { materialId: 'lentes_claros', varianteId: '', cantidad: 1, esResguardo: false },
      ],
      observaciones: 'corregida',
      motivo: 'Se capturó la talla equivocada',
    })
    expect(stock('g_carnaza', 'G')).toBe(g0)
    expect(stock('g_carnaza', 'M')).toBe(m0 - 2)
    expect(stock('tapones')).toBe(t0)
    expect(stock('lentes_claros')).toBe(l0 - 1)
    expect(c).toMatchObject({ rpe: 'T0602', nombre: 'EMPLEADO FICTICIO B', fecha: ayer(), hora: '08:30', folio: entrega.folio })
    expect(c.correcciones?.[0].antes).toMatchObject({ rpe: 'T0601', lineas: entrega.lineas })
    expect(c.correcciones?.[0].cambios.join(' | ')).toMatch(/Trabajador.*Quitado.*Tapones|Quitado/)
    const salidas = S.movimientos.value.filter((m) => m.grupo === entrega.id && m.tipo === 'SALIDA')
    expect(salidas).toHaveLength(2)
    expect(salidas.every((m) => m.ts.startsWith(new Date(`${ayer()}T08:30:00`).toISOString().slice(0, 10)) && m.nota.includes('T0602'))).toBe(true)
    // Anular después de corregir regresa exactamente lo corregido
    await anularEntrega(entrega.id, 'anu_error', '')
    expect(stock('g_carnaza', 'M')).toBe(m0)
    expect(stock('lentes_claros')).toBe(l0)
    expect(stock('tapones')).toBe(t0)
  })

  it('en resguardos solo deja cambiar la talla y pide motivo', async () => {
    const motivo = S.motivos.value.find((m) => m.tipo === 'entrega' && !m.cierraPrevio)!.id
    const { entrega } = await registrarEntrega(S.personal.value.get('T0601')!, [{ materialId: 'casco', varianteId: '', cantidad: 1, motivoId: motivo }, { materialId: 'tapones', varianteId: '', cantidad: 1 }], '')
    const base = { fecha: entrega.fecha, hora: entrega.hora, rpe: 'T0601', observaciones: '', motivo: 'prueba' }
    await expect(corregirEntrega(entrega.id, { ...base, lineas: [entrega.lineas[1]] })).rejects.toThrow(/solo se puede corregir la talla/)
    await expect(corregirEntrega(entrega.id, { ...base, rpe: 'T0602', lineas: entrega.lineas })).rejects.toThrow(/anúlela/)
    await expect(corregirEntrega(entrega.id, { ...base, motivo: ' ', lineas: entrega.lineas })).rejects.toThrow(/motivo/)
    const c = await corregirEntrega(entrega.id, { ...base, lineas: [entrega.lineas[0], { ...entrega.lineas[1], cantidad: 3 }] })
    expect(c.lineas[1].cantidad).toBe(3)
    expect(S.resguardos.value.filter((r) => r.entregaId === entrega.id && r.estatus === 'ACTIVO')).toHaveLength(1)
  })

  it('corrige el préstamo de arnés: supervisor, devolución y trabajador', async () => {
    const hoy = new Date()
    const f = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`
    const prestamo = { supervisor: { nombre: 'SUPERVISOR FICTICIO', rpe: 'T0999', extension: '1234' }, vence: f }
    const { entrega } = await registrarEntrega(S.personal.value.get('T0601')!, [{ materialId: 'arnes_cuerpo', varianteId: '', cantidad: 1 }], '', prestamo)
    const c = await corregirEntrega(entrega.id, {
      fecha: entrega.fecha,
      hora: entrega.hora,
      rpe: 'T0602',
      lineas: entrega.lineas,
      observaciones: '',
      prestamo: { supervisor: { nombre: 'otro supervisor ficticio', rpe: 't0998', extension: '4321' }, vence: f },
      motivo: 'Se anotó otro supervisor',
    })
    expect(c.prestamo?.supervisor).toEqual({ nombre: 'OTRO SUPERVISOR FICTICIO', rpe: 'T0998', extension: '4321' })
    expect(c.rpe).toBe('T0602')
    const r = S.resguardos.value.find((x) => x.entregaId === entrega.id)!
    expect(r).toMatchObject({ rpe: 'T0602', tipo: 'prestamo', supervisor: { rpe: 'T0998' } })
    expect(c.correcciones?.[0].cambios.some((x) => x.startsWith('Supervisor del préstamo'))).toBe(true)
  })
})
