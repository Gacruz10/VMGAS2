/* ============================================================
   VM GAS - Sincronización incremental de clientes
   ------------------------------------------------------------
   Regla:
   - Cada documento de la colección "clientes" debe tener updatedAt
     (serverTimestamp) cuando se crea o modifica.
   - La primera vez (o si cambia seguridad/pin.version_datos para forzar
     una recarga manual) se descarga la colección completa.
   - Después se consulta solo: updatedAt > lastSync - margen
     con orderBy("updatedAt"). Si no hubo cambios, cuesta 1 lectura.
   - La caché local guarda los clientes ya fusionados y lastSync.
   Sin dependencias: la página pasa las funciones de Firestore.
   ============================================================ */
(function (global) {
  'use strict';

  const CACHE_KEY = 'vm_clientes_sync_cache_v1';
  const META_KEY = 'vm_clientes_sync_meta_v1';
  const DEFAULT_SCHEMA = 'clientes_v1';
  const DEFAULT_MARGIN_MS = 3000;
  const FULL_MARGIN_MS = 5 * 60 * 1000;

  function toMillis(v) {
    if (!v) return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (v instanceof Date) return v.getTime();
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function normalizarDoc(id, data) {
    const d = data && typeof data === 'object' ? { ...data } : {};
    const docId = String(id || d.id || d.id_cliente || '').trim();
    return {
      ...d,
      id: docId,
      id_cliente: String(d.id_cliente || docId).trim()
    };
  }

  function leerCacheLocal() {
    try {
      const arr = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function leerMetaLocal() {
    try {
      const m = JSON.parse(localStorage.getItem(META_KEY) || 'null');
      if (!m || typeof m !== 'object') return { lastSync: 0, fullVersion: null, schema: '' };
      return {
        lastSync: Number(m.lastSync) || 0,
        fullVersion: m.fullVersion === undefined ? null : m.fullVersion,
        schema: String(m.schema || '')
      };
    } catch (e) {
      return { lastSync: 0, fullVersion: null, schema: '' };
    }
  }

  function guardarCacheLocal(clientes, meta) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(Array.isArray(clientes) ? clientes : []));
      localStorage.setItem(META_KEY, JSON.stringify({
        lastSync: Number(meta && meta.lastSync) || 0,
        fullVersion: meta ? meta.fullVersion : null,
        schema: String((meta && meta.schema) || DEFAULT_SCHEMA)
      }));
    } catch (e) {
      console.warn('No se pudo guardar la caché de clientes:', e);
    }
  }

  // Fusiona clientes puntuales en la caché local sin tocar lastSync/fullVersion.
  // Útil después de guardar o actualizar un cliente desde la app.
  function upsertCacheLocal(clientes) {
    const lista = Array.isArray(clientes) ? clientes : [];
    if (!lista.length) return;
    const actual = leerCacheLocal();
    const map = new Map(actual.map(c => [String(c.id_cliente || c.id), normalizarDoc(c.id, c)]));
    lista.forEach(c => {
      const n = normalizarDoc(c.id || c.id_cliente, c);
      if (!n.id) return;
      if (n.deleted) map.delete(n.id);
      else map.set(n.id, n);
    });
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify([...map.values()]));
    } catch (e) {
      console.warn('No se pudo actualizar la caché de clientes:', e);
    }
  }

  function limpiarCacheLocal() {
    try {
      localStorage.removeItem(CACHE_KEY);
      localStorage.removeItem(META_KEY);
    } catch (e) { /* nada */ }
  }

  function maxUpdatedAt(list) {
    let max = 0;
    (Array.isArray(list) ? list : []).forEach(c => {
      const ms = toMillis(c && c.updatedAt);
      if (ms > max) max = ms;
    });
    return max;
  }

  /**
   * Sincroniza clientes contra Firestore.
   *
   * deps: { db, collection, query, where, orderBy, getDocs, doc, getDoc, Timestamp }
   * opciones:
   *   schema: string (por defecto 'clientes_v1')
   *   margenMs: número (por defecto 3000)
   *   leer: () => { clientes, lastSync, fullVersion, schema }  [opcional, caché propia]
   *   guardar: (data) => void                                   [opcional, caché propia]
   *
   * Devuelve:
   *   { clientes, modo: 'completo'|'incremental', cambios, cambiosLista,
   *     eliminados, lastSync, fullVersion, schema,
   *     versiones: { datos, precios, parametros } | null }
   *   (versiones sale del mismo seguridad/pin leído: sin lecturas extra)
   */
  async function sincronizar(deps, opciones) {
    const opts = opciones || {};
    const schema = String(opts.schema || DEFAULT_SCHEMA);
    const margen = Number(opts.margenMs) >= 0 ? Number(opts.margenMs) : DEFAULT_MARGIN_MS;
    const usaAdaptador = typeof opts.leer === 'function';

    const cache = usaAdaptador
      ? (opts.leer() || null)
      : { clientes: leerCacheLocal(), ...leerMetaLocal() };

    const clientesCache = cache && Array.isArray(cache.clientes) ? cache.clientes : [];
    const lastSync = Number(cache && cache.lastSync) || 0;
    const fullVersion = cache ? cache.fullVersion : null;
    const schemaCache = cache ? String(cache.schema || '') : '';
    const schemaOk = !schemaCache || schemaCache === schema;

    // 1 lectura: versión de datos (forzador manual de recarga completa).
    // Si falla la lectura del pin, seguimos con la caché y decidimos por lastSync.
    let pinSnap = null;
    let pinLeido = false;
    try {
      pinSnap = await deps.getDoc(deps.doc(deps.db, 'seguridad', 'pin'));
      pinLeido = true;
    } catch (e) {
      pinLeido = false;
    }
    const pinData = pinLeido && pinSnap && pinSnap.exists() ? (pinSnap.data() || {}) : {};
    const serverVersion = pinLeido
      ? Number(pinData.version_datos || 0)
      : null;
    // Versiones de precios y parámetros que viajan en el mismo documento
    // seguridad/pin (así index4 no necesita una lectura extra para verlas).
    const versiones = pinLeido ? {
      datos: Number(serverVersion || 0),
      precios: Number(pinData.version_precios || 0) || 0,
      parametros: Number(pinData.version_parametros || 0) || 0
    } : null;

    const versionCambio = serverVersion !== null && (fullVersion === null || fullVersion === undefined || Number(fullVersion) !== serverVersion);
    const necesitaCompleta = !lastSync || !schemaOk || versionCambio;

    let clientes = [];
    let modo = 'completo';
    let cambiosLista = [];
    let eliminados = [];
    let lastSyncNuevo = lastSync;
    let fullVersionNueva = serverVersion === null ? (fullVersion === undefined ? null : fullVersion) : serverVersion;
    let cambios = 0;

    if (necesitaCompleta) {
      const snap = await deps.getDocs(deps.collection(deps.db, 'clientes'));
      const docs = [];
      snap.forEach(d => {
        docs.push(normalizarDoc(d.id, d.data()));
      });
      eliminados = docs.filter(c => c.deleted).map(c => c.id);
      clientes = docs.filter(c => !c.deleted);
      const maxMs = maxUpdatedAt(docs);
      lastSyncNuevo = maxMs > 0 ? maxMs : Math.max(0, Date.now() - FULL_MARGIN_MS);
      fullVersionNueva = serverVersion === null ? 0 : serverVersion;
      cambiosLista = clientes.slice();
      cambios = docs.length;
    } else {
      modo = 'incremental';
      const q = deps.query(
        deps.collection(deps.db, 'clientes'),
        deps.where('updatedAt', '>', deps.Timestamp.fromMillis(lastSync - margen)),
        deps.orderBy('updatedAt')
      );
      const snap = await deps.getDocs(q);
      const docs = [];
      snap.forEach(d => {
        docs.push(normalizarDoc(d.id, d.data()));
      });
      cambios = docs.length;

      const map = new Map(clientesCache.map(c => [String(c.id_cliente || c.id), normalizarDoc(c.id, c)]));
      let maxMs = 0;
      let cambiosReales = 0;
      docs.forEach(c => {
        const ms = toMillis(c.updatedAt);
        if (ms > maxMs) maxMs = ms;
        const prev = map.get(c.id);
        if (c.deleted) {
          if (prev) {
            eliminados.push(c.id);
            map.delete(c.id);
            cambiosReales++;
          }
        } else {
          const igual = prev && toMillis(prev.updatedAt) === ms && JSON.stringify(prev) === JSON.stringify(c);
          if (!igual) {
            cambiosLista.push(c);
            cambiosReales++;
          }
          map.set(c.id, c);
        }
      });
      clientes = [...map.values()];
      lastSyncNuevo = maxMs > lastSync ? maxMs : lastSync;
      fullVersionNueva = serverVersion === null ? fullVersion : serverVersion;
      cambios = cambiosReales;
    }

    const meta = { lastSync: lastSyncNuevo, fullVersion: fullVersionNueva, schema };
    if (usaAdaptador) {
      if (typeof opts.guardar === 'function') {
        opts.guardar({ clientes, ...meta });
      }
    } else {
      guardarCacheLocal(clientes, meta);
    }

    return {
      clientes,
      modo,
      cambios,
      cambiosLista,
      eliminados,
      lastSync: lastSyncNuevo,
      fullVersion: fullVersionNueva,
      schema,
      versiones
    };
  }

  global.VMClientesSync = {
    CACHE_KEY,
    META_KEY,
    DEFAULT_SCHEMA,
    toMillis,
    normalizarDoc,
    maxUpdatedAt,
    leerCacheLocal,
    leerMetaLocal,
    guardarCacheLocal,
    upsertCacheLocal,
    limpiarCacheLocal,
    sincronizar
  };
})(window);
