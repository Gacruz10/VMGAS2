/* ============================================================
   VM GAS - Núcleo de cambios pendientes
   - Aprobación / rechazo de cambios de precio manual
   - Preclasificación de gastos (rubro, subrubro, detalle, monto)
   Sin dependencias: la página pasa las funciones de Firestore.
   ============================================================ */
(function (global) {
  'use strict';

  const TIPOS = ['10', '15', '45'];
  const PFX_CATEGORIA = {
    'SUBDISTRIBUIDOR': 'VS',
    'COMERCIO': 'VC',
    'ROT. Y PAN.': 'VRP',
    'USUARIO (PUBLICO)': 'VU'
  };

  function num(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (v === null || v === undefined || v === '') return 0;
    let s = String(v).trim().replace(/\s/g, '').replace(/[^\d,.\-]/g, '');
    if (!s) return 0;
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma > -1 && lastDot > -1) {
      s = lastComma > lastDot
        ? s.replace(/\./g, '').replace(',', '.')
        : s.replace(/,/g, '');
    } else if (lastComma > -1) {
      s = s.replace(',', '.');
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function round2(n) { return Math.round(num(n) * 100) / 100; }

  function normalizarCategoriaUI(c) {
    if (!c) return 'USUARIO (PUBLICO)';
    const u = String(c).trim().toUpperCase();
    if (u === 'PLANTA SIN COMISION') return 'PLANTA SIN COMISION';
    if (u.includes('ROT') || u.includes('PAN')) return 'ROT. Y PAN.';
    if (u.includes('SUB')) return 'SUBDISTRIBUIDOR';
    if (u.includes('COMERCIO') || u === 'COM') return 'COMERCIO';
    return 'USUARIO (PUBLICO)';
  }

  function pfxDeCategoria(cat) {
    return PFX_CATEGORIA[normalizarCategoriaUI(cat)] || 'VU';
  }

  function claveChofer(valor) {
    return String(valor || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[.,]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizarRangoComision(r, tipo) {
    const min = Number(r?.min ?? r?.MIN ?? r?.RANGO_MENOR ?? r?.rango_menor);
    const max = Number(r?.max ?? r?.MAX ?? r?.RANGO_MAYOR ?? r?.rango_mayor);
    const com = Number(r?.com ?? r?.COM ?? r?.[`COMISION_${tipo}`] ?? r?.[`comision_${tipo}`]);
    return {
      min: Number.isFinite(min) ? min : 0,
      max: Number.isFinite(max) ? max : 999999999,
      com: Number.isFinite(com) && com >= 0 ? com : 0
    };
  }

  function normalizarComisiones(raw) {
    const out = { '10': [], '15': [], '45': [] };
    if (!raw) return out;
    if (Array.isArray(raw)) raw = { comisiones: raw };

    if (Array.isArray(raw['10']) || Array.isArray(raw['15']) || Array.isArray(raw['45'])) {
      TIPOS.forEach(t => {
        out[t] = (Array.isArray(raw[t]) ? raw[t] : []).map(r => normalizarRangoComision(r, t));
      });
      return out;
    }

    let encontrado = false;
    TIPOS.forEach(t => {
      const arr = raw[`comisiones_${t}`] ?? raw[`COMISIONES_${t}`] ?? raw[`comisiones${t}`];
      if (Array.isArray(arr)) {
        out[t] = arr.map(r => normalizarRangoComision(r, t));
        encontrado = true;
      }
    });
    if (encontrado) return out;

    if (Array.isArray(raw.comisiones)) {
      TIPOS.forEach(t => {
        out[t] = raw.comisiones
          .map(r => normalizarRangoComision(r, t))
          .filter(r => r.com > 0);
      });
    }
    return out;
  }

  function getComisionPorRango(precioUnitario, tipoStr, comisiones) {
    const tipo = String(tipoStr || '');
    const arr = (comisiones && comisiones[tipo]) || [];
    const p = Number(precioUnitario) || 0;
    const matches = arr.filter(r => p >= r.min && p <= r.max);
    if (!matches.length) return 0;
    matches.sort((a, b) => (a.min - b.min) || (a.max - b.max));
    return Number(matches[matches.length - 1].com) || 0;
  }

  function calcularComision(garrafas, esRetiroPlanta, comisiones) {
    if (esRetiroPlanta) return { total: 0, detalle: [] };
    const detalle = [];
    let total = 0;
    (Array.isArray(garrafas) ? garrafas : []).forEach(g => {
      const tipo = String(g?.tipo ?? '');
      const cantidad = num(g?.cantidad);
      const precio = num(g?.precio);
      if (cantidad <= 0) return;
      const comUnit = getComisionPorRango(precio, tipo, comisiones);
      if (comUnit <= 0) return;
      const subtotal = round2(comUnit * cantidad);
      total += subtotal;
      detalle.push({ tipo, cantidad, precio, comUnit, subtotal });
    });
    return { total: round2(total), detalle };
  }

  function leerGarrafas(mov) {
    let arr = mov && mov.garrafas;
    if (typeof arr === 'string') {
      try { arr = JSON.parse(arr); } catch (e) { arr = []; }
    }
    if (!Array.isArray(arr)) arr = [];
    return arr.map(g => ({
      ...g,
      tipo: String(g?.tipo ?? g?.TIPO ?? '').replace(/\D/g, ''),
      cantidad: num(g?.cantidad ?? g?.CANTIDAD),
      precio: num(g?.precio ?? g?.PRECIO)
    })).filter(g => g.tipo);
  }

  function totalVentaMovimiento(garr, mov) {
    let total = 0;
    (Array.isArray(garr) ? garr : []).forEach(g => {
      total += num(g?.cantidad) * num(g?.precio);
    });
    if (String(mov && mov.operacionEnvase || '').toLowerCase() === 'venta') {
      total += num(mov['CE10$']) + num(mov['CE15$']) + num(mov['CE45$']);
    }
    if (total <= 0) total = num(mov && mov.TOTAL);
    return round2(total);
  }

  function parseVencimiento(str) {
    const s = String(str || '').trim();
    if (!s) return null;
    let d = null;
    let dd, mm, yy;
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
      [dd, mm, yy] = s.split('/').map(Number);
    } else if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
      [yy, mm, dd] = s.split('-').map(Number);
    } else {
      return null;
    }
    d = new Date(yy, mm - 1, dd, 12, 0, 0, 0);
    if (d.getFullYear() !== yy || d.getMonth() !== mm - 1 || d.getDate() !== dd) return null;
    return d;
  }

  function formatearVencimiento(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  function vencimientoValido(str) {
    const d = parseVencimiento(str);
    if (!d) return false;
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    const v = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return v >= hoy;
  }

  function totalObjetivoMovimiento(mov) {
    const pc = (mov && mov.PRECIO_CAMBIO) || {};
    return round2(num(mov && mov.TOTAL) - num(pc.totalAntes) + num(pc.totalNuevo));
  }

  function normalizarTexto(s) {
    return String(s || '').replace(/[<>]/g, '');
  }

  async function aprobarCambio(deps, opts) {
    const { db, doc, runTransaction, collection, serverTimestamp } = deps;
    const movId = String(opts.movId || '').trim();
    if (!movId) throw new Error('Falta el movimiento a aprobar.');

    const modo = opts.modo === 'UNICA_VEZ' ? 'UNICA_VEZ' : 'CLIENTE';
    const usuario = String(opts.usuario || 'SISTEMA').trim() || 'SISTEMA';
    const vencimiento = String(opts.vencimiento || '').trim();
    if (modo === 'CLIENTE' && !vencimientoValido(vencimiento)) {
      throw new Error('Ingresá un vencimiento válido (dd/mm/aaaa), de hoy en adelante.');
    }

    const efectivo = round2(opts.efectivo);
    const transferencia = round2(opts.transferencia);
    if (efectivo < 0 || transferencia < 0) throw new Error('Los montos no pueden ser negativos.');

    const comisiones = opts.comisiones || { '10': [], '15': [], '45': [] };
    const movRef = doc(db, 'movimientos', movId);
    const auditRef = doc(collection(db, 'auditoria'));

    return runTransaction(db, async (tx) => {
      const movSnap = await tx.get(movRef);
      if (!movSnap.exists()) throw new Error('El movimiento ya no existe.');
      const mov = movSnap.data();
      const pc = mov.PRECIO_CAMBIO || null;

      if (!pc) throw new Error('El movimiento no tiene un cambio de precio.');
      if (pc.estado !== 'PENDIENTE') throw new Error('Este cambio ya fue resuelto.');
      if (mov.ARQUEO_ID) throw new Error('El movimiento ya está arqueado; no se puede modificar.');

      // Si la transferencia ya fue acreditada, no se puede cambiar el monto
      // sin revertirla antes en Control de Transferencias (dejaría finanzas
      // descuadradas).
      const trfEstadoMov = String(mov.TRF_ESTADO || '').toUpperCase();
      const trfRevisadaMov = trfEstadoMov === 'ACREDITADA' ||
        /^OK\b/i.test(String(mov.VERIFICADO_BANCO || '').trim());
      const trfRevertidaMov = mov.TRF_REVERTIDA === true || mov.TRF_REVERTIDA === 'true';
      const transferenciaAnterior = round2(num(mov['T$']));
      if (Math.abs(transferencia - transferenciaAnterior) > 0.009 && trfRevisadaMov && !trfRevertidaMov) {
        throw new Error('La transferencia ya fue revisada. Para cambiar el monto, primero revertila en Control de Transferencias.');
      }

      const target = totalObjetivoMovimiento(mov);
      if (Math.abs(round2(efectivo + transferencia) - target) > 0.5) {
        throw new Error(`Efectivo + transferencia debe sumar el total nuevo ($${target.toLocaleString('es-AR')}).`);
      }

      let cliRef = null;
      if (modo === 'CLIENTE') {
        if (!pc.clienteId) throw new Error('El movimiento no tiene cliente asociado.');
        cliRef = doc(db, 'clientes', pc.clienteId);
        const cliSnap = await tx.get(cliRef);
        if (!cliSnap.exists()) throw new Error('El cliente ya no existe en la base.');
      }

      const comRef = doc(db, 'comisiones', movId);
      const comSnap = await tx.get(comRef);

      const items = Array.isArray(pc.items) ? pc.items : [];
      const preciosNuevos = {};
      items.forEach(it => {
        const t = String(it.tipo || '').replace(/\D/g, '');
        if (TIPOS.includes(t)) preciosNuevos[t] = round2(it.nuevo);
      });

      const garrOriginales = leerGarrafas(mov);
      const garrNuevas = garrOriginales.map(g => (
        preciosNuevos[g.tipo] != null ? { ...g, precio: preciosNuevos[g.tipo] } : g
      ));

      const esRetiroPlanta = mov.ventaDesdePlanta === true || mov.ventaDesdePlanta === 'true' ||
        mov.esRetiroEnPlanta === true || mov.esRetiroEnPlanta === 'true';
      const comision = calcularComision(garrNuevas, esRetiroPlanta, comisiones);
      const pfx = pfxDeCategoria(mov.clienteCategoria);

      // La transferencia revisada/acreditada no vuelve a quedar pendiente al
      // aprobar un cambio de precio; si no estaba revisada, depende del monto nuevo.
      const trfSiguePendiente = round2(transferencia) > 0 && !(trfRevisadaMov && !trfRevertidaMov);
      const movUpdates = {
        'E$': efectivo,
        'T$': transferencia,
        'TOTAL': round2(efectivo + transferencia),
        'TRF_PENDIENTE': trfSiguePendiente,
        'garrafas': JSON.stringify(garrNuevas),
        'COMISION_TOTAL': round2(comision.total),
        'COMISION_DETALLE': comision.detalle,
        'PRECIO_CAMBIO': {
          ...pc,
          estado: 'APROBADO',
          modo,
          vencimiento: modo === 'CLIENTE' ? vencimiento : '',
          pagosAprobados: { efectivo, transferencia },
          totalObjetivo: target,
          aprobadoPor: usuario,
          aprobadoTs: Date.now(),
          comisionAnterior: round2(mov.COMISION_TOTAL),
          comisionNueva: round2(comision.total)
        }
      };

      items.forEach(it => {
        const t = String(it.tipo || '').replace(/\D/g, '');
        if (!TIPOS.includes(t)) return;
        movUpdates[`${pfx}${t}$`] = round2(num(it.nuevo) * num(it.cantidad));
      });

      // Comisión pendiente: se recalcula. Si ya fue pagada, se deja intacta y se marca.
      const comisionYaPagada = mov.COMISION_PAGADA === true || mov.COMISION_PAGADA === 'true';
      if (comisionYaPagada) {
        movUpdates['PRECIO_CAMBIO'].comisionPagada = true;
      } else if (comSnap && comSnap.exists()) {
        const cd = comSnap.data();
        const estadoCom = String(cd.estado || '').toUpperCase();
        if (estadoCom === 'PAGADA' || estadoCom === 'PAGADO' || cd.COMISION_PAGADA === true) {
          movUpdates['PRECIO_CAMBIO'].comisionPagada = true;
        } else {
          tx.update(comRef, {
            comision: round2(comision.total),
            detalle: comision.detalle,
            ventaTotal: totalVentaMovimiento(garrNuevas, mov),
            actualizadoPor: usuario,
            actualizadoTs: Date.now()
          });
        }
      } else if (round2(comision.total) > 0) {
        tx.set(comRef, {
          movimientoId: movId,
          choferId: mov.USUARIO_ID || '',
          chofer: mov.USUARIO || '',
          choferKey: claveChofer(mov.USUARIO),
          clienteId: pc.clienteId || '',
          cliente: mov.C || '',
          fecha: mov.FECHA || '',
          fechaISO: mov.FECHA_ISO || '',
          hora: mov.HORA || '',
          tipo: mov.TIPO || '',
          ventaTotal: totalVentaMovimiento(garrNuevas, mov),
          comision: round2(comision.total),
          detalle: comision.detalle,
          estado: 'PENDIENTE',
          pagoId: null,
          creado: serverTimestamp(),
          timestampMs: mov.TIMESTAMP_MS || Date.now()
        });
      }

      if (modo === 'CLIENTE' && cliRef) {
        const cliUpdates = {
          vencimiento,
          ultimaActualizacion: mov.FECHA || '',
          ultimaActualizacionMs: Date.now(),
          updatedAt: serverTimestamp()
        };
        items.forEach(it => {
          const t = String(it.tipo || '').replace(/\D/g, '');
          if (TIPOS.includes(t)) cliUpdates[`p_esp_${t}`] = round2(it.nuevo);
        });
        tx.update(cliRef, cliUpdates);
      }

      tx.update(movRef, movUpdates);
      tx.set(auditRef, {
        tipo: modo === 'CLIENTE' ? 'PRECIO_APROBADO_CLIENTE' : 'PRECIO_APROBADO_UNICA_VEZ',
        movId,
        movimientoId: movId,
        clienteId: pc.clienteId || '',
        cliente: normalizarTexto(mov.C || ''),
        usuario,
        antes: {
          items: pc.items || [],
          total: round2(pc.totalAntes),
          pagos: pc.pagos || {},
          comision: round2(mov.COMISION_TOTAL)
        },
        despues: {
          items: items.map(it => ({ ...it })),
          total: target,
          pagos: { efectivo, transferencia },
          vencimiento: modo === 'CLIENTE' ? vencimiento : '',
          modo,
          comision: round2(comision.total)
        },
        fecha_hora: serverTimestamp(),
        timestampMs: Date.now()
      });

      return { movUpdates, comision: round2(comision.total), comisionPagada: !!movUpdates['PRECIO_CAMBIO'].comisionPagada };
    });
  }

  async function rechazarCambio(deps, opts) {
    const { db, doc, runTransaction, collection, serverTimestamp } = deps;
    const movId = String(opts.movId || '').trim();
    if (!movId) throw new Error('Falta el movimiento a rechazar.');
    const usuario = String(opts.usuario || 'SISTEMA').trim() || 'SISTEMA';
    const motivo = String(opts.motivo || '').trim();

    const movRef = doc(db, 'movimientos', movId);
    const auditRef = doc(collection(db, 'auditoria'));

    return runTransaction(db, async (tx) => {
      const movSnap = await tx.get(movRef);
      if (!movSnap.exists()) throw new Error('El movimiento ya no existe.');
      const mov = movSnap.data();
      const pc = mov.PRECIO_CAMBIO || null;
      if (!pc) throw new Error('El movimiento no tiene un cambio de precio.');
      if (pc.estado !== 'PENDIENTE') throw new Error('Este cambio ya fue resuelto.');
      if (mov.ARQUEO_ID) throw new Error('El movimiento ya está arqueado; no se puede modificar.');

      const nuevoPc = {
        ...pc,
        estado: 'RECHAZADO',
        rechazadoPor: usuario,
        rechazadoTs: Date.now(),
        motivoRechazo: motivo
      };

      tx.update(movRef, { PRECIO_CAMBIO: nuevoPc });
      tx.set(auditRef, {
        tipo: 'PRECIO_RECHAZADO',
        movId,
        movimientoId: movId,
        clienteId: pc.clienteId || '',
        cliente: normalizarTexto(mov.C || ''),
        usuario,
        motivo,
        antes: {
          items: pc.items || [],
          total: round2(pc.totalAntes),
          pagos: pc.pagos || {}
        },
        despues: { estado: 'RECHAZADO' },
        fecha_hora: serverTimestamp(),
        timestampMs: Date.now()
      });

      return { estado: 'RECHAZADO' };
    });
  }

  async function guardarRevisionGasto(deps, opts) {
    const { db, doc, runTransaction, collection, serverTimestamp } = deps;
    const movId = String(opts.movId || '').trim();
    if (!movId) throw new Error('Falta el movimiento de gasto.');

    const rubro = String(opts.rubro || '').trim();
    const subrubro = String(opts.subrubro || '').trim();
    const detalle = String(opts.detalle || '').trim();
    const monto = round2(opts.monto);
    const usuario = String(opts.usuario || 'SISTEMA').trim() || 'SISTEMA';

    if (!detalle) throw new Error('Ingresá el detalle del gasto.');
    if (!rubro) throw new Error('Seleccioná o escribí el rubro.');
    if (!subrubro) throw new Error('Seleccioná o escribí el subrubro.');
    if (!(monto > 0)) throw new Error('El monto propuesto debe ser mayor a cero.');

    const movRef = doc(db, 'movimientos', movId);
    const auditRef = doc(collection(db, 'auditoria'));

    return runTransaction(db, async (tx) => {
      const movSnap = await tx.get(movRef);
      if (!movSnap.exists()) throw new Error('El gasto ya no existe.');
      const mov = movSnap.data();
      if (mov.ARQUEO_ID) throw new Error('El gasto ya está arqueado; no se puede modificar.');

      const previo = mov.GASTO_REVISION || null;
      const revision = {
        estado: 'CLASIFICADO',
        rubro,
        subrubro,
        detalle,
        monto,
        revisadoPor: usuario,
        revisadoTs: Date.now(),
        revisadoFecha: mov.FECHA || ''
      };

      tx.update(movRef, { GASTO_REVISION: revision, GASTO_PENDIENTE: false });
      tx.set(auditRef, {
        tipo: 'GASTO_PRECLASIFICADO',
        movId,
        movimientoId: movId,
        usuario,
        antes: previo ? {
          rubro: previo.rubro || '',
          subrubro: previo.subrubro || '',
          detalle: previo.detalle || '',
          monto: round2(previo.monto)
        } : {
          rubro: '',
          subrubro: '',
          detalle: normalizarTexto(mov.G || mov.C || ''),
          monto: round2(mov.GASTO_TOTAL)
        },
        despues: { rubro, subrubro, detalle, monto },
        fecha_hora: serverTimestamp(),
        timestampMs: Date.now()
      });

      return revision;
    });
  }

  global.VMCambios = {
    num,
    round2,
    normalizarCategoriaUI,
    pfxDeCategoria,
    claveChofer,
    normalizarComisiones,
    getComisionPorRango,
    calcularComision,
    leerGarrafas,
    totalVentaMovimiento,
    parseVencimiento,
    formatearVencimiento,
    vencimientoValido,
    totalObjetivoMovimiento,
    aprobarCambio,
    rechazarCambio,
    guardarRevisionGasto
  };
})(window);
