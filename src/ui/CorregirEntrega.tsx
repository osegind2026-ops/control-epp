// Corrección de una entrega ya capturada (solo administrador). Ver state/correccion.ts.
import { useMemo, useState } from 'preact/hooks'
import { buscarTrabajadores } from '../domain/logica'
import type { Entrega, LineaEntrega } from '../domain/types'
import { fechaLocal } from '../lib/util'
import { corregirEntrega, describirCambios, type CambiosEntrega } from '../state/correccion'
import * as S from '../state/store'
import { avisar, intentar, Modal } from './comunes'
import { Icono } from './iconos'

const especial = (l: LineaEntrega) => l.esResguardo || !!l.esPrestamo

export function CorregirEntrega({ e, onCerrar, onListo }: { e: Entrega; onCerrar: () => void; onListo: () => void }) {
  const [fecha, setFecha] = useState(e.fecha)
  const [hora, setHora] = useState(e.hora.slice(0, 5))
  const [rpe, setRpe] = useState(e.rpe)
  const [buscar, setBuscar] = useState('')
  const [lineas, setLineas] = useState<LineaEntrega[]>(e.lineas.map((l) => ({ ...l })))
  const [obs, setObs] = useState(e.observaciones)
  const [folioCont, setFolioCont] = useState(e.contaminado?.folio ?? '')
  const [motivo, setMotivo] = useState('')
  const [nuevoMat, setNuevoMat] = useState('')
  const [supNombre, setSupNombre] = useState(e.prestamo?.supervisor.nombre ?? '')
  const [supRpe, setSupRpe] = useState(e.prestamo?.supervisor.rpe ?? '')
  const [supExt, setSupExt] = useState(e.prestamo?.supervisor.extension ?? '')
  const [vence, setVence] = useState(e.prestamo?.vence ?? '')
  const [guardando, setGuardando] = useState(false)
  // Un resguardo (casco, faja) no cambia de trabajador; un préstamo (arnés, línea de vida) sí
  const conResguardo = e.lineas.some((l) => l.esResguardo)
  const trab = S.trabajadorPorRpe(rpe)
  const sugerencias = useMemo(() => buscarTrabajadores([...S.personal.value.values()], buscar, 6), [buscar, S.personal.value])
  const consumibles = useMemo(() => S.materiales.value.filter((m) => m.activo && m.tipo === 'consumible').sort((a, b) => a.nombre.localeCompare(b.nombre)), [S.materiales.value])

  const cambios: CambiosEntrega = {
    fecha,
    hora,
    rpe: trab?.rpe ?? rpe,
    lineas,
    observaciones: obs,
    folioContaminado: e.contaminado ? folioCont : undefined,
    prestamo: e.prestamo ? { supervisor: { nombre: supNombre, rpe: supRpe, extension: supExt }, vence } : undefined,
    motivo,
  }
  const resumen = describirCambios(e, cambios)
  const cambiar = (i: number, p: Partial<LineaEntrega>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)))

  const guardar = async () => {
    setGuardando(true)
    const r = await intentar(() => corregirEntrega(e.id, cambios))
    setGuardando(false)
    if (r) {
      avisar(`✓ Entrega ${e.folio} corregida; el inventario se ajustó.`)
      onListo()
    }
  }

  return (
    <Modal
      titulo={`Corregir entrega ${e.folio}`}
      onCerrar={onCerrar}
      ancho
      acciones={
        <>
          <button class="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button class="btn primary" id="corr-guardar" disabled={guardando || !resumen.length || !motivo.trim()} onClick={guardar}>
            {guardando ? 'Guardando…' : 'Guardar corrección'}
          </button>
        </>
      }
    >
      <p class="small muted" style={{ margin: 0 }}>
        Corrija lo que se capturó mal. Las existencias se ajustan solas y la corrección queda registrada en la entrega con su motivo y cómo estaba antes.
      </p>

      <div class="row" style={{ alignItems: 'end' }}>
        <label class="campo">
          Fecha
          <input class="input" type="date" id="corr-fecha" value={fecha} max={fechaLocal()} onInput={(ev) => setFecha((ev.target as HTMLInputElement).value)} />
        </label>
        <label class="campo">
          Hora
          <input class="input" type="time" id="corr-hora" value={hora} onInput={(ev) => setHora((ev.target as HTMLInputElement).value)} />
        </label>
      </div>

      <div class="stack" style={{ gap: '6px' }}>
        <span class="small" style={{ fontWeight: 600 }}>Trabajador</span>
        <div class="row" style={{ alignItems: 'center' }}>
          <strong>{trab?.nombre ?? '—'}</strong>
          <span class="mono muted small">{trab?.rpe ?? rpe}</span>
          {trab && <span class="muted small">· {trab.area}</span>}
        </div>
        {conResguardo ? (
          <span class="muted small">Esta entrega tiene resguardo (casco, faja…): para cambiar el trabajador anúlela y regístrela de nuevo.</span>
        ) : (
          <div class="stack" style={{ gap: '4px' }}>
            <input class="input" id="corr-buscar" placeholder="Cambiar a otro trabajador: RPE o nombre" value={buscar} onInput={(ev) => setBuscar((ev.target as HTMLInputElement).value)} />
            {sugerencias.length > 0 && (
              <div class="row" style={{ flexWrap: 'wrap', gap: '6px' }}>
                {sugerencias.map((t) => (
                  <button
                    key={t.rpe}
                    class="chip"
                    onClick={() => {
                      setRpe(t.rpe)
                      setBuscar('')
                    }}
                  >
                    {t.rpe} · {t.nombre}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div class="tabla-wrap">
        <table>
          <thead>
            <tr>
              <th>Material</th>
              <th>Talla</th>
              <th class="num">Cant.</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lineas.map((l, i) => {
              const m = S.materialesPorId.value.get(l.materialId)
              const vars = m?.variantes.filter((v) => v.activo || v.id === l.varianteId) ?? []
              const esp = especial(l)
              return (
                <tr key={i}>
                  <td>
                    {m?.nombre ?? l.materialId}
                    {l.esResguardo && <span class="badge resg"> Resguardo</span>}
                    {l.esPrestamo && <span class="badge prest"> Préstamo</span>}
                  </td>
                  <td>
                    {vars.length ? (
                      <select class="input" value={l.varianteId} aria-label={`Talla de ${m?.nombre}`} onChange={(ev) => cambiar(i, { varianteId: (ev.target as HTMLSelectElement).value })}>
                        {!l.varianteId && <option value="">Elija…</option>}
                        {vars.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.etiqueta}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span class="muted">—</span>
                    )}
                  </td>
                  <td class="num">
                    <input
                      class="input num"
                      type="number"
                      min={1}
                      style={{ width: '80px' }}
                      value={l.cantidad}
                      disabled={esp}
                      aria-label={`Cantidad de ${m?.nombre}`}
                      onInput={(ev) => cambiar(i, { cantidad: Math.max(0, Math.round(Number((ev.target as HTMLInputElement).value) || 0)) })}
                    />
                  </td>
                  <td>
                    {!esp && (
                      <button class="btn ghost sm" aria-label={`Quitar ${m?.nombre}`} onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>
                        <Icono n="cerrar" />
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div class="row" style={{ alignItems: 'end' }}>
        <label class="campo grow">
          Agregar material que faltó
          <select class="input" id="corr-agregar" value={nuevoMat} onChange={(ev) => setNuevoMat((ev.target as HTMLSelectElement).value)}>
            <option value="">Elija un material…</option>
            {consumibles.map((m) => (
              <option key={m.id} value={m.id}>
                {m.nombre}
              </option>
            ))}
          </select>
        </label>
        <button
          class="btn"
          disabled={!nuevoMat}
          onClick={() => {
            setLineas([...lineas, { materialId: nuevoMat, varianteId: '', cantidad: 1, esResguardo: false }])
            setNuevoMat('')
          }}
        >
          <Icono n="mas1" /> Agregar
        </button>
      </div>

      {e.prestamo && (
        <fieldset class="stack" style={{ gap: '8px', border: '1px solid var(--rule)', borderRadius: '10px', padding: '10px 12px' }}>
          <legend class="small" style={{ fontWeight: 600 }}>
            Préstamo (arnés / línea de vida)
          </legend>
          <div class="row" style={{ alignItems: 'end', flexWrap: 'wrap' }}>
            <label class="campo grow">
              Supervisor
              <input class="input" id="corr-sup-nombre" value={supNombre} onInput={(ev) => setSupNombre((ev.target as HTMLInputElement).value)} />
            </label>
            <label class="campo" style={{ width: '110px' }}>
              RPE
              <input class="input mono" id="corr-sup-rpe" maxLength={5} value={supRpe} onInput={(ev) => setSupRpe((ev.target as HTMLInputElement).value.toUpperCase())} />
            </label>
            <label class="campo" style={{ width: '110px' }}>
              Extensión
              <input class="input" id="corr-sup-ext" value={supExt} onInput={(ev) => setSupExt((ev.target as HTMLInputElement).value)} />
            </label>
            <label class="campo">
              Devolver a más tardar
              <input class="input" type="date" id="corr-vence" value={vence} min={fecha} onInput={(ev) => setVence((ev.target as HTMLInputElement).value)} />
            </label>
          </div>
        </fieldset>
      )}

      <label class="campo">
        Observaciones
        <input class="input" id="corr-obs" value={obs} onInput={(ev) => setObs((ev.target as HTMLInputElement).value)} />
      </label>
      {e.contaminado && (
        <label class="campo">
          Folio del formato de EPP contaminado
          <input class="input mono" id="corr-folio-cont" value={folioCont} onInput={(ev) => setFolioCont((ev.target as HTMLInputElement).value.toUpperCase())} />
        </label>
      )}

      <label class="campo">
        Motivo de la corrección (obligatorio)
        <input class="input" id="corr-motivo" placeholder="Por ejemplo: se capturó la talla equivocada" value={motivo} onInput={(ev) => setMotivo((ev.target as HTMLInputElement).value)} />
      </label>

      {resumen.length > 0 ? (
        <div class="aviso info small" style={{ display: 'block' }}>
          <strong>Se va a corregir:</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>
            {resumen.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p class="muted small" style={{ margin: 0 }}>
          Todavía no hay cambios.
        </p>
      )}
    </Modal>
  )
}
