# Parejo — reparto de tareas del hogar

**Repartir las tareas de casa, sin discusiones.** App para dos personas que registra el **tiempo** que cada una dedica a las tareas del hogar y muestra si el reparto va equilibrado (el objetivo es 50/50). Es una PWA: se abre desde el navegador del móvil y se instala en la pantalla de inicio.

![Licencia MIT](https://img.shields.io/badge/licencia-MIT-blue)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.13-brightgreen)
![Sin dependencias](https://img.shields.io/badge/dependencias-0-success)

| Inicio | Apuntar | Historial |
|:---:|:---:|:---:|
| ![Inicio](docs/img/01-inicio.png) | ![Apuntar](docs/img/02-hoja.png) | ![Historial](docs/img/03-historial.png) |

## Por qué

«Yo he hecho más» es una de las discusiones más viejas de cualquier casa. Parejo **no es una competición**: no hay podios ni medallas. Lo que hace es poner los datos encima de la mesa para que el reparto se ajuste y nadie tenga que llevar la cuenta de memoria. Cuando vais iguales, la app lo dice: *«Estáis equilibrados 👌»*.

## Cómo funciona

1. Toca la **tarea** en la rejilla: salen las **nueve que más usas** (primero las que más, según lo que has apuntado en los últimos 60 días) y el resto queda en **Ver más tareas**, con buscador (que busca en todas, también en las de Inicio).
2. Elige la **duración** — la que suele llevar esa tarea ya viene marcada.
3. **Guardar.**

Si quieres, antes de guardar escribe un **comentario** («cena, lasaña», «compra semanal»): la app te sugiere los que más usas en esa tarea. Y el aviso de guardado trae un botón **Deshacer** por si te equivocas.

## Qué incluye

- **Apuntar por duración**: tarea → duración → *Guardar*. También puedes escribir otra duración a mano, o apuntar un día distinto de hoy («Ayer» / «Otro día»).
- **Comentarios** por registro, con sugerencias de los que más usas en cada tarea.
- **Grupos de tareas**: una tarea puede tener subtareas (p. ej. «Ropa» → poner la lavadora, tender, recoger, doblar, planchar). Se apunta siempre en la subtarea; el reparto suma por grupo y detalla cada parte. Se crean desde *Ajustes → Tareas*: los grupos van plegados y al abrirlos hay **+ Añadir subtarea**. Arriba hay un **buscador** que ignora mayúsculas y acentos y despliega los grupos cuya subtarea coincide.
- **Reparto**: el del día, en la pantalla de inicio, y el de cada semana, mes y año en el historial. En la pestaña Reparto, «Por tarea» suma por grupo y deja las subtareas plegadas: se abren al tocar la fila del grupo.
- **Historial**: por **días**, semanas, meses y años. Al abrir un día lo ves **en dos bloques, uno por persona**, cada uno con su subtotal y sus apuntes en orden de hora (con lo que siga sin enviarse desde el móvil); al abrir una semana o un mes, el **resumen por tarea** —cuánto ha hecho cada uno— y, al tocar una tarea, sus registros.
- **Sin conexión**: si el móvil no llega al servidor, lo que apuntas se guarda en el móvil, se ve marcado como pendiente y se envía solo al volver la conexión o al reabrir la app, sin duplicados. La última pantalla queda guardada para consultarla. Para que la app *abra* sin conexión hace falta servirla por HTTPS (ver abajo).
- **Cada uno edita lo suyo** (tarea, duración o día). Todo cambio queda en un historial (cuándo, qué cambió y por qué): el motivo se puede escribir, y si no se escribe se deduce de lo que cambió. Eliminar es «borrado lógico».
- **Avisos push**: cada móvil puede activar en *Ajustes* un aviso cuando la otra persona apunta una tarea (necesita HTTPS; ver abajo).
- **Home Assistant** (ver abajo): sensores, panel, resumen semanal por notificación y registro desde NFC o botones.
- La semana empieza en lunes.

Fuera de esta versión: asignación automática de tareas, pesos por esfuerzo y varios hogares.

| Reparto | Ajustes | Tareas |
|:---:|:---:|:---:|
| ![Reparto](docs/img/04-reparto.png) | ![Ajustes](docs/img/05-ajustes.png) | ![Tareas](docs/img/06-tareas.png) |

## Instalación

Hay tres formas de arrancarla. En todas, abre `http://IP-DEL-SERVIDOR:3000` en cada móvil y elige tu nombre. Funciona por `http://` dentro de casa; no necesita certificado.

### Con Docker (imagen ya construida)

Cada vez que se actualiza la rama `main`, GitHub Actions construye y publica la imagen en `ghcr.io/jofera/parejo` (para `amd64` y `arm64`). Es pública: se descarga sin iniciar sesión. Así no necesitas el código en el servidor, solo un `docker-compose.yml` como este:

```yaml
services:
  reparto:
    image: ghcr.io/jofera/parejo:latest
    container_name: parejo
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      TZ: Europe/Madrid
      USERS: "Ana,Luis"
    volumes:
      - ./data:/data
```

Etiquetas disponibles: `latest` (última de `main`), `1.2.3` y `1.2` (al publicar una etiqueta `v1.2.3`) y `sha-XXXXXXX`.

### Con Docker (construyendo tú la imagen)

```bash
docker compose up -d --build
```

Usa el `docker-compose.yml` del repositorio.

### Sin Docker

Necesitas Node 22.13 o superior. No hay dependencias que instalar:

```bash
git clone https://github.com/jofera/parejo.git
cd parejo
USERS="Ana,Luis" TZ=Europe/Madrid npm start
```

Para que arranque solo con el equipo, usa un servicio de tu sistema (systemd, pm2, el Programador de tareas de Windows…) que ejecute `npm start` en esa carpeta.

### Variables

| Variable | Para qué sirve |
| --- | --- |
| `USERS` | Nombres de las dos personas, separados por coma. Solo se usan la primera vez; después se cambian desde *Ajustes*. |
| `TZ` | Zona horaria; determina cuándo empieza el día y la semana. |
| `PORT` | Puerto (3000 por defecto). |
| `DATA_DIR` | Carpeta de la base de datos (`./data` sin Docker, `/data` en la imagen). |
| `PUSH` | `off` desactiva los avisos push. |
| `PUSH_SUBJECT` | Contacto que se da a los servicios de push (`mailto:` o `https:`); por defecto uno genérico. |

Los datos están en `reparto.db` (SQLite), y las claves de los avisos push en `vapid.json`. **Copia de seguridad = copiar esa carpeta** (con la app parada, o los tres archivos `reparto.db*`). Con Docker, la carpeta del NAS debe poder escribirla el usuario 1000 (`sudo chown 1000:1000 data`).

## Sin conexión y HTTPS

Los navegadores solo permiten *service workers* (lo que hace que una web abra sin red) en páginas HTTPS o en `localhost`. Por `http://IP-DEL-SERVIDOR:3000` la app funciona y guarda en el móvil lo que apuntes si se pierde la conexión, pero **no puede abrirse sin conexión** (y Chrome no la ofrecerá como app instalada). Para tenerla completa hay que servirla por HTTPS detrás de un proxy inverso con un certificado de confianza: con un dominio propio y el reto DNS de Let's Encrypt, o con [Tailscale](https://tailscale.com/kb/1153/enabling-https/).

Instrucciones detalladas, con una receta de Caddy + BIND: **[docs/https.md](docs/https.md)**.

## Actualizaciones

La versión de la app (`package.json` + una huella de `public/`) se ve en *Ajustes* y en `/api/version`. Cuando la imagen del servidor cambia, el móvil descarga la interfaz nueva en segundo plano, borra la caché vieja y muestra el aviso «Hay una versión nueva»; al tocarlo se recarga, sin perder lo pendiente de enviar.

La sincronización en segundo plano con la app cerrada no está disponible en Safari ni Firefox, así que lo pendiente se envía al abrir la app o al recuperar la conexión.

## Avisos push

Con la app servida por HTTPS, cada persona puede pulsar **🔔 Activar avisos** en *Ajustes*: a partir de ahí, ese móvil recibe una notificación cuando la otra persona apunta una tarea, por ejemplo «Ana apuntó una tarea · 🍳 Cocinar · 25 min». No se avisa de ediciones ni borrados, y el aviso sale unos segundos después de apuntar para no avisar de algo que se deshace al momento.

- **iPhone**: iOS 16.4 o posterior y la app añadida a la pantalla de inicio (desde Safari, *Compartir → Añadir a pantalla de inicio*).
- **Fuera de casa**: el servidor no habla con el móvil, entrega el aviso cifrado al servicio de push del navegador (Apple, Google o Mozilla), así que llega sin VPN. El servidor sí necesita salida a internet.
- Las claves del servidor (`vapid.json`) se crean solas la primera vez en `DATA_DIR`. Si se pierden, hay que volver a activar los avisos en cada móvil.
- Sin dependencias: la firma (RFC 8292) y el cifrado (RFC 8291) están en `src/push.js` con `node:crypto`.

## Home Assistant

La carpeta [`homeassistant/`](homeassistant/README.md) trae todo lo necesario: sensores del balance, un panel, el resumen semanal por notificación con la app Companion (no necesita HTTPS) y ejemplos para apuntar tareas con pegatinas NFC o botones.

## Desarrollo

```bash
npm install
USERS="Ana,Luis" npm start    # http://localhost:3000
npm test                      # pruebas de la API (node:test)
```

Requiere Node 22.13 o superior. Usa `node:sqlite` (sin compilar nada) y **no tiene dependencias externas**. La interfaz es JavaScript sin paso de build: edita `public/` y recarga.

```
server.js          arranque
src/db.js          esquema SQLite y datos iniciales
src/api.js         rutas de la API (incluye /api/ha, de solo lectura)
src/app.js         servidor HTTP y archivos estáticos
src/stats.js       equilibrio y texto del resumen
src/time.js        límites de semana, mes y año; días locales
public/            interfaz (index.html, app.js, style.css, sw.js, manifest)
homeassistant/     sensores, panel, resumen semanal y ejemplos NFC/botones
test/              pruebas
```

## Modelo de confianza

Pensada para una red doméstica con dos personas de confianza. La API identifica a quien llama por una cabecera `x-user` y **no hay autenticación**: que cada uno solo edite lo suyo es una regla de convivencia que la app aplica, no una barrera de seguridad. `/api/ha` es de solo lectura y público dentro de la red. No expongas la app a Internet sin ponerle delante algún control de acceso.

## Estado

La API, el historial de ediciones, el reparto y el registro por duración y día están probados (pruebas automáticas y recorridos en un navegador móvil simulado). De la integración con Home Assistant se ha verificado el endpoint `/api/ha` (también contra la app en producción) y las plantillas de los sensores, pero **aún no contra un Home Assistant real**. La imagen Docker es la que corre en producción en el NAS.

## Licencia

[MIT](LICENSE).