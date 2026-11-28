// Ventanas para corregir devoluciones y entradas al almacén (solo administrador).
import { useState } from 'preact/hooks'
import type { EdicionRegistro, Movimiento, Resguardo } from '../domain/types'
import { fechaLocal, horaLocal } from '../lib/util'
import { anularEntrada, corregirDevolucion, corregirEntrada, deshacerDevolucion, partesDevolucion } from '../state/correccionAlmacen'
import * as S from '../state/store'
import { avisar, intentar, Modal, SelectorMotivo } from './comunes'

function Historial({ ediciones }: { ediciones?: EdicionRegistro[] }) {
  if (!ediciones?.length) return null
  return (
    <details class="small">
      <summary>Correcciones anteriores ({ediciones.length})</summary>
      <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>
        {ediciones.map((e, i) => (
          <li key={i}>
            <strong>
              {fechaLocal(new Date(e.ts))} {horaLocal(new Date(e.ts))} · {e.usuarioNombre}
            </strong>
            : {e.cambios}
          </li>
        ))}
      </ul>
    </details>
  )
}

/** Corrige la fecha, el estado o la nota de una devolución, o la deshace. */
export function CorregirDevolucion({ r, onCerrar }: { r: Resguardo; onCerrar: () => void }) {
  const antes = partesDevolucion(r)
  const cierre = r.cierre!
  const [fecha, setFecha] = useState(cierre.fecha)
  const [hora, setHora] = useState(horaLocal(new Date(cierre.ts)))
  const [estado, setEstado] = useState(antes.motivoId)
  const [nota, setNota] = useState(antes.nota)
  const [motivo, setMotivo] = useState('')
  const [deshacer, setDeshacer] = useState(false)
  const reingresa = S.motivos.value.find((m) => m.id === estado)?.reingresa

  const guardar = async () => {
    const ok = await intentar(async () => {
      if (deshacer) await deshacerDevolucion(r.id, motivo)
      else await corregirDevolucion(r.id, { fecha, hora, motivoId: estado, nota, motivo })
      return true
    })
    if (ok) {
      avisar(deshacer ? `✓ Devolución deshecha: ${S.nombreMaterial(r.materialId, r.varianteId)} vuelve a estar a cargo de ${r.nombre}.` : '✓ Devolución corregida; el inventario se ajustó.')
      onCerrar()
    }
  }

  return (
    <Modal
      titulo="Corregir devolución"
      onCerrar={onCerrar}
      acciones={
        <>
          <button class="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button class={`btn ${deshacer ? 'danger' : 'primary'}`} id="dev-corr-guardar" disabled={!motivo.trim() || (!deshacer && !estado)} onClick={guardar}>
            {deshacer ? 'Deshacer devolución' : 'Guardar corrección'}
          </button>
        </>
      }
    >
      <div>
        <strong>{S.nombreMaterial(r.materialId, r.varianteId)}</strong> <span class="mono muted small">{r.folioSI}</span>
        <div class="muted small">
          {r.nombre} · <span class="mono">{r.rpe}</span> · entregado el {r.fechaEntrega} · devuelto el {cierre.fecha} ({cierre.motivo}) por {cierre.usuarioNombre}
        </div>
      </div>
      <label class="check">
        <input type="checkbox" id="dev-corr-deshacer" checked={deshacer} onChange={(e) => setDeshacer((e.target as HTMLInputElement).checked)} />
        Se registró por error: deshacer la devolución (el equipo vuelve a quedar a su cargo)
      </label>
      {!deshacer && (
        <>
          <div class="row" style={{ alignItems: 'end' }}>
            <label class="campo">
              Fecha de devolución
              <input class="input" type="date" id="dev-corr-fecha" value={fecha} min={r.fechaEntrega} max={fechaLocal()} onInput={(e) => setFecha((e.target as HTMLInputElement).value)} />
            </label>
            <label class="campo">
              Hora
              <input class="input" type="time" id="dev-corr-hora" value={hora} onInput={(e) => setHora((e.target as HTMLInputElement).value)} />
            </label>
          </div>
          <label class="campo">
            Estado en que se recibió
            <SelectorMotivo id="dev-corr-estado" tipo="devolucion" valor={estado} onCambio={setEstado} />
          </label>
          {estado && <span class="muted small">{reingresa ? 'Regresa a existencias del almacén.' : 'No regresa al almacén (se desecha o se reporta).'}</span>}
          <label class="campo">
            Nota
            <input class="input" id="dev-corr-nota" value={nota} onInput={(e) => setNota((e.target as HTMLInputElement).value)} />
          </label>
        </>
      )}
      <label class="campo">
        Motivo de la corrección (obligatorio)
        <input class="input" id="dev-corr-motivo" placeholder="Por ejemplo: se eligió el estado equivocado" value={motivo} onInput={(e) => setMotivo((e.target as HTMLInputElement).value)} />
      </label>
      <Historial ediciones={r.ediciones} />
    </Modal>
  )
}

/** Corrige una entrada al almacén o la anula. */
export function CorregirEntrada({ m, onCerrar }: { m: Movimiento; onCerrar: () => void }) {
  const f = new Date(m.ts)
  const [fecha, setFecha] = useState(fechaLocal(f))
  const [hora, setHora] = useState(horaLocal(f))
  const [materialId, setMaterialId] = useState(m.materialId)
  const [varianteId, setVarianteId] = useState(m.varianteId)
  const [ubicacionId, setUbicacionId] = useState(m.ubicacionId)
  const [cantidad, setCantidad] = useState(m.cantidad)
  const [motivoId, setMotivoId] = useState(S.motivosDe('entrada').find((x) => x.texto === m.motivo)?.id ?? '')
  const [ref, setRef] = useState(m.ref)
  const [nota, setNota] = useState(m.nota)
  const [motivo, setMotivo] = useState('')
  const [anular, setAnular] = useState(false)
  const mat = S.materialesPorId.value.get(materialId)
  const vars = mat?.variantes.filter((v) => v.activo || v.id === varianteId) ?? []

  const guardar = async () => {
    const ok = await intentar(async () => {
      if (anular) await anularEntrada(m.id, motivo)
      else await corregirEntrada(m.id, { fecha, hora, materialId, varianteId, ubicacionId, cantidad, motivoId, ref, nota, motivo })
      return true
    })
    if (ok) {
      avisar(anular ? '✓ Entrada anulada; las existencias se restaron.' : '✓ Entrada corregida; las existencias se ajustaron.')
      onCerrar()
    }
  }

  return (
    <Modal
      titulo="Corregir entrada al almacén"
      onCerrar={onCerrar}
      acciones={
        <>
          <button class="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button class={`btn ${anular ? 'danger' : 'primary'}`} id="ent-corr-guardar" disabled={!motivo.trim()} onClick={guardar}>
            {anular ? 'Anular entrada' : 'Guardar corrección'}
          </button>
        </>
      }
    >
      <p class="muted small" style={{ margin: 0 }}>
        Registrada por {m.usuarioNombre} (equipo {m.equipo}): {S.nombreMaterial(m.materialId, m.varianteId)} +{m.cantidad}
        {m.ref ? ` · ${m.ref}` : ''}.
      </p>
      <label class="check">
        <input type="checkbox" id="ent-corr-anular" checked={anular} onChange={(e) => setAnular((e.target as HTMLInputElement).checked)} />
        Se capturó por error: anular la entrada (las piezas se restan de existencias)
      </label>
      {!anular && (
        <>
          <div class="row" style={{ alignItems: 'end' }}>
            <label class="campo">
              Fecha
              <input class="input" type="date" id="ent-corr-fecha" value={fecha} max={fechaLocal()} onInput={(e) => setFecha((e.target as HTMLInputElement).value)} />
            </label>
            <label class="campo">
              Hora
              <input class="input" type="time" id="ent-corr-hora" value={hora} onInput={(e) => setHora((e.target as HTMLInputElement).value)} />
            </label>
          </div>
          <div class="row" style={{ alignItems: 'end', flexWrap: 'wrap' }}>
            <label class="campo grow">
              Material
              <select
                class="input"
                id="ent-corr-material"
                value={materialId}
                onChange={(e) => {
                  setMaterialId((e.target as HTMLSelectElement).value)
                  setVarianteId('')
                }}
              >
                {S.materiales.value
                  .filter((x) => x.activo || x.id === m.materialId)
                  .sort((a, b) => a.nombre.localeCompare(b.nombre))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.nombre}
                    </option>
                  ))}
              </select>
            </label>
            {vars.length > 0 && (
              <label class="campo">
                Talla
                <select class="input" id="ent-corr-talla" value={varianteId} onChange={(e) => setVarianteId((e.target as HTMLSelectElement).value)}>
                  {!varianteId && <option value="">Elija…</option>}
                  {vars.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.etiqueta}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label class="campo" style={{ width: '110px' }}>
              Cantidad
              <input class="input num" type="number" min={1} id="ent-corr-cantidad" value={cantidad} onInput={(e) => setCantidad(Math.round(Number((e.target as HTMLInputElement).value) || 0))} />
            </label>
          </div>
          <div class="row" style={{ alignItems: 'end', flexWrap: 'wrap' }}>
            <label class="campo">
              Almacén
              <select class="input" id="ent-corr-ubi" value={ubicacionId} onChange={(e) => setUbicacionId((e.target as HTMLSelectElement).value)}>
                {S.ubicaciones.value
                  .filter((u) => u.activo !== false || u.id === m.ubicacionId)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.nombre}
                    </option>
                  ))}
              </select>
            </label>
            <label class="campo grow">
              Motivo de la entrada
              <SelectorMotivo id="ent-corr-tipo" tipo="entrada" valor={motivoId} onCambio={setMotivoId} />
            </label>
          </div>
          <div class="row" style={{ alignItems: 'end', flexWrap: 'wrap' }}>
            <label class="campo grow">
              Referencia (orden de compra, vale…)
              <input class="input" id="ent-corr-ref" value={ref} onInput={(e) => setRef((e.target as HTMLInputElement).value)} />
            </label>
            <label class="campo grow">
              Nota
              <input class="input" id="ent-corr-nota" value={nota} onInput={(e) => setNota((e.target as HTMLInputElement).value)} />
            </label>
          </div>
        </>
      )}
      <label class="campo">
        Motivo de la corrección (obligatorio)
        <input class="input" id="ent-corr-motivo" placeholder="Por ejemplo: se capturó otra talla" value={motivo} onInput={(e) => setMotivo((e.target as HTMLInputElement).value)} />
      </label>
      <Historial ediciones={m.ediciones} />
    </Modal>
  )
}
