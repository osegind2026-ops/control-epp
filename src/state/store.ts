import { computed, signal } from '@preact/signals'
import { db, leerConfig } from '../db/db'
import { calcularExistencias } from '../domain/logica'
import type {
  Categoria,
  Dispositivo,
  Entrega,
  Equipo,
  Kit,
  Material,
  Motivo,
  Movimiento,
  ObsEquipo,
  PersonalSI,
  PrestamoEquipo,
  Resguardo,
  Sesion,
  Trabajador,
  Ubicacion,
  Usuario,
} from '../domain/types'

// Estado en memoria. IndexedDB es la fuente de verdad; aquí se guarda una copia
// para que las pantallas respondan al instante.

export const materiales = signal<Material[]>([])
export const categorias = signal<Categoria[]>([])
export const fotos = signal<Map<string, string>>(new Map())
export const kits = signal<Kit[]>([])
export const ubicaciones = signal<Ubicacion[]>([])
export const personal = signal<Map<string, Trabajador>>(new Map())
export const usuarios = signal<Usuario[]>([])
export const motivos = signal<Motivo[]>([])
export const entregas = signal<Entrega[]>([])
export const movimientos = signal<Movimiento[]>([])
export const resguardos = signal<Resguardo[]>([])
export const equipos = signal<Equipo[]>([])
export const prestamosEquipo = signal<PrestamoEquipo[]>([])
export const personalSI = signal<PersonalSI[]>([])

/** RPE anterior → RPE actual (trabajadores que cambiaron de RPE). */
export const aliasRpe = computed(() => {
  const m = new Map<string, string>()
  for (const p of personal.value.values()) for (const r of p.rpesAnteriores ?? []) if (r !== p.rpe) m.set(r, p.rpe)
  return m
})
/** Trabajador por RPE; con un RPE anterior devuelve al trabajador con su RPE actual. */
export const trabajadorPorRpe = (rpe: string): Trabajador | undefined => personal.value.get(aliasRpe.value.get(rpe) ?? rpe) ?? personal.value.get(rpe)
export const existeRpe = (rpe: string) => personal.value.has(rpe) || aliasRpe.value.has(rpe)
export const obsEquipo = signal<ObsEquipo[]>([])
export const ajustes = signal<Map<string, unknown>>(new Map())

export const dispositivo = signal<Dispositivo | null>(null)
export const folios = signal<Record<string, number>>({})
export const ultimoRespaldo = signal<string>('')
export const cambiosSinRespaldo = signal<number>(0)
export const bloqueoMin = signal<number>(10)

export const cargado = signal(false)
export const sesion = signal<Sesion | null>(null)

// ---------- Derivados ----------

export const materialesActivos = computed(() =>
  materiales.value.filter((m) => m.activo).sort((a, b) => a.orden - b.orden),
)
export const materialesPorId = computed(() => new Map(materiales.value.map((m) => [m.id, m])))
export const ubicacionesActivas = computed(() =>
  ubicaciones.value.filter((u) => u.activo).sort((a, b) => a.orden - b.orden),
)
export const ubicacionDespacho = computed(
  () => ubicacionesActivas.value.find((u) => u.esDespacho) ?? ubicacionesActivas.value[0],
)
export const existencias = computed(() => calcularExistencias(movimientos.value))
export const resguardosActivos = computed(() => resguardos.value.filter((r) => r.estatus === 'ACTIVO'))
export const motivosDe = (tipo: Motivo['tipo']) =>
  motivos.value.filter((m) => m.tipo === tipo && m.activo).sort((a, b) => a.orden - b.orden)
export const prestamosEquipoActivos = computed(() => prestamosEquipo.value.filter((p) => p.estatus === 'ACTIVO'))
export const usuariosActivos = computed(() => usuarios.value.filter((u) => u.activo))

/** Foto del material: la tomada en la oficina o, si no hay, la incluida con la app. */
export function fotoDe(m: Pick<Material, 'fotoId' | 'imagen'> | undefined): string | undefined {
  if (!m) return undefined
  if (m.fotoId) {
    const propia = fotos.value.get(m.fotoId)
    if (propia) return propia
  }
  return m.imagen ? `./catalogo/${m.imagen}` : undefined
}

export function nombreMaterial(id: string, varianteId?: string): string {
  const m = materialesPorId.value.get(id)
  if (!m) return id
  if (!varianteId) return m.nombre
  const v = m.variantes.find((x) => x.id === varianteId)
  return `${m.nombre} · ${v ? v.etiqueta : varianteId}`
}

// ---------- Carga ----------

export async function recargar(...tablas: string[]): Promise<void> {
  const todas = tablas.length === 0
  const t = (n: string) => todas || tablas.includes(n)
  const tareas: Promise<void>[] = []
  if (t('materiales')) tareas.push(db.materiales.toArray().then((v) => void (materiales.value = v)))
  if (t('categorias')) tareas.push(db.categorias.toArray().then((v) => void (categorias.value = v.sort((a, b) => a.orden - b.orden))))
  if (t('fotos')) tareas.push(db.fotos.toArray().then((v) => void (fotos.value = new Map(v.map((f) => [f.id, f.dataUrl])))))
  if (t('kits')) tareas.push(db.kits.toArray().then((v) => void (kits.value = v.sort((a, b) => a.orden - b.orden))))
  if (t('ubicaciones')) tareas.push(db.ubicaciones.toArray().then((v) => void (ubicaciones.value = v)))
  if (t('personal')) tareas.push(db.personal.toArray().then((v) => void (personal.value = new Map(v.map((p) => [p.rpe, p])))))
  if (t('usuarios')) tareas.push(db.usuarios.toArray().then((v) => void (usuarios.value = v)))
  if (t('motivos')) tareas.push(db.motivos.toArray().then((v) => void (motivos.value = v)))
  if (t('entregas')) tareas.push(db.entregas.orderBy('ts').toArray().then((v) => void (entregas.value = v)))
  if (t('movimientos')) tareas.push(db.movimientos.orderBy('ts').toArray().then((v) => void (movimientos.value = v)))
  if (t('resguardos')) tareas.push(db.resguardos.toArray().then((v) => void (resguardos.value = v)))
  if (t('equipos')) tareas.push(db.equipos.toArray().then((v) => void (equipos.value = v.sort((a, b) => a.codigo.localeCompare(b.codigo)))))
  if (t('prestamosEquipo')) tareas.push(db.prestamosEquipo.orderBy('ts').toArray().then((v) => void (prestamosEquipo.value = v)))
  if (t('personalSI')) tareas.push(db.personalSI.toArray().then((v) => void (personalSI.value = v.sort((a, b) => a.corto.localeCompare(b.corto)))))
  if (t('obsEquipo')) tareas.push(db.obsEquipo.toArray().then((v) => void (obsEquipo.value = v)))
  if (t('ajustes')) tareas.push(db.ajustes.toArray().then((v) => void (ajustes.value = new Map(v.map((a) => [a.id, a.valor])))))
  if (t('config')) {
    tareas.push(
      (async () => {
        dispositivo.value = await leerConfig<Dispositivo | null>('dispositivo', null)
        folios.value = await leerConfig<Record<string, number>>('folios', {})
        ultimoRespaldo.value = await leerConfig<string>('ultimoRespaldo', '')
        cambiosSinRespaldo.value = await leerConfig<number>('cambiosSinRespaldo', 0)
        bloqueoMin.value = await leerConfig<number>('bloqueoMin', 10)
      })(),
    )
  }
  await Promise.all(tareas)
}

export async function cargarTodo(): Promise<void> {
  await recargar()
  cargado.value = true
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {})
}
