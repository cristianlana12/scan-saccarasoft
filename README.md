# SaccaraScan

Escáner de documentos a PDF para el teléfono. Un servicio de SaccaraSoft.

| Plan | Escaneos | PDF |
|---|---|---|
| Gratis | 25 en total por cuenta | 1 hoja |
| Mensual | 25 por mes calendario (UTC) | Varias hojas |

Los documentos se procesan en el teléfono y no se suben. El servidor solo guarda la cuenta, el contador y la suscripción.

## Configuración

### 1. Subir el proyecto
No sirve arrastrar solo la carpeta `public`: faltarían las cuentas y los pagos. Elige una opción:

- **GitHub (recomendado):** sube esta carpeta a un repositorio y en Netlify elige *Add new project > Import an existing project*. `netlify.toml` ya trae la configuración.
- **Terminal**, desde esta carpeta: `npx netlify-cli login` y `npx netlify-cli deploy --build --prod`. La primera vez, elige crear un proyecto nuevo.

`node_modules` y `public/identity.js` no se suben a GitHub: Netlify los genera.

### 2. Activar las cuentas
En el proyecto de Netlify, activa **Identity**. Deja el registro abierto y la confirmación por correo activada: sin ella, cualquiera crearía cuentas con correos inventados para tener más escaneos gratis.

### 3. Conectar Mercado Pago
1. En *Mercado Pago Developers > Tus integraciones*, crea una aplicación para suscripciones.
2. En Netlify, en *Environment variables*, agrega:

| Variable | Valor |
|---|---|
| `MP_ACCESS_TOKEN` | El Access Token de la aplicación. Es secreto: nunca va en el código ni en GitHub |
| `PRICE_ARS` | Precio mensual en pesos, solo el número. Ejemplo: `7500` |

3. Vuelve a desplegar para que se apliquen.

Mercado Pago Argentina cobra en pesos, no en dólares: hay que actualizar `PRICE_ARS` cuando cambie la cotización. El precio nuevo rige solo para suscripciones nuevas. Sin estas variables la app funciona, pero el plan mensual aparece como no disponible.

### Cuentas exentas del pago
Tienen el plan mensual sin costo: 25 escaneos por mes y PDF de varias hojas.

1. La persona crea su cuenta en la app y confirma el correo.
2. En Netlify, abre *Identity > Users*, elige a la persona, edita sus datos y en *Role* escribe `exento`.
3. La persona vuelve a abrir la app.

Para quitar la exención, borra ese rol.

### 4. Dominio
Agrega `scan.saccarasoft.com` en *Domain management* y crea el registro DNS que te indique Netlify. Hazlo antes de vender: los enlaces de los correos y el regreso desde Mercado Pago usan el dominio principal.

### 5. Probar antes de lanzar
- [ ] Crear una cuenta, confirmar el correo y entrar.
- [ ] Recuperar la contraseña.
- [ ] Escanear con la cámara, compartir y descargar, en un iPhone y en un Android.
- [ ] Suscribirse con usuarios de prueba de Mercado Pago, y después una vez con dinero real.
- [ ] Cancelar desde la app y comprobar en Mercado Pago que quedó cancelada.

## Desarrollo
```
npm install
npm run build
npm test
```

- `public/`: la app
- `netlify/functions/api.mjs`: entrada del servidor
- `netlify/lib/cuenta.mjs`: límites y suscripción
- `TERMS_VERSION` en `public/app.js`: cámbiala al modificar los términos para que se vuelvan a aceptar
