# INFORME TÉCNICO — VMGAS / VMGAS2

## Migración de Apps Script + Firestore híbrido a Firebase directo

**Fecha de generación:** 27/10/2026  
**Última actualización documentada del proyecto:** 26/10/2026 (`MIGRACION.md`)  
**Documento:** traspaso técnico para otro desarrollador o IA  
**Estado general:** migración en curso; 12 módulos operativos en VMGAS2, 1 parcial y 7 pendientes  
**Proyecto Firebase:** `vmgaslr` (Firestore + Firebase JS SDK 10.8.1)  
**Repositorios:** `Gacruz10/VMGAS` (referencia legacy) y `Gacruz10/VMGAS2` (destino)

> **Cómo leer este informe.** Si sos otra IA o un desarrollador que retoma el trabajo: leé primero el capítulo 0 y el 1. Después usá el capítulo 2 para ubicar los archivos, el 5 para saber qué está hecho y qué falta, y el 9 para entender los riesgos antes de tocar Firestore. Los contratos de datos están en el capítulo 8 y la hoja de ruta en el 12. Todo lo que se afirma sobre el estado actual fue verificado en los archivos locales; lo que depende de datos reales o de reglas de Firestore se marca explícitamente como pendiente de validar.

---

## 0. Resumen para otra IA: contexto mínimo

VMGAS es un sistema de gestión de venta y distribución de garrafas de gas. Nació como una aplicación de Google Apps Script con páginas HTML que llamaban a un Web App (`SCRIPT_URL`) y usaba Firestore y Google Sheets como almacenamiento híbrido. VMGAS2 es la migración de ese sistema a una aplicación web estática multipágina, con lectura y escritura directa desde el navegador a Firestore mediante el SDK de Firebase, más dos funciones serverless de Vercel para el login y una API de clientes que todavía es un stub.

El objetivo funcional es conservar las pantallas y la experiencia de usuario de VMGAS módulo por módulo, pero reemplazando las llamadas a Apps Script por operaciones directas a Firestore. La migración mantiene los nombres de campos históricos de `movimientos` para no romper los datos existentes y respeta los formatos de fecha legacy: `movimientos.FECHA` en `dd/mm/yyyy` y `confinanzas.fecha` en `YYYY-MM-DD`.

**Hecho y verificable en el repositorio:**

- Login contra `/api/login`, con token en `tokens/{k}` y expiración de 4 horas.
- `inicio.html` con permisos, alarmas y navegación.
- Módulos migrados a Firestore directo: clientes, precios, usuarios, control de carga, control de stock, treeview, arqueo y control de finanzas.
- `index4.html` reducido a formulario; la lógica de ventas se movió a `app.js`, con transacción idempotente y cola offline en `localStorage`.
- `arqueo.html` nuevo: cierre por chofer y día, contrato `arqueos`, doble impacto en `confinanzas` y alarma por diferencia.
- `controlfinanzas.html` migrado: lectura total de `confinanzas`, normalización legacy, árbol, multipago, impuesto Ley 25413, PDF, PIN transaccional y auditoría.
- `MIGRACION.md` con convenciones y contratos.

**Pendiente o parcial:**

- `alarmas.html` conserva el alta y la consulta de vencimientos contra Apps Script.
- `app.js` conserva la subida de audio contra Apps Script, aunque `AUDIO_HABILITADO` está en `false`.
- Faltan `controlcomisiones.html`, `controltransferencias.html`, `controlremitos.html`, `flota.html`, `tablero.html`, `micaja.html` e `index_recepcion.html`.
- No hay reglas de Firestore, `firebase.json`, `vercel.json`, `.env.example`, `sw.js` ni `site.webmanifest` en el repositorio.
- `arqueo.html`, `controlfinanzas.html` y `MIGRACION.md` están sin trackear en Git.

**Riesgo principal:** la seguridad actual se apoya en validar un documento `tokens/{k}` desde el navegador y, en algunos módulos, en ocultar tiles o chequear permisos en `sessionStorage`. No hay Firebase Authentication ni reglas versionadas. Sin reglas, o con reglas abiertas, cualquier persona con la configuración pública de Firebase podría leer o escribir colecciones sensibles. Si las reglas están cerradas, en cambio, las escrituras directas fallarán. Es la primera decisión que hay que resolver antes de seguir agregando módulos.

**Próximos cinco pasos recomendados:**

1. Commitear `MIGRACION.md`, `arqueo.html` y `controlfinanzas.html`.
2. Definir el modelo de seguridad (Firebase Auth + reglas, o API con Admin SDK) y versionar las reglas.
3. Validar `arqueo` y `controlfinanzas` con datos reales y un token válido.
4. Corregir el acceso directo sin permiso en `administrativo.html` y `arqueo.html`.
5. Recién después continuar con los módulos pendientes, empezando por comisiones y transferencias.

---

## 1. Resumen ejecutivo

### 1.1 Qué se está migrando

La migración no es un simple cambio de hosting. Cambia el modelo de ejecución:

| Aspecto | VMGAS legacy | VMGAS2 |
|---|---|---|
| Backend principal | Google Apps Script (`Codigo.cg`, ~6.610 líneas, 275 KB) | Sin backend para la mayoría de las operaciones; Firestore directo |
| Autenticación | Lectura de `usuarios/{usuario}` y comparación de `clave` en el navegador | `POST /api/login`; token en `tokens/{k}` |
| Datos operativos | Firestore + Google Sheets + Drive | Firestore |
| Voz | `upload_audio` en Apps Script + Drive | Igual, pero desactivada por defecto |
| Páginas | HTML con lógica inline y llamadas al Web App | HTML estático con SDK modular de Firebase |
| Configuración | `config.js` / `config2.js` con `SCRIPT_URL` | `firebaseConfig` repetido en cada HTML |
| Despliegue | Google Apps Script + hosting de archivos | Vercel (estático + `/api`) |

La decisión central fue **leer y escribir Firestore directamente desde el navegador** para los módulos nuevos, usando `writeBatch` y `runTransaction`, en lugar de crear una API intermedia para cada operación. Esto reduce latencia y permite trabajar con la cola offline de ventas, pero traslada la responsabilidad de autorización a las reglas de Firestore, que hoy no están en el repositorio.

### 1.2 Qué está terminado

- **Login y sesión:** `index.html` llama a `/api/login`; el servidor valida la clave y crea el token. `inicio.html` lee el token, la expiración y los permisos del usuario.
- **Módulos administrativos:** clientes, precios, usuarios, control de carga y control de stock ya no llaman a Apps Script.
- **Auditoría:** `treeview.html` se amplió a una vista de trazabilidad con edición, eliminación, PIN, papelera y auditoría.
- **Arqueo:** módulo nuevo, con agrupación por chofer y día, cálculo de efectivo/transferencias/gastos, cierre transaccional, doble impacto en finanzas y alarma.
- **Finanzas:** `controlfinanzas.html` fue reescrito para Firestore directo, conservando la UI, agregando normalización de datos legacy, multipago, impuesto, PDF, PIN transaccional y auditoría.
- **Ventas:** `index4.html` quedó como formulario; `app.js` contiene la lógica, la transacción de venta, la cola offline y la sincronización.

### 1.3 Qué falta

- Siete módulos legacy no existen en VMGAS2: comisiones, transferencias, remitos, flota, tablero, micaja y recepción de flotantes.
- `alarmas.html` está migrado a medias: la lista de alarmas es Firestore, pero el alta y la consulta de vencimientos siguen usando Apps Script.
- No hay pruebas end-to-end con datos reales: falta un token válido, las reglas de Firestore no se conocen y `confinanzas` está vacía.
- No hay lint, build ni tests automatizados; Node/npm no están disponibles en el PATH de esta máquina.
- La configuración de Firebase está duplicada y no hay archivo de reglas ni de entorno.

### 1.4 Evaluación de riesgo

| Riesgo | Severidad | Estado |
|---|---|---|
| Reglas de Firestore desconocidas o abiertas | Crítica | Sin resolver |
| `arqueo` y `administrativo` no validan `FINANZAS` | Alta | Detectado, sin corregir |
| PIN maestro se puede fijar si el campo está vacío | Alta | Detectado, sin corregir |
| `index4` pierde el token al recargar | Alta | Detectado, sin corregir |
| `controlfinanzas` lee toda la colección | Media | Aceptable por ahora, revisar escala |
| Impuestos y registros de arqueo no se recalculan al editar/eliminar | Media | Documentado, revisar negocio |
| Enlaces a módulos inexistentes | Media | Detectado |
| Apps Script residual en alarmas y audio | Media | Parcial |
| Configuración duplicada | Baja/Media | Deuda técnica |
| PWA rota por falta de `sw.js` y manifest | Baja | Detectado |

---

## 2. Ubicación, repositorios y entorno

### 2.1 Rutas locales

| Elemento | Ruta |
|---|---|
| Raíz de trabajo | `C:\Users\Alexis\Documents\Proyecto predeterminado` |
| Repositorio destino | `C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2` |
| Repositorio de referencia legacy | `C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS` |
| Informe HTML | `C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2\INFORME_VMGAS.html` |
| Informe texto | `C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2\INFORME_VMGAS.txt` |
| Documento de trabajo | `C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2\MIGRACION.md` |

### 2.2 Git

| Dato | VMGAS2 | VMGAS |
|---|---|---|
| Remoto | `https://github.com/Gacruz10/VMGAS2.git` | `https://github.com/Gacruz10/VMGAS.git` |
| Rama | `main` | `main` |
| Último commit local | `f3806d5 Add files via upload` | `f8f0d19 Add files via upload` |
| Estado | 3 archivos sin trackear | limpio |
| Archivos sin trackear | `MIGRACION.md`, `arqueo.html`, `controlfinanzas.html` | — |

**Acción inmediata:** los tres archivos sin trackear contienen el trabajo más importante de esta etapa. Si se pierde la máquina, no están en GitHub. Antes de seguir:

```bash
cd C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2
git add MIGRACION.md arqueo.html controlfinanzas.html
git commit -m "Migracion de arqueo y control de finanzas a Firestore"
git push origin main
```

No ejecuté ese commit porque el pedido era producir el informe, no publicar cambios.

### 2.3 Firebase y Vercel

- **Proyecto:** `vmgaslr`.
- **Configuración pública:** `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId` están hardcodeados en casi todos los HTML y en `app.js`.
- **SDK:** Firebase JS modular 10.8.1, importado desde `https://www.gstatic.com/firebasejs/10.8.1/...`.
- **Vercel:** `api/login.js` y `api/clientes.js` son funciones serverless ESM. `package.json` solo declara `firebase ^10.8.1`; no hay script de build.
- **Variables de entorno esperadas por `api/login.js`:** `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`.
- **No hay** `.env`, `.env.example`, `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `vercel.json` ni documentación de despliegue.

### 2.4 Limitaciones del entorno de trabajo

- Node y npm no están en el PATH. No se puede correr `npm install`, un bundler, ESLint ni tests de Node.
- No hay una sesión de Firebase Authentication; las páginas usan el token de Firestore.
- No hay un token válido disponible para probar el flujo completo.
- `confinanzas` no tiene documentos, según verificación por REST.
- Las reglas de Firestore no están en el repositorio y no se pudieron inspeccionar.

Estas limitaciones no impiden leer el código ni validar la UI con datos mock, pero sí impiden afirmar que la migración funciona end-to-end.

---

## 3. Arquitectura

### 3.1 VMGAS legacy

VMGAS es un sistema híbrido:

- **Páginas HTML** con CSS y JavaScript inline, muchas veces con la lógica de negocio en el propio HTML.
- **Google Apps Script** (`Codigo.cg`) como backend principal: recibe `GET`/`POST`, valida `k` y `api_key`, y ejecuta acciones como `listclientes`, `saveprecios`, `getpendingtrips`, `savestock`, `getfinancetree`, `saveexpense`, `savearqueo`, `guardarregistro`, `upload_audio`, etc.
- **Firestore** usado ya en algunas pantallas para tokens, usuarios, seguridad y datos operativos.
- **Google Sheets** usado por varias funciones del backend legacy, por ejemplo `guardarArqueo` escribe en las hojas `ARQUEOS`, `CONFINANZAS` y `BD1`.
- **Google Drive** para audios.

El acoplamiento era alto: el frontend conocía acciones, nombres de campos y formatos del backend; el backend conocía la estructura de las planillas. Migrar implicó reemplazar ese contrato por contratos de colecciones Firestore.

### 3.2 VMGAS2

VMGAS2 es una aplicación estática multipágina:

```text
Navegador
  |
  +-- index.html ---------> POST /api/login ---------> Firestore tokens
  |
  +-- inicio.html --------> Firestore tokens / usuarios / alarmas / seguridad
  |
  +-- modulos/*.html -----> Firestore (lectura y escritura directa)
  |     |-- clientes, precios, usuarios
  |     |-- controlcarga, controlstock, treeview
  |     |-- arqueo, controlfinanzas
  |     `-- alarmas (parcial: pagos por Apps Script)
  |
  +-- index4.html --------> app.js
        |-- Firestore movimientos / clientes / precios / configuracion
        |-- localStorage cola_ventas (offline)
        `-- Apps Script upload_audio (desactivado)
```

Cada HTML es una unidad independiente: importa Firebase, define su configuración, valida el token y renderiza su UI. No hay un bundle compartido ni un router. `style.css` se comparte solo en algunas pantallas; la mayoría tiene CSS inline.

### 3.3 Flujo de una venta (`index4.html` + `app.js`)

1. `app.js` toma `k` de la URL (`?k=...`), no de `sessionStorage`.
2. Valida el token contra `tokens/{k}` y su `expira`.
3. Carga clientes, precios y configuración; guarda un paquete offline en `localStorage`.
4. El formulario calcula totales, comisiones, envases, deudas y medios de pago.
5. Al guardar, construye un `payload` con nombres legacy: `TIPO`, `FECHA` (`dd/mm/yyyy`), `HORA`, `C$`, `N`, `E$`, `T$`, `TOTAL`, `G`, `GASTO_TOTAL`, `COMISION_TOTAL`, `ID_CLIENTE`, etc.
6. `enviarVentaFirestore` abre una transacción, usa `movimientos/{N}` como idempotencia y actualiza el cliente en la misma transacción.
7. Si no hay red, guarda el payload en `localStorage` (`cola_ventas`) y lo sincroniza al volver online.
8. Si el audio estuviera habilitado, sube el archivo a Apps Script y agrega la URL al campo `G`/`AUDIO_URL`.

### 3.4 Flujo de arqueo

1. `arqueo.html` valida `tokens/{k}`.
2. Lee `usuarios`, `ccarga` con estados `EN_RUTA`/`COMPRA_EN_RUTA` y `movimientos` por ventanas de fechas.
3. Descarta movimientos que ya tienen `ARQUEO_ID`.
4. Agrupa por `USUARIO` + `FECHA` y luego por chofer.
5. Calcula efectivo, transferencias y gastos por grupo.
6. El auditor elige días, ingresa el efectivo real, justifica diferencias y confirma.
7. Un `writeBatch` crea un documento en `arqueos` por día, actualiza cada movimiento con `ARQUEO_ID`/`ARQUEO_FECHA`/`ARQUEO_TS`, crea un ingreso en `confinanzas` con id = `idCierre` y, si corresponde, una alarma.

### 3.5 Flujo de finanzas

1. `controlfinanzas.html` valida `tokens/{k}` y el permiso `CONFINANZAS` contra `usuarios/{usuario}`.
2. Lee toda la colección `confinanzas`.
3. Normaliza documentos legacy: campos en mayúsculas, fechas `dd/mm/yyyy`, montos con signo.
4. Filtra por rango de fechas en el navegador, arma árbol rubro/subrubro y calcula dashboard.
5. Al crear, escribe el documento principal y, por cada transferencia, un egreso por impuesto Ley 25413 (0,6%).
6. Al editar o eliminar, abre una transacción: valida PIN dinámico o maestro, rota el dinámico, registra `historialPin`, `auditoria` y `alarmas`, y aplica el cambio.

### 3.6 Por qué Firestore directo

Ventajas:

- Menos latencia y menos código de backend.
- Aprovecha el SDK offline de Firestore y la cola propia de ventas.
- Permite que cada módulo sea una página autónoma, fácil de desplegar en Vercel.
- Conserva la lógica de negocio cerca de la UI, lo que facilita replicar la UX legacy.

Costos:

- La autorización real depende de reglas de Firestore, no del código del navegador.
- Cada página repite configuración, validación y utilidades.
- Las operaciones complejas (impuestos, arqueo, auditoría) requieren transacciones y un diseño cuidadoso.
- Sin Firebase Auth, no hay una identidad verificable por el servidor.

---

## 4. Inventario de archivos

### 4.1 VMGAS2

| Archivo | Tamaño | Líneas | Rol | Estado |
|---|---:|---:|---|---|
| `index.html` | 15,1 KB | 418 | Login; llama a `/api/login` | Migrado |
| `inicio.html` | 26,8 KB | 717 | Menú, permisos, alarmas, PIN | Migrado |
| `index4.html` | 20,8 KB | 258 | Formulario de venta | Migrado, delega en `app.js` |
| `administrativo.html` | 10,3 KB | 237 | Submenú de finanzas | Migrado, sin chequeo de permiso |
| `clientes.html` | 31,5 KB | 639 | ABM de clientes | Migrado |
| `precios.html` | 28,1 KB | 613 | Precios y parámetros | Migrado |
| `usuarios.html` | 25,6 KB | 629 | Usuarios y permisos | Migrado |
| `controlcarga.html` | 43,6 KB | 743 | Viajes, choferes, carga | Migrado |
| `controlstock.html` | 35,1 KB | 662 | Stock, turnos, patrimonio | Migrado |
| `treeview.html` | 56,8 KB | 1.252 | Auditoría y trazabilidad | Migrado/ampliado |
| `alarmas.html` | 25,5 KB | 576 | Alarmas y vencimientos | Parcial |
| `arqueo.html` | 39,5 KB | 1.011 | Arqueo de caja | Nuevo |
| `controlfinanzas.html` | 74,3 KB | 1.775 | Finanzas | Migrado |
| `app.js` | 72,5 KB | 1.589 | Lógica de ventas y offline | Migrado, audio legacy |
| `style.css` | 20,5 KB | 905 | Estilos compartidos | Parcial |
| `api/login.js` | 3,2 KB | 84 | Login serverless | Migrado |
| `api/clientes.js` | 1,4 KB | 38 | API de clientes | Stub/mock |
| `package.json` | 129 B | 8 | Dependencia Firebase | Mínimo |
| `MIGRACION.md` | 7,0 KB | 193 | Documento de trabajo | Sin trackear |
| `icon.png`, `icon.jpg` | — | — | Assets | — |

### 4.2 VMGAS legacy: archivos de referencia

| Archivo legacy | Tamaño | Líneas | Equivalente en VMGAS2 | Estado |
|---|---:|---:|---|---|
| `index.html` | 18,6 KB | 506 | `index.html` | Migrado |
| `inicio.html` | 26,8 KB | 714 | `inicio.html` | Migrado |
| `index4.html` | 91,3 KB | 1.906 | `index4.html` + `app.js` | Migrado/refactorizado |
| `administrativo.html` | 10,3 KB | 237 | `administrativo.html` | Migrado |
| `clientes.html` | 29,6 KB | 587 | `clientes.html` | Migrado |
| `precios.html` | 26,3 KB | 621 | `precios.html` | Migrado |
| `usuarios.html` | 24,9 KB | 610 | `usuarios.html` | Migrado |
| `controlcarga.html` | 43,6 KB | 805 | `controlcarga.html` | Migrado |
| `controlstock.html` | 39,4 KB | 871 | `controlstock.html` | Migrado |
| `treeview.html` | 42,7 KB | 696 | `treeview.html` | Migrado/ampliado |
| `alarmas.html` | 25,4 KB | 563 | `alarmas.html` | Parcial |
| `arqueo.html` | 29,4 KB | 653 | `arqueo.html` | Reemplazado |
| `controlfinanzas.html` | 55,2 KB | 938 | `controlfinanzas.html` | Reemplazado |
| `controlcomisiones.html` | 23,3 KB | 488 | — | Pendiente |
| `controltransferencias.html` | 35,5 KB | 766 | — | Pendiente |
| `controlremitos.html` | 38,0 KB | 694 | — | Pendiente |
| `flota.html` | 20,7 KB | 349 | — | Pendiente |
| `tablero.html` | 55,7 KB | 1.159 | — | Pendiente |
| `micaja.html` | 15,2 KB | 363 | — | Pendiente |
| `index_recepcion.html` | 15,7 KB | 320 | — | Pendiente |
| `Codigo.cg` | 274,9 KB | ~6.610 | — | Referencia backend |
| `app.js` | 65,7 KB | 1.427 | `app.js` | Base refactorizada |
| `config.js`, `config2.js` | — | — | — | Reemplazados por config inline |
| `sessionManager.js` | 4,2 KB | 110 | `inicio.html` inline | Reemplazado |
| `sw.js` | 1,3 KB | — | — | No migrado |

### 4.3 Archivos referenciados que no existen

- `sw.js` y `/site.webmanifest`: `index.html` los registra, pero no están en VMGAS2. En pruebas locales aparece 404; no impide la carga.
- `controlremitos.html`, `controlcomisiones.html`, `controltransferencias.html`: enlazados desde `administrativo.html`, inexistentes.
- `tablero.html`, `micaja.html`, `index_recepcion.html`: enlazados desde `inicio.html`, inexistentes.
- `flota.html`: existe solo en legacy; no hay tile ni enlace en VMGAS2.

---

## 5. Estado de migración por módulo

### 5.1 `index.html` — Login

**Qué hace:** recibe usuario y contraseña, llama a `POST /api/login`, guarda `vm_token`, `vm_usuario` y `vm_perms` en `sessionStorage`, y redirige a `inicio.html?k=...`.

**Qué cambió:**

- La validación de la clave ya no se hace en el navegador leyendo `usuarios/{usuario}.clave`; ahora la hace `api/login.js`.
- El servidor crea el token en `tokens` con `usuario`, `nombre_mostrar`, `creado` y `expira` (4 horas).
- El servidor devuelve los permisos mapeados; el frontend los guarda, aunque `inicio.html` los vuelve a leer de `usuarios`.
- Se eliminó la configuración de Firebase del HTML de login.

**Puntos a revisar:**

- `api/login.js` compara contraseñas en texto plano (`String(userData.clave) === String(password)`). No hay hash ni rate limiting.
- El servidor usa el SDK cliente de Firebase, no Admin SDK; si las reglas de `tokens` no permiten `addDoc` sin autenticación, el login falla.
- No hay logout del lado servidor: el token queda en Firestore hasta expirar.
- Los permisos devueltos por `/api/login` no se usan como fuente de verdad en todos los módulos.

### 5.2 `inicio.html` — Menú principal

**Qué hace:** valida el token, lee `usuarios/{usuario}`, muestra tiles según permisos, cuenta alarmas pendientes y muestra el PIN dinámico si el usuario tiene `PIN_DINAMICO`.

**Qué cambió:**

- El conteo de alarmas pasó de `API_GOOGLE?action=alarmascount` a `getCountFromServer` sobre `alarmas` con `pendiente == true`.
- Se mantiene la lectura de permisos desde el documento del usuario.
- `SessionManager` está embebido en el HTML (ya no es `sessionManager.js`).
- Se conservan los tiles legacy, incluidos los de módulos que todavía no existen.

**Puntos a revisar:**

- `tileFormulario` y `tileMiCaja` se muestran con `p.formulario !== false`; si el campo no existe, se muestran por defecto. Esto puede dar acceso visual a usuarios sin permiso.
- `tileTreeView` se muestra con `p.gastos`, no con un permiso específico de auditoría.
- Los tiles de tablero, micaja, recepción y los enlaces de administrativo llevan a páginas inexistentes.
- El PIN dinámico se muestra en pantalla si el usuario tiene `PIN_DINAMICO`; es una decisión de diseño, pero conviene revisar si el PIN debe ser visible para cualquiera con ese permiso.

### 5.3 `administrativo.html` — Submenú de finanzas

**Qué hace:** valida el token y arma los enlaces a arqueo, remitos, comisiones y transferencias.

**Qué cambió:**

- Se mantiene la estructura legacy; se agregó el enlace a `arqueo.html`.
- Sigue leyendo solo `tokens/{k}`; no valida `FINANZAS`.

**Puntos a revisar:**

- Un usuario con token válido pero sin `FINANZAS` puede entrar por URL directa y ver el submenú.
- Tres de los cuatro enlaces apuntan a archivos inexistentes.
- No hay manejo de error visible si el token expira; redirige a login.

### 5.4 `clientes.html` — Clientes

**Qué hace:** carga clientes desde Firestore, permite buscar, crear, editar y guardar en lote; usa `configuracion/listas` para zonas y categorías; guarda un cache en `localStorage`.

**Qué cambió:**

- Se reemplazaron `getoptions`, `listclientes` y `saveclientes` de Apps Script por `getDoc(configuracion/listas)`, `getDocs(clientes)` y un `writeBatch`.
- Se agregó el mecanismo “chismoso” para detectar cambios y evitar escribir tarjetas no modificadas.
- Se conservan campos legacy: `nombre`, `zona`, `categoria`, `plata`, `env10`, `env15`, `env45`, `envases`, acuerdos, etc.

**Puntos a revisar:**

- No hay chequeo de permiso `CLIENTES`; solo token.
- El guardado en lote no es transaccional: si falla una escritura, el batch es atómico, pero la comparación con el estado original puede quedar desfasada.
- El cache local puede mostrar datos viejos si no se recarga.
- Los acuerdos y precios especiales tienen lógica de vigencia; validar con datos reales.

### 5.5 `precios.html` — Precios y parámetros

**Qué hace:** lee `precios` y `configuracion/parametros`, renderiza categorías y rangos, permite altas y guarda cambios en lote.

**Qué cambió:**

- Se reemplazaron `getoptions`, `gettimestamps`, `listprecios`, `saveprecios` y `marcarupdate` por Firestore directo.
- Se conserva el esquema `categoria`, `tipo`, `precio`.
- Se agregó el chequeo de permiso `precios` desde `sessionStorage` (`vm_perms`).

**Puntos a revisar:**

- El chequeo de permiso es de UI y se puede manipular desde el navegador.
- Los rangos de comisión se guardan en `configuracion/parametros`; validar la forma exacta del documento.
- No hay validación de que `categoria`/`tipo` sean únicos antes de escribir; el ID compuesto ayuda, pero conviene revisar.

### 5.6 `usuarios.html` — Usuarios y permisos

**Qué hace:** lista hasta 50 usuarios, permite crear, renombrar, eliminar y cambiar switches de permisos; guarda en lote.

**Qué cambió:**

- Se mantiene Firestore directo, pero se reescribió el guardado con `writeBatch`.
- Se agregó el chequeo de permiso `usuarios` desde `sessionStorage`.
- Se conservan los campos de permiso: `FORMULARIO`, `CLIENTES`, `PRECIOS`, `USUARIOS`, `ALARMAS`, `TABLERO`, `STOCK`, `CARGA`, `FINANZAS`, `CONFINANZAS`, `GASTOS`, `PIN_DINAMICO`, `FLOTANTES`.

**Puntos a revisar:**

- El chequeo de permiso es de UI; un usuario puede modificar `sessionStorage`.
- Renombrar un usuario borra el documento viejo y crea uno nuevo; si el usuario tiene tokens o referencias por ID, pueden quedar huérfanas.
- No hay validación de clave ni de formato de usuario más allá de minúsculas y espacios.
- El límite de 50 usuarios es una decisión de UI, no de Firestore.

### 5.7 `controlcarga.html` — Control de carga

**Qué hace:** gestiona viajes y choferes, muestra viajes en ruta, calcula carga ideal, permite carga retroactiva, cierra viajes y escribe `ccarga`/`turnos`.

**Qué cambió:**

- Se reemplazaron `listusuarios`, `getdrivers`, `getpendingtrips` y `savetransporte` por consultas directas a `usuarios`, `ccarga`, `turnos` y `movimientos`.
- El guardado usa `writeBatch` y actualiza el viaje existente o crea uno nuevo.
- Se conservan los estados `EN_RUTA`, `COMPRA_EN_RUTA`, etc.
- La asociación de ventas al viaje se hace por usuario y ventana horaria, porque `movimientos` no guarda `ID_VIAJE`.

**Puntos a revisar:**

- No hay chequeo de permiso `CARGA`; solo token.
- La asignación por ventana horaria es una aproximación; si hay ventas superpuestas o relojes desfasados, puede atribuir mal.
- Validar la regla de stock: salen llenos, vuelven vacíos, más envases devueltos por deuda.
- Revisar el manejo de viajes sin turno abierto (modo emergencia).

### 5.8 `controlstock.html` — Stock

**Qué hace:** muestra stock físico, patrimonio, stock en calle y plataforma; abre/cierra turnos; permite modificar patrimonio con PIN; genera alarmas por diferencias.

**Qué cambió:**

- Se reemplazaron `getstockstatus`, `savestock` y `getcauciones` por Firestore directo.
- Se reimplementó el cálculo teórico con `movimientos`, `ccarga`, `turnos` y `patrimonio/totales`.
- El PIN se valida contra `seguridad/pin`; el dinámico se rota y se registra en `historialPin`.
- Se agregaron alarmas `STOCK_DESCUADRE` y `STOCK_DESCUADRE_APERTURA`.

**Puntos a revisar:**

- La validación del PIN y la rotación se hacen en un `writeBatch`, no en una transacción; dos pestañas podrían reutilizar el mismo PIN dinámico.
- No hay chequeo de permiso `STOCK`.
- El cálculo teórico depende de la ventana de tiempo y de la asociación de ventas a viajes; validar con datos reales.
- No se puede cerrar el turno si hay camiones en ruta; correcto por negocio, pero probar el mensaje.

### 5.9 `treeview.html` — Auditoría y trazabilidad

**Qué hace:** une ventas, viajes, turnos y stock en una vista jerárquica; permite filtrar, editar celdas de una planilla, editar/eliminar movimientos con PIN, enviar a papelera y registrar auditoría.

**Qué cambió:**

- Creció de 696 a 1.252 líneas.
- Se agregó la vista “Pro” con filtros, agrupación por turno/día/chofer, cálculos de stock y caja.
- Se agregó edición inline con motivo y PIN, eliminación con papelera y auditoría.
- Se mantiene la lectura de `movimientos` por fechas en bloques de 30.
- Se agregó configuración Firebase inline, sin variable `firebaseConfig`.

**Puntos a revisar:**

- No hay chequeo de permiso; el tile se muestra con `GASTOS`, pero la URL se puede abrir con cualquier token.
- La edición inline no recalcula saldos de clientes; el propio módulo lo advierte.
- La validación de PIN y la escritura no están en una transacción; el PIN dinámico podría reutilizarse.
- Revisar que la papelera y la auditoría se escriban siempre, incluso si falla una parte.

### 5.10 `alarmas.html` — Alarmas y vencimientos

**Qué hace:** muestra las últimas 50 alarmas, permite marcarlas como resueltas y agenda vencimientos de pagos.

**Qué cambió:**

- La lista de alarmas ahora se lee de Firestore (`alarmas`, orden por `fecha_hora`, límite 50).
- El marcado de alarmas se hace con `updateDoc` sobre `alarmas/{id}`.
- El alta de vencimientos (`add_pago`) y la consulta de próximos pagos (`get_proximos_pagos`) siguen usando Apps Script.

**Puntos a revisar:**

- Es el módulo más “híbrido” que queda: la UI es Firestore, pero dos operaciones críticas dependen del Web App legacy.
- No hay chequeo de permiso `ALARMAS`.
- Si Apps Script deja de estar disponible, se pierden el alta y la consulta de vencimientos.
- Validar el formato de `fecha_hora` y el orden de las alarmas.

### 5.11 `index4.html` + `app.js` — Ventas

**Qué hace:** formulario de registro de venta, cobros, gastos, envases, deudas, comisiones, GPS, audio y guardado offline.

**Qué cambió:**

- `index4.html` pasó de 1.906 líneas a 258; la lógica se movió a `app.js` (1.589 líneas).
- Se reemplazó `guardarregistro` de Apps Script por una transacción Firestore (`enviarVentaFirestore`).
- Se agregó cola offline en `localStorage` (`cola_ventas`), lock de sincronización y reintentos.
- Se conserva el payload legacy y el ID de movimiento `N` (`V-...`) como ID del documento.
- La subida de audio sigue usando Apps Script, pero `AUDIO_HABILITADO = false`.

**Puntos a revisar:**

- `app.js` toma `k` solo de la URL y luego borra el query con `history.replaceState`; al recargar, no hay `k` y redirige a login. Debería leer `sessionStorage.vm_token` como el resto de las páginas.
- La cola offline no está cifrada; contiene datos de clientes y montos en `localStorage`.
- La sincronización automática puede competir entre pestañas; hay un lock, pero conviene probarlo.
- La transacción actualiza el cliente; validar que no duplique movimientos ni deudas si se reintenta.
- El audio sigue dependiendo de Apps Script y de Drive.

### 5.12 `arqueo.html` — Arqueo de caja

Módulo nuevo. Se detalla en el capítulo 6.

### 5.13 `controlfinanzas.html` — Finanzas

Módulo migrado. Se detalla en el capítulo 7.

---

## 6. Arqueo de caja (módulo nuevo)

### 6.1 Objetivo y UX

`arqueo.html` permite cerrar la caja de un chofer. El flujo visible es:

1. Elegir el período (por ejemplo, últimos 30 días).
2. Elegir un chofer con movimientos pendientes.
3. Ver los días con movimientos y seleccionar cuáles cerrar.
4. Ver el resumen del sistema: efectivo, transferencias, gastos y total esperado.
5. Ingresar el efectivo real entregado.
6. Ver la diferencia y, si supera la tolerancia, justificarla.
7. Confirmar el cierre.

La UI conserva el lenguaje visual de VMGAS: tarjetas, monitor de sistema, alerta de chofer en ruta, tema claro/oscuro, bloqueo Patovica y timeout de sesión.

### 6.2 Cómo se agrupan los movimientos

La decisión clave: **agrupar por `USUARIO` + `FECHA`, no por viaje**.

Motivo: `movimientos` no guarda `ID_VIAJE`; el legacy agrupaba por viaje (`ID_VIAJE`) porque el backend podía cruzar la planilla `BD1`. En VMGAS2, para no inventar una asociación, se agrupa por chofer y día. `ccarga` se usa solo para detectar si el chofer tiene un viaje abierto (`EN_RUTA`/`COMPRA_EN_RUTA`) y mostrar la alerta.

Consecuencias:

- Un cierre puede incluir varios días y varios movimientos.
- Se crea un documento en `arqueos` por cada día seleccionado, todos con el mismo `idCierre`.
- Los movimientos incluidos se marcan con `ARQUEO_ID`, `ARQUEO_FECHA` y `ARQUEO_TS`.
- Se pierde la trazabilidad por viaje; si se necesita, hay que agregar `ID_VIAJE` a `movimientos` o derivarlo de `ccarga` con una regla de negocio explícita.

### 6.3 Cálculos

Para cada movimiento:

```text
Si TIPO contiene GASTO o EGRESO:
  gastos = |GASTO_TOTAL| o |TOTAL| si GASTO_TOTAL no existe
  efectivo = E$ si es > 0
  transferencias = T$ si es > 0
Si es venta/cobro:
  efectivo = E$
  transferencias = T$
  si ambos son 0 y TOTAL > 0, efectivo = TOTAL (tolerancia legacy)
  si GASTO_TOTAL > 0, se suma a gastos
```

Para el grupo:

```text
sisEfectivo = suma de efectivo
sisTransf   = suma de transferencias
sisGastos   = suma de gastos
sisTotal    = sisEfectivo - sisGastos
diferencia  = realEfectivo - sisTotal
```

Tolerancia: `|diferencia| <= 50` se considera caja balanceada. Si `|diferencia| > 50`, se exige una justificación de al menos 5 caracteres y se genera una alarma `FALTANTE_CAJA` o `SOBRANTE_CAJA`.

### 6.4 Reparto del efectivo real entre días

Si el auditor cierra varios días juntos, el efectivo real se reparte así:

- Los primeros días reciben el teórico exacto (`efectivo - gastos`).
- El último día recibe el remanente.
- La diferencia total se imputa al último día.

Esto conserva el total y permite que un cierre multi-día tenga una sola diferencia visible, aunque en los documentos `arqueos` las diferencias por día puedan no ser cero. Es una decisión de negocio que conviene documentar y probar con datos reales.

### 6.5 Contrato de `arqueos`

```js
{
  idCierre: "ARQ-20261026-A1B2",
  fecha: "26/10/2026",          // dd/mm/yyyy
  hora: "18:30:00",
  chofer: "JUAN PEREZ",
  choferUsuario: "jperez",
  auditor: "admin",

  sisEfectivo: 145000,
  sisTransf: 18500,
  sisGastos: 5000,
  sisTotal: 140000,             // efectivo esperado

  realEfectivo: 120000,
  realTransf: 18500,
  diferencia: -20000,

  observaciones: "Faltante informado...",
  cantidadMovimientos: 12,
  movimientos: ["docId1", "docId2"],
  gastosDetalle: [{ motivo: "Combustible", monto: 5000 }],

  origen: "ARQUEO",
  creado: <serverTimestamp>,
  timestampMs: 179...
}
```

### 6.6 Doble impacto en `confinanzas`

Por cada cierre se crea **un** documento en `confinanzas` con id = `idCierre`:

```js
{
  id: "ARQ-20261026-A1B2",
  idCierre: "ARQ-20261026-A1B2",
  fecha: "2026-10-26",          // YYYY-MM-DD
  hora: "18:30:00",
  rubro: "GAS",
  subrubro: "ARQUEO DE VENTA",
  detalle: "Arqueo consolidado ...",
  monto: 120000,                 // efectivo real, absoluto
  chofer: "JUAN PEREZ",
  usuario: "admin",
  tipo: "INGRESO",
  origen: "ARQUEO",
  referencia: "ARQ-20261026-A1B2",
  timestamp: <serverTimestamp>,
  timestampMs: 179...
}
```

Usar el `idCierre` como ID del documento permite que un reintento no duplique el ingreso. El `writeBatch` es atómico: si falla una parte, no se guarda nada.

**Punto de negocio a confirmar:** el documento de `confinanzas` registra solo el efectivo real (`monto: realTotal`). Las transferencias se guardan en `arqueos.sisTransf` y se mencionan en el detalle, pero no se registran como ingreso en `confinanzas`. El legacy hacía lo mismo y dejaba la conciliación pendiente. Si las transferencias deben impactar en finanzas, hay que agregar un registro separado o un campo explícito.

### 6.7 Alarma por diferencia

Si `|diferencia| > 50`, se agrega en el mismo batch:

```js
{
  tipo: "FALTANTE_CAJA" | "SOBRANTE_CAJA",
  descripcion: "Arqueo ARQ-... Chofer: ... Diferencia: ... Obs: ...",
  usuario: "admin",
  pendiente: true,
  fecha_hora: <serverTimestamp>
}
```

### 6.8 Validaciones y límites

- `MAX_OPERACIONES_BATCH = 450`; Firestore permite 500 escrituras por batch.
- Si hay demasiados movimientos, la UI pide seleccionar menos días.
- Requiere conexión: no hay cierre offline.
- No permite efectivo real negativo.
- Exige justificación si la diferencia supera 50.
- Bloquea la interfaz entre las 23:45 y las 00:05 (Patovica), igual que el legacy.

### 6.9 Diferencias con el legacy

| Aspecto | Legacy | VMGAS2 |
|---|---|---|
| Agrupación | Por viaje (`ID_VIAJE`) | Por chofer + día |
| Persistencia | Google Sheets (`ARQUEOS`, `CONFINANZAS`, `BD1`) | Firestore (`arqueos`, `confinanzas`, `movimientos`) |
| Marca de arqueado | Columna `ARQUEO_ID` en `BD1` | Campos `ARQUEO_ID`, `ARQUEO_FECHA`, `ARQUEO_TS` en cada movimiento |
| IDs | UUID corto | `ARQ-YYYYMMDD-XXXX` |
| Alarma | Una por viaje con diferencia | Una por cierre con diferencia total |
| Transferencias | Pendientes de conciliar | Se guardan en `arqueos`, no en `confinanzas` |
| Reintento | Podía duplicar filas | ID de `confinanzas` = `idCierre`, batch atómico |

### 6.10 Checklist específico de arqueo

- [ ] Verificar que un usuario sin `FINANZAS` no pueda entrar por URL directa.
- [ ] Probar un chofer con un solo día y con varios días.
- [ ] Probar diferencia 0, diferencia <= 50 y diferencia > 50.
- [ ] Verificar que la observación sea obligatoria solo cuando corresponde.
- [ ] Confirmar que se crea un documento `arqueos` por día y que todos comparten `idCierre`.
- [ ] Confirmar que cada movimiento incluido queda con `ARQUEO_ID`.
- [ ] Confirmar que el documento `confinanzas/{idCierre}` se crea una sola vez.
- [ ] Confirmar que las transferencias no se pierden y definir si deben impactar en finanzas.
- [ ] Repetir el cierre y verificar que no haya movimientos pendientes duplicados.
- [ ] Probar el límite de 450 operaciones.
- [ ] Revisar el reparto del efectivo real en cierres multi-día.

---

## 7. Control de finanzas

### 7.1 Objetivo y UX

`controlfinanzas.html` es el tablero financiero. Permite:

- Ver ingresos, egresos, balance neto y margen operativo.
- Filtrar por rango de fechas.
- Navegar por rubro (L1), subrubro (L2) y detalle (ALL).
- Seleccionar ítems y ver totales de la selección.
- Crear ingresos y egresos.
- Cargar medios de pago múltiples: efectivo, depósitos y transferencias.
- Editar y eliminar con PIN.
- Exportar a PDF jerárquico o simplificado.
- Cambiar el PIN maestro.

### 7.2 Carga y normalización

`cargarDatos()` hace `getDocs(collection(db, 'confinanzas'))` y normaliza cada documento:

- Acepta campos en minúsculas y mayúsculas: `fecha`/`FECHA`, `rubro`/`RUBRO`, `subrubro`/`SUBRUBRO`, `detalle`/`DETALLE`, `monto`/`MONTO`, `tipo`/`TIPO`.
- Acepta fechas `YYYY-MM-DD`, `dd/mm/yyyy`, `Date`, `Timestamp` y `timestampMs`.
- Si `tipo` es `EGRESO`, o si no hay tipo y el monto es negativo, el monto normalizado es negativo.
- Si no hay fecha válida, el documento se descarta.

Esto permite convivir con datos legacy, pero también significa que un documento con fecha mal cargada desaparece del tablero sin aviso. Conviene agregar un contador de descartados.

### 7.3 Árbol y dashboard

- `construirArbol(rows)` agrupa por rubro y subrubro, sumando montos.
- `resumir(rows)` separa ingresos (`monto >= 0`) y egresos (`monto < 0`).
- `updateDashboardValues` muestra ingresos, egresos, balance y margen.
- El árbol permite seleccionar rubros, subrubros o ítems; la selección alimenta los totales y la exportación PDF.
- `construirOpciones(allRows)` arma los datalists de rubro/subrubro con todos los datos, no solo el rango filtrado.

### 7.4 Alta de un registro

El modal permite:

- Fecha.
- Tipo `INGRESO`/`EGRESO`.
- Rubro, subrubro y detalle.
- Monto.
- Efectivo.
- Depósitos con referencia.
- Transferencias con referencia.

Validaciones:

- Fecha, rubro, subrubro y detalle obligatorios.
- Monto mayor a cero.
- Al menos un medio de pago.
- La suma de medios de pago debe coincidir con el monto (tolerancia 0,01).
- Límite de 450 operaciones por batch.

Al guardar:

```js
batch.set(mainRef, {
  id: mainRef.id,
  fecha: "YYYY-MM-DD",
  rubro,
  subrubro,
  detalle: detalleConPagos(detalleBase, pagos),
  monto: round2(monto),
  usuario: usuarioActivo,
  tipo: "INGRESO" | "EGRESO",
  origen: "MANUAL",
  pagos: { efectivo, depositos, transferencias },
  timestamp: serverTimestamp(),
  timestampMs: Date.now()
});
```

### 7.5 Impuesto Ley 25413

Por cada transferencia se agrega un egreso:

```js
{
  fecha,
  rubro: "CUENTA BANCARIA",
  subrubro: "IMPUESTO LEY 25413",
  detalle: "... | LEY 25413 (0.6% de $...) | Op: ...",
  monto: round2(montoTransferencia * 0.006),
  usuario,
  tipo: "EGRESO",
  origen: "IMPUESTO",
  referencia: mainRef.id,
  timestamp: serverTimestamp(),
  timestampMs: ahora
}
```

El impuesto se calcula solo sobre transferencias, no sobre depósitos. Hay que confirmar si esa es la regla de negocio.

### 7.6 Edición y eliminación con PIN

El flujo es transaccional:

1. Se lee `seguridad/pin`.
2. Si el PIN coincide con `dinamico`, se rota a un nuevo PIN de 4 caracteres.
3. Si coincide con `maestro`, no se rota.
4. Se registra en `historialPin`.
5. Si es eliminación, se borra el documento, se guarda el anterior en `auditoria` y se crea una alarma `ELIMINACIÓN`.
6. Si es edición, se actualiza el documento, se guarda `antes`/`despues` en `auditoria` y se crea una alarma `MODIFICACIÓN`.

Todo ocurre dentro de `runTransaction`, de modo que si una escritura falla, el PIN dinámico no se consume. Es el patrón correcto y debería replicarse en `controlstock` y `treeview`.

### 7.7 Advertencia para registros de arqueo

`esDeArqueo(raw)` detecta `origen`/`ORIGEN` igual a `ARQUEO`.

- Al editar, muestra: “Registro generado por un arqueo. Si lo modificás, el arqueo no se actualiza.”
- Al eliminar, pide confirmación: “Este registro fue generado por un arqueo. Si lo eliminás, el arqueo quedará sin su ingreso en finanzas.”

La advertencia es correcta, pero la edición/eliminación sigue permitida. Si se elimina el ingreso de arqueo, el documento `arqueos` queda inconsistente. Hay que decidir si se bloquea o si se permite con una conciliación posterior.

### 7.8 Exportación PDF

- Usa jsPDF y jsPDF-AutoTable desde CDN.
- Genera dos modos: jerárquico y simplificado.
- Incluye fecha de generación, agrupaciones y pie de página.
- Si el CDN no está disponible, muestra un toast de error.

Para uso offline o en redes restringidas, conviene empaquetar las librerías o generar el PDF en el servidor.

### 7.9 Contrato de `confinanzas`

Documento manual:

```js
{
  id: "<docId>",
  fecha: "2026-10-26",
  rubro: "OPERATIVO",
  subrubro: "COMBUSTIBLE",
  detalle: "Nafta camión | PAGOS: Efvo: $15.000,00 | Transf: $3.000,00 (Op:9988)",
  monto: 18000,
  usuario: "admin",
  tipo: "EGRESO",
  origen: "MANUAL",
  pagos: {
    efectivo: 15000,
    depositos: [{ monto: 0, ref: "" }],
    transferencias: [{ monto: 3000, ref: "9988" }]
  },
  timestamp: <serverTimestamp>,
  timestampMs: 179...
}
```

Documento de arqueo: ver capítulo 6.6. Documento de impuesto: ver capítulo 7.5.

### 7.10 Checklist específico de finanzas

- [ ] Confirmar que `confinanzas` tenga datos reales o cargar un set de prueba.
- [ ] Probar lectura de documentos legacy con campos en mayúsculas y fechas `dd/mm/yyyy`.
- [ ] Probar alta de ingreso y egreso con efectivo, depósito y transferencia.
- [ ] Verificar el impuesto 0,6% por cada transferencia.
- [ ] Verificar que el total de medios de pago coincida con el monto.
- [ ] Probar edición con PIN dinámico y verificar la rotación.
- [ ] Probar edición con PIN maestro y verificar que no rota.
- [ ] Verificar `historialPin`, `auditoria` y `alarmas`.
- [ ] Probar eliminación y confirmar que el documento anterior queda en auditoría.
- [ ] Revisar qué pasa con el impuesto asociado al editar/eliminar la transferencia.
- [ ] Probar exportación PDF con y sin CDN.
- [ ] Revisar el rendimiento con una colección grande.

---

## 8. Modelo de datos y contratos

### 8.1 Colecciones

| Colección | Uso | Campos clave |
|---|---|---|
| `usuarios` | Usuarios y permisos | doc id = usuario; `nombre_mostrar`, `clave`, `FORMULARIO`, `CLIENTES`, `PRECIOS`, `USUARIOS`, `ALARMAS`, `TABLERO`, `STOCK`, `CARGA`, `FINANZAS`, `CONFINANZAS`, `GASTOS`, `PIN_DINAMICO`, `FLOTANTES` |
| `tokens` | Sesiones | `usuario`, `nombre_mostrar`, `creado`, `expira` |
| `clientes` | Maestro de clientes | `nombre`, `zona`, `categoria`, `plata`, `env10`, `env15`, `env45`, `envases`, acuerdos |
| `precios` | Lista de precios | `categoria`, `tipo`, `precio` |
| `configuracion` | Listas y parámetros | `listas` (zonas/categorías), `parametros` (rangos/comisiones) |
| `movimientos` | Operaciones de campo | `USUARIO`, `TIPO`, `FECHA`, `HORA`, `E$`, `T$`, `TOTAL`, `G`, `GASTO_TOTAL`, `COMISION_TOTAL`, `ID_CLIENTE`, `N`, `ARQUEO_ID` |
| `ccarga` | Viajes / control de carga | `idViaje`, `chofer`, `estado`, `tipoViaje`, `timestampMs` |
| `turnos` | Apertura/cierre de stock | `estado`, `timestampAperturaMs`, `timestampCierreMs` |
| `patrimonio/totales` | Stock global | `env10`, `env15`, `env45` |
| `seguridad/pin` | PIN dinámico y maestro | `dinamico`, `maestro`, `version_datos`, `actualizadoPor`, `actualizadoTs` |
| `historialPin` | Historial de PIN | `fecha_hora`, `usuario`, `accion`, `tipo` |
| `alarmas` | Alertas del sistema | `tipo`, `descripcion`, `usuario`, `pendiente`, `fecha_hora` |
| `auditoria` | Trazabilidad | `tipo`, `finId`/`movId`, `usuario`, `pinTipo`, `antes`, `despues`, `fecha_hora` |
| `papelera_movimientos` | Movimientos eliminados | documento original + `_eliminado` |
| `arqueos` | Cierres de caja | ver capítulo 6.5 |
| `confinanzas` | Movimientos financieros | ver capítulos 6.6 y 7.9 |

### 8.2 Convenciones que no se deben romper

- `movimientos.FECHA` se guarda como `dd/mm/yyyy`; se usa en consultas por `in` y en agrupaciones.
- `confinanzas.fecha` se guarda como `YYYY-MM-DD` en documentos nuevos; la UI tolera `dd/mm/yyyy` en documentos viejos.
- Los importes son números, no strings con formato.
- Los nombres de campos de `movimientos` se conservan en mayúsculas y con símbolos (`E$`, `T$`).
- El ID del documento de venta es `N` (`V-...`), lo que da idempotencia.
- Los textos que se renderizan con `innerHTML` deben escaparse; `arqueo` y `controlfinanzas` ya tienen helpers `esc`/`plain`/`escAttr`.
- Los documentos de `arqueos` usan `fecha` `dd/mm/yyyy` y `confinanzas` usa `YYYY-MM-DD`; no unificar sin migrar datos.

### 8.3 Ejemplo de movimiento de venta

```js
{
  TIPO: "VENTA",
  FECHA: "26/10/2026",
  HORA: "18:30:00",
  N: "V-20261026183000ABC",
  C: "CLIENTE",
  "E$": 15000,
  "T$": 3000,
  TOTAL: 18000,
  G: "",
  GASTO_TOTAL: 0,
  COMISION_TOTAL: 450,
  ID_CLIENTE: "abc123",
  USUARIO: "jperez",
  ARQUEO_ID: "ARQ-20261026-A1B2",
  ARQUEO_FECHA: "26/10/2026",
  ARQUEO_TS: 179...
}
```

### 8.4 Índices y consultas

Consultas actuales:

- `movimientos` por `FECHA` en bloques de 30 (`in`), en arqueo y treeview.
- `ccarga` por `estado` en `['EN_RUTA', 'COMPRA_EN_RUTA']`.
- `turnos` por `timestampAperturaMs` con `orderBy` y `limit`.
- `turnos` por `estado == 'ABIERTO'`.
- `alarmas` por `pendiente == true` para el contador.
- `alarmas` con `orderBy('fecha_hora', 'desc')`, `limit(50)`.
- `confinanzas`: lectura completa.

No se detectaron consultas compuestas que exijan un índice compuesto, pero conviene verificar en la consola de Firebase al ejecutar con datos reales. Si se agregan filtros por rango y orden, aparecerán índices.

### 8.5 Límites

- Firestore permite 500 escrituras por batch; el código usa 450.
- El operador `in` admite 30 valores; arqueo y treeview ya parten las fechas en bloques de 30.
- `controlfinanzas` lee toda la colección; a partir de unos miles de documentos conviene paginar o filtrar por rango con un campo indexado.
- Las transacciones tienen límites de reintentos y de tamaño; el arqueo usa batch, no transacción, porque solo necesita atomicidad.

---

## 9. Seguridad, permisos y hallazgos

### 9.1 Flujo de autenticación actual

1. `index.html` envía usuario y clave a `/api/login`.
2. `api/login.js` lee `usuarios/{username}` con el SDK cliente de Firebase.
3. Compara `String(userData.clave) === String(password)`.
4. Crea un documento en `tokens` con `addDoc`.
5. Devuelve `tokenId`, `nombre` y permisos.
6. El frontend guarda el token en `sessionStorage` y navega con `?k=tokenId`.
7. Cada página lee `tokens/{k}` y comprueba `expira`.
8. Algunas páginas leen `usuarios/{usuario}` para permisos; otras solo confían en el token.

No hay Firebase Authentication, no hay cookies de sesión, no hay firma de token y no hay validación del lado servidor en cada operación.

### 9.2 Matriz de controles por módulo

| Módulo | Valida token | Valida permiso | Fuente del permiso | Riesgo |
|---|---|---|---|---|
| `index.html` | No aplica | No aplica | `/api/login` | Credenciales en texto plano |
| `inicio.html` | Sí | Sí | `usuarios/{usuario}` | Correcto, pero UI |
| `administrativo.html` | Sí | **No** | — | Acceso directo sin `FINANZAS` |
| `arqueo.html` | Sí | **No** | — | Acceso directo sin `FINANZAS` |
| `controlfinanzas.html` | Sí | Sí | `usuarios/{usuario}.CONFINANZAS` | Correcto, pero reglas |
| `usuarios.html` | Sí | Sí | `sessionStorage.vm_perms` | Manipulable |
| `precios.html` | Sí | Sí | `sessionStorage.vm_perms` | Manipulable |
| `clientes.html` | Sí | **No** | — | Token válido basta |
| `controlcarga.html` | Sí | **No** | — | Token válido basta |
| `controlstock.html` | Sí | **No** | — | Token válido basta |
| `treeview.html` | Sí | **No** | — | Token válido basta |
| `alarmas.html` | Sí | **No** | — | Token válido basta |
| `index4.html` / `app.js` | Sí, solo URL | **No** | — | Token válido basta; recarga rompe |

### 9.3 Hallazgos

#### F-01 — Reglas de Firestore desconocidas (crítica)

**Evidencia:** no hay `firestore.rules`, `firebase.json` ni documentación de reglas en VMGAS2. Todas las páginas escriben directo desde el navegador.

**Impacto:** si las reglas son abiertas (`allow read, write: if true`), cualquier persona con la `apiKey` pública puede leer/escribir `usuarios`, `tokens`, `confinanzas`, `arqueos`, `movimientos`, `seguridad/pin`, etc. Si están cerradas, las escrituras fallarán porque no hay `request.auth`.

**Recomendación:** definir el modelo antes de seguir. Opción A: Firebase Auth con custom tokens y reglas por claims. Opción B: mover todas las escrituras a Vercel con Admin SDK y dejar el navegador solo con lecturas controladas. No seguir agregando módulos con reglas abiertas.

#### F-02 — `arqueo` y `administrativo` no validan `FINANZAS` (alta)

**Evidencia:** `arqueo.html:416-435` solo valida `tokens/{k}`; `administrativo.html:187-216` también. `inicio.html:661` oculta el tile según `FINANZAS`, pero la URL directa no pasa por el menú.

**Impacto:** cualquier usuario con un token válido puede abrir el submenú y el arqueo, y si las reglas lo permiten, escribir `arqueos`, `confinanzas`, `alarmas` y actualizar `movimientos`.

**Recomendación:** replicar el chequeo de `controlfinanzas` (`usuarios/{usuario}.FINANZAS`) en `administrativo` y `arqueo`, y aplicar la misma regla en Firestore.

#### F-03 — PIN maestro se puede fijar si está vacío (alta)

**Evidencia:** `controlfinanzas.html:1552`:

```js
if (maestro && oldPin.toLowerCase() !== maestro) {
    throw new Error('PIN actual incorrecto.');
}
```

Si `maestro` está vacío o no existe, la condición no se cumple y se acepta cualquier `oldPin`.

**Impacto:** un usuario con acceso a la página puede establecer un PIN maestro nuevo sin conocer el anterior. Además, el cambio no está en una transacción y no valida permisos.

**Recomendación:** exigir que `maestro` exista y sea válido; si no existe, permitir el bootstrap solo desde un flujo administrativo auditado. Usar transacción y validar permiso.

#### F-04 — `index4` pierde el token al recargar (alta)

**Evidencia:** `app.js:18-22` toma `k` solo de `params.get('k')`/`params.get('token')` y luego hace `history.replaceState` para borrar el query. No lee `sessionStorage.vm_token`.

**Impacto:** al recargar la página de venta, `k` queda vacío y redirige a `index.html`, perdiendo el formulario cargado y la posibilidad de reintentar.

**Recomendación:** agregar `sessionStorage.getItem('vm_token')` como fallback, como hacen las demás páginas.

#### F-05 — Permisos de UI manipulables (media/alta)

**Evidencia:** `usuarios.html:350-354` y `precios.html:374-376` leen `sessionStorage.vm_perms`. `sessionStorage` es editable por el usuario.

**Impacto:** un usuario puede habilitarse tiles o saltar el chequeo visual. No es una barrera de seguridad real.

**Recomendación:** no usar `sessionStorage` como fuente de autorización; leer `usuarios/{usuario}` y, sobre todo, aplicar reglas del lado Firestore.

#### F-06 — Login sin hash ni rate limiting (alta)

**Evidencia:** `api/login.js:40` compara `clave` en texto plano. No hay hash, bloqueo por intentos, captcha ni límite de tasa.

**Impacto:** si se filtra `usuarios`, las claves quedan expuestas; se puede hacer fuerza bruta contra `/api/login`.

**Recomendación:** migrar a Firebase Auth o hashear con bcrypt/argon2; agregar rate limiting y auditoría de intentos.

#### F-07 — Tokens en URL (media)

**Evidencia:** todas las páginas navegan con `?k=...`; algunas hacen `history.replaceState` para borrar el query, pero los enlaces internos lo vuelven a poner.

**Impacto:** el token puede quedar en historial, logs de proxy, capturas o enlaces compartidos. La expiración de 4 horas limita el daño, pero no lo elimina.

**Recomendación:** usar cookies `HttpOnly`/`SameSite` o Firebase Auth; si se mantiene el query, evitar registrarlo y no compartir URLs.

#### F-08 — `controlfinanzas` lee toda la colección (media)

**Evidencia:** `controlfinanzas.html:711` hace `getDocs(collection(db, 'confinanzas'))` sin filtro ni paginación.

**Impacto:** a medida que crece la colección, aumenta el tiempo de carga y el consumo. El filtro de fechas se hace en el navegador, no en Firestore.

**Recomendación:** agregar un campo índice (`fecha` ya existe) y consultar por rango; paginar si hace falta. Mantener la lectura completa solo como fallback.

#### F-09 — Impuestos y arqueos no se recalculan (media)

**Evidencia:** al editar o eliminar un registro manual con transferencias, `controlfinanzas` no actualiza ni elimina los documentos `origen: "IMPUESTO"` asociados. Al editar/eliminar un registro `origen: "ARQUEO"`, el módulo avisa pero no recalcula `arqueos`.

**Impacto:** los totales de finanzas pueden quedar inconsistentes con los impuestos o con el arqueo.

**Recomendación:** definir una política: bloquear la edición/eliminación de registros derivados, o recalcular en una transacción y registrar la conciliación.

#### F-10 — PIN en `controlstock` y `treeview` sin transacción (media)

**Evidencia:** `controlstock.html:529-571` valida el PIN y luego hace un batch; `treeview.html:1001-1118` valida y luego escribe. La validación y la escritura no son atómicas.

**Impacto:** dos pestañas podrían usar el mismo PIN dinámico antes de que se rote.

**Recomendación:** usar `runTransaction` como en `controlfinanzas`.

#### F-11 — Enlaces y páginas faltantes (media)

**Evidencia:** `administrativo.html:207-209` enlaza remitos, comisiones y transferencias; `inicio.html:335-365` enlaza tablero, micaja y recepción. Ninguno existe en VMGAS2.

**Impacto:** errores 404 para usuarios con permisos.

**Recomendación:** ocultar los enlaces hasta migrar las páginas o crear placeholders claros.

#### F-12 — PWA rota (baja)

**Evidencia:** `index.html:8` referencia `/site.webmanifest` y `index.html:410-412` registra `/sw.js`; ninguno existe.

**Impacto:** 404 en consola; no hay instalación ni cache offline.

**Recomendación:** agregar los archivos o quitar el registro.

#### F-13 — `api/clientes.js` es un mock (baja)

**Evidencia:** devuelve `[{id:1,nombre:"Juan"},{id:2,nombre:"Pedro"}]` y no escribe Firestore.

**Impacto:** si alguna pantalla lo usa, muestra datos falsos. `clientes.html` hoy usa Firestore directo, así que probablemente sea código muerto.

**Recomendación:** eliminar o implementar; documentar que no es la fuente de clientes.

#### F-14 — Fechas dependientes de zona horaria (baja/media)

**Evidencia:** se usa `new Date()` y `toLocaleDateString('es-AR')` en el navegador; `confinanzas` usa `fechaISO` local.

**Impacto:** cerca de medianoche, un movimiento puede caer en un día distinto según la zona del dispositivo.

**Recomendación:** fijar `America/Argentina/Buenos_Aires` en la lógica de fechas o usar un campo timestamp y derivar la fecha en un solo lugar.

### 9.4 Propuesta de reglas (conceptual)

No crear reglas copiando este bloque sin antes definir autenticación. La idea es:

```js
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function signedIn() {
      return request.auth != null;
    }
    function has(perm) {
      return signedIn() && request.auth.token[perm] == true;
    }

    match /confinanzas/{id} {
      allow read: if has('CONFINANZAS') || has('FINANZAS');
      allow write: if has('CONFINANZAS') || has('FINANZAS');
    }

    match /arqueos/{id} {
      allow read: if has('FINANZAS');
      allow write: if has('FINANZAS');
    }

    match /movimientos/{id} {
      allow read: if signedIn();
      allow create: if signedIn();
      allow update: if signedIn();
      // ideal: restringir los campos ARQUEO_* a FINANZAS
    }
  }
}
```

Para que esto funcione hace falta Firebase Auth y custom claims. Sin Auth, las reglas no pueden saber quién es el usuario; cualquier regla que dependa de `request.auth` bloqueará todo.

### 9.5 Alternativa recomendada

Si no se quiere introducir Firebase Auth ahora:

1. Mantener `/api/login` y crear una sesión firmada (cookie `HttpOnly`).
2. Mover todas las escrituras a funciones `/api` con Admin SDK.
3. Dejar el navegador solo con lecturas a través de la API o con reglas de solo lectura.
4. Validar permisos en el servidor en cada operación.

Es más trabajo inicial, pero evita depender de reglas abiertas y permite auditar mejor.

---

## 10. Cambios en HTML/JS (detalle)

### 10.1 Tabla de cambios

| Archivo | Antes | Ahora | Cambio principal |
|---|---|---|---|
| `index.html` | Login con lectura de `usuarios` y `addDoc` en el navegador | Login contra `/api/login` | La clave y el token se manejan en el servidor |
| `inicio.html` | Alarmas por Apps Script | `getCountFromServer` en Firestore | Menos dependencia del Web App |
| `index4.html` | 1.906 líneas con lógica inline | 258 líneas + `app.js` | Separación de UI y lógica |
| `app.js` | 1.427 líneas, llamadas a Apps Script | 1.589 líneas, Firestore + cola offline | Transacción idempotente y offline |
| `administrativo.html` | Submenú con enlaces legacy | Mismos enlaces + arqueo | Falta chequeo de permiso y páginas |
| `clientes.html` | `listclientes`/`saveclientes` | Firestore + batch | Migración directa |
| `precios.html` | `listprecios`/`saveprecios` | Firestore + batch | Migración directa |
| `usuarios.html` | Firestore + guardado | Firestore + batch y switches | Reescritura de guardado |
| `controlcarga.html` | `getpendingtrips`/`savetransporte` | Firestore `ccarga`/`turnos` | Migración directa |
| `controlstock.html` | `getstockstatus`/`savestock` | Firestore `turnos`/`patrimonio`/`movimientos` | Cálculo teórico reimplementado |
| `treeview.html` | 696 líneas, vista básica | 1.252 líneas, auditoría y edición | Módulo ampliado |
| `alarmas.html` | Todo Apps Script | Lista Firestore; pagos Apps Script | Migración parcial |
| `arqueo.html` | 653 líneas, API `savearqueo` | 1.011 líneas, Firestore | Módulo nuevo |
| `controlfinanzas.html` | 938 líneas, API `getfinancetree` | 1.775 líneas, Firestore | Reescritura completa |
| `style.css` | Estilos legacy | Estilos compartidos | Usado por `index4` |
| `api/login.js` | No existía | Login serverless | Nuevo |
| `api/clientes.js` | No existía | Stub | Incompleto |

### 10.2 Patrones repetidos

- **Tema:** `localStorage.vm_theme` con `light`/`dark`; cada página aplica la clase `light-mode`.
- **Loader:** overlay con spinner y texto; algunas páginas tienen modo éxito.
- **Timeout:** `TIMEOUT_SESION = 14400000` (4 horas) en varias páginas; `inicio` además tiene temporizador absoluto y “bomba de tiempo”.
- **Patovica:** bloqueo entre 23:45 y 00:05; se repite en varias páginas.
- **Validación de token:** `getDoc(doc(db,'tokens',k))` y comparación de `expira`.
- **Números:** `num()` acepta formato argentino (`$ 1.234,56`).
- **Fechas:** `parseFecha`/`normFecha` para legacy.
- **Escapado:** `esc`, `plain`, `escAttr`.
- **Batch:** `writeBatch` con límite 450.

### 10.3 Configuración duplicada

`firebaseConfig` aparece en:

- `administrativo.html`
- `alarmas.html`
- `arqueo.html`
- `clientes.html`
- `controlcarga.html`
- `controlfinanzas.html`
- `controlstock.html`
- `inicio.html`
- `precios.html`
- `usuarios.html`
- `app.js`
- `api/login.js` (por variables de entorno)

`treeview.html` usa un objeto inline sin variable `firebaseConfig`. `index.html` e `index4.html` no tienen configuración propia.

**Recomendación:** crear `firebase-config.js` que exporte `db` y `app`, e importarlo en todas las páginas. Para Vercel, usar variables de entorno en las APIs y una configuración pública separada.

### 10.4 Restos de Apps Script

| Archivo | Línea | Uso | Estado |
|---|---:|---|---|
| `app.js` | 17 | `SCRIPT_URL` | Activo solo si `AUDIO_HABILITADO` |
| `app.js` | 1482 | `fetch(SCRIPT_URL)` para audio | Desactivado por defecto |
| `alarmas.html` | 258 | `API` | Activo |
| `alarmas.html` | 501 | `add_pago` | Activo |
| `alarmas.html` | 529 | `get_proximos_pagos` | Activo |

No quedan llamadas a `google.script.run` en VMGAS2; el legacy usaba `fetch` al Web App, no `google.script.run`.

### 10.5 `index4` y `app.js` en detalle

- `index4.html` conserva el formulario, los modales, el GPS, el temporizador y los estilos.
- `app.js` contiene utilidades, carga de datos, cálculo de precios/comisiones, validación de pagos, GPS, audio y guardado.
- La venta se guarda en `movimientos/{N}` dentro de una transacción; si el documento ya existe, devuelve `DUPLICADA`.
- Si el cliente es nuevo, se crea en la misma transacción y se incrementa `seguridad/pin.version_datos`.
- Si hay pago de deuda, se actualizan `plata`, `env10`, `env15`, `env45` con `increment`.
- La cola offline usa `localStorage` y un lock `sync_lock` para evitar sincronizaciones simultáneas.
- El audio se sube a Apps Script y se agrega a `G`/`AUDIO_URL`; hoy está desactivado.

---

## 11. Pruebas y validación

### 11.1 Lo que ya se probó

- `index.html`: token inválido redirige a `index.html`; el flujo de login no se pudo probar sin `/api/login` desplegado.
- `arqueo.html`: arranque, validación de token inválido y redirección; no se probó un cierre real.
- `controlfinanzas.html`: prueba local con 9 movimientos demo; se validaron totales, árbol, selección, modales, área PIN y carga de librerías PDF; sin errores de consola.
- `confinanzas`: verificación por REST de que la colección está vacía.
- No hay prueba end-to-end con token válido, datos reales ni reglas de Firestore.

### 11.2 Matriz de pruebas recomendada

| Caso | Pasos | Resultado esperado |
|---|---|---|
| Login válido | Usuario/clave correctos | Token creado; redirección a inicio |
| Login inválido | Clave incorrecta | 401; mensaje; sin token |
| Token expirado | Abrir módulo con token vencido | Redirección a login |
| Token inexistente | `?k=inventado` | Redirección a login |
| Permisos de inicio | Usuario sin FINANZAS | No ve tile; no puede entrar por URL |
| Arqueo sin pendientes | Chofer al día | Mensaje “todo al día” |
| Arqueo un día | Cerrar un día | `arqueos` + `confinanzas` + movimientos marcados |
| Arqueo multi-día | Cerrar varios días | Un `arqueos` por día, mismo `idCierre` |
| Diferencia <= 50 | Efectivo real cercano | Caja balanceada; sin alarma |
| Diferencia > 50 | Efectivo real lejano | Justificación obligatoria; alarma |
| Reintento de arqueo | Repetir el cierre | Sin duplicados; movimientos ya marcados |
| Finanzas alta | Ingreso/egreso con multipago | Documento + impuestos |
| Finanzas edición | PIN dinámico | Cambio + rotación + auditoría |
| Finanzas eliminación | PIN maestro | Borrado + auditoría + alarma |
| Impuesto | Transferencia de 1.000 | Egreso de 6,00 |
| PDF | Exportar con CDN | Archivo PDF válido |
| Venta online | Guardar venta | Movimiento + cliente actualizado |
| Venta offline | Sin red, guardar | Cola local; sync al volver |
| Recarga index4 | Recargar con token | No debe perder sesión |
| Stock | Abrir/cerrar turno | Turno + alarmas si diferencia |
| Treeview | Editar/eliminar | PIN + auditoría + papelera |
| Alarmas | Marcar resuelta | `pendiente: false` |
| Alarmas pago | Alta vencimiento | Depende de Apps Script |

### 11.3 Validaciones de datos

En la consola de Firestore o por REST:

- `arqueos`: contar documentos por `idCierre`; verificar que `sisTotal = sisEfectivo - sisGastos`; que `diferencia = realEfectivo - sisTotal`; que `movimientos` no esté vacío.
- `movimientos`: verificar que los IDs listados en `arqueos.movimientos` tengan `ARQUEO_ID` igual al `idCierre`; que no haya movimientos marcados dos veces.
- `confinanzas`: verificar que cada `idCierre` tenga un solo documento `origen: ARQUEO`; que los impuestos tengan `referencia` al documento principal; que no haya huérfanos.
- `seguridad/pin`: verificar que `dinamico` rote después de una edición y que `maestro` no cambie.
- `historialPin`: verificar una entrada por uso.
- `auditoria`: verificar `antes`/`despues` en ediciones y el documento anterior en eliminaciones.
- `alarmas`: verificar `pendiente: true` en las nuevas.

### 11.4 Pruebas de seguridad

- [ ] Intentar leer `confinanzas` sin token.
- [ ] Intentar escribir `arqueos` con un token sin `FINANZAS`.
- [ ] Intentar abrir `arqueo.html?k=<token>` sin `FINANZAS`.
- [ ] Intentar abrir `administrativo.html?k=<token>` sin `FINANZAS`.
- [ ] Intentar cambiar el PIN maestro con un `maestro` vacío.
- [ ] Intentar reutilizar un PIN dinámico en dos pestañas.
- [ ] Verificar que `tokens` no se pueda enumerar.
- [ ] Verificar que las reglas no sean `allow read, write: if true`.
- [ ] Verificar que `api/login` no filtre si el usuario existe (hoy diferencia 404/401).
- [ ] Verificar que las claves no se devuelvan en las lecturas de `usuarios`.

### 11.5 Pruebas de navegador

- Consola sin errores.
- Sin 404 de `sw.js`/`site.webmanifest` (o registro eliminado).
- Tema claro/oscuro.
- Responsive en móvil.
- Modales y botones accesibles.
- PDF en Chrome/Edge.
- Recarga de `index4`.
- Navegación desde inicio a cada tile.

---

## 12. Deuda técnica y roadmap

### 12.1 Prioridades

| Prioridad | Tarea | Motivo | Esfuerzo |
|---|---|---|---|
| P0 | Commitear los 3 archivos sin trackear | Evitar pérdida de trabajo | Bajo |
| P0 | Definir y versionar reglas de Firestore | Seguridad | Alto |
| P0 | Validar `arqueo`/`controlfinanzas` con datos reales | Confirmar contratos | Medio |
| P0 | Agregar chequeo `FINANZAS` en `administrativo`/`arqueo` | Evitar acceso indebido | Bajo |
| P1 | Corregir token de `index4` al recargar | Bug funcional | Bajo |
| P1 | Corregir PIN maestro vacío | Seguridad | Bajo |
| P1 | Unificar PIN en transacción en stock/treeview | Seguridad | Medio |
| P1 | Resolver impuestos/arqueos al editar/eliminar | Consistencia | Medio |
| P1 | Ocultar enlaces a módulos inexistentes | UX | Bajo |
| P2 | Centralizar `firebaseConfig` | Mantenimiento | Medio |
| P2 | Paginar `confinanzas` | Escala | Medio |
| P2 | Migrar alarmas/pagos y audio | Eliminar Apps Script | Medio |
| P2 | Implementar módulos pendientes | Funcionalidad | Alto |
| P3 | PWA (`sw.js`, manifest) | Offline/instalación | Bajo |
| P3 | Eliminar `api/clientes.js` o implementarlo | Limpieza | Bajo |

### 12.2 Orden sugerido para los módulos pendientes

1. **Control de comisiones** — lectura de comisiones y pagos; depende de `movimientos` y usuarios. Buen candidato para validar el patrón de finanzas.
2. **Control de transferencias** — auditoría bancaria; requiere conciliación y estados. Útil para entender los movimientos de transferencia.
3. **Control de remitos** — compras y conciliación por lote; más complejo por estados y compras.
4. **Flota** — vehículos y services; relativamente independiente.
5. **Mi Caja** — rendición del chofer; se relaciona con arqueo y movimientos.
6. **Recepción de flotantes** — planta y envases; independiente.
7. **Tablero** — el más complejo: gráficos, cache, múltiples fuentes; dejarlo para el final.

Antes de cada módulo:

- Relevar las acciones legacy y los campos que usa.
- Definir el contrato Firestore.
- Decidir permisos y reglas.
- Implementar lectura, luego escritura.
- Probar con datos reales.
- Agregar enlaces solo cuando la página exista.

### 12.3 Módulos pendientes: detalle

| Módulo | Legacy | Acciones principales | Qué falta definir |
|---|---|---|---|
| Comisiones | `controlcomisiones.html` (488 líneas) | `getcomisiones_choferes`, `getcomisiones_detalle`, `savecomisiones` | Colección de pagos, estados, relación con `movimientos.COMISION_TOTAL` |
| Transferencias | `controltransferencias.html` (766 líneas) | `gettransferencias`, `verifytransferenciabatch`, `ajustartransferencia` | Colección/estado de transferencias, conciliación, auditoría |
| Remitos | `controlremitos.html` (694 líneas) | `getcomprasauditar`, `conciliarlotcompras` | Compras, lotes, estados, stock |
| Flota | `flota.html` (349 líneas) | `getflota`, `getflotadetalle`, `getlogservices`, `saveservice` | Vehículos, services, logs |
| Tablero | `tablero.html` (1.159 líneas) | `gettablerodata`, `gettimestamps` | Métricas, cache, gráficos, fuentes |
| Mi Caja | `micaja.html` (363 líneas) | `getmicaja` | Rendición, relación con arqueo |
| Recepción | `index_recepcion.html` (320 líneas) | `getDatosPlanta`, `ingresoflotante` | Planta, envases, clientes |

---

## 13. Preguntas abiertas

Estas decisiones no están resueltas en el código ni en `MIGRACION.md`:

1. ¿Las transferencias del arqueo deben registrarse como ingreso en `confinanzas` o solo conciliarse?
2. ¿La tolerancia de $50 es por cierre total o por día?
3. ¿Se permite editar/eliminar un registro `origen: ARQUEO`? Si sí, ¿cómo se recalcula el arqueo?
4. ¿El impuesto Ley 25413 aplica solo a transferencias o también a depósitos?
5. ¿Qué pasa con los impuestos asociados si se edita o elimina la transferencia principal?
6. ¿Quién puede cambiar el PIN maestro? ¿Debe ser solo un administrador?
7. ¿El PIN dinámico debe ser numérico o alfanumérico? Hoy se genera con `Math.random().toString(36)`.
8. ¿El tile de formulario debe mostrarse por defecto si `FORMULARIO` no existe?
9. ¿`flota.html` debe tener un tile propio o se accede desde tablero?
10. ¿Se va a introducir Firebase Auth o se mantendrá el token de Firestore?
11. ¿Se van a migrar los datos históricos de Google Sheets a Firestore o se van a consultar en paralelo?
12. ¿Cuál es el volumen esperado de `confinanzas` y `movimientos` para dimensionar reglas, índices y paginación?

---

## 14. Guía de traspaso para otra IA/desarrollador

### 14.1 Orden de lectura recomendado

1. `MIGRACION.md` — convenciones y contratos.
2. `INFORME_VMGAS.md` — este documento.
3. `arqueo.html` — módulo nuevo y contrato de cierre.
4. `controlfinanzas.html` — módulo financiero y PIN.
5. `app.js` + `index4.html` — ventas y offline.
6. `inicio.html` + `administrativo.html` — navegación y permisos.
7. `api/login.js` — autenticación.
8. `VMGAS/Codigo.cg` — acciones legacy, solo como referencia.
9. Los HTML legacy de los módulos pendientes.

### 14.2 Cómo levantar el proyecto

**Opción A: Vercel (recomendada para probar `/api/login`):**

```bash
# Requiere Node.js LTS y Vercel CLI
cd C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2
npm install
vercel dev
```

Configurar las variables de entorno de Firebase en Vercel. Sin ellas, `/api/login` no funciona.

**Opción B: servidor estático (solo UI):**

```bash
cd C:\Users\Alexis\Documents\Proyecto predeterminado\VMGAS2
python -m http.server 8080
```

`/api/login` no existe en este modo. Para probar módulos, crear manualmente un documento en `tokens` desde la consola de Firestore y abrir `inicio.html?k=<id>`.

### 14.3 Qué revisar antes de escribir código

- Confirmar las reglas de Firestore y el modelo de autenticación.
- Confirmar que `confinanzas` tenga datos o crear un set de prueba.
- Confirmar que el token de prueba tenga permisos `FINANZAS`/`CONFINANZAS`.
- Revisar `MIGRACION.md` y no cambiar los nombres de campos legacy.
- Revisar que los módulos pendientes no estén enlazados antes de existir.

### 14.4 Qué no hacer

- No cambiar `movimientos.FECHA` a ISO sin migrar todos los datos y consultas.
- No cambiar `confinanzas.fecha` a `dd/mm/yyyy` en documentos nuevos; usar ISO y tolerar legacy en lectura.
- No borrar `ARQUEO_ID` de los movimientos sin un proceso de reversión.
- No usar `allow read, write: if true` en Firestore.
- No confiar en `sessionStorage` para autorización.
- No agregar un módulo nuevo con `firebaseConfig` duplicado; usar el archivo compartido cuando exista.
- No ejecutar migraciones de datos sin backup y sin validar contra el legacy.

### 14.5 Primeras tareas concretas

1. `git status` y commit de los tres archivos sin trackear.
2. Crear `firestore.rules` y `firebase.json` (o documentar las reglas existentes).
3. Agregar chequeo `FINANZAS` a `administrativo.html` y `arqueo.html`.
4. Corregir `app.js` para leer `sessionStorage.vm_token`.
5. Corregir el PIN maestro vacío.
6. Probar `arqueo` con un token y datos reales.
7. Probar `controlfinanzas` con datos reales.
8. Recién después, elegir el primer módulo pendiente.

---

## 15. Glosario

| Término | Significado |
|---|---|
| VMGAS | Sistema legacy de gestión de garrafas, Apps Script + Firestore + Sheets |
| VMGAS2 | Migración a Firebase directo y Vercel |
| Apps Script | Plataforma de Google donde corre `Codigo.cg` |
| Web App | URL `/exec` de Apps Script que usaba el legacy |
| Firestore | Base de datos documental de Firebase |
| Token | Documento `tokens/{k}` que representa una sesión |
| Arqueo | Cierre de caja de un chofer |
| `ccarga` | Colección de viajes / control de carga |
| Turno | Apertura/cierre de stock |
| Patrimonio | Stock base o “fecha cero” |
| PIN dinámico | PIN de un solo uso que rota al validarse |
| PIN maestro | PIN permanente para autorizaciones |
| Patovica | Bloqueo horario entre 23:45 y 00:05 |
| `confinanzas` | Colección de movimientos financieros |
| `ARQUEO_ID` | Marca en `movimientos` que indica que ya fue arqueado |
| Multipago | Pago dividido en efectivo, depósitos y transferencias |
| Ley 25413 | Impuesto del 0,6% sobre transferencias |

---

## Anexo A. Mapa de endpoints legacy a Firestore

| Acción legacy | Usada por | Implementación en VMGAS2 |
|---|---|---|
| `login` | `index.html` legacy | `POST /api/login`; `tokens` |
| `listclientes` / `saveclientes` | `clientes.html` | `clientes` + `configuracion/listas` |
| `getoptions` | clientes/precios | `configuracion/listas` |
| `listprecios` / `saveprecios` | `precios.html` | `precios` + `configuracion/parametros` |
| `listusuarios` / `saveusuarios` | usuarios/carga | `usuarios` |
| `getpendingtrips` / `savetransporte` | `controlcarga.html` | `ccarga` + `turnos` |
| `getstockstatus` / `savestock` | `controlstock.html` | `turnos` + `patrimonio` + `movimientos` |
| `getcauciones` | `controlstock.html` | lectura/gestión de cauciones (revisar contrato) |
| `gettreeview` | `treeview.html` | `movimientos` + `ccarga` + `turnos` |
| `listalarmas` / `checkalarma` | `alarmas.html` | `alarmas` |
| `add_pago` / `get_proximos_pagos` | `alarmas.html` | **Pendiente: sigue Apps Script** |
| `getfinancetree` | `controlfinanzas.html` | lectura completa de `confinanzas` |
| `saveexpense` / `modify` | `controlfinanzas.html` | `confinanzas` + `writeBatch` |
| `changepin` | `controlfinanzas.html` | `seguridad/pin` + `historialPin` |
| `savearqueo` | `arqueo.html` | `arqueos` + `confinanzas` + `alarmas` |
| `guardarregistro` | `index4.html` | `app.js` + `movimientos` + transacción |
| `upload_audio` | `app.js` | **Pendiente: sigue Apps Script** |
| `getcomisiones_choferes` / `getcomisiones_detalle` / `savecomisiones` | comisiones | Pendiente |
| `gettransferencias` / `verifytransferenciabatch` / `ajustartransferencia` | transferencias | Pendiente |
| `getcomprasauditar` / `conciliarlotcompras` | remitos | Pendiente |
| `getflota` / `getflotadetalle` / `getlogservices` / `saveservice` | flota | Pendiente |
| `gettablerodata` / `gettimestamps` | tablero | Pendiente |
| `getmicaja` | micaja | Pendiente |
| `getDatosPlanta` / `ingresoflotante` | recepción | Pendiente |

---

## Anexo B. Inventario legacy completo

| Archivo | Tamaño | Líneas | Estado en VMGAS2 |
|---|---:|---:|---|
| `administrativo.html` | 10,3 KB | 237 | Migrado |
| `alarmas.html` | 25,4 KB | 563 | Parcial |
| `app.js` | 65,7 KB | 1.427 | Base de `app.js` |
| `arqueo.html` | 29,4 KB | 653 | Reemplazado |
| `clientes.html` | 29,6 KB | 587 | Migrado |
| `controlcarga.html` | 43,6 KB | 805 | Migrado |
| `controlcomisiones.html` | 23,3 KB | 488 | Pendiente |
| `controlfinanzas.html` | 55,2 KB | 938 | Reemplazado |
| `controlremitos.html` | 38,0 KB | 694 | Pendiente |
| `controlstock.html` | 39,4 KB | 871 | Migrado |
| `controltransferencias.html` | 35,5 KB | 766 | Pendiente |
| `flota.html` | 20,7 KB | 349 | Pendiente |
| `index.html` | 18,6 KB | 506 | Migrado |
| `index4.html` | 91,3 KB | 1.906 | Refactorizado |
| `index_recepcion.html` | 15,7 KB | 320 | Pendiente |
| `inicio.html` | 26,8 KB | 714 | Migrado |
| `micaja.html` | 15,2 KB | 363 | Pendiente |
| `precios.html` | 26,3 KB | 621 | Migrado |
| `tablero.html` | 55,7 KB | 1.159 | Pendiente |
| `treeview.html` | 42,7 KB | 696 | Migrado/ampliado |
| `usuarios.html` | 24,9 KB | 610 | Migrado |
| `Codigo.cg` | 274,9 KB | ~6.610 | Referencia backend |

---

## Anexo C. Checklist de aceptación

### Migración

- [ ] Los tres archivos sin trackear están commiteados y pusheados.
- [ ] `MIGRACION.md` refleja el estado real.
- [ ] `arqueo.html` y `controlfinanzas.html` están enlazados desde el menú correcto.
- [ ] Los módulos terminados no llaman a Apps Script.
- [ ] Los módulos pendientes no tienen enlaces activos.

### Seguridad

- [ ] Hay reglas de Firestore versionadas.
- [ ] `arqueo` y `administrativo` validan `FINANZAS`.
- [ ] `controlfinanzas` valida `CONFINANZAS` (ya lo hace).
- [ ] `usuarios` y `precios` no confían solo en `sessionStorage`.
- [ ] El PIN maestro no se puede fijar si está vacío.
- [ ] Los PIN dinámicos se consumen en transacción.
- [ ] No hay `allow read, write: if true`.
- [ ] Las claves no se exponen en lecturas de `usuarios`.

### Datos

- [ ] `arqueos` cuadra con `movimientos` y `confinanzas`.
- [ ] Los movimientos arqueados tienen `ARQUEO_ID`.
- [ ] Los impuestos tienen `referencia` y no quedan huérfanos.
- [ ] Los documentos legacy se normalizan bien.
- [ ] Las fechas no se corren por zona horaria.
- [ ] Los batches no superan 450 operaciones.

### UI/UX

- [ ] Tema claro/oscuro.
- [ ] Responsive.
- [ ] Sin 404 de `sw.js`/manifest.
- [ ] Sin errores de consola.
- [ ] PDF funciona.
- [ ] `index4` sobrevive a una recarga.
- [ ] Los enlaces a módulos faltantes están ocultos.

### Operación

- [ ] Variables de entorno de Vercel configuradas.
- [ ] Backup de Firestore antes de migrar datos.
- [ ] Plan de rollback documentado.
- [ ] Responsable de cada módulo identificado.

---

## Cierre

Este informe documenta el estado de la migración al 27/10/2026. La parte más valiosa y más urgente es el trabajo ya escrito en `arqueo.html`, `controlfinanzas.html` y `MIGRACION.md`: no está en Git y todavía no se validó contra datos reales. La parte más riesgosa es la seguridad: sin reglas de Firestore ni un modelo de autenticación verificable, el sistema funciona por confianza en el navegador.

La migración es viable y ya tiene una base sólida: los módulos principales están reescritos, los contratos de datos están definidos y la UX legacy se conservó. Lo que sigue no es solo “portar pantallas”: hay que cerrar el modelo de seguridad, validar los contratos con datos reales y decidir cómo se concilian arqueo, transferencias e impuestos. Si se hace en ese orden, los módulos pendientes se pueden migrar sin arrastrar inconsistencias.

**Contacto técnico / responsable:** el repositorio y este informe son la fuente de verdad. Ante una duda, revisar primero `MIGRACION.md`, luego el HTML del módulo y finalmente la acción legacy en `Codigo.cg`.
