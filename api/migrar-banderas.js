// ============================================================
// VMGAS2 · Migración única de banderas en "movimientos" (Fase 2)
// ------------------------------------------------------------
// Agrega/actualiza en cada movimiento:
//   ARQUEADO        : true si tiene ARQUEO_ID (no vacío / distinto de S/D)
//   TRF_PENDIENTE   : true si T$ > 0 y la transferencia no está acreditada
//   GASTO_PENDIENTE : true si es gasto (o tiene GASTO_TOTAL > 0), no está
//                     arqueado y todavía no fue clasificado (GASTO_REVISION)
//   USUARIO_ID      : se completa si falta, buscando USUARIO en usuarios
//
// Es idempotente: se puede volver a correr (por ejemplo después de que se
// sincronicen ventas offline viejas). No borra ni modifica otros campos.
// Al terminar (sin ?dry=1) escribe configuracion/banderas con
// version_banderas: 1. Las pantallas revisan ese documento: si no existe,
// usan automáticamente la consulta anterior en vez de mostrar listas vacías.
//
// Uso (una vez, tras el deploy):
//   POST /api/migrar-banderas?secret=CRON_SECRET
//   o POST /api/migrar-banderas  { "token": "<token admin>" }
//   ?dry=1 calcula y devuelve cuántos documentos cambiarían, sin escribir.
// ============================================================
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const PAGE_SIZE = 400;
const BATCH_LIMIT = 400;

function headerDe(req, name) {
  const h = (req && req.headers) || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? String(h[key] ?? "") : "";
}

function secretAutorizado(req, env = process.env) {
  const secret = String((env && env.CRON_SECRET) || "").trim();
  if (!secret) return false;
  const auth = headerDe(req, "authorization");
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const provisto = bearer || headerDe(req, "x-cron-secret") || String((req && req.query && req.query.secret) || "").trim();
  return provisto === secret;
}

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
  if (!(si(u.CLIENTES) || si(u.TABLERO) || si(u.USUARIOS) || si(u.FINANZAS) || si(u.CONFINANZAS))) return null;
  return { usuario };
}

const texto = (v) => String(v ?? "").trim();
const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const normKey = (v) => String(v ?? "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/\s+/g, " ").trim();

// Calcula las banderas que le corresponden a un movimiento.
export function calcularBanderasMovimiento(m) {
  const arqueoId = texto(m.ARQUEO_ID);
  const arqueado = !!arqueoId && arqueoId.toUpperCase() !== "S/D";
  const montoT = num(m["T$"] ?? m.T);
  const trfEstado = texto(m.TRF_ESTADO).toUpperCase();
  const verificado = texto(m.VERIFICADO_BANCO);
  const trfRevisada = trfEstado === "ACREDITADA" || /^OK\b/i.test(verificado);
  const trfPendiente = montoT > 0 && !trfRevisada;
  const tipo = texto(m.TIPO).toUpperCase();
  const esGastoDoc = tipo.includes("GAST") || tipo.includes("EGRESO");
  const gastoMonto = Math.abs(num(m.GASTO_TOTAL));
  const gr = m.GASTO_REVISION;
  const clasificado = !!(gr && typeof gr === "object" && String(gr.estado || "").toUpperCase() === "CLASIFICADO");
  const gastoPendiente = !arqueado && (esGastoDoc || gastoMonto > 0) && !clasificado;
  return { ARQUEADO: arqueado, TRF_PENDIENTE: trfPendiente, GASTO_PENDIENTE: gastoPendiente };
}

async function migrar(db, opciones = {}) {
  const dry = !!opciones.dry;
  const usuariosSnap = await db.collection("usuarios").get();
  const mapaUsuarios = new Map();
  usuariosSnap.forEach((docSnap) => {
    const u = docSnap.data() || {};
    [docSnap.id, u.usuario, u.nombre_mostrar, u.nombre_completo].forEach((v) => {
      const k = normKey(v);
      if (k && !mapaUsuarios.has(k)) mapaUsuarios.set(k, String(docSnap.id));
    });
  });

  let total = 0;
  let actualizados = 0;
  let sinCambios = 0;
  const muestra = [];
  let lastDoc = null;
  let batch = db.batch();
  let enBatch = 0;

  for (;;) {
    let q = db.collection("movimientos").orderBy("__name__").limit(PAGE_SIZE);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;
    lastDoc = snap.docs[snap.docs.length - 1];

    for (const docSnap of snap.docs) {
      total++;
      const m = docSnap.data() || {};
      const banderas = calcularBanderasMovimiento(m);
      const updates = {};
      if (m.ARQUEADO !== banderas.ARQUEADO) updates.ARQUEADO = banderas.ARQUEADO;
      if (m.TRF_PENDIENTE !== banderas.TRF_PENDIENTE) updates.TRF_PENDIENTE = banderas.TRF_PENDIENTE;
      if (m.GASTO_PENDIENTE !== banderas.GASTO_PENDIENTE) updates.GASTO_PENDIENTE = banderas.GASTO_PENDIENTE;
      const usuarioIdActual = texto(m.USUARIO_ID);
      if (!usuarioIdActual) {
        const match = mapaUsuarios.get(normKey(m.USUARIO));
        if (match) updates.USUARIO_ID = match;
      }
      if (!Object.keys(updates).length) {
        sinCambios++;
        continue;
      }
      actualizados++;
      if (muestra.length < 8) muestra.push({ id: docSnap.id, updates });
      if (!dry) {
        batch.update(docSnap.ref, updates);
        enBatch++;
        if (enBatch >= BATCH_LIMIT) {
          await batch.commit();
          batch = db.batch();
          enBatch = 0;
        }
      }
    }
  }
  if (!dry && enBatch > 0) await batch.commit();

  // Marca para que las pantallas sepan que las banderas ya están aplicadas.
  // Si la migración no se ejecutó (o falló antes de terminar), las pantallas
  // detectan que no existe y usan automáticamente la consulta anterior.
  if (!dry) {
    await db.collection("configuracion").doc("banderas").set({
      version_banderas: 1,
      migradoTs: Date.now(),
      migradoPor: opciones.motivo || "migracion",
      total,
      actualizados
    }, { merge: true });
  }

  return {
    total,
    actualizados,
    sinCambios,
    dry,
    usuariosMapeados: mapaUsuarios.size,
    muestra
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const query = req.query || {};
  try {
    const body = (req.method === "POST" && req.body)
      ? (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body)
      : {};
    let motivo = "secret";
    if (!secretAutorizado(req)) {
      let dbAuth;
      try { dbAuth = getDb(); } catch (e) { return res.status(e.status || 500).json({ ok: false, error: e.message }); }
      const token = body.token || body.k || query.token || query.k || "";
      const u = await tokenAdminValido(dbAuth, token);
      if (!u) return res.status(403).json({ ok: false, error: "No autorizado. Usá el secret o un token de administrador." });
      motivo = "manual:" + u.usuario;
    }

    let db;
    try { db = getDb(); } catch (e) { return res.status(e.status || 500).json({ ok: false, error: e.message }); }

    const dry = String(query.dry || body.dry || "") === "1" || String(query.dry || body.dry || "") === "true";
    const resultado = await migrar(db, { dry, motivo });
    return res.status(200).json({ ok: true, motivo, ...resultado });
  } catch (e) {
    console.error("[migrar-banderas] error:", e);
    return res.status(500).json({ ok: false, error: e.message || String(e) });
  }
}
