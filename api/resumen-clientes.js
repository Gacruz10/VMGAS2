// ============================================================
// VMGAS2 · Resumen nocturno de "Clientes sin venta"
// ------------------------------------------------------------
// Se ejecuta solo con Vercel Cron (ver vercel.json: 06:00 UTC = 03:00 ART).
//
// Regla:
//   - Universo: clientes con al menos una operación en los últimos 28 días
//     (4 semanas). Los clientes de "una sola vez" van desapareciendo solos
//     cuando salen de la ventana.
//   - Lista: los del universo que NO tuvieron operaciones en los últimos 7 días.
//   - Se guarda TODO en un solo documento: resumenes/clientes_sin_venta
//     (la pantalla del repartidor hace 1 sola lectura).
//
// Variables de entorno (Vercel → Project Settings → Environment Variables):
//   FIREBASE_SERVICE_ACCOUNT   JSON completo de la cuenta de servicio
//     (o bien FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY + FIREBASE_PROJECT_ID)
//   CRON_SECRET                (recomendado: Vercel Cron lo envía como Bearer)
//
// También se puede invocar a mano con POST { token } desde la pantalla
// (solo usuarios con permiso CLIENTES, TABLERO o USUARIOS) o con
// ?secret=CRON_SECRET para pruebas (?dry=1 calcula sin guardar).
// ============================================================
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const COL_RESUMEN = "resumenes";
const DOC_RESUMEN = "clientes_sin_venta";
const DIAS_VENTANA = 28;
const DIAS_RECIENTES = 7;
const TZ_OFFSET_MS = -3 * 60 * 60 * 1000; // Argentina (UTC-3, sin horario de verano)
const CHUNK_IN = 30; // máximo de valores para el operador `in` de Firestore
const CHUNK_IDS = 300;

const pad2 = (n) => String(n).padStart(2, "0");

// ---------------- Fechas en hora Argentina ----------------
function fechaArt(ms = Date.now()) {
  const d = new Date(ms + TZ_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
}

function fechaCortaDeUtc(y, m, d) {
  return `${pad2(d)}/${pad2(m + 1)}/${y}`;
}

// Medianoche de Argentina expresada en ms UTC.
function msInicioDiaArt(y, m, d) {
  return Date.UTC(y, m, d) - TZ_OFFSET_MS;
}

function fechaCortaDeMs(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  return fechaCortaDeUtc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// FECHA en los movimientos es "dd/mm/yyyy" (a veces sin ceros: "1/12/2026").
function variantesFecha(fecha) {
  const p = String(fecha || "").split("/");
  if (p.length !== 3) return [fecha];
  const sinCeros = `${Number(p[0])}/${Number(p[1])}/${p[2]}`;
  return sinCeros === fecha ? [fecha] : [fecha, sinCeros];
}

export function parseFechaCorta(s) {
  const m = String(s || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return 0;
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
  return msInicioDiaArt(y, mo - 1, d);
}

// Ventana de 28 días (del más viejo al más nuevo) + corte de "últimos 7 días".
export function fechasVentana(ahoraMs = Date.now()) {
  const hoy = fechaArt(ahoraMs);
  const hoyMs = msInicioDiaArt(hoy.y, hoy.m, hoy.d);
  const dias = [];
  for (let offset = DIAS_VENTANA - 1; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(hoy.y, hoy.m, hoy.d - offset));
    const y = dt.getUTCFullYear(), m = dt.getUTCMonth(), d = dt.getUTCDate();
    const corta = fechaCortaDeUtc(y, m, d);
    dias.push({
      offset, // 0 = hoy, 27 = hace 27 días
      fecha: corta,
      variantes: variantesFecha(corta),
      ms: msInicioDiaArt(y, m, d)
    });
  }
  // "Últimos 7 días" = hoy y los 6 días anteriores (7 días calendario).
  const corteRecienteMs = hoyMs - (DIAS_RECIENTES - 1) * 86400000;
  return {
    hoy,
    hoyMs,
    hoyCorta: fechaCortaDeUtc(hoy.y, hoy.m, hoy.d),
    desdeCorta: dias[0].fecha,
    dias,
    corteRecienteMs
  };
}

// Valores para las consultas `where("FECHA", "in", chunk)`.
export function valoresConsultaFecha(ahoraMs = Date.now()) {
  const fe = fechasVentana(ahoraMs);
  const valores = [];
  fe.dias.forEach((d) => d.variantes.forEach((v) => valores.push(v)));
  return valores;
}

// ---------------- Movimientos ----------------
function fechaMsDeMovimiento(m) {
  let ms = parseFechaCorta(m?.FECHA ?? m?.fecha);
  if (ms) return ms;
  const iso = String(m?.FECHA_ISO ?? m?.fechaISO ?? "").trim();
  const mi = iso.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (mi) return msInicioDiaArt(Number(mi[1]), Number(mi[2]) - 1, Number(mi[3]));
  const ts = Number(m?.TIMESTAMP_MS ?? m?.timestampMs ?? 0);
  if (Number.isFinite(ts) && ts > 0) {
    const d = fechaArt(ts);
    return msInicioDiaArt(d.y, d.m, d.d);
  }
  return 0;
}

function esOperacionDeCliente(m) {
  const id = String(m?.ID_CLIENTE ?? m?.idCliente ?? "").trim();
  if (!id) return false;
  const tipo = String(m?.TIPO ?? m?.tipo ?? "").toUpperCase();
  if (tipo.includes("GASTO") || tipo.includes("EGRESO")) return false;
  if (m?.declaracionGastos === true) return false;
  return true;
}

/**
 * Analiza los movimientos de la ventana y devuelve los clientes que tuvieron
 * al menos una operación en los últimos 28 días pero ninguna en los últimos 7.
 * (Función pura: se puede probar sin Firestore.)
 */
export function analizarMovimientos(movimientos, ahoraMs = Date.now()) {
  const fe = fechasVentana(ahoraMs);
  const porCliente = new Map();
  const idsVistos = new Set();
  let totalOperaciones = 0;

  for (const d of (Array.isArray(movimientos) ? movimientos : [])) {
    const m = d && d.data ? d.data() : d;
    const idDoc = String((d && d.id) || (d && d.__id) || "");
    if (idDoc) {
      if (idsVistos.has(idDoc)) continue;
      idsVistos.add(idDoc);
    }
    if (!esOperacionDeCliente(m)) continue;

    const fechaMs = fechaMsDeMovimiento(m);
    if (!fechaMs || fechaMs < fe.dias[0].ms || fechaMs > fe.hoyMs) continue;

    const clienteId = String(m.ID_CLIENTE ?? m.idCliente ?? "").trim();
    const tsMs = Number(m.TIMESTAMP_MS ?? m.timestampMs ?? 0) || 0;
    const hora = String(m.HORA ?? m.hora ?? "");
    const usuarioId = String(m.USUARIO_ID ?? m.usuarioId ?? "").trim();
    const usuarioNombre = String(m.USUARIO ?? m.usuario ?? "").trim();

    let reg = porCliente.get(clienteId);
    if (!reg) {
      reg = {
        clienteId,
        ultimaMs: 0,
        ultimaTs: 0,
        ultimaHora: "",
        usuarioId: "",
        usuarioNombre: "",
        operaciones: 0,
        tieneReciente: false
      };
      porCliente.set(clienteId, reg);
    }
    reg.operaciones++;
    totalOperaciones++;
    if (fechaMs >= fe.corteRecienteMs) reg.tieneReciente = true;

    const masNueva = fechaMs > reg.ultimaMs ||
      (fechaMs === reg.ultimaMs && (tsMs > reg.ultimaTs || (tsMs === reg.ultimaTs && hora >= reg.ultimaHora)));
    if (masNueva) {
      reg.ultimaMs = fechaMs;
      reg.ultimaTs = tsMs;
      reg.ultimaHora = hora;
      reg.usuarioId = usuarioId;
      reg.usuarioNombre = usuarioNombre;
    }
  }

  const candidatos = [];
  for (const reg of porCliente.values()) {
    if (reg.tieneReciente) continue; // tuvo operaciones en los últimos 7 días
    reg.diasSinVenta = Math.max(0, Math.round((fe.hoyMs - reg.ultimaMs) / 86400000));
    reg.ultimaFecha = fechaCortaDeMs(reg.ultimaMs);
    candidatos.push(reg);
  }
  candidatos.sort((a, b) =>
    (b.diasSinVenta - a.diasSinVenta) || String(a.clienteId).localeCompare(String(b.clienteId))
  );

  return {
    hoyCorta: fe.hoyCorta,
    desdeCorta: fe.desdeCorta,
    hoyMs: fe.hoyMs,
    totalClientesVentana: porCliente.size,
    totalOperaciones,
    candidatos
  };
}

// ---------------- Armado del documento resumen ----------------
function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v === null || v === undefined || v === "") return 0;
  let s = String(v).trim().replace(/\s/g, "").replace(/[^\d,.\-]/g, "");
  if (!s) return 0;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma > -1) {
    s = s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

const round2 = (n) => Math.round(num(n) * 100) / 100;

function getCliente(clientesPorId, id) {
  if (!clientesPorId) return null;
  if (typeof clientesPorId.get === "function") return clientesPorId.get(id) || clientesPorId.get(String(id)) || null;
  return clientesPorId[id] || null;
}

/**
 * Combina el análisis de movimientos con las fichas de cliente (solo se piden
 * las fichas de los candidatos) y arma el documento final.
 */
export function armarResumen(analisis, clientesPorId, ahoraMs = Date.now()) {
  const clientes = [];
  for (const c of (analisis && analisis.candidatos) || []) {
    const doc = getCliente(clientesPorId, c.clienteId);
    if (!doc) continue;                 // ficha inexistente
    if (doc.deleted === true) continue; // cliente dado de baja lógica
    const env10 = num(doc.env10), env15 = num(doc.env15), env45 = num(doc.env45);
    clientes.push({
      clienteId: c.clienteId,
      nombre: String(doc.nombre ?? "").trim() || "(sin nombre)",
      direccion: String(doc.direccion ?? "").trim(),
      zona: String(doc.zona ?? "").trim(),
      categoria: String(doc.categoria ?? doc.tipo ?? "").trim(),
      telefono: String(doc.telefono ?? "").trim(),
      ubicacion: String(doc.ubicacion ?? doc.coordenadas ?? "").trim(),
      ultimaFecha: c.ultimaFecha,
      ultimaMs: c.ultimaMs,
      diasSinVenta: c.diasSinVenta,
      usuarioId: c.usuarioId || "",
      usuarioNombre: c.usuarioNombre || "",
      operaciones4s: c.operaciones,
      deuda: Math.max(0, round2(doc.plata)),
      env10, env15, env45
    });
  }
  clientes.sort((a, b) =>
    (b.diasSinVenta - a.diasSinVenta) || String(a.nombre).localeCompare(String(b.nombre), "es")
  );
  const zonas = [...new Set(clientes.map((c) => c.zona).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "es"));

  return {
    tipo: "clientes_sin_venta",
    generadoMs: ahoraMs,
    generadoEn: new Date(ahoraMs),
    fechaHoy: (analisis && analisis.hoyCorta) || fechaCortaDeMs(ahoraMs),
    desde: (analisis && analisis.desdeCorta) || "",
    hasta: (analisis && analisis.hoyCorta) || "",
    diasVentana: DIAS_VENTANA,
    diasRecientes: DIAS_RECIENTES,
    totalClientesVentana: Number((analisis && analisis.totalClientesVentana) || 0),
    totalOperaciones: Number((analisis && analisis.totalOperaciones) || 0),
    totalSinVenta: clientes.length,
    zonas,
    clientes
  };
}

// ---------------- Autorización ----------------
function headerDe(req, name) {
  const h = (req && req.headers) || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? String(h[key] ?? "") : "";
}

// Cron de Vercel (x-vercel-cron / user-agent vercel-cron) o secreto compartido.
export function cronAutorizado(req, env = process.env) {
  const secret = String((env && env.CRON_SECRET) || "").trim();
  const auth = headerDe(req, "authorization");
  const provistoBearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const provisto = provistoBearer || headerDe(req, "x-cron-secret") || String((req && req.query && req.query.secret) || "").trim();
  if (secret) return provisto === secret;
  if (headerDe(req, "x-vercel-cron") === "1") return true;
  return /vercel-cron/i.test(headerDe(req, "user-agent"));
}

// ---------------- Firebase Admin ----------------
function credencialAdmin(env = process.env) {
  const raw = env.FIREBASE_SERVICE_ACCOUNT || env.FIREBASE_SERVICE_ACCOUNT_JSON || env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (raw) {
    let json;
    try { json = JSON.parse(String(raw).trim()); } catch (e) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT no es un JSON válido.");
    }
    if (!json.client_email || !json.private_key) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT no tiene client_email/private_key.");
    }
    return cert({
      projectId: json.project_id || env.FIREBASE_PROJECT_ID,
      clientEmail: json.client_email,
      privateKey: String(json.private_key).replace(/\\n/g, "\n")
    });
  }
  const clientEmail = env.FIREBASE_CLIENT_EMAIL;
  const privateKey = env.FIREBASE_PRIVATE_KEY;
  if (clientEmail && privateKey) {
    return cert({
      projectId: env.FIREBASE_PROJECT_ID || env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT,
      clientEmail,
      privateKey: String(privateKey).replace(/\\n/g, "\n")
    });
  }
  return null;
}

function getDb(env = process.env) {
  if (getApps().length) return getFirestore(getApps()[0]);
  const cred = credencialAdmin(env);
  if (!cred) {
    throw Object.assign(new Error(
      "Faltan credenciales de Firebase Admin en Vercel: configurá FIREBASE_SERVICE_ACCOUNT (JSON) " +
      "o FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY + FIREBASE_PROJECT_ID."
    ), { status: 500 });
  }
  initializeApp({ credential: cred });
  return getFirestore();
}

async function tokenAdminValido(db, token) {
  const k = String(token || "").trim();
  if (!k) return null;
  const snap = await db.collection("tokens").doc(k).get();
  if (!snap.exists) return null;
  const t = snap.data() || {};
  if (t.expira && Date.now() > Number(t.expira)) return null;
  const usuario = String(t.usuario || "").trim();
  if (!usuario) return null;
  const us = await db.collection("usuarios").doc(usuario).get();
  if (!us.exists) return null;
  const u = us.data() || {};
  const si = (v) => v === true || v === "true";
  if (!(si(u.CLIENTES) || si(u.TABLERO) || si(u.USUARIOS))) return null;
  return { usuario };
}

export async function generarResumen(db, ahoraMs = Date.now(), opciones = {}) {
  const fe = fechasVentana(ahoraMs);
  const valores = valoresConsultaFecha(ahoraMs);
  const movs = [];
  const vistos = new Set();
  for (let i = 0; i < valores.length; i += CHUNK_IN) {
    const chunk = valores.slice(i, i + CHUNK_IN);
    const snap = await db.collection("movimientos").where("FECHA", "in", chunk).get();
    snap.forEach((docSnap) => {
      if (vistos.has(docSnap.id)) return;
      vistos.add(docSnap.id);
      movs.push({ id: docSnap.id, ...docSnap.data() });
    });
  }

  const analisis = analizarMovimientos(movs, ahoraMs);
  const clientesPorId = new Map();
  const ids = analisis.candidatos.map((c) => c.clienteId);
  for (let i = 0; i < ids.length; i += CHUNK_IDS) {
    const refs = ids.slice(i, i + CHUNK_IDS).map((id) => db.collection("clientes").doc(String(id)));
    if (typeof db.getAll === "function") {
      const docs = await db.getAll(...refs);
      docs.forEach((d) => { if (d.exists) clientesPorId.set(d.id, d.data() || {}); });
    } else {
      for (const ref of refs) {
        const d = await ref.get();
        if (d.exists) clientesPorId.set(d.id, d.data() || {});
      }
    }
  }

  const resumen = armarResumen(analisis, clientesPorId, ahoraMs);
  resumen.generadoPor = opciones.generadoPor || "cron";
  resumen.ventana = `${fe.desdeCorta} al ${fe.hoyCorta}`;
  return { resumen, analisis };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const query = req.query || {};
  try {
    const body = (req.method === "POST" && req.body)
      ? (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body)
      : {};
    let motivo = "cron";
    if (!cronAutorizado(req)) {
      let dbAuth;
      try { dbAuth = getDb(); } catch (e) { return res.status(e.status || 500).json({ ok: false, error: e.message }); }
      const token = body.token || body.k || query.token || query.k || "";
      const u = await tokenAdminValido(dbAuth, token);
      if (!u) return res.status(401).json({ ok: false, error: "No autorizado. Iniciá sesión nuevamente o esperá la actualización nocturna." });
      motivo = "manual:" + u.usuario;
    }

    let db;
    try { db = getDb(); } catch (e) { return res.status(e.status || 500).json({ ok: false, error: e.message }); }

    const ahoraMs = Date.now();
    const { resumen } = await generarResumen(db, ahoraMs, { generadoPor: motivo });

    const dry = String(query.dry || body.dry || "") === "1" || String(query.dry || body.dry || "") === "true";
    if (!dry) {
      await db.collection(COL_RESUMEN).doc(DOC_RESUMEN).set(resumen);
    }

    return res.status(200).json({
      ok: true,
      dry,
      generadoMs: ahoraMs,
      generadoPor: motivo,
      fechaHoy: resumen.fechaHoy,
      ventana: resumen.ventana,
      totalClientesVentana: resumen.totalClientesVentana,
      totalOperaciones: resumen.totalOperaciones,
      totalSinVenta: resumen.totalSinVenta,
      zonas: resumen.zonas
    });
  } catch (e) {
    console.error("[resumen-clientes] error:", e);
    return res.status(500).json({ ok: false, error: e.message || String(e) });
  }
}
