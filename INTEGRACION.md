# Integración con otra app

Dos sentidos:

1. **Otra app → R2:** sube los videos al bucket y aparecen solos en la web de feedback.
2. **App de feedback → otra app:** la otra app pide el feedback por HTTP y lo recibe en texto plano (o en JSON).

---

## 1. Subir videos (otra app → Cloudflare R2)

### Regla única: proyecto = carpeta

```
<Nombre del proyecto>/<nombre del video>.mp4
```

- No hay que registrar nada más. La web lista el bucket cada vez que se abre, así que el video aparece en cuanto termina la subida.
- Extensiones válidas: `.mp4 .m4v .mov .webm .ogv`. Se recomienda MP4 H.264 con `faststart`.
- Hay que enviar `Content-Type: video/mp4`.
- No uses nombres que terminen en `.feedback.json` / `.feedback.txt`: están reservados.
- Si subes otra vez un video con la misma clave, se reemplaza y **se conserva** su feedback.

### Credenciales (una sola vez)

En el dashboard de Cloudflare: **R2 → Manage R2 API Tokens → Create API token**

- Permisos: **Object Read & Write**
- Alcance: solo el bucket `video-feedback`

Eso genera un **Access Key ID** y un **Secret Access Key**. Guárdalos como secretos en la otra app.

| Dato | Valor |
|---|---|
| Endpoint S3 | `https://3781e126a5a8c70a31b5504e9749faf1.r2.cloudflarestorage.com` |
| Bucket | `video-feedback` |
| Región | `auto` |

R2 es compatible con S3, así que sirve cualquier SDK de S3. Con multipart no hay límite práctico de tamaño.

### Node.js (`@aws-sdk/client-s3` + `@aws-sdk/lib-storage`)

```js
import { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import fs from "node:fs";

const r2 = new S3Client({
  region: "auto",
  endpoint: "https://3781e126a5a8c70a31b5504e9749faf1.r2.cloudflarestorage.com",
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
});

export async function subirVideo(proyecto, archivoLocal, nombre) {
  const key = `${proyecto}/${nombre}`;
  await new Upload({
    client: r2,
    params: { Bucket: "video-feedback", Key: key, Body: fs.createReadStream(archivoLocal), ContentType: "video/mp4" },
    partSize: 10 * 1024 * 1024, // multipart automático para archivos grandes
  }).done();
  return key; // guárdalo: es el identificador para pedir el feedback
}
```

### Python (`boto3`)

```python
import boto3, os
r2 = boto3.client("s3",
    endpoint_url="https://3781e126a5a8c70a31b5504e9749faf1.r2.cloudflarestorage.com",
    aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
    aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
    region_name="auto")

def subir_video(proyecto, ruta, nombre):
    key = f"{proyecto}/{nombre}"
    r2.upload_file(ruta, "video-feedback", key, ExtraArgs={"ContentType": "video/mp4"})  # multipart automático
    return key
```

### Subida desde el navegador del usuario (opcional)

Si el archivo está en el navegador y no en el servidor, el backend de la otra app genera una **URL prefirmada**
(`PutObjectCommand` + `getSignedUrl` en `@aws-sdk/s3-request-presigner`) y el navegador hace `PUT` directo a R2.
Para eso hay que añadir una regla CORS al bucket (R2 → video-feedback → Settings → CORS) que permita `PUT` desde el dominio de la otra app.
**Nunca pongas las claves de R2 en el frontend.**

---

## 2. Leer el feedback (app de feedback → otra app)

Base: `https://video-feedback-b07.pages.dev`

`<key>` = la misma clave usada al subir, **con cada segmento codificado en URL**
(p. ej. `Campaña Verano/corte 1.mp4` → `Campa%C3%B1a%20Verano/corte%201.mp4`).

| Para qué | Petición | Respuesta |
|---|---|---|
| **Feedback en texto plano** | `GET /api/feedback/<key>?format=txt` | `text/plain; charset=utf-8` |
| Feedback estructurado | `GET /api/feedback/<key>` | JSON `{ general, notes:[{id,time,text,createdAt,updatedAt}], updatedAt }` (`time` en segundos) |
| Estado de todos los videos | `GET /api/projects` | JSON con cada video y `feedback: { notes, hasGeneral, updatedAt }` o `null` |
| Abrir el video para revisar | `https://video-feedback-b07.pages.dev/#/v/<key>` | Enlace directo al reproductor (para un botón "Revisar" en la otra app) |

### Formato del texto plano

```
PROYECTO: Campaña Verano
VIDEO: corte-final.mp4
ACTUALIZADO: 2026-11-10 05:03 UTC

FEEDBACK GENERAL
Buen ritmo, subir música al final.

NOTAS POR TIEMPO
[00:03] Logo muy pequeño
[00:12] Cambiar el color del título
        más contraste
```

- Cada nota empieza en su propia línea con `[mm:ss]` (o `[h:mm:ss]` si el video pasa de una hora).
- Si una nota ocupa varias líneas, las siguientes van con sangría.
- Si un video no tiene feedback, se devuelve `(sin feedback general)` y `(sin notas)`.

### Ejemplo

```js
const enc = (key) => key.split("/").map(encodeURIComponent).join("/");
const txt = await fetch(`https://video-feedback-b07.pages.dev/api/feedback/${enc(key)}?format=txt`).then(r => r.text());
```

### ¿Cómo sabe la otra app que hay feedback nuevo?

- **Polling (recomendado, ya disponible):** consulta `GET /api/projects` cada X minutos y compara `feedback.updatedAt` de cada video con el último que guardaste. Si cambió, pide el `?format=txt`.
- **Alternativa:** como la otra app ya tiene credenciales de R2, puede leer directamente `<key>.feedback.txt` del bucket. Se regenera en cada guardado.

---

## Seguridad

Ahora mismo la API es pública. Si se protege la web con **Cloudflare Access**, crea un **Service Token**
(Zero Trust → Access → Service Auth) y haz que la otra app envíe en cada petición:

```
CF-Access-Client-Id: <id>
CF-Access-Client-Secret: <secret>
```
